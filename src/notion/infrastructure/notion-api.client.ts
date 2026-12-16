import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, isFullPage as isFullNotionPage } from '@notionhq/client';
// SDK 가 index 에서 내보내지 않는 응답 타입 — pages.retrieve 의 반환 타입과 같다.
import type { GetPageResponse } from '@notionhq/client/build/src/api-endpoints';
import { match } from 'ts-pattern';

import { appendIntegrationHint } from '../../common/domain/integration-failure-hint';
import { DomainStatus } from '../../common/exception/domain-status.enum';
import { NotionException } from '../domain/notion.exception';
import { NotionTask, NotionWorkspace } from '../domain/notion.type';
import { NotionErrorCode } from '../domain/notion-error-code.enum';
import {
  AppendBlocksOptions,
  ArchivePageOptions,
  CreateDatabasePageOptions,
  CreatedDatabasePage,
  FindOrCreateChildPageOptions,
  FindOrCreateDailyPageOptions,
  GetPageStatusOptions,
  ListActiveTasksOptions,
  NOTION_CLIENT_INSTANCE,
  NOTION_WORK_CLIENT_INSTANCE,
  NotionClientPort,
  NotionDailyPlanPage,
  NotionDraftPage,
  NotionPageNotAccessibleError,
  NotionPageStatus,
  NotionPlanBlock,
  NotionRichText,
  QueryDraftPagesOptions,
  ReplaceAllBlocksOptions,
  ReplaceCheckInSectionOptions,
  UpdatePagePropertiesOptions,
} from '../domain/port/notion-client.port';
import { blocksToMarkdown, NotionReadBlock } from './blocks-to-markdown';

const DEFAULT_PER_DB_LIMIT = 50;
const DEFAULT_DRAFT_PAGE_LIMIT = 20;
const MARKDOWN_BLOCK_PAGE_LIMIT = 5;
const MARKDOWN_BLOCK_PAGE_SIZE = 100;
const NOTION_QUERY_PAGE_SIZE = 100;
const PAGE_ACCESS_ERROR_STATUSES = new Set([401, 403, 404]);
const PAGE_ACCESS_ERROR_CODES = new Set([
  'unauthorized',
  'restricted_resource',
  'object_not_found',
]);

// Notion blocks.children.append API 한 요청당 최대 100 child block — 이 이상은 분할 append.
// codex review bcpccaqik P2 지적 대응.
const APPEND_BLOCKS_CHUNK_SIZE = 100;

interface QueryDbOrNullInput {
  client: Client | null | undefined;
  databaseId: string;
  perDatabaseLimit: number;
  newestFirst?: boolean;
  lastEditedSinceIsoDateTime?: string;
  // 전부 받아야 하는 호출자(수집기)만 잘림을 경고한다 — PM 등은 상한이 의도라 매번 찍히면 소음이다.
  warnOnTruncation: boolean;
}

type QueriedDatabaseRow = Awaited<
  ReturnType<Client['databases']['query']>
>['results'][number];

interface QueryDraftResultsInput {
  databaseId: string;
  statusPropertyName: string;
  statusValue: string;
  limit: number;
  startCursor?: string;
}

interface ToNotionTaskInput {
  page: FullPage;
  databaseId: string;
  workspace: NotionWorkspace;
}

interface RetrievePageStatusInput {
  pageId: string;
  fallbackToWork: boolean;
}

interface RetrieveWorkPageStatusInput {
  pageId: string;
  // 개인 Client 를 거치지 않고 바로 온 경우(회사 업무로 기록된 행)는 없다.
  personalError?: unknown;
}

@Injectable()
export class NotionApiClient implements NotionClientPort {
  private readonly logger = new Logger(NotionApiClient.name);

  // 동일 (databaseId|title) 에 대한 동시 findOrCreate 를 직렬화하는 in-process mutex.
  // codex review bcpccaqik P2: Slack retry / /today + /worklog 동시 호출 시 중복 page 생성 방지.
  // 멀티-instance 배포 시에는 post-create dedupe 가 추가로 필요하나 현재 싱글 프로세스 전제.
  // 일반 페이지의 자식 페이지 (PR careerLog 자동 일별 적재) 용 mutex. dayPageLocks 와 별도.
  private readonly childPageLocks = new Map<
    string,
    Promise<NotionDailyPlanPage>
  >();

  private readonly dayPageLocks = new Map<
    string,
    Promise<NotionDailyPlanPage>
  >();

  // 같은 pageId 에 대한 동시 replaceCheckInSection 을 직렬화 — 두 /today 가 같은 시점에
  // 들어오면 둘 다 동일 초기 state 를 읽고 각자 append 해 Check in 섹션이 두 개 남는 race
  // 방지 (codex review aaed1c2 P2 지적).
  private readonly checkInLocks = new Map<string, Promise<void>>();

  // 같은 pageId 에 대한 동시 replaceAllBlocks 직렬화 — replaceCheckInSection 과 동일 패턴.
  private readonly replaceAllLocks = new Map<string, Promise<void>>();

  constructor(
    @Inject(NOTION_CLIENT_INSTANCE) private readonly client: Client | null,
    private readonly configService: ConfigService,
    @Optional()
    @Inject(NOTION_WORK_CLIENT_INSTANCE)
    private readonly workClient?: Client | null,
  ) {}

  async listActiveTasks({
    databaseIds,
    perDatabaseLimit = DEFAULT_PER_DB_LIMIT,
    newestFirst,
    lastEditedSinceIsoDateTime,
    requireAllDatabases = false,
  }: ListActiveTasksOptions = {}): Promise<NotionTask[]> {
    if (!this.client) {
      throw new NotionException({
        code: NotionErrorCode.TOKEN_NOT_CONFIGURED,
        message:
          'NOTION_TOKEN 이 .env 에 설정되지 않아 Notion API 호출이 불가합니다.',
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }

    const workDbIds = this.readIdList('NOTION_WORK_TASK_DB_IDS');
    const targetDbs = databaseIds ?? [
      ...this.readIdList('NOTION_TASK_DB_IDS'),
      ...workDbIds,
    ];
    if (targetDbs.length === 0) {
      // 토큰은 있지만 DB ID 가 없으면 빈 결과 — graceful (PM 이 그냥 없는 입력으로 처리).
      return [];
    }

    const tasks: NotionTask[] = [];
    let failedDbCount = 0;
    for (const databaseId of targetDbs) {
      const workspace = this.isListed(databaseId, workDbIds)
        ? NotionWorkspace.WORK
        : NotionWorkspace.PERSONAL;
      const rows = await this.queryDbOrNull({
        client:
          workspace === NotionWorkspace.WORK ? this.workClient : this.client,
        databaseId,
        perDatabaseLimit,
        newestFirst,
        lastEditedSinceIsoDateTime,
        warnOnTruncation: requireAllDatabases,
      });
      if (!rows) {
        failedDbCount += 1;
        continue;
      }
      for (const page of rows) {
        if (!isFullPage(page)) {
          continue;
        }
        tasks.push(this.toNotionTask({ page, databaseId, workspace }));
      }
    }

    // 대상 DB 가 전부 실패하면 호출부에는 "할 일 0건" 으로만 보여 "정말 비었다" 와 구분되지 않는다.
    // 일반 호출자의 부분 실패는 기존대로 skip + warn. 수집기는 커서가 앞서가지 않도록
    // requireAllDatabases 로 일부 실패도 예외로 받는다.
    // 소비처 3곳은 이미 실패 배선을 갖고 있다 — PM / PO Shadow 는 try/catch 로 degrade 하고
    // (PO Shadow 는 degradedSources 표시까지), 잠재의식은 engine 이 baseline 전진을 건너뛴다.
    // 예외가 없던 동안에는 권한이 끊겨도 "항목이 전부 사라졌다" 로 읽혀 baseline 이 그대로 전진했다.
    if (
      failedDbCount === targetDbs.length ||
      (requireAllDatabases && failedDbCount > 0)
    ) {
      throw new NotionException({
        code: NotionErrorCode.REQUEST_FAILED,
        message:
          failedDbCount === targetDbs.length
            ? `Notion task DB ${targetDbs.length}건 조회가 모두 실패해 "빈 DB" 와 구분할 수 없다. 통합 연결(Connections) 공유 여부와 DB ID 를 확인할 것.`
            : `Notion task DB ${targetDbs.length}건 중 ${failedDbCount}건 조회 실패. 통합 연결(Connections) 공유 여부와 DB ID 를 확인할 것.`,
        status: DomainStatus.BAD_GATEWAY,
      });
    }

    return tasks;
  }

  async getPageStatus({
    pageId,
    workspace,
  }: GetPageStatusOptions): Promise<NotionPageStatus> {
    const page = await this.retrievePageIn({ pageId, workspace });
    if (!isFullNotionPage(page)) {
      throw new NotionException({
        code: NotionErrorCode.REQUEST_FAILED,
        message: `Notion page ${pageId} 조회 실패 — partial response.`,
      });
    }
    return {
      properties: toNotionProperties(page.properties),
      archived: page.archived,
      inTrash: page.in_trash,
      lastEditedTime: page.last_edited_time,
    };
  }

  // 워크스페이스를 알면 그 통합으로만 묻는다 — 남의 통합으로 먼저 찔러 보면 SDK 가 매번
  // object_not_found 경고를 찍어 진짜 접근 실패가 그 소음에 묻힌다.
  private async retrievePageIn({
    pageId,
    workspace,
  }: GetPageStatusOptions): Promise<GetPageResponse> {
    if (workspace === NotionWorkspace.WORK) {
      if (!this.workClient) {
        throw new NotionException({
          code: NotionErrorCode.TOKEN_NOT_CONFIGURED,
          message: `Notion page ${pageId} 는 회사 워크스페이스 업무인데 NOTION_WORK_TOKEN 이 설정되지 않았습니다.`,
          status: DomainStatus.PRECONDITION_FAILED,
        });
      }
      return await this.retrieveWorkPageStatus({ pageId });
    }
    this.assertClientConfigured('getPageStatus');
    // 워크스페이스를 모르는 행(이 값이 생기기 전에 수집된 업무)만 회사 Client 로 한 번 더 본다.
    const fallbackToWork = workspace !== NotionWorkspace.PERSONAL;
    return await this.retrievePageStatus({ pageId, fallbackToWork });
  }

  private async retrievePageStatus({
    pageId,
    fallbackToWork,
  }: RetrievePageStatusInput): Promise<GetPageResponse> {
    try {
      return await this.client!.pages.retrieve({ page_id: pageId });
    } catch (error: unknown) {
      if (isPageAccessError(error)) {
        if (fallbackToWork && this.workClient) {
          return await this.retrieveWorkPageStatus({
            pageId,
            personalError: error,
          });
        }
        throw new NotionPageNotAccessibleError(pageId, error);
      }
      throw this.wrapRequestFailed(error, `Notion page ${pageId} 조회 실패`);
    }
  }

  private async retrieveWorkPageStatus({
    pageId,
    personalError,
  }: RetrieveWorkPageStatusInput): Promise<GetPageResponse> {
    try {
      return await this.workClient!.pages.retrieve({ page_id: pageId });
    } catch (error: unknown) {
      if (isPageAccessError(error)) {
        throw new NotionPageNotAccessibleError(pageId, personalError ?? error);
      }
      throw this.wrapRequestFailed(error, `Notion page ${pageId} 조회 실패`);
    }
  }

  async queryDraftPages({
    databaseId,
    statusPropertyName,
    statusValue,
    limit = DEFAULT_DRAFT_PAGE_LIMIT,
  }: QueryDraftPagesOptions): Promise<NotionDraftPage[]> {
    this.assertClientConfigured('queryDraftPages');
    const propertyNames: DraftPropertyNames = {
      tags: this.configService.get<string>('BLOG_NOTION_PROP_TAGS'),
      summary: this.configService.get<string>('BLOG_NOTION_PROP_SUMMARY'),
    };
    try {
      const results = await this.queryDraftResults({
        databaseId,
        statusPropertyName,
        statusValue,
        limit,
      });
      const pages: NotionDraftPage[] = [];
      for (const result of results) {
        if (isFullPage(result)) {
          pages.push(toNotionDraftPage(result, propertyNames));
        }
      }
      return pages;
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion 블로그 초안 DB ${databaseId} 조회 실패`,
      );
    }
  }

  // Notion 은 한 번에 최대 100건만 준다 — limit 까지 next_cursor 를 따라간다.
  // 오래된 순 정렬이라 첫 페이지에서 끊으면 가장 최근 초안이 발행 후보에서 빠진다.
  private async queryDraftResults({
    databaseId,
    statusPropertyName,
    statusValue,
    limit,
    startCursor,
  }: QueryDraftResultsInput): Promise<QueriedDatabaseRow[]> {
    const response = await this.client!.databases.query({
      database_id: databaseId,
      filter: {
        property: statusPropertyName,
        select: { equals: statusValue },
      },
      sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
      page_size: Math.min(limit, NOTION_QUERY_PAGE_SIZE),
      ...(startCursor ? { start_cursor: startCursor } : {}),
    });
    const remaining = limit - response.results.length;
    const nextCursor = response.has_more ? response.next_cursor : null;
    if (!nextCursor || remaining <= 0) {
      return response.results;
    }
    const rest = await this.queryDraftResults({
      databaseId,
      statusPropertyName,
      statusValue,
      limit: remaining,
      startCursor: nextCursor,
    });
    return [...response.results, ...rest];
  }

  async getPageMarkdown(pageId: string): Promise<string> {
    this.assertClientConfigured('getPageMarkdown');
    const blocks: NotionReadBlock[] = [];
    let cursor: string | undefined;
    let remaining = false;

    try {
      for (
        let pageNumber = 0;
        pageNumber < MARKDOWN_BLOCK_PAGE_LIMIT;
        pageNumber += 1
      ) {
        const response = await this.client!.blocks.children.list({
          block_id: pageId,
          start_cursor: cursor,
          page_size: MARKDOWN_BLOCK_PAGE_SIZE,
        });
        blocks.push(
          ...response.results
            .map(toNotionReadBlock)
            .filter((block): block is NotionReadBlock => block !== null),
        );
        remaining = Boolean(response.has_more && response.next_cursor);
        if (!remaining) {
          break;
        }
        cursor = response.next_cursor ?? undefined;
      }
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion page ${pageId} block 조회 실패`,
      );
    }

    // 상한에 걸린 채 조용히 반환하면 뒷부분이 잘린 본문이 정상 Markdown 으로 승인·발행된다.
    // 잘린 글을 발행하는 것보다 실패가 낫다 (try 밖 — 위 catch 가 삼키면 안 된다).
    if (remaining) {
      throw new NotionException({
        code: NotionErrorCode.REQUEST_FAILED,
        message: `Notion page ${pageId} 본문이 조회 상한(${
          MARKDOWN_BLOCK_PAGE_LIMIT * MARKDOWN_BLOCK_PAGE_SIZE
        } block)을 넘어 일부만 읽혔습니다. 초안을 나눠주세요.`,
      });
    }

    return blocksToMarkdown(blocks);
  }

  async createDatabasePage({
    databaseId,
    properties,
    blocks,
    title,
  }: CreateDatabasePageOptions): Promise<CreatedDatabasePage> {
    this.assertClientConfigured('createDatabasePage');
    const resolvedProperties =
      title === undefined
        ? properties
        : {
            ...properties,
            [await this.resolveTitlePropertyName(databaseId)]: {
              title: [{ text: { content: title } }],
            },
          };
    try {
      const children = blocks
        .slice(0, APPEND_BLOCKS_CHUNK_SIZE)
        .map((block) => toNotionBlock(block as NotionPlanBlock));
      const response = await this.client!.pages.create({
        parent: { database_id: databaseId },
        properties: resolvedProperties as Parameters<
          Client['pages']['create']
        >[0]['properties'],
        children: children as Parameters<
          Client['pages']['create']
        >[0]['children'],
      });
      const pageId = typeof response.id === 'string' ? response.id : '';
      const url =
        'url' in response && typeof response.url === 'string'
          ? response.url
          : '';
      return { pageId, url };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion DB ${databaseId} page 생성 실패`,
      );
    }
  }

  async archivePage({ pageId }: ArchivePageOptions): Promise<void> {
    this.assertClientConfigured('archivePage');
    try {
      await this.client!.pages.update({
        page_id: pageId,
        archived: true,
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `Notion page ${pageId} archive 실패`);
    }
  }

  // 한 DB 가 권한 미부여 / not_found 면 null 반환 — 다른 DB 는 계속 (listActiveTasks 안에서 skip).
  // try/catch + null 패턴을 별도 helper 로 추출해 caller 가 let 없이 const 로 받게 한다.
  // OPS-6: lastEditedSinceIsoDateTime 이 있으면 last_edited_time timestamp filter 추가 — long-tail 컷.
  private async queryDbOrNull({
    client,
    databaseId,
    perDatabaseLimit,
    newestFirst,
    lastEditedSinceIsoDateTime,
    warnOnTruncation,
  }: QueryDbOrNullInput): Promise<QueriedDatabaseRow[] | null> {
    if (!client) {
      this.logger.warn(
        `Notion DB ${databaseId} 조회 실패 (skip): NOTION_WORK_TASK_DB_IDS 에 있지만 NOTION_WORK_TOKEN 이 설정되지 않았습니다.`,
      );
      return null;
    }
    try {
      // Notion 은 한 번에 최대 100건만 준다 — perDatabaseLimit 까지 next_cursor 를 따라간다.
      const rows: QueriedDatabaseRow[] = [];
      let cursor: string | undefined;
      do {
        const response = await client.databases.query({
          database_id: databaseId,
          ...(newestFirst
            ? {
                sorts: [
                  {
                    timestamp: 'last_edited_time' as const,
                    direction: 'descending' as const,
                  },
                ],
              }
            : {}),
          page_size: Math.min(
            perDatabaseLimit - rows.length,
            NOTION_QUERY_PAGE_SIZE,
          ),
          ...(cursor ? { start_cursor: cursor } : {}),
          ...(lastEditedSinceIsoDateTime
            ? {
                filter: {
                  timestamp: 'last_edited_time' as const,
                  last_edited_time: { on_or_after: lastEditedSinceIsoDateTime },
                },
              }
            : {}),
        });
        rows.push(...response.results);
        cursor =
          response.has_more && response.next_cursor
            ? response.next_cursor
            : undefined;
      } while (cursor && rows.length < perDatabaseLimit);
      if (cursor && warnOnTruncation) {
        this.logger.warn(
          `Notion DB ${databaseId} 조회가 ${perDatabaseLimit}건 한도에서 잘렸습니다 — 뒤쪽 행은 이번 회차에 빠집니다.`,
        );
      }
      return rows;
    } catch (error: unknown) {
      // 삼키고 null 을 돌려주는 경로 — 호출부에는 "할 일 0건" 으로만 보인다.
      // 로그가 유일한 단서라 여기에 행동 한 줄을 붙인다.
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        appendIntegrationHint(
          `Notion DB ${databaseId} 조회 실패 (skip): ${reason}`,
          error,
        ),
      );
      return null;
    }
  }

  // 일반 페이지의 자식 페이지 (PR careerLog 일별 적재) 패턴.
  // findOrCreateDailyPage 와 분리 — 본 method 의 parent 는 database 가 아니라 일반 page.
  // 동일 (parentPageId, title) 동시 호출은 in-process mutex 로 직렬화 — 중복 자식 페이지 생성 회피.
  async findOrCreateChildPage({
    parentPageId,
    title,
  }: FindOrCreateChildPageOptions): Promise<NotionDailyPlanPage> {
    this.assertClientConfigured('findOrCreateChildPage');
    const lockKey = `${parentPageId}|${title}`;
    const pending = this.childPageLocks.get(lockKey);
    if (pending) {
      return pending;
    }
    const work = this.resolveChildPage(parentPageId, title).finally(() => {
      this.childPageLocks.delete(lockKey);
    });
    this.childPageLocks.set(lockKey, work);
    return work;
  }

  private async resolveChildPage(
    parentPageId: string,
    title: string,
  ): Promise<NotionDailyPlanPage> {
    const existing = await this.findChildPageByTitle(parentPageId, title);
    if (existing) {
      return existing;
    }
    try {
      const response = await this.client!.pages.create({
        parent: { page_id: parentPageId },
        properties: {
          title: { title: [{ text: { content: title } }] },
        },
      });
      const pageId = typeof response.id === 'string' ? response.id : '';
      const url =
        'url' in response && typeof response.url === 'string'
          ? response.url
          : '';
      return { pageId, url };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion 자식 페이지 생성 실패 (parent ${parentPageId}, title "${title}")`,
      );
    }
  }

  // 부모 페이지의 children blocks 페이지네이션 — type='child_page' + title 일치한 것 검색.
  // 일반적 운영 (~수백 자식) 에서 paginate 3~5번 안. 자식 페이지가 폭증하면 향후 DB 패턴 검토.
  private async findChildPageByTitle(
    parentPageId: string,
    title: string,
  ): Promise<NotionDailyPlanPage | null> {
    let cursor: string | undefined;
    try {
      do {
        const response = await this.client!.blocks.children.list({
          block_id: parentPageId,
          start_cursor: cursor,
          page_size: 100,
        });
        for (const child of response.results) {
          if (
            'type' in child &&
            child.type === 'child_page' &&
            'child_page' in child &&
            (child.child_page as { title?: string } | undefined)?.title ===
              title
          ) {
            // child_page block 자체에는 url 없음 — pages.retrieve 로 별도 조회.
            const page = await this.client!.pages.retrieve({
              page_id: child.id,
            });
            const url =
              'url' in page && typeof page.url === 'string' ? page.url : '';
            return { pageId: child.id, url };
          }
        }
        cursor =
          response.has_more && response.next_cursor
            ? response.next_cursor
            : undefined;
      } while (cursor !== undefined);
      return null;
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion 부모 페이지 ${parentPageId} children 조회 실패`,
      );
    }
  }

  async findOrCreateDailyPage({
    databaseId,
    title,
  }: FindOrCreateDailyPageOptions): Promise<NotionDailyPlanPage> {
    this.assertClientConfigured('findOrCreateDailyPage');

    // 같은 (databaseId, title) 요청이 동시에 들어오면 in-process mutex 로 직렬화.
    const lockKey = `${databaseId}|${title}`;
    const pending = this.dayPageLocks.get(lockKey);
    if (pending) {
      return pending;
    }
    const work = this.resolveDayPage(databaseId, title).finally(() => {
      this.dayPageLocks.delete(lockKey);
    });
    this.dayPageLocks.set(lockKey, work);
    return work;
  }

  // mutex 안에서 실제 Notion 호출 수행. 기존 page 있으면 재사용, 없으면 create.
  // 생성 뒤 중복 정리(post-create dedupe)는 하지 않는다 — 같은 프로세스 안의 동시 호출은 위 mutex 가 막고,
  // 여러 프로세스가 동시에 만드는 경우는 막지 못한다(클래스 상단 주석의 싱글 프로세스 전제).
  private async resolveDayPage(
    databaseId: string,
    title: string,
  ): Promise<NotionDailyPlanPage> {
    const titlePropertyName = await this.resolveTitlePropertyName(databaseId);

    const existing = await this.queryByTitle(
      databaseId,
      titlePropertyName,
      title,
    );
    if (existing) {
      return existing;
    }

    try {
      const response = await this.client!.pages.create({
        parent: { database_id: databaseId },
        properties: {
          [titlePropertyName]: {
            title: [{ text: { content: title } }],
          },
        },
      });
      const pageId = typeof response.id === 'string' ? response.id : '';
      const url =
        'url' in response && typeof response.url === 'string'
          ? response.url
          : '';
      return { pageId, url };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion day-page 생성 실패 (DB ${databaseId})`,
      );
    }
  }

  private async queryByTitle(
    databaseId: string,
    titlePropertyName: string,
    title: string,
  ): Promise<NotionDailyPlanPage | null> {
    try {
      const existing = await this.client!.databases.query({
        database_id: databaseId,
        filter: {
          property: titlePropertyName,
          title: { equals: title },
        },
        page_size: 1,
      });
      const first = existing.results[0];
      if (first && isFullPage(first)) {
        return { pageId: first.id, url: first.url };
      }
      return null;
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `Notion DB ${databaseId} 조회 실패`);
    }
  }

  // /today 가 같은 day-page 에 여러 번 호출돼도 Notion 에 누적되지 않도록 — 기존 "Check in *"
  // heading_2 섹션(다음 heading_2 직전까지) 들을 모두 archive 후 신규 blocks 를 append.
  // /worklog 의 "Check Out" 처럼 다른 heading_2 로 시작하는 섹션은 보존된다.
  // 순서가 중요: (1) 기존 Check in block id 수집 → (2) 신규 append → (3) 수집한 기존 id archive.
  // append 가 실패하면 throw 만 하고 기존 Check in 은 그대로 살아남는다 (codex review aaed1c2 P2 지적).
  async replaceCheckInSection({
    pageId,
    blocks,
  }: ReplaceCheckInSectionOptions): Promise<void> {
    this.assertClientConfigured('replaceCheckInSection');

    // per-page mutex — 동시 /today N건이 직렬 실행되도록 chain-and-replace.
    // `await pending` 후 새 work 생성 패턴은 N≥3 일 때 첫 한 건만 직렬화되고 나머지가
    // 동시에 풀리는 race 가 있어 (codex review 64070f3 P2), previous.then(...) 으로
    // map 항목 자체를 chain 시킨다. 모든 후속 호출이 이전 work 의 완료를 보장 후 시작.
    const previous = this.checkInLocks.get(pageId) ?? Promise.resolve();
    // 이전 호출이 throw 했어도 후속 호출은 정상 진행돼야 한다 — catch 로 swallow.
    // finally 도 동일 work chain 안에 fold — caller 의 await/catch 가 cleanup 까지 커버.
    // finally 를 별도 promise 로 분기하면 reject 시 unhandled rejection 으로 누수 (codex review a8b249d P1).
    const work: Promise<void> = previous
      .catch(() => undefined)
      .then(() => this.runReplaceCheckInSection(pageId, blocks))
      .finally(() => {
        // 후속 호출이 이미 lock 을 교체했을 수 있으므로 자기 work 일 때만 삭제.
        if (this.checkInLocks.get(pageId) === work) {
          this.checkInLocks.delete(pageId);
        }
      });
    this.checkInLocks.set(pageId, work);
    return work;
  }

  async replaceAllBlocks({
    pageId,
    blocks,
  }: ReplaceAllBlocksOptions): Promise<void> {
    this.assertClientConfigured('replaceAllBlocks');
    const previous = this.replaceAllLocks.get(pageId) ?? Promise.resolve();
    const work: Promise<void> = previous
      .catch(() => undefined)
      .then(() => this.runReplaceAllBlocks(pageId, blocks))
      .finally(() => {
        if (this.replaceAllLocks.get(pageId) === work) {
          this.replaceAllLocks.delete(pageId);
        }
      });
    this.replaceAllLocks.set(pageId, work);
    return work;
  }

  private async runReplaceAllBlocks(
    pageId: string,
    blocks: NotionPlanBlock[],
  ): Promise<void> {
    let existingIds: string[];
    try {
      existingIds = await this.collectAllBlockIds(pageId);
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion page ${pageId} 의 기존 block 조회 실패`,
      );
    }

    // 신규 append 먼저 — 실패 시 기존이 그대로 남는다 (replaceCheckInSection 과 동일 정책).
    await this.appendBlocks({ pageId, blocks });

    for (const blockId of existingIds) {
      try {
        await this.client!.blocks.delete({ block_id: blockId });
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          appendIntegrationHint(
            `Notion page ${pageId} 기존 block ${blockId} archive 실패 (skip — 신규는 정상 추가됨): ${reason}`,
            error,
          ),
        );
      }
    }
  }

  private async collectAllBlockIds(pageId: string): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await this.client!.blocks.children.list({
        block_id: pageId,
        start_cursor: cursor,
        page_size: 100,
      });
      for (const child of response.results) {
        if ('id' in child && typeof child.id === 'string') {
          ids.push(child.id);
        }
      }
      cursor = response.has_more
        ? (response.next_cursor ?? undefined)
        : undefined;
    } while (cursor);
    return ids;
  }

  private async runReplaceCheckInSection(
    pageId: string,
    blocks: NotionPlanBlock[],
  ): Promise<void> {
    let existingIds: string[];
    try {
      existingIds = await this.collectCheckInSectionBlockIds(pageId);
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion page ${pageId} 의 기존 Check in 섹션 조회 실패`,
      );
    }

    // 신규 append 가 먼저 — 이 단계가 실패하면 기존 Check in 은 그대로 남는다 (P2 mitigation).
    await this.appendBlocks({ pageId, blocks });

    // 신규가 안전히 들어간 뒤에야 기존 archive. archive 실패하면 두 섹션이 잠시 공존 — append 가
    // 0건일 때보다 나은 trade-off (사용자가 lost data 경험 안 하도록).
    for (const blockId of existingIds) {
      try {
        // archive — Notion API 의 blocks.delete 는 archive=true 로 마킹 (hard delete 아님).
        await this.client!.blocks.delete({ block_id: blockId });
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          appendIntegrationHint(
            `Notion page ${pageId} 기존 Check in block ${blockId} archive 실패 (skip — 신규는 정상 추가됨): ${reason}`,
            error,
          ),
        );
      }
    }
  }

  // 페이지의 자식 블록을 순회하면서 "Check in *" heading_2 부터 다음 heading_2 직전까지의 block id 를 수집.
  // 같은 page 에 과거 호출로 여러 Check in 섹션이 누적돼 있으면 모두 잡아서 한 번에 archive 한다.
  private async collectCheckInSectionBlockIds(
    pageId: string,
  ): Promise<string[]> {
    const ids: string[] = [];
    let inCheckInSection = false;
    let cursor: string | undefined;

    do {
      const response = await this.client!.blocks.children.list({
        block_id: pageId,
        start_cursor: cursor,
        page_size: 100,
      });
      for (const child of response.results) {
        const heading = isHeading2WithCheckInPrefix(child);
        if (heading.isHeading2) {
          inCheckInSection = heading.startsWithCheckIn;
          if (inCheckInSection) {
            ids.push((child as { id: string }).id);
          }
          continue;
        }
        if (inCheckInSection) {
          ids.push((child as { id: string }).id);
        }
      }
      cursor = response.has_more
        ? (response.next_cursor ?? undefined)
        : undefined;
    } while (cursor);

    return ids;
  }

  async appendBlocks({ pageId, blocks }: AppendBlocksOptions): Promise<void> {
    this.assertClientConfigured('appendBlocks');
    if (blocks.length === 0) {
      return;
    }
    // Notion API 는 한 요청당 child 100개 제한 — 그 이상은 chunk 순차 append.
    const children = blocks.map(toNotionBlock);
    const chunks = Array.from(
      { length: Math.ceil(children.length / APPEND_BLOCKS_CHUNK_SIZE) },
      (_, index) =>
        children.slice(
          index * APPEND_BLOCKS_CHUNK_SIZE,
          (index + 1) * APPEND_BLOCKS_CHUNK_SIZE,
        ),
    );
    for (const [index, chunk] of chunks.entries()) {
      try {
        await this.client!.blocks.children.append({
          block_id: pageId,
          children: chunk as Parameters<
            Client['blocks']['children']['append']
          >[0]['children'],
        });
      } catch (error: unknown) {
        throw this.wrapRequestFailed(
          error,
          `Notion page ${pageId} block append 실패 (chunk ${index})`,
        );
      }
    }
  }

  async updatePageProperties({
    pageId,
    properties,
  }: UpdatePagePropertiesOptions): Promise<void> {
    this.assertClientConfigured('updatePageProperties');
    try {
      await this.client!.pages.update({
        page_id: pageId,
        properties: properties as Parameters<
          Client['pages']['update']
        >[0]['properties'],
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion page ${pageId} 속성 업데이트 실패`,
      );
    }
  }

  // 모든 Notion 호출 실패가 이 한 지점을 지난다 — Notion 이 준 code 를 여기서 한 번
  // 한국어 행동으로 옮기면 Slack 카드·로그·원장이 같은 안내를 함께 받는다.
  // GitHub 클라이언트의 같은 이름 helper 와 짝이다.
  private wrapRequestFailed(error: unknown, prefix: string): NotionException {
    const reason = error instanceof Error ? error.message : String(error);
    return new NotionException({
      code: NotionErrorCode.REQUEST_FAILED,
      message: appendIntegrationHint(`${prefix}: ${reason}`, error),
      cause: error,
    });
  }

  private assertClientConfigured(operation: string): void {
    if (!this.client) {
      throw new NotionException({
        code: NotionErrorCode.TOKEN_NOT_CONFIGURED,
        message: `NOTION_TOKEN 이 .env 에 설정되지 않아 Notion API 호출이 불가합니다. (${operation})`,
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
  }

  // DB schema 에서 type === 'title' 인 property 의 이름을 반환 (DB 마다 "이름"/"Name"/"Title" 등 다름).
  // 매 호출마다 databases.retrieve 호출 — /today 는 하루 몇 번이라 성능 우려 없음.
  private async resolveTitlePropertyName(databaseId: string): Promise<string> {
    // 두 호출부(`createDatabasePage` · `resolveDayPage`) 모두 이 호출을 try 밖에서 한다 —
    // 감싸지 않으면 Notion 원문("Could not find database ...")이 그대로 사용자에게 나간다.
    // DB 를 통합에 연결하지 않았을 때 가장 먼저 깨지는 자리가 여기다.
    let db: Awaited<ReturnType<Client['databases']['retrieve']>>;
    try {
      db = await this.client!.databases.retrieve({
        database_id: databaseId,
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `Notion DB ${databaseId} schema 조회 실패`,
      );
    }
    if (!('properties' in db)) {
      throw new NotionException({
        code: NotionErrorCode.REQUEST_FAILED,
        message: `Notion DB ${databaseId} schema 조회 실패 — partial response.`,
      });
    }
    for (const [name, prop] of Object.entries(db.properties)) {
      if (
        typeof prop === 'object' &&
        prop !== null &&
        (prop as { type?: string }).type === 'title'
      ) {
        return name;
      }
    }
    throw new NotionException({
      code: NotionErrorCode.REQUEST_FAILED,
      message: `Notion DB ${databaseId} 에 title property 가 없습니다.`,
    });
  }

  // Notion 은 ID 를 하이픈 있는/없는 형태로 섞어 쓴다 — 비교는 하이픈을 지운 소문자로.
  private isListed(databaseId: string, ids: string[]): boolean {
    const normalize = (id: string): string =>
      id.replace(/-/g, '').toLowerCase();
    return ids.some((id) => normalize(id) === normalize(databaseId));
  }

  private readIdList(key: string): string[] {
    const raw = this.configService.get<string>(key);
    if (!raw) {
      return [];
    }
    return raw
      .split(',')
      .map((token) => token.trim())
      .filter((token) => token.length > 0);
  }

  private toNotionTask({
    page,
    databaseId,
    workspace,
  }: ToNotionTaskInput): NotionTask {
    const entries = Object.entries(page.properties);
    const titleEntry = entries.find(([, raw]) => raw.type === 'title');
    const titleText = titleEntry ? collectPlainText(titleEntry[1].title) : '';
    const title = titleText.length > 0 ? titleText : '(제목 없음)';

    return {
      databaseId,
      workspace,
      pageId: page.id,
      url: page.url,
      title,
      lastEditedTime: page.last_edited_time,
      properties: toNotionProperties(page.properties),
      propertiesById: toNotionPropertiesById(page.properties),
    };
  }
}

// PRO-2++: link 가 있고 http(s) 스킴이면 rich_text 의 link annotation 적용 (전체 텍스트 클릭 가능).
// http(s) 외 스킴은 broken link 회피 위해 plain text 로 fallback (Slack renderTitleWithLink 와 동일 정책).
const isSafeHttpUrl = (url: string): boolean =>
  url.startsWith('http://') || url.startsWith('https://');

const buildRichText = (text: string, link?: string): NotionRichText[] => {
  const characters = Array.from(text);
  const chunks = Array.from(
    { length: Math.ceil(characters.length / 2_000) },
    (_, index) => characters.slice(index * 2_000, (index + 1) * 2_000).join(''),
  );
  if (link && link.length > 0 && isSafeHttpUrl(link)) {
    return chunks.map((content) => ({
      type: 'text',
      text: { content, link: { url: link } },
    }));
  }
  return chunks.map((content) => ({ type: 'text', text: { content } }));
};

const resolveRichText = ({
  text,
  richText,
  link,
}: {
  text: string;
  richText?: NotionRichText[];
  link?: string;
}): NotionRichText[] => richText ?? buildRichText(text, link);

// NotionPlanBlock → Notion API block 형식.
// semantic discriminated union — ts-pattern 으로 exhaustive 매칭.
// 하위 블록은 부모 블록 객체 안의 `children` 으로 함께 보낸다(blocks.children.append 한 번에 중첩 생성).
// 비어 있으면 키를 아예 싣지 않는다 — 빈 배열도 요청 형태를 바꿔 기존 블록과 달라 보이게 할 이유가 없다.
const toChildren = (
  children: NotionPlanBlock[] | undefined,
): { children?: Record<string, unknown>[] } =>
  children && children.length > 0
    ? { children: children.map(toNotionBlock) }
    : {};

const toNotionBlock = (block: NotionPlanBlock): Record<string, unknown> => {
  return match(block)
    .with({ type: 'divider' }, () => ({
      object: 'block',
      type: 'divider',
      divider: {},
    }))
    .with({ type: 'heading' }, ({ text, richText }) => ({
      object: 'block',
      type: 'heading_2',
      heading_2: { rich_text: resolveRichText({ text, richText }) },
    }))
    .with({ type: 'subheading' }, ({ text, richText }) => ({
      object: 'block',
      type: 'heading_3',
      heading_3: { rich_text: resolveRichText({ text, richText }) },
    }))
    .with({ type: 'bullet' }, ({ text, richText, link, children }) => ({
      object: 'block',
      type: 'bulleted_list_item',
      bulleted_list_item: {
        rich_text: resolveRichText({ text, richText, link }),
        ...toChildren(children),
      },
    }))
    .with({ type: 'numbered' }, ({ text, richText }) => ({
      object: 'block',
      type: 'numbered_list_item',
      numbered_list_item: { rich_text: resolveRichText({ text, richText }) },
    }))
    .with({ type: 'quote' }, ({ text, richText }) => ({
      object: 'block',
      type: 'quote',
      quote: { rich_text: resolveRichText({ text, richText }) },
    }))
    .with({ type: 'code' }, ({ text, richText, language }) => ({
      object: 'block',
      type: 'code',
      code: {
        rich_text: resolveRichText({ text, richText }),
        language,
      },
    }))
    .with({ type: 'callout' }, ({ text, richText, icon }) => ({
      object: 'block',
      type: 'callout',
      callout: {
        rich_text: resolveRichText({ text, richText }),
        icon: { type: 'emoji', emoji: icon },
      },
    }))
    .with({ type: 'todo' }, ({ text, richText, checked, link, children }) => ({
      object: 'block',
      type: 'to_do',
      to_do: {
        rich_text: resolveRichText({ text, richText, link }),
        checked: checked === true,
        ...toChildren(children),
      },
    }))
    .with({ type: 'paragraph' }, ({ text, richText, link }) => ({
      object: 'block',
      type: 'paragraph',
      paragraph: { rich_text: resolveRichText({ text, richText, link }) },
    }))
    .with({ type: 'image' }, ({ fileUploadId }) => ({
      object: 'block',
      type: 'image',
      image: {
        type: 'file_upload',
        file_upload: { id: fileUploadId },
      },
    }))
    .exhaustive();
};

// 최소한의 page 구조 (full page 만 사용 — partial response 는 isFullPage 로 필터).
type FullPage = {
  id: string;
  url: string;
  created_time?: string;
  archived?: boolean;
  in_trash?: boolean;
  last_edited_time?: string;
  properties: Record<string, NotionProperty>;
};

const toNotionProperties = (
  properties: Record<string, NotionProperty>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(properties)
      .filter(([, raw]) => raw.type !== 'title')
      .map(([name, raw]) => [name, propertyToString(raw)] as const)
      .filter(
        (entry): entry is readonly [string, string] =>
          entry[1] !== null && entry[1].length > 0,
      ),
  );

const toNotionPropertiesById = (
  properties: Record<string, NotionProperty>,
): Record<string, string> =>
  Object.fromEntries(
    Object.values(properties)
      .filter((raw) => raw.type !== 'title' && typeof raw.id === 'string')
      .map((raw) => [raw.id as string, propertyToString(raw)] as const)
      .filter(
        (entry): entry is readonly [string, string] =>
          entry[1] !== null && entry[1].length > 0,
      ),
  );

const isPageAccessError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const response = error as { status?: unknown; code?: unknown };
  return (
    (typeof response.status === 'number' &&
      PAGE_ACCESS_ERROR_STATUSES.has(response.status)) ||
    (typeof response.code === 'string' &&
      PAGE_ACCESS_ERROR_CODES.has(response.code))
  );
};

interface DraftPropertyNames {
  tags?: string;
  summary?: string;
}

const isFullPage = (page: unknown): page is FullPage => {
  if (typeof page !== 'object' || page === null) {
    return false;
  }
  const record = page as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.url === 'string' &&
    typeof record.properties === 'object' &&
    record.properties !== null
  );
};

const toNotionDraftPage = (
  page: FullPage,
  propertyNames: DraftPropertyNames,
): NotionDraftPage => {
  const titleProperty = Object.values(page.properties).find(
    (property) => property.type === 'title',
  );

  return {
    pageId: page.id,
    url: page.url,
    title: titleProperty ? collectPlainText(titleProperty.title) : '',
    category: readDraftSelect(page.properties, '카테고리'),
    sourceType: readDraftSelect(page.properties, '출처유형'),
    tags: readDraftMultiSelect(page.properties, propertyNames.tags),
    summary: readDraftRichText(page.properties, propertyNames.summary),
    createdTime: page.created_time ?? '',
  };
};

const readDraftSelect = (
  properties: Record<string, NotionProperty>,
  name: string,
): string => {
  const property = properties[name];
  if (!property || property.type !== 'select') {
    return '';
  }
  return readNamedOption(property.select);
};

const readDraftMultiSelect = (
  properties: Record<string, NotionProperty>,
  name: string | undefined,
): string[] => {
  const property = name ? properties[name] : undefined;
  if (!property || property.type !== 'multi_select') {
    return [];
  }
  return readNamedOptionList(property.multi_select);
};

const readDraftRichText = (
  properties: Record<string, NotionProperty>,
  name: string | undefined,
): string => {
  const property = name ? properties[name] : undefined;
  if (!property || property.type !== 'rich_text') {
    return '';
  }
  return collectPlainText(property.rich_text);
};

const toNotionReadBlock = (block: unknown): NotionReadBlock | null => {
  if (typeof block !== 'object' || block === null) {
    return null;
  }

  const record = block as Record<string, unknown>;
  if (typeof record.type !== 'string') {
    return null;
  }

  const payload = record[record.type];
  if (typeof payload !== 'object' || payload === null) {
    return { type: record.type, text: '' };
  }

  const payloadRecord = payload as Record<string, unknown>;
  const language =
    record.type === 'code' && typeof payloadRecord.language === 'string'
      ? payloadRecord.language
      : undefined;
  return {
    type: record.type,
    text: collectPlainText(payloadRecord.rich_text),
    ...(language ? { language } : {}),
  };
};

// blocks.children.list 결과의 child 가 heading_2 인지, 그렇다면 "Check in *" 으로 시작하는지 판별.
// Notion API child block 의 shape: { id, type: 'heading_2', heading_2: { rich_text: [{ plain_text }, ...] } }
// 다른 type 의 child 는 isHeading2=false 로 응답해 caller 가 "이전 heading 의 섹션 본문" 으로 처리.
const isHeading2WithCheckInPrefix = (
  child: unknown,
): { isHeading2: boolean; startsWithCheckIn: boolean } => {
  if (typeof child !== 'object' || child === null) {
    return { isHeading2: false, startsWithCheckIn: false };
  }
  const record = child as { type?: unknown; heading_2?: unknown };
  if (record.type !== 'heading_2') {
    return { isHeading2: false, startsWithCheckIn: false };
  }
  const heading = record.heading_2 as { rich_text?: unknown } | undefined;
  const text = heading ? collectPlainText(heading.rich_text) : '';
  return {
    isHeading2: true,
    startsWithCheckIn: text.trim().startsWith('Check in'),
  };
};

// Notion property 종류는 많지만 PM evidence 용도엔 사람이 읽는 string 표현이면 충분.
// 알려지지 않은 type 은 null 로 두고 호출자가 skip.
type NotionProperty = { type: string } & Record<string, unknown>;

const collectPlainText = (segments: unknown): string => {
  if (!Array.isArray(segments)) {
    return '';
  }
  return segments
    .map((seg) => {
      if (typeof seg !== 'object' || seg === null) {
        return '';
      }
      const record = seg as Record<string, unknown>;
      return typeof record.plain_text === 'string' ? record.plain_text : '';
    })
    .join('')
    .trim();
};

const propertyToString = (prop: NotionProperty): string | null => {
  const readStringField = (): string =>
    typeof prop[prop.type] === 'string' ? (prop[prop.type] as string) : '';
  return match(prop.type)
    .with('rich_text', () => collectPlainText(prop.rich_text))
    .with('select', () => readNamedOption(prop.select))
    .with('status', () => readNamedOption(prop.status))
    .with('multi_select', () => readNamedOptionsList(prop.multi_select))
    .with('people', () => readPeople(prop.people))
    .with('date', () => readDateRange(prop.date))
    .with('checkbox', () => (prop.checkbox === true ? '✓' : '✗'))
    .with('number', () =>
      prop.number === null || prop.number === undefined
        ? ''
        : String(prop.number),
    )
    .with('url', 'email', 'phone_number', readStringField)
    .with('unique_id', () => readUniqueId(prop.unique_id))
    .with('formula', () => readFormula(prop.formula))
    .with('created_time', 'last_edited_time', readStringField)
    .with('created_by', 'last_edited_by', () =>
      readSinglePerson(prop[prop.type]),
    )
    .otherwise(() => null);
};

const readNamedOption = (option: unknown): string => {
  if (typeof option !== 'object' || option === null) {
    return '';
  }
  const record = option as Record<string, unknown>;
  return typeof record.name === 'string' ? record.name : '';
};

const readNamedOptionsList = (options: unknown): string => {
  return readNamedOptionList(options).join(', ');
};

const readNamedOptionList = (options: unknown): string[] => {
  if (!Array.isArray(options)) {
    return [];
  }
  return options
    .map((opt) => readNamedOption(opt))
    .filter((name) => name.length > 0);
};

const readPeople = (people: unknown): string => {
  if (!Array.isArray(people)) {
    return '';
  }
  return people.map(readSinglePerson).filter(Boolean).join(', ');
};

const readSinglePerson = (person: unknown): string => {
  if (typeof person !== 'object' || person === null) {
    return '';
  }
  const record = person as Record<string, unknown>;
  if (typeof record.name === 'string') {
    return record.name;
  }
  return typeof record.id === 'string' ? record.id : '';
};

const readDateRange = (date: unknown): string => {
  if (typeof date !== 'object' || date === null) {
    return '';
  }
  const record = date as Record<string, unknown>;
  const start = typeof record.start === 'string' ? record.start : '';
  const end = typeof record.end === 'string' ? record.end : '';
  if (start && end) {
    return `${start} → ${end}`;
  }
  return start;
};

const readUniqueId = (uniqueId: unknown): string => {
  if (typeof uniqueId !== 'object' || uniqueId === null) {
    return '';
  }
  const record = uniqueId as Record<string, unknown>;
  const prefix = typeof record.prefix === 'string' ? record.prefix : '';
  const number = record.number;
  if (number === null || number === undefined) {
    return '';
  }
  return prefix ? `${prefix}-${String(number)}` : String(number);
};

const readFormula = (formula: unknown): string => {
  if (typeof formula !== 'object' || formula === null) {
    return '';
  }
  const record = formula as Record<string, unknown>;
  return match(record.type)
    .with('string', () =>
      typeof record.string === 'string' ? record.string : '',
    )
    .with('number', () =>
      record.number === null || record.number === undefined
        ? ''
        : String(record.number),
    )
    .with('boolean', () => (record.boolean === true ? '✓' : '✗'))
    .with('date', () => readDateRange(record.date))
    .otherwise(() => '');
};
