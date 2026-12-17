import { Inject, Injectable } from '@nestjs/common';

import { WorkContextVersionInput } from '../domain/port/work-context.repository.port';
import {
  WORK_CONTEXT_UNIT_OF_WORK_PORT,
  WorkContextUnitOfWorkPort,
} from '../domain/port/work-context.unit-of-work.port';

@Injectable()
export class DeleteWorkContextVersionUsecase {
  constructor(
    @Inject(WORK_CONTEXT_UNIT_OF_WORK_PORT)
    private readonly unitOfWork: WorkContextUnitOfWorkPort,
  ) {}

  async execute(input: WorkContextVersionInput): Promise<boolean> {
    return this.unitOfWork.run(async (transaction) => {
      const head = await transaction.findHead(input);
      if (head === null || input.version >= head) {
        return false;
      }
      const deleted = await transaction.deleteVersion(input);
      if (deleted) {
        await transaction.redactAppliedProposals(input);
      }
      return deleted;
    });
  }
}
