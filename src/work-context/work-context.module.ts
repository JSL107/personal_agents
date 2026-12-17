import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { LoopbackOnlyGuard } from '../common/guard/loopback-only.guard';
import { ConsoleReadGuard } from '../console/interface/console-read.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { ApproveWorkContextProposalUsecase } from './application/approve-work-context-proposal.usecase';
import { CloseWorkContextProposalUsecase } from './application/close-work-context-proposal.usecase';
import { DeleteWorkContextVersionUsecase } from './application/delete-work-context-version.usecase';
import { DeleteWorkCorrectionUsecase } from './application/delete-work-correction.usecase';
import { ReadWorkContextUsecase } from './application/read-work-context.usecase';
import { ReadWorkCorrectionUsecase } from './application/read-work-correction.usecase';
import { SaveWorkContextUsecase } from './application/save-work-context.usecase';
import { SaveWorkCorrectionUsecase } from './application/save-work-correction.usecase';
import { WORK_CONTEXT_REPOSITORY_PORT } from './domain/port/work-context.repository.port';
import { WORK_CONTEXT_UNIT_OF_WORK_PORT } from './domain/port/work-context.unit-of-work.port';
import { WorkContextPrismaRepository } from './infrastructure/work-context.prisma.repository';
import { WorkContextPrismaUnitOfWork } from './infrastructure/work-context.prisma.unit-of-work';
import { WorkContextController } from './interface/work-context.controller';

@Module({
  imports: [ConfigModule, PrismaModule],
  controllers: [WorkContextController],
  providers: [
    ConsoleReadGuard,
    LoopbackOnlyGuard,
    {
      provide: WORK_CONTEXT_REPOSITORY_PORT,
      useClass: WorkContextPrismaRepository,
    },
    {
      provide: WORK_CONTEXT_UNIT_OF_WORK_PORT,
      useClass: WorkContextPrismaUnitOfWork,
    },
    ApproveWorkContextProposalUsecase,
    DeleteWorkContextVersionUsecase,
    DeleteWorkCorrectionUsecase,
    ReadWorkContextUsecase,
    ReadWorkCorrectionUsecase,
    CloseWorkContextProposalUsecase,
    SaveWorkContextUsecase,
    SaveWorkCorrectionUsecase,
  ],
  exports: [
    WORK_CONTEXT_REPOSITORY_PORT,
    ApproveWorkContextProposalUsecase,
    ReadWorkContextUsecase,
    CloseWorkContextProposalUsecase,
  ],
})
export class WorkContextModule {}
