import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { PREVIEW_KIND } from '../../preview-gate/domain/preview-action.type';
import { decodeSlackText } from '../../priority-record/domain/priority-record.command';
import {
  SLACK_DELIVERY_REPOSITORY,
  SlackDeliveryRepositoryPort,
} from '../../slack/domain/port/slack-delivery.repository.port';
import { findSendBlocker, readAlertAddress } from '../domain/herdr-alert';
import { findTextProblem, toSendText } from '../domain/herdr-send-text';
import { HerdrSendPayload } from '../domain/herdr-terminal.type';
import {
  HERDR_TERMINAL_PORT,
  HerdrTerminalPort,
} from '../domain/port/herdr-terminal.port';

// 상황이 바뀐 뒤 옛 지시가 들어가지 않게 짧게 둔다.
const PREVIEW_TTL_MS = 10 * 60_000;

export interface PrepareHerdrReplyInput {
  slackUserId: string;
  channelId: string;
  // 답장이 달린 스레드의 원글 ts.
  rootTs: string;
  text: string;
}

export interface HerdrReply {
  text: string;
  // 있으면 승인 버튼을 함께 보낸다.
  previewId?: string;
}

// Herdr 알림 스레드에 owner 가 단 답장을 전송 승인 카드로 바꾼다. 여기서는 보내지 않는다.
@Injectable()
export class PrepareHerdrReplyUsecase {
  constructor(
    @Inject(HERDR_TERMINAL_PORT)
    private readonly terminals: HerdrTerminalPort,
    @Inject(SLACK_DELIVERY_REPOSITORY)
    private readonly deliveries: SlackDeliveryRepositoryPort,
    private readonly createPreview: CreatePreviewUsecase,
    private readonly config: ConfigService,
  ) {}

  // Herdr 알림 스레드가 아니면 null — 호출부가 평소대로 처리한다.
  async execute({
    slackUserId,
    channelId,
    rootTs,
    text,
  }: PrepareHerdrReplyInput): Promise<HerdrReply | null> {
    const owner = this.config.get<string>('AUTOPILOT_OWNER_SLACK_USER_ID');
    const isOwner = Boolean(owner) && slackUserId === owner;
    if (!this.terminals.isEnabled() || !isOwner) {
      return null;
    }
    const alertText = await this.deliveries.findSentTextPreview({
      kind: 'herdr-alert',
      channelId,
      messageTs: rootTs,
    });
    const address = readAlertAddress(alertText ?? '');
    if (address === null) {
      return null;
    }
    const sendText = toSendText(decodeSlackText(text));
    const problem = findTextProblem(sendText);
    if (problem !== null) {
      return { text: problem };
    }
    const terminal = await this.terminals.get(address);
    const blocker = findSendBlocker(terminal);
    if (terminal === null || blocker !== null) {
      return { text: blocker ?? '그 터미널을 찾지 못했어요.' };
    }
    const payload: HerdrSendPayload = {
      address,
      createdMs: terminal.createdMs,
      text: sendText,
    };
    const quoted = escapeSlackMrkdwn(sendText);
    const previewText = `⌨️ Herdr \`${address}\` 에 아래 글을 보낼까요?\n> ${quoted}`;
    const preview = await this.createPreview.execute({
      slackUserId,
      kind: PREVIEW_KIND.HERDR_SEND,
      payload,
      previewText,
      ttlMs: PREVIEW_TTL_MS,
    });
    return { text: previewText, previewId: preview.id };
  }
}
