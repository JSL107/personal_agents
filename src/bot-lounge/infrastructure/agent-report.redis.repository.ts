import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';

import { isRecord } from '../../common/util/type-guard.util';
import { AgentReport, Participant } from '../domain/bot-lounge';
import { AgentReportPort } from '../domain/port/agent-report.port';

const REPORTS_KEY = 'bot-lounge:agent-reports';
const SEEN_KEY_PREFIX = 'bot-lounge:agent-report-seen:';
const MAX_STORED_REPORTS = 50;
const REPORTS_TTL_SECONDS = 48 * 60 * 60;

// Redis 연결은 DebateSessionRedisRepository 와 함께 쓰고, 종료(quit)는 그쪽이 맡는다.
const isParticipant = (value: unknown): value is Participant =>
  value === Participant.PICKLE || value === Participant.DOT;

export class AgentReportRedisRepository implements AgentReportPort {
  private readonly logger = new Logger(AgentReportRedisRepository.name);

  constructor(private readonly redis: Redis) {}

  async record({
    report,
    messageTs,
  }: {
    report: AgentReport;
    messageTs: string;
  }): Promise<boolean> {
    const firstSeen = await this.redis.set(
      `${SEEN_KEY_PREFIX}${messageTs}`,
      '1',
      'EX',
      REPORTS_TTL_SECONDS,
      'NX',
    );
    if (firstSeen !== 'OK') {
      return false;
    }
    await this.redis
      .multi()
      .lpush(REPORTS_KEY, JSON.stringify(report))
      .ltrim(REPORTS_KEY, 0, MAX_STORED_REPORTS - 1)
      .expire(REPORTS_KEY, REPORTS_TTL_SECONDS)
      .exec();
    return true;
  }

  async listSince(sinceMs: number): Promise<AgentReport[]> {
    const raw = await this.redis.lrange(REPORTS_KEY, 0, MAX_STORED_REPORTS - 1);
    const reports: AgentReport[] = [];
    for (const item of raw) {
      const report = this.parse(item);
      if (report && report.reportedAt >= sinceMs) {
        reports.push(report);
      }
    }
    return reports;
  }

  private parse(item: string): AgentReport | null {
    try {
      const value: unknown = JSON.parse(item);
      if (!isRecord(value)) {
        return null;
      }
      const { participant, text, reportedAt } = value;
      if (!isParticipant(participant)) {
        return null;
      }
      if (typeof text !== 'string' || typeof reportedAt !== 'number') {
        return null;
      }
      return { participant, text, reportedAt };
    } catch (error) {
      this.logger.warn(
        `에이전트 보고 읽기 실패(건너뜀): ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
