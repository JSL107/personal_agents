import { NotionTask, NotionWorkspace } from '../notion.type';

export const NOTION_CLIENT_PORT = Symbol('NOTION_CLIENT_PORT');

// @notionhq/client Client 인스턴스를 주입하기 위한 DI 토큰. 어댑터 외부 직접 참조 금지.
// `NotionApiClient` 의 생성자에서만 주입받아 테스트 시 mock 으로 교체 가능하게 한다.
export const NOTION_CLIENT_INSTANCE = Symbol('NOTION_CLIENT_INSTANCE');

// 회사 워크스페이스용 Client (NOTION_WORK_TOKEN). 통합은 자기 워크스페이스만 읽으므로
// NOTION_WORK_TASK_DB_IDS 조회와 그 업무 페이지 상태 확인에만 쓴다. 쓰기 경로에는 넘기지 않는다.
export const NOTION_WORK_CLIENT_INSTANCE = Symbol(
  'NOTION_WORK_CLIENT_INSTANCE',
);

export interface ListActiveTasksOptions {
  // 미지정 시 NOTION_TASK_DB_IDS env 를 그대로 사용.
  databaseIds?: string[];
  // DB 한 건당 최대 결과 수 (무한 페이지네이션 방지).
  perDatabaseLimit?: number;
  // 수집 커서는 모든 DB 조회 성공 시에만 전진한다. 일반 호출자는 기존 부분 실패 허용.
  requireAllDatabases?: boolean;
  // OPS-6: Notion API 의 last_edited_time on_or_after 필터에 들어갈 ISO 8601 datetime (UTC).
  // 미지정 시 cutoff 적용 안 함 — usecase 가 ConfigService 기준으로 채워 넣는다.
  lastEditedSinceIsoDateTime?: string;
}

export interface NotionDraftPage {
  pageId: string;
  url: string;
  title: string;
  category: string;
  sourceType: string;
  tags: string[];
  summary: string;
  createdTime: string;
}

export interface QueryDraftPagesOptions {
  databaseId: string;
  statusPropertyName: string;
  statusValue: string;
  limit?: number;
}

// Day-page 블록 변환용 추상 타입. 도메인이 Notion SDK 에 의존하지 않도록 block 종류만 enum 형태로 노출.
// 어댑터가 Notion block 형식 (heading_2 / heading_3 / bulleted_list_item / paragraph / to_do / divider) 으로 변환.
// PRO-2++: bullet / paragraph / todo 3종에 optional `link?: string` — 있으면 전체 text 가 클릭 가능한 링크가 된다.
// http(s) 가 아닌 url 은 어댑터가 plain text 로 fallback 처리 (broken link 회피).
export interface NotionRichText {
  type: 'text';
  text: {
    content: string;
    link?: { url: string };
  };
  annotations?: {
    bold?: boolean;
    code?: boolean;
  };
}

interface NotionTextBlock {
  text: string;
  richText?: NotionRichText[];
}

export type NotionPlanBlock =
  | ({ type: 'heading' } & NotionTextBlock) // heading_2 — "Check in HH:MM" 등
  | ({ type: 'subheading' } & NotionTextBlock) // heading_3 — "오늘의 할 일" 등
  // children: 이 블록 안에 들여 넣을 하위 블록. Notion 은 한 요청에서 두 단계 깊이까지 받는다 — 한 단계만 쓴다.
  | ({
      type: 'bullet';
      link?: string;
      children?: NotionPlanBlock[];
    } & NotionTextBlock)
  | ({ type: 'numbered' } & NotionTextBlock)
  | ({ type: 'paragraph'; link?: string } & NotionTextBlock)
  | ({ type: 'quote' } & NotionTextBlock)
  | ({ type: 'code'; language: string } & NotionTextBlock)
  | ({ type: 'callout'; icon: string } & NotionTextBlock)
  | ({
      type: 'todo';
      checked?: boolean;
      link?: string;
      children?: NotionPlanBlock[];
    } & NotionTextBlock)
  | { type: 'divider' }
  // 이미지는 텍스트 블록이 아니다 — NotionTextBlock 교차 타입에 넣지 않는다.
  // fileUploadId 는 NotionFileUploadPort.uploadImage 가 돌려준 값이다.
  | { type: 'image'; fileUploadId: string };

export interface FindOrCreateDailyPageOptions {
  databaseId: string;
  title: string;
}

// 일반 페이지의 자식 페이지 (child_page) 패턴 — findOrCreateDailyPage 는 database 의 row 가 대상이지만
// PR careerLog 자동 적재처럼 사용자 지정 페이지 안에 일별 자식 페이지를 만드는 경우 본 method 사용.
// parentPageId 의 children 중 type='child_page' + title 일치한 것 우선, 없으면 새로 생성.
export interface FindOrCreateChildPageOptions {
  parentPageId: string;
  title: string;
}

export interface AppendBlocksOptions {
  pageId: string;
  blocks: NotionPlanBlock[];
}

export interface CreateDatabasePageOptions {
  databaseId: string;
  properties: Record<string, unknown>;
  blocks: unknown[];
  // 있으면 DB 스키마에서 title 타입 속성을 찾아 이 값을 넣는다. 제목 속성명은 DB 마다 달라
  // 호출부가 가정할 수 없고(`이름` / `제목` / `Name` …), 그렇다고 제목으로 기존 행을 재사용하는
  // findOrCreateDailyPage 를 쓰면 동명 글의 본문에 덧붙게 된다.
  title?: string;
}

export interface CreatedDatabasePage {
  pageId: string;
  url: string;
}

export interface ArchivePageOptions {
  pageId: string;
}

// DB page 의 properties 갱신. 블로그 자동 발행(상태/발행일/태그/요약 set) 용도.
// properties 는 Notion API properties payload 형식 — 호출부가 속성명/타입을 구성한다.
export interface UpdatePagePropertiesOptions {
  pageId: string;
  properties: Record<string, unknown>;
}

// 같은 day-page 안에서 "Check in *" 으로 시작하는 heading_2 섹션 (해당 heading + 다음 heading_2
// 직전까지의 모든 block) 을 모두 삭제하고 새 blocks 를 append. /worklog 의 "Check Out" 등
// 다른 heading_2 섹션은 그대로 보존된다.
// /today 가 같은 날 여러 번 호출돼도 Notion page 가 누적 append 되지 않고 최신 한 건만 남는다.
export interface ReplaceCheckInSectionOptions {
  pageId: string;
  blocks: NotionPlanBlock[];
}

// 페이지의 모든 child block 을 archive 한 뒤 blocks 를 append. 이력서 최신본 덮어쓰기 /
// 포트폴리오 전체 재작성 용도 (append-only 누적 방지). blocks 가 빈 배열이면 clear-only.
export interface ReplaceAllBlocksOptions {
  pageId: string;
  blocks: NotionPlanBlock[];
}

export interface NotionDailyPlanPage {
  pageId: string;
  url: string;
}

export interface GetPageStatusOptions {
  pageId: string;
  // 모르면(이 값이 생기기 전에 수집된 행) 개인 → 회사 순으로 시도한다.
  workspace?: NotionWorkspace | null;
}

export interface NotionPageStatus {
  properties: Record<string, string>;
  // 빈 people 속성은 properties 문자열 맵에서 빠지므로, 재배정 판정 전에 실제 속성 존재를 확인한다.
  propertyNames?: string[];
  archived: boolean;
  inTrash: boolean;
  lastEditedTime: string;
}

export class NotionPageNotAccessibleError extends Error {
  readonly cause: unknown;

  constructor(pageId: string, cause?: unknown) {
    super(`Notion page ${pageId} 접근 불가`);
    this.name = 'NotionPageNotAccessibleError';
    this.cause = cause;
  }
}

export interface NotionClientPort {
  listActiveTasks(options?: ListActiveTasksOptions): Promise<NotionTask[]>;
  getPageStatus(options: GetPageStatusOptions): Promise<NotionPageStatus>;
  queryDraftPages(options: QueryDraftPagesOptions): Promise<NotionDraftPage[]>;
  getPageMarkdown(pageId: string): Promise<string>;
  createDatabasePage(
    options: CreateDatabasePageOptions,
  ): Promise<CreatedDatabasePage>;
  archivePage(options: ArchivePageOptions): Promise<void>;
  // Day-page 조회: title 과 일치하는 기존 page 가 있으면 반환, 없으면 생성 (properties: title 만).
  // /today 는 Check-in 섹션, /worklog 는 Check-out 섹션을 같은 day-page 에 append 하는 방식.
  findOrCreateDailyPage(
    options: FindOrCreateDailyPageOptions,
  ): Promise<NotionDailyPlanPage>;
  // 일반 페이지의 자식 페이지 조회/생성 — PR careerLog 일별 자동 적재 용도.
  findOrCreateChildPage(
    options: FindOrCreateChildPageOptions,
  ): Promise<NotionDailyPlanPage>;
  // 기존 page 에 block 추가. /worklog 의 "Check Out" append 용도 (overwrite 의미 없음).
  appendBlocks(options: AppendBlocksOptions): Promise<void>;
  // DB page properties 갱신 — 블로그 자동 발행(상태=발행 등) 용도.
  updatePageProperties(options: UpdatePagePropertiesOptions): Promise<void>;
  // /today 의 "Check in" 섹션 전용 — 매 호출마다 기존 Check in 섹션 삭제 후 새로 입력.
  replaceCheckInSection(options: ReplaceCheckInSectionOptions): Promise<void>;
  // 페이지의 모든 child block 삭제(archive) 후 blocks append — 최신본 덮어쓰기 용도.
  replaceAllBlocks(options: ReplaceAllBlocksOptions): Promise<void>;
}
