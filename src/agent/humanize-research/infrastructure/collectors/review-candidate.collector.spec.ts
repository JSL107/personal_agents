import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../../../common/testing/stub.helper';
import {
  CollectionStatus,
  HumanizeResearchSource,
  Processed,
} from '../../domain/humanize-research.type';
import {
  REVIEW_CANDIDATE_LEDGER,
  ReviewCandidateCollector,
} from './review-candidate.collector';

const processed = (reviewCandidateIds: string[] = []): Processed => ({
  humanizerMaxRunId: null,
  reviewCandidateIds,
  blogPostIds: [],
  upstreamHead: null,
  canonHead: null,
  arxivIds: [],
});

const entry = (id: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    id,
    run: '2026-11-10-001',
    pattern: 'A가 아니라 B → A보다 B',
    frequency: 3,
    reason: '겉바꿈',
    suggestion: '',
    ...extra,
  });

describe('ReviewCandidateCollector', () => {
  let directory: string;
  let collector: ReviewCandidateCollector;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'review-candidate-'));
    collector = new ReviewCandidateCollector(
      stubOf<ConfigService>({
        get: () => directory,
      }),
    );
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const writeLedger = async (lines: string[]): Promise<void> => {
    await mkdir(join(directory, 'tasks'), { recursive: true });
    await writeFile(
      join(directory, REVIEW_CANDIDATE_LEDGER),
      `${lines.join('\n')}\n`,
    );
  };

  it('장부가 없으면 후보가 없는 것으로 본다', async () => {
    const result = await collector.collect(processed());
    expect(result).toEqual({
      source: HumanizeResearchSource.REVIEW_CANDIDATE,
      status: CollectionStatus.EMPTY,
      items: [],
    });
  });

  it('처리한 후보·깨진 줄·형식이 다른 id·중복 id 는 건너뛴다', async () => {
    await writeLedger([
      entry('aaaaaaaaaaaaaaaa'),
      entry('bbbbbbbbbbbbbbbb', { frequency: '문서 전체' }),
      entry('bbbbbbbbbbbbbbbb', { pattern: '중복' }),
      '깨진 줄',
      entry('NOT-A-HEX-ID'),
      entry('cccccccccccccccc', { pattern: '   ' }),
    ]);
    const result = await collector.collect(
      processed(['review:aaaaaaaaaaaaaaaa']),
    );
    expect(result.status).toBe(CollectionStatus.OK);
    expect(result.items.map((item) => item.id)).toEqual([
      'review:bbbbbbbbbbbbbbbb',
    ]);
    expect(result.items[0].text).toContain('반복 미기록회');
    expect(result.items[0].text).toContain('패턴: A가 아니라 B → A보다 B');
  });

  it('한 회차에 30건까지만 넘기고 나머지는 다음 회차로 남긴다', async () => {
    const ids = Array.from({ length: 31 }, (_, index) =>
      index.toString(16).padStart(16, '0'),
    );
    await writeLedger(ids.map((id) => entry(id)));
    const result = await collector.collect(processed());
    expect(result.items).toHaveLength(30);
    expect(result.items.at(-1)?.id).toBe(`review:${ids[29]}`);
  });

  it('장부를 읽다 다른 오류가 나면 실패로 보고한다', async () => {
    await mkdir(join(directory, REVIEW_CANDIDATE_LEDGER), { recursive: true });
    const result = await collector.collect(processed());
    expect(result.status).toBe(CollectionStatus.FAILED);
    expect(result.error).toBeDefined();
  });
});
