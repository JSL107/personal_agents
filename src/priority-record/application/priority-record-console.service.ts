import { Inject, Injectable } from '@nestjs/common';
import { match } from 'ts-pattern';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { getKstDateOf } from '../../common/util/kst-date.util';
import { ApplyPreviewUsecase } from '../../preview-gate/application/apply-preview.usecase';
import { CancelPreviewUsecase } from '../../preview-gate/application/cancel-preview.usecase';
import { FindPreviewByIdUsecase } from '../../preview-gate/application/find-preview-by-id.usecase';
import {
  PREVIEW_KIND,
  PREVIEW_STATUS,
  PreviewStatus,
} from '../../preview-gate/domain/preview-action.type';
import {
  describeChangedFields,
  describeDecision,
  describeEntry,
} from '../../slack/format/priority-record.formatter';
import { buildPriorityExportMarkdown } from '../../slack/format/priority-record-export.formatter';
import {
  PRIORITY_RECORD_REPOSITORY_PORT,
  PriorityRecordRepositoryPort,
} from '../domain/port/priority-record.repository.port';
import {
  cleanPriorityText,
  FORM_MARK,
} from '../domain/priority-record.command';
import { PriorityRecordException } from '../domain/priority-record.exception';
import {
  findOverdueRecordIds,
  summarizePriorityRecord,
} from '../domain/priority-record.summary';
import {
  PriorityEntryType,
  PriorityField,
  PriorityRecord,
  PriorityRecordEntry,
} from '../domain/priority-record.type';
import {
  ConsolePriorityCard,
  ConsolePriorityEntry,
  ConsolePriorityRecord,
} from '../domain/priority-record-console.type';
import { PriorityRecordErrorCode } from '../domain/priority-record-error-code.enum';
import {
  PreparePriorityCardUsecase,
  PriorityCardCommand,
  PriorityCardStatus,
} from './prepare-priority-card.usecase';

export interface PriorityLine {
  field: PriorityField;
  value: string;
}

export interface PrepareConsoleCardInput {
  slackUserId: string;
  command: PriorityCardCommand;
  number: number | null;
  lines: PriorityLine[];
  now: Date;
}

interface ResolveCardInput {
  slackUserId: string;
  previewId: string;
}

interface ExportRecordsInput {
  slackUserId: string;
  number: number | null;
}

interface RecordViewInput {
  record: PriorityRecord;
  isOverdue: boolean;
}

const ALREADY_APPLIED_TEXT = '이미 적용한 카드예요. 목록에서 확인해 주세요.';

// 한 칸이 한 줄이다. 값에 줄바꿈이 있으면 다음 줄이 다른 칸으로 읽히므로 빈칸으로 바꾼다.
const toLine = ({ field, value }: PriorityLine): string => {
  const text = cleanPriorityText(value)
    .replace(/\s*\n\s*/g, ' ')
    .replaceAll(FORM_MARK, '')
    .trim();
  return `${field}: ${text}`;
};

const toEntry = ({
  content,
  writtenAt,
}: PriorityRecordEntry): ConsolePriorityEntry => {
  const kind = content?.type === PriorityEntryType.RESULT ? '결과' : '수정';
  const lines = content === null ? [] : describeEntry(content);
  return { kind, writtenAt: writtenAt.toISOString(), lines };
};

const toRecord = ({
  record,
  isOverdue,
}: RecordViewInput): ConsolePriorityRecord => {
  const times = {
    id: record.id,
    writtenAt: record.writtenAt.toISOString(),
    approvedAt: record.approvedAt.toISOString(),
  };
  if (record.redactedAt !== null) {
    return {
      ...times,
      redactedAt: record.redactedAt.toISOString(),
      decidedOn: null,
      checkOn: null,
      dateNotes: [],
      kept: null,
      hasResult: false,
      isOverdue: false,
      original: [],
      current: [],
      changes: [],
      entries: [],
    };
  }
  const summary = summarizePriorityRecord(record);
  const current = [...summary.history.entries()].map(([field, changes]) => ({
    field,
    values: changes.at(-1)?.values ?? [],
  }));
  return {
    ...times,
    redactedAt: null,
    decidedOn: summary.decidedOn,
    checkOn: summary.checkOn,
    dateNotes: summary.dateNotes,
    kept: summary.kept,
    hasResult: summary.hasResult,
    isOverdue,
    original: describeDecision(record),
    current,
    changes: describeChangedFields(summary),
    entries: record.entries.map(toEntry),
  };
};

const refuse = (notice: string): ConsolePriorityCard => ({
  previewId: null,
  lines: [],
  notice,
  problems: [],
});

// 콘솔 「우선순위」 탭. 모델을 부르지 않고 대화 기억에도 남기지 않는다.
@Injectable()
export class PriorityRecordConsoleService {
  constructor(
    @Inject(PRIORITY_RECORD_REPOSITORY_PORT)
    private readonly repository: PriorityRecordRepositoryPort,
    private readonly prepareCard: PreparePriorityCardUsecase,
    private readonly findPreview: FindPreviewByIdUsecase,
    private readonly applyPreview: ApplyPreviewUsecase,
    private readonly cancelPreview: CancelPreviewUsecase,
  ) {}

  // 최근 기록이 위로 온다.
  async list(slackUserId: string): Promise<ConsolePriorityRecord[]> {
    const records = await this.repository.findAll(slackUserId);
    const today = getKstDateOf(new Date());
    const overdueIds = new Set(findOverdueRecordIds({ records, today }));
    const views = records.map((record) =>
      toRecord({ record, isOverdue: overdueIds.has(record.id) }),
    );
    return views.reverse();
  }

  async export({ slackUserId, number }: ExportRecordsInput): Promise<string> {
    if (number === null) {
      const records = await this.repository.findAll(slackUserId);
      return buildPriorityExportMarkdown(records);
    }
    const record = await this.repository.find({
      slackUserId,
      decisionId: number,
    });
    if (record === null) {
      throw this.notFound(`${number}번 기록을 찾지 못했어요.`);
    }
    return buildPriorityExportMarkdown([record]);
  }

  async prepare({
    lines,
    ...input
  }: PrepareConsoleCardInput): Promise<ConsolePriorityCard> {
    const outcome = await this.prepareCard.execute({
      ...input,
      lines: lines.map(toLine),
    });
    const card = match(outcome)
      .with(
        { status: PriorityCardStatus.CARD },
        ({ previewId, lines: cardLines }): ConsolePriorityCard => ({
          previewId,
          lines: cardLines,
          notice: null,
          problems: [],
        }),
      )
      .with({ status: PriorityCardStatus.SENSITIVE }, ({ kinds }) =>
        refuse(
          `적으면 안 되는 것으로 보이는 내용이 있어요: ${kinds.join(', ')}. 그 부분을 빼 주세요. 아무것도 저장하지 않았어요.`,
        ),
      )
      .with({ status: PriorityCardStatus.INCOMPLETE }, ({ problems }) => ({
        ...refuse('표시한 칸을 고쳐 주세요.'),
        problems,
      }))
      .with({ status: PriorityCardStatus.NOT_FOUND }, () =>
        refuse('이 기록을 찾지 못했어요. 목록을 새로 고쳐 주세요.'),
      )
      .with({ status: PriorityCardStatus.REDACTED }, () =>
        refuse('가린 기록이라 덧붙일 수 없어요. 목록을 새로 고쳐 주세요.'),
      )
      .exhaustive();
    return card;
  }

  // 저장이 짧아 접수(202)로 넘기지 않고 끝까지 기다려 결과 문구를 돌려준다.
  async apply(input: ResolveCardInput): Promise<string> {
    const status = await this.findCardStatus(input);
    // 저장은 됐는데 답만 못 받고 다시 누른 경우다. 오류로 답하면 새로 적어 같은 기록이 둘이 된다.
    if (status === PREVIEW_STATUS.APPLIED) {
      return ALREADY_APPLIED_TEXT;
    }
    const { resultText } = await this.applyPreview.execute(input);
    return resultText;
  }

  async cancel(input: ResolveCardInput): Promise<void> {
    const status = await this.findCardStatus(input);
    if (status === PREVIEW_STATUS.APPLIED) {
      throw new PriorityRecordException({
        code: PriorityRecordErrorCode.ALREADY_APPLIED,
        message: ALREADY_APPLIED_TEXT,
        status: DomainStatus.CONFLICT,
      });
    }
    // 대시보드에서 먼저 취소했거나 만료된 카드다. 내용은 그때 비워졌다.
    if (status !== PREVIEW_STATUS.PENDING) {
      return;
    }
    await this.cancelPreview.execute(input);
  }

  // 이 경로로 다른 종류의 승인 카드(글 발행 등)를 처리하지 못하게 한다.
  private async findCardStatus({
    slackUserId,
    previewId,
  }: ResolveCardInput): Promise<PreviewStatus> {
    const preview = await this.findPreview.execute(previewId);
    const isPriorityCard =
      preview?.kind === PREVIEW_KIND.PRIORITY_RECORD &&
      preview.slackUserId === slackUserId;
    if (!isPriorityCard) {
      throw this.notFound('확인 카드를 찾지 못했어요. 다시 작성해 주세요.');
    }
    return preview.status;
  }

  private notFound(message: string): PriorityRecordException {
    return new PriorityRecordException({
      code: PriorityRecordErrorCode.NOT_FOUND,
      message,
      status: DomainStatus.NOT_FOUND,
    });
  }
}
