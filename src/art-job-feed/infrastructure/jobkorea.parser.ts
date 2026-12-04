import * as cheerio from 'cheerio';

import {
  ArtJobListing,
  ArtJobListResult,
  ArtJobSourceName,
} from '../domain/art-job-feed.type';
import { EMPLOYMENT_TYPES, LOCATION_PREFIX } from './gamejob.parser';

const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim();

// 목록 조각에 함께 오는 검색 결과 총건수(`<input id="hdnGICnt" value="507">`). 못 찾으면 null.
// 행 선택자가 바뀌면 행 수(received)도 0 이 되어 "빈 페이지" 로 보이므로, 이 값과 대조해 구조 변경을 잡는다.
export const parseJobkoreaTotal = (html: string): number | null => {
  const $ = cheerio.load(html);
  const raw = $('#hdnGICnt').attr('value') ?? '';
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const total = Number(raw);
  return total;
};

// 잡코리아 상세검색 목록 조각(`/Recruit/Home/_GI_List/`)의 `<tr class="devloopArea">` 한 행 = 공고 하나.
// 게임잡과 같은 회사지만 템플릿과 번호 체계가 달라 파서를 따로 둔다.
// `p.etc span.cell` 은 경력·학력·지역·고용형태·직급이 오되 빠지거나 「외」가 붙어 순서를 믿을 수 없다 — 모양으로 고른다.
export const parseJobkoreaList = (html: string): ArtJobListResult => {
  const $ = cheerio.load(html);
  const ids = new Set<string>();
  const listings: ArtJobListing[] = [];
  $('tr.devloopArea[data-gno]').each((_, element) => {
    const row = $(element);
    const gno = row.attr('data-gno') ?? '';
    if (!/^\d+$/.test(gno) || ids.has(gno)) {
      return;
    }
    ids.add(gno);
    const title = tidy(
      row.find('td.tplTit a.link').first().attr('title') ??
        row.find('td.tplTit a.link').first().text(),
    );
    const company = tidy(row.find('td.tplCo a.link').first().text());
    if (!title || !company) {
      return;
    }
    const cells = row
      .find('p.etc span.cell')
      .map((__, span) => tidy($(span).text()))
      .get();
    const career =
      cells.find((value) => value.includes('신입') || value.includes('경력')) ??
      null;
    const employmentTypes = cells.filter((value) =>
      EMPLOYMENT_TYPES.test(value),
    );
    const location = cells.find((value) => LOCATION_PREFIX.test(value));
    const employmentType = employmentTypes.join(' · ') || null;
    listings.push({
      source: ArtJobSourceName.JOBKOREA,
      sourceId: `jk-${gno}`,
      title,
      company,
      detailUrl: `https://www.jobkorea.co.kr/Recruit/GI_Read/${gno}`,
      // '~01/04(월)' 또는 '상시채용'. 등록 시각('54분 전 등록')은 span.time 이라 섞이지 않는다.
      deadlineText: tidy(row.find('td.odd span.date').first().text()) || null,
      career,
      employmentType,
      location: location ?? null,
    });
  });
  return { received: ids.size, listings };
};
