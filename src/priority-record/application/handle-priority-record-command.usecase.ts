import { Inject, Injectable } from '@nestjs/common';
import { match } from 'ts-pattern';

import { getKstDateOf } from '../../common/util/kst-date.util';
import { CancelPreviewUsecase } from '../../preview-gate/application/cancel-preview.usecase';
import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { PreviewActionException } from '../../preview-gate/domain/preview-action.exception';
import { PREVIEW_KIND } from '../../preview-gate/domain/preview-action.type';
import { PreviewActionErrorCode } from '../../preview-gate/domain/preview-action-error-code.enum';
import {
  formatAlreadyRedacted,
  formatBlankForm,
  formatDecisionCard,
  formatEntryCard,
  formatNeedsNumber,
  formatNotFound,
  formatPriorityList,
  formatRecordOverview,
  formatRedactCard,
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
  ParsedPriorityCommand,
  parsePriorityCommand,
} from '../domain/priority-record.command';
import {
  parseCorrectionForm,
  parseDecisionForm,
  parseResultForm,
} from '../domain/priority-record.form';
import { findSensitiveKinds } from '../domain/priority-record.sensitive';
import { summarizePriorityRecord } from '../domain/priority-record.summary';
import {
  PriorityCells,
  PriorityCommand,
  PriorityEntryContent,
  PriorityEntryType,
  PriorityField,
  PriorityPayloadAction,
  PriorityRecord,
  PriorityRecordPayload,
} from '../domain/priority-record.type';

const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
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

interface CommandContext {
  slackUserId: string;
  now: Date;
  parsed: ParsedPriorityCommand;
}

interface RecordContext {
  slackUserId: string;
  now: Date;
  lines: string[];
  record: PriorityRecord;
}

interface CreateCardInput {
  slackUserId: string;
  payload: PriorityRecordPayload;
  previewText: string;
}

const reply = (text: string): PriorityRecordReply[] => [{ text }];

const toCorrectionCells = (cells: PriorityCells): PriorityCells => {
  const target = Object.values(PriorityField).find(
    (field) => field === cells[PriorityField.TARGET]?.[0],
  );
  if (target === undefined) {
    return {};
  }
  return { [target]: cells[PriorityField.NEW_VALUE] ?? [] };
};

// `우선순위 …` 명령을 처리한다. 모델을 부르지 않고, 저장은 하지 않는다 — 카드만 만들고
// 승인되면 PriorityRecordApplier 가 쓴다.
@Injectable()
export class HandlePriorityRecordCommandUsecase {
  constructor(
    @Inject(PRIORITY_RECORD_REPOSITORY_PORT)
    private readonly repository: PriorityRecordRepositoryPort,
    private readonly createPreview: CreatePreviewUsecase,
    private readonly cancelPreview: CancelPreviewUsecase,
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
    const context = { slackUserId, now, parsed };
    const replies = await match(parsed.command)
      .with(PriorityCommand.RECORD, () => this.record(context))
      .with(PriorityCommand.LIST, () => this.list(slackUserId))
      .with(PriorityCommand.EXPORT, () => this.export(context))
      .with(
        PriorityCommand.RESULT,
        PriorityCommand.CORRECT,
        PriorityCommand.REDACT,
        (command) => this.onRecord({ context, command }),
      )
      .exhaustive();
    return replies;
  }

  private async record({
    slackUserId,
    now,
    parsed,
  }: CommandContext): Promise<PriorityRecordReply[]> {
    const target = { command: PriorityCommand.RECORD, number: null };
    if (parsed.lines.length === 0) {
      const message = formatBlankForm(target);
      return reply(message);
    }
    const { cells, retryLines } = parseDecisionForm({
      lines: parsed.lines,
      today: getKstDateOf(now),
    });
    if (retryLines !== null) {
      const message = formatRetryForm({ target, lines: retryLines });
      return reply(message);
    }
    return this.createCard({
      slackUserId,
      payload: {
        action: PriorityPayloadAction.CREATE,
        writtenAt: now.toISOString(),
        cells,
      },
      previewText: formatDecisionCard({ cells, writtenAt: now }),
    });
  }

  private async list(slackUserId: string): Promise<PriorityRecordReply[]> {
    const records = await this.repository.findAll(slackUserId);
    const message = formatPriorityList(records);
    return reply(message);
  }

  private async export({
    slackUserId,
    parsed,
  }: CommandContext): Promise<PriorityRecordReply[]> {
    if (parsed.number === null) {
      const records = await this.repository.findAll(slackUserId);
      const messages = formatPriorityExport(records);
      return messages.map((text) => ({ text }));
    }
    const record = await this.repository.find({
      slackUserId,
      decisionId: parsed.number,
    });
    if (record === null) {
      const message = formatNotFound(parsed.number);
      return reply(message);
    }
    const messages = formatPriorityExport([record]);
    return messages.map((text) => ({ text }));
  }

  private async onRecord({
    context,
    command,
  }: {
    context: CommandContext;
    command: PriorityCommand;
  }): Promise<PriorityRecordReply[]> {
    const { slackUserId, now, parsed } = context;
    const { number, lines } = parsed;
    if (number === null) {
      const message = formatNeedsNumber(command);
      return reply(message);
    }
    const record = await this.repository.find({
      slackUserId,
      decisionId: number,
    });
    if (record === null) {
      const message = formatNotFound(number);
      return reply(message);
    }
    // 이미 가린 번호도 다시 가릴 수 있다 — 카드 내용 비우기만 실패했을 때 이 명령으로 다시 한다.
    if (command === PriorityCommand.REDACT) {
      return this.createCard({
        slackUserId,
        payload: {
          action: PriorityPayloadAction.REDACT,
          decisionId: record.id,
        },
        previewText: formatRedactCard(record.id),
      });
    }
    if (record.redactedAt !== null) {
      const message = formatAlreadyRedacted(record.id);
      return reply(message);
    }
    if (lines.length === 0) {
      const message = formatRecordOverview({
        record,
        target: { command, number },
      });
      return reply(message);
    }
    const recordContext = { slackUserId, now, lines, record };
    if (command === PriorityCommand.RESULT) {
      return this.appendResult(recordContext);
    }
    return this.appendCorrection(recordContext);
  }

  private async appendResult({
    slackUserId,
    now,
    lines,
    record,
  }: RecordContext): Promise<PriorityRecordReply[]> {
    const { cells, retryLines } = parseResultForm(lines);
    if (retryLines !== null) {
      const target = { command: PriorityCommand.RESULT, number: record.id };
      const message = formatRetryForm({ target, lines: retryLines });
      return reply(message);
    }
    return this.createEntryCard({
      slackUserId,
      now,
      record,
      entry: {
        type: PriorityEntryType.RESULT,
        cells,
        correctionType: null,
        reason: null,
      },
    });
  }

  private async appendCorrection({
    slackUserId,
    now,
    lines,
    record,
  }: RecordContext): Promise<PriorityRecordReply[]> {
    const summary = summarizePriorityRecord(record);
    const { cells, retryLines } = parseCorrectionForm({
      lines,
      dates: {
        today: getKstDateOf(now),
        writtenOn: getKstDateOf(record.writtenAt),
        decidedOn: summary.decidedOn,
      },
      hasResult: summary.kept !== null,
    });
    if (retryLines !== null) {
      const target = { command: PriorityCommand.CORRECT, number: record.id };
      const message = formatRetryForm({ target, lines: retryLines });
      return reply(message);
    }
    return this.createEntryCard({
      slackUserId,
      now,
      record,
      entry: {
        type: PriorityEntryType.CORRECTION,
        cells: toCorrectionCells(cells),
        correctionType: cells[PriorityField.CORRECTION_TYPE]?.[0] ?? null,
        reason: cells[PriorityField.REASON]?.[0] ?? null,
      },
    });
  }

  private async createEntryCard({
    slackUserId,
    now,
    record,
    entry,
  }: {
    slackUserId: string;
    now: Date;
    record: PriorityRecord;
    entry: PriorityEntryContent;
  }): Promise<PriorityRecordReply[]> {
    const replies = await this.createCard({
      slackUserId,
      payload: {
        action: PriorityPayloadAction.APPEND,
        writtenAt: now.toISOString(),
        decisionId: record.id,
        entry,
      },
      previewText: formatEntryCard({ record, content: entry }),
    });
    // 읽고 카드를 만드는 사이 가림이 끝났으면 가림은 이 카드를 못 봤다. 가림은 표시를 먼저 확정하고 카드를
    // 찾으므로, 만든 뒤 다시 읽으면 어느 순서로 겹쳐도 둘 중 하나는 내용을 지운다.
    const latest = await this.repository.find({
      slackUserId,
      decisionId: record.id,
    });
    if (latest !== null && latest.redactedAt === null) {
      return replies;
    }
    for (const { previewId } of replies) {
      await this.discardCard({ previewId, slackUserId });
    }
    const message = formatAlreadyRedacted(record.id);
    return reply(message);
  }

  private async discardCard({
    previewId,
    slackUserId,
  }: {
    previewId: string | undefined;
    slackUserId: string;
  }): Promise<void> {
    if (previewId === undefined) {
      return;
    }
    try {
      await this.cancelPreview.execute({ previewId, slackUserId });
    } catch (error: unknown) {
      // 가림이 먼저 취소했으면 할 일이 없다. 내용을 못 지운 것만 알린다(만료 때 다시 지운다).
      const isAlreadyClosed =
        error instanceof PreviewActionException &&
        error.errorCode !== PreviewActionErrorCode.CLEANUP_FAILED;
      if (!isAlreadyClosed) {
        throw error;
      }
    }
  }

  private async createCard({
    slackUserId,
    payload,
    previewText,
  }: CreateCardInput): Promise<PriorityRecordReply[]> {
    const preview = await this.createPreview.execute({
      slackUserId,
      kind: PREVIEW_KIND.PRIORITY_RECORD,
      payload,
      previewText,
      ttlMs: PREVIEW_TTL_MS,
    });
    return [{ text: previewText, previewId: preview.id }];
  }
}
