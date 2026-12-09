import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { ScheduleRepositoryPort } from '../domain/port/schedule.repository.port';
import { ScheduleException } from '../domain/schedule.exception';
import { ScheduleCategory, ScheduleSource } from '../domain/schedule.type';
import { ScheduleErrorCode } from '../domain/schedule-error-code.enum';
import {
  ClaudeScheduleKind,
  SyncClaudeScheduleUsecase,
} from './sync-claude-schedule.usecase';

describe('SyncClaudeScheduleUsecase', () => {
  const upsertClaudeSchedule = jest.fn();
  const deleteClaudeSchedule = jest.fn();
  const deleteClaudeSession = jest.fn();
  const repository = stubOf<ScheduleRepositoryPort>({
    upsertClaudeSchedule,
    deleteClaudeSchedule,
    deleteClaudeSession,
  });
  const configService = stubOf<ConfigService>({
    get: jest.fn().mockReturnValue('schoolbell-e'),
  });
  const usecase = new SyncClaudeScheduleUsecase(repository, configService);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('업무 저장소의 세션 예약을 출처와 충돌 없는 키로 등록한다', async () => {
    await usecase.upsert({
      kind: ClaudeScheduleKind.SESSION,
      taskId: 'a:b',
      sessionId: 'session',
      slackUserId: 'U1',
      title: '배포 확인',
      dueDate: { year: 2026, month: 12, day: 2 },
      dueTime: '15:00',
      repoRemote: 'git@github.com:schoolbell-e/app.git',
    });

    expect(upsertClaudeSchedule).toHaveBeenCalledWith({
      slackUserId: 'U1',
      source: ScheduleSource.CLAUDE_SESSION,
      sourceKey: '["session","a:b"]',
      category: ScheduleCategory.WORK,
      title: '배포 확인',
      dueDate: new Date('2026-12-02T00:00:00.000Z'),
      dueTime: '15:00',
      memo: undefined,
    });
  });

  it('다른 소유자의 클라우드 루틴은 개인 일정으로 등록한다', async () => {
    await usecase.upsert({
      kind: ClaudeScheduleKind.CLOUD,
      taskId: 'routine-1',
      slackUserId: 'U1',
      title: '개인 예약',
      dueDate: { year: 2026, month: 12, day: 2 },
      repoRemote: 'https://github.com/other/app.git',
    });

    expect(upsertClaudeSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        source: ScheduleSource.CLAUDE_CLOUD,
        sourceKey: 'routine-1',
        category: ScheduleCategory.PERSONAL,
      }),
    );
  });

  it('세션 삭제는 같은 세션 키 접두어와 세션 출처만 대상으로 한다', async () => {
    await usecase.deleteSession({ slackUserId: 'U1', sessionId: 'abc' });

    expect(deleteClaudeSession).toHaveBeenCalledWith({
      slackUserId: 'U1',
      sourceKeyPrefix: '["abc",',
    });
  });

  it('클라우드 삭제 요청에 세션 ID 가 섞이면 거부한다', async () => {
    await expect(
      usecase.delete({
        kind: ClaudeScheduleKind.CLOUD,
        taskId: 'routine-1',
        sessionId: 'abc',
        slackUserId: 'U1',
      }),
    ).rejects.toMatchObject({
      errorCode: ScheduleErrorCode.INPUT_REQUIRED,
      status: 'BAD_REQUEST',
    });
    expect(deleteClaudeSchedule).not.toHaveBeenCalled();
  });

  it('세션 예약에 세션 ID 가 없으면 일정 입력 예외를 반환한다', async () => {
    await expect(
      usecase.upsert({
        kind: ClaudeScheduleKind.SESSION,
        taskId: 'task-1',
        slackUserId: 'U1',
        title: '예약',
        dueDate: { year: 2026, month: 12, day: 2 },
      }),
    ).rejects.toBeInstanceOf(ScheduleException);
    expect(upsertClaudeSchedule).not.toHaveBeenCalled();
  });
});
