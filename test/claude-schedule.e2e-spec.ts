import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';

import { AllExceptionsFilter } from '../src/common/filter/all-exceptions.filter';
import { LoopbackOnlyGuard } from '../src/common/guard/loopback-only.guard';
import { SyncClaudeScheduleUsecase } from '../src/schedule/application/sync-claude-schedule.usecase';
import { SCHEDULE_REPOSITORY_PORT } from '../src/schedule/domain/port/schedule.repository.port';
import {
  ScheduleCategory,
  ScheduleSource,
} from '../src/schedule/domain/schedule.type';
import { ClaudeScheduleController } from '../src/schedule/interface/claude-schedule.controller';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('ClaudeScheduleController HTTP', () => {
  let app: INestApplication;
  const repository = {
    upsertClaudeSchedule: jest.fn().mockImplementation((input) => ({
      id: 17,
      ...input,
    })),
    deleteClaudeSchedule: jest.fn().mockResolvedValue(1),
    deleteClaudeSession: jest.fn().mockResolvedValue(2),
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [ClaudeScheduleController],
      providers: [
        SyncClaudeScheduleUsecase,
        LoopbackOnlyGuard,
        { provide: SCHEDULE_REPOSITORY_PORT, useValue: repository },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              if (key === 'CONSOLE_OWNER_SLACK_USER_ID') {
                return 'U_OWNER';
              }
              if (key === 'SCHEDULE_WORK_GITHUB_OWNERS') {
                return 'schoolbell-e';
              }
              return undefined;
            },
          },
        },
      ],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('PUT 세션 예약은 업무 remote 를 분류하고 같은 작업 키로 저장한다', async () => {
    await request(app.getHttpServer())
      .put('/v1/console/claude-schedules')
      .send({
        kind: 'session',
        taskId: 'task-1',
        sessionId: SESSION_ID,
        title: '🤖 배포 확인',
        dueDate: '2026-12-02',
        dueTime: '15:00',
        repoRemote: 'git@github.com:schoolbell-e/app.git',
      })
      .expect(200);

    expect(repository.upsertClaudeSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        slackUserId: 'U_OWNER',
        source: ScheduleSource.CLAUDE_SESSION,
        sourceKey: JSON.stringify([SESSION_ID, 'task-1']),
        category: ScheduleCategory.WORK,
      }),
    );
  });

  it('PUT 은 없는 날짜와 선언되지 않은 필드를 거부한다', async () => {
    await request(app.getHttpServer())
      .put('/v1/console/claude-schedules')
      .send({
        kind: 'cloud',
        taskId: 'task-1',
        title: '예약',
        dueDate: '2026-02-30',
      })
      .expect(400);
    await request(app.getHttpServer())
      .put('/v1/console/claude-schedules')
      .send({
        kind: 'cloud',
        taskId: 'task-1',
        title: '예약',
        dueDate: '2026-12-02',
        category: 'WORK',
      })
      .expect(400);
    expect(repository.upsertClaudeSchedule).not.toHaveBeenCalled();
  });

  it('DELETE 작업은 지정 출처와 작업 키만 삭제한다', async () => {
    await request(app.getHttpServer())
      .delete('/v1/console/claude-schedules')
      .query({ kind: 'cloud', taskId: 'routine-1' })
      .expect(204, '');

    expect(repository.deleteClaudeSchedule).toHaveBeenCalledWith({
      slackUserId: 'U_OWNER',
      source: ScheduleSource.CLAUDE_CLOUD,
      sourceKey: 'routine-1',
    });
  });

  it('DELETE 세션은 그 세션의 예약 키 접두어만 삭제한다', async () => {
    await request(app.getHttpServer())
      .delete('/v1/console/claude-sessions/' + SESSION_ID)
      .expect(204, '');

    expect(repository.deleteClaudeSession).toHaveBeenCalledWith({
      slackUserId: 'U_OWNER',
      sourceKeyPrefix: '["' + SESSION_ID + '",',
    });
  });

  it('DELETE 세션 ID 가 공백이면 400 을 반환한다', async () => {
    await request(app.getHttpServer())
      .delete('/v1/console/claude-sessions/%20%20')
      .expect(400);

    expect(repository.deleteClaudeSession).not.toHaveBeenCalled();
  });

  it('UUID가 아닌 세션 ID는 등록과 삭제에서 거부한다', async () => {
    await request(app.getHttpServer())
      .put('/v1/console/claude-schedules')
      .send({
        kind: 'session',
        taskId: 'task-1',
        sessionId: 'invalid_session',
        title: '예약',
        dueDate: '2026-12-02',
      })
      .expect(400);
    await request(app.getHttpServer())
      .delete('/v1/console/claude-schedules')
      .query({
        kind: 'session',
        taskId: 'task-1',
        sessionId: 'invalid_session',
      })
      .expect(400);
    await request(app.getHttpServer())
      .delete('/v1/console/claude-sessions/invalid_session')
      .expect(400);
    expect(repository.upsertClaudeSchedule).not.toHaveBeenCalled();
    expect(repository.deleteClaudeSchedule).not.toHaveBeenCalled();
    expect(repository.deleteClaudeSession).not.toHaveBeenCalled();
  });

  it('PUT 세션 예약에 세션 ID 가 없으면 400 일정 입력 오류를 반환한다', async () => {
    const response = await request(app.getHttpServer())
      .put('/v1/console/claude-schedules')
      .send({
        kind: 'session',
        taskId: 'task-1',
        title: '예약',
        dueDate: '2026-12-02',
      })
      .expect(400);

    expect(response.body.code).toBe('SCHEDULE_INPUT_REQUIRED');
    expect(repository.upsertClaudeSchedule).not.toHaveBeenCalled();
  });
});
