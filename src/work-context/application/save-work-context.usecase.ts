import { Inject, Injectable } from '@nestjs/common';

import {
  CreateDirectProposalInput,
  WORK_CONTEXT_REPOSITORY_PORT,
  WorkContextRepositoryPort,
} from '../domain/port/work-context.repository.port';
import {
  WorkContextApprovalResult,
  WorkContextProposalStatus,
} from '../domain/work-context.type';
import { WorkContextStaleBaseError } from '../domain/work-context-stale-base.error';
import { ApproveWorkContextProposalUsecase } from './approve-work-context-proposal.usecase';

@Injectable()
export class SaveWorkContextUsecase {
  constructor(
    @Inject(WORK_CONTEXT_REPOSITORY_PORT)
    private readonly repository: WorkContextRepositoryPort,
    private readonly approve: ApproveWorkContextProposalUsecase,
  ) {}

  async execute(
    input: CreateDirectProposalInput,
  ): Promise<WorkContextApprovalResult> {
    try {
      const proposalId = await this.repository.createDirectProposal(input);
      return await this.approve.execute({
        ownerUserId: input.ownerUserId,
        proposalId,
      });
    } catch (error) {
      if (error instanceof WorkContextStaleBaseError) {
        return { status: WorkContextProposalStatus.STALE, version: null };
      }
      throw error;
    }
  }
}
