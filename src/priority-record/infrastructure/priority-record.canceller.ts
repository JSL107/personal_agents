import { Inject, Injectable } from '@nestjs/common';

import {
  PREVIEW_ACTION_REPOSITORY_PORT,
  PreviewActionRepositoryPort,
} from '../../preview-gate/domain/port/preview-action.repository.port';
import { PreviewCanceller } from '../../preview-gate/domain/port/preview-canceller.port';
import {
  PREVIEW_KIND,
  PreviewAction,
  PreviewKind,
} from '../../preview-gate/domain/preview-action.type';
import { PRIORITY_CARD_CLEARED_TEXT } from '../../slack/format/priority-record.formatter';
import { PriorityRecordException } from '../domain/priority-record.exception';
import { PriorityRecordErrorCode } from '../domain/priority-record-error-code.enum';

// 승인하지 않은 카드의 내용을 비운다. 취소는 비우기에 성공해야 진행되고(cleansBeforeCancel),
// 만료는 실패하면 스위퍼가 PENDING 으로 되돌려 다음 회차에 다시 한다.
@Injectable()
export class PriorityRecordCanceller implements PreviewCanceller {
  readonly kind: PreviewKind = PREVIEW_KIND.PRIORITY_RECORD;
  readonly cleansBeforeCancel = true;

  constructor(
    @Inject(PREVIEW_ACTION_REPOSITORY_PORT)
    private readonly previewRepository: PreviewActionRepositoryPort,
  ) {}

  async onCancel(preview: PreviewAction): Promise<void> {
    try {
      await this.previewRepository.clearContent({
        id: preview.id,
        previewText: PRIORITY_CARD_CLEARED_TEXT,
      });
    } catch {
      // 부르는 쪽이 이 문구를 로그에 남긴다. DB 오류 원문은 싣지 않는다.
      throw new PriorityRecordException({
        code: PriorityRecordErrorCode.CLEAR_FAILED,
        message: '우선순위 기록 카드 내용 비우기 실패',
      });
    }
  }
}
