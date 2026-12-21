import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { App } from '@slack/bolt';
import { WebClient, WebClientOptions } from '@slack/web-api';

import { neutralizeMentions } from '../../bot-lounge/domain/bot-lounge';
import { parseDuetReply } from '../domain/duet-request';
import { SlackHandler } from '../domain/port/slack-handler.port';

// Duet Slack 앱의 봇 토큰으로 만든 클라이언트. 토큰이 없으면 null 이고 재게시를 하지 않는다.
export const DUET_SLACK_CLIENT = Symbol('DUET_SLACK_CLIENT');

// owner 사용자 토큰으로 만든 클라이언트. 재게시 뒤 owner 계정의 원본 "[듀엣]" 글을 지운다. 없으면 null 이고 원본을 남긴다.
export const DUET_OWNER_SLACK_CLIENT = Symbol('DUET_OWNER_SLACK_CLIENT');

// 게시가 성공했는데 응답만 유실돼도 SDK 가 다시 보내면 같은 답이 두 번 올라간다. 쓰기 재시도를 끈다.
export const DUET_SLACK_CLIENT_OPTIONS: WebClientOptions = {
  retryConfig: { retries: 0 },
};

// 재전달된 같은 이벤트를 걸러 낼 때 기억해 둘 최근 메시지 수.
const RELAYED_MESSAGE_MEMORY = 500;

// Duet 은 owner 계정으로 요청 스레드에 "[듀엣] ..." 을 쓴다. 이대리는 그 본문을 Duet 앱 계정으로
// 같은 스레드에 다시 올려 Duet 이 직접 답한 것처럼 보이게 한다. owner 토큰이 있으면 원본 글을 지운다.
@Injectable()
export class DuetRelayHandler implements SlackHandler {
  private readonly logger = new Logger(DuetRelayHandler.name);
  // shortcut: 프로세스 메모리에만 기억해 재시작 직후 재전달은 막지 못한다. 중복이 실제로 보이면 Redis 로 옮긴다.
  private readonly relayedMessageKeys = new Set<string>();

  constructor(
    private readonly config: ConfigService,
    @Inject(DUET_SLACK_CLIENT) private readonly duetClient: WebClient | null,
    @Inject(DUET_OWNER_SLACK_CLIENT)
    private readonly ownerClient: WebClient | null,
  ) {}

  register(app: App): void {
    app.event('message', async ({ event }) => {
      if (!this.duetClient) {
        return;
      }
      const ownerUserId = this.config.get<string>(
        'AUTOPILOT_OWNER_SLACK_USER_ID',
      );
      if (!ownerUserId) {
        return;
      }
      if (!('text' in event) || typeof event.text !== 'string') {
        return;
      }
      if (!('thread_ts' in event) || !event.thread_ts) {
        return;
      }
      // Duet 앱은 이대리 DM 에 들어갈 수 없어 재게시 대상은 채널 스레드뿐이다.
      if ('channel_type' in event && event.channel_type === 'im') {
        return;
      }
      // 커넥터로 쓴 새 글은 subtype 이 없거나 'bot_message' 다. 수정·삭제 등은 새 답이 아니다.
      const subtype = 'subtype' in event ? event.subtype : undefined;
      if (subtype && subtype !== 'bot_message') {
        return;
      }
      const user = 'user' in event ? event.user : undefined;
      if (user !== ownerUserId) {
        return;
      }
      const body = parseDuetReply(event.text);
      if (!body) {
        return;
      }
      if (!this.rememberFirstDelivery(`${event.channel}:${event.ts}`)) {
        return;
      }
      try {
        await this.duetClient.chat.postMessage({
          channel: event.channel,
          thread_ts: event.thread_ts,
          // Duet 출력은 신뢰 경계 밖이라 멘션이 실제 알림이 되지 않게 글자로 바꾼다.
          text: neutralizeMentions(body),
        });
      } catch (error: unknown) {
        // 재시도하면 같은 답이 두 번 올라갈 수 있어 한 번만 시도하고 남긴다. 원본은 지우지 않는다.
        this.logger.warn(
          `Duet 답 재게시 실패 (channel=${event.channel} thread=${event.thread_ts}): ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      await this.deleteOriginal({ channel: event.channel, ts: event.ts });
    });
  }

  // 재게시가 성공한 뒤에만 부른다. 실패해도 답은 이미 Duet 계정으로 올라갔으니 남기기만 한다.
  private async deleteOriginal({
    channel,
    ts,
  }: {
    channel: string;
    ts: string;
  }): Promise<void> {
    if (!this.ownerClient) {
      return;
    }
    try {
      await this.ownerClient.chat.delete({ channel, ts });
    } catch (error: unknown) {
      this.logger.warn(
        `Duet 원본 글 삭제 실패 (channel=${channel} ts=${ts}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  // 처음 보는 메시지면 기억하고 true, 이미 처리한 메시지(재전달)면 false. 대기 전에 동기로
  // 판정하므로 같은 이벤트가 동시에 두 번 들어와도 한 번만 통과한다.
  private rememberFirstDelivery(key: string): boolean {
    if (this.relayedMessageKeys.has(key)) {
      return false;
    }
    this.relayedMessageKeys.add(key);
    if (this.relayedMessageKeys.size > RELAYED_MESSAGE_MEMORY) {
      const oldest = this.relayedMessageKeys.values().next().value;
      if (oldest !== undefined) {
        this.relayedMessageKeys.delete(oldest);
      }
    }
    return true;
  }
}
