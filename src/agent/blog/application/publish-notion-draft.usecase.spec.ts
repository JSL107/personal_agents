import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import {
  FailedAgentRunSnapshot,
  SucceededAgentRunSnapshot,
} from '../../../agent-run/domain/port/agent-run.repository.port';
import { stubOf } from '../../../common/testing/stub.helper';
import { HumanizeService } from '../../../humanize/application/humanize.service';
import {
  CODE_MASK_PATTERN,
  maskFencedCodeBlocks,
} from '../../../humanize/domain/markdown-blocks';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { NotionClientPort } from '../../../notion/domain/port/notion-client.port';
import { CreatePreviewUsecase } from '../../../preview-gate/application/create-preview.usecase';
import { FindAllOpenPreviewsUsecase } from '../../../preview-gate/application/find-all-open-previews.usecase';
import { FindRecentAppliedPreviewsUsecase } from '../../../preview-gate/application/find-recent-applied-previews.usecase';
import { PREVIEW_KIND } from '../../../preview-gate/domain/preview-action.type';
import { BlogErrorCode } from '../domain/blog-error-code.enum';
import {
  BLOG_ANONYMIZE_PUBLIC_PROJECT_SYSTEM_PROMPT,
  BLOG_ANONYMIZE_SYSTEM_PROMPT,
} from '../domain/prompt/blog-anonymize.prompt';
import { PublishNotionDraftUsecase } from './publish-notion-draft.usecase';

const draft = {
  pageId: 'page-12345678',
  url: 'https://notion.so/page',
  title: '공유 DB 마이그레이션 회고',
  category: '개발 회고',
  sourceType: 'PR',
  tags: ['migration'],
  summary: '',
  createdTime: '2026-08-14T16:00:00.000Z',
};

// 편집 단계 기본 응답 — 제목·주소·요약·본문의 정본이 이 단계다.
const editedDraft = {
  publishable: true,
  reason: '공유 DB 정합성이라는 요지가 분명하다.',
  title: '공유 DB 마이그레이션 회고',
  slug: 'shared-database-migration',
  description: '공유 DB 마이그레이션의 정합성 교훈',
  body: '# 공유 DB 마이그레이션 회고\n\n익명화된 본문',
};

// 익명화 응답을 편집 응답으로 감싼다. 실제 파이프라인에서 편집은 익명화 본문을 이어받으므로
// 목도 그렇게 이어야 한다 — 그러지 않으면 익명화 단계에 심은 값이 검사 대상에서 빠져 버린다.
const buildEditTextFrom = (
  anonymizeText: string,
  target: typeof draft,
): string => {
  try {
    const parsed = JSON.parse(anonymizeText) as {
      slug?: string;
      description?: string;
      body?: string;
    };
    return JSON.stringify({
      publishable: true,
      reason: editedDraft.reason,
      title: target.title,
      slug: parsed.slug ?? editedDraft.slug,
      description: parsed.description ?? editedDraft.description,
      body: parsed.body ?? editedDraft.body,
    });
  } catch {
    return JSON.stringify(editedDraft);
  }
};

const buildUsecase = (overrides?: {
  drafts?: (typeof draft)[];
  markdown?: string;
  completionText?: string;
  editText?: string;
  humanizeSuffix?: string | null;
  // 이 키의 문단만 원본 그대로 돌려준다 — 한 문단이 조용히 빠진 상황을 만든다.
  humanizeSkipKeys?: string[];
  // 모든 문단을 빈 값으로 돌려준다 — 모델이 응답은 했는데 내용이 비어 온 상황.
  humanizeAllEmpty?: boolean;
  openPreviews?: unknown[];
  forbiddenTerms?: string;
  omitKeys?: string[];
  // 윤문 호출마다 다른 본문을 돌려주는 테스트용 목이다. 재시도 여부와 관계없이 첫 호출과
  // 이후 호출의 선택을 검증해야 하는 테스트가 있어 배열 형태를 유지한다.
  humanizeByCall?: string[];
  // 최근 금지어 차단 이력 — **원장 포트의 타입 그대로** 못 박는다. 느슨한 형태로 두면 코드가
  // 실제로 읽는 필드(`endedAt` 처럼)가 목에서 빠져도 타입체크가 통과해 거짓 초록이 된다.
  recentRuns?: SucceededAgentRunSnapshot[];
  // 최근 예외로 끝난 회차. 차단과 달리 FAILED 로 남아 위 조회에 잡히지 않는다.
  failedRuns?: FailedAgentRunSnapshot[];
  failedRunsError?: Error;
  appliedPreviews?: Array<{ payload: unknown }>;
  appliedPreviewsError?: Error;
  // 원장 조회가 깨진 상황. 발행이 그 때문에 멈추면 안 된다.
  recentRunsError?: Error;
}) => {
  const notionClient = stubOf<jest.Mocked<NotionClientPort>>({
    updatePageProperties: jest.fn().mockResolvedValue(undefined),
    queryDraftPages: jest.fn().mockResolvedValue(overrides?.drafts ?? [draft]),
    getPageMarkdown: jest
      .fn()
      .mockResolvedValue(
        overrides?.markdown ?? '# 공유 DB 마이그레이션 회고\n\n본문',
      ),
  });
  // 파이프라인이 모델을 두 번 부른다 — 1) 익명화 2) 편집. systemPrompt 로 구분해 답을 돌려준다.
  const anonymizeText =
    overrides?.completionText ??
    JSON.stringify({
      slug: 'shared-database-migration',
      description: '공유 DB 마이그레이션의 정합성 교훈',
      body: '# 공유 DB 마이그레이션 회고\n\n익명화된 본문',
    });
  const editText =
    overrides?.editText ??
    buildEditTextFrom(anonymizeText, overrides?.drafts?.[0] ?? draft);
  const modelRouter = stubOf<jest.Mocked<ModelRouterUsecase>>({
    route: jest.fn().mockImplementation(async (input) => ({
      text: String(input.request.systemPrompt).includes('블로그의 편집자')
        ? editText
        : anonymizeText,
      modelUsed: 'codex-cli',
    })),
  });
  // 윤문 목: 문단 끝에 표식을 덧붙여 "적용됨" 을 만든다. null 이면 원문 그대로(=윤문 실패).
  const humanizeSuffix =
    overrides?.humanizeSuffix === undefined
      ? ' 그렇더라고요.'
      : overrides.humanizeSuffix;
  let humanizeCallCount = 0;
  const humanizer = stubOf<jest.Mocked<HumanizeService>>({
    humanize: jest.fn(async (fields: Record<string, string>) => {
      if (overrides?.humanizeByCall) {
        // 문단 전부를 이 회차의 본문으로 바꿔치기한다. 어댑터가 문단 단위로 부르는 것을
        // 이용해 첫 문단에만 싣고 나머지는 비워 원문이 남게 둔다.
        const body = overrides.humanizeByCall[humanizeCallCount] ?? '';
        humanizeCallCount += 1;
        const next: Record<string, string> = {};
        const keys = Object.keys(fields);
        keys.forEach((key, index) => {
          next[key] = index === 0 ? body : fields[key];
        });
        return next;
      }
      if (humanizeSuffix === null) {
        return fields;
      }
      const next: Record<string, string> = {};
      for (const key of Object.keys(fields)) {
        if (overrides?.humanizeAllEmpty) {
          next[key] = '';
          continue;
        }
        next[key] = overrides?.humanizeSkipKeys?.includes(key)
          ? fields[key]
          : `${fields[key]}${humanizeSuffix}`;
      }
      return next;
    }),
  });
  const findAllOpenPreviews = stubOf<jest.Mocked<FindAllOpenPreviewsUsecase>>({
    execute: jest.fn().mockResolvedValue(overrides?.openPreviews ?? []),
  });
  // 실제로 적용된 발행 카드. 후보 생성 기록이 아니라 이것이 "정말 나갔는가" 의 근거다.
  const findRecentAppliedPreviews = stubOf<
    jest.Mocked<FindRecentAppliedPreviewsUsecase>
  >({
    execute: jest.fn().mockImplementation(async () => {
      if (overrides?.appliedPreviewsError) {
        throw overrides.appliedPreviewsError;
      }
      return overrides?.appliedPreviews ?? [];
    }),
  });
  const createPreview = stubOf<jest.Mocked<CreatePreviewUsecase>>({
    execute: jest.fn().mockImplementation(async (input) => ({
      ...input,
      id: 'preview-1',
    })),
  });
  const updateInputSnapshot = jest.fn();
  // 원장에 실리는 output 을 잡아 둔다. 목이 이 값을 버리면 "무엇이 원장에 남는가" 를 검사할
  // 수단이 없어, 배선이 빠져도 초록이다.
  const runOutputs: unknown[] = [];
  const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
    findLatestSucceededRun: jest.fn().mockResolvedValue(null),
    findRecentSucceededRuns: jest.fn().mockImplementation(async () => {
      if (overrides?.recentRunsError) {
        throw overrides.recentRunsError;
      }
      return overrides?.recentRuns ?? [];
    }),
    findRecentFailedRuns: jest.fn().mockImplementation(async () => {
      if (overrides?.failedRunsError) {
        throw overrides.failedRunsError;
      }
      return overrides?.failedRuns ?? [];
    }),
    execute: jest.fn().mockImplementation(async (input) => {
      const execution = await input.run({
        agentRunId: 71,
        updateInputSnapshot,
      });
      runOutputs.push(execution.output);
      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: 71,
      };
    }),
  });
  const configService = stubOf<jest.Mocked<ConfigService>>({
    get: jest.fn((key: string) => {
      const values: Record<string, string | undefined> = {
        EVENING_RETRO_BLOG_NOTION_DATABASE_ID: 'database-1',
        BLOG_NOTION_PROP_STATUS: '상태',
        BLOG_NOTION_STATUS_DRAFT_VALUE: '초안',
        BLOG_MASK_FORBIDDEN_TERMS:
          overrides?.forbiddenTerms === undefined
            ? '회사명,서비스명'
            : overrides.forbiddenTerms,
      };
      if (overrides?.omitKeys?.includes(key)) {
        return undefined;
      }
      return values[key];
    }),
  });

  return {
    usecase: new PublishNotionDraftUsecase(
      agentRunService,
      modelRouter,
      notionClient,
      createPreview,
      configService,
      humanizer,
      findAllOpenPreviews,
      findRecentAppliedPreviews,
    ),
    notionClient,
    modelRouter,
    createPreview,
    agentRunService,
    updateInputSnapshot,
    humanizer,
    findAllOpenPreviews,
    findRecentAppliedPreviews,
    runOutputs,
  };
};

// 발행 날짜가 '오늘' 이 되었으므로 시계를 고정한다. KST 2026-08-19 10:00.
beforeAll(() => {
  jest.useFakeTimers({ now: new Date('2026-08-19T01:00:00.000Z') });
});

afterAll(() => {
  jest.useRealTimers();
});

describe('PublishNotionDraftUsecase', () => {
  // 편집 모델에게 코드를 보여주면 손댄다(실측 3회 중 2회). 자리만 남기고 가리는 흐름을
  // usecase 수준에서 고정한다 — 유틸 단위 테스트만으로는 배선이 빠져도 초록이다.
  describe('편집 단계 코드 보호', () => {
    const 코드본문 = [
      '# 캐시 흐름',
      '',
      '이렇게 요청합니다.',
      '',
      '```http',
      'GET /en-US/ HTTP/1.1',
      'Host: developer.mozilla.org',
      '```',
    ].join('\n');
    const 익명화응답 = JSON.stringify({
      slug: 'cache-flow',
      description: '캐시 흐름 정리',
      body: 코드본문,
    });
    const 편집응답 = (body: string): string =>
      JSON.stringify({
        publishable: true,
        reason: '발행 가능',
        title: draft.title,
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body,
      });

    it('편집 모델에는 코드 대신 표식을 보내고, 응답의 표식을 원본 코드로 되돌린다', async () => {
      const { masked } = maskFencedCodeBlocks(코드본문);
      const { usecase, modelRouter, createPreview } = buildUsecase({
        markdown: 코드본문,
        completionText: 익명화응답,
        editText: 편집응답(masked),
      });

      await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });

      const 편집호출 = modelRouter.route.mock.calls.find(([input]) =>
        String(input.request.systemPrompt).includes('블로그의 편집자'),
      );
      expect(편집호출).toBeDefined();
      const 편집프롬프트 = String(편집호출?.[0].request.prompt);
      expect(편집프롬프트).not.toContain('developer.mozilla.org');
      expect(편집프롬프트).toMatch(CODE_MASK_PATTERN);

      // 최종 발행본에는 원본 코드가 그대로 들어간다.
      const payload = createPreview.execute.mock.calls[0][0] as {
        payload: { content: string };
      };
      expect(payload.payload.content).toContain('Host: developer.mozilla.org');
      expect(payload.payload.content).not.toMatch(CODE_MASK_PATTERN);
    });

    // 유틸 단위 테스트만 있으면 usecase 가 실제로 그 보정을 태우는지는 검증되지 않는다.
    // Notion 큐의 옛 초안은 헤딩이 전부 heading_3 이라 `### ` 만 있는 본문으로 읽혀 온다.
    it('옛 초안의 ### 만 있는 본문을 ## 로 올려 발행한다', async () => {
      const { usecase, modelRouter } = buildUsecase({
        markdown: [
          '### 첫 절',
          '',
          '본문 문단이에요. 여기에 설명이 이어져요.',
          '',
          '### 둘째 절',
          '',
          '본문 문단이에요. 여기에도 설명이 이어져요.',
        ].join('\n'),
      });

      await usecase.buildPublishCandidate({ slackUserId: 'U1' });

      // 편집 단계가 본문을 다시 쓰므로 최종 발행본이 아니라 **다음 단계로 넘어간 입력**을 본다.
      // 보정은 Notion 조회 직후에 걸리므로 첫 모델 호출(익명화)의 프롬프트에 이미 반영돼 있다.
      const 첫호출 = modelRouter.route.mock.calls[0];
      const 넘어간본문 = String(첫호출[0].request.prompt);
      expect(넘어간본문).toContain('## 첫 절');
      expect(넘어간본문).not.toContain('### 첫 절');
    });

    // 단계명을 붙인 목적이 진단이다. 두 경로가 서로 다른 이름을 내야 실패 원인을 좁힐 수 있다 —
    // 실제로 같은 메시지 때문에 편집 단계를 고친 뒤에도 어디를 봐야 할지 몰랐다.
    // 공개 프로젝트 계약(오늘의 공부)은 "코드블록 안의 코드·명령어·설정 보존" 을 약속한다.
    // 프롬프트만으로는 지켜지지 않아 익명화 단계에도 표식을 씌운다. 회사 PR 회고 계약은
    // 반대로 코드 안 사내 실명을 지우는 것이 일이라 가리지 않는다 — 두 경로를 함께 고정한다.
    it('공개 프로젝트 계약이면 익명화 모델에도 코드 대신 표식을 보낸다', async () => {
      const 공부초안 = { ...draft, sourceType: '오늘의 공부' };
      const { masked } = maskFencedCodeBlocks(코드본문);
      const { usecase, modelRouter } = buildUsecase({
        drafts: [공부초안],
        markdown: 코드본문,
        completionText: JSON.stringify({
          slug: 'cache-flow',
          description: '캐시 흐름 정리',
          body: masked,
        }),
      });

      await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });

      const 익명화호출 = modelRouter.route.mock.calls.find(
        ([input]) =>
          !String(input.request.systemPrompt).includes('블로그의 편집자'),
      );
      const 익명화프롬프트 = String(익명화호출?.[0].request.prompt);
      expect(익명화프롬프트).not.toContain('developer.mozilla.org');
      expect(익명화프롬프트).toMatch(CODE_MASK_PATTERN);
    });

    // '웹' 은 사람이 공개 기술 문서를 읽고 손수 적재한 초안이다. 재료가 '오늘의 공부' 와 같은데
    // 회사용으로 떨어지면 코드를 그대로 보여준 채 "코드 속 내부 이름을 지워라" 를 시키게 되고,
    // 그 결과를 코드 보존 게이트가 막아 그 초안이 큐를 세운다(2026-09-07 실제 정지, 실측 3/3 변형).
    it('웹 초안도 공개 자료 계약이라 익명화 모델에 표식을 보낸다', async () => {
      const 웹초안 = { ...draft, sourceType: '웹' };
      const { masked } = maskFencedCodeBlocks(코드본문);
      const { usecase, modelRouter, createPreview } = buildUsecase({
        drafts: [웹초안],
        markdown: 코드본문,
        completionText: JSON.stringify({
          slug: 'cache-flow',
          description: '캐시 흐름 정리',
          body: masked,
        }),
      });

      await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });

      const 익명화호출 = modelRouter.route.mock.calls.find(
        ([input]) =>
          !String(input.request.systemPrompt).includes('블로그의 편집자'),
      );
      expect(String(익명화호출?.[0].request.prompt)).not.toContain(
        'developer.mozilla.org',
      );
      expect(String(익명화호출?.[0].request.prompt)).toMatch(CODE_MASK_PATTERN);
      // 발행본에는 원본 코드가 글자 그대로 돌아온다 — 가리는 목적이 이것이다.
      const payload = createPreview.execute.mock.calls[0][0] as {
        payload: { content: string };
      };
      expect(payload.payload.content).toContain('Host: developer.mozilla.org');
      // 이 계약은 코드가 원본 그대로라 확인 안내가 붙지 않는다 — 모든 계약에 흘리면 승인자가
      // 대조할 것이 없는 경고를 매번 읽게 되고, 정작 회사 계약의 경고가 묻힌다.
      const 공개카드 = createPreview.execute.mock.calls[0][0] as {
        previewText: string;
      };
      expect(공개카드.previewText).toContain('코드 예시: 1개');
      expect(공개카드.previewText).not.toContain('회사 계약');
    });

    // 코드 보존 계약에서는 삭제도 실패다. 표식이 사라지면 복원할 것이 없어 코드가 조용히 빠지고,
    // 남은 표식이 없으니 잔여 표식 검사도 삭제를 허용하는 보존 검사도 통과한다.
    it('공개 프로젝트 계약에서 익명화가 표식을 지우면 발행하지 않는다', async () => {
      const 공부초안 = { ...draft, sourceType: '오늘의 공부' };
      const { masked } = maskFencedCodeBlocks(코드본문);
      const { usecase } = buildUsecase({
        drafts: [공부초안],
        markdown: 코드본문,
        completionText: JSON.stringify({
          slug: 'cache-flow',
          description: '캐시 흐름 정리',
          body: masked.replace(CODE_MASK_PATTERN, ''),
        }),
      });

      await expect(
        usecase.execute({
          titleQuery: '',
          slackUserId: 'U1',
        }),
      ).rejects.toThrow(/코드 표식이 사라졌거나 늘어났습니다/);
    });

    it('익명화가 표식을 복제하면 발행하지 않는다', async () => {
      const 공부초안 = { ...draft, sourceType: '오늘의 공부' };
      const { masked } = maskFencedCodeBlocks(코드본문);
      const 표식 = masked.match(CODE_MASK_PATTERN)?.[0] ?? '';
      const { usecase } = buildUsecase({
        drafts: [공부초안],
        markdown: 코드본문,
        completionText: JSON.stringify({
          slug: 'cache-flow',
          description: '캐시 흐름 정리',
          // 한 코드가 두 자리에 복제되면 글이 같은 예시를 두 번 보여준다.
          body: `${masked}\n\n${표식}`,
        }),
      });

      await expect(
        usecase.execute({
          titleQuery: '',
          slackUserId: 'U1',
        }),
      ).rejects.toThrow(/코드 표식이 사라졌거나 늘어났습니다/);
    });

    it('회사 회고 계약이면 익명화 모델에 코드를 그대로 보낸다', async () => {
      const { usecase, modelRouter } = buildUsecase({
        markdown: 코드본문,
        completionText: 익명화응답,
      });

      await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });

      const 익명화호출 = modelRouter.route.mock.calls.find(
        ([input]) =>
          !String(input.request.systemPrompt).includes('블로그의 편집자'),
      );
      // 사내 클래스·함수 실명이 코드 안에 있을 수 있어 이 경로는 코드를 봐야 한다.
      expect(String(익명화호출?.[0].request.prompt)).toContain(
        'developer.mozilla.org',
      );
    });

    // 회사 계약은 코드 내용 변경을 **허용한다.** 코드 안 사내 실명을 지우는 것이 이 단계의
    // 일이라, 내용 동일을 요구하면 프롬프트가 시킨 변경을 게이트가 되받아쳐 코드가 든 회고
    // 초안이 영구 차단된다(2026-09-07·09-08 이틀 연속 정지).
    //
    // 🔴 이 완화로 잃는 것 — 아래 시나리오는 실측된 **오익명화**다. `developer.mozilla.org`
    // 는 사내 식별자가 아닌데 모델이 예시 주소로 바꿨다. 사내 실명과 공개 주소를 게이트가
    // 구분할 방법이 없어, 전자를 지우려면 후자가 바뀌는 것도 함께 통과시킬 수밖에 없다.
    // 이 자리를 대신 맡는 것은 승인 카드다 — 본문 전문이 스레드로 함께 나가고, 사람이 ✅ 를
    // 누르기 전까지는 공개 저장소에 커밋되지 않는다.
    it('회사 계약이면 익명화가 코드를 바꿔도 통과한다 (오익명화도 함께 통과한다)', async () => {
      const { usecase, createPreview } = buildUsecase({
        markdown: 코드본문,
        completionText: JSON.stringify({
          slug: 'cache-flow',
          description: '캐시 흐름 정리',
          // 익명화가 실제 주소를 예시 주소로 바꾼 상황(실측된 오익명화).
          body: 코드본문.replace('developer.mozilla.org', 'example.com'),
        }),
      });

      await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });

      expect(createPreview.execute).toHaveBeenCalled();
      // preview 호출만 보면 게이트를 지났는지만 알 수 있다. 익명화된 코드가 **실제 발행될
      // 본문까지** 살아남았는지 확인한다.
      const [[{ payload }]] = stubOf<[[{ payload: { content: string } }]]>(
        createPreview.execute.mock.calls,
      );
      expect(payload.content).toContain('example.com');
      expect(payload.content).not.toContain('developer.mozilla.org');
      // 전문은 스레드 댓글로 따로 나가고 그 발송이 실패해도 카드는 뜬다. 코드가 원문과
      // 달라질 수 있다는 사실은 **요약 카드 본문**에 있어야 승인자에게 닿는다.
      const 회사카드 = createPreview.execute.mock.calls[0][0] as {
        previewText: string;
      };
      expect(회사카드.previewText).toContain('회사 계약');
      expect(회사카드.previewText).toContain('전문에서 코드를 확인하세요');
    });

    // 감소만 막으면 모델이 없던 코드를 지어내 붙이는 쪽이 열린다. 개수 게이트는 양방향이다.
    it('회사 계약이어도 익명화가 코드블록을 늘리면 끊는다', async () => {
      const { usecase, createPreview } = buildUsecase({
        markdown: 코드본문,
        completionText: JSON.stringify({
          slug: 'cache-flow',
          description: '캐시 흐름 정리',
          body: `${코드본문}\n\n\`\`\`http\nGET /invented HTTP/1.1\n\`\`\``,
        }),
      });

      await expect(
        usecase.execute({
          titleQuery: '',
          slackUserId: 'U1',
        }),
      ).rejects.toThrow('코드블록 개수가 원문과 다릅니다');
      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    it('편집이 코드를 바꾸면 편집 단계로 알린다', async () => {
      const { usecase } = buildUsecase({
        markdown: 코드본문,
        completionText: 익명화응답,
        // 표식 자리에 원본과 다른 코드를 직접 써 넣은 응답.
        editText: 편집응답(
          [
            '# 캐시 흐름',
            '',
            '이렇게 요청합니다.',
            '',
            '```http',
            'GET /other HTTP/1.1',
            '```',
          ].join('\n'),
        ),
      });

      await expect(
        usecase.execute({
          titleQuery: '',
          slackUserId: 'U1',
        }),
      ).rejects.toThrow(/편집 결과의 코드블록/);
    });

    it('모델이 표식을 변형하면 발행하지 않는다', async () => {
      const { masked } = maskFencedCodeBlocks(코드본문);
      const { usecase } = buildUsecase({
        markdown: 코드본문,
        completionText: 익명화응답,
        editText: 편집응답(
          masked.replace(/CODE_BLOCK_[0-9a-f]+/, 'CODE_BLOCK_deadbeef'),
        ),
      });

      await expect(
        usecase.execute({
          titleQuery: '',
          slackUserId: 'U1',
        }),
      ).rejects.toThrow(/코드 표식/);
    });
  });

  describe('buildPublishCandidate', () => {
    it('ready 후보만 만들고 AgentRun과 CreatePreview를 호출하지 않는다', async () => {
      const { usecase, agentRunService, createPreview } = buildUsecase();

      const { candidate, modelUsed } = await usecase.buildPublishCandidate({
        slackUserId: 'U1',
      });
      // autopilot 이 AgentRun 에 기록할 값 — 없으면 원장에 모델이 빈 채로 남는다.
      expect(modelUsed).toBeTruthy();

      expect(candidate).toEqual(
        expect.objectContaining({
          status: 'ready',
          previewText: expect.stringContaining('GitHub 블로그 발행 미리보기'),
          payload: expect.objectContaining({
            pageId: draft.pageId,
            slackUserId: 'U1',
          }),
        }),
      );
      expect(agentRunService.execute).not.toHaveBeenCalled();
      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    it('초안이 없으면 모델·AgentRun·CreatePreview 호출 없이 empty를 반환한다', async () => {
      const { usecase, modelRouter, agentRunService, createPreview } =
        buildUsecase({ drafts: [] });

      await expect(
        usecase.buildPublishCandidate({ slackUserId: 'U1' }),
      ).resolves.toEqual({
        candidate: {
          status: 'empty',
          message: '발행할 초안이 없습니다.',
        },
        // 모델을 부르지 않았으므로 원장에도 결정론 실행으로 남는다.
        modelUsed: 'deterministic',
        // 초안을 열어 보지도 않았다 — 잰 단계가 없다.
        stages: [],
      });
      expect(modelRouter.route).not.toHaveBeenCalled();
      expect(agentRunService.execute).not.toHaveBeenCalled();
      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    it('금지어가 남으면 공개 메시지에 원문을 넣지 않고 preview를 만들지 않는다', async () => {
      const { usecase, agentRunService, createPreview } = buildUsecase({
        completionText: JSON.stringify({
          slug: 'safe-post',
          description: '안전한 설명',
          body: '회사명 서비스의 내부 구조를 정리했다.',
        }),
      });

      const { candidate, modelUsed } = await usecase.buildPublishCandidate({
        slackUserId: 'U1',
      });
      // autopilot 이 AgentRun 에 기록할 값 — 없으면 원장에 모델이 빈 채로 남는다.
      expect(modelUsed).toBeTruthy();

      expect(candidate.status).toBe('blocked');
      if (candidate.status === 'blocked') {
        expect(candidate.message).not.toContain('회사명');
        expect(candidate.message).not.toContain('내부 구조를 정리했다');
        expect(candidate.hits).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              term: '회사명',
              excerpt: expect.any(String),
            }),
          ]),
        );
      }
      expect(agentRunService.execute).not.toHaveBeenCalled();
      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    // 앞단의 제외 목록은 프롬프트 문장이라 모델이 흘리면 통과하고, 노션 초안 큐로 들어온 글은
    // 그 목록을 보지도 않는다. 실제로 같은 주제가 이틀 간격으로 두 번 발행됐다.
    it('최근 같은 주소로 발행한 이력이 있으면 보류로 옮기고 preview 를 만들지 않는다', async () => {
      const { usecase, createPreview, notionClient } = buildUsecase({
        completionText: JSON.stringify({
          slug: 'http-cache-expiration',
          description: '안전한 설명',
          body: '캐시 만료와 재검증을 정리했다.',
        }),
        appliedPreviews: [
          {
            payload: {
              path: 'src/content/posts/2026-08-19-http-cache-expiration.md',
            },
          },
        ],
      });

      const { candidate } = await usecase.buildPublishCandidate({
        slackUserId: 'U1',
      });

      expect(candidate.status).toBe('skipped');
      if (candidate.status === 'skipped') {
        expect(candidate.cause).toBe('hold');
        expect(candidate.message).toContain('http-cache-expiration');
      }
      // 큐에서 빼지 않으면 같은 초안이 매일 다시 뽑혀 뒤의 초안이 영구히 밀린다.
      expect(notionClient.updatePageProperties).toHaveBeenCalled();
      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    // 날짜만 다르고 주제가 다르면 막지 않는다. 이 대조군이 없으면 위 테스트는 "무조건 보류" 인
    // 구현으로도 통과한다.
    it('발행 이력의 주소가 다르면 그대로 발행 후보를 만든다', async () => {
      const { usecase, createPreview } = buildUsecase({
        completionText: JSON.stringify({
          slug: 'safe-post',
          description: '안전한 설명',
          body: '다른 주제를 정리했다.',
        }),
        appliedPreviews: [
          {
            payload: {
              path: 'src/content/posts/2026-08-19-http-cache-expiration.md',
            },
          },
        ],
      });

      const { candidate } = await usecase.buildPublishCandidate({
        slackUserId: 'U1',
      });

      expect(candidate.status).toBe('ready');
      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    // 조건이 `titleQuery || input.pageId` 라 두 갈래인데, pageId 쪽만 테스트가 없으면 그 항이
    // 지워져도 초록이다. 사람이 콕 집은 재발행이 조용히 보류로 밀리는 회귀를 막는다(리뷰 지적).
    it('pageId 로 지목하면 중복 이력이 있어도 발행 후보를 만든다', async () => {
      const { usecase, findRecentAppliedPreviews, notionClient } = buildUsecase(
        {
          completionText: JSON.stringify({
            slug: 'http-cache-expiration',
            description: '안전한 설명',
            body: '캐시 만료와 재검증을 정리했다.',
          }),
          appliedPreviews: [
            {
              payload: {
                path: 'src/content/posts/2026-08-19-http-cache-expiration.md',
              },
            },
          ],
        },
      );

      const { candidate } = await usecase.buildPublishCandidate({
        slackUserId: 'U1',
        pageId: 'page-12345678',
      });

      expect(candidate.status).toBe('ready');
      // 지목 경로에서는 원장을 읽을 이유도 없다.
      expect(findRecentAppliedPreviews.execute).not.toHaveBeenCalled();
      expect(notionClient.updatePageProperties).not.toHaveBeenCalled();
    });

    // 원장이 안 읽힌다고 그날 발행을 통째로 막으면 손해가 더 크다 — 차단 이력 조회와 같은 정책.
    it('발행 이력 조회가 실패해도 중복 검사만 건너뛰고 발행을 계속한다', async () => {
      const { usecase } = buildUsecase({
        completionText: JSON.stringify({
          slug: 'http-cache-expiration',
          description: '안전한 설명',
          body: '캐시 만료와 재검증을 정리했다.',
        }),
        appliedPreviewsError: new Error('원장 조회 실패'),
      });

      const { candidate } = await usecase.buildPublishCandidate({
        slackUserId: 'U1',
      });

      expect(candidate.status).toBe('ready');
    });
  });

  it('가장 오래된 초안 1건을 익명화해 GitHub 발행 preview를 만든다', async () => {
    const { usecase, createPreview, agentRunService, modelRouter } =
      buildUsecase();

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
    expect(agentRunService.execute).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'BLOG_PUBLISH' }),
    );
    expect(modelRouter.route).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'BLOG_PUBLISH' }),
    );
    expect(createPreview.execute).toHaveBeenCalledWith({
      slackUserId: 'U1',
      kind: PREVIEW_KIND.BLOG_GITHUB_PUBLISH,
      // autopilot T1_PREVIEW 와 같은 24시간. 1시간은 카드 유실로 이미 기각된 값이다.
      ttlMs: 86_400_000,
      previewText:
        '*GitHub 블로그 발행 미리보기*\n제목: 공유 DB 마이그레이션 회고\n경로: `src/content/posts/2026-08-19-shared-database-migration.md`\n요약: 공유 DB 마이그레이션의 정합성 교훈\nNotion: https://notion.so/page\n정리: 편집 완료 · 말투: 1/1문단 적용\n구조(원문→익명화→편집→최종): 글자 21→26→26→34 · 헤딩 1→1→1→1 · 인용 0→0→0→0 · 링크 0→0→0→0 · 코드 0→0→0→0\n코드 예시: 0개\n문체 지표: 문장 1개 · 평균 13자 · 어절 3개 · 절 1개 · 편차 0 · 짧은문장 100% · 최장 13자 · 구어 100% · 요체 100% · 종결체교대 0% · 물음 0% · 금지접속사 0회 · 줄표 0회 (40문장 미만이라 참고값)\n문단 1개 · 벽 0% · 같은크기 100% · 짧은문장 없는 문단 0개\n구성: 최장 절 13자\n\n아래 전문을 확인한 뒤 ✅ 적용 / ❌ 취소를 눌러주세요.',
      payload: {
        pageId: draft.pageId,
        path: 'src/content/posts/2026-08-19-shared-database-migration.md',
        content:
          '---\ntitle: "공유 DB 마이그레이션 회고"\ndescription: "공유 DB 마이그레이션의 정합성 교훈"\npubDatetime: 2026-08-19T10:00:00+09:00\ntags:\n  - "migration"\n---\n\n익명화된 본문 그렇더라고요.\n',
        title: draft.title,
        notionUrl: draft.url,
        tags: draft.tags,
        summary: '공유 DB 마이그레이션의 정합성 교훈',
        slackUserId: 'U1',
      },
    });
  });

  it('금지어 hit가 남으면 CreatePreview를 호출하지 않고 수정 안내를 반환한다', async () => {
    const { usecase, createPreview } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'shared-database-migration',
        description: '설명',
        body: '회사명 서비스의 내부 구조를 정리했다.',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('blocked');
    if (outcome.result.status === 'blocked') {
      expect(outcome.result.message).toContain(
        'Notion에서 직접 수정 후 재시도',
      );
      expect(outcome.result.message).toContain('회**');
    }
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 차단 메시지는 자연어 멘션 경로에서 채널에 그대로 게시된다. 탐지 원문을 실으면
  // 차단한 식별정보를 채널 전체에 다시 뿌리게 된다.
  it('차단 메시지에 탐지 원문과 주변 문맥을 싣지 않는다', async () => {
    const { usecase } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'shared-database-migration',
        description: '설명',
        body: '회사명 서비스의 내부 구조를 정리했다.',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('blocked');
    if (outcome.result.status === 'blocked') {
      expect(outcome.result.message).not.toContain('회사명');
      expect(outcome.result.message).not.toContain('내부 구조를 정리했다');
      // 원문은 실행 기록(agent_run)에만 남는다.
      expect(outcome.result.hits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            term: '회사명',
            excerpt: expect.any(String),
          }),
        ]),
      );
    }
  });

  // slug 은 공개 저장소의 커밋 경로·URL 로 굳으므로 본문이 안전해도 통과시키면 안 된다.
  it('본문이 안전해도 slug에 금지어가 남으면 preview 없이 차단한다', async () => {
    const { usecase, createPreview } = buildUsecase({
      forbiddenTerms: 'acme-corp',
      completionText: JSON.stringify({
        slug: 'acme-corp-migration',
        description: '식별 정보가 제거된 설명',
        body: '식별 정보가 제거된 기술 회고입니다.',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('blocked');
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: '설정 금지어',
      tags: ['서비스명'],
      forbiddenTerms: '회사명,서비스명',
      expectedHit: '서비스명',
    },
    {
      name: '사내 식별자 패턴',
      tags: ['mig_prep_cmc_current_credit'],
      forbiddenTerms: '회사명',
      expectedHit: 'mig_prep_cmc_current_credit',
    },
  ])(
    '본문이 안전해도 태그의 $name은 preview 없이 차단한다',
    async ({ tags, forbiddenTerms, expectedHit }) => {
      const { usecase, createPreview } = buildUsecase({
        drafts: [{ ...draft, tags }],
        forbiddenTerms,
        completionText: JSON.stringify({
          slug: 'safe-post',
          description: '안전한 설명',
          body: '식별 정보가 제거된 기술 회고입니다.',
        }),
      });

      const outcome = await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });

      expect(outcome.result).toEqual(
        expect.objectContaining({
          status: 'blocked',
          hits: expect.arrayContaining([
            expect.objectContaining({ term: expectedHit }),
          ]),
        }),
      );
      expect(createPreview.execute).not.toHaveBeenCalled();
    },
  );

  it('Notion 원제목에 금지어가 남아도 CreatePreview를 호출하지 않는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      drafts: [{ ...draft, title: '회사명 마이그레이션 회고' }],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('blocked');
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 발행 요약의 정본이 편집 단계로 옮겨졌다. Notion 요약은 발행물에 더 이상 들어가지 않으므로
  // 거기 남은 금지어는 공개되지 않는다 — 대신 편집이 내놓은 요약을 검사해야 한다.
  it('편집이 내놓은 요약에 금지어가 남으면 preview 없이 차단한다', async () => {
    const { usecase, createPreview } = buildUsecase({
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '회사명 시스템 마이그레이션 회고',
        body: '식별 정보가 제거된 기술 회고입니다.',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('blocked');
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it('Notion 요약에 금지어가 있어도 발행 요약은 편집 산출이라 새지 않는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      drafts: [{ ...draft, summary: '회사명 시스템 마이그레이션 회고' }],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
    const payload = createPreview.execute.mock.calls[0][0].payload as {
      summary: string;
      content: string;
    };
    expect(payload.summary).not.toContain('회사명');
    expect(payload.content).not.toContain('회사명');
  });

  it('편집이 발행 부적합으로 판정하면 Notion 초안을 보류로 옮기고 발행하지 않는다', async () => {
    const { usecase, notionClient, createPreview } = buildUsecase({
      editText: JSON.stringify({
        publishable: false,
        reason: '강의 필기를 옮겨 적은 수준이라 글쓴이의 판단이 없다.',
        title: '',
        slug: '',
        description: '',
        body: '',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result).toEqual({
      status: 'skipped',
      cause: 'hold',
      message: expect.stringContaining('보류로 옮겼습니다'),
    });
    // 보류 전환이 없으면 같은 초안이 매일 다시 뽑혀 뒤 초안이 영구히 발행되지 않는다.
    expect(notionClient.updatePageProperties).toHaveBeenCalledWith({
      pageId: draft.pageId,
      properties: { 상태: { select: { name: '보류' } } },
    });
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it('보류 전환은 발행일·태그를 건드리지 않는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      editText: JSON.stringify({
        publishable: false,
        reason: '요지를 정할 수 없다.',
        title: '',
        slug: '',
        description: '',
        body: '',
      }),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const properties = notionClient.updatePageProperties.mock.calls[0][0]
      .properties as Record<string, unknown>;
    expect(Object.keys(properties)).toEqual(['상태']);
  });

  it('응답하지 않은 발행 카드가 열려 있으면 모델을 부르지 않고 넘긴다', async () => {
    const { usecase, modelRouter, createPreview } = buildUsecase({
      openPreviews: [
        {
          id: 'preview-open',
          kind: 'BLOG_GITHUB_PUBLISH',
          payload: { pageId: draft.pageId },
        },
      ],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result).toEqual({
      status: 'skipped',
      cause: 'card-open',
      message: expect.stringContaining('아직 열려 있습니다'),
    });
    // 모델 호출 세 번이 그대로 낭비되는 것을 막는 게 이 분기의 목적이다.
    expect(modelRouter.route).not.toHaveBeenCalled();
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it('다른 종류의 열린 카드는 발행을 막지 않는다', async () => {
    const { usecase } = buildUsecase({
      openPreviews: [
        {
          id: 'preview-other',
          kind: 'PM_WRITE_BACK',
          payload: { pageId: draft.pageId },
        },
      ],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
  });

  // 외부 리뷰 지적 — "코드 한 글자도 바꾸지 마라" 를 프롬프트로만 두면 집행이 없다.
  it('편집이 코드블록을 바꾸면 발행하지 않고 실패로 끊는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: '설명입니다.\n\n```php\n$row = query("SELECT 1");\n```',
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        body: '설명입니다.\n\n```php\n$row = query("SELECT 2");\n```',
      }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toMatchObject({ blogErrorCode: 'BLOG_EDIT_CODE_CHANGED' });
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 개수까지 놓으면 익명화가 코드를 통째로 지워도 통과한다. 근거가 빠진 글이 나가고, 반대로
  // 없던 블록이 늘면 모델이 코드를 지어낸 것이다 — 둘 다 어느 계약에서도 익명화가 아니다.
  it('회사 계약이어도 익명화가 코드블록을 없애면 끊는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      markdown:
        '레거시에서 이렇게 조회했다. 이 문장은 60% 가드를 넘길 만큼 길게 둔다.\n\n```php\n$row = query("SELECT 1");\n```',
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: '레거시에서 이렇게 조회했다. 이 문장은 60% 가드를 넘길 만큼 길게 둔다.',
      }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toThrow('코드블록 개수가 원문과 다릅니다');
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 공개 자료 계약은 코드를 마스킹해 모델에 보내므로, 돌아온 본문에 없던 코드블록이 생겼다면
  // 모델이 자리표시자 자리에 코드를 지어낸 것이다. 이쪽은 내용까지 원문과 같아야 한다.
  it('공개 계약이면 익명화가 코드를 지어낼 때 내용 기준으로 끊는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      drafts: [{ ...draft, sourceType: '오늘의 공부' }],
      markdown:
        '공개 문서를 읽고 정리했다. 이 문장은 60% 가드를 넘길 만큼 길게 둔다.',
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: '공개 문서를 읽고 정리했다. 이 문장은 60% 가드를 넘길 만큼 길게 둔다.\n\n```php\n$row = query("INVENTED");\n```',
      }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toThrow('코드블록이 원문과 다릅니다');
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it('편집이 코드블록을 지우는 것은 허용한다 (추리기의 일부)', async () => {
    const { usecase } = buildUsecase({
      // 익명화는 코드를 그대로 둔다 — 원문에도 같은 코드블록이 있어야 실제 계약과 같다.
      markdown:
        '설명입니다. 이 문장은 충분히 길어야 60% 가드를 넘는다.\n\n```php\n$row = 1;\n```',
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: '설명입니다. 이 문장은 충분히 길어야 60% 가드를 넘는다.\n\n```php\n$row = 1;\n```',
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        body: '설명입니다. 이 문장은 충분히 길어야 60% 가드를 넘는다. 코드는 지웠어요.',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
  });

  // 외부 리뷰 지적 — 편집본만 보고 통과시키면 윤문이 줄인 최종본은 검사되지 않는다.
  it('윤문이 본문을 크게 줄이면 최종본 기준으로 끊는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: '가'.repeat(300),
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        body: '가'.repeat(300),
      }),
      // 윤문이 문단을 10자로 줄여 돌려주는 상황
      humanizeSuffix: undefined,
    });

    // humanize 목을 "크게 줄이는" 동작으로 갈아끼운다.
    const humanizer = stubOf<{ humanizer: { humanize: jest.Mock } }>(
      usecase,
    ).humanizer;
    humanizer.humanize = jest.fn(async () => ({ '0': '짧게 줄였어요.' }));

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toMatchObject({ blogErrorCode: 'BLOG_EDIT_TOO_SHORT' });
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 외부 리뷰 지적 — 이 메시지는 자연어 멘션 경로에서 채널로도 나간다. 원제목은 익명화 전 값이다.
  it('보류 메시지의 Notion 원제목과 모델 이유에서 금지어를 가린다', async () => {
    const { usecase } = buildUsecase({
      drafts: [{ ...draft, title: '회사명 마이그레이션 회고' }],
      editText: JSON.stringify({
        publishable: false,
        reason: '회사명 내부 문서를 옮겨 적은 수준이다.',
        title: '',
        slug: '',
        description: '',
        body: '',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'skipped') {
      throw new Error('skipped 가 아니다');
    }
    expect(outcome.result.message).not.toContain('회사명');
    expect(outcome.result.message).toContain('회**');
  });

  it('편집이 본문을 60% 미만으로 줄이면 발행하지 않고 실패로 끊는다', async () => {
    const longBody = '가'.repeat(400);
    const { usecase, createPreview } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: longBody,
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        body: '가'.repeat(100),
      }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toMatchObject({ blogErrorCode: 'BLOG_EDIT_TOO_SHORT' });
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 2026-10-23·25 저녁 발행이 55%·57% 과삭제로 이틀 연속 끊겼다. 한 번은 비율을 알려 주고 다시 맡긴다.
  it('편집이 과삭제하면 직전 비율을 알려 주고 한 번 다시 맡겨, 두 번째가 충분하면 발행한다', async () => {
    const editResponse = (body: string): string =>
      JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        body,
      });
    const { usecase, modelRouter, createPreview } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: '가'.repeat(400),
      }),
    });
    const editPrompts: string[] = [];
    let editCallCount = 0;
    modelRouter.route.mockImplementation(async (input) => {
      if (!String(input.request.systemPrompt).includes('블로그의 편집자')) {
        return {
          text: JSON.stringify({
            slug: 'safe-post',
            description: '설명',
            body: '가'.repeat(400),
          }),
          modelUsed: 'codex-cli',
        } as never;
      }
      editPrompts.push(String(input.request.prompt));
      editCallCount += 1;
      return {
        text: editResponse('가'.repeat(editCallCount === 1 ? 220 : 300)),
        modelUsed: 'codex-cli',
      } as never;
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
    expect(createPreview.execute).toHaveBeenCalled();
    expect(editPrompts).toHaveLength(2);
    expect(editPrompts[0]).not.toContain('[재요청]');
    expect(editPrompts[1]).toContain('원문의 55% 로 줄어');
  });

  it('편집이 제목을 바꾸면 카드에 초안 제목도 함께 보여준다', async () => {
    const { usecase } = buildUsecase({
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '공유 DB는 왜 조용히 어긋나는가',
        slug: 'shared-database-drift',
        description: '공유 DB 마이그레이션의 정합성 교훈',
        body: '# 공유 DB는 왜 조용히 어긋나는가\n\n익명화된 본문',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'preview') {
      throw new Error('preview 가 아니다');
    }
    expect(outcome.result.previewText).toContain(
      '제목: 공유 DB는 왜 조용히 어긋나는가',
    );
    expect(outcome.result.previewText).toContain(
      '(초안 제목: 공유 DB 마이그레이션 회고)',
    );
    expect(outcome.result.path).toContain('shared-database-drift');
  });

  // 리뷰 지적 — 최종 금지어 검사는 편집 제목만 본다. 편집이 안전한 제목으로 바꾸면
  // 원제목의 금지어가 이 줄로만 새어 나간다.
  it('카드에 실리는 초안 원제목도 금지어를 가린다', async () => {
    const { usecase } = buildUsecase({
      drafts: [{ ...draft, title: '회사명 마이그레이션 회고' }],
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '공유 DB는 왜 조용히 어긋나는가',
        slug: 'shared-database-drift',
        description: '공유 DB 마이그레이션의 정합성 교훈',
        body: '# 공유 DB는 왜 조용히 어긋나는가\n\n익명화된 본문',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'preview') {
      throw new Error('preview 가 아니다');
    }
    expect(outcome.result.previewText).toContain(
      '(초안 제목: 회** 마이그레이션 회고)',
    );
    expect(outcome.result.previewText).not.toContain('회사명');
  });

  // 리뷰 지적 — 집합 비교는 [X, Y] → [X, X] 를 통과시킨다(Y 가 X 로 치환됨).
  it('코드블록이 다른 블록 내용으로 치환되거나 복제되면 끊는다', async () => {
    const first = '```php\n$a = 1;\n```';
    const second = '```php\n$b = 2;\n```';
    const { usecase, createPreview } = buildUsecase({
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body: `설명입니다.\n\n${first}\n\n중간 문단입니다.\n\n${second}`,
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        // 둘째 블록이 첫째 블록 내용으로 바뀌었다 — 집합으로 보면 통과한다.
        body: `설명입니다.\n\n${first}\n\n중간 문단입니다.\n\n${first}`,
      }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toMatchObject({ blogErrorCode: 'BLOG_EDIT_CODE_CHANGED' });
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // `42/43` 만 적혀 있으면 승인자도 사후 조사도 그 하나가 왜 빠졌는지 알 수 없다.
  it('건너뛴 문단이 있으면 카드에 사유를 적는다', async () => {
    const { usecase } = buildUsecase({
      editText: JSON.stringify({
        publishable: true,
        reason: '요지는 분명하다.',
        title: '안전한 제목',
        slug: 'safe-post',
        description: '설명',
        body: '# 제목\n\n첫 문단입니다.\n\n둘째 문단입니다.',
      }),
      humanizeSkipKeys: ['0'],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'preview') {
      throw new Error('preview 가 아니다');
    }
    expect(outcome.result.previewText).toContain(
      '말투: 1/2문단 적용 (건너뜀: 원문 그대로 1)',
    );
  });

  // 전 문단이 빠지면 `changedParagraphs === 0` 분기로 빠지는데, 거기서 사유를 버리면
  // **가장 심한 경우에 계측이 사라진다**. 모델이 빈 값만 돌려준 것과 호출이 실패한 것은
  // 원인이 다른데 둘 다 「원문 그대로 — 윤문 실패」로 찍히면 이 계측을 넣은 이유가 없다.
  it('전 문단이 빈 값이면 적용 안 됨에도 사유를 적는다', async () => {
    const { usecase } = buildUsecase({ humanizeAllEmpty: true });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'preview') {
      throw new Error('preview 가 아니다');
    }
    expect(outcome.result.previewText).toContain(
      '말투: 적용 안 됨 (건너뜀: 빈 값 1)',
    );
    expect(outcome.result.previewText).not.toContain('원문 그대로 — 윤문 실패');
  });

  it('윤문이 먹지 않으면 카드에 그 사실을 적는다', async () => {
    const { usecase } = buildUsecase({ humanizeSuffix: null });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'preview') {
      throw new Error('preview 가 아니다');
    }
    expect(outcome.result.previewText).toContain('말투: 적용 안 됨');
  });

  it('본문 코드블록은 윤문에 넘기지 않고 그대로 발행한다', async () => {
    const body = [
      '# 회고',
      '',
      '레거시에서 이렇게 조회했다.',
      '',
      '```php',
      '$row = query("SELECT 1");',
      '```',
    ].join('\n');
    const { usecase, humanizer } = buildUsecase({
      markdown: body,
      completionText: JSON.stringify({
        slug: 'safe-post',
        description: '설명',
        body,
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    if (outcome.result.status !== 'preview') {
      throw new Error('preview 가 아니다');
    }
    const passedToHumanizer = Object.values(
      humanizer.humanize.mock.calls[0][0],
    ).join('\n');
    expect(passedToHumanizer).not.toContain('SELECT 1');
    expect(outcome.result.content).toContain('$row = query("SELECT 1");');
  });

  it('BLOG_MASK_FORBIDDEN_TERMS가 비어 있으면 다른 외부 호출 전에 실패한다', async () => {
    const { usecase, notionClient, modelRouter, createPreview } = buildUsecase({
      forbiddenTerms: ' , ',
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toThrow('BLOG_MASK_FORBIDDEN_TERMS');
    expect(notionClient.queryDraftPages).not.toHaveBeenCalled();
    expect(modelRouter.route).not.toHaveBeenCalled();
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it('초안이 0건이면 정상 종료 메시지를 반환하고 모델과 preview를 호출하지 않는다', async () => {
    const { usecase, modelRouter, createPreview } = buildUsecase({
      drafts: [],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result).toEqual({
      status: 'empty',
      message: '발행할 초안이 없습니다.',
    });
    expect(modelRouter.route).not.toHaveBeenCalled();
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  it('제목 일부와 맞는 초안이 없으면 현재 초안 제목을 안내한다', async () => {
    const { usecase } = buildUsecase();

    await expect(
      usecase.execute({ titleQuery: '없는 제목', slackUserId: 'U1' }),
    ).rejects.toThrow('공유 DB 마이그레이션 회고');
  });

  it('제목을 지정하지 않으면 응답 순서와 무관하게 가장 오래된 초안 1건을 선택한다', async () => {
    const newerDraft = {
      ...draft,
      pageId: 'page-newer',
      title: '새 초안',
      createdTime: '2026-08-15T16:00:00.000Z',
    };
    const olderDraft = {
      ...draft,
      pageId: 'page-older',
      title: '오래된 초안',
      createdTime: '2026-08-13T16:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [newerDraft, olderDraft],
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith('page-older');
    expect(outcome.result).toEqual(
      expect.objectContaining({ status: 'preview' }),
    );
  });

  // 기존 큐(회사 PR 회고 다수)는 하루 1건씩만 나간다. 오늘의 공부 초안을 뒤에 붙이면
  // 오늘 만든 글이 2주 뒤에 발행돼 기술 내용이 낡는다.
  it('오늘의 공부 초안은 더 오래된 초안보다 먼저 집는다', async () => {
    const oldPrDraft = {
      ...draft,
      pageId: 'page-old-pr',
      title: '오래된 PR 회고',
      sourceType: 'PR',
      // 고정 시각(2026-08-19)에서 9일 전. 굶음 기준(14일)을 넘기지 않는다 — 넘기면 이 테스트가
      // 재려는 것이 새치기인지 굶음 통행권인지 갈리지 않는다.
      createdTime: '2026-08-10T16:00:00.000Z',
    };
    const todayStudyDraft = {
      ...draft,
      pageId: 'page-study-today',
      title: '오늘의 공부 딥다이브',
      sourceType: '오늘의 공부',
      createdTime: '2026-08-20T02:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [oldPrDraft, todayStudyDraft],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(
      'page-study-today',
    );
  });

  // 위 새치기가 고정이면 뒤에 선 출처는 영원히 발행되지 않는다 — 오늘의 공부 초안이 매일 1건씩
  // 들어오고 발행은 하루 1건이라, 2026-08~09 발행본 11편이 전부 오늘의 공부였고 그 사이 큐의
  // 회고 초안은 한 건도 나가지 못했다. 굶은 쪽에 통행권을 준다.
  //
  // 날짜를 상대값으로 만든다. 하드코딩하면 시간이 지나면서 둘 다 굶어 이 테스트가 재려는
  // "한쪽만 굶은" 상태를 재현하지 못한다.
  const daysAgo = (days: number): string =>
    new Date(Date.now() - days * 24 * 60 * 60 * 1_000).toISOString();

  it('2주 넘게 밀린 회고 초안은 오늘 만든 오늘의 공부보다 먼저 집는다', async () => {
    const starvedPrDraft = {
      ...draft,
      pageId: 'page-starved-pr',
      title: '2주 넘게 밀린 PR 회고',
      sourceType: 'PR',
      createdTime: daysAgo(20),
    };
    const todayStudyDraft = {
      ...draft,
      pageId: 'page-study-today',
      title: '오늘의 공부 딥다이브',
      sourceType: '오늘의 공부',
      createdTime: daysAgo(0),
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [todayStudyDraft, starvedPrDraft],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(
      'page-starved-pr',
    );
  });

  // 통행권이 14일치만 풀고 다시 막히지 않는지 본다. 회고가 나가는 동안 쌓인 오늘의 공부도
  // 14일을 넘기면 같은 굶음 그룹에 들어오는데, 그 안에서 출처 우선순위를 다시 적용하면
  // 남은 회고가 또 뒤로 밀린다(리뷰 지적). 굶은 것끼리는 오래된 순이어야 한다.
  it('둘 다 밀렸으면 출처를 보지 않고 오래된 초안을 먼저 집는다', async () => {
    const olderPrDraft = {
      ...draft,
      pageId: 'page-older-pr',
      title: '가장 오래 밀린 PR 회고',
      sourceType: 'PR',
      createdTime: daysAgo(40),
    };
    const starvedStudyDraft = {
      ...draft,
      pageId: 'page-starved-study',
      title: '밀린 오늘의 공부',
      sourceType: '오늘의 공부',
      createdTime: daysAgo(20),
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [starvedStudyDraft, olderPrDraft],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith('page-older-pr');
  });

  // 통행권이 새치기를 대체하면 안 된다. 굶은 초안이 없을 때는 기존대로 오늘의 공부가 먼저다
  // — 이 축이 없으면 위 테스트만 보고 우선순위를 통째로 뒤집어도 초록이 뜬다.
  it('둘 다 밀리지 않았으면 오늘의 공부가 먼저다', async () => {
    const recentPrDraft = {
      ...draft,
      pageId: 'page-recent-pr',
      title: '최근 PR 회고',
      sourceType: 'PR',
      createdTime: daysAgo(3),
    };
    const todayStudyDraft = {
      ...draft,
      pageId: 'page-study-today',
      title: '오늘의 공부 딥다이브',
      sourceType: '오늘의 공부',
      createdTime: daysAgo(0),
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [recentPrDraft, todayStudyDraft],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(
      'page-study-today',
    );
  });

  // 편집이 고른 분류가 발행본 frontmatter 까지 실제로 전달되는지 본다. 파서와 frontmatter
  // 생성기는 각각 덮여 있지만, 그 사이 배선이 끊기면 두 테스트 모두 통과하면서 분류만 조용히
  // 빠진다 — 프롬프트에만 필드를 넣고 출력 스키마를 빠뜨렸을 때 실제로 그렇게 됐다.
  it('편집이 고른 분류를 발행본 frontmatter 에 싣는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      editText: JSON.stringify({
        publishable: true,
        reason: '요지가 분명하다.',
        title: '공유 DB 정합성',
        slug: 'shared-db-consistency',
        category: 'infra',
        description: '공유 DB 전환에서 배운 점.',
        body: '## 문제\n\n익명화된 본문을 정리한 결과입니다. 60% 가드를 넘길 만큼 길게 둔다.',
      }),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const payload = createPreview.execute.mock.calls[0][0].payload as {
      content: string;
    };
    expect(payload.content).toContain('\ncategory: infra\n');
  });

  it.each(['오늘의 공부', '웹'])(
    '%s 초안은 편집이 고른 주제 분류 대신 review 로 싣는다',
    async (sourceType) => {
      const { usecase, createPreview } = buildUsecase({
        drafts: [{ ...draft, sourceType }],
        editText: JSON.stringify({
          publishable: true,
          reason: '요지가 분명하다.',
          title: '공유 DB 정합성',
          slug: 'shared-db-consistency',
          category: 'backend',
          description: '공유 DB 전환에서 배운 점.',
          body: '## 문제\n\n익명화된 본문을 정리한 결과입니다. 60% 가드를 넘길 만큼 길게 둔다.',
        }),
      });

      await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

      const payload = createPreview.execute.mock.calls[0][0].payload as {
        content: string;
      };
      expect(payload.content).toContain('\ncategory: review\n');
    },
  );

  it('직접 작업한 초안에 편집이 review 를 고르면 분류 줄을 빼고 발행한다', async () => {
    const { usecase, createPreview } = buildUsecase({
      drafts: [{ ...draft, sourceType: 'PR' }],
      editText: JSON.stringify({
        publishable: true,
        reason: '요지가 분명하다.',
        title: '공유 DB 정합성',
        slug: 'shared-db-consistency',
        category: 'review',
        description: '공유 DB 전환에서 배운 점.',
        body: '## 문제\n\n익명화된 본문을 정리한 결과입니다. 60% 가드를 넘길 만큼 길게 둔다.',
      }),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const payload = createPreview.execute.mock.calls[0][0].payload as {
      content: string;
    };
    expect(payload.content).not.toContain('category:');
  });

  it('편집이 모르는 분류를 내면 frontmatter 에서 분류 줄을 빼고 발행한다', async () => {
    const { usecase, createPreview } = buildUsecase({
      editText: JSON.stringify({
        publishable: true,
        reason: '요지가 분명하다.',
        title: '공유 DB 정합성',
        slug: 'shared-db-consistency',
        category: 'devops',
        description: '공유 DB 전환에서 배운 점.',
        body: '## 문제\n\n익명화된 본문을 정리한 결과입니다. 60% 가드를 넘길 만큼 길게 둔다.',
      }),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const payload = createPreview.execute.mock.calls[0][0].payload as {
      content: string;
    };
    expect(payload.content).not.toContain('category:');
  });

  // 익명화 계약이 출처별로 갈린다. 여기서 배선이 끊기면 프롬프트만 새로 쓰고 실제
  // 발행 경로는 그대로인 상태가 되는데, 산출물만 봐서는 구분되지 않는다.
  it('오늘의 공부 초안은 공개 프로젝트 익명화 계약으로 부른다', async () => {
    const studyDraft = { ...draft, sourceType: '오늘의 공부' };
    const { usecase, modelRouter } = buildUsecase({ drafts: [studyDraft] });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const anonymizeCall = modelRouter.route.mock.calls.find(
      ([input]) =>
        !String(input.request.systemPrompt).includes('블로그의 편집자'),
    );
    expect(anonymizeCall?.[0].request.systemPrompt).toBe(
      BLOG_ANONYMIZE_PUBLIC_PROJECT_SYSTEM_PROMPT,
    );
  });

  it('회사 PR 회고 초안은 기존 익명화 계약을 그대로 쓴다', async () => {
    const { usecase, modelRouter } = buildUsecase({
      drafts: [{ ...draft, sourceType: 'PR' }],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const anonymizeCall = modelRouter.route.mock.calls.find(
      ([input]) =>
        !String(input.request.systemPrompt).includes('블로그의 편집자'),
    );
    expect(anonymizeCall?.[0].request.systemPrompt).toBe(
      BLOG_ANONYMIZE_SYSTEM_PROMPT,
    );
  });

  it('오늘의 공부 초안이 여러 건이면 그 안에서는 오래된 것부터 집는다', async () => {
    const yesterdayStudy = {
      ...draft,
      pageId: 'page-study-yesterday',
      sourceType: '오늘의 공부',
      createdTime: '2026-08-19T02:00:00.000Z',
    };
    const todayStudy = {
      ...draft,
      pageId: 'page-study-today',
      sourceType: '오늘의 공부',
      createdTime: '2026-08-20T02:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [todayStudy, yesterdayStudy],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(
      'page-study-yesterday',
    );
  });

  it('failure replay pageId가 있으면 목록이 바뀌어도 최초 선택 초안을 재실행한다', async () => {
    const newlyOlderDraft = {
      ...draft,
      pageId: 'page-newly-older',
      title: '나중에 추가된 더 오래된 초안',
      createdTime: '2026-08-12T16:00:00.000Z',
    };
    const originalDraft = {
      ...draft,
      pageId: 'page-original',
      title: '최초 실행 초안',
    };
    const { usecase, notionClient, updateInputSnapshot } = buildUsecase({
      drafts: [newlyOlderDraft, originalDraft],
    });

    await usecase.execute({
      titleQuery: '',
      pageId: 'page-original',
      slackUserId: 'U1',
    });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith('page-original');
    expect(updateInputSnapshot).toHaveBeenCalledWith({
      slackUserId: 'U1',
      pageId: 'page-original',
    });
  });

  it('지목한 발행 날짜를 교체 스냅샷에도 남긴다 — /retry-run 이 여기서 읽는다', async () => {
    const { usecase, updateInputSnapshot } = buildUsecase({ drafts: [draft] });

    await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
      publishedAt: '2026-08-15T00:00:00.000Z',
    });

    expect(updateInputSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ publishedAt: '2026-08-15T00:00:00.000Z' }),
    );
  });

  it('지목한 날짜가 발행 경로와 프론트매터에 실제로 박힌다', async () => {
    // 시계는 2026-08-19 로 고정돼 있다. 지목이 그 값을 이겨야 결번이 채워진다.
    const { usecase, createPreview } = buildUsecase({ drafts: [draft] });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
      publishedAt: '2026-08-15T00:00:00.000Z',
    });

    expect(outcome.result).toEqual(
      expect.objectContaining({
        path: expect.stringContaining('src/content/posts/2026-08-15-'),
      }),
    );
    expect(createPreview.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          path: expect.stringContaining('src/content/posts/2026-08-15-'),
          content: expect.stringContaining('pubDatetime: 2026-08-15'),
        }),
      }),
    );
  });

  it('같은 제목 일부에 매칭된 초안이 여럿이면 가장 오래된 페이지를 선택한다', async () => {
    const newerDraft = {
      ...draft,
      pageId: 'page-newer-match',
      title: '결제 마이그레이션 회고 2',
      createdTime: '2026-08-15T16:00:00.000Z',
    };
    const olderDraft = {
      ...draft,
      pageId: 'page-older-match',
      title: '결제 마이그레이션 회고 1',
      createdTime: '2026-08-13T16:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [newerDraft, olderDraft],
    });

    await usecase.execute({ titleQuery: '마이그레이션', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(
      'page-older-match',
    );
  });

  it('본문이 비어 있으면 모델과 preview를 호출하지 않는다', async () => {
    const { usecase, modelRouter, createPreview } = buildUsecase({
      markdown: '  ',
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toThrow('본문이 비어');
    expect(modelRouter.route).not.toHaveBeenCalled();
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // 실제 실패 케이스 (run#864). 개발 블로그 본문에는 코드 블록이 거의 항상 들어가는데,
  // 기존 mock 본문에는 코드펜스가 없어 3,000건 초록불에도 첫 실제 실행이 파싱에서 죽었다.
  it('익명화 본문에 마크다운 코드펜스가 있어도 발행 preview를 만든다', async () => {
    const { usecase, createPreview } = buildUsecase({
      markdown:
        '# 회고\n\n```php\n$row = query("SELECT 1");\n```\n\n## 교훈\n원장을 먼저 남긴다.',
      completionText: JSON.stringify({
        slug: 'shared-database-migration',
        description: '공유 DB 마이그레이션의 정합성 교훈',
        body: '# 회고\n\n```php\n$row = query("SELECT 1");\n```\n\n## 교훈\n원장을 먼저 남긴다.',
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
    expect(createPreview.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          content: expect.stringContaining('```php'),
        }),
      }),
    );
  });

  it('익명화 파싱이 실패하면 cause 에 모델 raw 응답 앞부분을 남긴다', async () => {
    const { usecase } = buildUsecase({
      completionText: '죄송합니다. JSON 을 만들 수 없습니다.',
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toMatchObject({
      blogErrorCode: 'BLOG_ANONYMIZE_PARSE_FAILED',
      cause: expect.objectContaining({
        message: expect.stringContaining('raw=죄송합니다.'),
      }),
    });
  });

  // 외부 리뷰 지적 — cause 는 실패 로그로 나간다. 익명화가 깨진 응답에는 원문이 남을 수 있다.
  it('파싱 실패 로그에 실리는 모델 응답에서도 금지어를 가린다', async () => {
    const { usecase } = buildUsecase({
      completionText: '회사명 시스템 정리 중 오류가 났습니다.',
    });

    try {
      await usecase.execute({ titleQuery: '', slackUserId: 'U1' });
      throw new Error('여기 도달하면 안 된다');
    } catch (error: unknown) {
      const cause = (error as { cause?: Error }).cause;
      expect(cause?.message).toContain('raw=');
      expect(cause?.message).not.toContain('회사명');
    }
  });

  it('모델 JSON이 slug, description, body 계약을 지키지 않으면 preview를 만들지 않는다', async () => {
    const { usecase, createPreview } = buildUsecase({
      completionText: JSON.stringify({ slug: 'post', description: '설명' }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toMatchObject({ blogErrorCode: 'BLOG_ANONYMIZE_PARSE_FAILED' });
    expect(createPreview.execute).not.toHaveBeenCalled();
  });

  // autopilot 이 이 판정으로 skip 여부를 정한다. mock 이 아니라 실제 ConfigService 경로로 확인한다 —
  // 잘못되면 설정 없는 환경에서 매일 FAILED AgentRun 이 쌓이거나, 반대로 조용히 안 돈다.
  it('속성명 env 가 없으면 기본값 상태/초안 으로 Notion 을 조회한다', async () => {
    const { usecase, notionClient } = buildUsecase({
      omitKeys: ['BLOG_NOTION_PROP_STATUS', 'BLOG_NOTION_STATUS_DRAFT_VALUE'],
    });

    await usecase.buildPublishCandidate({ slackUserId: 'U1' });

    expect(notionClient.queryDraftPages).toHaveBeenCalledWith(
      expect.objectContaining({
        statusPropertyName: '상태',
        statusValue: '초안',
      }),
    );
  });

  describe('isPublishConfigured', () => {
    it('필수 설정이 모두 있으면 true 를 반환한다', () => {
      const { usecase } = buildUsecase();

      expect(usecase.isPublishConfigured()).toBe(true);
    });

    // 실제 .env 에 BLOG_NOTION_PROP_STATUS 가 없어 저녁 task 가 조용히 건너뛴 적이 있다.
    // 기존 발행 경로는 DEFAULT_BLOG_PROP 으로 동작하므로 여기서만 필수로 요구하면 안 된다.
    it('노션 속성명·초안 상태값 env 가 없어도 기본값으로 동작한다', () => {
      const { usecase } = buildUsecase({
        omitKeys: ['BLOG_NOTION_PROP_STATUS', 'BLOG_NOTION_STATUS_DRAFT_VALUE'],
      });

      expect(usecase.isPublishConfigured()).toBe(true);
    });

    it('금지어 목록이 비어 있으면 false 를 반환한다 (.env.example 기본값)', () => {
      const { usecase } = buildUsecase({ forbiddenTerms: '' });

      expect(usecase.isPublishConfigured()).toBe(false);
    });
  });
});

describe('단계 경계 계측', () => {
  // 인용·헤딩이 통째로 사라져도 글자 수 가드는 통과한다. 그 손실이 어느 단계에서 났는지
  // 승인 카드와 원장 어디에도 남지 않아, 사후에 유도로만 좁힐 수 있었다.
  const 원문 = [
    '# 캐시 흐름',
    '',
    '> 인용 첫 줄',
    '> 인용 둘째 줄',
    '',
    '자세한 내용은 https://developer.mozilla.org 를 봤습니다.',
    '',
    '## 정리',
    '',
    '읽어보니 정리가 되었습니다.',
  ].join('\n');
  // 편집이 인용 한 줄과 헤딩 하나를 지운 판. **두 줄 다 지우지는 않는다** — 전부 소실은
  // `assertQuotesNotWiped` 가 끊으므로 계측 표시를 보는 예시로 쓸 수 없다.
  const 편집본 = [
    '# 캐시 흐름',
    '',
    '> 인용 첫 줄',
    '',
    '자세한 내용은 https://developer.mozilla.org 를 봤습니다.',
    '',
    '읽어보니 정리가 되었습니다.',
  ].join('\n');

  const buildForStages = () =>
    buildUsecase({
      markdown: 원문,
      completionText: JSON.stringify({
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body: 원문,
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '발행 가능',
        title: draft.title,
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body: 편집본,
      }),
    });

  it('승인 카드에 단계별 구조 수치를 한 줄로 적는다', async () => {
    const { usecase, createPreview } = buildForStages();

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const previewText = createPreview.execute.mock.calls[0][0]
      .previewText as string;
    const 구조줄 = previewText
      .split('\n')
      .find((line) => line.startsWith('구조('));
    expect(구조줄).toBeDefined();
    expect(구조줄).toContain('구조(원문→익명화→편집→최종)');
    // 편집 단계에서 인용 2줄이 사라진 것이 그대로 읽혀야 한다.
    expect(구조줄).toContain('인용 2→2→1→1');
    expect(구조줄).toContain('헤딩 2→2→1→1');
  });

  it('원장 output 에 단계별 수치를 남긴다 (본문은 담지 않는다)', async () => {
    const { usecase, runOutputs } = buildForStages();

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    const stages = (runOutputs[0] as { stages: Array<Record<string, unknown>> })
      .stages;
    expect(stages.map((stage) => stage.stage)).toEqual([
      '원문',
      '익명화',
      '편집',
      '최종',
    ]);
    expect(stages.map((stage) => stage.quotes)).toEqual([2, 2, 1, 1]);
    // 숫자만 담는다 — 단계별 본문을 담으면 원장이 같은 글 네 벌로 부푼다.
    for (const stage of stages) {
      expect(Object.keys(stage).sort()).toEqual([
        'chars',
        'codeBlocks',
        'headings',
        'links',
        'quotes',
        'stage',
      ]);
    }
  });

  // 과삭제로 끊긴 회차야말로 무엇이 사라졌는지 알아야 하는 회차다(실측 통과율 1/4).
  // 이 경로는 예외로 끊겨 원장에 `output: { error }` 만 남으므로, 수치는 메시지에 실린다.
  it('과삭제로 끊긴 회차는 실패 메시지에 편집 단계까지의 수치를 싣는다', async () => {
    const 긴원문 = ['# 제목', '', '> 인용', '', '가'.repeat(400)].join('\n');
    const { usecase } = buildUsecase({
      markdown: 긴원문,
      completionText: JSON.stringify({
        slug: 'over-trim',
        description: '과삭제 사례',
        body: 긴원문,
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '발행 가능',
        title: draft.title,
        slug: 'over-trim',
        description: '과삭제 사례',
        body: '# 제목\n\n가',
      }),
    });

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toThrow(
      // 인용 1줄이 편집에서 사라진 것까지 실패 기록에 남는다 — 글자 수 두 개만으로는
      // 무엇을 잃었는지 알 수 없었다.
      /미만으로 줄었습니다 \(\d+자 → \d+자\)\. 구조\(원문→익명화→편집\): .*인용 1→1→0/,
    );
  });
});

// 금지어 차단은 과삭제와 성질이 다르다 — 사람이 Notion 을 고치기 전까지 매일 같은 결과를 낸다.
// 발행 슬롯이 하루 1회라 그 한 건이 뒤에 쌓인 초안 전부를 무기한 막는다(실측 큐 20건).
describe('차단된 초안 큐 막힘', () => {
  const 막힌초안 = {
    ...draft,
    pageId: 'page-blocked',
    title: '차단된 회고',
    createdTime: '2026-08-01T00:00:00.000Z',
  };
  const 다음초안 = {
    ...draft,
    pageId: 'page-next',
    title: '다음 회고',
    createdTime: '2026-08-10T00:00:00.000Z',
  };
  // 목의 시각은 spec 의 고정 시각(2026-08-19T01:00:00Z)을 기준으로 며칠 전인지로 준다.
  const 며칠전 = (days: number): Date =>
    new Date(Date.now() - days * 24 * 60 * 60 * 1_000);

  // 원장이 돌려주는 형태 그대로 — 차단은 예외가 아니라 정상 종료라 SUCCEEDED 로 남는다.
  const 차단회차 = (
    pageId: string,
    daysAgo: number,
  ): SucceededAgentRunSnapshot => ({
    id: 1,
    output: { status: 'blocked', message: '금지어가 남았습니다.' },
    inputSnapshot: { pageId },
    endedAt: 며칠전(daysAgo),
  });

  // 예외로 끝난 회차. errorCode 가 후순위 판정의 유일한 근거다 — 기본값은 초안 내용 탓인 코드.
  const 실패회차 = (
    pageId: string,
    daysAgo: number,
    errorCode: string = BlogErrorCode.EDIT_CODE_CHANGED,
  ): FailedAgentRunSnapshot => ({
    id: 2,
    inputSnapshot: { pageId },
    output: { error: '실패했습니다.', errorCode },
    endedAt: 며칠전(daysAgo),
  });

  it('최근 차단된 초안은 뒤로 미루고 다음 초안을 집는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      recentRuns: [차단회차(막힌초안.pageId, 0)],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    // 오래된 순이라면 막힌초안(8/1)이 먼저다. 차단 이력이 그 순서를 뒤집어야 한다.
    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(다음초안.pageId);
  });

  // 예외로 끝난 회차는 원장에 FAILED 로 남아 성공 조회에 잡히지 않는다. 코드 변형·과삭제처럼
  // 그 초안이 있는 한 매번 같은 결과를 내는 실패가 있고, 굶은 초안 우선 규칙과 겹치면 그 한 건이
  // 매일 큐 맨 앞을 차지한다 — 2026-09-07 에 초안 32건이 그렇게 멈췄다.
  it('최근 실패한 초안도 뒤로 미루고 다음 초안을 집는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      failedRuns: [실패회차(막힌초안.pageId, 0)],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(다음초안.pageId);
  });

  // 쿼터 소진·타임아웃은 초안 잘못이 아니라 그 시각의 사정이다. 그 초안을 뒤로 밀면 잘못 없는
  // 글이 우선권을 잃는다 — 원장 실측(8주 전 에이전트)에서 실패의 72%가 그 부류였다.
  it('모델 쿼터 소진으로 끊긴 회차는 그 초안을 미루지 않는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      failedRuns: [
        실패회차(막힌초안.pageId, 0, 'MODEL_ROUTER_COMPLETION_FAILED'),
      ],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    // 후순위가 걸리지 않으므로 원래 순서(오래된 것 먼저)대로 막힌초안이 다시 나간다.
    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
  });

  // errorCode 저장을 넣기 전 회차에는 그 키가 없다. 원인을 모르는 실패를 초안 탓으로 세면
  // 조회 창이 곧 순환의 임계다 — 막힌 초안이 큐에 밀려 창 기간 동안 시도되지 않으면 등급이
  // 사라져 정상 초안 앞으로 복귀한다. 실측 큐가 30건대라 창은 그보다 훨씬 커야 한다(리뷰 지적).
  it('막힘 이력을 큐 규모 밖(1년)까지 훑는다', async () => {
    const { usecase, agentRunService } = buildUsecase({
      drafts: [막힌초안, 다음초안],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(agentRunService.findRecentFailedRuns).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: 'BLOG_PUBLISH',
        sinceDays: 365,
      }),
    );
  });

  // 조회가 상한에 닿으면 오래된 기록이 잘려 후순위가 조용히 풀린다 — 예외도 빈 결과도 나지
  // 않는 자리라 로그가 유일한 신호다.
  it('조회가 상한에 닿으면 경고를 남긴다', async () => {
    const warning = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { usecase } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      failedRuns: Array.from({ length: 500 }, (_unused, index) => ({
        id: index,
        inputSnapshot: { pageId: `page-${index}` },
        output: { error: '실패', errorCode: BlogErrorCode.EDIT_CODE_CHANGED },
        endedAt: 며칠전(1),
      })),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('실패 이력 조회가 상한(500건)에 닿았습니다'),
    );
    warning.mockRestore();
  });

  // 인프라 실패까지 벌점이 되므로 관대한 쪽(벌점 없음)으로 떨어뜨린다.
  it('원인(errorCode)이 없는 실패는 미루지 않는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      failedRuns: [
        {
          id: 3,
          inputSnapshot: { pageId: 막힌초안.pageId },
          output: { error: '모델 호출 실패 (CHATGPT, 3s 소요)' },
          endedAt: 며칠전(0),
        },
      ],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
  });

  // 고정 창(옛 3일)이던 판의 결함을 그대로 재현한 대조군이다.
  //
  // A·B·C 는 각각 4번 막혔고 마지막 실패가 5·4·3일 전이다. **고정 3일 창에서는 셋 다 창을
  // 벗어나** 후순위가 풀리고, 정상 초안보다 오래됐으므로 셋이 슬롯을 돌려 쓴다(A→B→C→A…).
  // 막힌 횟수로 미루면 4회는 8일이라 셋 다 아직 후순위여서 정상 초안이 앞선다.
  it('되풀이 실패한 초안이 여러 건이어도 정상 초안을 앞세운다', async () => {
    const 실패A = {
      ...draft,
      pageId: 'page-a',
      createdTime: '2026-07-01T00:00:00.000Z',
    };
    const 실패B = {
      ...draft,
      pageId: 'page-b',
      createdTime: '2026-07-02T00:00:00.000Z',
    };
    const 실패C = {
      ...draft,
      pageId: 'page-c',
      createdTime: '2026-07-03T00:00:00.000Z',
    };
    const 정상 = {
      ...draft,
      pageId: 'page-ok',
      createdTime: '2026-07-10T00:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [실패A, 실패B, 실패C, 정상],
      failedRuns: [
        실패회차(실패A.pageId, 8),
        실패회차(실패A.pageId, 7),
        실패회차(실패A.pageId, 6),
        실패회차(실패A.pageId, 5),
        실패회차(실패B.pageId, 7),
        실패회차(실패B.pageId, 6),
        실패회차(실패B.pageId, 5),
        실패회차(실패B.pageId, 4),
        실패회차(실패C.pageId, 6),
        실패회차(실패C.pageId, 5),
        실패회차(실패C.pageId, 4),
        실패회차(실패C.pageId, 3),
      ],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(정상.pageId);
  });

  // 영구 배제가 아니다 — 큐에 정상 초안이 없으면 백오프가 지난 쪽이 다시 시도된다.
  it('큐가 전부 막힌 초안이면 백오프가 지난 쪽을 먼저 재시도한다', async () => {
    const 대기중 = {
      ...draft,
      pageId: 'page-waiting',
      title: '대기 회고',
      createdTime: '2026-08-05T00:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      // 막힌초안(8/1)이 대기중(8/5)보다 오래됐지만 백오프가 남아 뒤로 간다.
      drafts: [막힌초안, 대기중],
      failedRuns: [
        // 1회만 막혔으면 백오프는 1일 — 3일 전 실패는 이미 지났다.
        실패회차(대기중.pageId, 3),
        // 3회 막혔으면 4일 — 오늘 실패라 아직 남았다.
        실패회차(막힌초안.pageId, 2),
        실패회차(막힌초안.pageId, 1),
        실패회차(막힌초안.pageId, 0),
      ],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(대기중.pageId);
  });

  // 상한(16일)에 닿은 초안들이 하루씩 엇갈려 만료되면, 만료를 "이력 없음" 과 동급으로 되돌리는
  // 순간 그들이 정상 초안보다 오래됐다는 이유로 매일 슬롯을 차지한다 — 고정 3일 창의 순환이
  // 상한 길이에서 그대로 재현된다(리뷰 지적). 만료는 순위를 되돌리지 않는다.
  it('백오프가 지난 초안도 정상 초안을 앞지르지 못한다', async () => {
    const 만료 = {
      ...draft,
      pageId: 'page-expired',
      createdTime: '2026-07-01T00:00:00.000Z',
    };
    const 정상 = {
      ...draft,
      pageId: 'page-ok',
      createdTime: '2026-08-10T00:00:00.000Z',
    };
    const { usecase, notionClient } = buildUsecase({
      drafts: [만료, 정상],
      // 5회 막혀 상한(16일)까지 갔고, 마지막 실패가 20일 전이라 백오프는 이미 지났다.
      failedRuns: [
        실패회차(만료.pageId, 28),
        실패회차(만료.pageId, 26),
        실패회차(만료.pageId, 24),
        실패회차(만료.pageId, 22),
        실패회차(만료.pageId, 20),
      ],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(정상.pageId);
  });

  // 두 이력을 각각의 try 에 둔 이유가 이것이다 — 한쪽 조회가 깨져도 다른 쪽이 찾아낸 후순위는
  // 살아 있어야 한다. 한 try 로 묶으면 앞이 던지는 순간 뒤 이력이 통째로 버려져, 막힌 초안을
  // 알고 있었는데도 그 글을 다시 집는다(리뷰 지적).
  it('차단 이력 조회가 깨져도 실패 이력 후순위는 남는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      recentRunsError: new Error('DB 연결 실패'),
      failedRuns: [실패회차(막힌초안.pageId, 0)],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(다음초안.pageId);
  });

  it('실패 이력 조회가 깨져도 차단 이력 후순위는 남는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      recentRuns: [차단회차(막힌초안.pageId, 0)],
      failedRunsError: new Error('DB 연결 실패'),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(다음초안.pageId);
  });

  // 원장이 안 읽힌다고 그날 발행을 통째로 막으면 손해가 더 크다 — 차단 이력과 같은 정책.
  it('실패 이력 조회가 깨져도 발행은 계속한다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      failedRunsError: new Error('DB 연결 실패'),
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
  });

  // 제외가 아니라 후순위다 — 사람이 고쳤는지 코드가 알 방법이 없으니 영구 배제는 위험하다.
  it('큐에 막힌 초안뿐이면 그래도 시도한다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안],
      recentRuns: [차단회차(막힌초안.pageId, 0)],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
  });

  // 사람이 그 글을 콕 집었으면 차단 이력과 무관하게 그 글을 돌린다.
  it('제목으로 지목하면 후순위를 적용하지 않는다', async () => {
    const { usecase, notionClient, agentRunService } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      recentRuns: [차단회차(막힌초안.pageId, 0)],
    });

    await usecase.execute({ titleQuery: '차단된', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
    // 지목 요청에서는 차단 이력 원장을 읽을 이유도 없다. (같은 조회로 편집 규칙도 읽으므로
    // agentType 으로 좁힌다 — 호출 자체를 금지하면 무관한 조회까지 이 단언에 걸린다.)
    expect(agentRunService.findRecentSucceededRuns).not.toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'BLOG_PUBLISH' }),
    );
  });

  // 차단이 아닌 성공 회차까지 뒤로 미루면 정상 초안이 이유 없이 밀린다.
  it('성공한 회차의 초안은 미루지 않는다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      recentRuns: [
        {
          id: 4,
          output: { status: 'preview', previewId: 'preview-1' },
          inputSnapshot: { pageId: 막힌초안.pageId },
          endedAt: 며칠전(0),
        },
      ],
    });

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
  });

  // 원장이 안 읽힌다고 그날 발행 자체를 막으면 손해가 더 크다.
  it('차단 이력 조회가 깨져도 발행을 진행한다', async () => {
    const { usecase, notionClient } = buildUsecase({
      drafts: [막힌초안, 다음초안],
      recentRunsError: new Error('DB 연결 실패'),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
    expect(notionClient.getPageMarkdown).toHaveBeenCalledWith(막힌초안.pageId);
  });
});

// 정렬 직후에 큐 머리를 들여다보면, 초안 큐가 빈 채로 pageId 재실행이 들어올 때 터진다.
// 그 경로는 "초안을 찾을 수 없습니다" 라는 제대로 된 예외가 나야 하는 자리다.
describe('빈 큐에서 pageId 재실행', () => {
  it('초안 목록이 비어 있어도 DRAFT_NOT_FOUND 로 끊는다', async () => {
    const { usecase } = buildUsecase({ drafts: [] });

    await expect(
      usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
        pageId: 'page-gone',
      }),
    ).rejects.toThrow('찾을 수 없습니다');
  });
});

// 글자 수 가드는 인용 소실에 눈이 멀어 있다 — 인용 7줄은 200자 남짓이라 60% 문턱을 넘고도
// 통째로 사라질 수 있다. 실측된 회귀가 정확히 그 형태였다(리뷰 지적).
describe('인용 전부 소실 차단', () => {
  const 인용본문 = [
    '# 캐시 흐름',
    '',
    '> 인용 첫 줄',
    '> 인용 둘째 줄',
    '',
    '가'.repeat(300),
  ].join('\n');

  const buildWithEdited = (editedBody: string) =>
    buildUsecase({
      markdown: 인용본문,
      completionText: JSON.stringify({
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body: 인용본문,
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '발행 가능',
        title: draft.title,
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body: editedBody,
      }),
    });

  it('글자 비율은 통과하지만 인용만 사라진 편집본을 끊는다', async () => {
    // 인용 두 줄(14자)만 뺀다 — 글자 수로는 98% 라 과삭제 가드를 여유롭게 통과한다.
    const { usecase } = buildWithEdited(
      ['# 캐시 흐름', '', '가'.repeat(300)].join('\n'),
    );

    await expect(
      usecase.execute({ titleQuery: '', slackUserId: 'U1' }),
    ).rejects.toThrow(/인용 2줄이 모두 사라졌습니다.*인용 2→2→0/);
  });

  // 한 줄이라도 남으면 정당한 편집일 수 있다(중복 인용 덜어내기). 임계값을 세울 근거가 없다.
  it('인용이 일부만 줄면 통과시킨다', async () => {
    const { usecase } = buildWithEdited(
      ['# 캐시 흐름', '', '> 인용 첫 줄', '', '가'.repeat(300)].join('\n'),
    );

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
  });

  // 인용을 쓰지 않은 초안이 이 검사에 걸리면 그런 글은 영영 발행되지 않는다.
  it('원문에 인용이 없으면 검사하지 않는다', async () => {
    const 인용없는본문 = ['# 캐시 흐름', '', '가'.repeat(300)].join('\n');
    const { usecase } = buildUsecase({
      markdown: 인용없는본문,
      completionText: JSON.stringify({
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body: 인용없는본문,
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '발행 가능',
        title: draft.title,
        slug: 'cache-flow',
        description: '캐시 흐름 정리',
        body: 인용없는본문,
      }),
    });

    const outcome = await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });

    expect(outcome.result.status).toBe('preview');
  });
});

// 장문 윤문은 문장 길이를 목표로 맞추지 않는다. 길이가 짧거나 길다는 이유만으로 같은 본문을
// 다시 모델에 보내면, 의미를 보존하는 대신 숫자를 맞추는 결과를 고를 수 있다.
describe('장문 윤문은 문장 길이로 재시도하지 않는다', () => {
  const 짧은문장 = '이건 짧은 문장이에요.';
  const 긴문장 =
    '이 문장은 길이가 길더라도 내용의 관계가 한 호흡으로 이어지면 굳이 숫자를 기준으로 나눌 필요가 없다고 봐요.';
  const 반복 = (횟수: number, 문장: string): string =>
    Array.from({ length: 횟수 }, () => 문장).join(' ');

  const 첫판_짧음 = 반복(45, 짧은문장);
  const 첫판_긴문장 = 반복(45, 긴문장);

  const buildForLength = (calls: string[]) =>
    buildUsecase({
      markdown: '# 제목\n\n원문 문단입니다.',
      completionText: JSON.stringify({
        slug: 'breath',
        description: '문장 길이와 무관한 윤문 확인',
        body: '# 제목\n\n원문 문단입니다.',
      }),
      editText: JSON.stringify({
        publishable: true,
        reason: '발행 가능',
        title: draft.title,
        slug: 'breath',
        description: '문장 길이와 무관한 윤문 확인',
        body: '# 제목\n\n원문 문단입니다.',
      }),
      humanizeByCall: calls,
    });

  it('평균 문장 길이가 짧아도 두 번째 호출을 하지 않는다', async () => {
    const { usecase, humanizer, createPreview } = buildForLength([
      첫판_짧음,
      첫판_긴문장,
    ]);

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(humanizer.humanize).toHaveBeenCalledTimes(1);

    const payload = createPreview.execute.mock.calls[0][0].payload as {
      content: string;
    };
    expect(payload.content).toContain(짧은문장);
    expect(payload.content).not.toContain(긴문장);
  });

  it('긴 문장을 숫자 기준으로 다시 쪼개지 않는다', async () => {
    const { usecase, humanizer, createPreview } = buildForLength([
      첫판_긴문장,
      첫판_짧음,
    ]);

    await usecase.execute({ titleQuery: '', slackUserId: 'U1' });

    expect(humanizer.humanize).toHaveBeenCalledTimes(1);
    const payload = createPreview.execute.mock.calls[0][0].payload as {
      content: string;
    };
    expect(payload.content).toContain(긴문장);
  });
});

describe('블로그 수정 규칙 되먹임', () => {
  it('최근 성공 회차의 규칙을 편집 모델에게 전달한다', async () => {
    const { usecase, agentRunService, modelRouter } = buildUsecase();
    agentRunService.findRecentSucceededRuns.mockImplementation(
      async ({ agentType }: { agentType: string }) =>
        agentType === 'BLOG_REVISION'
          ? [
              {
                id: 9,
                inputSnapshot: {},
                endedAt: new Date(),
                output: { conventions: ['중복 결론을 덜어낸다.'] },
              },
            ]
          : [],
    );
    await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });
    const call = modelRouter.route.mock.calls.find(([input]) =>
      String(input.request.systemPrompt).includes('블로그의 편집자'),
    );
    expect(call?.[0].request.systemPrompt).toContain('- 중복 결론을 덜어낸다.');
    expect(agentRunService.findRecentSucceededRuns).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'BLOG_REVISION' }),
    );
  });

  // 규칙 추출이 실패해도 태스크는 성공으로 끝난다(카드는 그대로 나간다). 그 빈 회차가 최신
  // 성공이 되어 그때까지 쌓인 규칙을 덮으면, 쿼터 한 번에 학습이 통째로 사라진다.
  it('규칙이 빈 최신 회차는 건너뛰고 그 이전 회차를 쓴다', async () => {
    const { usecase, agentRunService, modelRouter } = buildUsecase();
    agentRunService.findRecentSucceededRuns.mockImplementation(
      async ({ agentType }: { agentType: string }) =>
        agentType === 'BLOG_REVISION'
          ? [
              {
                id: 11,
                inputSnapshot: {},
                endedAt: new Date(),
                output: { conventions: [] },
              },
              {
                id: 9,
                inputSnapshot: {},
                endedAt: new Date(),
                output: { conventions: ['중복 결론을 덜어낸다.'] },
              },
            ]
          : [],
    );
    await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });
    const call = modelRouter.route.mock.calls.find(([input]) =>
      String(input.request.systemPrompt).includes('블로그의 편집자'),
    );
    expect(call?.[0].request.systemPrompt).toContain('- 중복 결론을 덜어낸다.');
  });
  it.each([null, {}, { conventions: '규칙' }, { conventions: ['규칙', 1] }])(
    '과거 회차 형태 %p 는 빈 규칙으로 발행한다',
    async (output) => {
      const { usecase, agentRunService, modelRouter, createPreview } =
        buildUsecase();
      agentRunService.findRecentSucceededRuns.mockImplementation(
        async ({ agentType }: { agentType: string }) =>
          agentType === 'BLOG_REVISION'
            ? [{ id: 9, inputSnapshot: {}, endedAt: new Date(), output }]
            : [],
      );
      await usecase.execute({
        titleQuery: '',
        slackUserId: 'U1',
      });
      const call = modelRouter.route.mock.calls.find(([input]) =>
        String(input.request.systemPrompt).includes('블로그의 편집자'),
      );
      expect(call?.[0].request.systemPrompt).not.toContain(
        '## 이 블로그에서 반복된 수정',
      );
      expect(createPreview.execute).toHaveBeenCalled();
    },
  );
  it('규칙 조회 실패가 발행을 막지 않는다', async () => {
    const { usecase, agentRunService, createPreview } = buildUsecase();
    agentRunService.findRecentSucceededRuns.mockRejectedValue(
      new Error('원장 조회 실패'),
    );
    await usecase.execute({
      titleQuery: '',
      slackUserId: 'U1',
    });
    expect(createPreview.execute).toHaveBeenCalled();
  });
});
