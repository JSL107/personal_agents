import { homedir } from 'node:os';
import { join } from 'node:path';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { getKstDayStartAsUtc } from '../../common/util/kst-date.util';
import {
  WORK_SESSION_TRANSCRIPT_PORT,
  WorkSessionReadDiagnostics,
  WorkSessionTranscriptPort,
} from '../domain/port/work-session-transcript.port';
import { WorkSessionDigest } from '../domain/work-session-digest';

export interface WorkSessionDigestConfig {
  claudeProjectsDir: string;
  codexSessionsDir: string;
}

export const WORK_SESSION_DIGEST_CONFIG = Symbol('WORK_SESSION_DIGEST_CONFIG');

export const defaultWorkSessionDigestConfig = (): WorkSessionDigestConfig => ({
  claudeProjectsDir: join(homedir(), '.claude', 'projects'),
  codexSessionsDir: join(homedir(), '.codex', 'sessions'),
});

// ponytail: 공휴일은 계산하지 않는다. 필요해지면 HOLIDAY_CALENDAR_PORT로 평일 판정을 교체한다.
export const previousWeekdayMorningKst = (now: Date): Date => {
  const start = getKstDayStartAsUtc(0, now.getTime());
  const day = new Date(start.getTime() + 9 * 60 * 60 * 1000).getUTCDay();
  const daysAgo = day === 1 ? 3 : day === 0 ? 2 : day === 6 ? 1 : 1;
  return new Date(
    start.getTime() - daysAgo * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000,
  );
};

export interface ListWorkSessionsParams {
  readonly since: Date;
  readonly slackUserId: string;
  readonly maxFiles?: number;
}

export interface ListWorkSessionsAsyncParams extends ListWorkSessionsParams {
  readonly until?: Date;
}

export interface WorkSessionReadResult extends WorkSessionReadDiagnostics {
  readonly ownerMismatch: boolean;
}

@Injectable()
export class WorkSessionDigestService {
  private readonly logger = new Logger(WorkSessionDigestService.name);

  constructor(
    @Inject(WORK_SESSION_DIGEST_CONFIG)
    private readonly config: WorkSessionDigestConfig,
    private readonly configService: ConfigService,
    @Inject(WORK_SESSION_TRANSCRIPT_PORT)
    private readonly transcript: WorkSessionTranscriptPort,
  ) {}

  // 세션 기록은 이 머신 소유자의 것이다. /today·/worklog 는 호출자 제한이 없어서, 다른 사람이
  // 부른 회차에 실으면 회사 코드 대화가 그 사람 계획에 섞인다. 소유자가 설정되지 않았으면
  // 누구의 것인지 판정할 수 없으므로 읽지 않는다.
  listSince({
    since,
    slackUserId,
    maxFiles,
  }: ListWorkSessionsParams): WorkSessionDigest[] {
    if (!this.isOwner(slackUserId)) {
      return [];
    }
    try {
      return this.transcript.readDigests({
        ...this.config,
        since,
        maxFiles,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `작업 세션 조회 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  // 저녁 회고처럼 하루 전체를 읽는 호출용 — 파일 내용을 비동기로 읽어 이벤트 루프를 막지 않는다.
  async listSinceAsync({
    since,
    until,
    slackUserId,
    maxFiles,
  }: ListWorkSessionsAsyncParams): Promise<WorkSessionDigest[]> {
    if (!this.isOwner(slackUserId)) {
      return [];
    }
    try {
      return await this.transcript.readDigestsAsync({
        ...this.config,
        since,
        until,
        maxFiles,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `작업 세션 조회 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  async listSinceWithDiagnosticsAsync({
    since,
    until,
    slackUserId,
    maxFiles,
  }: ListWorkSessionsAsyncParams): Promise<WorkSessionReadResult> {
    if (!this.isOwner(slackUserId)) {
      return {
        sessions: [],
        failedFileCount: 0,
        scanFailed: false,
        selectionLimited: false,
        ownerMismatch: true,
      };
    }
    try {
      const result = await this.transcript.readDigestsWithDiagnosticsAsync({
        ...this.config,
        since,
        until,
        maxFiles,
      });
      return { ...result, ownerMismatch: false };
    } catch (error: unknown) {
      this.logger.warn(
        `작업 세션 조회 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        sessions: [],
        failedFileCount: 0,
        scanFailed: true,
        selectionLimited: false,
        ownerMismatch: false,
      };
    }
  }

  private isOwner(slackUserId: string): boolean {
    const owner = this.configService
      .get<string>('AUTOPILOT_OWNER_SLACK_USER_ID')
      ?.trim();
    return Boolean(owner) && owner === slackUserId;
  }
}
