import { ConfigService } from '@nestjs/config';

import { PREVIEW_CANCEL_REASON } from '../../preview-gate/domain/port/preview-canceller.port';
import { CloseWorkContextProposalUsecase } from '../application/close-work-context-proposal.usecase';
import { WorkContextPreviewCanceller } from './work-context.preview-canceller';

describe('업무 노트 제안 취소', () => {
  it.each([
    [PREVIEW_CANCEL_REASON.CANCELLED, 'REJECTED'],
    [PREVIEW_CANCEL_REASON.EXPIRED, 'EXPIRED'],
  ])('%s 상태를 %s로 구분한다', async (reason, status) => {
    const close = {
      execute: jest.fn().mockResolvedValue({}),
    } as unknown as CloseWorkContextProposalUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const canceller = new WorkContextPreviewCanceller(close, config);
    await canceller.onCancel(
      { slackUserId: 'owner', payload: { proposalId: 1 } } as never,
      reason,
    );
    expect(close.execute).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      proposalId: 1,
      status,
    });
  });
});
