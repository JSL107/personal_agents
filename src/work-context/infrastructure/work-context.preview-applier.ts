import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { isRecord } from '../../common/util/type-guard.util';
import { ApplyResult } from '../../preview-gate/domain/apply-result.type';
import {
  ApplyProgress,
  PreviewApplier,
} from '../../preview-gate/domain/port/preview-applier.port';
import {
  PREVIEW_KIND,
  PreviewAction,
} from '../../preview-gate/domain/preview-action.type';
import { ApproveWorkContextProposalUsecase } from '../application/approve-work-context-proposal.usecase';
import { WorkContextProposalStatus } from '../domain/work-context.type';

const APPLIED_STEP = 'work-context-applied';

@Injectable()
export class WorkContextPreviewApplier implements PreviewApplier {
  readonly kind = PREVIEW_KIND.WORK_CONTEXT_NOTE;
  readonly resumable = true;

  constructor(
    private readonly approve: ApproveWorkContextProposalUsecase,
    private readonly config: ConfigService,
  ) {}

  // eslint-disable-next-line no-restricted-syntax -- PreviewApplier 인터페이스가 인자 순서를 정한다.
  async apply(
    preview: PreviewAction,
    progress?: ApplyProgress,
  ): Promise<ApplyResult> {
    const ownerUserId = this.config
      .get<string>('CONSOLE_OWNER_SLACK_USER_ID')
      ?.trim();
    if (!ownerUserId || preview.slackUserId !== ownerUserId) {
      throw new Error('업무 노트 사용자가 일치하지 않습니다.');
    }
    if (!isRecord(preview.payload)) {
      throw new Error('업무 노트 제안 식별자가 올바르지 않습니다.');
    }
    const proposalId = preview.payload.proposalId;
    if (typeof proposalId !== 'number') {
      throw new Error('업무 노트 제안 식별자가 올바르지 않습니다.');
    }
    if (!Number.isSafeInteger(proposalId) || proposalId < 1) {
      throw new Error('업무 노트 제안 식별자가 올바르지 않습니다.');
    }
    const result = await this.approve.execute({
      ownerUserId,
      proposalId,
    });
    if (result.status === WorkContextProposalStatus.APPLIED) {
      if (progress && !progress.done.includes(APPLIED_STEP)) {
        await progress.record(APPLIED_STEP);
      }
      return { message: '업무 노트에 반영했습니다.', artifacts: [] };
    }
    if (result.status === WorkContextProposalStatus.STALE) {
      throw new Error(
        '그동안 업무 노트가 바뀌어 제안을 적용하지 않았습니다. 최신 업무 노트를 확인해 주세요.',
      );
    }
    return {
      message: '업무 노트 제안을 찾을 수 없거나 이미 거절했습니다.',
      artifacts: [],
    };
  }
}
