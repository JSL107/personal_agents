import { Injectable } from '@nestjs/common';

import {
  ArtJobListResult,
  ArtJobSourceName,
} from '../domain/art-job-feed.type';
import { ArtJobSourcePort } from '../domain/port/art-job-feed.ports';
import { fetchTextWithRetry } from './fetch-text-with-retry';
import { parseJobkoreaList, parseJobkoreaTotal } from './jobkorea.parser';

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
// 직무 「캐릭터디자이너」(1000261) + 「일러스트레이터」(1000264). 2026-12-04 실측 합계 507건 — 대부분은
// 「삽화·일러스트」 태그만 곁들인 인쇄·쇼핑몰 공고라 제목 직무명 필터(art-role.filter)가 필수다.
const DUTY_CODES = '1000261,1000264';
const REFERER = 'https://www.jobkorea.co.kr/recruit/joblist?menucode=duty';

@Injectable()
export class JobkoreaSource implements ArtJobSourcePort {
  readonly name = ArtJobSourceName.JOBKOREA;
  readonly label = '잡코리아';

  async fetchLatest(page: number): Promise<ArtJobListResult> {
    // order=2 는 등록일순(최신 먼저).
    const body = `condition[duty]=${DUTY_CODES}&page=${page}&order=2&pagesize=40&tabindex=0`;
    const html = await fetchTextWithRetry({
      url: 'https://www.jobkorea.co.kr/Recruit/Home/_GI_List/',
      timeoutMs: 10_000,
      label: '잡코리아 목록',
      method: 'POST',
      body,
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Referer: REFERER,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': USER_AGENT,
      },
    });
    const result = parseJobkoreaList(html);
    // 1쪽만 본다 — 뒤쪽은 목록 끝에서 행 0·총건수 >0 이 정상이다.
    if (page !== 1) {
      return result;
    }
    const total = parseJobkoreaTotal(html) ?? 0;
    const rowsMissing = total > 0 && result.received === 0;
    if (rowsMissing) {
      throw new Error(
        `잡코리아 목록 총 ${total}건인데 행 0건 — 마크업 변경 의심`,
      );
    }
    return result;
  }

  // shortcut: 화풍 태그는 제목으로만 판정한다. 상세 본문까지 읽어야 할 만큼 화풍 누락이 보이면 상세 파서를 붙인다.
  async fetchPostingBody(): Promise<string> {
    return await Promise.resolve('');
  }

  async fetchRepresentativeGames(): Promise<string[]> {
    return await Promise.resolve([]);
  }
}
