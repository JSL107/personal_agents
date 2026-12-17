import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { WorkGroupDecisionChoice } from '../domain/work-group-decision';
import { WorkGroupConsoleController } from './work-group-console.controller';

describe('WorkGroupConsoleController', () => {
  const save = { execute: jest.fn() };
  const repository = { findCurrent: jest.fn() };
  const controller = new WorkGroupConsoleController(
    { get: jest.fn().mockReturnValue('owner') } as unknown as ConfigService,
    save as never,
    repository as never,
  );
  const body = {
    key: 'schedule:1,2',
    members: [
      { scheduleItemId: 1, signalRevision: 'a'.repeat(64) },
      { scheduleItemId: 2, signalRevision: 'b'.repeat(64) },
    ],
    choice: WorkGroupDecisionChoice.CONFIRMED,
    requestId: 'request-1',
    expectedVersion: 0,
    ownerUserId: '다른 사용자',
  };

  it('클라이언트 owner는 무시하고 서버의 소유자로 결정을 저장한다', async () => {
    save.execute.mockResolvedValue({ status: 'APPLIED', version: 1 });
    await controller.save({ params: { reportListId: '5' }, body } as never);
    expect(save.execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerUserId: 'owner', reportListId: 5 }),
    );
  });

  it('원본 식별자와 요청이 일치하지 않으면 저장하지 않는다', async () => {
    await expect(
      controller.save({
        params: { reportListId: '5' },
        body: { ...body, key: 'schedule:1,3' },
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('버전 조회는 서버에 설정된 소유자로 제한한다', async () => {
    repository.findCurrent.mockResolvedValue({ version: 3 });
    expect(await controller.version('schedule:1,2')).toEqual({ version: 3 });
    expect(repository.findCurrent).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      groupKey: 'schedule:1,2',
    });
  });
});
