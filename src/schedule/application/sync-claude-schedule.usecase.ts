import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { plainDateToUtcDate } from '../domain/parse-due-date';
import {
  SCHEDULE_REPOSITORY_PORT,
  ScheduleRepositoryPort,
} from '../domain/port/schedule.repository.port';
import { ScheduleException } from '../domain/schedule.exception';
import {
  PlainDate,
  ScheduleItemRecord,
  ScheduleSource,
} from '../domain/schedule.type';
import { resolveScheduleCategory } from '../domain/schedule-category';
import { ScheduleErrorCode } from '../domain/schedule-error-code.enum';

export enum ClaudeScheduleKind {
  SESSION = 'session',
  CLOUD = 'cloud',
}

export interface ClaudeScheduleIdentity {
  kind: ClaudeScheduleKind;
  taskId: string;
  sessionId?: string;
}

export interface SyncClaudeScheduleInput extends ClaudeScheduleIdentity {
  slackUserId: string;
  repoRemote?: string;
  title: string;
  dueDate: PlainDate;
  dueTime?: string;
  memo?: string;
}

export interface DeleteClaudeScheduleRequest extends ClaudeScheduleIdentity {
  slackUserId: string;
}

export interface DeleteClaudeSessionRequest {
  slackUserId: string;
  sessionId: string;
}

const sourceFor = (
  kind: ClaudeScheduleKind,
): ScheduleSource.CLAUDE_SESSION | ScheduleSource.CLAUDE_CLOUD =>
  kind === ClaudeScheduleKind.SESSION
    ? ScheduleSource.CLAUDE_SESSION
    : ScheduleSource.CLAUDE_CLOUD;

const keyFor = (identity: ClaudeScheduleIdentity): string => {
  if (identity.kind === ClaudeScheduleKind.SESSION) {
    if (!identity.sessionId?.trim()) {
      throw new ScheduleException({
        code: ScheduleErrorCode.INPUT_REQUIRED,
        status: DomainStatus.BAD_REQUEST,
        message: '세션 예약에는 sessionId 가 필요합니다.',
      });
    }
    return JSON.stringify([identity.sessionId, identity.taskId]);
  }
  if (identity.sessionId !== undefined) {
    throw new ScheduleException({
      code: ScheduleErrorCode.INPUT_REQUIRED,
      status: DomainStatus.BAD_REQUEST,
      message: '클라우드 루틴에는 sessionId 를 보낼 수 없습니다.',
    });
  }
  return identity.taskId;
};

@Injectable()
export class SyncClaudeScheduleUsecase {
  constructor(
    @Inject(SCHEDULE_REPOSITORY_PORT)
    private readonly repository: ScheduleRepositoryPort,
    private readonly configService: ConfigService,
  ) {}

  async upsert(input: SyncClaudeScheduleInput): Promise<ScheduleItemRecord> {
    const sourceKey = keyFor(input);
    const source = sourceFor(input.kind);
    const workGithubOwners = (
      this.configService.get<string>('SCHEDULE_WORK_GITHUB_OWNERS') ?? ''
    )
      .split(',')
      .map((owner) => owner.trim())
      .filter(Boolean);
    const category = resolveScheduleCategory({
      source,
      sourceUrl: input.repoRemote,
      isHoliday: false,
      workGithubOwners,
    });
    if (!category) {
      throw new ScheduleException({
        code: ScheduleErrorCode.INPUT_REQUIRED,
        status: DomainStatus.BAD_REQUEST,
        message: '일정 분류를 결정할 수 없습니다.',
      });
    }
    const dueDate = plainDateToUtcDate(input.dueDate);
    return this.repository.upsertClaudeSchedule({
      slackUserId: input.slackUserId,
      source,
      sourceKey,
      category,
      title: input.title,
      dueDate,
      dueTime: input.dueTime,
      memo: input.memo,
    });
  }

  async delete(input: DeleteClaudeScheduleRequest): Promise<number> {
    const sourceKey = keyFor(input);
    const source = sourceFor(input.kind);
    return this.repository.deleteClaudeSchedule({
      slackUserId: input.slackUserId,
      source,
      sourceKey,
    });
  }

  async deleteSession(input: DeleteClaudeSessionRequest): Promise<number> {
    const sourceKeyPrefix = `${JSON.stringify([input.sessionId]).slice(0, -1)},`;
    return this.repository.deleteClaudeSession({
      slackUserId: input.slackUserId,
      sourceKeyPrefix,
    });
  }
}
