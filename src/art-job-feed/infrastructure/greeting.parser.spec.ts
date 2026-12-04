import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ArtJobSourceName } from '../domain/art-job-feed.type';
import { parseGreetingOpenings } from './greeting.parser';

const html = readFileSync(
  join(__dirname, '__fixtures__', 'greeting-openings.html'),
  'utf8',
);
const COMPANY = {
  key: 'kongstudios',
  url: 'https://kongstudios.career.greetinghr.com/',
};
const NOW = new Date('2026-12-04T00:00:00Z');

// 픽스처의 openings 를 바꿔 끼운다 — 마감·고용형태 값은 2026-12-04 6개 회사 실측에서 본 모양 그대로다.
const withOpenings = (openings: unknown[]): string => {
  const data = {
    props: {
      pageProps: {
        dehydratedState: {
          queries: [{ queryKey: ['openings'], state: { data: openings } }],
        },
      },
    },
  };
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
};

describe('parseGreetingOpenings', () => {
  it('__NEXT_DATA__ 의 openings 에서 공고를 뽑는다', () => {
    const { received, listings } = parseGreetingOpenings({
      html: html,
      company: COMPANY,
      now: NOW,
    });
    expect(received).toBe(3);
    // 응답은 2022 상시 인재풀이 맨 앞이지만 등록일 최신순으로 바꾼다.
    expect(listings.map((listing) => listing.title)).toEqual([
      '[Art Division] 3D 캐릭터 모델링 담당자 모집 (경력직 우대)',
      '[Project octopus] 캐릭터 원화가 모집 (경력 3년 이상)',
      '[콩스튜디오코리아] 상시 인재풀 (전직군)',
    ]);
    expect(listings[1]).toEqual({
      source: ArtJobSourceName.GREETING,
      sourceId: 'gr-kongstudios-243188',
      company: '(주)콩스튜디오코리아',
      title: '[Project octopus] 캐릭터 원화가 모집 (경력 3년 이상)',
      detailUrl: 'https://kongstudios.career.greetinghr.com/ko/o/243188',
      deadlineText: null,
      career: '경력3년↑',
      employmentType: null,
      location: '서울특별시 서초구',
    });
  });

  it('마감은 KST 월/일 표기로, 지난 마감은 빼고 수신 수에서도 뺀다', () => {
    const base = { group: { name: '블래스트 주식회사' } };
    const { received, listings } = parseGreetingOpenings({
      html: withOpenings([
        // 2026-12-11 23:59:59 KST
        {
          ...base,
          openingId: 1,
          title: '원화가',
          dueDate: '2026-12-11T14:59:59Z',
        },
        {
          ...base,
          openingId: 2,
          title: '지난 공고',
          dueDate: '2026-12-01T14:59:59Z',
        },
      ]),
      company: COMPANY,
      now: NOW,
    });
    expect(received).toBe(1);
    expect(listings.map((listing) => listing.deadlineText)).toEqual(['~12/11']);
  });

  it('경력 유형과 고용형태를 게임잡 표기에 맞춰 옮긴다', () => {
    const position = ({
      career,
      employmentType,
    }: {
      career: unknown;
      employmentType: string | null;
    }) => ({
      openingJobPositions: [
        {
          jobPositionCareer: career,
          jobPositionEmployment: employmentType ? { employmentType } : null,
          workspacePlace: { place: '대한민국 서울특별시 성동구 연무장11길 10' },
        },
      ],
    });
    const { listings } = parseGreetingOpenings({
      html: withOpenings([
        {
          openingId: 1,
          title: 'a',
          group: { name: 'c' },
          openingJobPosition: position({
            career: { careerType: 'NOT_MATTER' },
            employmentType: 'FREE_LANCER',
          }),
        },
        {
          openingId: 2,
          title: 'b',
          group: { name: 'c' },
          openingJobPosition: position({
            career: { careerType: 'EXPERIENCED', careerFrom: 5, careerTo: 8 },
            employmentType: 'CONTRACT_WORKER',
          }),
        },
      ]),
      company: COMPANY,
      now: NOW,
    });
    expect(
      listings.map(({ career, employmentType, location }) => [
        career,
        employmentType,
        location,
      ]),
    ).toEqual([
      ['경력무관', '프리랜서', '서울특별시 성동구'],
      ['경력5~8년', '계약직', '서울특별시 성동구'],
    ]);
  });

  it('공고가 0건인 회사는 빈 결과다', () => {
    expect(
      parseGreetingOpenings({
        html: withOpenings([]),
        company: COMPANY,
        now: NOW,
      }),
    ).toEqual({
      received: 0,
      listings: [],
    });
  });

  it('공고 캐시를 못 찾으면 구조 변경으로 던진다', () => {
    expect(() =>
      parseGreetingOpenings({
        html: '<html><body></body></html>',
        company: COMPANY,
        now: NOW,
      }),
    ).toThrow('구조 변경 의심');
  });
});
