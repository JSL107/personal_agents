import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';

import { isRecord } from '../../common/util/type-guard.util';
import { AgentReport, Participant } from '../domain/bot-lounge';
import { AgentReportPort } from '../domain/port/agent-report.port';

const REPORTS_KEY = 'bot-lounge:agent-reports';
const SEEN_KEY_PREFIX = 'bot-lounge:agent-report-seen:';
// KEYS[1]=본 메시지 표시 키, KEYS[2]=보고 목록. ARGV[1]=보고 JSON, ARGV[2]=만료(초), ARGV[3]=목록 끝 인덱스.
const RECORD_ONCE_SCRIPT = `
if not redis.call('set', KEYS[1], '1', 'EX', ARGV[2], 'NX') then return 0 end
redis.call('lpush', KEYS[2], ARGV[1])
redis.call('ltrim', KEYS[2], 0, tonumber(ARGV[3]))
redis.call('expire', KEYS[2], ARGV[2])
return 1`;
const MAX_STORED_REPORTS = 50;
const REPORTS_TTL_SECONDS = 48 * 60 * 60;

// Redis 연결은 DebateSessionRedisRepository 와 함께 쓰고, 종료(quit)는 그쪽이 맡는다.
// 참가자가 늘어도(예: 듀엣) 이 목록을 따로 고치지 않게 enum 값 전체로 판별한다.
const PARTICIPANT_VALUES: readonly string[] = Object.values(Participant);
const isParticipant = (value: unknown): value is Participant =>
  typeof value === 'string' && PARTICIPANT_VALUES.includes(value);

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
    // 「이미 본 메시지」 표시와 목록 저장을 한 스크립트로 묶는다. 따로 하면 표시만 남고 저장이 실패했을 때
    // 재전달된 같은 보고까지 중복으로 걸러져 보고가 영영 빠진다.
    const recorded = await this.redis.eval(
      RECORD_ONCE_SCRIPT,
      2,
      `${SEEN_KEY_PREFIX}${messageTs}`,
      REPORTS_KEY,
      JSON.stringify(report),
      String(REPORTS_TTL_SECONDS),
      String(MAX_STORED_REPORTS - 1),
    );
    const isFirstRecord = recorded === 1;
    return isFirstRecord;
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
