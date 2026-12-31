import { Injectable, Logger } from '@nestjs/common';

import {
  ArtJobListResult,
  ArtJobSourceName,
  ArtJobSourcePart,
} from '../domain/art-job-feed.type';
import { ArtJobSourcePort } from '../domain/port/art-job-feed.ports';
import { fetchTextWithRetry } from './fetch-text-with-retry';
import { GreetingCompany, parseGreetingOpenings } from './greeting.parser';

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

// 범용 채용 사이트에 안 올리고 자체 채용 페이지(그리팅)에만 올리는 게임·웹툰·캐릭터 IP 회사.
// 그리팅에는 공개 회사 목록이 없어 사람이 고른다(2026-12-04 조사). 회사를 더하려면 여기에 한 줄 넣는다.
// 회사 공고 전체(개발·운영 포함)가 오므로 제목 직무명 필터(art-role.filter)가 거른다.
export const GREETING_COMPANIES: readonly GreetingCompany[] = [
  { key: 'kongstudios', url: 'https://kongstudios.career.greetinghr.com/' },
  { key: 'vlast', url: 'https://vlast.career.greetinghr.com/' },
  { key: 'kstd-lezhin', url: 'https://kstd-lezhin.career.greetinghr.com/' },
  { key: 'enuma', url: 'https://enuma.career.greetinghr.com/' },
  { key: 'kakaoent', url: 'https://careers.kakaoent.com/' },
];

@Injectable()
export class GreetingSource implements ArtJobSourcePort {
  readonly name = ArtJobSourceName.GREETING;
  readonly label = '그리팅';
  private readonly logger = new Logger(GreetingSource.name);
  private readonly companies: readonly GreetingCompany[] = GREETING_COMPANIES;

  // 회사 페이지 한 장에 공고가 전부 들어 있어 쪽 개념이 없다 — 1쪽에 전부, 2쪽부터 빈 결과.
  // 한 회사가 그리팅을 떠나도 나머지는 보내고, 실패한 회사는 parts 로 넘겨 따로 알린다.
  // 전부 실패하면 구조 변경이라 던져 출처 단위로 알림을 받는다.
  async fetchLatest(page: number): Promise<ArtJobListResult> {
    if (page > 1) {
      return { received: 0, listings: [] };
    }
    const results: ArtJobListResult[] = [];
    const parts: ArtJobSourcePart[] = [];
    for (const company of this.companies) {
      try {
        const html = await fetchTextWithRetry({
          url: company.url,
          timeoutMs: 10_000,
          label: `그리팅 ${company.key}`,
          headers: { 'User-Agent': USER_AGENT },
        });
        results.push(parseGreetingOpenings({ html, company, now: new Date() }));
        parts.push({ name: company.key, error: null });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        parts.push({ name: company.key, error: reason });
        this.logger.warn(`그리팅 ${company.key} 수집 실패: ${reason}`);
      }
    }
    const allFailed =
      parts.length > 0 && parts.every((part) => part.error !== null);
    if (allFailed) {
      throw new Error(
        `그리팅 회사 ${parts.length}곳 전부 실패 — ${parts[0].error}`,
      );
    }
    const received = results.reduce((sum, result) => sum + result.received, 0);
    const listings = results.flatMap((result) => result.listings);
    return { received, listings, parts };
  }

  async fetchPostingBody(): Promise<string> {
    return await Promise.resolve('');
  }

  async fetchRepresentativeGames(): Promise<string[]> {
    return await Promise.resolve([]);
  }
}
