import { Inject, Injectable } from '@nestjs/common';

import { ApproveWorkContextProposalInput } from '../domain/port/work-context.repository.port';
import {
  WORK_CONTEXT_UNIT_OF_WORK_PORT,
  WorkContextUnitOfWorkPort,
} from '../domain/port/work-context.unit-of-work.port';
import {
  WorkContextApprovalResult,
  WorkContextProposalStatus,
} from '../domain/work-context.type';

interface CloseProposalInput extends ApproveWorkContextProposalInput {
  status:
    | WorkContextProposalStatus.REJECTED
    | WorkContextProposalStatus.EXPIRED;
}

@Injectable()
export class CloseWorkContextProposalUsecase {
  constructor(
    @Inject(WORK_CONTEXT_UNIT_OF_WORK_PORT)
    private readonly unitOfWork: WorkContextUnitOfWorkPort,
  ) {}

  async execute(input: CloseProposalInput): Promise<WorkContextApprovalResult> {
    return this.unitOfWork.run(async (transaction) => {
      const proposal = await transaction.findProposal(input);
      if (!proposal || proposal.status === WorkContextProposalStatus.REJECTED) {
        return { status: WorkContextProposalStatus.REJECTED, version: null };
      }
      if (proposal.status === WorkContextProposalStatus.EXPIRED) {
        return { status: WorkContextProposalStatus.EXPIRED, version: null };
      }
      if (proposal.status === WorkContextProposalStatus.APPLIED) {
        return {
          status: WorkContextProposalStatus.APPLIED,
          version: proposal.appliedVersion,
        };
      }
      if (proposal.status !== WorkContextProposalStatus.PENDING) {
        return { status: WorkContextProposalStatus.STALE, version: null };
      }
      const resolved = await transaction.resolveProposal({
        ...input,
        status: input.status,
        version: null,
      });
      if (!resolved) {
        throw new Error('업무 노트 제안의 상태가 변경됐습니다.');
      }
      return { status: input.status, version: null };
    });
  }
}
