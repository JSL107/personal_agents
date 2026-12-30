import { Module } from '@nestjs/common';

import { LoopbackOnlyGuard } from '../common/guard/loopback-only.guard';
import { PreparePriorityCardUsecase } from './application/prepare-priority-card.usecase';
import { PriorityRecordConsoleService } from './application/priority-record-console.service';
import { PriorityRecordController } from './interface/priority-record.controller';
import { PriorityRecordModule } from './priority-record.module';

// 콘솔 「우선순위」 탭의 API 와, Slack 과 함께 쓰는 카드 만들기. PreviewGate 는 전역이라 import 하지 않는다.
// PriorityRecordModule 과 나눈 이유는 그 모듈의 주석(순환) 참고.
@Module({
  imports: [PriorityRecordModule],
  controllers: [PriorityRecordController],
  providers: [
    LoopbackOnlyGuard,
    PreparePriorityCardUsecase,
    PriorityRecordConsoleService,
  ],
  exports: [PreparePriorityCardUsecase],
})
export class PriorityRecordConsoleModule {}
