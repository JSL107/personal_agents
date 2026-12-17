import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { isRecord } from '../../common/util/type-guard.util';
import {
  PREVIEW_CANCEL_REASON,
  PreviewCanceller,
  PreviewCancelReason,
} from '../../preview-gate/domain/port/preview-canceller.port';
import {
  PREVIEW_KIND,
  PreviewAction,
} from '../../preview-gate/domain/preview-action.type';
import { CloseWorkContextProposalUsecase } from '../application/close-work-context-proposal.usecase';
import { WorkContextProposalStatus } from '../domain/work-context.type';

@Injectable()
export class WorkContextPreviewCanceller implements PreviewCanceller {
  readonly kind = PREVIEW_KIND.WORK_CONTEXT_NOTE;

  constructor(
    private readonly close: CloseWorkContextProposalUsecase,
    private readonly config: ConfigService,
  ) {}

  // eslint-disable-next-line no-restricted-syntax -- PreviewCanceller 인터페이스가 인자 순서를 정한다.
  async onCancel(
    preview: PreviewAction,
    reason: PreviewCancelReason,
  ): Promise<void> {
    const ownerUserId = this.config
      .get<string>('CONSOLE_OWNER_SLACK_USER_ID')
      ?.trim();
    if (!ownerUserId || preview.slackUserId !== ownerUserId) {
      return;
    }
    if (
      !isRecord(preview.payload) ||
      typeof preview.payload.proposalId !== 'number'
    ) {
      return;
    }
    const status =
      reason === PREVIEW_CANCEL_REASON.EXPIRED
        ? WorkContextProposalStatus.EXPIRED
        : WorkContextProposalStatus.REJECTED;
    await this.close.execute({
      ownerUserId,
      proposalId: preview.payload.proposalId,
      status,
    });
  }
}
