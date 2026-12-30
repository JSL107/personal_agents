import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { PRIORITY_RECORD_REPOSITORY_PORT } from './domain/port/priority-record.repository.port';
import { PriorityRecordPrismaRepository } from './infrastructure/priority-record.prisma.repository';

// 저장소만 담는다. PreviewGateModule.forRoot 가 applier 를 위해 이 모듈을 import 하므로, PreviewGate 를
// 쓰는 HandlePriorityRecordCommandUsecase 를 여기 넣으면 순환한다(ProductGoalModule 과 같은 이유).
@Module({
  imports: [PrismaModule],
  providers: [
    {
      provide: PRIORITY_RECORD_REPOSITORY_PORT,
      useClass: PriorityRecordPrismaRepository,
    },
  ],
  exports: [PRIORITY_RECORD_REPOSITORY_PORT],
})
export class PriorityRecordModule {}
