import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  isNonEmptyString,
  isRecord,
} from '../../../../common/util/type-guard.util';
import { resolveHumanizeRulesRepoPath } from '../../../../humanize/domain/humanize-rules-repository';
import {
  CollectedItem,
  CollectionResult,
  CollectionStatus,
  HumanizeResearchSource,
  Processed,
} from '../../domain/humanize-research.type';
import { ResearchCollectorPort } from '../../domain/port/humanize-research-source.port';

// 스킬 Phase D 가 `scripts/record_review_candidates.py` 로 덧붙이는 장부(gitignore).
export const REVIEW_CANDIDATE_LEDGER = 'tasks/review-candidates.jsonl';
// 한 회차에 넘기는 후보 상한. 남은 후보는 처리 목록에 안 들어가 다음 회차가 이어 읽는다.
const CANDIDATE_LIMIT = 30;
const FIELD_LIMIT = 600;
const ID_PATTERN = /^[0-9a-f]{16}$/u;

interface LedgerEntry {
  id: string;
  run: string;
  pattern: string;
  frequency: number | null;
  reason: string;
  suggestion: string;
}

@Injectable()
export class ReviewCandidateCollector implements ResearchCollectorPort {
  constructor(private readonly configService: ConfigService) {}

  async collect(processed: Processed): Promise<CollectionResult> {
    const source = HumanizeResearchSource.REVIEW_CANDIDATE;
    try {
      const directory = resolveHumanizeRulesRepoPath(
        this.configService.get<string>('HUMANIZE_RULES_REPO_PATH'),
      );
      const raw = await this.readLedger(
        join(directory, REVIEW_CANDIDATE_LEDGER),
      );
      const seen = new Set(processed.reviewCandidateIds);
      const items = parseLedger(raw)
        .filter((entry) => !seen.has(toItemId(entry.id)))
        .slice(0, CANDIDATE_LIMIT)
        .map(toItem);
      const status =
        items.length === 0 ? CollectionStatus.EMPTY : CollectionStatus.OK;
      return { source, status, items };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        source,
        status: CollectionStatus.FAILED,
        items: [],
        error: message,
      };
    }
  }

  // 장부가 아직 없으면 후보가 없는 것이다 — 스킬 strict 실행이 한 번도 후보를 남기지 않은 상태.
  private async readLedger(path: string): Promise<string> {
    try {
      return await readFile(path, 'utf8');
    } catch (error: unknown) {
      if (isRecord(error) && error.code === 'ENOENT') {
        return '';
      }
      throw error;
    }
  }
}

export const toItemId = (id: string): string => `review:${id}`;

// 줄마다 형태를 검사해 깨진 줄은 버린다. 같은 id 는 처음 것만 쓴다.
export const parseLedger = (raw: string): LedgerEntry[] => {
  const entries = new Map<string, LedgerEntry>();
  for (const line of raw.split('\n')) {
    const entry = parseLine(line);
    if (entry && !entries.has(entry.id)) {
      entries.set(entry.id, entry);
    }
  }
  return [...entries.values()];
};

const parseJson = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const parseLine = (line: string): LedgerEntry | null => {
  const record = parseJson(line);
  if (!isRecord(record)) {
    return null;
  }
  const { id, pattern, frequency } = record;
  const valid =
    typeof id === 'string' && ID_PATTERN.test(id) && isNonEmptyString(pattern);
  if (!valid) {
    return null;
  }
  const count =
    typeof frequency === 'number' && Number.isInteger(frequency)
      ? frequency
      : null;
  const entry: LedgerEntry = {
    id,
    run: textOf(record.run),
    pattern: textOf(pattern),
    frequency: count,
    reason: textOf(record.reason),
    suggestion: textOf(record.suggestion),
  };
  return entry;
};

const textOf = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const clipped = value.slice(0, FIELD_LIMIT);
  return clipped;
};

const toItem = (entry: LedgerEntry): CollectedItem => {
  const lines = [
    `윤문 리뷰 미분류 후보 (실행 ${entry.run || '알 수 없음'}, 한 문서 안 반복 ${entry.frequency ?? '미기록'}회)`,
    `패턴: ${entry.pattern}`,
    entry.reason ? `리뷰어 판단: ${entry.reason}` : '',
    entry.suggestion ? `리뷰어 제안: ${entry.suggestion}` : '',
  ];
  const text = lines.filter(Boolean).join('\n');
  const item: CollectedItem = {
    id: toItemId(entry.id),
    source: HumanizeResearchSource.REVIEW_CANDIDATE,
    text,
    review: { run: entry.run, frequency: entry.frequency },
  };
  return item;
};
