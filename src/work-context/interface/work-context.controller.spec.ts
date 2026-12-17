import { ConfigService } from '@nestjs/config';

import { DeleteWorkContextVersionUsecase } from '../application/delete-work-context-version.usecase';
import { DeleteWorkCorrectionUsecase } from '../application/delete-work-correction.usecase';
import { ReadWorkCorrectionUsecase } from '../application/read-work-correction.usecase';
import { SaveWorkContextUsecase } from '../application/save-work-context.usecase';
import { SaveWorkCorrectionUsecase } from '../application/save-work-correction.usecase';
import { WorkContextRepositoryPort } from '../domain/port/work-context.repository.port';
import { WorkCorrectionChoice } from '../domain/work-context.type';
import { WorkContextController } from './work-context.controller';

describe('콘솔 업무 노트', () => {
  it('요청 본문의 사용자 ID 대신 서버에 설정된 사용자의 노트를 저장한다', async () => {
    const repository = {} as WorkContextRepositoryPort;
    const save = {
      execute: jest.fn().mockResolvedValue({ status: 'APPLIED', version: 1 }),
    } as unknown as SaveWorkContextUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const controller = new WorkContextController(
      config,
      repository,
      save,
      {} as DeleteWorkContextVersionUsecase,
      {} as ReadWorkCorrectionUsecase,
      {} as SaveWorkCorrectionUsecase,
      {} as DeleteWorkCorrectionUsecase,
    );

    await controller.save({
      ownerUserId: 'someone-else',
      baseVersion: 0,
      requestId: 'save-1',
      document: { entries: [{ text: '내 역할' }], rules: [] },
    });

    expect(save.execute).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      baseVersion: 0,
      requestId: 'save-1',
      document: { entries: [{ text: '내 역할' }], rules: [] },
    });
    expect(config.get).toHaveBeenCalledWith('CONSOLE_OWNER_SLACK_USER_ID');
  });

  it('잘못된 문서나 버전은 저장하지 않는다', async () => {
    const repository = {} as WorkContextRepositoryPort;
    const save = { execute: jest.fn() } as unknown as SaveWorkContextUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const controller = new WorkContextController(
      config,
      repository,
      save,
      {} as DeleteWorkContextVersionUsecase,
      {} as ReadWorkCorrectionUsecase,
      {} as SaveWorkCorrectionUsecase,
      {} as DeleteWorkCorrectionUsecase,
    );

    await expect(
      controller.save({ baseVersion: -1, document: {} }),
    ).rejects.toThrow();
    expect(save.execute).not.toHaveBeenCalled();
  });

  it('허용 크기를 넘는 노트는 저장하지 않고 알려준다', async () => {
    const repository = {} as WorkContextRepositoryPort;
    const save = { execute: jest.fn() } as unknown as SaveWorkContextUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const controller = new WorkContextController(
      config,
      repository,
      save,
      {} as DeleteWorkContextVersionUsecase,
      {} as ReadWorkCorrectionUsecase,
      {} as SaveWorkCorrectionUsecase,
      {} as DeleteWorkCorrectionUsecase,
    );
    await expect(
      controller.save({
        baseVersion: 0,
        requestId: 'save-2',
        document: { entries: [{ text: '가'.repeat(3000) }], rules: [] },
      }),
    ).rejects.toThrow('크기');
    expect(save.execute).not.toHaveBeenCalled();
  });

  it('이전 버전 조회와 삭제는 서버에 설정된 사용자에 한정한다', async () => {
    const repository = {
      findVersions: jest
        .fn()
        .mockResolvedValue({ items: [], nextBefore: null }),
      findVersion: jest.fn().mockResolvedValue(null),
    } as unknown as WorkContextRepositoryPort;
    const deleteVersion = {
      execute: jest.fn().mockResolvedValue(true),
    } as unknown as DeleteWorkContextVersionUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const controller = new WorkContextController(
      config,
      repository,
      {} as SaveWorkContextUsecase,
      deleteVersion,
      {} as ReadWorkCorrectionUsecase,
      {} as SaveWorkCorrectionUsecase,
      {} as DeleteWorkCorrectionUsecase,
    );
    await controller.versions();
    await controller.version('2');
    await controller.deleteVersion('2');
    expect(repository.findVersions).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      before: null,
    });
    expect(repository.findVersion).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      version: 2,
    });
    expect(deleteVersion.execute).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      version: 2,
    });
    await expect(controller.deleteVersion('2a')).rejects.toThrow();
  });

  it('보고 항목 정정은 서버 소유자와 경로의 목록·항목만 사용한다', async () => {
    const read = {
      report: jest.fn().mockResolvedValue(null),
      item: jest.fn().mockResolvedValue(null),
    } as unknown as ReadWorkCorrectionUsecase;
    const correct = {
      execute: jest.fn().mockResolvedValue({ status: 'APPLIED', version: 1 }),
    } as unknown as SaveWorkCorrectionUsecase;
    const config = {
      get: jest.fn().mockReturnValue('owner'),
    } as unknown as ConfigService;
    const controller = new WorkContextController(
      config,
      {} as WorkContextRepositoryPort,
      {} as SaveWorkContextUsecase,
      {} as DeleteWorkContextVersionUsecase,
      read,
      correct,
      {} as DeleteWorkCorrectionUsecase,
    );

    await controller.report('2026-12-16');
    await controller.reportItem({ reportListId: '8', scheduleItemId: '91' });
    await controller.correctReportItem(
      { reportListId: '8', scheduleItemId: '91' },
      {
        ownerUserId: 'someone-else',
        itemId: 'schedule:1234',
        reportRunId: 999,
        signalRevision: 'revision-1',
        expectedVersion: 0,
        requestId: 'request-1',
        choice: WorkCorrectionChoice.NOT_MINE,
        note: null,
      },
    );

    expect(read.report).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      kstDate: '2026-12-16',
    });
    expect(read.item).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      reportListId: 8,
      scheduleItemId: 91,
    });
    expect(correct.execute).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      itemId: 'schedule:91',
      reportRunId: 8,
      signalRevision: 'revision-1',
      expectedVersion: 0,
      requestId: 'request-1',
      choice: WorkCorrectionChoice.NOT_MINE,
      note: null,
    });
  });

  it('잘못된 보고 날짜·식별자·정정 선택은 저장하지 않는다', async () => {
    const correct = {
      execute: jest.fn(),
    } as unknown as SaveWorkCorrectionUsecase;
    const controller = new WorkContextController(
      { get: jest.fn().mockReturnValue('owner') } as unknown as ConfigService,
      {} as WorkContextRepositoryPort,
      {} as SaveWorkContextUsecase,
      {} as DeleteWorkContextVersionUsecase,
      {} as ReadWorkCorrectionUsecase,
      correct,
      {} as DeleteWorkCorrectionUsecase,
    );
    await expect(controller.report('2026-02-30')).rejects.toThrow();
    await expect(
      controller.reportItem({ reportListId: '02', scheduleItemId: '1' }),
    ).rejects.toThrow();
    await expect(
      controller.correctReportItem(
        { reportListId: '1', scheduleItemId: '1' },
        {
          signalRevision: 'revision-1',
          expectedVersion: 0,
          requestId: 'request-1',
          choice: 'OTHER',
          note: null,
        },
      ),
    ).rejects.toThrow();
    expect(correct.execute).not.toHaveBeenCalled();
  });

  it('정정 이력 삭제는 경로의 항목과 서버 소유자에만 적용한다', async () => {
    const deletion = {
      execute: jest.fn().mockResolvedValue({
        status: 'APPLIED',
        version: 2,
        scope: 'ALL_ITEM_CORRECTIONS',
      }),
    } as unknown as DeleteWorkCorrectionUsecase;
    const controller = new WorkContextController(
      { get: jest.fn().mockReturnValue('owner') } as unknown as ConfigService,
      {} as WorkContextRepositoryPort,
      {} as SaveWorkContextUsecase,
      {} as DeleteWorkContextVersionUsecase,
      {} as ReadWorkCorrectionUsecase,
      {} as SaveWorkCorrectionUsecase,
      deletion,
    );
    await controller.deleteReportItemCorrections(
      { reportListId: '8', scheduleItemId: '91' },
      {
        ownerUserId: 'someone-else',
        itemId: 'schedule:123',
        reportRunId: 123,
        expectedVersion: 1,
        signalRevision: null,
        requestId: 'delete-1',
      },
    );
    expect(deletion.execute).toHaveBeenCalledWith({
      ownerUserId: 'owner',
      itemId: 'schedule:91',
      reportRunId: 8,
      expectedVersion: 1,
      signalRevision: null,
      requestId: 'delete-1',
    });
    await expect(
      controller.deleteReportItemCorrections(
        { reportListId: '8', scheduleItemId: '91' },
        { expectedVersion: 1, signalRevision: null, requestId: '../bad' },
      ),
    ).rejects.toThrow();
    expect(deletion.execute).toHaveBeenCalledTimes(1);
  });
});
