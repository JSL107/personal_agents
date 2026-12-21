import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App } from '@slack/bolt';

import { SlackHandler } from '../../slack/domain/port/slack-handler.port';
import { DebateCoordinator } from '../application/debate-coordinator.service';
import { PlanCollabUsecase } from '../application/plan-collab.usecase';
import { RecordAgentReportUsecase } from '../application/record-agent-report.usecase';
import {
  DebateMode,
  isStopCommand,
  parseDotReply,
  parseDotReport,
  parseDuetReply,
  parseDuetReport,
  parseLoungeCommand,
  parsePickleOutbox,
  parsePickleReport,
  Participant,
} from '../domain/bot-lounge';

@Injectable()
export class BotLoungeHandler implements SlackHandler, OnModuleInit {
  private readonly logger = new Logger(BotLoungeHandler.name);

  constructor(
    private readonly config: ConfigService,
    private readonly coordinator: DebateCoordinator,
    private readonly planCollab: PlanCollabUsecase,
    private readonly recordReport: RecordAgentReportUsecase,
  ) {}

  onModuleInit(): void {
    if (!this.isEnabled()) {
      this.logger.log(
        '봇-라운지 비활성: 채널 또는 참가자 설정이 누락되었습니다.',
      );
    }
  }

  private isEnabled(): boolean {
    return Boolean(
      this.config.get<string>('BOT_LOUNGE_CHANNEL_ID') &&
      this.config.get<string>('BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS') &&
      this.config.get<string>('BOT_LOUNGE_PICKLE_APP_BOT_ID') &&
      this.config.get<string>('PICKLE_BOT_USER_ID') &&
      this.config.get<string>('DOT_BOT_USER_ID'),
    );
  }

  register(app: App): void {
    app.event('app_mention', async ({ event }) => {
      if (
        !this.isEnabled() ||
        event.channel !== this.config.get<string>('BOT_LOUNGE_CHANNEL_ID')
      ) {
        return;
      }
      if (('bot_id' in event && event.bot_id) || !event.user) {
        return;
      }
      // 답안지 스레드는 피클 답 전용이라 그 안에서는 토론을 시작하지 않는다.
      if (
        event.thread_ts &&
        event.thread_ts ===
          this.config.get<string>('BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS')
      ) {
        return;
      }
      const text = event.text.replace(/^\s*<@[^>]+>\s*/, '');
      const command = parseLoungeCommand(text);
      if (!command) {
        return;
      }
      const location = {
        channelId: event.channel,
        // 기존 스레드 안에서 시작하면 그 스레드의 뿌리가 토론 스레드다.
        rootTs: event.thread_ts ?? event.ts,
        starterUserId: event.user,
      };
      if (command.mode === DebateMode.DEBATE) {
        await this.coordinator.start({ ...location, topic: command.topic });
        return;
      }
      const plan = await this.planCollab.execute(command.request);
      await this.coordinator.start({
        ...location,
        topic: command.request,
        mode: DebateMode.COLLAB,
        plan,
      });
    });

    app.event('message', async ({ event }) => {
      if (
        !this.isEnabled() ||
        !('channel' in event) ||
        !('text' in event) ||
        typeof event.text !== 'string'
      ) {
        return;
      }
      if (event.channel !== this.config.get<string>('BOT_LOUNGE_CHANNEL_ID')) {
        return;
      }
      const user = 'user' in event ? event.user : undefined;
      const subtype = 'subtype' in event ? event.subtype : undefined;
      const threadTs = 'thread_ts' in event ? event.thread_ts : undefined;
      const duetBotUserId = this.config.get<string>('DUET_BOT_USER_ID');
      // dot 업무 보고는 채널 본문에 `[dot 보고] …` 새 메시지로 온다.
      if (!threadTs) {
        const isDotNewMessage =
          user === this.config.get<string>('DOT_BOT_USER_ID') && !subtype;
        if (!isDotNewMessage) {
          return;
        }
        const dotReport = parseDotReport(event.text);
        if (dotReport) {
          await this.recordReport.execute({
            participant: Participant.DOT,
            text: dotReport,
            channelId: event.channel,
            messageTs: event.ts,
          });
        }
        return;
      }
      // 피클은 사용자 계정으로 「피클 답안지」 스레드에 쓴다. 피클 앱이 쓴 글에는 그 앱의 bot_id 가
      // 붙으므로, 그 값과 일치하는 글만 발언으로 받는다(사람·다른 앱이 형식만 흉내 낸 글 차단).
      if (
        threadTs ===
        this.config.get<string>('BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS')
      ) {
        // 새 글은 subtype 이 없거나 'bot_message' 다. 수정·삭제 등 그 밖의 subtype 은 새 답이 아니다.
        if (subtype && subtype !== 'bot_message') {
          return;
        }
        if (duetBotUserId && user === duetBotUserId) {
          const duetReport = parseDuetReport(event.text);
          if (duetReport) {
            await this.recordReport.execute({
              participant: Participant.DUET,
              text: duetReport,
              channelId: event.channel,
              messageTs: event.ts,
            });
          }
          return;
        }
        if (!('bot_id' in event)) {
          return;
        }
        if (
          event.bot_id !==
          this.config.get<string>('BOT_LOUNGE_PICKLE_APP_BOT_ID')
        ) {
          return;
        }
        const pickleReport = parsePickleReport(event.text);
        if (pickleReport) {
          await this.recordReport.execute({
            participant: Participant.PICKLE,
            text: pickleReport,
            channelId: event.channel,
            messageTs: event.ts,
          });
          return;
        }
        const parsed = parsePickleOutbox(event.text);
        if (parsed) {
          await this.coordinator.receive({
            ...parsed,
            participant: Participant.PICKLE,
          });
        }
        return;
      }
      if (duetBotUserId && user === duetBotUserId) {
        if (subtype && subtype !== 'bot_message') {
          return;
        }
        const parsed = parseDuetReply(event.text);
        if (!parsed) {
          return;
        }
        await this.coordinator.receive({
          ...parsed,
          channelId: event.channel,
          rootTs: threadTs,
          messageTs: 'ts' in event ? event.ts : undefined,
          participant: Participant.DUET,
        });
        return;
      }
      if (user === this.config.get<string>('DOT_BOT_USER_ID')) {
        // 수정·삭제 이벤트는 새 발언이 아니다.
        if ('subtype' in event && event.subtype) {
          return;
        }
        // dot 이 턴 접두어를 붙이지 않아도 지금 기다리는 dot 차례의 발언으로 받는다.
        // 그 차례 호출보다 먼저 쓰인 글(지난 턴의 늦은 이벤트)은 coordinator 가 messageTs 로 거른다.
        const parsed = parseDotReply(event.text);
        // 표식처럼 시작했는데 형식이 깨진 글은 어느 턴인지 알 수 없으니 받지 않는다.
        if (!parsed && /^\s*\[(토론|협업)/.test(event.text)) {
          return;
        }
        await this.coordinator.receive({
          debateId: parsed?.debateId,
          turnNo: parsed?.turnNo,
          text: parsed?.text ?? event.text,
          channelId: event.channel,
          rootTs: threadTs,
          messageTs: 'ts' in event ? event.ts : undefined,
          participant: Participant.DOT,
        });
        return;
      }
      if (
        user &&
        !('bot_id' in event && event.bot_id) &&
        !('subtype' in event && event.subtype) &&
        isStopCommand(event.text)
      ) {
        await this.coordinator.stop({
          channelId: event.channel,
          rootTs: threadTs,
        });
      }
    });
  }
}
