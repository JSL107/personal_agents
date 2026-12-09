import { Inject, Injectable, Logger } from '@nestjs/common';
import { match, P } from 'ts-pattern';

import { getKstDateOf, utcMidnightOf } from '../../common/util/kst-date.util';
import {
  FORMAT_POLICY_STORE_PORT,
  FormatPolicyRead,
  FormatPolicyStorePort,
} from '../domain/port/format-policy-store.port';
import {
  INSTAGRAM_INSIGHT_SNAPSHOT_REPOSITORY_PORT,
  InstagramInsightSnapshotRepositoryPort,
} from '../domain/port/instagram-insight-snapshot.repository.port';
import {
  INSTAGRAM_POST_REPOSITORY_PORT,
  InstagramPostRepositoryPort,
} from '../domain/port/instagram-post.repository.port';
import {
  formatWeeklyInsightReport,
  WeeklyInsightReport,
} from './weekly-insight-report';

const DAY_MS = 24 * 60 * 60 * 1000;

// 지난주(월~일, KST) 리포트. 누적 비교를 위해 게시된 행 전부를 읽는다 — 하루 2건이라 몇 년치여도 작다.
@Injectable()
export class BuildWeeklyInsightReportUsecase {
  private readonly logger = new Logger(BuildWeeklyInsightReportUsecase.name);
  now = (): Date => new Date();

  constructor(
    @Inject(INSTAGRAM_POST_REPOSITORY_PORT)
    private readonly posts: InstagramPostRepositoryPort,
    @Inject(INSTAGRAM_INSIGHT_SNAPSHOT_REPOSITORY_PORT)
    private readonly snapshots: InstagramInsightSnapshotRepositoryPort,
    @Inject(FORMAT_POLICY_STORE_PORT)
    private readonly policies: FormatPolicyStorePort,
  ) {}

  async execute(): Promise<WeeklyInsightReport | null> {
    const now = this.now();
    const today = utcMidnightOf(getKstDateOf(now));
    // 일요일이면 그 주가 아직 안 끝났으므로 한 주 더 앞을 본다.
    const daysSinceSunday = today.getUTCDay() === 0 ? 7 : today.getUTCDay();
    const weekEnd = new Date(today.getTime() - daysSinceSunday * DAY_MS);
    const weekStart = new Date(weekEnd.getTime() - 6 * DAY_MS);
    const posts = await this.posts.listPublishedSince(new Date(0));
    const snapshots = await this.snapshots.listByPostIds(
      posts.map((post) => post.id),
    );
    // UTC 자정 Date 는 KST 로 같은 날 09:00 이라 getKstDateOf 가 그 날짜를 그대로 돌려준다.
    const weekStartKst = getKstDateOf(weekStart);
    const weekEndKst = getKstDateOf(weekEnd);
    const report = formatWeeklyInsightReport({
      weekStartKst,
      weekEndKst,
      now,
      posts,
      snapshots,
      experimentLine: await this.readExperimentLine(),
    });
    return report;
  }

  // 정책 파일은 리포트의 곁가지다. 권한 오류처럼 store 가 던지는 실패로 리포트 전체를 잃지 않고
  // 실험 줄만 「읽지 못함」으로 바꾼다.
  private async readExperimentLine(): Promise<string> {
    try {
      const read = await this.policies.read();
      return experimentLineOf(read);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`형식 정책 파일을 읽지 못해 실험 줄을 대체: ${message}`);
      return experimentLineOf({ kind: 'broken', reason: message });
    }
  }
}

// 자동 형식 실험의 현재 상태 한 줄. 정책 파일이 없는 환경(테스트·다른 머신)에서는 줄을 뺀다.
export const experimentLineOf = (read: FormatPolicyRead): string => {
  const line = match(read)
    .with({ kind: P.union('no_directory', 'missing') }, () => '')
    .with({ kind: 'broken' }, () => '자동 실험: 설정 파일을 읽지 못함')
    .with(
      { kind: 'ok', policy: { frozen: true } },
      ({ policy }) => `자동 실험: 동결 중(v${policy.version})`,
    )
    .with(
      { kind: 'ok', policy: { experiment: P.not(P.nullish) } },
      ({ policy }) => `자동 실험: 진행 중(v${policy.version})`,
    )
    .with(
      { kind: 'ok' },
      ({ policy }) => `자동 실험: 대기 중(v${policy.version})`,
    )
    .exhaustive();
  return line;
};
