import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  AgentRunOutcome,
  AgentRunService,
} from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { DomainStatus } from '../../../common/exception/domain-status.enum';
import {
  buildJsonParseCauseMessage,
  extractJsonObjectText,
} from '../../../common/util/llm-json-extract.util';
import { HumanizeService } from '../../../humanize/application/humanize.service';
import { humanizeMarkdownProseForPublishing } from '../../../humanize/application/humanize-markdown.adapter';
import {
  formatKoreanStyleMetrics,
  measureKoreanStyle,
} from '../../../humanize/domain/korean-style-metrics';
import {
  CODE_MASK_PATTERN,
  countCodeMaskOccurrences,
  countMarkdownStructure,
  extractFencedCodeBlocks,
  HumanizeMarkdownResult,
  MarkdownStructureCounts,
  maskFencedCodeBlocks,
  restoreFencedCodeBlocks,
  stripConnectiveCommas,
  stripPublishScaffolding,
  stripStructuralEmDashes,
} from '../../../humanize/domain/markdown-blocks';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  NOTION_CLIENT_PORT,
  NotionClientPort,
  NotionDraftPage,
} from '../../../notion/domain/port/notion-client.port';
import { CreatePreviewUsecase } from '../../../preview-gate/application/create-preview.usecase';
import { FindAllOpenPreviewsUsecase } from '../../../preview-gate/application/find-all-open-previews.usecase';
import { FindRecentAppliedPreviewsUsecase } from '../../../preview-gate/application/find-recent-applied-previews.usecase';
import {
  PREVIEW_KIND,
  PreviewAction,
} from '../../../preview-gate/domain/preview-action.type';
import {
  BlogCategoryId,
  buildAstroPost,
  extractPostSlug,
  REVIEW_CATEGORY_ID,
} from '../domain/astro-post';
import { BlogException } from '../domain/blog.exception';
import {
  BlogGithubPublishPayload,
  BlogPublishCandidate,
  BlogStageStructure,
  buildBlogRunOutput,
  PublishNotionDraftInput,
  PublishNotionDraftResult,
} from '../domain/blog.type';
import { BlogErrorCode } from '../domain/blog-error-code.enum';
import {
  buildBlogStatusProperty,
  DEFAULT_BLOG_PROP,
  DEFAULT_BLOG_STATUS_DRAFT,
  DEFAULT_BLOG_STATUS_HOLD,
} from '../domain/blog-publish-properties';
import { ForbiddenHit, scanForbiddenTerms } from '../domain/company-info-scan';
import { liftLegacyHeadings } from '../domain/legacy-heading';
import {
  isPublicSourceDraft,
  selectAnonymizeSystemPrompt,
  WEB_SOURCE_TYPE,
} from '../domain/prompt/blog-anonymize.prompt';
import {
  EditedBlogDraft,
  parseBlogEdit,
} from '../domain/prompt/blog-edit.parser';
import {
  buildBlogEditPrompt,
  buildBlogEditSystemPrompt,
  MIN_EDITED_BODY_RATIO,
} from '../domain/prompt/blog-edit.prompt';
import {
  BLOG_ANONYMIZE_OUTPUT_SCHEMA,
  BLOG_EDIT_OUTPUT_SCHEMA,
} from '../domain/prompt/blog-publish.schema';
import {
  CONVENTION_FALLBACK_DAYS,
  CONVENTION_FALLBACK_RUNS,
  readRevisionConventions,
} from '../domain/revision-conventions';
import { STUDY_DEEPDIVE_SOURCE_TYPE } from '../domain/study-deepdive-blog-properties';

// autopilot 의 T1_PREVIEW 와 같은 24시간. 1시간은 이미 실패로 판명된 값이다 — 저녁 블로그 카드가
// 짧은 TTL 때문에 반복적으로 EXPIRED 로 유실돼 autopilot.orchestrator.ts:24 에서 24시간으로 올렸다.
// 이 카드는 글 전문을 읽고 마스킹을 검토한 뒤 누르는 성격이라 더 긴 여유가 필요하다.
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1_000;

// 이 날수를 넘게 기다린 초안은 출처와 무관하게 맨 앞으로 온다.
//
// 왜 필요한가 — 아래 우선순위는 '오늘의 공부' 에 0 을 고정으로 주는데, 그 초안이 매일 1건씩
// 들어오고 발행은 하루 1건이다. 그래서 뒤에 선 회고 초안(한 일을 쓴 글)은 차례가 영원히
// 오지 않는다: 2026-08~09 발행본 11편이 **전부** 오늘의 공부였고, 그 사이 큐의 회고 초안은
// 한 건도 나가지 못했다. 굶는 쪽에 통행권을 주지 않으면 우선순위가 곧 영구 배제가 된다.
const STARVED_DRAFT_DAYS = 14;
const STARVED_DRAFT_MS = STARVED_DRAFT_DAYS * 24 * 60 * 60 * 1_000;

// 굶음은 출처와 **별개의 정렬 키**다. 출처 가중치에 섞어 한 값으로 만들면(굶은 것에 -1)
// 큐 전체가 묵었을 때 두 출처가 동급이 되어 아래 새치기 의도가 통째로 사라진다. 키를 나누면
// 「오늘 만든 오늘의 공부」 는 안 굶었고 「2주 묵은 회고」 는 굶었으므로 회고가 앞서고,
// 그 회고가 나간 뒤에는 다시 오늘의 공부가 앞선다.
//
// `createdTime` 이 비었거나 깨져 있으면 `Date.parse` 가 NaN 이라 비교가 false 로 떨어져
// 굶지 않은 것으로 본다(잘못 앞당기지 않는다).
const isStarvedDraft = (draft: NotionDraftPage, nowMs: number): boolean =>
  nowMs - Date.parse(draft.createdTime) >= STARVED_DRAFT_MS;

// 발행 순서 가중치 — 값이 작을수록 먼저. 출처유형은 Notion 속성이라 비어 있을 수 있다.
const draftPriority = (sourceType: string): number =>
  sourceType === STUDY_DEEPDIVE_SOURCE_TYPE ? 0 : 1;

// 초안 조회 상한. 기본 20건은 아래 우선순위 정렬을 무력화한다 — Notion 이 created_time
// 오름차순으로 오래된 것부터 주므로, 큐가 20건을 넘으면 그날 만든 '오늘의 공부' 초안이 목록에
// 아예 실려 오지 않고 새치기가 조용히 사라진다(실측 큐 16건, 매일 1건씩 늘어난다).
// 어댑터가 100건 단위로 next_cursor 를 따라가므로 상한은 큐 전체를 덮을 만큼 둔다
// (2026-12-09 실측 큐 104건 — 100건에서 끊겨 최근 초안 4건이 후보에서 빠졌다).
const DRAFT_QUERY_LIMIT = 500;

// 편집 단계가 '발행 가능' 으로 판정한 결과만 골라낸 타입. 파라미터 타입을 인라인으로 쓰지 않는다.
type PublishableBlogDraft = Extract<EditedBlogDraft, { publishable: true }>;

interface AnonymizedBlogDraft {
  slug: string;
  description: string;
  body: string;
}

interface PublishCandidateContext {
  databaseId: string;
  forbiddenTerms: string[];
  statusPropertyName: string;
  statusValue: string;
  // 편집 단계가 '발행 부적합' 으로 판정한 초안을 옮길 상태값.
  holdStatusValue: string;
}

interface EditDraftInput {
  draft: NotionDraftPage;
  anonymized: AnonymizedBlogDraft;
  context: PublishCandidateContext;
  // 과삭제로 다시 맡길 때 직전 편집이 원문 대비 몇 배였는지. 첫 편집에는 없다.
  previousRatio?: number;
}

// 발행이 막힌 초안을 며칠 뒤로 미룰지 — 막힌 횟수 n 에 대해 2^(n-1) 일(상한 아래).
// 발행 슬롯이 하루 1회라 이 값이 곧 건너뛰는 횟수다.
//
// 왜 후순위가 필요한가 — 금지어 차단이나 코드블록 변형은 **사람이 Notion 을 고치기 전까지 매일
// 같은 결과**를 낸다. 하루 1회 슬롯에서 그 한 건이 뒤에 쌓인 초안 전부를 무기한 막는다.
//
// 왜 고정 창(옛 3일)이 아닌가 — 고정 창은 창 길이만큼 막힌 초안이 쌓이면 무력해진다. 창을 벗어난
// 초안이 정상 초안과 다시 동급이 되고, 그쪽이 더 오래됐으므로 앞선다. A·B·C 가 모두 결정론적으로
// 실패하면 A→B→C→A… 로 슬롯을 돌려 쓰며 그보다 나중에 만든 정상 초안이 굶는다. 창을 7일로
// 늘리는 것은 같은 결함을 7건 뒤로 옮기는 것뿐이다.
//
// 횟수로 미루면 되풀이 실패하는 초안일수록 창이 길어져 후순위 상태를 유지하므로, 정상 초안이
// 큐에 있는 한 막힌 초안끼리 슬롯을 돌려 쓰지 않는다.
//
// 제외가 아니라 **후순위**다. 큐에 다른 초안이 없으면 여전히 시도되고, 백오프가 지나면 저절로
// 다시 차례가 온다 — 사람이 고쳤는지 코드가 알 방법이 없으니 영구 배제는 위험하다.
// 막힌 이력이 있는 초안의 후순위 등급. 값이 클수록 뒤로 간다. 이력이 없으면 등급이 없다(0).
//
// **왜 두 등급인가** — 백오프가 지난 것을 "이력 없음" 과 같이 취급하면 상한 수만큼 쌓인 초안이
// 하루에 하나씩 만료되며 슬롯을 돌려 쓰고, 그들이 정상 초안보다 오래됐으므로 정상 초안이 영구히
// 굶는다(고정 3일 창의 순환이 상한 길이에서 재현된다). 만료는 순위를 되돌리는 것이 아니라
// **막힌 초안끼리 누구를 먼저 재시도할지**만 정한다.
const enum StuckRank {
  // 이력이 있고 백오프가 지났다 — 큐에 정상 초안이 없을 때 이쪽이 먼저 재시도된다.
  RETRYABLE = 1,
  // 이력이 있고 백오프가 아직 남았다.
  DEFERRED = 2,
}

// 상한을 두는 이유 — 지수는 금방 몇 달이 된다. 사람이 Notion 을 고쳐도 코드는 그것을 모르므로
// 재시도 간격이 무한정 벌어지면 막힌 초안끼리의 순서마저 굳는다. 상한이 순환을 만들지 않는 것은
// 위 `StuckRank` 덕분이다 — 만료가 정상 초안을 앞지르지 못한다.
const STUCK_DEFER_DAYS_CAP = 16;
const stuckDeferDays = (stuckCount: number): number =>
  Math.min(2 ** (stuckCount - 1), STUCK_DEFER_DAYS_CAP);

// 훑을 실행 기록의 범위.
//
// ⚠️ **이 창이 곧 순환의 임계다.** 막힌 초안이 큐에 밀려 이 기간 동안 시도되지 않으면 마지막
// 기록이 창을 벗어나 등급이 사라지고(rank 0), 그 초안이 정상 초안보다 오래됐으므로 다시 앞선다
// — `StuckRank` 가 상한(16일)에서 막은 순환이 창 길이에서 재현된다(리뷰 지적).
//
// 이 레포는 raw SQL 을 쓰지 않아 pageId 별 집계를 DB 에 맡길 수 없고, 행을 받아 애플리케이션에서
// 세므로 유한한 창·건수가 불가피하다. 그래서 **임계를 큐 규모 밖으로 밀어낸다**: 실측 큐가
// 30건대라 30일 창은 도달 가능한 거리였고, 1년이면 그렇지 않다. 완전한 해소는 막힌 횟수를 초안
// 자체에 영속화하는 것이고 그건 별도 설계다.
const STUCK_SCAN_DAYS = 365;

// 위 창 안에서 훑을 실행 기록 수. 실측이 22일 24건이라 1년이면 400건 안팎이다.
//
// **잘리면 굶음 쪽으로 기운다** — 오래된 기록이 빠지면 횟수가 줄 뿐 아니라 그 초안의 등급이
// 통째로 사라져 정상 초안 앞으로 복귀한다. 그래서 포화를 조용히 넘기지 않고 로그로 남긴다.
const STUCK_SCAN_LIMIT = 500;

// 실패를 후순위 대상으로 셀지 가르는 기준 — **초안 내용 탓인 실패만** 센다.
//
// 왜 가리는가 — 모델 쿼터 소진·타임아웃·Notion 5xx 는 초안 잘못이 아니라 그 시각의 사정이다.
// 원장 실측(8주, 전 에이전트): 실패 75건 중 54건(72%)이 그 부류였고(쿼터 30 · 모델 타임아웃 9 ·
// 원인 미기록 15), 쿼터는 사흘에 몰린 버스트였다(하루 10~19건). 그런 날 회차는 어느 초안이
// 걸려도 실패하는데, 그 초안에 벌점을 주면 잘못 없는 글이 우선권을 잃는다.
//
// **블랙리스트가 아니라 화이트리스트인 이유**: 새 에러코드가 생겼을 때 블랙리스트는 그것을 초안
// 탓으로 오분류해 굶음을 만든다. 화이트리스트는 관대한 쪽(벌점 없음)으로 떨어져 재시도 한 번을
// 낭비할 뿐이다. 굶음(치명적)보다 낭비(경미)가 낫다.
//
// 여기에 없는 코드는 초안을 고쳐도 풀리지 않거나(설정 누락·Hermes 실행 실패) 초안과 무관하다.
const DRAFT_FAULT_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  BlogErrorCode.ANONYMIZE_PARSE_FAILED,
  BlogErrorCode.EDIT_PARSE_FAILED,
  BlogErrorCode.EDIT_TOO_SHORT,
  BlogErrorCode.EDIT_CODE_CHANGED,
  BlogErrorCode.EDIT_QUOTES_WIPED,
  BlogErrorCode.EMPTY_DRAFT_BODY,
]);

// 같은 주제를 다시 쓴 초안을 가리기 위해 훑을 발행 이력의 범위.
//
// 왜 30일인가 — 글감을 고르는 앞단('오늘의 공부' 조사 프롬프트)이 쓰는 제외 창과 같은 값이다.
// 그쪽은 "최근 30일과 사실상 같은 주제는 제외하라"고 **모델에게 부탁**할 뿐이고, 노션 초안 큐로
// 들어온 글은 그 부탁조차 거치지 않는다. 여기서 같은 창을 결정론으로 한 번 더 막는다.
//
// limit 이 창보다 넉넉해야 한다 — 하루 1~2회 도는 워커라 30일이면 최대 60여 건이고, 조회가
// 창보다 먼저 잘리면 오래된 발행분이 목록에서 빠져 중복이 통과한다.
const PUBLISHED_SLUG_SCAN_DAYS = 30;
const PUBLISHED_SLUG_SCAN_LIMIT = 120;

// 보류로 옮길 때 Notion 과 로그에 남길 사유. 금지어 차단과 달리 사람이 초안을 고쳐도 풀리지
// 않는다 — 주제 자체가 겹치므로 다른 글감으로 바꾸거나 초안을 버려야 한다.
const DUPLICATE_TOPIC_REASON = '최근 같은 주제로 이미 발행한 글이 있습니다.';

// 카드에 찍을 축. 라벨과 키를 한 자리에 둬 표시 순서와 값이 갈리지 않게 한다.
const STRUCTURE_AXES: ReadonlyArray<{
  label: string;
  key: keyof MarkdownStructureCounts;
}> = [
  { label: '글자', key: 'chars' },
  { label: '헤딩', key: 'headings' },
  { label: '인용', key: 'quotes' },
  { label: '링크', key: 'links' },
  { label: '코드', key: 'codeBlocks' },
];

interface BuiltPublishCandidate {
  candidate: BlogPublishCandidate;
  modelUsed: string;
  // 도달한 단계까지만 담긴다 — 보류·차단으로 끊긴 회차도 거기까지의 손실을 남긴다.
  stages: BlogStageStructure[];
}

// 카드 마지막 줄. 수동 `/blog-publish` 는 전문을 카드 바로 아래 메시지로 보내 이 문구가 맞다.
// 저녁 자동 발행은 전문을 다이제스트 스레드의 파일로 올리므로 그 task 가 이 줄을 갈아 끼운다 —
// 그래서 export 한다(문자열을 따로 적으면 한쪽만 바뀌어 교체가 조용히 빗나간다).
export const BLOG_PREVIEW_CONFIRM_LINE =
  '아래 전문을 확인한 뒤 ✅ 적용 / ❌ 취소를 눌러주세요.';

@Injectable()
export class PublishNotionDraftUsecase {
  private readonly logger = new Logger(PublishNotionDraftUsecase.name);

  constructor(
    private readonly agentRunService: AgentRunService,
    private readonly modelRouter: ModelRouterUsecase,
    @Inject(NOTION_CLIENT_PORT)
    private readonly notionClient: NotionClientPort,
    private readonly createPreview: CreatePreviewUsecase,
    private readonly config: ConfigService,
    private readonly humanizer: HumanizeService,
    private readonly findAllOpenPreviews: FindAllOpenPreviewsUsecase,
    private readonly findRecentAppliedPreviews: FindRecentAppliedPreviewsUsecase,
  ) {}

  async execute(
    input: PublishNotionDraftInput,
  ): Promise<AgentRunOutcome<PublishNotionDraftResult>> {
    const context = this.getPublishCandidateContext();
    const titleQuery = input.titleQuery?.trim() ?? '';

    return this.agentRunService.execute<PublishNotionDraftResult>({
      agentType: AgentType.BLOG_PUBLISH,
      triggerType: input.triggerType ?? TriggerType.SLACK_COMMAND_BLOG_PUBLISH,
      inputSnapshot: {
        slackUserId: input.slackUserId,
        ...(titleQuery ? { titleQuery } : {}),
        ...(input.pageId ? { pageId: input.pageId } : {}),
        ...(input.publishedAt ? { publishedAt: input.publishedAt } : {}),
      },
      evidence: [
        {
          sourceType: 'NOTION_BLOG_DRAFT',
          sourceId: context.databaseId,
          payload: { titleQuery },
        },
      ],
      run: async ({ updateInputSnapshot }) => {
        const built = await this.buildPublishCandidateWithContext(
          input,
          context,
          updateInputSnapshot,
        );
        const candidate = built.candidate;
        if (candidate.status !== 'ready') {
          const result: PublishNotionDraftResult = candidate;
          return {
            result,
            modelUsed: built.modelUsed,
            output: buildBlogRunOutput(result, built.stages),
          };
        }
        const preview = await this.createPreview.execute({
          slackUserId: input.slackUserId,
          kind: PREVIEW_KIND.BLOG_GITHUB_PUBLISH,
          payload: candidate.payload,
          previewText: candidate.previewText,
          ttlMs: PREVIEW_TTL_MS,
        });
        const result: PublishNotionDraftResult = {
          status: 'preview',
          previewId: preview.id,
          previewText: candidate.previewText,
          title: candidate.title,
          notionUrl: candidate.notionUrl,
          path: candidate.path,
          content: candidate.content,
        };
        return {
          result,
          modelUsed: built.modelUsed,
          output: buildBlogRunOutput(result, built.stages),
        };
      },
    });
  }

  // modelUsed 를 함께 돌려준다 — autopilot 경로가 이 값을 AgentRun 에 기록해야
  // 저녁마다 도는 익명화 호출이 원장(실패율·소요시간·쿼터)에 잡힌다.
  //
  // `updateInputSnapshot` 은 저녁 cron 경로가 넘긴다. 그 경로는 자기 AgentRun 을 따로 여는데
  // 스냅샷에 `pageId` 가 없어서, **실패한 회차가 어느 초안이었는지 원장에 남지 않았다** —
  // 큐가 막혀도 무엇이 막고 있는지 조회할 방법이 없었다. 스냅샷 조립은 호출부 몫이다(이 콜백은
  // 통째로 교체한다): cron 의 `taskId` · `firedAtKst` 를 여기서 알 수 없으므로 덮으면 지워진다.
  async buildPublishCandidate(
    input: PublishNotionDraftInput,
    updateInputSnapshot?: (snapshot: Record<string, unknown>) => Promise<void>,
  ): Promise<BuiltPublishCandidate> {
    return this.buildPublishCandidateWithContext(
      input,
      this.getPublishCandidateContext(),
      updateInputSnapshot,
    );
  }

  private async buildPublishCandidateWithContext(
    input: PublishNotionDraftInput,
    context: PublishCandidateContext,
    updateInputSnapshot?: (snapshot: Record<string, unknown>) => Promise<void>,
  ): Promise<BuiltPublishCandidate> {
    const titleQuery = input.titleQuery?.trim() ?? '';
    const drafts = await this.notionClient.queryDraftPages({
      databaseId: context.databaseId,
      statusPropertyName: context.statusPropertyName,
      statusValue: context.statusValue,
      limit: DRAFT_QUERY_LIMIT,
    });
    if (drafts.length === 0 && !input.pageId) {
      return {
        candidate: { status: 'empty', message: '발행할 초안이 없습니다.' },
        modelUsed: 'deterministic',
        stages: [],
      };
    }

    const target = this.selectDraft(
      drafts,
      titleQuery,
      input.pageId,
      // 제목이나 pageId 로 콕 집은 요청은 후순위를 적용하지 않는다 — 사람이 그 글을 지목했다.
      titleQuery || input.pageId
        ? new Map<string, StuckRank>()
        : await this.findStuckRanks(),
    );
    if (updateInputSnapshot) {
      await updateInputSnapshot({
        slackUserId: input.slackUserId,
        ...(titleQuery ? { titleQuery } : {}),
        pageId: target.pageId,
        // 이 콜백은 스냅샷을 통째로 교체하므로 지목한 날짜를 여기서 다시 실어야 한다.
        // 빠지면 원장에서 소급 회차인지 갈리지 않고, 무엇보다 `/retry-run` 이 스냅샷에서
        // 이 값을 읽어 재실행하므로 재시도가 결번이 아닌 그날 날짜로 나간다.
        ...(input.publishedAt ? { publishedAt: input.publishedAt } : {}),
      });
    }
    // 아직 응답하지 않은 발행 카드가 열려 있으면 이번 회차는 넘긴다. 없으면 같은 글 카드가
    // 두 장 뜨고 모델 호출 세 번이 그대로 낭비된다(카드 수명 24시간 = 저녁 크론 한 번과 겹친다).
    const openCard = await this.findOpenPublishCard(target.pageId);
    if (openCard) {
      return {
        candidate: {
          status: 'skipped',
          cause: 'card-open',
          message: `'${this.maskForbidden(target.title, context.forbiddenTerms)}' 발행 승인 카드가 아직 열려 있습니다. 그 카드를 처리하면 다음 초안으로 넘어갑니다.`,
        },
        modelUsed: 'deterministic',
        stages: [],
      };
    }

    // 큐에 남은 옛 초안은 헤딩이 전부 heading_3 이라 `### ` 만 있는 글로 나온다. 발행 직전에
    // 되돌린다 — 자세한 경위는 `legacy-heading.ts` 주석에.
    const markdown = liftLegacyHeadings(
      await this.notionClient.getPageMarkdown(target.pageId),
    );
    if (markdown.trim().length === 0) {
      throw new BlogException({
        code: BlogErrorCode.EMPTY_DRAFT_BODY,
        message: `Notion 초안 '${target.title}'의 본문이 비어 있습니다.`,
        status: DomainStatus.BAD_REQUEST,
      });
    }

    // 단계마다 구조를 센다. **모델에 보내는 `masked` 가 아니라 원문을 기준선으로** 삼는다 —
    // 마스킹은 코드블록을 한 줄 표식으로 접어서 글자 수를 크게 줄이므로, 그 값을 기준선으로
    // 쓰면 뒤 단계의 손실률이 조용히 낮게 나온다.
    const stages: BlogStageStructure[] = [
      { stage: '원문', ...countMarkdownStructure(markdown) },
    ];

    // 공개 자료 계약에서는 코드블록을 표식으로 가려 보낸다. 그 계약은 이미 "코드블록 안의
    // 코드·명령어·설정" 을 보존 대상으로 두는데 프롬프트만으로는 지켜지지 않았다 — 실측하면
    // 실제 주소(`developer.mozilla.org`)를 예시 주소로 바꾸고 `Cache-Control: private` 에 없던
    // `max-age=60` 과 가짜 ETag 를 덧붙였다(편집 단계와 같은 성향이다). 약속에 집행을 붙인다.
    //
    // 회사 PR 회고 계약은 반대다. 사내 클래스·함수·테이블 실명을 지우는 것이 그 단계의 일이고
    // 코드 안에도 그 이름이 있을 수 있어 가리지 않는다.
    //
    // **판정은 프롬프트 선택과 같은 함수를 쓴다.** 여기서만 '오늘의 공부' 로 좁혔더니, 같은
    // 공개 자료인 '웹' 초안이 코드를 그대로 보낸 채 회사용 프롬프트("코드 속 내부 이름을 역할
    // 설명으로 바꿔라")를 받았고, 그 결과를 아래 보존 게이트가 막아 그 초안은 몇 번을 돌려도
    // 발행되지 않았다. 발행 슬롯이 하루 1건이라 그 한 건이 큐 전체를 세웠다(2026-09-07).
    const keepsCodeVerbatim = isPublicSourceDraft(target.sourceType);
    const { masked, blocks } = keepsCodeVerbatim
      ? maskFencedCodeBlocks(markdown)
      : { masked: markdown, blocks: [] as string[] };
    const completion = await this.modelRouter.route({
      agentType: AgentType.BLOG_PUBLISH,
      request: {
        // 익명화 계약은 초안 출처에 따라 갈린다. 회사 PR 회고는 사내 식별자를 지우고,
        // 오늘의 공부 딥다이브는 공개 제품명과 자기 공개 저장소 모듈명을 살린다.
        systemPrompt: selectAnonymizeSystemPrompt(target.sourceType),
        prompt: this.buildAnonymizePrompt(target, masked),
        // 형태를 샘플링 단계에서 고정한다 — 코드펜스로 감싸거나 앞뒤에 설명을 붙일 수 없다.
        outputSchema: BLOG_ANONYMIZE_OUTPUT_SCHEMA,
      },
    });
    const parsed = this.withMaskedCause(
      () => this.parseAnonymizedDraft(completion.text),
      context.forbiddenTerms,
    );
    if (keepsCodeVerbatim) {
      // 이 계약은 코드 보존이다. 편집 단계와 달리 표식 삭제를 허용하지 않는다 — 사라지면
      // 복원할 것이 없어 코드가 조용히 빠지고, 남은 표식이 없으니 아래 두 검사도 통과한다.
      this.assertAllCodeMasksKept(target, parsed.body, blocks);
    }
    const anonymized = keepsCodeVerbatim
      ? { ...parsed, body: restoreFencedCodeBlocks(parsed.body, blocks) }
      : parsed;
    if (keepsCodeVerbatim) {
      this.assertNoCodeMaskLeft(target, anonymized.body);
    }
    // 익명화 결과의 코드를 **원본 기준으로** 대조한다. 아래 편집 검사는 anonymized.body 를
    // 기준선으로 삼기 때문에, 익명화가 이미 코드를 고쳐 놓았으면 그 변경이 기준선이 되어
    // 그대로 통과한다(리뷰 지적).
    //
    // 검사 강도는 **익명화 계약과 같은 판정(`keepsCodeVerbatim`)으로 갈린다.** 둘이 어긋나면
    // 프롬프트가 바꾸라 시킨 것을 게이트가 막아, 그 초안은 몇 번을 돌려도 발행되지 않는다
    // (2026-09-07·09-08 연속 정지 — 코드블록 3개·4개 변경으로 차단, 각각 수동 재실행으로만 통과).
    //
    // - 공개 자료 계약: 코드를 마스킹해 모델에 보이지 않았다. 그런데도 바뀌었다면 모델이
    //   자리표시자를 건드린 것이므로 **내용까지 동일**해야 한다.
    // - 회사 계약: 코드 안 사내 실명을 지우는 것이 이 단계의 일이라 내용 변경이 정상이다.
    //   대신 **블록이 사라지거나 늘지 않았는지**만 본다. 변형된 코드가 그대로 동작하지 않을
    //   수 있다는 것은 이 계약이 감수하는 비용이고, 사람이 승인 전에 본문을 보는 것이 그
    //   자리를 맡는다.
    //
    //   🔴 그 보완책에는 공백이 있다 — 전문은 스레드 댓글로 나가는데 그 발송이 실패해도
    //   승인 카드는 그대로 뜬다(`autopilot.orchestrator` 의 `detailUndelivered` 는 onDelivered
    //   후처리만 건너뛴다). 그래서 요약 카드 본문에도 코드가 익명화 대상이라는 경고를 싣는다
    //   (`buildCodeBlockNote`). 카드 생성 자체를 전문 전달에 묶는 것은 모든 autopilot 카드가
    //   공유하는 경로라 이 변경의 범위 밖이다.
    if (keepsCodeVerbatim) {
      this.assertCodeBlocksPreserved(
        target,
        markdown,
        anonymized.body,
        '익명화',
      );
    } else {
      this.assertCodeBlockCountPreserved(target, markdown, anonymized.body);
    }
    stages.push({
      stage: '익명화',
      ...countMarkdownStructure(anonymized.body),
    });

    // 2) 편집 — 요지를 정하고 발행할 만한 글로 추린다. 익명화(치환)와 계약이 반대라 호출을 나눈다.
    const edited = await this.editDraftWithinBudget({
      draft: target,
      anonymized,
      context,
    });
    if (!edited.publishable) {
      await this.holdDraft(target, context, edited.reason);
      return {
        candidate: {
          status: 'skipped',
          // Notion 원제목은 익명화를 거치지 않은 값이고, 이 메시지는 자연어 멘션 경로에서
          // 채널로도 나간다. 정상 차단 경로가 원문을 마스킹하는 것과 정책을 맞춘다.
          cause: 'hold',
          message: `'${this.maskForbidden(target.title, context.forbiddenTerms)}' 은 발행하지 않고 보류로 옮겼습니다 — ${this.maskForbidden(edited.reason, context.forbiddenTerms)}`,
        },
        modelUsed: completion.modelUsed,
        stages,
      };
    }
    // 편집이 코드를 바꾸지 않았는지 대조한다. 프롬프트로만 금지하면 집행이 없다 —
    // 공개 저장소에 잘못된 코드가 나가는 것을 막는 마지막 결정론 검사다. 삭제는 허용한다(추리기).
    this.assertCodeBlocksPreserved(
      target,
      anonymized.body,
      edited.body,
      '편집',
    );
    // 가드보다 **먼저** 센다. 뒤에 두면 과삭제로 끊긴 회차에는 편집 수치가 아예 없는데,
    // 그 회차야말로 무엇이 사라졌는지 알아야 하는 회차다(실측 통과율 1/4). 예외가 나가면
    // 호출부는 배열을 받지 못하므로 — 원장에는 `output: { error }` 만 남는다 — 가드가
    // 수치를 **메시지에 실어** 보낸다.
    stages.push({ stage: '편집', ...countMarkdownStructure(edited.body) });
    // 과삭제를 **먼저** 본다. 본문 절반이 사라진 회차는 인용도 함께 사라졌을 텐데, 그 경우
    // 진단은 "인용이 없다" 가 아니라 "본문이 없다" 여야 한다 — 좁은 증상을 먼저 보고하면
    // 원인을 그 축으로 좁혀 찾게 된다.
    this.assertNotOverTrimmed(target, anonymized.body, edited.body, stages);
    this.assertQuotesNotWiped(target, stages);

    // 3) 말투 — 산문 문단만 사용자 문체로 윤문한다(코드·표·헤딩은 손대지 않는다).
    const humanized = await humanizeMarkdownProseForPublishing(
      edited.body,
      this.humanizer,
      this.logger,
    );

    // 4) 구조 줄표 — 헤딩·목록 머리말의 `—` 를 콜론으로 바꾼다. 말투 단계가 산문만 보므로
    // 프롬프트의 줄표 금지가 그 두 자리에 닿지 않는다. 규칙을 넣고 발행한 글에서 줄표 9개가
    // 전부 헤딩과 목록이었다. 산문 속 줄표는 여기서 손대지 않는다(뜻을 읽어야 갈린다).
    // 5) 작업용 표기 — 모델이 스스로 붙인 `[작성자 관찰]` 류 태그·`> 세 줄 요약` 류 골격 라벨·
    // 익명화된 `근거:` 꼬리줄을 걷어낸다. 지시한 프롬프트가 없어 프롬프트로는 막을 수 없었고,
    // 공개 글 39편 중 8편에 그대로 발행됐다(2026-10-13 실측).
    // 6) 연결어미 뒤 쉼표 — 윤문 프롬프트의 「쉼표를 빼라」가 지켜지지 않아 여기서 지운다.
    const structured: HumanizeMarkdownResult = {
      ...humanized,
      markdown: stripConnectiveCommas(
        stripPublishScaffolding(stripStructuralEmDashes(humanized.markdown)),
      ),
    };

    // 윤문이 문단을 크게 줄일 수도 있어 **최종 발행본 기준으로 한 번 더** 본다.
    // 편집본만 보고 통과시키면 최종본이 원문의 60% 미만인 채 발행될 수 있다.
    // 계측은 **줄표 치환까지 끝난 `structured`** 를 잰다. 실제로 발행되는 본문이 그것이다 —
    // `humanized` 를 재면 카드에 찍히는 수와 나가는 글이 갈린다.
    stages.push({
      stage: '최종',
      ...countMarkdownStructure(structured.markdown),
    });
    this.assertNotOverTrimmed(
      target,
      anonymized.body,
      structured.markdown,
      stages,
    );

    // 제목·주소·요약의 정본은 편집 단계다. 셋을 한 단계에서 정해야 제목과 URL 이 어긋나지 않는다.
    const post = buildAstroPost({
      title: edited.title,
      description: edited.description,
      slug: edited.slug,
      tags: target.tags,
      // 초안을 쓴 날이 아니라 발행하는 날로 찍는다 — 밀린 초안이 목록 아래에 묻히지 않게.
      // 예외는 사람이 날짜를 콕 집은 결번 메우기뿐이다(`--date=`). 그 회차가 나가지 못해
      // 비어 버린 날짜는 이 인자로만 채울 수 있다 — 큐가 자연히 소화하면 그때 날짜로 찍힌다.
      publishedAt: input.publishedAt ?? new Date().toISOString(),
      pageId: target.pageId,
      body: structured.markdown,
      // 편집 단계가 고른 분류. 모르는 값이면 파서가 비워 두고 프론트매터에서 생략된다.
      // 조사 출처(오늘의 공부·웹) 초안은 주제와 무관하게 review 로 묶는다.
      ...toCategoryField({
        sourceType: target.sourceType,
        editedCategory: edited.category,
      }),
    });
    const hits = scanForbiddenTerms(
      // frontmatter title/description은 모델 body와 별도 입력이므로 함께 검사하지 않으면
      // 본문은 안전해도 메타데이터에서 회사·기관명이 그대로 발행될 수 있다.
      // slug 과 최종 path 도 같은 이유 — 본문이 안전해도 모델이 slug 에 남긴 ASCII 식별자는
      // 공개 저장소의 커밋 경로와 URL 에 영구히 박힌다. 정규화 전후 표기가 다르므로 둘 다 넣는다.
      // 검사는 파이프라인 **끝**에서 한 번 — 편집·윤문이 만들어낸 표현까지 걸러야 한다.
      {
        body: `${edited.title}\n${edited.description}\n${edited.slug}\n${post.path}\n${structured.markdown}`,
        tags: target.tags,
      },
      context.forbiddenTerms,
    );
    if (hits.length > 0) {
      return {
        candidate: {
          status: 'blocked',
          message: this.buildForbiddenMessage(hits),
          hits,
        },
        modelUsed: completion.modelUsed,
        stages,
      };
    }

    // 이미 낸 글과 같은 주제인지 본다. 금지어 검사 **뒤**에 두는 이유는 순서가 곧 우선순위이기
    // 때문이다 — 공개 저장소에 회사명이 나가는 것을 막는 쪽이 먼저다.
    //
    // 앞단의 제외 목록은 프롬프트 문장이라 모델이 흘리면 그대로 통과하고, 노션 초안 큐로 들어온
    // 글은 그 목록을 아예 보지 않는다. 그래서 판정을 **경로가 정해진 뒤** 결정론으로 한 번 한다.
    // 제목은 회차마다 달라지지만(같은 주제로 두 번 나간 글의 제목이 실제로 달랐다) 주소는
    // 주제에서 나오므로 같아진다.
    // 콕 집은 요청은 검사하지 않는다 — 차단 후순위와 같은 정책이다. 사람이 그 글을 지목했다면
    // 겹치는 줄 알고도 다시 내려는 것일 수 있고(고쳐 쓴 판), 그 판단을 코드가 뒤집지 않는다.
    const slug = extractPostSlug(post.path);
    const publishedSlugs =
      titleQuery || input.pageId
        ? new Map<string, StuckRank>()
        : await this.findRecentlyPublishedSlugs();
    if (slug.length > 0 && publishedSlugs.has(slug)) {
      await this.holdDraft(target, context, DUPLICATE_TOPIC_REASON);
      return {
        candidate: {
          status: 'skipped',
          cause: 'hold',
          message: `'${this.maskForbidden(target.title, context.forbiddenTerms)}' 은 최근 ${PUBLISHED_SLUG_SCAN_DAYS}일 안에 같은 주제(${slug})로 이미 발행해 보류로 옮겼습니다.`,
        },
        modelUsed: completion.modelUsed,
        stages,
      };
    }

    const previewText = this.buildPreviewText(
      target,
      post.path,
      edited,
      structured,
      context.forbiddenTerms,
      stages,
    );
    const payload: BlogGithubPublishPayload = {
      pageId: target.pageId,
      path: post.path,
      content: post.content,
      title: edited.title,
      notionUrl: target.url,
      tags: target.tags,
      summary: edited.description,
      slackUserId: input.slackUserId,
    };
    return {
      candidate: {
        status: 'ready',
        payload,
        previewText,
        title: edited.title,
        notionUrl: target.url,
        path: post.path,
        content: post.content,
      },
      modelUsed: completion.modelUsed,
      stages,
    };
  }

  // 자동 실행(autopilot) 전용 사전 점검. 수동 경로는 설정이 없으면 **실패해야** 사용자가
  // 무엇을 안 채웠는지 알 수 있지만, 매일 도는 cron 에서 같은 예외는 FAILED AgentRun 만
  // 쌓는 소음이 된다. 블로그 발행을 설정하지 않은 환경에서는 task 가 조용히 건너뛰게 한다.
  isPublishConfigured(): boolean {
    try {
      this.getPublishCandidateContext();
      return true;
    } catch (error: unknown) {
      if (
        error instanceof BlogException &&
        error.blogErrorCode === BlogErrorCode.PUBLISH_CONFIG_REQUIRED
      ) {
        return false;
      }
      throw error;
    }
  }

  private getPublishCandidateContext(): PublishCandidateContext {
    return {
      forbiddenTerms: this.getForbiddenTerms(),
      databaseId: this.getRequiredConfig(
        'EVENING_RETRO_BLOG_NOTION_DATABASE_ID',
      ),
      // 속성명·상태값은 env 가 없으면 레포 기본값을 쓴다. 기존 발행 경로
      // (buildBlogPublishProperties) 가 이미 DEFAULT_BLOG_PROP 으로 동작하는데 여기서만
      // 필수로 요구하면, 같은 DB 를 쓰는 환경이 이 기능에서만 조용히 skip 된다.
      // 실제로 사용자 .env 에 BLOG_NOTION_PROP_STATUS 가 없어 저녁 task 가 건너뛰었다.
      statusPropertyName:
        this.config.get<string>('BLOG_NOTION_PROP_STATUS')?.trim() ||
        DEFAULT_BLOG_PROP.status,
      statusValue:
        this.config.get<string>('BLOG_NOTION_STATUS_DRAFT_VALUE')?.trim() ||
        DEFAULT_BLOG_STATUS_DRAFT,
      holdStatusValue:
        this.config.get<string>('BLOG_NOTION_STATUS_HOLD_VALUE')?.trim() ||
        DEFAULT_BLOG_STATUS_HOLD,
    };
  }

  private selectDraft(
    drafts: NotionDraftPage[],
    titleQuery: string,
    pageId?: string,
    stuckRanks: Map<string, StuckRank> = new Map(),
  ): NotionDraftPage {
    // 오늘의 공부 딥다이브 초안을 먼저 집는다. 기존 초안 큐(회사 PR 기반 회고 다수)는 하루
    // 1건씩만 나가므로 뒤에 붙이면 오늘 만든 글이 2주 뒤에 발행된다 — 그 사이 기술 내용이 낡는다.
    // 같은 출처끼리는 기존과 같이 오래된 것부터. 단 STARVED_DRAFT_DAYS 를 넘게 기다린 초안이
    // 있으면 그쪽이 출처를 앞지른다 — 그러지 않으면 뒤에 선 출처가 영원히 발행되지 않는다.
    //
    // 최근 금지어로 막힌 초안은 **출처 우선순위보다 먼저** 뒤로 보낸다. 막힌 글이 '오늘의 공부'
    // 이면 우선순위 0 이라 매일 큐 맨 앞을 차지하는데, 그 회차는 카드도 안 만들어져 다음 회차의
    // '카드 열림' 스킵에도 안 걸린다 — 그대로 두면 그 한 건이 큐 전체를 무기한 막는다.
    //
    // **막힌 이력이 있는 초안은 백오프가 지나도 정상 초안보다 앞서지 못한다** (`StuckRank`).
    // 백오프 만료를 "정상 초안과 동급" 으로 되돌리면 상한 수만큼 쌓인 초안들이 하루에 하나씩
    // 만료되며 슬롯을 돌려 쓰고, 그들이 더 오래됐으므로 정상 초안은 영구히 굶는다(리뷰 지적).
    // 만료는 "정상 초안이 없을 때 어느 것부터 재시도할지" 만 정한다.
    const nowMs = Date.now();
    const oldestFirst = [...drafts].sort((first, second) => {
      const stuckGap =
        (stuckRanks.get(first.pageId) ?? 0) -
        (stuckRanks.get(second.pageId) ?? 0);
      if (stuckGap !== 0) {
        return stuckGap;
      }
      const firstStarved = isStarvedDraft(first, nowMs);
      const secondStarved = isStarvedDraft(second, nowMs);
      const starvedGap = Number(secondStarved) - Number(firstStarved);
      if (starvedGap !== 0) {
        return starvedGap;
      }
      // 둘 다 굶었으면 출처를 보지 않고 오래된 것부터 간다. 여기서 출처를 다시 보면 통행권이
      // 14일치만 풀고 다시 막힌다 — 회고가 나가는 동안 쌓인 '오늘의 공부' 도 14일을 넘기는
      // 순간 같은 굶음 그룹에 들어오고, 그 안에서 우선순위 0 이라 남은 회고를 다시 앞지른다.
      // 유입과 발행이 하루 1건씩이면 15일째부터 매일 새로 굶은 초안이 하나씩 생기므로
      // 기아가 그대로 재현된다(리뷰 지적, 40일 시뮬레이션으로 확인).
      if (!(firstStarved && secondStarved)) {
        const priorityGap =
          draftPriority(first.sourceType) - draftPriority(second.sourceType);
        if (priorityGap !== 0) {
          return priorityGap;
        }
      }
      return first.createdTime.localeCompare(second.createdTime);
    });
    if (pageId) {
      const replayTarget = oldestFirst.find((draft) => draft.pageId === pageId);
      if (replayTarget) {
        return replayTarget;
      }
      throw new BlogException({
        code: BlogErrorCode.DRAFT_NOT_FOUND,
        message: `재실행 대상 Notion 초안(${pageId})을 찾을 수 없습니다. 상태가 여전히 초안인지 확인해주세요.`,
        status: DomainStatus.NOT_FOUND,
      });
    }
    if (!titleQuery) {
      // 여기서만 배열 접근이 안전하다 — 지목 없는 경로는 호출부가 빈 큐를 이미 걸렀다
      // (`drafts.length === 0 && !input.pageId` → status: 'empty'). 정렬 직후에 이 검사를
      // 두면 큐가 빈 채로 pageId 재실행이 들어올 때 터진다. 그 경로는 아래 DRAFT_NOT_FOUND 가
      // 맡아야 한다.
      const head = oldestFirst[0];
      if (stuckRanks.has(head.pageId)) {
        // 후순위로 밀 곳이 없다 = 큐가 전부 차단분이다. 조용히 같은 글을 또 돌리는 것보다
        // 로그에 남는 편이 낫다 — 사람이 Notion 을 고쳐야 풀리는 상태다.
        this.logger.warn(
          `발행 후보가 모두 최근 막힌 초안입니다 (${stuckRanks.size}건). Notion 에서 금지어나 본문을 고쳐야 합니다.`,
        );
      }
      return head;
    }
    const normalizedQuery = titleQuery.toLocaleLowerCase('ko-KR');
    const found = oldestFirst.find((draft) =>
      draft.title.toLocaleLowerCase('ko-KR').includes(normalizedQuery),
    );
    if (!found) {
      throw new BlogException({
        code: BlogErrorCode.DRAFT_NOT_FOUND,
        message: `제목에 '${titleQuery}'가 포함된 초안이 없습니다. 현재 초안: ${oldestFirst
          .map((draft) => draft.title)
          .join(', ')}`,
        status: DomainStatus.NOT_FOUND,
      });
    }
    return found;
  }

  private parseAnonymizedDraft(text: string): AnonymizedBlogDraft {
    try {
      const parsed = JSON.parse(extractJsonObjectText(text)) as unknown;
      if (!isAnonymizedBlogDraft(parsed)) {
        throw new Error('slug, description, body 문자열이 필요합니다.');
      }
      return parsed;
    } catch (error: unknown) {
      // 형제 parser (PM / BE / WORK_REVIEWER) 와 같은 규약으로
      // raw 응답 앞부분을 cause 에 실어 보낸다. 이게 없으면 실패 원인이 원장에도 로그에도
      // 남지 않아 (run#864) 다음 실패에서도 모델이 무엇을 돌려줬는지 알 수 없다.
      throw new BlogException({
        code: BlogErrorCode.ANONYMIZE_PARSE_FAILED,
        message: '블로그 익명화 결과를 해석하지 못했습니다.',
        status: DomainStatus.BAD_GATEWAY,
        cause: new Error(buildJsonParseCauseMessage(error, text)),
      });
    }
  }

  private buildAnonymizePrompt(
    draft: NotionDraftPage,
    markdown: string,
  ): string {
    return [
      '[Notion 블로그 초안 메타데이터]',
      `제목: ${draft.title}`,
      `카테고리: ${draft.category}`,
      `출처유형: ${draft.sourceType}`,
      `태그: ${draft.tags.join(', ')}`,
      `요약: ${draft.summary}`,
      '',
      '[원문 Markdown]',
      markdown,
    ].join('\n');
  }

  private buildPreviewText(
    draft: NotionDraftPage,
    path: string,
    edited: PublishableBlogDraft,
    humanized: HumanizeMarkdownResult,
    forbiddenTerms: string[],
    stages: readonly BlogStageStructure[],
  ): string {
    const lines = ['*GitHub 블로그 발행 미리보기*', `제목: ${edited.title}`];
    // 편집이 제목을 바꿨으면 초안 제목도 함께 보여준다 — 무엇이 바뀌었는지 모르고 ✅ 를
    // 누르는 상황을 만들지 않는다.
    //
    // 원제목은 **마스킹해서** 넣는다. 최종 금지어 검사는 edited.title 만 보므로, 편집이
    // 안전한 제목으로 바꾼 경우 원제목의 금지어가 이 줄로만 새어 나간다(리뷰 지적).
    if (edited.title !== draft.title) {
      lines.push(
        `(초안 제목: ${this.maskForbidden(draft.title, forbiddenTerms)})`,
      );
    }
    lines.push(
      `경로: \`${path}\``,
      `요약: ${edited.description}`,
      `Notion: ${draft.url}`,
      ...this.buildStageNote(humanized, draft, stages),
      '',
      BLOG_PREVIEW_CONFIRM_LINE,
    );
    return lines.join('\n');
  }

  // 빠진 문단이 있으면 **사유까지** 적는다. `42/43` 만으로는 승인자도, 나중에 되짚는 사람도
  // 그 하나가 왜 빠졌는지 알 수 없다 — 빈 값은 어떤 경우에도 결함이고, 원본 그대로는 손댈 것이
  // 없어서일 수도 있어 판단이 갈린다. 빠진 문단이 없으면 아무것도 붙이지 않는다.
  private buildSkipNote(humanized: HumanizeMarkdownResult): string {
    const { empty, identical } = humanized.skippedParagraphs;
    const reasons = [
      ...(empty > 0 ? [`빈 값 ${empty}`] : []),
      ...(identical > 0 ? [`원문 그대로 ${identical}`] : []),
    ];
    return reasons.length === 0 ? '' : ` (건너뜀: ${reasons.join(' · ')})`;
  }

  // 어느 단계가 실제로 먹었는지 카드에 적는다. 윤문이 조용히 빠져도(플래그 off·모델 실패)
  // 카드만 보고 알 수 있어야 한다 — 원문 발행을 막지 않는 대신 상황을 드러내는 쪽을 골랐다.
  private buildStageNote(
    humanized: HumanizeMarkdownResult,
    draft: NotionDraftPage,
    stages: readonly BlogStageStructure[],
  ): string[] {
    const stage = ((): string => {
      if (humanized.proseParagraphs === 0) {
        return '정리: 편집 완료 · 말투: 윤문할 산문 문단 없음';
      }
      if (humanized.changedParagraphs === 0) {
        // 전부 원본 그대로면 모델 호출 실패·비활성과 구분되지 않는다 — 셋 다 입력이 그대로
        // 돌아오기 때문이다. 그런데 **빈 값이 섞였다면 이야기가 다르다**: 모델이 응답은 했는데
        // 내용을 비워 보낸 것이라 원인이 아예 다르고, 「원문 그대로」라는 문구부터 사실이 아니다.
        // 여기서 사유를 버리면 계측이 **가장 심한 경우에** 사라진다(PR #380 리뷰 지적).
        return humanized.skippedParagraphs.empty === 0
          ? '정리: 편집 완료 · 말투: 적용 안 됨(원문 그대로 — 윤문 실패 또는 비활성)'
          : `정리: 편집 완료 · 말투: 적용 안 됨${this.buildSkipNote(humanized)}`;
      }
      return `정리: 편집 완료 · 말투: ${humanized.changedParagraphs}/${humanized.proseParagraphs}문단 적용${this.buildSkipNote(humanized)}`;
    })();
    // 지표는 판정이 아니라 관측값이다 — 차단 임계값은 발행본이 몇 편 쌓인 뒤에 정한다.
    return [
      stage,
      this.buildStructureNote(stages),
      this.buildCodeBlockNote(humanized.markdown, draft),
      formatKoreanStyleMetrics(measureKoreanStyle(humanized.markdown)),
    ];
  }

  // 단계마다 구조가 어떻게 줄었는지 한 줄로 보인다.
  //
  //   구조(원문→익명화→편집→최종): 글자 11742→11623→7098→7050 · 인용 7→7→0→0 · …
  //
  // 축을 세로가 아니라 **가로 화살표**로 늘어놓는 이유: 승인자가 보려는 것은 절대값이 아니라
  // "어디서 떨어졌나" 다. `인용 7→7→0→0` 한 줄이면 편집 단계가 지웠다는 것이 바로 읽힌다.
  // 이 조사 자체가, 승인 카드에 `인용 0` 이 보였다면 필요하지 않았을 일이다.
  private buildStructureNote(stages: readonly BlogStageStructure[]): string {
    const trail = STRUCTURE_AXES.map(
      ({ label, key }) =>
        `${label} ${stages.map((counts) => counts[key]).join('→')}`,
    ).join(' · ');
    return `구조(${stages.map((counts) => counts.stage).join('→')}): ${trail}`;
  }

  // 학습 재료는 부가 입력이다. 예전 원장 형태나 조회 장애가 발행 자체를 막으면 안 된다.
  //
  // 최신 한 회차만 보면 안 된다 — 규칙 추출은 실패해도 태스크가 성공으로 끝나므로(카드는
  // 그대로 나간다), 쿼터 한 번 소진된 회차가 최신 성공이 되어 그때까지 쌓인 정상 규칙을
  // 통째로 덮는다. 빈 회차는 건너뛰고 최근 창 안에서 규칙이 남은 회차를 쓴다.
  private async findRevisionConventions(): Promise<string[]> {
    try {
      const found = await this.agentRunService.findRecentSucceededRuns({
        agentType: AgentType.BLOG_REVISION,
        sinceDays: CONVENTION_FALLBACK_DAYS,
        limit: CONVENTION_FALLBACK_RUNS,
      });
      for (const run of found) {
        const conventions = readRevisionConventions(run.output);
        if (conventions.length > 0) {
          return conventions;
        }
      }
      return [];
    } catch (error: unknown) {
      this.logger.warn(
        `블로그 수정 규칙 조회 실패 (발행은 계속): ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  // 모델은 "원문의 60% 이상" 을 글자 수로 세지 못해 하한 바로 아래로 자르는 회차가 잦다
  // (2026-10-23·25 저녁 발행이 55%·57% 로 끊겨 이틀 장애). 그날 발행을 통째로 버리기 전에
  // 직전 비율을 알려 주고 한 번만 다시 맡긴다. 두 번째도 모자라면 호출부 가드가 그대로 끊는다.
  private async editDraftWithinBudget({
    draft,
    anonymized,
    context,
  }: EditDraftInput): Promise<EditedBlogDraft> {
    const first = await this.editDraft({ draft, anonymized, context });
    if (!first.publishable) {
      return first;
    }
    // 판정식은 assertNotOverTrimmed 와 같게 둔다 — 갈리면 재시도 없이 끊기거나 헛재시도한다.
    const beforeLength = anonymized.body.trim().length;
    const afterLength = first.body.trim().length;
    if (afterLength >= beforeLength * MIN_EDITED_BODY_RATIO) {
      return first;
    }
    const ratio = afterLength / beforeLength;
    this.logger.warn(
      `블로그 편집 과삭제(원문의 ${Math.floor(ratio * 100)}%) — 비율을 알려 주고 편집을 한 번 다시 맡깁니다`,
    );
    return await this.editDraft({
      draft,
      anonymized,
      context,
      previousRatio: ratio,
    });
  }

  // 편집 단계 — 익명화된 본문을 받아 요지를 정하고 발행 가능 여부까지 판정한다.
  private async editDraft({
    draft,
    anonymized,
    context,
    previousRatio,
  }: EditDraftInput): Promise<EditedBlogDraft> {
    // 코드블록은 표식으로 가려 보낸다. 프롬프트로 금지해도 세 번 중 두 번 손대기 때문이다
    // (실측: 실제 주소를 예시 주소로 바꾸고, 없던 `max-age=60` 과 가짜 ETag 를 덧붙였다).
    const { masked, blocks } = maskFencedCodeBlocks(anonymized.body);
    const completion = await this.modelRouter.route({
      agentType: AgentType.BLOG_PUBLISH,
      request: {
        systemPrompt: buildBlogEditSystemPrompt({
          conventions: await this.findRevisionConventions(),
          ownWork: !isResearchSourceType(draft.sourceType),
        }),
        outputSchema: BLOG_EDIT_OUTPUT_SCHEMA,
        prompt: buildBlogEditPrompt({
          title: draft.title,
          category: draft.category,
          tags: draft.tags,
          summary: draft.summary,
          markdown: masked,
          previousRatio,
        }),
      },
    });
    const edited = this.withMaskedCause(
      () => parseBlogEdit(completion.text),
      context.forbiddenTerms,
    );
    if (!edited.publishable) {
      return edited;
    }
    // 표식을 원본 코드로 되돌린다. 표식이 사라진 자리는 그 예시를 덜어낸 것으로 본다.
    const body = restoreFencedCodeBlocks(edited.body, blocks);
    this.assertNoCodeMaskLeft(draft, body);
    return { ...edited, body };
  }

  // 코드 보존 계약에서 표식이 정확히 한 번씩 남았는지 본다. 사라진 것도 늘어난 것도 실패다 —
  // 늘어나면 한 코드가 여러 자리에 복제된다.
  private assertAllCodeMasksKept(
    draft: NotionDraftPage,
    body: string,
    blocks: readonly string[],
  ): void {
    const counts = countCodeMaskOccurrences(body, blocks);
    const missing = counts.filter((count) => count === 0).length;
    const duplicated = counts.filter((count) => count > 1).length;
    if (missing === 0 && duplicated === 0) {
      return;
    }
    throw new BlogException({
      code: BlogErrorCode.EDIT_CODE_CHANGED,
      message: `'${draft.title}' 익명화 결과에서 코드 표식이 사라졌거나 늘어났습니다 (누락 ${missing}개 · 중복 ${duplicated}개). 이 출처는 코드를 그대로 보존해야 합니다.`,
      status: DomainStatus.BAD_GATEWAY,
    });
  }

  // 되돌리지 못한 표식이 남았는지 본다. 모델이 번호나 형태를 바꾸면 복원이 빗나가고,
  // 그대로 발행되면 독자가 본문에서 `<!-- CODE_BLOCK_3 -->` 를 보게 된다.
  private assertNoCodeMaskLeft(draft: NotionDraftPage, body: string): void {
    if (!CODE_MASK_PATTERN.test(body)) {
      return;
    }
    throw new BlogException({
      code: BlogErrorCode.EDIT_CODE_CHANGED,
      message: `'${draft.title}' 편집 결과에 되돌리지 못한 코드 표식이 남았습니다. 모델이 표식을 변형했습니다.`,
      status: DomainStatus.BAD_GATEWAY,
    });
  }

  // 발행 부적합 초안을 보류 상태로 옮긴다. 실패하면 예외를 그대로 올린다 — 조용히 넘기면
  // 같은 초안이 매일 다시 뽑혀 뒤에 있는 초안이 영구히 발행되지 않는다.
  private async holdDraft(
    draft: NotionDraftPage,
    context: PublishCandidateContext,
    reason: string,
  ): Promise<void> {
    // 반환 메시지에만 마스킹을 걸면 같은 값이 로그로 새어 나간다(리뷰 지적).
    this.logger.log(
      `Notion 초안 '${this.maskForbidden(draft.title, context.forbiddenTerms)}' 을 '${context.holdStatusValue}' 로 옮깁니다 — ${this.maskForbidden(reason, context.forbiddenTerms)}`,
    );
    await this.notionClient.updatePageProperties({
      pageId: draft.pageId,
      properties: buildBlogStatusProperty(context.holdStatusValue, {
        ...DEFAULT_BLOG_PROP,
        status: context.statusPropertyName,
      }),
    });
  }

  // 최종 발행본에 코드 예시가 몇 개 남았는지 적는다.
  //
  // 왜 막지 않고 적기만 하는가 — 확장 프롬프트는 오늘의 공부 초안에 코드 예시를 요구하지만,
  // 편집 단계는 덜어내는 것이 일이고 코드 삭제는 의도적으로 허용한다(추리기). 그래서 요구한
  // 예시가 최종본에서 사라질 수 있다(리뷰 지적). 차단하지 않는 이유는 코드가 없는 것이 정상인
  // 글도 있기 때문이다 — 막으면 그런 글이 영영 발행되지 않는다. 대신 승인 화면에서 보이게 한다.
  private buildCodeBlockNote(markdown: string, draft: NotionDraftPage): string {
    const count = extractFencedCodeBlocks(markdown).length;
    if (count > 0) {
      // 회사 계약에서는 코드블록이 익명화 대상이라 원문과 달라질 수 있다(개수만 집행한다).
      // 그 사실을 **요약 카드 본문에** 적는다 — 전문은 스레드 댓글로 따로 나가는데, 그 발송이
      // 실패해도 승인 카드는 그대로 뜬다(autopilot.orchestrator 의 detailUndelivered 는 후처리만
      // 건너뛴다). 요약만 보고 ✅ 를 누르는 경로가 남아 있으므로 경고는 요약 쪽에 있어야 한다.
      return isPublicSourceDraft(draft.sourceType)
        ? `코드 예시: ${count}개`
        : `코드 예시: ${count}개 (회사 계약 — 익명화가 코드 안 사내 실명을 바꿉니다. 전문에서 코드를 확인하세요)`;
    }
    return draft.sourceType.trim() === STUDY_DEEPDIVE_SOURCE_TYPE
      ? '코드 예시: 0개 (오늘의 공부 초안은 예시를 요구한다 — 확장 단계에 없었거나 편집이 덜어냈다)'
      : '코드 예시: 0개';
  }

  // stage 를 받는 이유 — 익명화와 편집이 같은 검사를 쓰는데 메시지가 같으면 실패 원인을
  // 좁힐 수 없다. 실제로 편집 단계를 고친 뒤에도 같은 메시지가 떠서 어디를 봐야 할지 몰랐다.
  private assertCodeBlocksPreserved(
    draft: NotionDraftPage,
    before: string,
    after: string,
    stage: '익명화' | '편집',
  ): void {
    // 집합이 아니라 **개수까지** 센다. Set 으로 보면 원문 [X, Y] 가 [X, X] 로 바뀌어도
    // (Y 가 X 로 치환되거나 X 가 복제돼도) 통과한다 — 코드 변경을 놓치는 구멍이다(리뷰 지적).
    const budget = new Map<string, number>();
    for (const block of extractFencedCodeBlocks(before)) {
      budget.set(block, (budget.get(block) ?? 0) + 1);
    }
    const changed = extractFencedCodeBlocks(after).filter((block) => {
      const remaining = budget.get(block) ?? 0;
      if (remaining === 0) {
        return true;
      }
      budget.set(block, remaining - 1);
      return false;
    });
    if (changed.length === 0) {
      return;
    }
    throw new BlogException({
      code: BlogErrorCode.EDIT_CODE_CHANGED,
      message: `'${draft.title}' ${stage} 결과의 코드블록이 원문과 다릅니다 (${changed.length}개). 코드는 ${stage} 대상이 아닙니다.`,
      status: DomainStatus.BAD_GATEWAY,
    });
  }

  // 회사 계약 전용 — 코드블록의 **개수만** 본다.
  //
  // 내용을 대조하지 않는 이유는 이 계약에서 코드 안 사내 실명(테이블·컬럼·클래스·함수)을
  // 지우는 것이 익명화의 일이기 때문이다. 내용 동일을 요구하면 프롬프트의 지시와 정면으로
  // 부딪쳐, 코드가 든 회고 초안은 재시도로 풀리지 않는 영구 차단에 걸린다.
  //
  // 그래도 개수는 집행한다. 블록이 통째로 사라지면 근거를 잃은 글이 나가고, 없던 블록이
  // 늘면 모델이 코드를 지어낸 것이다 — 둘 다 어느 계약에서도 익명화가 아니다.
  private assertCodeBlockCountPreserved(
    draft: NotionDraftPage,
    before: string,
    after: string,
  ): void {
    const expected = extractFencedCodeBlocks(before).length;
    const actual = extractFencedCodeBlocks(after).length;
    if (expected === actual) {
      return;
    }
    throw new BlogException({
      code: BlogErrorCode.EDIT_CODE_CHANGED,
      message: `'${draft.title}' 익명화 결과의 코드블록 개수가 원문과 다릅니다 (${expected}개 → ${actual}개). 익명화는 코드 안 사내 실명만 바꾸고 블록을 없애거나 만들지 않습니다.`,
      status: DomainStatus.BAD_GATEWAY,
    });
  }

  // 원문에 있던 인용이 **하나도** 남지 않으면 끊는다.
  //
  // 왜 이 축만 집행하는가 — 다른 구조 수치는 관측만 한다. 인용 몇 줄이 줄거나 헤딩이 합쳐지는
  // 것은 정당한 편집일 수 있고(중복 인용 덜어내기, 섹션 병합), 임계값을 정할 근거가 아직 없다.
  // 실제로 헤딩 감소를 결함으로 보고 프롬프트를 고치려던 판단이 계측으로 기각됐다.
  //
  // 반면 **전부 사라짐은 임계값이 아니라 경계다.** 원문 인용 7줄이 0줄이 되는 것은 어떤 글에서도
  // 정리가 아니다. 그리고 인용을 쓰지 않은 초안은 이 검사에 걸리지 않는다(원문이 0이면 통과).
  // 코드 보존 계약이 "누락 0" 을 강제하는 것과 같은 논리다(`assertAllCodeMasksKept`).
  //
  // 편집 직후에만 본다. 말투 단계는 산문 문단만 모델에 보내고 인용은 `keep` 으로 분류되므로
  // (`markdown-blocks.ts` `KEEP_LINE_PATTERN` 에 `>`) 구조상 인용을 지울 수 없다.
  private assertQuotesNotWiped(
    draft: NotionDraftPage,
    stages: readonly BlogStageStructure[],
  ): void {
    const source = stages[0];
    const edited = stages[stages.length - 1];
    if (source.quotes === 0 || edited.quotes > 0) {
      return;
    }
    throw new BlogException({
      code: BlogErrorCode.EDIT_QUOTES_WIPED,
      message: `'${draft.title}' 편집 결과에서 원문 인용 ${source.quotes}줄이 모두 사라졌습니다. ${this.buildStructureNote(
        stages,
      )}`,
      status: DomainStatus.BAD_GATEWAY,
    });
  }

  // 실패 메시지에 단계별 구조를 함께 싣는다. 이 경로는 예외로 끊기므로 원장에 남는 것이
  // `output: { error }` 하나뿐이고(agent-run.service.ts), 지금까지 그 문자열에는 글자 수
  // 두 개밖에 없었다 — 통과율 1/4 인 파이프라인에서 **실패 회차가 가장 많은데** 그 회차의
  // 인용·헤딩 손실은 어디에도 기록되지 않았다.
  //
  // autopilot digest 는 이 메시지를 200자로 자른다(autopilot.orchestrator.ts). 실측 제목으로
  // 조립하면 163자라 지금은 다 보이지만, 제목이 길면 뒤 축부터 잘린다. 전문은 원장에 남는다.
  //
  // 앞부분의 `(N자 → M자)` 는 그대로 둔다 — 과거 실패 회차를 훑는 조회가 그 형태를 정규식으로
  // 파싱한다. 덧붙이기만 하고 기존 형태를 건드리지 않는다.
  private assertNotOverTrimmed(
    draft: NotionDraftPage,
    before: string,
    after: string,
    stages: readonly BlogStageStructure[],
  ): void {
    const beforeLength = before.trim().length;
    const afterLength = after.trim().length;
    if (afterLength >= beforeLength * MIN_EDITED_BODY_RATIO) {
      return;
    }
    throw new BlogException({
      code: BlogErrorCode.EDIT_TOO_SHORT,
      message: `'${draft.title}' 편집 결과가 원문의 ${Math.round(
        MIN_EDITED_BODY_RATIO * 100,
      )}% 미만으로 줄었습니다 (${beforeLength}자 → ${afterLength}자). ${this.buildStructureNote(
        stages,
      )}`,
      status: DomainStatus.BAD_GATEWAY,
    });
  }

  // 파싱 실패 cause 에는 모델 raw 응답 앞부분이 실린다(원인 추적에 필요). 다만 익명화가
  // 깨진 응답에는 원문 회사명이 그대로 되풀이될 수 있어, 로그로 나가기 전에 가린다.
  private withMaskedCause<T>(run: () => T, terms: string[]): T {
    try {
      return run();
    } catch (error: unknown) {
      if (
        !(error instanceof BlogException) ||
        !(error.cause instanceof Error)
      ) {
        throw error;
      }
      throw new BlogException({
        code: error.blogErrorCode,
        message: error.message,
        status: error.status,
        cause: new Error(this.maskForbidden(error.cause.message, terms)),
      });
    }
  }

  private maskForbidden(text: string, terms: string[]): string {
    return terms.reduce((masked, term) => {
      const trimmed = term.trim();
      return trimmed.length === 0
        ? masked
        : masked.split(trimmed).join(maskTerm(trimmed));
    }, text);
  }

  // 최근 발행이 막혔던 초안의 pageId. 조회 실패는 빈 집합으로 삼킨다(best-effort) —
  // 원장이 안 읽힌다고 그날 발행 자체를 막으면 손해가 더 크다.
  //
  // **두 갈래를 함께 훑는다.** 같은 "다음 회차에서 피해야 할 초안" 인데 원장에 남는 자리가 다르다:
  //
  // - 금지어 차단은 예외가 아니라 정상 종료다(`SUCCEEDED` + `status: 'blocked'`). 실패 조회로
  //   찾으면 이 경로가 통째로 빠진다.
  // - 코드 변형·과삭제는 예외를 던져 `FAILED` 로 남고 output 에는 오류 문구만 있다. 한때 이쪽을
  //   "회차마다 흔들리는 실패라 다음 날 재시도가 합리적" 이라며 세지 않았는데, 그 가정이 틀렸다 —
  //   초안이 그대로면 매번 같은 자리에서 걸리는 실패가 있고(2026-09-07 nginx 초안, 재현 2/2),
  //   굶은 초안 우선 규칙과 겹치면 그 한 건이 매일 큐 맨 앞을 차지해 뒤의 31건을 세운다.
  //
  // 제외가 아니라 후순위다 — 사람이 Notion 을 고쳤는지 코드가 알 방법이 없으니 영구 배제는 위험하다.
  //
  // **막힌 횟수만큼 지수로 미룬다** (`stuckDeferDays`). 고정 창이던 옛 판은 창 길이만큼 막힌
  // 초안이 쌓이면 그들끼리 슬롯을 돌려 쓰고 정상 초안이 굶었다 — 창을 벗어난 초안이 정상 초안과
  // 동급이 되면서 더 오래된 쪽이 이기기 때문이다. 횟수로 미루면 되풀이 실패할수록 창이 길어져
  // 후순위 상태를 유지하므로 그 순환이 성립하지 않는다.
  //
  // 성공한 회차로 횟수를 되돌리지 않는다 — 발행까지 간 초안은 Notion 상태가 '발행됨' 으로 바뀌어
  // 큐에서 빠지므로 되돌릴 대상이 남지 않는다. 카드가 만료돼 큐에 남는 경우엔 옛 횟수가 유지되는데,
  // 그 초안은 실제로 되풀이 막힌 이력이 있으니 후순위가 타당하고 큐가 비면 여전히 시도된다.
  //
  // ⚠️ errorCode 는 그 저장을 넣은 배포 이후 회차에만 있다. 그 이전 실패는 원인을 알 수 없어
  // 초안 탓으로 세지 않는다 — 배포 직후 며칠은 과거 실패분의 후순위가 풀린다(재실패하며 다시 쌓인다).
  private async findStuckRanks(): Promise<Map<string, StuckRank>> {
    // pageId → 그 초안이 막힌 회차들의 종료 시각. 횟수와 가장 최근 시각을 함께 써야
    // "몇 번 막혔나(백오프 길이)" 와 "언제부터 세나(기산점)" 가 갈리지 않는다.
    const stuckAt = new Map<string, Date[]>();
    const addStuck = (inputSnapshot: unknown, endedAt: Date): void => {
      const snapshot = inputSnapshot as { pageId?: unknown } | null;
      if (typeof snapshot?.pageId !== 'string') {
        return;
      }
      const found = stuckAt.get(snapshot.pageId);
      if (found) {
        found.push(endedAt);
        return;
      }
      stuckAt.set(snapshot.pageId, [endedAt]);
    };
    // 조회가 상한에 닿으면 오래된 기록이 잘려 그 초안의 등급이 통째로 사라진다 — 후순위가
    // 조용히 풀리고 굶음이 다시 생긴다. 예외도 빈 결과도 나지 않는 자리라 로그로만 보인다.
    const warnIfSaturated = (kind: string, count: number): void => {
      if (count < STUCK_SCAN_LIMIT) {
        return;
      }
      this.logger.warn(
        `${kind} 조회가 상한(${STUCK_SCAN_LIMIT}건)에 닿았습니다 — 오래된 기록이 잘려 후순위가 풀릴 수 있습니다. STUCK_SCAN_LIMIT 을 올려야 합니다.`,
      );
    };
    try {
      const runs = await this.agentRunService.findRecentSucceededRuns({
        agentType: AgentType.BLOG_PUBLISH,
        sinceDays: STUCK_SCAN_DAYS,
        limit: STUCK_SCAN_LIMIT,
      });
      warnIfSaturated('차단 이력', runs.length);
      for (const run of runs) {
        const output = run.output as { status?: unknown } | null;
        if (output?.status !== 'blocked') {
          continue;
        }
        addStuck(run.inputSnapshot, run.endedAt);
      }
    } catch (error: unknown) {
      this.logger.warn(
        `차단 이력 조회 실패 — 후순위 없이 진행합니다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // 두 조회를 한 try 로 묶지 않는다 — 앞이 깨졌다고 뒤까지 버리면 한쪽 이력만으로도 막을 수
    // 있었던 회차를 놓친다.
    try {
      const runs = await this.agentRunService.findRecentFailedRuns({
        agentType: AgentType.BLOG_PUBLISH,
        sinceDays: STUCK_SCAN_DAYS,
        limit: STUCK_SCAN_LIMIT,
      });
      warnIfSaturated('실패 이력', runs.length);
      for (const run of runs) {
        if (!isDraftFaultFailure(run.output)) {
          continue;
        }
        addStuck(run.inputSnapshot, run.endedAt);
      }
    } catch (error: unknown) {
      this.logger.warn(
        `실패 이력 조회 실패 — 후순위 없이 진행합니다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const nowMs = Date.now();
    const ranks = new Map<string, StuckRank>();
    for (const [pageId, endedAtList] of stuckAt) {
      const latestMs = Math.max(...endedAtList.map((date) => date.getTime()));
      const deferUntilMs =
        latestMs + stuckDeferDays(endedAtList.length) * 24 * 60 * 60 * 1_000;
      ranks.set(
        pageId,
        deferUntilMs > nowMs ? StuckRank.DEFERRED : StuckRank.RETRYABLE,
      );
    }
    return ranks;
  }

  // 최근 **실제로 나간** 글의 주소 식별자. 조회 실패는 빈 집합으로 삼킨다(best-effort) —
  // 차단 이력 조회와 같은 정책이다. 원장이 안 읽힌다고 그날 발행을 통째로 막으면 손해가 더 크다.
  //
  // **후보 생성 기록(agent_run)이 아니라 적용된 카드(preview_action)를 본다.** 이 워커의
  // 성공은 "카드를 띄웠다" 는 뜻이고 실제 커밋은 사용자가 승인한 뒤 applier 에서 일어난다.
  // 후보 기록으로 세면 거절했거나 무응답으로 만료된 회차까지 "이미 나갔다" 로 취급해, 정작
  // 발행된 적 없는 주제의 초안이 영구히 보류로 밀린다(리뷰 지적).
  //
  // **이 원장은 자동 발행 경로만 안다.** 사람이 저장소에 직접 커밋한 글은 여기 없어서 중복으로
  // 잡히지 않는다. 저장소 목록을 읽어야 완전해지지만 그러려면 GitHub 조회가 새로 필요하고,
  // 실측한 중복 2건은 둘 다 이 경로로 나갔다 — 비용이 큰 쪽은 남겨 둔다.
  private async findRecentlyPublishedSlugs(): Promise<Set<string>> {
    const slugs = new Set<string>();
    try {
      const applied = await this.findRecentAppliedPreviews.execute({
        kind: PREVIEW_KIND.BLOG_GITHUB_PUBLISH,
        since: new Date(
          Date.now() - PUBLISHED_SLUG_SCAN_DAYS * 24 * 60 * 60 * 1_000,
        ),
        limit: PUBLISHED_SLUG_SCAN_LIMIT,
      });
      for (const preview of applied) {
        const payload = preview.payload as { path?: unknown } | null;
        if (typeof payload?.path !== 'string') {
          continue;
        }
        const slug = extractPostSlug(payload.path);
        if (slug.length > 0) {
          slugs.add(slug);
        }
      }
    } catch (error: unknown) {
      this.logger.warn(
        `발행 이력 조회 실패 — 중복 주제 검사 없이 진행합니다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return slugs;
  }

  private async findOpenPublishCard(
    pageId: string,
  ): Promise<PreviewAction | null> {
    const openPreviews = await this.findAllOpenPreviews.execute({});
    const found = openPreviews.find((preview) => {
      if (preview.kind !== PREVIEW_KIND.BLOG_GITHUB_PUBLISH) {
        return false;
      }
      const payload = preview.payload as { pageId?: unknown } | null;
      return payload?.pageId === pageId;
    });
    return found ?? null;
  }

  // 이 메시지는 자연어 멘션 경로에서 채널에 그대로 게시된다 (blog-publish.dispatcher.ts →
  // router-message.handler.ts 의 say). 탐지 지점 주변 원문(excerpt)이나 매치 문자열을 그대로
  // 실으면 차단한 식별정보를 오히려 채널 전체에 재노출하므로 마스킹한 단서와 건수만 남긴다.
  // 원본 hit 은 result.hits 로 agent_run 에 남으니 작성자는 실행 기록에서 확인한다.
  private buildForbiddenMessage(hits: ForbiddenHit[]): string {
    const details = [...new Set(hits.map((hit) => maskTerm(hit.term)))]
      .slice(0, 10)
      .map((masked) => `- ${masked}`)
      .join('\n');
    return `익명화 결과에 금지어 또는 식별 패턴이 ${hits.length}건 남아 발행을 차단했습니다.\n${details}\nNotion에서 직접 수정 후 재시도해주세요. (원문은 실행 기록에만 남깁니다.)`;
  }

  private getForbiddenTerms(): string[] {
    const raw = this.config.get<string>('BLOG_MASK_FORBIDDEN_TERMS')?.trim();
    if (!raw) {
      throw this.configException('BLOG_MASK_FORBIDDEN_TERMS');
    }
    const terms = raw
      .split(',')
      .map((term) => term.trim())
      .filter((term) => term.length > 0);
    if (terms.length === 0) {
      throw this.configException('BLOG_MASK_FORBIDDEN_TERMS');
    }
    return terms;
  }

  private getRequiredConfig(key: string): string {
    const value = this.config.get<string>(key)?.trim();
    if (!value) {
      throw this.configException(key);
    }
    return value;
  }

  private configException(key: string): BlogException {
    return new BlogException({
      code: BlogErrorCode.PUBLISH_CONFIG_REQUIRED,
      message: `${key} 가 설정되지 않았습니다 (.env 확인).`,
      status: DomainStatus.PRECONDITION_FAILED,
    });
  }
}

const maskTerm = (term: string): string =>
  term.length <= 1 ? '*' : `${term[0]}${'*'.repeat(term.length - 1)}`;

// 실패한 회차가 **초안 내용 탓**이었는지. `AgentRunService` 가 실패 output 에 남기는
// `errorCode` 로 판정한다 (`DRAFT_FAULT_ERROR_CODES` 참조).
//
// errorCode 가 없으면 false — 그 저장을 넣기 전 회차이거나 도메인 예외가 아닌 실패다.
// 문구(`output.error`)로 되짚지 않는다: 소비자가 생산자의 메시지 형식을 들고 있게 되어,
// 생산자가 문구를 바꾸는 순간 조용히 오분류된다.
const isDraftFaultFailure = (output: unknown): boolean => {
  const failure = output as { errorCode?: unknown } | null;
  return (
    typeof failure?.errorCode === 'string' &&
    DRAFT_FAULT_ERROR_CODES.has(failure.errorCode)
  );
};

const isAnonymizedBlogDraft = (
  value: unknown,
): value is AnonymizedBlogDraft => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const draft = value as Partial<AnonymizedBlogDraft>;
  return (
    typeof draft.slug === 'string' &&
    draft.slug.trim().length > 0 &&
    typeof draft.description === 'string' &&
    draft.description.trim().length > 0 &&
    typeof draft.body === 'string' &&
    draft.body.trim().length > 0
  );
};

// 남의 기술을 읽고 쓴 조사 글이 나오는 출처. 공개 PR 은 공개여도 직접 한 작업이라 빠진다.
const isResearchSourceType = (sourceType: string): boolean =>
  [STUDY_DEEPDIVE_SOURCE_TYPE, WEB_SOURCE_TYPE].includes(sourceType.trim());

interface CategoryField {
  category?: BlogCategoryId;
}

const toCategoryField = ({
  sourceType,
  editedCategory,
}: {
  sourceType: string;
  editedCategory?: BlogCategoryId;
}): CategoryField => {
  if (isResearchSourceType(sourceType)) {
    return { category: REVIEW_CATEGORY_ID };
  }
  // review 는 출처유형으로만 정한다. 편집 모델이 직접 작업한 글에 고르면 모르는 값처럼 뺀다.
  if (!editedCategory || editedCategory === REVIEW_CATEGORY_ID) {
    return {};
  }
  return { category: editedCategory };
};
