import { ConfigService } from '@nestjs/config';

const mockAppStart = jest.fn(async () => undefined);
const mockAppStop = jest.fn(async () => undefined);
const mockAppInstances: Array<{
  start: jest.Mock;
  stop: jest.Mock;
  client: { chat: { postMessage: jest.Mock } };
}> = [];
const mockAppConstructor = jest.fn(() => {
  const app = {
    start: mockAppStart,
    stop: mockAppStop,
    client: { chat: { postMessage: jest.fn() } },
  };
  mockAppInstances.push(app);
  return app;
});

jest.mock('@slack/bolt', () => ({
  App: mockAppConstructor,
  LogLevel: { INFO: 'info' },
}));

import { PullRequestReview } from '../agent/code-reviewer/domain/code-reviewer.type';
import { ContextSummary } from '../agent/pm/application/sync-context.usecase';
import {
  DailyPlan,
  PlanInputTruncation,
  TaskItem,
} from '../agent/pm/domain/pm-agent.type';
import { DailyReview } from '../agent/work-reviewer/domain/work-reviewer.type';
import { QuotaStatsResult } from '../agent-run/application/get-quota-stats.usecase';
import { configStub, stubOf } from '../common/testing/stub.helper';
import { SlackDeliveryRepositoryPort } from './domain/port/slack-delivery.repository.port';
import { SlackPersona } from './domain/port/slack-notifier.port';
import {
  DeliveryKind,
  SLACK_DELIVERY_STATUS,
} from './domain/slack-delivery.type';
import { formatContextSummary } from './format/context-summary.formatter';
import { formatDailyPlan } from './format/daily-plan.formatter';
import { formatDailyReview } from './format/daily-review.formatter';
import { formatPullRequestReview } from './format/pull-request-review.formatter';
import { formatQuotaStats } from './format/quota-stats.formatter';
import { shouldRefreshSocketAfterDrift, SlackService } from './slack.service';

const mockDeliveryRepository = {
  record: jest.fn().mockResolvedValue(undefined),
  incrementReactionCount: jest.fn().mockResolvedValue(0),
  incrementReplyCount: jest.fn().mockResolvedValue(0),
  findSentTextPreview: jest.fn(),
  findSince: jest.fn().mockResolvedValue([]),
  findByStatus: jest.fn().mockResolvedValue([]),
  findRecent: jest.fn().mockResolvedValue([]),
  findActivitySince: jest.fn().mockResolvedValue([]),
};

const NO_TRUNCATION: PlanInputTruncation = {
  github: 0,
  notion: 0,
  slackMentions: 0,
  inboxItems: 0,
  droppedSections: [],
};
const format = (target: DailyPlan) => formatDailyPlan(target, NO_TRUNCATION);

const task = (title: string, overrides: Partial<TaskItem> = {}): TaskItem => ({
  id: overrides.id ?? `user:${title}`,
  title,
  source: overrides.source ?? 'USER_INPUT',
  subtasks: overrides.subtasks ?? [],
  isCriticalPath: overrides.isCriticalPath ?? false,
  ...(overrides.lineage !== undefined ? { lineage: overrides.lineage } : {}),
  ...(overrides.url !== undefined ? { url: overrides.url } : {}),
});

describe('formatDailyPlan', () => {
  const base: DailyPlan = {
    topPriority: task('PM Agent 구현 마무리', { isCriticalPath: true }),
    varianceAnalysis: {
      rolledOverTasks: [],
      analysisReasoning: '(이월 없음)',
    },
    morning: [task('크롤러 테스트'), task('prisma schema 검토')],
    afternoon: [task('README 보강'), task('코드 리뷰 2건')],
    blocker: null,
    estimatedHours: 7,
    reasoning: 'impact 기준으로 PM Agent 를 오전 최우선으로 배치',
  };

  // formatDailyPlan 은 summary(메인=오늘 할 일)/detail(스레드=판단 근거·이월·정체) 로 분리 반환 —
  // 슬래시 경로처럼 합본 문자열로 렌더해 기존 단일 메시지 기준으로 검증한다.
  const render = (plan: DailyPlan): string => {
    const { summary, detail } = format(plan);
    return `${summary}\n\n${detail}`;
  };

  it('blocker 가 null 이면 Blocker 라인을 출력하지 않는다', () => {
    const output = render(base);

    expect(output).toContain('*오늘의 최우선 과제*');
    expect(output).toContain('PM Agent 구현 마무리');
    expect(output).toContain('⚠');
    expect(output).toContain('*오전*');
    expect(output).toContain('• 크롤러 테스트');
    expect(output).toContain('*오후*');
    expect(output).toContain('• README 보강');
    expect(output).toContain('*예상 소요*: 7시간');
    expect(output).toContain('*판단 근거*\nimpact 기준으로');
    expect(output).not.toContain('*Blocker*');
  });

  it('blocker 가 문자열이면 Blocker 라인을 추가한다', () => {
    const output = render({
      ...base,
      blocker: '디자인팀 시안 대기',
    });

    expect(output).toContain('*Blocker*: 디자인팀 시안 대기');
  });

  it('morning / afternoon 항목 전체가 bullet 으로 출력된다', () => {
    const output = render(base);
    const bulletLines = output
      .split('\n')
      .filter((line) => line.startsWith('• '));

    expect(bulletLines).toHaveLength(
      1 + base.morning.length + base.afternoon.length,
    );
  });

  it('morning 배열이 비어 있으면 *오전* 헤더만 남고 bullet 이 없다', () => {
    const output = render({ ...base, morning: [] });

    const morningSection = output
      .split('\n\n')
      .find((block) => block.startsWith('*오전*'));

    expect(morningSection).toBe('*오전*');
  });
});

describe('formatDailyReview', () => {
  const base: DailyReview = {
    summary: '하루 업무 회고 작성',
    impact: {
      quantitative: ['unit test +12건', 'CLI 격리 범위 +3항목'],
      qualitative: 'prompt-injection 리스크 제거',
    },
    improvementBeforeAfter: {
      before: 'codex 가 parent env/HOME 상속',
      after: 'throwaway HOME + stdin prompt 로 격리',
    },
    decisions: [],
    risks: [],
    nextActions: ['/review-pr 설계', 'Phase 2b GitHub 커넥터 착수'],
    oneLineAchievement: 'codex 어댑터 격리로 secret 유출 경로 차단',
  };

  it('모든 섹션(요약/정량/질적/개선/다음/성과) 을 순서대로 출력한다', () => {
    const { summary, detail } = formatDailyReview(base);
    const output = `${summary}\n\n${detail}`;

    expect(output).toContain('*오늘 한 일*');
    expect(output).toContain('하루 업무 회고 작성');
    expect(output).toContain('*정량 근거*');
    expect(output).toContain('• unit test +12건');
    expect(output).toContain('*질적 영향*');
    expect(output).toContain('*개선 전/후*');
    expect(output).toContain('• 바뀌기 전: codex 가 parent env/HOME 상속');
    expect(output).toContain(
      '• 바뀐 뒤: throwaway HOME + stdin prompt 로 격리',
    );
    expect(output).toContain('*다음 액션*');
    expect(output).toContain('• /review-pr 설계');
    expect(output).toContain(
      '*한 줄 성과*: codex 어댑터 격리로 secret 유출 경로 차단',
    );
  });

  it('improvementBeforeAfter 가 null 이면 개선 전/후 섹션이 생략된다', () => {
    const { summary, detail } = formatDailyReview({
      ...base,
      improvementBeforeAfter: null,
    });
    const output = `${summary}\n\n${detail}`;
    expect(output).not.toContain('*개선 전/후*');
  });

  it('impact.quantitative 가 비어있으면 정량 근거 섹션이 생략된다 (근거 부족 케이스)', () => {
    const { summary, detail } = formatDailyReview({
      ...base,
      impact: {
        quantitative: [],
        qualitative: '정량 근거 부족으로 임팩트는 추정 수준',
      },
    });
    const output = `${summary}\n\n${detail}`;
    expect(output).not.toContain('*정량 근거*');
    expect(output).toContain('*질적 영향*');
    expect(output).toContain('정량 근거 부족으로 임팩트는 추정 수준');
  });

  it('nextActions 가 비어있으면 다음 액션 섹션이 생략된다', () => {
    const { summary, detail } = formatDailyReview({
      ...base,
      nextActions: [],
    });
    const output = `${summary}\n\n${detail}`;
    expect(output).not.toContain('*다음 액션*');
  });

  it('LLM 자유텍스트의 mrkdwn control 문자(<,&,>)를 escape 한다', () => {
    const { summary, detail } = formatDailyReview({
      ...base,
      summary: 'A & B <tag>',
      impact: { quantitative: ['x < y'], qualitative: 'p & q' },
    });
    const output = `${summary}\n\n${detail}`;
    expect(output).toContain('A &amp; B &lt;tag&gt;');
    expect(output).toContain('x &lt; y');
    expect(output).toContain('p &amp; q');
    expect(output).not.toContain('<tag>');
  });
});

describe('formatPullRequestReview', () => {
  const base: PullRequestReview = {
    summary: 'GitHub 커넥터 추가',
    riskLevel: 'medium',
    mustFix: ['에러 마스킹 필요'],
    niceToHave: ['주석 보강'],
    missingTests: ['paginate truncated 케이스'],
    reviewCommentDrafts: [
      { file: 'src/x.ts', line: 10, body: '여기 위험' },
      { body: '전반적으로 OK' },
    ],
    approvalRecommendation: 'request_changes',
    findings: [],
  };

  it('PR 이름 / 고칠 것 수 / 쉬운 한 줄 요약 출력', () => {
    const output = formatPullRequestReview({
      prRef: 'foo/bar#34',
      review: base,
    });

    expect(output).toContain('*GitHub 커넥터 추가 리뷰*');
    expect(output).toContain('꼭 고칠 것 1개');
    expect(output).toContain('고려할 것 2개');
    expect(output).toContain('• 에러 마스킹 필요');
    expect(output).toContain('• 주석 보강');
    expect(output).not.toContain('src/x.ts:10');
    expect(output).toContain('• 추가 검토 의견이 있어요.');
    expect(output).not.toContain('전반적으로 OK');
  });

  it('빈 섹션은 헤더 자체를 생략', () => {
    const output = formatPullRequestReview({
      prRef: 'foo/bar#1',
      review: {
        ...base,
        mustFix: [],
        niceToHave: [],
        missingTests: [],
        reviewCommentDrafts: [],
      },
    });

    expect(output).not.toContain('고칠 것 0개');
    expect(output).toContain('*지적 사항 없음*');
  });

  it('riskLevel low + approve 에도 같은 쉬운 본문을 쓴다', () => {
    const output = formatPullRequestReview({
      prRef: 'a/b#1',
      review: { ...base, riskLevel: 'low', approvalRecommendation: 'approve' },
    });
    expect(output).toContain('*GitHub 커넥터 추가 리뷰*');
    expect(output).not.toContain('LOW');
  });

  it('reviewCommentDrafts 의 file/line 은 본문에서 생략', () => {
    const output = formatPullRequestReview({
      prRef: 'a/b#1',
      review: {
        ...base,
        reviewCommentDrafts: [{ body: '단순 코멘트' }],
      },
    });
    expect(output).toContain('• 추가 검토 의견이 있어요.');
    expect(output).not.toContain('단순 코멘트');
    expect(output).not.toContain('src/x.ts');
  });

  it('LLM 자유텍스트(요약/코멘트)의 mrkdwn control 문자를 escape 한다', () => {
    const output = formatPullRequestReview({
      prRef: 'a/b#1',
      review: {
        ...base,
        summary: 'Promise<T> & <script> 위조',
        mustFix: ['a && b 처리'],
        reviewCommentDrafts: [
          { file: 'src/x.ts', line: 3, body: '<img> 삽입 위험' },
        ],
      },
    });
    expect(output).toContain('Promise&lt;T&gt; &amp; &lt;script&gt;');
    expect(output).toContain('a &amp;&amp; b 처리');
    expect(output).not.toContain('&lt;img&gt; 삽입 위험');
    expect(output).not.toContain('<script>');
    expect(output).not.toContain('src/x.ts:3');
  });
});

describe('formatDailyPlan — lineage 라벨 (PRO-2)', () => {
  const planWithLineage: DailyPlan = {
    topPriority: task('이메일 지연 모니터링', {
      isCriticalPath: true,
      lineage: 'POSTPONED',
    }),
    varianceAnalysis: {
      rolledOverTasks: [],
      analysisReasoning: '(이월 없음)',
    },
    morning: [
      task('코드 리팩토링', { lineage: 'CARRIED' }),
      task('PRD 검토', { lineage: 'NEW' }),
    ],
    afternoon: [task('PR 리뷰', { lineage: 'NEW' })],
    blocker: null,
    estimatedHours: 5,
    reasoning: 'r',
  };

  it('CARRIED / POSTPONED 만 prefix 를 붙이고 NEW 는 표시하지 않는다', () => {
    const output = format(planWithLineage).summary;
    expect(output).not.toContain('🆕');
    expect(output).toContain('• PRD 검토');
    expect(output).toContain('🔁');
    expect(output).toContain('⏭');
  });

  it('lineage 가 없는 구버전 task 는 prefix 없이 렌더 (backward compat)', () => {
    const legacyPlan: DailyPlan = {
      ...planWithLineage,
      topPriority: task('lineage 없는 구버전 plan', { isCriticalPath: true }),
      morning: [task('legacy morning')],
      afternoon: [task('legacy afternoon')],
    };
    const output = format(legacyPlan).summary;
    expect(output).not.toContain('🆕');
    expect(output).not.toContain('🔁');
    expect(output).not.toContain('⏭');
    expect(output).toContain('legacy morning');
  });
});

describe('formatDailyPlan — url 링크 (PRO-2+ 이슈 A)', () => {
  it('task 에 url 이 있으면 Slack 마크다운 링크로 렌더', () => {
    const plan: DailyPlan = {
      topPriority: task('PR #707 리뷰', {
        url: 'https://github.com/foo/bar/pull/707',
      }),
      varianceAnalysis: {
        rolledOverTasks: [],
        analysisReasoning: '(이월 없음)',
      },
      morning: [],
      afternoon: [],
      blocker: null,
      estimatedHours: 1,
      reasoning: 'r',
    };
    const output = format(plan).summary;
    expect(output).toContain('<https://github.com/foo/bar/pull/707|코드 리뷰>');
    expect(output).not.toContain('#707 리뷰');
  });

  it('url 이 없거나 빈 문자열이면 단순 텍스트로 렌더', () => {
    const plan: DailyPlan = {
      topPriority: task('자유 텍스트 task'),
      varianceAnalysis: {
        rolledOverTasks: [],
        analysisReasoning: '(이월 없음)',
      },
      morning: [task('빈 url', { url: '' })],
      afternoon: [],
      blocker: null,
      estimatedHours: 1,
      reasoning: 'r',
    };
    const output = format(plan).summary;
    expect(output).toContain('• 자유 텍스트 task');
    expect(output).toContain('• 빈 url');
    expect(output).not.toContain('<|');
  });

  it('url 이 http(s) 가 아니면 broken link 회피 — 단순 텍스트로 fallback (codex P0 fix)', () => {
    const plan: DailyPlan = {
      topPriority: task('fragment 만 반환', { url: '/pull/707' }),
      varianceAnalysis: {
        rolledOverTasks: [],
        analysisReasoning: '(이월 없음)',
      },
      morning: [task('javascript 스킴 차단', { url: 'javascript:alert(1)' })],
      afternoon: [],
      blocker: null,
      estimatedHours: 1,
      reasoning: 'r',
    };
    const output = format(plan).summary;
    expect(output).not.toContain('</pull/707|');
    expect(output).not.toContain('<javascript:');
    expect(output).toContain('• fragment 만 반환');
    expect(output).toContain('• javascript 스킴 차단');
  });

  it('title/url 에 Slack mrkdwn 특수문자 (`<>|`) 가 섞여도 sanitize 후 링크 (omc P2 fix)', () => {
    const plan: DailyPlan = {
      topPriority: task('악성<title>|injection', {
        url: 'https://example.com/path?q=<bad>|trick',
      }),
      varianceAnalysis: {
        rolledOverTasks: [],
        analysisReasoning: '(이월 없음)',
      },
      morning: [],
      afternoon: [],
      blocker: null,
      estimatedHours: 1,
      reasoning: 'r',
    };
    const output = format(plan).summary;
    const linkMatch = output.match(/<https:\/\/example\.com[^>]+\|[^>]+>/);
    expect(linkMatch).not.toBeNull();
    expect(linkMatch?.[0]).not.toContain('<bad>');
    expect(linkMatch?.[0]).not.toContain('악성<title>');
  });
});

interface PersonaPostInput {
  kind: DeliveryKind;
  target: string;
  text: string;
  persona: SlackPersona;
}

describe('SlackService.postMessage', () => {
  beforeEach(() => {
    mockDeliveryRepository.record.mockReset().mockResolvedValue(undefined);
  });

  const buildService = (postMessageMock: jest.Mock): SlackService => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    // private app 주입 (테스트 한정).
    stubOf<{ app: unknown }>(service).app = {
      client: { chat: { postMessage: postMessageMock } },
    };
    return service;
  };

  const buildServiceWithUsers = (
    postMessageMock: jest.Mock,
    usersInfoMock: jest.Mock,
  ): SlackService => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ app: unknown }>(service).app = {
      client: {
        chat: { postMessage: postMessageMock },
        users: { info: usersInfoMock },
      },
    };
    return service;
  };

  const personaInput: PersonaPostInput = {
    kind: 'bot-lounge',
    target: 'C_LOUNGE',
    text: '피클 발언',
    persona: {
      username: 'Pickle',
      iconEmoji: ':cucumber:',
      iconUserId: 'U_PICKLE',
    },
  };

  it('persona 의 iconUserId 프로필 사진을 icon_url 로 쓰고 한 번만 조회한다', async () => {
    const postMessageMock = jest.fn(async () => ({ ts: '111.222' }));
    const usersInfoMock = jest.fn(async () => ({
      user: { profile: { image_72: 'https://avatars.example/pickle.png' } },
    }));
    const service = buildServiceWithUsers(postMessageMock, usersInfoMock);

    await service.postMessage(personaInput);
    await service.postMessage(personaInput);

    expect(usersInfoMock).toHaveBeenCalledTimes(1);
    expect(postMessageMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        username: 'Pickle',
        icon_url: 'https://avatars.example/pickle.png',
      }),
    );
    expect(postMessageMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ icon_emoji: expect.anything() }),
    );
  });

  it('프로필 사진 조회가 실패하면 이모지 아이콘으로 게시한다', async () => {
    const postMessageMock = jest.fn(async () => ({ ts: '111.222' }));
    const usersInfoMock = jest.fn(async () => {
      throw new Error('users_not_found');
    });
    const service = buildServiceWithUsers(postMessageMock, usersInfoMock);

    await service.postMessage(personaInput);

    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'Pickle', icon_emoji: ':cucumber:' }),
    );
  });

  it('persona를 주면 Slack 사용자 이름과 아이콘을 전달한다', async () => {
    const postMessageMock = jest.fn(async () => ({ ts: '111.222' }));
    const service = buildService(postMessageMock);
    const input = {
      kind: 'bot-lounge',
      target: 'C_LOUNGE',
      text: '피클 발언',
      persona: { username: 'Pickle', iconEmoji: ':cucumber:' },
    } as Parameters<SlackService['postMessage']>[0];

    await service.postMessage(input);

    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C_LOUNGE',
        username: 'Pickle',
        icon_emoji: ':cucumber:',
      }),
    );
  });

  it('threadTs 지정 시 thread_ts 로 발송하고 ts 를 반환한다', async () => {
    const postMessageMock = jest.fn(async () => ({
      channel: 'C1',
      ts: '111.222',
    }));
    const service = buildService(postMessageMock);
    const result = await service.postMessage({
      kind: 'study-brief',
      target: 'C1',
      text: '본문',
      threadTs: '999.000',
    });
    expect(postMessageMock).toHaveBeenCalledWith({
      channel: 'C1',
      text: '본문',
      thread_ts: '999.000',
    });
    expect(result.ts).toBe('111.222');
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith({
      kind: 'study-brief',
      itemKinds: [],
      target: 'C1',
      channelId: 'C1',
      messageTs: '111.222',
      threadTs: '999.000',
      status: SLACK_DELIVERY_STATUS.SENT,
      textPreview: '본문',
    });
  });

  it('Slack 실패 시 FAILED 를 기록하고 원래 오류 객체를 다시 던진다', async () => {
    const error = new Error('socket hang up');
    const service = buildService(jest.fn().mockRejectedValue(error));

    await expect(
      service.postMessage({ kind: 'study-brief', target: 'C1', text: '본문' }),
    ).rejects.toBe(error);
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith({
      kind: 'study-brief',
      itemKinds: [],
      target: 'C1',
      threadTs: undefined,
      status: SLACK_DELIVERY_STATUS.FAILED,
      textPreview: '본문',
      errorMessage: 'Slack 발송 실패: socket hang up',
    });
  });

  it('원장 기록에 실패해도 전송 결과를 반환한다', async () => {
    mockDeliveryRepository.record.mockRejectedValue(
      new Error('db unavailable'),
    );
    const service = buildService(
      jest.fn().mockResolvedValue({ channel: 'C1', ts: '111.222' }),
    );

    await expect(
      service.postMessage({ kind: 'study-brief', target: 'C1', text: '본문' }),
    ).resolves.toEqual({ ts: '111.222' });
    expect(mockDeliveryRepository.record).toHaveBeenCalledTimes(1);
  });

  it('콘솔 라우팅은 본문 전체와 미리보기 200자를 SUPPRESSED 로 기록한다', async () => {
    const service = buildService(jest.fn());
    const text = '가'.repeat(220);

    await service.recordSuppressedDelivery({
      kind: 'autopilot:morning',
      itemKinds: ['docs-sync-audit'],
      target: 'C1',
      text,
      reason: 'CONSOLE_ROUTE',
    });

    expect(mockDeliveryRepository.record).toHaveBeenCalledWith({
      kind: 'autopilot:morning',
      itemKinds: ['docs-sync-audit'],
      target: 'C1',
      status: SLACK_DELIVERY_STATUS.SUPPRESSED,
      suppressReason: 'CONSOLE_ROUTE',
      textPreview: '가'.repeat(200),
      fullText: text,
    });
  });

  // 콘솔 본문은 원장이 유일한 사본이라 실패를 호출부에 알려야 Slack 으로 되돌릴 수 있다.
  it('콘솔 원장 기록 실패는 호출자에게 던진다', async () => {
    mockDeliveryRepository.record.mockRejectedValue(
      new Error('db unavailable'),
    );
    const service = buildService(jest.fn());

    await expect(
      service.recordSuppressedDelivery({
        kind: 'autopilot:morning',
        target: 'C1',
        text: '본문',
        reason: 'CONSOLE_ROUTE',
      }),
    ).rejects.toThrow('db unavailable');
  });

  // 힌트 사전이 실제로 이 경로를 지나는지 — 겨냥한 조건(Slack platform error)에서 확인한다.
  // 발송이 실패한 상황이라 이 문구는 호출부의 로그·원장으로만 간다.
  it('채널을 못 찾으면 실패 문구에 다음 행동이 붙는다', async () => {
    const platformError = Object.assign(
      new Error('An API error occurred: channel_not_found'),
      {
        code: 'slack_webapi_platform_error',
        data: { ok: false, error: 'channel_not_found' },
      },
    );
    const service = buildService(jest.fn().mockRejectedValue(platformError));

    await expect(
      service.postMessage({
        kind: 'study-brief',
        target: 'C_NOPE',
        text: '본문',
      }),
    ).rejects.toThrow(/앱 설치 워크스페이스/);
  });

  it('봇이 채널에 없으면 초대 방법을 알려준다', async () => {
    const platformError = Object.assign(
      new Error('An API error occurred: not_in_channel'),
      {
        code: 'slack_webapi_platform_error',
        data: { ok: false, error: 'not_in_channel' },
      },
    );
    const service = buildService(jest.fn().mockRejectedValue(platformError));

    await expect(
      service.postMessage({
        kind: 'study-brief',
        target: 'C_PRIVATE',
        text: '본문',
      }),
    ).rejects.toThrow(/\/invite @이대리/);
  });

  it('모르는 Slack 실패는 원문만 남긴다 — 아는 척하는 조치를 붙이지 않는다', async () => {
    const service = buildService(
      jest.fn().mockRejectedValue(new Error('socket hang up')),
    );

    await expect(
      service.postMessage({
        kind: 'study-brief',
        target: 'C1',
        text: '본문',
      }),
    ).rejects.toThrow('Slack 발송 실패: socket hang up');
  });

  it('threadTs 없으면 thread_ts 를 넘기지 않는다', async () => {
    const postMessageMock = jest.fn(async () => ({ ts: '111.222' }));
    const service = buildService(postMessageMock);
    await service.postMessage({
      kind: 'study-brief',
      target: 'C1',
      text: '본문',
    });
    expect(postMessageMock).toHaveBeenCalledWith({
      channel: 'C1',
      text: '본문',
    });
  });

  it('runVerdict 를 주면 그 실행의 판정 버튼을 스레드에 싣는다', async () => {
    const postMessageMock = jest.fn(async () => ({ ts: '111.333' }));
    const service = buildService(postMessageMock);
    await service.postMessage({
      kind: 'study-brief',
      target: 'C1',
      text: '대체 문구',
      threadTs: '999.000',
      runVerdict: { agentRunId: 6300, facets: ['overall'] },
    });
    const [args] = stubOf<
      [{ text: string; thread_ts: string; blocks: unknown[] }]
    >(postMessageMock.mock.calls[0]);
    expect(args.text).toBe('대체 문구');
    expect(args.thread_ts).toBe('999.000');
    expect(JSON.stringify(args.blocks)).toContain('run_verdict:overall:GOOD');
    expect(JSON.stringify(args.blocks)).toContain('\\"agentRunId\\":6300');
  });

  it('인용 이름은 축이 정한다 — PO 대행 판정은 "먼저 이것부터" 로 인용한다', async () => {
    const postMessageMock = jest.fn(async () => ({ ts: '111.333' }));
    const service = buildService(postMessageMock);
    await service.postMessage({
      kind: 'study-brief',
      target: 'C1',
      text: '대체 문구',
      threadTs: '999.000',
      runVerdict: {
        agentRunId: 9,
        facets: ['po_first_action'],
        quote: '#278 은 닫혔으니 목록에서 뺀다',
      },
    });
    const [args] = stubOf<[{ blocks: { text?: { text: string } }[] }]>(
      postMessageMock.mock.calls[0],
    );
    expect(args.blocks[1].text?.text).toBe(
      '*먼저 이것부터*\n> #278 은 닫혔으니 목록에서 뺀다',
    );
  });
});

// 그림을 메인 메시지로 올리는 경로. 업로드 응답만 보고 메시지를 보내면 슬랙이 아직 파일을
// 이미지로 처리하기 전이라 빈 블록이 뜬다(2026-09-23 실측 2,218ms) — 그 대기를 여기서 건다.
describe('SlackService.uploadImageFile', () => {
  const buildService = (client: {
    filesUploadV2: jest.Mock;
    info: jest.Mock;
  }): SlackService => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ app: unknown }>(service).app = {
      client: {
        filesUploadV2: client.filesUploadV2,
        files: { info: client.info },
      },
    };
    return service;
  };

  const PNG = Buffer.from('png');

  it('채널에 공유하지 않고 파일만 올린다', async () => {
    const filesUploadV2 = jest
      .fn()
      .mockResolvedValue({ files: [{ id: 'F1' }] });
    const info = jest
      .fn()
      .mockResolvedValue({ file: { mimetype: 'image/png' } });
    const service = buildService({ filesUploadV2, info });

    const result = await service.uploadImageFile({
      png: PNG,
      filename: 'r.png',
      title: '수익률',
    });

    expect(filesUploadV2).toHaveBeenCalledWith({
      file: PNG,
      filename: 'r.png',
      title: '수익률',
    });
    // channel_id 가 붙으면 업로드 자체가 채널 메시지가 되어 그림이 두 번 뜬다.
    expect(filesUploadV2.mock.calls[0][0]).not.toHaveProperty('channel_id');
    expect(result.fileId).toBe('F1');
  });

  it('이미지로 처리될 때까지 기다린 뒤 돌아온다', async () => {
    const filesUploadV2 = jest
      .fn()
      .mockResolvedValue({ files: [{ id: 'F1' }] });
    const info = jest
      .fn()
      .mockResolvedValueOnce({ file: { mimetype: '' } })
      .mockResolvedValueOnce({ file: { mimetype: 'image/png' } });
    const service = buildService({ filesUploadV2, info });

    await service.uploadImageFile({
      png: PNG,
      filename: 'r.png',
      title: '수익률',
    });

    expect(info).toHaveBeenCalledTimes(2);
  });

  it('file id 가 없으면 실패로 끊는다 — 그림 없는 메시지가 나가지 않게', async () => {
    const filesUploadV2 = jest.fn().mockResolvedValue({ files: [] });
    const info = jest.fn();
    const service = buildService({ filesUploadV2, info });

    await expect(
      service.uploadImageFile({ png: PNG, filename: 'r.png', title: '수익률' }),
    ).rejects.toThrow(/file id/);
    expect(info).not.toHaveBeenCalled();
  });
});

describe('SlackService.postMessage — 이미지 블록', () => {
  it('image 를 주면 본문 아래에 그 파일을 싣는다', async () => {
    const postMessageMock = jest.fn().mockResolvedValue({ ts: '111.222' });
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ app: unknown }>(service).app = {
      client: { chat: { postMessage: postMessageMock } },
    };

    await service.postMessage({
      kind: 'study-brief',
      target: 'C1',
      text: '헤드라인',
      image: { fileId: 'F1', altText: '수익률 곡선' },
    });

    const sent = postMessageMock.mock.calls[0][0] as {
      text: string;
      blocks: { type: string }[];
    };
    // 이미지 블록만 보내면 슬랙 알림·검색에 글이 남지 않는다 — 본문이 앞에 서야 한다.
    expect(sent.text).toBe('헤드라인');
    expect(sent.blocks).toEqual([
      { type: 'section', text: { type: 'mrkdwn', text: '헤드라인' } },
      {
        type: 'image',
        slack_file: { id: 'F1' },
        alt_text: '수익률 곡선',
      },
    ]);
  });
});

describe('SlackService.postPreviewMessage — 스레드 좌표', () => {
  const preview = {
    id: 'preview-1',
    kind: 'IDEA_SCHEDULE',
    previewText: '일정 등록',
    payload: { title: '과제' },
  } as const;

  const buildPreviewService = (): {
    service: SlackService;
    postMessageMock: jest.Mock;
  } => {
    const postMessageMock = jest
      .fn()
      .mockResolvedValue({ channel: 'C1', ts: '2.0' });
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ app: unknown }>(service).app = {
      client: { chat: { postMessage: postMessageMock } },
    };
    return { service, postMessageMock };
  };

  it('짧은 문구가 있으면 발송 본문과 원장 미리보기에도 짧은 문구를 쓴다', async () => {
    mockDeliveryRepository.record.mockReset().mockResolvedValue(undefined);
    const { service, postMessageMock } = buildPreviewService();
    await service.postPreviewMessage({
      target: 'C1',
      preview: { ...preview, slackText: '짧은 카드' },
    });
    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '짧은 카드' }),
    );
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith(
      expect.objectContaining({ textPreview: '짧은 카드' }),
    );
  });

  it('threadTs 가 있으면 승인 카드를 원글 스레드에 보낸다', async () => {
    const { service, postMessageMock } = buildPreviewService();
    await service.postPreviewMessage({
      target: 'C1',
      threadTs: '1.0',
      preview,
    });
    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'C1', thread_ts: '1.0' }),
    );
  });

  it('승인 카드를 preview-card 로 원장에 SENT 기록한다', async () => {
    mockDeliveryRepository.record.mockReset().mockResolvedValue(undefined);
    const { service } = buildPreviewService();
    await service.postPreviewMessage({
      target: 'C1',
      threadTs: '1.0',
      preview,
    });
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith({
      kind: 'preview-card',
      itemKinds: [],
      target: 'C1',
      channelId: 'C1',
      messageTs: '2.0',
      threadTs: '1.0',
      status: SLACK_DELIVERY_STATUS.SENT,
      textPreview: '일정 등록',
    });
  });

  it('승인 카드 발송 실패는 FAILED 로 기록하고 그대로 던진다', async () => {
    mockDeliveryRepository.record.mockReset().mockResolvedValue(undefined);
    const { service, postMessageMock } = buildPreviewService();
    postMessageMock.mockRejectedValue(new Error('channel_not_found'));
    await expect(
      service.postPreviewMessage({ target: 'C1', preview }),
    ).rejects.toThrow('channel_not_found');
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'preview-card',
        status: SLACK_DELIVERY_STATUS.FAILED,
      }),
    );
  });

  it('원장 기록에 실패해도 카드 좌표를 반환한다', async () => {
    mockDeliveryRepository.record
      .mockReset()
      .mockRejectedValue(new Error('db down'));
    const { service } = buildPreviewService();
    await expect(
      service.postPreviewMessage({ target: 'C1', preview }),
    ).resolves.toEqual({ channelId: 'C1', messageTs: '2.0' });
    mockDeliveryRepository.record.mockReset().mockResolvedValue(undefined);
  });

  it('threadTs 를 생략하면 기존처럼 최상위로 보낸다', async () => {
    const { service, postMessageMock } = buildPreviewService();
    await service.postPreviewMessage({ target: 'C1', preview });
    expect(postMessageMock.mock.calls[0][0]).not.toHaveProperty('thread_ts');
  });
});

describe('SlackService.postProposalMessage — 발송 원장', () => {
  beforeEach(() => {
    mockDeliveryRepository.record.mockReset().mockResolvedValue(undefined);
  });

  const buildProposalService = (postMessageMock: jest.Mock): SlackService => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ app: unknown }>(service).app = {
      client: { chat: { postMessage: postMessageMock } },
    };
    return service;
  };

  it('제안 카드를 SENT 로 기록하고 카드 좌표를 반환한다', async () => {
    const service = buildProposalService(
      jest.fn().mockResolvedValue({ channel: 'D1', ts: '3.0' }),
    );

    await expect(
      service.postProposalMessage({
        target: 'U1',
        proposalText: '제안 본문',
        proposalId: 7,
      }),
    ).resolves.toEqual({ channelId: 'D1', messageTs: '3.0' });
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith({
      kind: 'subconscious-proposal',
      itemKinds: [],
      target: 'U1',
      channelId: 'D1',
      messageTs: '3.0',
      status: SLACK_DELIVERY_STATUS.SENT,
      textPreview: '제안 본문',
    });
  });

  it('발송 실패는 FAILED 로 기록하고 그대로 던진다', async () => {
    const service = buildProposalService(
      jest.fn().mockRejectedValue(new Error('channel_not_found')),
    );

    await expect(
      service.postProposalMessage({
        target: 'U1',
        proposalText: '제안 본문',
        proposalId: 7,
      }),
    ).rejects.toThrow('channel_not_found');
    expect(mockDeliveryRepository.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'subconscious-proposal',
        status: SLACK_DELIVERY_STATUS.FAILED,
      }),
    );
  });

  it('원장 기록에 실패해도 카드 좌표를 반환한다', async () => {
    mockDeliveryRepository.record.mockRejectedValue(new Error('db down'));
    const service = buildProposalService(
      jest.fn().mockResolvedValue({ channel: 'D1', ts: '3.0' }),
    );

    await expect(
      service.postProposalMessage({
        target: 'U1',
        proposalText: '제안 본문',
        proposalId: 7,
      }),
    ).resolves.toEqual({ channelId: 'D1', messageTs: '3.0' });
  });
});

describe('SlackService — app 부재 원인 구분 (assertAppReady)', () => {
  it('토큰 미설정(isConfigured=false)이면 "설정 누락"으로 던진다', async () => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    // app 없음 + isConfigured 기본 false
    await expect(
      service.postMessage({
        kind: 'study-brief',
        target: 'C1',
        text: 'x',
      }),
    ).rejects.toThrow(/SLACK_BOT_TOKEN\/APP_TOKEN\/SIGNING_SECRET 누락/);
  });

  it('토큰은 설정됐지만 아직 기동 전(isConfigured=true, app 없음)이면 "아직 기동"으로 던진다 — 부팅 레이스를 토큰 문제로 오진하지 않는다', async () => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ isConfigured: boolean }>(service).isConfigured = true;
    await expect(
      service.postMessage({
        kind: 'study-brief',
        target: 'C1',
        text: 'x',
      }),
    ).rejects.toThrow(/아직 기동되지 않았습니다/);
  });
});

// closeProposalCard 는 호출자에게 예외를 주지 않기로 약속한 자리다 — 던지면 자동 정리
// 순회가 끊기고, 이미 DISMISSED 로 전이된 카드는 다음 회차에 재시도되지 않아 활성 버튼이
// 영구히 남는다. app 부재 두 갈래 모두 no-op 이어야 한다.
describe('SlackService.closeProposalCard — app 부재 best-effort', () => {
  it('토큰 미설정이어도 던지지 않는다', async () => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );

    await expect(
      service.closeProposalCard({
        channelId: 'C1',
        messageTs: '1.2',
        text: 'closed',
      }),
    ).resolves.toBeUndefined();
  });

  it('토큰은 설정됐지만 기동 전(app 없음)이어도 던지지 않는다', async () => {
    const service = new SlackService(
      stubOf<ConfigService>({}),
      [],
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );
    stubOf<{ isConfigured: boolean }>(service).isConfigured = true;

    await expect(
      service.closeProposalCard({
        channelId: 'C1',
        messageTs: '1.2',
        text: 'closed',
      }),
    ).resolves.toBeUndefined();
  });
});

describe('shouldRefreshSocketAfterDrift', () => {
  it('정상 interval 근처 tick 은 socket refresh 대상이 아니다', () => {
    expect(shouldRefreshSocketAfterDrift(30_000, 30_000, 90_000)).toBe(false);
  });

  it('interval + threshold 경계값은 refresh 대상이 아니다', () => {
    expect(shouldRefreshSocketAfterDrift(120_000, 30_000, 90_000)).toBe(false);
  });

  it('interval + threshold 를 초과한 drift 는 refresh 대상이다', () => {
    expect(shouldRefreshSocketAfterDrift(200_000, 30_000, 90_000)).toBe(true);
  });

  it('interval + threshold 바로 아래 값은 refresh 대상이 아니다', () => {
    expect(shouldRefreshSocketAfterDrift(119_999, 30_000, 90_000)).toBe(false);
  });
});

describe('SlackService Socket Mode watchdog', () => {
  const buildConfigService = (): ConfigService =>
    configStub({
      SLACK_BOT_TOKEN: 'xoxb-token',
      SLACK_APP_TOKEN: 'xapp-token',
      SLACK_SIGNING_SECRET: 'secret',
    });

  beforeEach(() => {
    jest.useFakeTimers();
    mockAppStart.mockClear();
    mockAppStop.mockClear();
    mockAppConstructor.mockClear();
    mockAppInstances.length = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('Socket Mode 기동 성공 후 watchdog interval 을 시작하고 destroy 때 정리한다', async () => {
    const handler = { register: jest.fn() };
    const service = new SlackService(
      buildConfigService(),
      [handler] as never,
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );

    await service.onModuleInit();

    expect(mockAppConstructor).toHaveBeenCalledTimes(1);
    expect(handler.register).toHaveBeenCalledWith(mockAppInstances[0]);
    expect(mockAppStart).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(1);

    await service.onModuleDestroy();

    expect(mockAppStop).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('watchdog drift 가 threshold 를 넘으면 기존 app 을 멈추고 새 App 으로 재연결한다', async () => {
    jest.setSystemTime(0);
    const handler = { register: jest.fn() };
    const service = new SlackService(
      buildConfigService(),
      [handler] as never,
      mockDeliveryRepository as SlackDeliveryRepositoryPort,
    );

    await service.onModuleInit();
    handler.register.mockClear();
    mockAppStart.mockClear();
    mockAppStop.mockClear();

    jest.setSystemTime(200_000);
    jest.advanceTimersByTime(30_000);
    await Promise.resolve();
    await Promise.resolve();

    expect(mockAppStop).toHaveBeenCalledTimes(1);
    expect(mockAppConstructor).toHaveBeenCalledTimes(2);
    expect(handler.register).toHaveBeenCalledWith(mockAppInstances[1]);
    expect(mockAppStart).toHaveBeenCalledTimes(1);
  });
});

describe('formatContextSummary (HOTFIX-1)', () => {
  const summary: ContextSummary = {
    github: { fetchSucceeded: true, issueCount: 3, pullRequestCount: 1 },
    notion: { taskCount: 2 },
    slack: { mentionCount: 5, sinceHours: 24 },
    previousPlan: { agentRunId: 99, endedAt: '2026-04-26T05:00:00.000Z' },
    previousWorklog: { agentRunId: 100, endedAt: '2026-04-26T08:00:00.000Z' },
  };

  it('전 섹션 (GitHub/Notion/Slack/PM/Work Reviewer) 을 한국어 마크다운으로 출력', () => {
    const output = formatContextSummary(summary);
    expect(output).toContain('*컨텍스트 재수집 결과*');
    expect(output).toContain('Issue 3건 / PR 1건');
    expect(output).toContain('활성 task 2건');
    expect(output).toContain('본인 멘션 5건');
    expect(output).toContain('직전 오늘 계획*: 2026-04-26');
    expect(output).toContain('직전 업무 정리*: 2026-04-26');
  });

  it('GitHub fetch 실패 시 ⚠ 라인 노출 + Notion/Slack 은 그대로', () => {
    const output = formatContextSummary({
      ...summary,
      github: { fetchSucceeded: false, issueCount: 0, pullRequestCount: 0 },
    });
    expect(output).toContain('⚠ 수집 실패');
    expect(output).toContain('활성 task 2건');
  });

  it('직전 plan/worklog 없으면 "없음" 라인 노출', () => {
    const output = formatContextSummary({
      ...summary,
      previousPlan: null,
      previousWorklog: null,
    });
    expect(output).toContain('직전 오늘 계획*: 없음');
    expect(output).toContain('직전 업무 정리*: 없음');
  });
});

describe('formatQuotaStats (OPS-1)', () => {
  it('rows 가 비어있으면 "기록 없음" 안내 문구', () => {
    const result: QuotaStatsResult = {
      range: 'TODAY',
      sinceIso: '2026-04-26T12:00:00.000Z',
      rows: [],
      totals: { count: 0, totalDurationMs: 0 },
      pmContext: {
        pmRunCount: 0,
        totalInboxItems: 0,
        pmRunsWithInbox: 0,
        totalSimilarPlans: 0,
        pmRunsWithSimilar: 0,
      },
    };
    const output = formatQuotaStats(result);
    expect(output).toContain('최근 24시간');
    expect(output).toContain('실행 기록이 없어요');
  });

  it('provider 별 count 내림차순으로 출력 + 합계 라인', () => {
    const result: QuotaStatsResult = {
      range: 'WEEK',
      sinceIso: '2026-04-20T12:00:00.000Z',
      rows: [
        {
          cliProvider: 'claude-cli',
          count: 3,
          avgDurationMs: 20_000,
          totalDurationMs: 60_000,
        },
        {
          cliProvider: 'codex-cli',
          count: 5,
          avgDurationMs: 12_000,
          totalDurationMs: 60_000,
        },
      ],
      totals: { count: 8, totalDurationMs: 120_000 },
      pmContext: {
        pmRunCount: 8,
        totalInboxItems: 4,
        pmRunsWithInbox: 2,
        totalSimilarPlans: 6,
        pmRunsWithSimilar: 3,
      },
    };
    const output = formatQuotaStats(result);

    expect(output).toContain('최근 7일');
    expect(output).toContain('기본 처리: 5회');
    expect(output).toContain('예비 처리: 3회');
    expect(output.indexOf('기본 처리')).toBeLessThan(
      output.indexOf('예비 처리'),
    );
    expect(output).not.toContain('codex-cli');
    expect(output).not.toContain('claude-cli');
    expect(output).toContain('*합계*: 8회');
    // 120_000 ms = 2.0분
    expect(output).toContain('총 2.0분');
  });
});
