import { Inject, Injectable } from '@nestjs/common';

import { getRunVerdictPolarity } from '../../agent-run/domain/run-verdict';
import { ApproveWorkContextProposalInput } from '../domain/port/work-context.repository.port';
import {
  WORK_CONTEXT_UNIT_OF_WORK_PORT,
  WorkContextUnitOfWorkPort,
} from '../domain/port/work-context.unit-of-work.port';
import {
  WorkContextApprovalResult,
  WorkContextProposalStatus,
} from '../domain/work-context.type';
import { WORK_CONTEXT_MAX_BYTES } from '../domain/work-context-load.type';
import { renderWorkContext } from './render-work-context';

@Injectable()
export class ApproveWorkContextProposalUsecase {
  constructor(
    @Inject(WORK_CONTEXT_UNIT_OF_WORK_PORT)
    private readonly unitOfWork: WorkContextUnitOfWorkPort,
  ) {}

  async execute(
    input: ApproveWorkContextProposalInput,
  ): Promise<WorkContextApprovalResult> {
    return this.unitOfWork.run(async (transaction) => {
      const proposal = await transaction.findProposal(input);
      if (!proposal) {
        return { status: WorkContextProposalStatus.REJECTED, version: null };
      }
      if (proposal.status === WorkContextProposalStatus.APPLIED) {
        return {
          status: WorkContextProposalStatus.APPLIED,
          version: proposal.appliedVersion,
        };
      }
      if (proposal.status === WorkContextProposalStatus.REJECTED) {
        return { status: WorkContextProposalStatus.REJECTED, version: null };
      }
      if (proposal.status === WorkContextProposalStatus.EXPIRED) {
        return { status: WorkContextProposalStatus.EXPIRED, version: null };
      }
      if (proposal.status !== WorkContextProposalStatus.PENDING) {
        return { status: WorkContextProposalStatus.STALE, version: null };
      }
      if (!proposal.document) {
        throw new Error('승인할 업무 노트 내용을 찾을 수 없습니다.');
      }
      if (proposal.sourceRunId !== null) {
        const feedback = await transaction.findFeedback({
          ownerUserId: input.ownerUserId,
          agentRunId: proposal.sourceRunId,
        });
        const note = proposal.document.entries.at(-1)?.text;
        const stillCurrent = feedback.some(
          (entry) =>
            getRunVerdictPolarity(entry.verdict) === 'bad' &&
            entry.note === note,
        );
        if (!stillCurrent) {
          await transaction.resolveProposal({
            ...input,
            status: WorkContextProposalStatus.STALE,
            version: null,
          });
          return { status: WorkContextProposalStatus.STALE, version: null };
        }
      }
      if (
        Buffer.byteLength(renderWorkContext(proposal.document), 'utf8') >
        WORK_CONTEXT_MAX_BYTES
      ) {
        throw new Error('업무 노트 크기가 허용 한도를 초과했습니다.');
      }
      const version = proposal.baseVersion + 1;
      const advanced = await transaction.advanceHead({
        ownerUserId: input.ownerUserId,
        baseVersion: proposal.baseVersion,
      });
      if (!advanced) {
        const current = await transaction.findProposal(input);
        if (current?.status === WorkContextProposalStatus.APPLIED) {
          return {
            status: WorkContextProposalStatus.APPLIED,
            version: current.appliedVersion,
          };
        }
        if (current?.status === WorkContextProposalStatus.REJECTED) {
          return { status: WorkContextProposalStatus.REJECTED, version: null };
        }
        if (current?.status === WorkContextProposalStatus.EXPIRED) {
          return { status: WorkContextProposalStatus.EXPIRED, version: null };
        }
        await transaction.resolveProposal({
          ...input,
          status: WorkContextProposalStatus.STALE,
          version: null,
        });
        return { status: WorkContextProposalStatus.STALE, version: null };
      }
      await transaction.saveVersion({
        ownerUserId: input.ownerUserId,
        version,
        document: proposal.document,
      });
      const resolved = await transaction.resolveProposal({
        ...input,
        status: WorkContextProposalStatus.APPLIED,
        version,
      });
      if (!resolved) {
        throw new Error('업무 노트 제안의 상태가 변경됐습니다.');
      }
      return { status: WorkContextProposalStatus.APPLIED, version };
    });
  }
}
