import * as cheerio from 'cheerio';

import {
  ArtJobListing,
  ArtJobListResult,
  ArtJobSourceName,
} from '../domain/art-job-feed.type';

// 그리팅(greetinghr) 채용 페이지는 Next.js SSR 이라 `__NEXT_DATA__` 의 react-query 캐시에
// `queryKey: ['openings']` 로 그 회사의 공개 공고 전체가 들어 있다(2026-12-04 실측 6개 회사).
interface GreetingCareer {
  careerType?: string | null;
  careerFrom?: number | null;
  careerTo?: number | null;
}

interface GreetingJobPosition {
  workspacePlace?: { place?: string | null } | null;
  jobPositionCareer?: GreetingCareer | null;
  jobPositionEmployment?: { employmentType?: string | null } | null;
}

interface GreetingOpening {
  openingId?: number;
  title?: string;
  openDate?: string | null;
  dueDate?: string | null;
  group?: { name?: string | null } | null;
  openingJobPosition?: {
    openingJobPositions?: GreetingJobPosition[] | null;
  } | null;
}

interface GreetingQuery {
  queryKey?: unknown[];
  state?: { data?: unknown };
}

export interface GreetingCompany {
  // sourceId 접두사에 들어가는 고정 키. 바꾸면 이미 보낸 공고가 새 공고로 다시 나간다.
  key: string;
  // 채용 페이지 루트. 회사마다 첫 화면 경로(/ko/home·/ko/intro)가 달라 루트에서 리다이렉트를 따라간다.
  url: string;
}

const EMPLOYMENT_LABELS: Readonly<Record<string, string>> = {
  FULL_TIME_WORKER: '정규직',
  CONTRACT_WORKER: '계약직',
  FREE_LANCER: '프리랜서',
  INTERN: '인턴',
};

const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim();

const formatExperienced = (career: GreetingCareer): string => {
  const from = career.careerFrom;
  const to = career.careerTo;
  if (from === null || from === undefined) {
    return '경력';
  }
  if (to === null || to === undefined) {
    return `경력${from}년↑`;
  }
  return `경력${from}~${to}년`;
};

const formatCareer = (
  career: GreetingCareer | null | undefined,
): string | null => {
  if (career?.careerType === 'NOT_MATTER') {
    return '경력무관';
  }
  if (career?.careerType === 'NEWCOMER') {
    return '신입';
  }
  if (career?.careerType === 'EXPERIENCED') {
    return formatExperienced(career);
  }
  return null;
};

// '대한민국 서울특별시 성동구 연무장11길 …' → '서울특별시 성동구'. 상세 주소는 목록에 필요 없다.
const formatLocation = (place: string | null | undefined): string | null => {
  if (!place) {
    return null;
  }
  const words = tidy(place)
    .replace(/^대한민국\s*/, '')
    .split(' ');
  return words.slice(0, 2).join(' ') || null;
};

// 마감 시각(UTC ISO) → 게임잡과 같은 '~MM/DD' 표기. 마감 판정·라벨은 deadline.ts 한 곳에서 한다.
const KST_MONTH_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
});

const formatDueDate = (dueDate: string | null | undefined): string | null => {
  if (!dueDate) {
    return null;
  }
  const date = new Date(dueDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const label = `~${KST_MONTH_DAY.format(date)}`;
  return label;
};

const findOpenings = (html: string): GreetingOpening[] | null => {
  const $ = cheerio.load(html);
  const raw = $('script#__NEXT_DATA__').first().text();
  if (!raw) {
    return null;
  }
  const queries = (
    JSON.parse(raw) as {
      props?: {
        pageProps?: { dehydratedState?: { queries?: GreetingQuery[] } };
      };
    }
  ).props?.pageProps?.dehydratedState?.queries;
  const openings = queries?.find((query) => query.queryKey?.[0] === 'openings')
    ?.state?.data;
  if (!Array.isArray(openings)) {
    return null;
  }
  return openings as GreetingOpening[];
};

// 마감 날짜만 오고 연도가 없는 표기로 바꾸므로, 지난 마감은 거른다 — 안 거르면 내년 마감처럼 보인다.
interface ExpiryInput {
  opening: GreetingOpening;
  now: Date;
}

const isExpired = ({ opening, now }: ExpiryInput): boolean => {
  if (!opening.dueDate) {
    return false;
  }
  const expired = new Date(opening.dueDate).getTime() < now.getTime();
  return expired;
};

const openedAt = (opening: GreetingOpening): number => {
  if (!opening.openDate) {
    return 0;
  }
  const time = new Date(opening.openDate).getTime();
  if (Number.isNaN(time)) {
    return 0;
  }
  return time;
};

interface GreetingListingInput {
  opening: GreetingOpening;
  company: GreetingCompany;
}

const toListing = ({
  opening,
  company,
}: GreetingListingInput): ArtJobListing | null => {
  const title = tidy(opening.title ?? '');
  const companyName = tidy(opening.group?.name ?? '');
  const hasRequired = Boolean(opening.openingId && title && companyName);
  if (!hasRequired) {
    return null;
  }
  const host = new URL(company.url).host;
  const position = opening.openingJobPosition?.openingJobPositions?.[0];
  const employment = position?.jobPositionEmployment?.employmentType ?? '';
  return {
    source: ArtJobSourceName.GREETING,
    sourceId: `gr-${company.key}-${opening.openingId}`,
    title,
    company: companyName,
    detailUrl: `https://${host}/ko/o/${opening.openingId}`,
    deadlineText: formatDueDate(opening.dueDate),
    career: formatCareer(position?.jobPositionCareer),
    employmentType: EMPLOYMENT_LABELS[employment] ?? null,
    location: formatLocation(position?.workspacePlace?.place),
  };
};

// 페이지 구조가 바뀌어 공고 캐시를 못 찾으면 던진다 — 빈 목록으로 삼키면 "새 공고 없음" 으로 몇 주를 넘긴다.
// 공고가 정말 0건인 회사(와이랩 2026-12-04)는 빈 배열이 와서 received 0 으로 끝난다.
export interface ParseGreetingInput {
  html: string;
  company: GreetingCompany;
  now: Date;
}

export const parseGreetingOpenings = ({
  html,
  company,
  now,
}: ParseGreetingInput): ArtJobListResult => {
  const openings = findOpenings(html);
  if (!openings) {
    throw new Error(
      `그리팅 ${company.key} 공고 캐시(openings) 없음 — 구조 변경 의심`,
    );
  }
  // 지난 마감은 파싱 실패가 아니므로 수신 수에서도 뺀다 — "수신은 있는데 파싱 0" 이 구조 변경 경보다.
  // 응답은 회사가 고정한 순서라 오래된 상시 공고(2022 인재풀)가 앞에 온다 — 회차 상한 안에서 새 공고가 밀리지 않게 최신순으로.
  const open = openings
    .filter((opening) => !isExpired({ opening, now }))
    .sort((left, right) => {
      const gap = openedAt(right) - openedAt(left);
      return gap;
    });
  const listings = open.flatMap((opening) => {
    const listing = toListing({ opening, company });
    if (!listing) {
      return [];
    }
    return [listing];
  });
  return { received: open.length, listings };
};
