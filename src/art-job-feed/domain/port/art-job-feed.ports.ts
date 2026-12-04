import {
  ArtJobListing,
  ArtJobListResult,
  ArtJobSourceName,
  DownloadedImage,
  ResolvedArtJobImage,
} from '../art-job-feed.type';

// 출처 목록(ArtJobSourcePort[]). 순서가 게시 순서의 기준이다 — 회차 상한 안에서 출처를 번갈아 채운다.
export const ART_JOB_SOURCES_PORT = Symbol('ART_JOB_SOURCES_PORT');
export const GAME_IMAGE_RESOLVER_PORT = Symbol('GAME_IMAGE_RESOLVER_PORT');
export const IMAGE_DOWNLOADER_PORT = Symbol('IMAGE_DOWNLOADER_PORT');

export interface ArtJobSourcePort {
  readonly name: ArtJobSourceName;
  // 실패 알림·로그에 쓰는 사람용 이름(예: '게임잡').
  readonly label: string;
  // 대상 직무 목록, 최신순. page 는 1부터. 쪽 개념이 없는 출처는 1쪽에 전부 주고 2쪽부터 빈 결과.
  fetchLatest(page: number): Promise<ArtJobListResult>;
  // 화풍 태그 판정용 본문 텍스트. 본문을 따로 읽지 않는 출처는 빈 문자열.
  fetchPostingBody(listing: ArtJobListing): Promise<string>;
  // 공고 상세 → 회사 정보의 「대표게임」 이름들. 회사 정보나 대표게임이 없으면(게임잡 외 출처 포함) 빈 배열.
  fetchRepresentativeGames(listing: ArtJobListing): Promise<string[]>;
}

export interface GameImageResolverPort {
  // 제목 게임명(플레이스토어 → 카카오 기사 확인) → 회사 대표게임(같은 순서) → 구글 검색 링크. 네트워크 실패는 던지지 않고
  // 다음 단계로 넘어간다 — 이미지 하나 때문에 공고 발송이 막히면 안 된다.
  resolve(listing: ArtJobListing): Promise<ResolvedArtJobImage>;
}

export interface ImageDownloaderPort {
  // 이미지가 아니거나(content-type) 상한을 넘으면 던진다.
  download(url: string): Promise<DownloadedImage>;
}
