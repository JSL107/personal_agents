import { Inject, Injectable } from '@nestjs/common';
import { match } from 'ts-pattern';

import {
  formatAlreadyRedacted,
  formatBlankForm,
  formatNeedsNumber,
  formatNotFound,
  formatPriorityList,
  formatRecordOverview,
  formatRetryForm,
  formatSensitiveNotice,
} from '../../slack/format/priority-record.formatter';
import { formatPriorityExport } from '../../slack/format/priority-record-export.formatter';
import {
  PRIORITY_RECORD_REPOSITORY_PORT,
  PriorityRecordRepositoryPort,
} from '../domain/port/priority-record.repository.port';
import {
  decodeSlackText,
  parsePriorityCommand,
} from '../domain/priority-record.command';
import { findSensitiveKinds } from '../domain/priority-record.sensitive';
import { PriorityCommand } from '../domain/priority-record.type';
import {
  PreparePriorityCardInput,
  PreparePriorityCardUsecase,
  PriorityCardCommand,
  PriorityCardStatus,
} from './prepare-priority-card.usecase';

// 앞에 붙은 봇 멘션. 사람 멘션 검사에 걸리지 않게 뗀다.
const LEADING_MENTION = /^(?:\s*<@[^>]+>)+/;

export interface HandlePriorityRecordInput {
  slackUserId: string;
  text: string;
  now: Date;
}

export interface PriorityRecordReply {
  text: string;
  // 있으면 확인 카드로 띄운다.
  previewId?: string;
}

interface ExportInput {
  slackUserId: string;
  number: number | null;
}

interface BlankInput {
  slackUserId: string;
  command: PriorityCardCommand;
  number: number;
}

const reply = (text: string): PriorityRecordReply[] => [{ text }];

// Slack DM 의 `우선순위 …` 명령을 읽고 답을 만든다. 카드 만들기는 PreparePriorityCardUsecase 가 한다.
@Injectable()
export class HandlePriorityRecordCommandUsecase {
  constructor(
    @Inject(PRIORITY_RECORD_REPOSITORY_PORT)
    private readonly repository: PriorityRecordRepositoryPort,
    private readonly prepareCard: PreparePriorityCardUsecase,
  ) {}

  async execute({
    slackUserId,
    text,
    now,
  }: HandlePriorityRecordInput): Promise<PriorityRecordReply[]> {
    const decoded = decodeSlackText(text.replace(LEADING_MENTION, ''));
    // 양식을 돌려주는 답에도 적은 내용이 실리므로 무엇보다 먼저 본다.
    const sensitiveKinds = findSensitiveKinds(decoded);
    if (sensitiveKinds.length > 0) {
      const message = formatSensitiveNotice(sensitiveKinds);
      return reply(message);
    }
    const parsed = parsePriorityCommand(decoded);
    if (parsed === null) {
      const message = formatBlankForm({
        command: PriorityCommand.RECORD,
        number: null,
      });
      return reply(message);
    }
    const { command, number, lines } = parsed;
    if (command === PriorityCommand.LIST) {
      return this.list(slackUserId);
    }
    if (command === PriorityCommand.EXPORT) {
      return this.export({ slackUserId, number });
    }
    if (command === PriorityCommand.RECORD) {
      if (lines.length === 0) {
        const message = formatBlankForm({ command, number: null });
        return reply(message);
      }
      return this.prepare({ slackUserId, command, number: null, lines, now });
    }
    if (number === null) {
      const message = formatNeedsNumber(command);
      return reply(message);
    }
    if (command !== PriorityCommand.REDACT && lines.length === 0) {
      return this.overview({ slackUserId, command, number });
    }
    return this.prepare({ slackUserId, command, number, lines, now });
  }

  private async prepare(
    input: PreparePriorityCardInput,
  ): Promise<PriorityRecordReply[]> {
    const outcome = await this.prepareCard.execute(input);
    const { command, number } = input;
    const answer = match(outcome)
      .with(
        { status: PriorityCardStatus.CARD },
        ({ previewText, previewId }): PriorityRecordReply => ({
          text: previewText,
          previewId,
        }),
      )
      .with({ status: PriorityCardStatus.SENSITIVE }, ({ kinds }) => ({
        text: formatSensitiveNotice(kinds),
      }))
      .with({ status: PriorityCardStatus.INCOMPLETE }, ({ retryLines }) => ({
        text: formatRetryForm({
          target: { command, number },
          lines: retryLines,
        }),
      }))
      .with({ status: PriorityCardStatus.NOT_FOUND }, () => ({
        text: formatNotFound(number ?? 0),
      }))
      .with({ status: PriorityCardStatus.REDACTED }, () => ({
        text: formatAlreadyRedacted(number ?? 0),
      }))
      .exhaustive();
    return [answer];
  }

  private async list(slackUserId: string): Promise<PriorityRecordReply[]> {
    const records = await this.repository.findAll(slackUserId);
    const message = formatPriorityList(records);
    return reply(message);
  }

  private async export({
    slackUserId,
    number,
  }: ExportInput): Promise<PriorityRecordReply[]> {
    if (number === null) {
      const records = await this.repository.findAll(slackUserId);
      const messages = formatPriorityExport(records);
      return messages.map((text) => ({ text }));
    }
    const record = await this.repository.find({
      slackUserId,
      decisionId: number,
    });
    if (record === null) {
      const message = formatNotFound(number);
      return reply(message);
    }
    const messages = formatPriorityExport([record]);
    return messages.map((text) => ({ text }));
  }

  private async overview({
    slackUserId,
    command,
    number,
  }: BlankInput): Promise<PriorityRecordReply[]> {
    const record = await this.repository.find({
      slackUserId,
      decisionId: number,
    });
    if (record === null) {
      const message = formatNotFound(number);
      return reply(message);
    }
    if (record.redactedAt !== null) {
      const message = formatAlreadyRedacted(record.id);
      return reply(message);
    }
    const message = formatRecordOverview({
      record,
      target: { command, number },
    });
    return reply(message);
  }
}
