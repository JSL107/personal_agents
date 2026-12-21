import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App } from '@slack/bolt';

import { SlackHandler } from '../../slack/domain/port/slack-handler.port';
import { DebateCoordinator } from '../application/debate-coordinator.service';
import {
  isStopCommand,
  parseDebateCommand,
  parseDotReply,
  parsePickleOutbox,
  Participant,
} from '../domain/bot-lounge';

@Injectable()
export class BotLoungeHandler implements SlackHandler, OnModuleInit {
  private readonly logger = new Logger(BotLoungeHandler.name);

  constructor(
    private readonly config: ConfigService,
    private readonly coordinator: DebateCoordinator,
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
      this.config.get<string>('BOT_LOUNGE_PICKLE_OUTBOX_CHANNEL_ID') &&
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
      const text = event.text.replace(/^\s*<@[^>]+>\s*/, '');
      const topic = parseDebateCommand(text);
      if (!topic) {
        return;
      }
      await this.coordinator.start({
        channelId: event.channel,
        rootTs: event.ts,
        topic,
        starterUserId: event.user,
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
      if (
        event.channel ===
        this.config.get<string>('BOT_LOUNGE_PICKLE_OUTBOX_CHANNEL_ID')
      ) {
        if ('subtype' in event && event.subtype) {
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
      if (
        event.channel !== this.config.get<string>('BOT_LOUNGE_CHANNEL_ID') ||
        !('thread_ts' in event) ||
        !event.thread_ts
      ) {
        return;
      }
      const user = 'user' in event ? event.user : undefined;
      if (user === this.config.get<string>('DOT_BOT_USER_ID')) {
        const parsed = parseDotReply(event.text);
        if (!parsed) {
          return;
        }
        await this.coordinator.receive({
          ...parsed,
          channelId: event.channel,
          rootTs: event.thread_ts,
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
          rootTs: event.thread_ts,
        });
      }
    });
  }
}
