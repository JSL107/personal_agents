import { ConfigService } from '@nestjs/config';

import { ApproveWorkContextProposalUsecase } from '../application/approve-work-context-proposal.usecase';
import { WorkContextPreviewApplier } from './work-context.preview-applier';

describe('업무 노트 승인 카드', () => {
  it('오래된 제안은 적용 성공으로 처리하지 않고 사용자가 알 수 있게 실패한다', async () => {
    const approve = {
      execute: jest.fn().mockResolvedValue({ status: 'STALE', version: null }),
    } as unknown as ApproveWorkContextProposalUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const applier = new WorkContextPreviewApplier(approve, config);
    await expect(
      applier.apply({
        slackUserId: 'owner',
        payload: { proposalId: 42 },
      } as never),
    ).rejects.toThrow('바뀌');
  });
  it('승인된 제안을 적용하고 재개에 필요한 진행 상태를 기록한다', async () => {
    const approve = {
      execute: jest.fn().mockResolvedValue({ status: 'APPLIED', version: 3 }),
    } as unknown as ApproveWorkContextProposalUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const applier = new WorkContextPreviewApplier(approve, config);
    const progress = { done: [], record: jest.fn() };
    await applier.apply(
      { slackUserId: 'owner', payload: { proposalId: 42 } } as never,
      progress,
    );
    expect(approve.execute).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      proposalId: 42,
    });
    expect(progress.record).toHaveBeenCalledWith('work-context-applied');
    expect(applier.resumable).toBe(true);
  });

  it('다른 사용자의 카드나 잘못된 제안 식별자는 적용하지 않는다', async () => {
    const approve = {
      execute: jest.fn(),
    } as unknown as ApproveWorkContextProposalUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const applier = new WorkContextPreviewApplier(approve, config);
    await expect(
      applier.apply({
        slackUserId: 'other',
        payload: { proposalId: 42 },
      } as never),
    ).rejects.toThrow();
    await expect(
      applier.apply({
        slackUserId: 'owner',
        payload: { proposalId: '42' },
      } as never),
    ).rejects.toThrow();
    expect(approve.execute).not.toHaveBeenCalled();
  });
});
