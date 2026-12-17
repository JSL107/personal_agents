import { Inject, Injectable } from '@nestjs/common';

import {
  FindCorrectionItemInput,
  FindCorrectionReportInput,
  WORK_CONTEXT_UNIT_OF_WORK_PORT,
  WorkContextUnitOfWorkPort,
  WorkCorrectionReport,
  WorkCorrectionReportItem,
} from '../domain/port/work-context.unit-of-work.port';

@Injectable()
export class ReadWorkCorrectionUsecase {
  constructor(
    @Inject(WORK_CONTEXT_UNIT_OF_WORK_PORT)
    private readonly unitOfWork: WorkContextUnitOfWorkPort,
  ) {}

  async report(
    input: FindCorrectionReportInput,
  ): Promise<WorkCorrectionReport | null> {
    const report = await this.unitOfWork.run((transaction) =>
      transaction.findCorrectionReport(input),
    );
    return report;
  }

  async item(
    input: FindCorrectionItemInput,
  ): Promise<WorkCorrectionReportItem | null> {
    const item = await this.unitOfWork.run((transaction) =>
      transaction.findCorrectionItem(input),
    );
    return item;
  }
}
