import { Inject, Injectable } from '@nestjs/common';

import { getKstDateOf } from '../../common/util/kst-date.util';
import { CancelPreviewUsecase } from '../../preview-gate/application/cancel-preview.usecase';
import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { PreviewActionException } from '../../preview-gate/domain/preview-action.exception';
import { PREVIEW_KIND } from '../../preview-gate/domain/preview-action.type';
import { PreviewActionErrorCode } from '../../preview-gate/domain/preview-action-error-code.enum';
import {
  describeDecisionCard,
  describeEntryCard,
  formatRedactCard,
  toPriorityCardText,
} from '../../slack/format/priority-record.formatter';
import {
  PRIORITY_RECORD_REPOSITORY_PORT,
  PriorityRecordRepositoryPort,
} from '../domain/port/priority-record.repository.port';
import {
  parseCorrectionForm,
  parseDecisionForm,
  parseResultForm,
  PriorityFormProblem,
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

export type PriorityCardCommand =
  | PriorityCommand.RECORD
  | PriorityCommand.RESULT
  | PriorityCommand.CORRECT
  | PriorityCommand.REDACT;

interface WrittenLines {
  slackUserId: string;
  // `칸: 값` 줄.
  lines: string[];
  now: Date;
}

export interface PreparePriorityCardInput extends WrittenLines {
  command: PriorityCardCommand;
  // 결과·수정·가림의 기록 번호. 새 기록이면 null.
  number: number | null;
}

export enum PriorityCardStatus {
  CARD = 'CARD',
  SENSITIVE = 'SENSITIVE',
  INCOMPLETE = 'INCOMPLETE',
  NOT_FOUND = 'NOT_FOUND',
  REDACTED = 'REDACTED',
}

interface PriorityCardReady {
  status: PriorityCardStatus.CARD;
  previewId: string;
  // 카드에 그릴 줄. 적은 글자 그대로다.
  lines: string[];
  // Slack 카드 본문.
  previewText: string;
}

interface PriorityCardSensitive {
  status: PriorityCardStatus.SENSITIVE;
  kinds: string[];
}

interface PriorityCardIncomplete {
  status: PriorityCardStatus.INCOMPLETE;
  problems: PriorityFormProblem[];
  retryLines: string[];
}

interface PriorityCardRefused {
  status: PriorityCardStatus.NOT_FOUND | PriorityCardStatus.REDACTED;
}

export type PriorityCardOutcome =
  | PriorityCardReady
  | PriorityCardSensitive
  | PriorityCardIncomplete
  | PriorityCardRefused;

interface EntryInput extends WrittenLines {
  record: PriorityRecord;
}

interface CreateEntryCardInput extends EntryInput {
  entry: PriorityEntryContent;
}

interface RedactInput {
  slackUserId: string;
  record: PriorityRecord;
}

interface CreateCardInput {
  slackUserId: string;
  payload: PriorityRecordPayload;
  lines: string[];
  previewText: string;
}

const toCorrectionCells = (cells: PriorityCells): PriorityCells => {
  const target = Object.values(PriorityField).find(
    (field) => field === cells[PriorityField.TARGET]?.[0],
  );
  if (target === undefined) {
    return {};
  }
  return { [target]: cells[PriorityField.NEW_VALUE] ?? [] };
};

// 적은 줄을 읽어 확인 카드를 만든다. Slack DM 과 콘솔이 함께 쓰는 유일한 길이다. 모델을 부르지 않고
// 저장도 하지 않는다 — 승인되면 PriorityRecordApplier 가 쓴다.
@Injectable()
export class PreparePriorityCardUsecase {
  constructor(
    @Inject(PRIORITY_RECORD_REPOSITORY_PORT)
    private readonly repository: PriorityRecordRepositoryPort,
    private readonly createPreview: CreatePreviewUsecase,
    private readonly cancelPreview: CancelPreviewUsecase,
  ) {}

  async execute(input: PreparePriorityCardInput): Promise<PriorityCardOutcome> {
    const { slackUserId, command, number, lines, now } = input;
    const written = lines.join('\n');
    const kinds = findSensitiveKinds(written);
    if (kinds.length > 0) {
      return { status: PriorityCardStatus.SENSITIVE, kinds };
    }
    if (command === PriorityCommand.RECORD) {
      return this.record({ slackUserId, lines, now });
    }
    const record = await this.repository.find({
      slackUserId,
      decisionId: number ?? 0,
    });
    if (record === null) {
      return { status: PriorityCardStatus.NOT_FOUND };
    }
    // 이미 가린 번호도 다시 가릴 수 있다 — 카드 내용 비우기만 실패했을 때 이 명령으로 다시 한다.
    if (command === PriorityCommand.REDACT) {
      return this.redact({ slackUserId, record });
    }
    if (record.redactedAt !== null) {
      return { status: PriorityCardStatus.REDACTED };
    }
    if (command === PriorityCommand.RESULT) {
      return this.result({ ...input, record });
    }
    return this.correct({ ...input, record });
  }

  private async record({
    slackUserId,
    lines,
    now,
  }: WrittenLines): Promise<PriorityCardOutcome> {
    const today = getKstDateOf(now);
    const { cells, problems, retryLines } = parseDecisionForm({ lines, today });
    if (retryLines !== null) {
      return { status: PriorityCardStatus.INCOMPLETE, problems, retryLines };
    }
    const cardLines = describeDecisionCard({ cells, writtenAt: now });
    const previewText = toPriorityCardText(cardLines);
    return this.createCard({
      slackUserId,
      payload: {
        action: PriorityPayloadAction.CREATE,
        writtenAt: now.toISOString(),
        cells,
      },
      lines: cardLines,
      previewText,
    });
  }

  private async redact({
    slackUserId,
    record,
  }: RedactInput): Promise<PriorityCardOutcome> {
    const previewText = formatRedactCard(record.id);
    // 첫 줄은 카드 제목이다.
    const lines = previewText.split('\n').slice(1);
    return this.createCard({
      slackUserId,
      payload: { action: PriorityPayloadAction.REDACT, decisionId: record.id },
      lines,
      previewText,
    });
  }

  private async result(input: EntryInput): Promise<PriorityCardOutcome> {
    const { cells, problems, retryLines } = parseResultForm(input.lines);
    if (retryLines !== null) {
      return { status: PriorityCardStatus.INCOMPLETE, problems, retryLines };
    }
    return this.createEntryCard({
      ...input,
      entry: {
        type: PriorityEntryType.RESULT,
        cells,
        correctionType: null,
        reason: null,
      },
    });
  }

  private async correct(input: EntryInput): Promise<PriorityCardOutcome> {
    const { record, lines, now } = input;
    const summary = summarizePriorityRecord(record);
    const { cells, problems, retryLines } = parseCorrectionForm({
      lines,
      dates: {
        today: getKstDateOf(now),
        writtenOn: getKstDateOf(record.writtenAt),
        decidedOn: summary.decidedOn,
      },
      hasResult: summary.kept !== null,
    });
    if (retryLines !== null) {
      return { status: PriorityCardStatus.INCOMPLETE, problems, retryLines };
    }
    return this.createEntryCard({
      ...input,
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
  }: CreateEntryCardInput): Promise<PriorityCardOutcome> {
    const lines = describeEntryCard({ record, content: entry });
    const previewText = toPriorityCardText(lines);
    const card = await this.createCard({
      slackUserId,
      payload: {
        action: PriorityPayloadAction.APPEND,
        writtenAt: now.toISOString(),
        decisionId: record.id,
        entry,
      },
      lines,
      previewText,
    });
    // 읽고 카드를 만드는 사이 가림이 끝났으면 가림은 이 카드를 못 봤다. 가림은 표시를 먼저 확정하고 카드를
    // 찾으므로, 만든 뒤 다시 읽으면 어느 순서로 겹쳐도 둘 중 하나는 내용을 지운다.
    const latest = await this.repository.find({
      slackUserId,
      decisionId: record.id,
    });
    if (latest !== null && latest.redactedAt === null) {
      return card;
    }
    await this.discardCard({ previewId: card.previewId, slackUserId });
    return { status: PriorityCardStatus.REDACTED };
  }

  private async discardCard({
    previewId,
    slackUserId,
  }: {
    previewId: string;
    slackUserId: string;
  }): Promise<void> {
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
    lines,
    previewText,
  }: CreateCardInput): Promise<PriorityCardReady> {
    const preview = await this.createPreview.execute({
      slackUserId,
      kind: PREVIEW_KIND.PRIORITY_RECORD,
      payload,
      previewText,
      ttlMs: PREVIEW_TTL_MS,
    });
    return {
      status: PriorityCardStatus.CARD,
      previewId: preview.id,
      lines,
      previewText,
    };
  }
}
