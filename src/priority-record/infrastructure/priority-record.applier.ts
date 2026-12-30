import { Inject, Injectable, Logger } from '@nestjs/common';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { CancelPreviewUsecase } from '../../preview-gate/application/cancel-preview.usecase';
import { ApplyResult } from '../../preview-gate/domain/apply-result.type';
import {
  PREVIEW_ACTION_REPOSITORY_PORT,
  PreviewActionRepositoryPort,
} from '../../preview-gate/domain/port/preview-action.repository.port';
import { PreviewApplier } from '../../preview-gate/domain/port/preview-applier.port';
import {
  PREVIEW_KIND,
  PREVIEW_STATUS,
  PreviewAction,
  PreviewKind,
} from '../../preview-gate/domain/preview-action.type';
import {
  formatAlreadyRedacted,
  formatNotFound,
  formatRedactedResult,
  PRIORITY_CARD_CLEARED_TEXT,
} from '../../slack/format/priority-record.formatter';
import {
  AppendPriorityEntryResult,
  PRIORITY_RECORD_REPOSITORY_PORT,
  PriorityRecordRepositoryPort,
} from '../domain/port/priority-record.repository.port';
import { PriorityRecordException } from '../domain/priority-record.exception';
import { readPriorityPayload } from '../domain/priority-record.payload';
import {
  PriorityAppendPayload,
  PriorityCreatePayload,
  PriorityEntryType,
  PriorityPayloadAction,
  PriorityRedactPayload,
} from '../domain/priority-record.type';
import { PriorityRecordErrorCode } from '../domain/priority-record-error-code.enum';

export const PRIORITY_SAVE_FAILED_TEXT = '우선순위 기록 저장 실패';

interface ApplyInput<TPayload> {
  preview: PreviewAction;
  payload: TPayload;
}

// 우선순위 기록을 DB 에 쓰는 유일한 경로. 사용자가 카드를 승인했을 때만 돈다.
//
// 여기서 던지는 오류 문구는 로그와 preview_action.last_failure_reason 에 남는다. DB 오류 원문에는
// 저장하려던 내용이 들어 있으므로 우리가 만든 문구 말고는 전부 고정 문구로 바꾼다.
@Injectable()
export class PriorityRecordApplier implements PreviewApplier {
  readonly kind: PreviewKind = PREVIEW_KIND.PRIORITY_RECORD;
  // previewId 유니크와 가림의 멱등성 덕에 처음부터 다시 돌려도 결과가 같다.
  readonly resumable = true;
  private readonly logger = new Logger(PriorityRecordApplier.name);

  constructor(
    @Inject(PRIORITY_RECORD_REPOSITORY_PORT)
    private readonly repository: PriorityRecordRepositoryPort,
    @Inject(PREVIEW_ACTION_REPOSITORY_PORT)
    private readonly previewRepository: PreviewActionRepositoryPort,
    private readonly cancelPreview: CancelPreviewUsecase,
  ) {}

  async apply(preview: PreviewAction): Promise<ApplyResult> {
    try {
      const message = await this.write(preview);
      return { message, artifacts: [] };
    } catch (error: unknown) {
      if (error instanceof PriorityRecordException) {
        throw error;
      }
      throw new PriorityRecordException({
        code: PriorityRecordErrorCode.SAVE_FAILED,
        message: PRIORITY_SAVE_FAILED_TEXT,
      });
    }
  }

  private async write(preview: PreviewAction): Promise<string> {
    const payload = readPriorityPayload(preview.payload);
    if (payload === null) {
      throw new PriorityRecordException({
        code: PriorityRecordErrorCode.INVALID_CONTENT,
        message: '우선순위 기록 카드 내용이 비었거나 형식이 맞지 않아요.',
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
    if (payload.action === PriorityPayloadAction.CREATE) {
      return this.create({ preview, payload });
    }
    if (payload.action === PriorityPayloadAction.APPEND) {
      return this.append({ preview, payload });
    }
    return this.redact({ preview, payload });
  }

  private async create({
    preview,
    payload,
  }: ApplyInput<PriorityCreatePayload>): Promise<string> {
    const id = await this.repository.create({
      slackUserId: preview.slackUserId,
      previewId: preview.id,
      cells: payload.cells,
      writtenAt: new Date(payload.writtenAt),
      approvedAt: new Date(),
    });
    return `우선순위 기록 ${id}번을 저장했어요.`;
  }

  private async append({
    preview,
    payload,
  }: ApplyInput<PriorityAppendPayload>): Promise<string> {
    const { decisionId, entry } = payload;
    const result = await this.repository.append({
      slackUserId: preview.slackUserId,
      decisionId,
      previewId: preview.id,
      content: entry,
      writtenAt: new Date(payload.writtenAt),
      approvedAt: new Date(),
    });
    if (result === AppendPriorityEntryResult.REDACTED) {
      throw new PriorityRecordException({
        code: PriorityRecordErrorCode.REDACTED,
        message: formatAlreadyRedacted(decisionId),
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
    if (result === AppendPriorityEntryResult.NOT_FOUND) {
      throw this.notFound(decisionId);
    }
    const kind = entry.type === PriorityEntryType.RESULT ? '결과를' : '수정을';
    return `우선순위 기록 ${decisionId}번에 ${kind} 덧붙였어요.`;
  }

  private async redact({
    preview,
    payload,
  }: ApplyInput<PriorityRedactPayload>): Promise<string> {
    const { decisionId } = payload;
    const { slackUserId } = preview;
    const savedPreviewIds = await this.repository.redact({
      slackUserId,
      decisionId,
      redactedAt: new Date(),
    });
    if (savedPreviewIds === null) {
      throw this.notFound(decisionId);
    }
    try {
      await this.clearCards({ preview, decisionId, savedPreviewIds });
    } catch {
      this.logger.warn(`우선순위 기록 ${decisionId}번 카드 내용 비우기 실패`);
      throw new PriorityRecordException({
        code: PriorityRecordErrorCode.CLEAR_FAILED,
        message: `우선순위 기록 ${decisionId}번은 가렸지만 확인 카드에 남은 내용을 다 지우지 못했어요. ✅ 적용을 다시 누르거나 \`우선순위 가림 ${decisionId}\`을 다시 보내 주세요.`,
      });
    }
    return formatRedactedResult(decisionId);
  }

  // 저장된 카드(처음 결정·덧붙인 것)와 아직 승인하지 않은 카드를 모두 비운다.
  private async clearCards({
    preview,
    decisionId,
    savedPreviewIds,
  }: {
    preview: PreviewAction;
    decisionId: number;
    savedPreviewIds: string[];
  }): Promise<void> {
    const related = await this.previewRepository.findByPayloadValue({
      kind: this.kind,
      slackUserId: preview.slackUserId,
      payloadPath: ['decisionId'],
      payloadValue: decisionId,
    });
    const relatedIds = related.map(({ id }) => id);
    // 지금 승인 중인 이 카드는 번호만 담고 있다. 비우면 실패했을 때 다시 누를 수 없다.
    const targetIds = new Set([...savedPreviewIds, ...relatedIds]);
    targetIds.delete(preview.id);
    for (const id of targetIds) {
      await this.previewRepository.clearContent({
        id,
        previewText: PRIORITY_CARD_CLEARED_TEXT,
      });
    }
    const pending = related.filter(
      ({ id, status }) =>
        id !== preview.id && status === PREVIEW_STATUS.PENDING,
    );
    for (const { id } of pending) {
      await this.cancelQuietly({ id, slackUserId: preview.slackUserId });
    }
  }

  // 내용은 이미 비웠으므로 취소가 안 돼도 새는 것은 없다. 그 카드를 누르면 "내용이 비었다" 로 끝난다.
  private async cancelQuietly({
    id,
    slackUserId,
  }: {
    id: string;
    slackUserId: string;
  }): Promise<void> {
    try {
      await this.cancelPreview.execute({ previewId: id, slackUserId });
    } catch {
      this.logger.warn(`우선순위 기록 대기 카드 취소 실패 preview=${id}`);
    }
  }

  private notFound(decisionId: number): PriorityRecordException {
    return new PriorityRecordException({
      code: PriorityRecordErrorCode.NOT_FOUND,
      message: formatNotFound(decisionId),
      status: DomainStatus.NOT_FOUND,
    });
  }
}
