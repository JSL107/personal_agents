import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  classifyRepoSource,
  parsePersonalRepositories,
} from '../../common/util/repo-source.util';
import {
  AuthorPullRequestSignals,
  AuthorTurnReason,
  AuthorTurnResult,
  PullRequestGroupEvidence,
} from '../../github/domain/author-pr-signals.type';
import { classifyAuthorPullRequestTurn } from '../../github/domain/classify-author-pr-turn';
import {
  GITHUB_CLIENT_PORT,
  GithubClientPort,
  PullRequestRef,
} from '../../github/domain/port/github-client.port';
import { MergeableState } from '../../github/domain/pr-engagement.type';
import {
  describeQuietPullRequest,
  describeReviewWait,
  ReviewWaitDescription,
} from '../../github/domain/review-wait';
import { QUIET_PR_DAYS } from '../domain/daily-todo.constant';
import { WorkTurn } from '../domain/daily-todo.type';
import { parsePullRequestUrl } from '../domain/github-source-url';
import {
  SCHEDULE_REPOSITORY_PORT,
  ScheduleRepositoryPort,
} from '../domain/port/schedule.repository.port';
import { ScheduleItemRecord, ScheduleSource } from '../domain/schedule.type';

export interface ResolvedTurn {
  turn: WorkTurn;
  reason: AuthorTurnReason | null;
  observed: boolean;
  wait: ReviewWaitDescription | null;
  // 남 차례일 때 답을 기다리는 리뷰어(GitHub 로그인·팀 slug). 모르면 비어 있다.
  reviewers?: string[];
  groupEvidence?: ResolvedPullRequestGroupEvidence[];
  // 연결 PR은 GitHub 신호, PR이 없으면 수집된 일정 내용의 판본이다. Slack 실시간 관측은 포함하지 않는다.
  signalRevision?: string;
  corrected?: true;
  notMine?: boolean;
  workContextUnavailable?: boolean;
}
export interface ResolvedPullRequestGroupEvidence extends PullRequestGroupEvidence {
  ref: PullRequestRef;
}
interface ResolveWorkTurnsInput {
  items: ScheduleItemRecord[];
  now: Date;
}
// 개인 레포에서 리뷰어 없이 열린 PR — 남을 기다리는 게 아니라 내가 머지할 차례다(2026-12-10 결정).
// 병합 상태가 바로 머지할 수 있을 때만 바꾼다. blocked·unknown 은 지금 머지할 수 없어 종전 분류를 둔다
// (#1137 리뷰: 막힌 PR 까지 「머지하기」로 적었다). dirty·unstable 은 판정 규칙이 먼저 충돌·CI 로 가른다.
const PERSONAL_NO_REVIEWER_TURN: Partial<
  Record<MergeableState, AuthorTurnResult>
> = {
  clean: { turn: 'MY_TURN', reason: '머지 대기' },
  behind: { turn: 'MY_TURN', reason: '브랜치 갱신 필요' },
};
const keyOf = (ref: PullRequestRef): string =>
  `${ref.repo.toLowerCase()}#${ref.number}`;
const unknown = (observed: boolean): ResolvedTurn => ({
  turn: 'UNKNOWN',
  reason: null,
  observed,
  wait: null,
});

const scheduleRevision = (item: ScheduleItemRecord): string => {
  const snapshot = JSON.stringify({
    id: item.id,
    source: item.source ?? null,
    sourceKey: item.sourceKey ?? null,
    sourceStatus: item.sourceStatus ?? null,
    title: item.title,
    memo: item.memo,
    status: item.status,
    dueDate: item.dueDate?.toISOString() ?? null,
    linkUrl: item.linkUrl,
  });
  const revision = createHash('sha256').update(snapshot).digest('hex');
  return revision;
};

@Injectable()
export class ResolveWorkTurnsUsecase {
  private readonly logger = new Logger(ResolveWorkTurnsUsecase.name);

  constructor(
    @Inject(SCHEDULE_REPOSITORY_PORT)
    private readonly repository: ScheduleRepositoryPort,
    @Inject(GITHUB_CLIENT_PORT) private readonly github: GithubClientPort,
    private readonly config: ConfigService,
  ) {}

  async execute({
    items,
    now,
  }: ResolveWorkTurnsInput): Promise<Map<number, ResolvedTurn>> {
    const result = new Map<number, ResolvedTurn>();
    const links = await this.findLinks(items);
    const refsByItem = new Map<number, PullRequestRef[]>();
    const refs = new Map<string, PullRequestRef>();
    for (const item of items) {
      if (links === null && item.source !== ScheduleSource.GITHUB_PR) {
        result.set(item.id, unknown(false));
        continue;
      }
      const urls =
        item.source === ScheduleSource.GITHUB_PR
          ? [item.sourceKey ?? '']
          : (links?.get(item.id) ?? []);
      if (urls.length === 0) {
        result.set(item.id, {
          ...unknown(true),
          signalRevision: scheduleRevision(item),
        });
        continue;
      }
      const parsed = urls.map(parsePullRequestUrl);
      if (parsed.some((ref) => ref === null)) {
        result.set(item.id, unknown(false));
        continue;
      }
      const itemRefs = parsed.filter(
        (ref): ref is PullRequestRef => ref !== null,
      );
      refsByItem.set(item.id, itemRefs);
      for (const ref of itemRefs) {
        refs.set(keyOf(ref), ref);
      }
    }
    if (refs.size === 0) {
      return result;
    }
    const signals = await this.fetchSignals([...refs.values()]);
    if (signals === null) {
      for (const id of refsByItem.keys()) {
        result.set(id, unknown(false));
      }
      return result;
    }
    const classify = this.buildClassifier();
    const signalMap = new Map(
      signals.map((signal) => [keyOf(signal.ref), signal]),
    );
    // 리뷰어가 없는 PR 은 기다린 기간을 셀 리뷰 요청 이력이 없다.
    const waiting = signals.filter(
      (signal) =>
        signal.open &&
        signal.pendingReviewers.length > 0 &&
        classify(signal).turn === 'WAITING_OTHERS' &&
        refs.has(keyOf(signal.ref)),
    );
    const waitMap = new Map<string, ReviewWaitDescription>();
    if (waiting.length > 0) {
      try {
        const waits = await this.github.fetchReviewWaits(
          waiting.map(({ ref, pendingReviewers }) => ({
            ref,
            pendingReviewers,
          })),
        );
        for (const wait of waits) {
          // complete=false 면 describeReviewWait 가 기간 없이 「리뷰 대기」를 돌려준다.
          waitMap.set(keyOf(wait.ref), describeReviewWait({ wait, now }));
        }
      } catch (error) {
        this.logger.warn(
          `PR 리뷰 이력 조회 실패: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    for (const [id, itemRefs] of refsByItem) {
      const openRefs = itemRefs.filter(
        (ref) => signalMap.get(keyOf(ref))?.open !== false,
      );
      if (openRefs.length === 0) {
        result.set(id, unknown(true));
        continue;
      }
      const itemSignals = openRefs.map((ref) => signalMap.get(keyOf(ref)));
      const turns = itemSignals
        .filter((signal): signal is AuthorPullRequestSignals =>
          Boolean(signal?.observed),
        )
        .map(classify);
      const quiet = describeQuietPullRequest({
        lastAuthorActivityAts: itemSignals.map(
          (signal) => signal?.lastAuthorActivityAt,
        ),
        minDays: QUIET_PR_DAYS,
        now,
      });
      const mine = turns.find((turn) => turn.turn === 'MY_TURN');
      if (mine) {
        // 몇 달째 손대지 않은 초안도 내 차례로 잡힌다 — 움직임 없음을 같이 실어 아침이 「멈춘 일」로 가른다.
        result.set(id, { ...mine, observed: true, wait: quiet });
        continue;
      }
      if (itemSignals.some((signal) => !signal || !signal.observed)) {
        result.set(id, unknown(false));
        continue;
      }
      if (turns.every((turn) => turn.turn === 'WAITING_OTHERS')) {
        const descriptions = openRefs.map(
          (ref) =>
            waitMap.get(keyOf(ref)) ?? { label: '리뷰 대기', days: null },
        );
        const wait = descriptions.reduce((best, current) =>
          (current.days ?? 0) > (best.days ?? 0) ? current : best,
        );
        result.set(id, {
          turn: 'WAITING_OTHERS',
          reason: '리뷰 대기',
          observed: true,
          wait,
          reviewers: [
            ...new Set(
              itemSignals.flatMap((signal) => signal?.pendingReviewers ?? []),
            ),
          ],
        });
      } else {
        result.set(id, { ...unknown(true), wait: quiet });
      }
    }
    for (const [id, itemRefs] of refsByItem) {
      const current = result.get(id);
      if (!current) {
        continue;
      }
      const revisions = itemRefs.map((ref) => {
        const signal = signalMap.get(keyOf(ref));
        if (!signal?.observed) {
          return undefined;
        }
        return signal.signalRevision;
      });
      const fullyObserved = revisions.every((revision) => Boolean(revision));
      const hasOpen = itemRefs.some(
        (ref) => signalMap.get(keyOf(ref))?.open === true,
      );
      if (fullyObserved && hasOpen) {
        const content = itemRefs
          .map((ref, index) => [keyOf(ref), revisions[index]])
          .sort(([left], [right]) => String(left).localeCompare(String(right)));
        const signalRevision = createHash('sha256')
          .update(JSON.stringify(content))
          .digest('hex');
        result.set(id, { ...current, signalRevision });
      }
      const groupEvidence = itemRefs.flatMap((ref) => {
        const evidence = signalMap.get(keyOf(ref))?.groupEvidence;
        if (!evidence) {
          return [];
        }
        return [{ ref, ...evidence }];
      });
      if (groupEvidence.length > 0) {
        const revised = result.get(id) ?? current;
        result.set(id, { ...revised, groupEvidence });
      }
    }
    return result;
  }

  // 판정 규칙(classifyAuthorPullRequestTurn) 위에 저장소 소유 규칙을 얹는다. 개인 레포 판별은 저녁 회고의
  // 출처 라벨과 같은 규칙(소유자 = IMPACT_REPORT_GITHUB_AUTHOR, 예외는 PERSONAL_REPOS)이다.
  private buildClassifier(): (
    signal: AuthorPullRequestSignals,
  ) => AuthorTurnResult {
    const personalRepositories = parsePersonalRepositories(
      this.config.get<string>('PERSONAL_REPOS'),
    );
    const authorLogin = this.config.get<string>('IMPACT_REPORT_GITHUB_AUTHOR');
    return (signal) => {
      const result = classifyAuthorPullRequestTurn(signal);
      const personal =
        classifyRepoSource(
          signal.ref.repo,
          personalRepositories,
          authorLogin,
        ) === 'personal';
      const personalUnreviewed =
        personal &&
        signal.observed &&
        signal.open &&
        !signal.isApproved &&
        signal.pendingReviewers.length === 0 &&
        result.turn === 'UNKNOWN';
      if (!personalUnreviewed) {
        return result;
      }
      return PERSONAL_NO_REVIEWER_TURN[signal.mergeableState] ?? result;
    };
  }

  private async findLinks(
    items: ScheduleItemRecord[],
  ): Promise<Map<number, string[]> | null> {
    try {
      return await this.repository.findOpenLinkedPullRequestUrls(
        items
          .filter((item) => item.source !== ScheduleSource.GITHUB_PR)
          .map((item) => item.id),
      );
    } catch (error) {
      this.logger.warn(
        `연결 PR 조회 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async fetchSignals(
    refs: PullRequestRef[],
  ): Promise<AuthorPullRequestSignals[] | null> {
    try {
      return await this.github.fetchAuthorPullRequestSignals(refs);
    } catch (error) {
      this.logger.warn(
        `PR 신호 조회 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
