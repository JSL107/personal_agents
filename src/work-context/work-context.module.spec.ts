import { Test } from '@nestjs/testing';

import { PrismaService } from '../prisma/prisma.service';
import { ApproveWorkContextProposalUsecase } from './application/approve-work-context-proposal.usecase';
import { CloseWorkContextProposalUsecase } from './application/close-work-context-proposal.usecase';
import { WORK_CONTEXT_REPOSITORY_PORT } from './domain/port/work-context.repository.port';
import { WorkContextModule } from './work-context.module';

it('業務ノートの保存と承認・拒否を同じモジュールから利用できる', async () => {
  const module = await Test.createTestingModule({
    imports: [WorkContextModule],
  })
    .overrideProvider(PrismaService)
    .useValue({})
    .compile();

  expect(module.get(WORK_CONTEXT_REPOSITORY_PORT)).toBeDefined();
  expect(module.get(ApproveWorkContextProposalUsecase)).toBeDefined();
  expect(module.get(CloseWorkContextProposalUsecase)).toBeDefined();
  await module.close();
});
