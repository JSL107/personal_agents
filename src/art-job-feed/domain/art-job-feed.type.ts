// 원화·일러스트 공고 피드 — 백엔드 피드(src/job-feed)와 분리한다. 백엔드 쪽은 내 커리어
// 프로필로 채점해 고르는 구조이고, 이쪽은 남(디자이너)에게 조건에 맞는 공고를 전부 보낸다.
// 게임잡만 원화 직무 목록이라 게임 업계에 갇혀, 웹툰·캐릭터 IP 공고를 잡으려고 잡코리아·그리팅을 더했다.
// 값은 장부(art_job_posting.source)에 그대로 저장된다 — 바꾸면 기존 장부와 어긋난다.
export enum ArtJobSourceName {
  GAMEJOB = 'gamejob',
  JOBKOREA = 'jobkorea',
  GREETING = 'greeting',
}

// 목록 한 행에서 뽑는 값.
export interface ArtJobListing {
  source: ArtJobSourceName;
  // Slack 버튼 값과 장부 키로 쓰므로 출처를 가로질러 유일해야 한다 — 게임잡은 번호 그대로(기존 장부 호환),
  // 다른 출처는 접두사를 붙인다(잡코리아 `jk-50487240`, 그리팅 `gr-kongstudios-243188`).
  sourceId: string;
  company: string;
  title: string;
  detailUrl: string;
  // 목록 표기 그대로(예: '채용시', 'D-12', '~10/31(금)'). 못 찾으면 null.
  deadlineText: string | null;
  // 목록 행 `.info` 의 표기 그대로(예: '경력3년↑', '정규직', '경기 > 성남시'). 없으면 null.
  career: string | null;
  employmentType: string | null;
  location: string | null;
}

export interface ArtJobListResult {
  // 원시 수신 행 수. 파싱에서 걸러진 행까지 포함한다 — "수신은 있는데 파싱 0" 이
  // 사이트 구조 변경 신호라 둘을 구분해야 한다.
  received: number;
  listings: ArtJobListing[];
  // 한 출처가 여러 곳을 따로 읽을 때(그리팅의 회사들) 곳별 결과. 일부만 실패하면 출처는 성공이라,
  // 이 값이 없으면 그 실패를 아무도 모른다.
  parts?: ArtJobSourcePart[];
}

export interface ArtJobSourcePart {
  name: string;
  // null = 성공.
  error: string | null;
}

// 회사 사진은 쓰지 않는다 — 실측(2026-10-13)에서 사무실·로고 사진이라 게임 그림체를 보여주지 못했다.
// KAKAO_IMAGE 는 플레이스토어에 없는 (미출시) 게임용 — 검색 결과라 공식 이미지가 아니므로 출처를 함께 싣는다.
// 확인 못 한 검색 1순위 그림(미리보기)은 싣지 않는다 — 실측(2026-10-15)에서 '회사명 게임' 검색 1순위가
// 대표 인물·사옥 간판·순위표·다른 게임 화면이었다. 확인 못 한 공고는 구글 검색 링크만 준다.
export type ArtJobImageOrigin = 'PLAY_STORE' | 'KAKAO_IMAGE';

export interface ArtJobImage {
  url: string;
  origin: ArtJobImageOrigin;
  // 검색 결과 이미지의 출처 사이트명(예: '인벤'). 플레이스토어 아이콘은 없다.
  sourceName?: string;
}

export interface ResolvedArtJobImage {
  // 제목 [대괄호] 에서 뽑은 게임명. 회사명·미공개 프로젝트면 null.
  gameTitle: string | null;
  // 그 게임이 맞다고 확인된 그림(플레이스토어 일치·기사 제목 확인).
  image: ArtJobImage | null;
  // image 가 공고의 게임이 아니라 회사 「대표게임」의 그림일 때 그 게임명. 받는 사람이 공고 게임으로
  // 오해하지 않게 본문·캡션에 '회사 대표작' 으로 밝힌다.
  representativeGame?: string | null;
  // image 가 null 일 때 구글 이미지 검색 링크.
  googleSearchUrl: string | null;
}

export interface DownloadedImage {
  buffer: Buffer;
  filename: string;
}
