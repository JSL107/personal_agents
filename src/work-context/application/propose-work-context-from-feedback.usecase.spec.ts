import { ConfigService } from '@nestjs/config';

import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { WorkContextRepositoryPort } from '../domain/port/work-context.repository.port';
import { ProposeWorkContextFromFeedbackUsecase } from './propose-work-context-from-feedback.usecase';

describe('피드백에서 업무 노트 제안 만들기', () => {
  it('이유가 있으면 승인 전의 제안과 카드를 만들고 활성 노트는 수정하지 않는다', async () => {
    const repository = {
      findActive: jest.fn().mockResolvedValue(null),
      createFeedbackProposal: jest
        .fn()
        .mockResolvedValue({ proposalId: 7, previewId: 'card-id' }),
    } as unknown as WorkContextRepositoryPort;
    const preview = {
      execute: jest.fn().mockResolvedValue({
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 60000),
      }),
    } as unknown as CreatePreviewUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const usecase = new ProposeWorkContextFromFeedbackUsecase(
      repository,
      preview,
      config,
    );
    const result = await usecase.execute({
      ownerUserId: 'owner',
      agentRunId: 42,
      note: '개인 PR은 내 일입니다',
      requestId: '1730000000.000001',
    });
    expect(result).toBe(true);
    expect(repository.createFeedbackProposal).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerUserId: 'owner',
        baseVersion: 0,
        document: {
          entries: [
            {
              text: '개인 PR은 내 일입니다',
              source: '피드백 #42',
              scope: 'agent-run:42',
            },
          ],
          rules: [],
        },
      }),
    );
    expect(preview.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'card-id',
        slackUserId: 'owner',
        kind: 'WORK_CONTEXT_NOTE',
        payload: { proposalId: 7 },
      }),
    );
  });

  it('이유가 없거나 소유자가 아니면 제안하지 않는다', async () => {
    const repository = {
      findActive: jest.fn(),
      createFeedbackProposal: jest.fn(),
    } as unknown as WorkContextRepositoryPort;
    const preview = { execute: jest.fn() } as unknown as CreatePreviewUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const usecase = new ProposeWorkContextFromFeedbackUsecase(
      repository,
      preview,
      config,
    );
    expect(
      await usecase.execute({
        ownerUserId: 'owner',
        agentRunId: 42,
        note: '',
        requestId: '1730000000.000001',
      }),
    ).toBe(false);
    expect(
      await usecase.execute({
        ownerUserId: 'other',
        agentRunId: 42,
        note: '수정',
        requestId: '1730000000.000001',
      }),
    ).toBe(false);
    expect(repository.createFeedbackProposal).not.toHaveBeenCalled();
  });
});
