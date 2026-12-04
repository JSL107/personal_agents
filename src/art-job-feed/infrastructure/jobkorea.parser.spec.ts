import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ArtJobSourceName } from '../domain/art-job-feed.type';
import { ART_JOB_KEYWORD_SEED } from '../domain/art-job-keyword';
import { isTargetArtListing } from '../domain/art-role.filter';
import { parseJobkoreaList, parseJobkoreaTotal } from './jobkorea.parser';

const html = readFileSync(
  join(__dirname, '__fixtures__', 'jobkorea-list.html'),
  'utf8',
);

describe('parseJobkoreaList', () => {
  it('행마다 접두사 붙은 번호·회사·제목·상세 주소·마감·경력·고용형태·지역을 뽑는다', () => {
    const { received, listings } = parseJobkoreaList(html);
    expect(received).toBe(9);
    expect(listings).toHaveLength(9);
    expect(listings[0]).toEqual({
      source: ArtJobSourceName.JOBKOREA,
      sourceId: 'jk-50487240',
      company: '㈜에이프린트',
      title: '인쇄쇼핑몰 에이프린트에서 온라인 고객상담팀 인재를 모집합니다.',
      detailUrl: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50487240',
      deadlineText: '~01/04(월)',
      career: '경력무관',
      employmentType: '정규직',
      location: '서울 중구',
    });
  });

  it('상시채용 표기를 그대로 마감으로 둔다', () => {
    const found = parseJobkoreaList(html).listings.find(
      (listing) => listing.sourceId === 'jk-50481131',
    );
    expect(found?.deadlineText).toBe('상시채용');
    expect(found?.location).toBe('서울 마포구 외');
  });

  it('목록 조각의 총건수를 읽는다', () => {
    expect(parseJobkoreaTotal(html)).toBe(507);
    expect(parseJobkoreaTotal('<table></table>')).toBeNull();
  });

  it('행이 없으면 수신 0 이다', () => {
    expect(parseJobkoreaList('<table></table>')).toEqual({
      received: 0,
      listings: [],
    });
  });

  // 직무 코드만으로는 인쇄·쇼핑몰·학원 공고가 대부분이라(2026-12-04 1쪽 40건 실측) 제목 직무명 필터가 거른다.
  it('제목 직무명 필터를 거치면 그림 그리는 공고만 남는다', () => {
    const kept = parseJobkoreaList(html)
      .listings.filter((listing) =>
        isTargetArtListing({ listing, keywords: ART_JOB_KEYWORD_SEED }),
      )
      .map((listing) => listing.title);
    expect(kept).toEqual([
      '웹툰 그림 작가 /선화 작가님 구합니다.',
      'AI 일러스트레이터 (프리랜서)',
      '컨셉아트/작화 담당자 채용',
    ]);
  });
});
