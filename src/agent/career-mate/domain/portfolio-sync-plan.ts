import { createHash } from 'node:crypto';

import { match } from 'ts-pattern';

import { ProfileAccomplishment } from './career-mate.type';
import { PortfolioSyncCardRow } from './port/portfolio-sync-card.repository.port';
import { maskRepoTokens, sanitizeMergedAt } from './portfolio-site-payload';
import { ProjectGroup } from './project-group';
import { toPrNumber } from './reconcile-accomplishment-evidence';

export const COVER_SPEC_VERSION = 'cover-v1';
const PROCESS_MAX_COUNT = 10;

export interface CardAssignmentCandidate {
  slug: string;
  topicIndex: number;
  memberPrs: string[];
}

export interface CardAssignment {
  card: CardAssignmentCandidate;
  ambiguous: boolean;
}

export const assignToCard = ({
  accomplishmentPrs,
  cards,
}: {
  accomplishmentPrs: string[];
  cards: CardAssignmentCandidate[];
}): CardAssignment | null => {
  if (cards.length === 0) {
    return null;
  }
  if (cards.length === 1) {
    return { card: cards[0], ambiguous: false };
  }
  const source = new Set(accomplishmentPrs);
  const ranked = cards
    .map((card) => ({
      card,
      overlap: card.memberPrs.filter((member) => source.has(member)).length,
    }))
    .sort((left, right) => {
      const order =
        right.overlap - left.overlap ||
        left.card.topicIndex - right.card.topicIndex ||
        left.card.slug.localeCompare(right.card.slug);
      return order;
    });
  const card = ranked[0].card;
  const ambiguous = ranked[0].overlap === ranked[1].overlap;
  return {
    card,
    ambiguous,
  };
};

export const buildMemberPrs = (
  accomplishments: ProfileAccomplishment[],
): string[] => {
  const memberPrs = [
    ...new Set(
      accomplishments.flatMap((accomplishment) =>
        accomplishment.evidence.map(
          ({ repo, pr }) => `${repo.trim().toLowerCase()}#${toPrNumber(pr)}`,
        ),
      ),
    ),
  ];
  const sortedMemberPrs = memberPrs.sort();
  return sortedMemberPrs;
};

export const computeCoverHash = (memberPrs: string[]): string => {
  const content = `${memberPrs.join('\n')}\n${COVER_SPEC_VERSION}`;
  const hash = createHash('sha1').update(content).digest('hex');
  return hash;
};

export const shouldRegenerateCover = ({
  row,
  coverHash,
}: {
  row: { coverOf: string | null } | null;
  coverHash: string;
}): boolean => {
  const shouldRegenerate = row === null || row.coverOf !== coverHash;
  return shouldRegenerate;
};

export const buildProcessLines = (group: ProjectGroup): string[] => {
  const ranked = group.accomplishments
    .map((accomplishment) => ({
      accomplishment,
      latestMergedAt: Math.max(
        ...accomplishment.evidence.map((evidence) => {
          const valid = sanitizeMergedAt(evidence.mergedAt);
          return valid === null ? -Infinity : new Date(valid).getTime();
        }),
      ),
      greatestPr: Math.max(
        ...accomplishment.evidence.map((evidence) => toPrNumber(evidence.pr)),
      ),
    }))
    .sort((left, right) => {
      const order =
        right.latestMergedAt - left.latestMergedAt ||
        right.greatestPr - left.greatestPr ||
        left.accomplishment.title
          .trim()
          .localeCompare(right.accomplishment.title.trim());
      return order;
    });
  const titles = new Set<string>();
  const process: string[] = [];
  for (const { accomplishment } of ranked) {
    const title = accomplishment.title.trim();
    const bullet = accomplishment.bullet.trim();
    // 빈 문장은 제목을 차지하지 않는다 — 먼저 차지하면 같은 제목의 이전 유효 문장까지 빠진다.
    if (!bullet || titles.has(title)) {
      continue;
    }
    titles.add(title);
    process.push(
      group.anonymized ? maskRepoTokens(bullet, group.repo) : bullet,
    );
    if (process.length === PROCESS_MAX_COUNT) {
      break;
    }
  }
  return process;
};

export const baseFingerprint = (rows: PortfolioSyncCardRow[]): string => {
  if (rows.length === 0) {
    return 'empty';
  }
  const serialized = [...rows]
    .sort((left, right) => left.slug.localeCompare(right.slug))
    .map((row) =>
      [row.slug, row.status, row.coverOf ?? '', row.memberPrs.join(',')].join(
        '|',
      ),
    )
    .join('\n');
  const fingerprint = createHash('sha1').update(serialized).digest('hex');
  return fingerprint;
};

interface SiteCardState {
  id: string;
  published: boolean;
}

interface CardRecord {
  siteProjectId: string | null;
}

// 이대리가 써도 되는 카드인가. 기록(row)은 이대리가 만든 카드에만 생긴다.
// - 기록이 없으면 사이트에도 없을 때만 새로 만든다. 있으면 사람이 만든 카드다.
// - 기록이 있으면 같은 카드가 아직 비공개 초안일 때만 고친다. 공개했거나 지운 뒤에는 사람의 결정을 따른다.
export const isManagedCard = ({
  site,
  row,
}: {
  site: SiteCardState | undefined;
  row: CardRecord | undefined;
}): boolean => {
  if (!row) {
    return !site;
  }
  if (!site || site.id !== row.siteProjectId) {
    return false;
  }
  const isDraft = !site.published;
  return isDraft;
};

export const mergeGithubLink = ({
  links,
  repo,
  anonymized,
  isPublic,
}: {
  links: Record<string, unknown>;
  repo: string;
  anonymized: boolean;
  isPublic: boolean;
}): Record<string, unknown> => {
  const merged = { ...links };
  if (anonymized || !isPublic) {
    delete merged.github;
  } else {
    merged.github = `https://github.com/${repo.trim()}`;
  }
  return merged;
};

export interface SortOrderDecision {
  sortOrderSent: number | null;
  // 이번 회차 뒤 사이트 값이 봇의 목표와 같다고 볼 수 있으면 그 값. lastSentSortOrder 로 기록한다.
  // 보내지 않았어도(이미 목표값) 기록해야 한다 — 비워 두면 다음에 사람이 바꾼 순서를 봇이 덮는다.
  sortOrderOwned: number | null;
  keptByHuman: boolean;
}

export const decideSortOrder = ({
  action,
  target,
  current,
  lastSent,
}: {
  action: 'create' | 'update';
  target: number;
  current: number;
  lastSent: number | null;
}): SortOrderDecision => {
  const send: SortOrderDecision = {
    sortOrderSent: target,
    sortOrderOwned: target,
    keptByHuman: false,
  };
  const atTarget = current === target;
  const movedByHuman = lastSent !== null && lastSent !== current;
  // 위에서부터 먼저 맞는 줄이 이긴다. 판정표:
  // - 새 카드는 항상 보낸다
  // - 사이트가 이미 목표값이면 보내지 않고 기록만 한다 — 직전 회차에 사이트 쓰기는 됐는데 DB 기록이
  //   실패한 경우도 여기서 회복된다(그 차이를 사람의 편집으로 오인하면 자동 정렬이 멈춘다)
  // - 봇이 마지막으로 보낸 값과 다르면 사람이 바꾼 것이라 덮지 않는다
  const decision = match({ action, atTarget, movedByHuman })
    .with({ action: 'create' }, () => send)
    .with({ atTarget: true }, () => ({ ...send, sortOrderSent: null }))
    .with({ movedByHuman: true }, () => ({
      sortOrderSent: null,
      sortOrderOwned: null,
      keptByHuman: true,
    }))
    .otherwise(() => send);
  return decision;
};
