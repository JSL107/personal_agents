import { getTodayKstDate } from '../../common/util/kst-date.util';
import { autopilotTaskIncidentKey } from '../../notification/domain/notification.type';
import { PREVIEW_KIND } from '../../preview-gate/domain/preview-action.type';
import { AUTOPILOT_PLAYBOOK } from '../domain/autopilot.playbook';
import { PlaybookEntry } from '../domain/playbook.type';
import {
  AutopilotAllTasksFailedError,
  AutopilotOrchestrator,
  NOTIFY_OWNER_TASK_IDS,
  THREAD_UNDER_GROUP,
} from './autopilot.orchestrator';

const T0_ENTRY: PlaybookEntry = {
  id: 'weekly-summary',
  taskId: 'weekly-summary',
  trigger: { kind: 'CRON', schedule: '0 19 * * *', timezone: 'Asia/Seoul' },
  riskTier: 'T0_AUTO',
};

const makeEntry = (id: string, taskId: string): PlaybookEntry => ({
  id,
  taskId,
  trigger: { kind: 'CRON', schedule: '0 19 * * *', timezone: 'Asia/Seoul' },
  riskTier: 'T0_AUTO',
});

const makeTask = (id: string, result: unknown) => ({
  id,
  run: jest.fn().mockResolvedValue(result),
});

describe('AutopilotOrchestrator', () => {
  // 멘션 대상 목록은 문자열이라, playbook 에서 taskId 가 바뀌거나 오타가 나면 대조 없이는
  // 에러 하나 없이 그 task 의 멘션만 사라진다 — 시세 알림이 조용해지고 아무도 모른다.
  // 조용한 실패를 막는 대조다.
  it('멘션 대상 taskId 는 모두 playbook 에 실재한다', () => {
    const playbookTaskIds = new Set(
      AUTOPILOT_PLAYBOOK.map((entry) => entry.taskId),
    );
    const missing = [...NOTIFY_OWNER_TASK_IDS].filter(
      (taskId) => !playbookTaskIds.has(taskId),
    );
    expect(missing).toEqual([]);
  });

  describe('채널 통수 줄이기 — 다른 본문의 댓글로 단다', () => {
    const okGuard = () =>
      ({
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      }) as never;

    // 그룹 키가 바뀌면 대조 없이 조용히 채널 본문으로 돌아간다(멘션 목록과 같은 위험).
    it('댓글 대상 그룹·부모 그룹은 모두 playbook 의 digestGroup 에 실재한다', () => {
      const groups = new Set(
        AUTOPILOT_PLAYBOOK.map((entry) => entry.digestGroup).filter(Boolean),
      );
      for (const [child, parent] of Object.entries(THREAD_UNDER_GROUP)) {
        expect(groups).toContain(child);
        expect(groups).toContain(parent);
      }
    });

    it('정오 그룹은 그날 아침 본문의 댓글로 나가고, 판정 버튼·상세도 같은 스레드에 단다', async () => {
      const task = makeTask('po-shadow', {
        skip: false,
        summaryText: 'PO',
        detailText: 'PO_DETAIL',
        runVerdicts: [{ agentRunId: 9, facets: ['po_first_action'] }],
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: 'REPLY_TS' });
      const findFirstTopLevelMessageTs = jest
        .fn()
        .mockResolvedValue('MORNING_TS');
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        okGuard(),
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
        undefined,
        { findFirstTopLevelMessageTs } as never,
      );

      await orchestrator.runGroup(
        'noon',
        [makeEntry('po-shadow', 'po-shadow')],
        'U1',
        'C1',
      );

      const firedAtKst = getTodayKstDate();
      expect(findFirstTopLevelMessageTs).toHaveBeenCalledWith({
        kind: 'autopilot:morning',
        target: 'C1',
        since: new Date(`${firedAtKst}T00:00:00+09:00`),
      });
      // 본문·버튼·상세 모두 아침 스레드 — 댓글의 ts(REPLY_TS)로 스레드를 새로 열지 않는다.
      expect(postMessage).toHaveBeenCalledTimes(3);
      for (const [input] of postMessage.mock.calls) {
        expect(input.threadTs).toBe('MORNING_TS');
      }
      expect(postMessage.mock.calls[0][0].text).toBe('PO');
    });

    it('아침 본문을 못 찾거나 조회가 실패하면 종전대로 채널 본문으로 낸다', async () => {
      for (const lookup of [
        jest.fn().mockResolvedValue(null),
        jest.fn().mockRejectedValue(new Error('db down')),
      ]) {
        const task = makeTask('po-shadow', { skip: false, summaryText: 'PO' });
        const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });
        const orchestrator = new AutopilotOrchestrator(
          [task] as never,
          { postMessage } as never,
          okGuard(),
          { execute: jest.fn() } as never,
          { attachSlackMessage: jest.fn() } as never,
          undefined,
          { findFirstTopLevelMessageTs: lookup } as never,
        );

        await orchestrator.runGroup(
          'noon',
          [makeEntry('po-shadow', 'po-shadow')],
          'U1',
          'C1',
        );

        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(postMessage.mock.calls[0][0].threadTs).toBeUndefined();
      }
    });

    it('다른 그룹은 부모 본문을 찾지 않는다', async () => {
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'E',
      });
      const findFirstTopLevelMessageTs = jest.fn();
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        okGuard(),
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
        undefined,
        { findFirstTopLevelMessageTs } as never,
      );

      await orchestrator.runGroup('evening', [T0_ENTRY], 'U1', 'C1');

      expect(findFirstTopLevelMessageTs).not.toHaveBeenCalled();
      expect(postMessage.mock.calls[0][0].threadTs).toBeUndefined();
    });

    it('승인 카드는 그 회차 본문의 댓글로 달고, 본문에 카드가 있다는 줄을 붙인다', async () => {
      const task = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: '마감',
        previews: [
          {
            kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
            payload: { pageId: 'p1' },
            previewText: '블로그',
          },
          {
            kind: PREVIEW_KIND.BLOG_GITHUB_PUBLISH,
            payload: { pageId: 'p2' },
            previewText: 'GitHub',
          },
        ],
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: 'EVENING_TS' });
      const postPreviewMessage = jest
        .fn()
        .mockResolvedValue({ channelId: 'C1', messageTs: 'CARD_TS' });
      const attachSlackMessage = jest.fn();
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage, postPreviewMessage } as never,
        okGuard(),
        { execute: jest.fn().mockResolvedValue({ id: 'pa1' }) } as never,
        { attachSlackMessage } as never,
      );

      await orchestrator.runGroup(
        'evening',
        [makeEntry('evening-retro-publish', 'evening-retro-publish')],
        'U1',
        'C1',
      );

      expect(postMessage.mock.calls[0][0].text).toBe(
        '마감\n\n✋ 승인 카드 2장 — 이 메시지 댓글에 있습니다',
      );
      expect(postPreviewMessage).toHaveBeenCalledTimes(2);
      for (const [input] of postPreviewMessage.mock.calls) {
        expect(input).toMatchObject({ target: 'C1', threadTs: 'EVENING_TS' });
      }
      // 카드 갱신 좌표는 댓글 메시지 그대로 저장된다(chat.update 는 댓글에도 동작).
      expect(attachSlackMessage).toHaveBeenCalledWith({
        id: 'pa1',
        slackChannelId: 'C1',
        slackMessageTs: 'CARD_TS',
        slackThreadTs: 'EVENING_TS',
      });
    });

    it('본문 없이 카드만 낸 회차는 종전대로 채널에 카드를 낸다', async () => {
      const task = makeTask('preference-learning', {
        skip: true,
        preview: {
          kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
          payload: { pageId: 'p1' },
          previewText: '카드',
        },
      });
      const postMessage = jest.fn();
      const postPreviewMessage = jest
        .fn()
        .mockResolvedValue({ channelId: 'C1', messageTs: '1.1' });
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage, postPreviewMessage } as never,
        okGuard(),
        { execute: jest.fn().mockResolvedValue({ id: 'pa1' }) } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await orchestrator.runGroup(
        'preference-learning',
        [makeEntry('preference-learning', 'preference-learning')],
        'U1',
        'C1',
      );

      expect(postMessage).not.toHaveBeenCalled();
      expect(postPreviewMessage.mock.calls[0][0].threadTs).toBeUndefined();
    });
  });

  it('단일 항목 그룹 정상 → 1 task 실행, 1 발송', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

    expect(task.run).toHaveBeenCalledWith(
      expect.objectContaining({ ownerSlackUserId: 'U1' }),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: '본문',
      }),
    );
    expect(acquireOnce).toHaveBeenCalledTimes(1);
  });

  it('정상 반환만 task 사건의 복구를 발행하고 skip 은 제외한다', async () => {
    const successfulTask = makeTask('weekly-summary', {
      skip: false,
      summaryText: '성공',
    });
    const skippedTask = makeTask('blog-revision-report', { skip: true });
    const publishRecovery = jest.fn();
    const orchestrator = new AutopilotOrchestrator(
      [successfulTask, skippedTask] as never,
      { postMessage: jest.fn().mockResolvedValue({ ts: undefined }) } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
      { publishRecovery } as never,
    );

    await orchestrator.runGroup(
      'mixed',
      [
        makeEntry('weekly-summary', 'weekly-summary'),
        makeEntry('blog-revision-report', 'blog-revision-report'),
      ],
      'U1',
      'C1',
    );

    expect(publishRecovery).toHaveBeenCalledTimes(1);
    expect(publishRecovery).toHaveBeenCalledWith(
      autopilotTaskIncidentKey('weekly-summary'),
    );
  });

  it('끝까지 실행한 빈 회차는 복구를 발행하고 일반 skip은 발행하지 않는다', async () => {
    const tasks = [
      makeTask('weekly-summary', { skip: true, emptyReason: '보고 없음' }),
      makeTask('blog-revision-report', { skip: true }),
    ];
    const publishRecovery = jest.fn();
    const orchestrator = new AutopilotOrchestrator(
      tasks as never,
      {
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      } as never,
      { isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
      { publishRecovery } as never,
    );

    await orchestrator.runGroup(
      'mixed',
      [T0_ENTRY, makeEntry('blog-revision-report', 'blog-revision-report')],
      'U1',
      'C1',
    );

    expect(publishRecovery).toHaveBeenCalledTimes(1);
    expect(publishRecovery).toHaveBeenCalledWith(
      autopilotTaskIncidentKey('weekly-summary'),
    );
  });

  // 채널 카드는 알림이 없으면 읽히지 않고 흘러간다 — 멘션 대상 task 는 채널에 owner 멘션을
  // 붙이고, 이미 본인에게 가는 DM 에는 붙이지 않는다(같은 알림이 두 번 울린다).
  // 멘션 대상이 아닌 task 는 채널에서도 붙지 않으므로, DM 구분을 재려면 멘션 대상으로 재야 한다.
  it('owner DM 타깃에는 멘션을 붙이지 않는다', async () => {
    const task = makeTask('stock-monitor', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'stock-monitor',
      [makeEntry('stock-monitor', 'stock-monitor')],
      'U1',
      'U1',
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'U1', text: '본문' }),
    );
  });

  // 멘션 정책의 두 축을 한 쌍으로 고정한다. 모든 채널 발송에 멘션을 붙이던 동안 알림이
  // 과해져, 정작 울려야 하는 것까지 함께 무시됐다(최근 7일 실측: 자율 실행 984건 중
  // 울려야 했던 것 87건 = 8.8%). 늦게 보면 값이 사라지는 task 만 멘션을 남긴다.
  it('멘션 대상 task 는 채널 발송에 멘션을 붙인다', async () => {
    const task = makeTask('stock-monitor', {
      skip: false,
      summaryText: '급락 감지',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'stock-monitor',
      [makeEntry('stock-monitor', 'stock-monitor')],
      'U1',
      'C1',
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: '<@U1>\n급락 감지',
      }),
    );
  });

  // OR 집계가 이번 설계의 핵심 판단이다 — 한 메시지에 여러 task 요약이 합쳐지므로 item 단위로
  // 멘션을 붙일 자리가 없고, 하나라도 대상이면 메시지 전체에 붙인다. 단일 task 그룹만으로는
  // 집계 방향이 뒤집혀도(some → every) 통과하므로 섞인 그룹으로 고정한다.
  it('멘션 대상과 비대상이 한 그룹에 섞이면 멘션을 붙인다', async () => {
    const quiet = makeTask('weekly-summary', {
      skip: false,
      summaryText: '조용',
    });
    const loud = makeTask('stock-monitor', {
      skip: false,
      summaryText: '급락',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const orchestrator = new AutopilotOrchestrator(
      [quiet, loud] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'mixed',
      [
        makeEntry('weekly-summary', 'weekly-summary'),
        makeEntry('stock-monitor', 'stock-monitor'),
      ],
      'U1',
      'C1',
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: '<@U1>\n조용\n\n────────\n\n급락',
      }),
    );
  });

  it('부분 실패 회차는 성공 요약만 채널에 보내고 실패는 사건으로 발행한다', async () => {
    const ok = makeTask('weekly-summary', { skip: false, summaryText: '성공' });
    const broken = {
      id: 'po-shadow',
      run: jest.fn().mockRejectedValue(new Error('모델 응답 파싱 실패')),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const publishCronFailure = jest.fn();
    const orchestrator = new AutopilotOrchestrator(
      [ok, broken] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
      { publishCronFailure, publishRecovery: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'partial',
      [
        makeEntry('weekly-summary', 'weekly-summary'),
        makeEntry('po-shadow', 'po-shadow'),
      ],
      'U1',
      'C1',
    );

    const [sent] = postMessage.mock.calls[0]!;
    expect(sent.text).toBe('성공');
    expect(publishCronFailure).toHaveBeenCalledWith({
      cronName: 'Autopilot task po-shadow',
      incidentKey: autopilotTaskIncidentKey('po-shadow'),
      ownerSlackUserId: 'U1',
      errorMessage: '모델 응답 파싱 실패',
    });
  });

  it('멘션 대상이 아닌 task 는 채널 발송에도 멘션을 붙이지 않는다', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'C1', text: '본문' }),
    );
  });

  describe('unfurlLinks — 링크가 여러 개인 목록형 카드가 미리보기에 묻히지 않게 한다', () => {
    const runWith = async (
      results: { skip: false; summaryText: string; unfurlLinks?: boolean }[],
    ): Promise<jest.Mock> => {
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const tasks = results.map((result, index) => {
        return makeTask(
          index === 0 ? 'weekly-summary' : 'blog-revision-report',
          result,
        );
      });
      const orchestrator = new AutopilotOrchestrator(
        tasks as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );
      const entries = tasks.map((_, index) => {
        return index === 0
          ? makeEntry('weekly-summary', 'weekly-summary')
          : makeEntry('blog-revision-report', 'blog-revision-report');
      });
      await orchestrator.runGroup('evening', entries, 'U1', 'C1');
      return postMessage;
    };

    it('task 가 끄기를 요청하면 발송에 그대로 전달한다', async () => {
      const postMessage = await runWith([
        { skip: false, summaryText: '본문', unfurlLinks: false },
      ]);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ unfurlLinks: false }),
      );
    });

    it('아무도 요청하지 않으면 옵션을 붙이지 않는다 — 기존 발송은 그대로다', async () => {
      const postMessage = await runWith([{ skip: false, summaryText: '본문' }]);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          target: 'C1',
          text: '본문',
        }),
      );
    });

    it('요약이 합쳐질 때 한 항목만 요청해도 끈다 — 설정은 메시지 단위다', async () => {
      // 켜 둔 채 합치면 그 항목의 링크가 펼쳐져, 끄려던 이유가 그대로 남는다.
      const postMessage = await runWith([
        { skip: false, summaryText: 'A' },
        { skip: false, summaryText: 'B', unfurlLinks: false },
      ]);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ unfurlLinks: false }),
      );
    });
  });

  // 채널에 종목별 내역이 먼저 쌓이면 그날의 결론이 스크롤 아래로 밀린다. 그림과 헤드라인을
  // 앞에 세우고 본문을 답글로 내리는 배치를 순서까지 고정한다 — 순서가 뒤집히면 채널에
  // 남는 것이 달라지는데, 그 차이는 발송이 성공하는 한 어떤 에러로도 드러나지 않는다.
  describe('그림을 메인으로, 본문을 스레드로', () => {
    const IMAGE = {
      png: Buffer.from('png'),
      filename: 'paper-return-2026-09-22.png',
      title: '모의투자 수익률 — 2026-09-22',
    };
    const HEADLINE =
      '*모의투자 장마감 평가 — 2026-09-22*\n• LONG_TERM 100원 · *-1.25%*';

    const runWith = async ({
      uploadImageFile,
      results,
      target = 'C1',
      postMessage = jest.fn().mockResolvedValue({ ts: '111.222' }),
    }: {
      uploadImageFile: jest.Mock;
      results?: unknown[];
      target?: string;
      postMessage?: jest.Mock;
    }) => {
      const taskResults = results ?? [
        {
          skip: false,
          summaryText: '종목별 내역',
          headlineText: HEADLINE,
          detailImage: IMAGE,
        },
      ];
      const tasks = taskResults.map((result, index) =>
        makeTask(
          index === 0 ? 'weekly-summary' : 'blog-revision-report',
          result,
        ),
      );
      const entries = taskResults.map((_, index) =>
        index === 0
          ? T0_ENTRY
          : makeEntry('blog-revision-report', 'blog-revision-report'),
      );
      const uploadImage = jest.fn().mockResolvedValue({ fileId: undefined });
      const orchestrator = new AutopilotOrchestrator(
        tasks as never,
        { postMessage, uploadImage, uploadImageFile } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          isDone: jest.fn().mockResolvedValue(false),
          release: jest.fn().mockResolvedValue(undefined),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );
      await orchestrator.runGroup('weekly-summary', entries, 'U1', target);
      return { postMessage, uploadImage };
    };

    it('헤드라인과 그림이 메인, 요약은 스레드 댓글로 내려간다', async () => {
      const uploadImageFile = jest.fn().mockResolvedValue({ fileId: 'F1' });
      const { postMessage, uploadImage } = await runWith({ uploadImageFile });

      expect(uploadImageFile).toHaveBeenCalledWith(
        expect.objectContaining({
          png: IMAGE.png,
          filename: IMAGE.filename,
          title: IMAGE.title,
        }),
      );
      expect(postMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          target: 'C1',
          text: HEADLINE,
          image: { fileId: 'F1', altText: IMAGE.title },
        }),
      );
      expect(postMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          target: 'C1',
          text: '종목별 내역',
          threadTs: '111.222',
        }),
      );
      // 메인에 실린 그림을 스레드에 또 올리면 같은 그림이 두 번 뜬다.
      expect(uploadImage).not.toHaveBeenCalled();
    });

    // 슬랙 파일의 접근 권한은 그 파일이 공유된 대화를 따라간다 — 한 번 올린 id 를 다른
    // 채널 메시지에 실으면 그 채널 사람들에게는 빈 자리가 뜬다. 에러가 나지 않는 유실이라
    // 테스트로만 잡힌다.
    it('target 이 여럿이면 채널마다 파일을 따로 올린다', async () => {
      const uploadImageFile = jest
        .fn()
        .mockResolvedValueOnce({ fileId: 'F1' })
        .mockResolvedValueOnce({ fileId: 'F2' });
      const { postMessage } = await runWith({
        uploadImageFile,
        target: 'C1,C2',
      });

      expect(uploadImageFile).toHaveBeenCalledTimes(2);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          target: 'C1',
          image: { fileId: 'F1', altText: IMAGE.title },
        }),
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          target: 'C2',
          image: { fileId: 'F2', altText: IMAGE.title },
        }),
      );
    });

    it('업로드가 실패하면 종전 배치로 물러서고 보고는 그대로 나간다', async () => {
      const uploadImageFile = jest
        .fn()
        .mockRejectedValue(new Error('missing_scope'));
      const { postMessage, uploadImage } = await runWith({ uploadImageFile });

      expect(postMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          target: 'C1',
          text: '종목별 내역',
        }),
      );
      expect(uploadImage).toHaveBeenCalledWith(
        expect.objectContaining({ target: 'C1', threadTs: '111.222' }),
      );
    });

    // 업로드가 성공해도 슬랙이 이미지 블록을 거부할 수 있다(`invalid_blocks`, 파일 접근
    // 불가 등). 그때 보고 전체가 실패하면 그림 하나 때문에 그날 수익률을 잃는다 —
    // 업로드 실패에 둔 것과 같은 원칙을 발송에도 건다.
    it('그림을 실은 메인 발송이 실패하면 그림 없이 다시 보낸다', async () => {
      const uploadImageFile = jest.fn().mockResolvedValue({ fileId: 'F1' });
      const postMessage = jest
        .fn()
        .mockRejectedValueOnce(new Error('invalid_blocks'))
        .mockResolvedValue({ ts: '111.222' });
      const { uploadImage } = await runWith({ uploadImageFile, postMessage });

      expect(postMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          image: { fileId: 'F1', altText: IMAGE.title },
        }),
      );
      // 그림을 빼고 종전 배치(요약이 메인)로 다시 보낸다.
      expect(postMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          target: 'C1',
          text: '종목별 내역',
        }),
      );
      // 배치가 되돌아갔으므로 그림은 스레드로 간다 — 요약도 스레드로 내리면 중복이 된다.
      expect(uploadImage).toHaveBeenCalledWith(
        expect.objectContaining({ threadTs: '111.222' }),
      );
      expect(postMessage).toHaveBeenCalledTimes(2);
    });

    // 그림이 메인인 회차의 요약은 스레드가 유일한 자리다. 멱등 가드는 메인 발송 성공으로
    // 이미 소비돼 재시도가 오지 않으므로, 삼키면 종목별 내역이 그날 통째로 사라진다.
    it('스레드 요약이 실패하면 채널에 대신 붙인다 — 유실 대신 중복', async () => {
      const uploadImageFile = jest.fn().mockResolvedValue({ fileId: 'F1' });
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: '111.222' })
        .mockRejectedValueOnce(new Error('rate_limited'))
        .mockResolvedValue({ ts: '333.444' });

      await runWith({ uploadImageFile, postMessage });

      // 1) 헤드라인+그림 메인 2) 스레드 요약(실패) 3) 같은 요약을 채널로
      expect(postMessage).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          target: 'C1',
          text: '종목별 내역',
        }),
      );
      expect(postMessage).toHaveBeenCalledTimes(3);
    });

    // 뒤집지 않은 회차의 상세는 종전대로 삼킨다 — 요약이 이미 메인으로 나가 있어
    // 채널에 같은 글을 또 붙일 이유가 없다.
    it('뒤집지 않은 회차의 상세 실패는 채널로 재발송하지 않는다', async () => {
      const uploadImageFile = jest.fn();
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: '111.222' })
        .mockRejectedValueOnce(new Error('rate_limited'));

      await runWith({
        uploadImageFile,
        postMessage,
        results: [
          { skip: false, summaryText: '요약', detailText: '상세 전문' },
        ],
      });

      expect(postMessage).toHaveBeenCalledTimes(2);
    });

    // 저녁 daily-eval 은 메인에 건수 한 줄만 두고 Wins·Blockers 를 상세에만 싣는다.
    // 그 상세를 삼키면 그날 평가 내용이 Slack 에서 통째로 사라진다.
    it('상세가 유일한 사본이면 스레드 실패 시 채널에 대신 붙인다', async () => {
      const uploadImageFile = jest.fn();
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: '111.222' })
        .mockRejectedValueOnce(new Error('rate_limited'))
        .mockResolvedValue({ ts: '333.444' });

      await runWith({
        uploadImageFile,
        postMessage,
        results: [
          {
            skip: false,
            summaryText: '건수 한 줄',
            detailText: 'Wins·Blockers 본문',
            detailIsOnlyCopy: true,
          },
        ],
      });

      expect(postMessage).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          target: 'C1',
          text: 'Wins·Blockers 본문',
        }),
      );
      expect(postMessage).toHaveBeenCalledTimes(3);
    });

    it('상세가 유일한 사본이면 메인 ts 가 없어도 채널에 올린다', async () => {
      const uploadImageFile = jest.fn();
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });

      await runWith({
        uploadImageFile,
        postMessage,
        results: [
          {
            skip: false,
            summaryText: '건수 한 줄',
            detailText: 'Wins·Blockers 본문',
            detailIsOnlyCopy: true,
          },
        ],
      });

      expect(postMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          target: 'C1',
          text: 'Wins·Blockers 본문',
        }),
      );
      expect(postMessage).toHaveBeenCalledTimes(2);
    });

    it('표시 없는 상세는 메인 ts 가 없어도 채널에 올리지 않는다 — 종전 동작', async () => {
      const uploadImageFile = jest.fn();
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });

      await runWith({
        uploadImageFile,
        postMessage,
        results: [
          { skip: false, summaryText: '요약', detailText: '상세 전문' },
        ],
      });

      expect(postMessage).toHaveBeenCalledTimes(1);
    });

    it('그림 없이 보낸 재시도까지 실패하면 발송 실패로 올린다', async () => {
      const uploadImageFile = jest.fn().mockResolvedValue({ fileId: 'F1' });
      const postMessage = jest
        .fn()
        .mockRejectedValue(new Error('channel_not_found'));

      await expect(runWith({ uploadImageFile, postMessage })).rejects.toThrow(
        'channel_not_found',
      );
    });

    it('헤드라인이 없으면 뒤집지 않는다 — 그림은 종전대로 스레드', async () => {
      const uploadImageFile = jest.fn();
      const { postMessage, uploadImage } = await runWith({
        uploadImageFile,
        results: [
          { skip: false, summaryText: '종목별 내역', detailImage: IMAGE },
        ],
      });

      expect(uploadImageFile).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          target: 'C1',
          text: '종목별 내역',
        }),
      );
      expect(uploadImage).toHaveBeenCalledTimes(1);
    });

    // 여러 task 요약이 한 메시지로 합쳐지는 회차에서 뒤집으면, 채널에 남는 헤드라인이
    // 한 task 의 것뿐이라 나머지 task 의 요약이 답글로 숨는다.
    it('요약이 둘 이상인 그룹은 뒤집지 않는다', async () => {
      const uploadImageFile = jest.fn();
      const { postMessage, uploadImage } = await runWith({
        uploadImageFile,
        results: [
          {
            skip: false,
            summaryText: '종목별 내역',
            headlineText: HEADLINE,
            detailImage: IMAGE,
          },
          { skip: false, summaryText: '다른 워커 요약' },
        ],
      });

      expect(uploadImageFile).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          target: 'C1',
          text: '종목별 내역\n\n────────\n\n다른 워커 요약',
        }),
      );
      expect(uploadImage).toHaveBeenCalledTimes(1);
    });
  });

  it('2항목 그룹 → task 2개 실행, postMessage 1회(구분자 포함)', async () => {
    const taskA = makeTask('weekly-summary', { skip: false, summaryText: 'A' });
    const taskB = makeTask('blog-revision-report', {
      skip: false,
      summaryText: 'B',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA, taskB] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    const e1 = makeEntry('weekly-summary', 'weekly-summary');
    const e2 = makeEntry('blog-revision-report', 'blog-revision-report');
    await orchestrator.runGroup('evening', [e1, e2], 'U1', 'C1');

    expect(taskA.run).toHaveBeenCalledTimes(1);
    expect(taskB.run).toHaveBeenCalledTimes(1);
    expect(acquireOnce).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const sentText: string = postMessage.mock.calls[0][0].text;
    expect(sentText).toContain('A');
    expect(sentText).toContain('B');
    expect(sentText).toContain('────────');
  });

  it('그룹 내 일부 skip → 비-skip summaryText 만 발송', async () => {
    const taskA = makeTask('weekly-summary', { skip: true });
    const taskB = makeTask('blog-revision-report', {
      skip: false,
      summaryText: 'B',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA, taskB] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    const e1 = makeEntry('weekly-summary', 'weekly-summary');
    const e2 = makeEntry('blog-revision-report', 'blog-revision-report');
    await orchestrator.runGroup('evening', [e1, e2], 'U1', 'C1');

    expect(postMessage).toHaveBeenCalledTimes(1);
    const sentText: string = postMessage.mock.calls[0][0].text;
    expect(sentText).not.toContain('A');
    expect(sentText).toContain('B');
  });

  it('전부 skip → 정상 종료하고 postMessage 0회', async () => {
    const taskA = makeTask('weekly-summary', { skip: true });
    const postMessage = jest.fn();
    const orchestrator = new AutopilotOrchestrator(
      [taskA] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup('evening', [T0_ENTRY], 'U1', 'C1'),
    ).resolves.toBeUndefined();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('다중 타깃 + 그룹 → 합친 텍스트를 각 타깃에 발송, acquireOnce 1회', async () => {
    const taskA = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1, C2');

    expect(acquireOnce).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: '본문',
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C2',
        text: '본문',
      }),
    );
  });

  it('그룹 내 한 task 가 throw 해도 다른 task 발송 + 그룹 성공 (실패 격리)', async () => {
    const taskA = makeTask('weekly-summary', {
      skip: false,
      summaryText: 'A 정상',
    });
    const taskB = {
      id: 'blog-revision-report',
      run: jest
        .fn()
        .mockRejectedValue(
          new Error('모델 응답을 JSON 으로 파싱하지 못했습니다.'),
        ),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA, taskB] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    const e1 = makeEntry('weekly-summary', 'weekly-summary');
    const e2 = makeEntry('blog-revision-report', 'blog-revision-report');

    // 한 task 실패가 그룹/cron 전체를 죽이지 않는다 (throw 안 함).
    await expect(
      orchestrator.runGroup('evening', [e1, e2], 'U1', 'C1'),
    ).resolves.toBeUndefined();

    // 정상 task 만 채널에 남는다.
    expect(postMessage).toHaveBeenCalledTimes(1);
    const sentText: string = postMessage.mock.calls[0][0].text;
    expect(sentText).toContain('A 정상');
    expect(sentText).not.toContain('blog-revision-report');
  });

  it('그룹 내 모든 task 실패 → 채널 발송 없이 전용 오류를 던지고 가드를 소비하지 않는다', async () => {
    const taskA = {
      id: 'weekly-summary',
      run: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup(
        'evening',
        [makeEntry('weekly-summary', 'weekly-summary')],
        'U1',
        ' C1, , C2 ',
        'repeat:evening:1',
      ),
    ).rejects.toBeInstanceOf(AutopilotAllTasksFailedError);
    expect(postMessage).not.toHaveBeenCalled();
    expect(acquireOnce).not.toHaveBeenCalled();
  });

  it('skip + task 실패로 전달 산출물이 없으면 재시도를 위해 throw하고 가드를 소비하지 않는다', async () => {
    const skippedTask = makeTask('evening-retro-publish', { skip: true });
    const failedTask = {
      id: 'weekly-summary',
      run: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [skippedTask, failedTask] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup(
        'evening',
        [
          makeEntry('evening-retro-publish', 'evening-retro-publish'),
          makeEntry('weekly-summary', 'weekly-summary'),
        ],
        'U1',
        'C1',
      ),
    ).rejects.toThrow('Autopilot: 실행한 모든 task 가 실패했습니다.');

    expect(postMessage).not.toHaveBeenCalled();
    expect(acquireOnce).not.toHaveBeenCalled();
  });

  it('전멸 실패는 owner DM 타깃에도 직접 메시지를 보내지 않는다', async () => {
    const failedTask = {
      id: 'weekly-summary',
      run: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [failedTask] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup(
        'evening',
        [makeEntry('weekly-summary', 'weekly-summary')],
        'U1',
        'U1',
      ),
    ).rejects.toThrow('Autopilot: 실행한 모든 task 가 실패했습니다.');

    expect(postMessage).not.toHaveBeenCalled();
  });

  it('preview 산출물 + task 실패 → preview를 전달하고 그룹은 성공한다', async () => {
    const previewTask = {
      id: 'evening-retro-publish',
      run: jest.fn().mockResolvedValue({
        skip: true,
        preview: {
          kind: 'EVENING_BLOG_PUBLISH',
          payload: {},
          previewText: '발행 후보',
        },
      }),
    };
    const failedTask = {
      id: 'weekly-summary',
      run: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const postPreviewMessage = jest
      .fn()
      .mockResolvedValue({ channelId: 'C1', messageTs: '1.2' });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [previewTask, failedTask] as never,
      { postMessage, postPreviewMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn().mockResolvedValue({ id: 'PV1' }) } as never,
      { attachSlackMessage: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(
      orchestrator.runGroup(
        'evening',
        [
          makeEntry('evening-retro-publish', 'evening-retro-publish'),
          makeEntry('weekly-summary', 'weekly-summary'),
        ],
        'U1',
        'C1',
      ),
    ).resolves.toBeUndefined();

    // 카드를 무엇으로 그릴지는 preview-gate 가 소유하는 PreviewCardMessage 한 묶음으로 넘어간다 —
    // 경력 반영 카드에만 묶음별 "작업 맥락" 입력칸이 붙고, 그 개수·라벨·기존 값이 전부
    // payload 에서 나오기 때문이다.
    expect(postPreviewMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        preview: {
          id: 'PV1',
          kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
          previewText: '발행 후보',
          payload: {},
        },
      }),
    );
    expect(acquireOnce).toHaveBeenCalledTimes(1);
  });

  it('전멸 실패 시 Slack 발송을 시도하지 않고 가드를 소비하지 않는다', async () => {
    const taskA = {
      id: 'weekly-summary',
      run: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const postMessage = jest
      .fn()
      .mockRejectedValue(new Error('Slack API 일시 오류'));
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA] as never,
      { postMessage } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup(
        'evening',
        [makeEntry('weekly-summary', 'weekly-summary')],
        'U1',
        'C1',
        'repeat:evening:2',
      ),
    ).rejects.toThrow('Autopilot: 실행한 모든 task 가 실패했습니다.');

    expect(postMessage).not.toHaveBeenCalled();
    expect(acquireOnce).not.toHaveBeenCalled();
  });

  it('미등록 taskId → throw', async () => {
    const orchestrator = new AutopilotOrchestrator(
      [] as never,
      { postMessage: jest.fn() } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );
    await expect(
      orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1'),
    ).rejects.toThrow(/task 미등록/);
  });

  it('멱등 2회차(acquireOnce=false) → 발송 skip', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn();
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(false),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('T1_PREVIEW + preview 페이로드 → CreatePreview + postPreviewMessage(버튼)', async () => {
    const previewTask = {
      id: 'docs-sync-audit',
      run: jest.fn().mockResolvedValue({
        skip: false,
        preview: {
          kind: 'DOCS_AUDIT_PR',
          payload: { files: [] },
          previewText: 'pv',
        },
      }),
    };
    const createPreview = {
      execute: jest.fn().mockResolvedValue({ id: 'PV1' }),
    };
    const slackNotifier = {
      postMessage: jest.fn().mockResolvedValue({ ts: undefined }),
      postPreviewMessage: jest
        .fn()
        .mockResolvedValue({ channelId: 'C1', messageTs: '111.222' }),
    };
    const idempotency = {
      acquireOnce: jest.fn().mockResolvedValue(true),
      isDone: jest.fn().mockResolvedValue(false),
    };
    const previewRepository = {
      attachSlackMessage: jest.fn().mockResolvedValue(undefined),
    };
    const orchestrator = new AutopilotOrchestrator(
      [previewTask] as any,
      slackNotifier as any,
      idempotency as any,
      createPreview as any,
      previewRepository as any,
    );
    await orchestrator.runGroup(
      'docs-sync-audit',
      [
        {
          id: 'docs-sync-audit',
          taskId: 'docs-sync-audit',
          riskTier: 'T1_PREVIEW',
          trigger: {
            kind: 'CRON',
            schedule: '0 11 * * 0',
            timezone: 'Asia/Seoul',
          },
        },
      ] as any,
      'U1',
      'U1',
    );
    expect(createPreview.execute).toHaveBeenCalledTimes(1);
    expect(createPreview.execute.mock.calls[0][0].kind).toBe('DOCS_AUDIT_PR');
    expect(createPreview.execute.mock.calls[0][0].slackUserId).toBe('U1');
    // autopilot preview 는 하루 1회 cron 발화라 TTL 24h — 당일 승인 놓쳐도 다음 발화 직전까지 유효.
    expect(createPreview.execute.mock.calls[0][0].ttlMs).toBe(
      24 * 60 * 60 * 1000,
    );
    expect(slackNotifier.postPreviewMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'U1',
        preview: {
          id: 'PV1',
          kind: PREVIEW_KIND.DOCS_AUDIT_PR,
          previewText: 'pv',
          payload: { files: [] },
        },
      }),
    );
    // preview 발송 후 첫 타깃 좌표(channel/ts)를 저장한다.
    expect(previewRepository.attachSlackMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'PV1',
        slackChannelId: 'C1',
        slackMessageTs: '111.222',
      }),
    );
  });

  it('preview 요청의 개별 TTL을 orchestrator 에 전달한다', async () => {
    const task = {
      id: 'study-applicability',
      run: jest.fn().mockResolvedValue({
        skip: false,
        preview: {
          kind: 'STUDY_APPLY_ISSUE',
          payload: {},
          previewText: 'pv',
          ttlMs: 7 * 24 * 60 * 60 * 1000,
        },
      }),
    };
    const createPreview = {
      execute: jest.fn().mockResolvedValue({ id: 'PV1' }),
    };
    const orchestrator = new AutopilotOrchestrator(
      [task] as any,
      {
        postMessage: jest.fn(),
        postPreviewMessage: jest.fn().mockResolvedValue({}),
      } as any,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as any,
      createPreview as any,
      { attachSlackMessage: jest.fn() } as any,
    );
    await orchestrator.runGroup(
      'study-applicability',
      [
        {
          id: 'study-applicability',
          taskId: 'study-applicability',
          riskTier: 'T1_PREVIEW',
          trigger: {
            kind: 'CRON',
            schedule: '30 10 * * *',
            timezone: 'Asia/Seoul',
          },
        },
      ] as any,
      'U1',
      'U1',
    );
    expect(createPreview.execute.mock.calls[0][0].ttlMs).toBe(
      7 * 24 * 60 * 60 * 1000,
    );
  });

  it('요약은 메인 메시지로, 상세는 같은 스레드 댓글로 발송한다', async () => {
    const taskA = {
      id: 'weekly-summary',
      run: jest.fn().mockResolvedValue({
        skip: false,
        summaryText: 'SA',
        detailText: 'DA',
      }),
    };
    const taskB = {
      id: 'blog-revision-report',
      run: jest.fn().mockResolvedValue({ skip: false, summaryText: 'SB' }),
    };
    const postMessageMock = jest.fn().mockResolvedValue({ ts: 'TS1' });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [taskA, taskB] as never,
      { postMessage: postMessageMock } as never,
      { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    const entryA = makeEntry('weekly-summary', 'weekly-summary');
    const entryB = makeEntry('blog-revision-report', 'blog-revision-report');
    await orchestrator.runGroup('g', [entryA, entryB], 'U1', 'C1');

    // 1) 메인: SA + 구분자 + SB
    expect(postMessageMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        target: 'C1',
        text: 'SA\n\n────────\n\nSB',
      }),
    );
    // 2) 스레드: detailText 있는 A 만, threadTs=TS1
    expect(postMessageMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        target: 'C1',
        text: 'DA',
        threadTs: 'TS1',
      }),
    );
    expect(postMessageMock).toHaveBeenCalledTimes(2);
  });

  describe('실행별 판정 버튼 — 합쳐진 메시지에서도 그 실행에만 귀속된다', () => {
    const buildOrchestrator = (
      tasks: unknown[],
      postMessageMock: jest.Mock,
    ): AutopilotOrchestrator =>
      new AutopilotOrchestrator(
        tasks as never,
        { postMessage: postMessageMock } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

    it('판정을 요청한 task 에만 버튼 댓글을 붙이고, 상세 댓글 뒤에 둔다', async () => {
      const retroTask = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: 'RETRO',
        detailText: 'RETRO_DETAIL',
        runVerdicts: [{ agentRunId: 42, facets: ['retro_problem', 'overall'] }],
      });
      const otherTask = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'EVAL',
        detailText: 'EVAL_DETAIL',
      });
      const postMessageMock = jest.fn().mockResolvedValue({ ts: 'TS1' });
      const orchestrator = buildOrchestrator(
        [otherTask, retroTask],
        postMessageMock,
      );

      await orchestrator.runGroup(
        'evening',
        [
          makeEntry('weekly-summary', 'weekly-summary'),
          makeEntry('evening-retro-publish', 'evening-retro-publish'),
        ],
        'U1',
        'C1',
      );

      const verdictCalls = postMessageMock.mock.calls.filter(
        ([input]) => input.runVerdict,
      );
      expect(verdictCalls).toHaveLength(1);
      expect(verdictCalls[0][0]).toMatchObject({
        target: 'C1',
        threadTs: 'TS1',
        runVerdict: { agentRunId: 42, facets: ['retro_problem', 'overall'] },
      });
      // 요약 본문은 건드리지 않는다 — 메인은 두 요약을 합친 그대로다.
      expect(postMessageMock.mock.calls[0][0]).toMatchObject({
        target: 'C1',
        text: 'EVAL\n\n────────\n\nRETRO',
      });
      // 스레드 순서: 앞 task 상세 → 판정 task 상세(판정할 회고) → 판정 버튼. 회고보다 버튼이 먼저 보이면
      // 무엇을 판정하는지 모른다(2026-10-28 피드백).
      const threadCalls = postMessageMock.mock.calls
        .map(([input]) => input)
        .filter((input) => input.threadTs === 'TS1');
      expect(threadCalls.slice(0, 2).map((input) => input.text)).toEqual([
        'EVAL_DETAIL',
        'RETRO_DETAIL',
      ]);
      expect(threadCalls[2].runVerdict).toBeDefined();
    });

    it('판정 버튼은 그 task 의 상세 바로 뒤에 붙는다 — 뒤 task 의 상세보다 먼저다', async () => {
      const retroTask = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: 'RETRO',
        detailText: 'RETRO_DETAIL',
        runVerdicts: [{ agentRunId: 42, facets: ['overall'] }],
      });
      const otherTask = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'EVAL',
        detailText: 'EVAL_DETAIL',
      });
      const postMessageMock = jest.fn().mockResolvedValue({ ts: 'TS1' });
      await buildOrchestrator([retroTask, otherTask], postMessageMock).runGroup(
        'evening',
        [
          makeEntry('evening-retro-publish', 'evening-retro-publish'),
          makeEntry('weekly-summary', 'weekly-summary'),
        ],
        'U1',
        'C1',
      );

      const threadCalls = postMessageMock.mock.calls
        .map(([input]) => input)
        .filter((input) => input.threadTs === 'TS1');
      expect(
        threadCalls.map((input) => (input.runVerdict ? 'VERDICT' : input.text)),
      ).toEqual(['RETRO_DETAIL', 'VERDICT', 'EVAL_DETAIL']);
    });

    it('한 task 가 실행 여러 개를 판정받으면 실행마다 댓글을 따로, 요청 순서대로 붙인다', async () => {
      const retroTask = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: 'RETRO',
        runVerdicts: [
          { agentRunId: 42, facets: ['overall'] },
          { agentRunId: 7, facets: ['pm_plan'] },
        ],
      });
      const postMessageMock = jest.fn().mockResolvedValue({ ts: 'TS1' });
      await buildOrchestrator([retroTask], postMessageMock).runGroup(
        'evening',
        [makeEntry('evening-retro-publish', 'evening-retro-publish')],
        'U1',
        'C1',
      );

      const verdictCalls = postMessageMock.mock.calls
        .map(([input]) => input)
        .filter((input) => input.runVerdict);
      expect(verdictCalls.map((input) => input.runVerdict.agentRunId)).toEqual([
        42, 7,
      ]);
      // 대체 문구 머리는 그 댓글의 축이 정한다 — 계획 댓글이 "저녁 회고" 로 알림 가지 않게.
      expect(verdictCalls[1].text).toContain('아침 계획');
      expect(verdictCalls.every((input) => input.threadTs === 'TS1')).toBe(
        true,
      );
    });

    it('판정 대상 문장(quote)을 발송 어댑터에 그대로 넘긴다', async () => {
      const retroTask = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: 'RETRO',
        runVerdicts: [
          {
            agentRunId: 42,
            facets: ['retro_problem', 'overall'],
            quote: '윤문된 문제 문장',
          },
        ],
      });
      const postMessageMock = jest.fn().mockResolvedValue({ ts: 'TS1' });
      await buildOrchestrator([retroTask], postMessageMock).runGroup(
        'evening',
        [makeEntry('evening-retro-publish', 'evening-retro-publish')],
        'U1',
        'C1',
      );

      expect(
        postMessageMock.mock.calls.find(([input]) => input.runVerdict)?.[0]
          .runVerdict.quote,
      ).toBe('윤문된 문제 문장');
    });

    it('버튼 발송이 실패해도 그룹은 성공하고 후처리는 그대로 돈다', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const retroTask = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: 'RETRO',
        runVerdicts: [{ agentRunId: 42, facets: ['overall'] }],
        onDelivered,
      });
      const postMessageMock = jest
        .fn()
        .mockImplementation(async (input: { runVerdict?: unknown }) => {
          if (input.runVerdict) {
            throw new Error('invalid_blocks');
          }
          return { ts: 'TS1' };
        });
      const orchestrator = buildOrchestrator([retroTask], postMessageMock);

      await expect(
        orchestrator.runGroup(
          'evening',
          [makeEntry('evening-retro-publish', 'evening-retro-publish')],
          'U1',
          'C1',
        ),
      ).resolves.toBeUndefined();
      expect(onDelivered).toHaveBeenCalledTimes(1);
    });
  });

  it('detail 없는 task만 있으면 메인 1건만 발송', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '요약만',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: 'TS2' });
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: '요약만',
      }),
    );
  });

  // 회귀 방지 — 멱등 가드가 acquireOnce 단계에서 소비된 채 메인 발송이 실패하면,
  // BullMQ 재시도가 "이미 발송됨"으로 차단돼 저녁 다이제스트가 영구 미전송되던 버그.
  // 메인 발송 실패 시 가드 키를 release(롤백)해야 재시도가 다시 발송할 수 있다.
  it('메인 발송 실패 시 멱등 키를 release 하고 rethrow (재시도가 다시 발송 가능)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest
      .fn()
      .mockRejectedValue(new Error('Slack API 일시 오류'));
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce,
        release,
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup('evening', [T0_ENTRY], 'U1', 'C1'),
    ).rejects.toThrow('Slack API 일시 오류');

    // 획득했던 바로 그 키를 롤백해야 한다.
    const acquiredKey: string = acquireOnce.mock.calls[0][0];
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(acquiredKey);
  });

  it('발송 성공 시 release 호출 안 함 (정상 경로는 가드 유지)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce,
        release,
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });

  // job-feed 알림 도장(claimForNotification) 선점을 발송 성공 뒤로 미루기 위해 추가한
  // 후처리 콜백 계약 — 되돌릴 수 없는 상태 변경은 발송이 실제로 나간 뒤에만 실행돼야
  // 한다(autopilot-task.port.ts AutopilotTaskResult.onDelivered 참조).
  describe('AutopilotTaskResult.onDelivered — 발송 성공 뒤 후처리', () => {
    it('발송 성공 시 task 의 onDelivered 콜백을 호출한다', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: '본문',
        onDelivered,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

      expect(onDelivered).toHaveBeenCalledTimes(1);
    });

    it('발송 실패 시 onDelivered 콜백을 호출하지 않는다', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: '본문',
        onDelivered,
      });
      const postMessage = jest
        .fn()
        .mockRejectedValue(new Error('Slack API 오류'));
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release: jest.fn().mockResolvedValue(undefined),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await expect(
        orchestrator.runGroup('evening', [T0_ENTRY], 'U1', 'C1'),
      ).rejects.toThrow('Slack API 오류');

      expect(onDelivered).not.toHaveBeenCalled();
    });

    it('onDelivered 콜백이 던져도 발송 결과는 성공으로 남는다 (release·rethrow 없음, 로그만)', async () => {
      const onDelivered = jest.fn().mockRejectedValue(new Error('DB 오류'));
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: '본문',
        onDelivered,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const release = jest.fn().mockResolvedValue(undefined);
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release,
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await expect(
        orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1'),
      ).resolves.toBeUndefined();

      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
    });

    it('여러 task 의 onDelivered 콜백은 각각 격리해서 부른다 — 한 콜백 실패가 다른 콜백을 막지 않는다', async () => {
      const failingOnDelivered = jest
        .fn()
        .mockRejectedValue(new Error('첫 task 후처리 실패'));
      const succeedingOnDelivered = jest.fn().mockResolvedValue(undefined);
      const taskA = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'A',
        onDelivered: failingOnDelivered,
      });
      const taskB = makeTask('blog-revision-report', {
        skip: false,
        summaryText: 'B',
        onDelivered: succeedingOnDelivered,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const orchestrator = new AutopilotOrchestrator(
        [taskA, taskB] as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );
      const e1 = makeEntry('weekly-summary', 'weekly-summary');
      const e2 = makeEntry('blog-revision-report', 'blog-revision-report');

      await orchestrator.runGroup('morning', [e1, e2], 'U1', 'C1');

      expect(failingOnDelivered).toHaveBeenCalledTimes(1);
      expect(succeedingOnDelivered).toHaveBeenCalledTimes(1);
    });
  });

  describe('AutopilotPreviewRequest.expiresAt — 지연돼도 정한 시각에 만료된다', () => {
    const EXPIRES_AT = new Date('2026-11-06T15:00:00Z');
    const ENTRY: PlaybookEntry = {
      ...makeEntry('reels-publish-offer', 'reels-publish-offer'),
      riskTier: 'T1_PREVIEW',
    };

    // task 는 23:45 KST 에 돌고, 본문 발송이 끝난 시각만 바꾼다.
    const runWithPostEndingAt = async (postedAtIso: string) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-11-06T14:45:00Z'));
      const createPreview = {
        execute: jest.fn().mockResolvedValue({ id: 'PV1' }),
      };
      const slackNotifier = {
        postMessage: jest.fn(async () => {
          jest.setSystemTime(new Date(postedAtIso));
          return { ts: 'TS1' };
        }),
        postPreviewMessage: jest
          .fn()
          .mockResolvedValue({ channelId: 'C1', messageTs: 'TS2' }),
      };
      const task = makeTask('reels-publish-offer', {
        skip: false,
        summaryText: '릴스',
        previews: [
          {
            kind: PREVIEW_KIND.INSTAGRAM_REEL_PUBLISH,
            payload: {},
            previewText: '릴스',
            expiresAt: EXPIRES_AT,
          },
        ],
      });
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        slackNotifier as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        createPreview as never,
        { attachSlackMessage: jest.fn() } as never,
      );
      await orchestrator.runGroup('reels-publish-offer', [ENTRY], 'U1', 'C1');
      return { createPreview, slackNotifier };
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('발송이 10분 걸리면 남은 5분만 유효한 카드를 만든다', async () => {
      const { createPreview } = await runWithPostEndingAt(
        '2026-11-06T14:55:00Z',
      );

      expect(createPreview.execute).toHaveBeenCalledWith(
        expect.objectContaining({ ttlMs: 5 * 60_000 }),
      );
    });

    it('발송 중 만료 시각이 지나면 카드를 만들지 않고 알린다', async () => {
      const { createPreview, slackNotifier } = await runWithPostEndingAt(
        '2026-11-06T15:00:00Z',
      );

      expect(createPreview.execute).not.toHaveBeenCalled();
      expect(slackNotifier.postPreviewMessage).not.toHaveBeenCalled();
      expect(slackNotifier.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          text: expect.stringContaining('승인 카드 생략'),
        }),
      );
    });
  });

  // pr-review-sweep 이 도입한 계약 — 하루 1회 발송 가드(그룹×날짜)가 그날 첫 회차 이후
  // "이미 발송됨" 으로 막는 것을, 나중 회차에 새로 생긴 상태(예: 👎+수용 답글 모순 보류)
  // 까지 조용히 묻어 버리던 문제의 수정(카드 57 관련 봇 리뷰 대응).
  describe('AutopilotTaskResult.guardKeySuffix — 하루 1회 가드에 상태 변화를 반영한다', () => {
    it('같은 날 두 번째 슬롯에서도 새 편의 카드를 만든다', async () => {
      const previewTask = {
        id: 'reels-publish-offer',
        run: jest
          .fn()
          .mockResolvedValueOnce({
            skip: false,
            summaryText: '첫 편',
            guardKeySuffix: '2026-11-05/ai',
            previews: [
              {
                kind: PREVIEW_KIND.INSTAGRAM_REEL_PUBLISH,
                payload: { reelKey: '2026-11-05/ai' },
                previewText: 'AI',
              },
            ],
          })
          .mockResolvedValueOnce({
            skip: false,
            summaryText: '둘째 편',
            guardKeySuffix: '2026-11-05/dev',
            previews: [
              {
                kind: PREVIEW_KIND.INSTAGRAM_REEL_PUBLISH,
                payload: { reelKey: '2026-11-05/dev' },
                previewText: '개발',
              },
            ],
          }),
      };
      const seenKeys = new Set<string>();
      const acquireOnce = jest.fn(async (key: string) => {
        if (seenKeys.has(key)) {
          return false;
        }
        seenKeys.add(key);
        return true;
      });
      const createPreview = {
        execute: jest.fn().mockResolvedValue({ id: 'PV1' }),
      };
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: 'TS1' }),
        postPreviewMessage: jest
          .fn()
          .mockResolvedValue({ channelId: 'C1', messageTs: 'TS2' }),
      };
      const orchestrator = new AutopilotOrchestrator(
        [previewTask] as never,
        slackNotifier as never,
        { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
        createPreview as never,
        { attachSlackMessage: jest.fn() } as never,
      );
      const entry: PlaybookEntry = {
        id: 'reels-publish-offer',
        taskId: 'reels-publish-offer',
        riskTier: 'T1_PREVIEW',
        trigger: {
          kind: 'CRON',
          schedule: '*/15 9-23 * * *',
          timezone: 'Asia/Seoul',
        },
      };

      await orchestrator.runGroup('reels-publish-offer', [entry], 'U1', 'C1');
      await orchestrator.runGroup('reels-publish-offer', [entry], 'U1', 'C1');

      expect(createPreview.execute).toHaveBeenCalledTimes(2);
      expect(acquireOnce.mock.calls[0][0]).not.toBe(
        acquireOnce.mock.calls[1][0],
      );
    });

    it('guardKeySuffix 를 주지 않는 task 만 있으면 가드 키가 종전과 완전히 같다', async () => {
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: '본문',
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const acquireOnce = jest.fn().mockResolvedValue(true);
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

      expect(acquireOnce).toHaveBeenCalledWith(
        `autopilot:weekly-summary:${getTodayKstDate()}`,
        expect.anything(),
      );
    });

    // 2026-11-03 19:40 저녁이 재부팅으로 끊겼다가 11-04 09:00 에 회수돼 11-04 가드를 차지했고,
    // 그날 진짜 저녁이 「이미 발송됨」으로 막혔다. 날짜는 실행 시각이 아니라 예정 시각에서 나와야 한다.
    it('예정 시각을 주면 실행 시각이 다음 날이어도 가드 키와 task 날짜가 예정일이다', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-11-04T00:03:27.000Z')); // 11-04 09:03 KST
      try {
        const task = makeTask('weekly-summary', {
          skip: false,
          summaryText: '본문',
        });
        const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
        const acquireOnce = jest.fn().mockResolvedValue(true);
        const orchestrator = new AutopilotOrchestrator(
          [task] as never,
          { postMessage } as never,
          { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
          { execute: jest.fn() } as never,
          { attachSlackMessage: jest.fn() } as never,
        );

        await orchestrator.runGroup(
          'evening',
          [T0_ENTRY],
          'U1',
          'C1',
          'repeat:evening:1793702400000',
          1793702400000, // 11-03 19:40 KST
        );

        expect(task.run).toHaveBeenCalledWith(
          expect.objectContaining({ firedAtKst: '2026-11-03' }),
        );
        expect(acquireOnce).toHaveBeenCalledWith(
          'autopilot:evening:2026-11-03',
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('task 가 guardKeySuffix 를 주면 가드 키 끝에 붙는다', async () => {
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: '본문',
        guardKeySuffix: 'contradicted-3',
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const acquireOnce = jest.fn().mockResolvedValue(true);
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await orchestrator.runGroup(
        'weekly-summary',
        [makeEntry('weekly-summary', 'weekly-summary')],
        'U1',
        'C1',
      );

      expect(acquireOnce).toHaveBeenCalledWith(
        `autopilot:weekly-summary:${getTodayKstDate()}:contradicted-3`,
        expect.anything(),
      );
    });

    it('여러 task 가 각자 접미사를 내면 실행 순서와 무관하게 정렬해 이어 붙인다', async () => {
      const taskB = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'B',
        guardKeySuffix: 'zeta-1',
      });
      const taskA = makeTask('blog-revision-report', {
        skip: false,
        summaryText: 'A',
        guardKeySuffix: 'alpha-2',
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const acquireOnce = jest.fn().mockResolvedValue(true);
      // 실행 순서는 taskB → taskA 로 접미사 생성 순서와 정렬 순서를 일부러 어긋나게 둔다.
      const orchestrator = new AutopilotOrchestrator(
        [taskB, taskA] as never,
        { postMessage } as never,
        { acquireOnce, isDone: jest.fn().mockResolvedValue(false) } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await orchestrator.runGroup(
        'mixed',
        [
          makeEntry('weekly-summary', 'weekly-summary'),
          makeEntry('blog-revision-report', 'blog-revision-report'),
        ],
        'U1',
        'C1',
      );

      expect(acquireOnce).toHaveBeenCalledWith(
        `autopilot:mixed:${getTodayKstDate()}:alpha-2:zeta-1`,
        expect.anything(),
      );
    });

    it('접미사가 붙은 키로 발송이 실패해도 같은 키를 release 한다', async () => {
      // 🔴 acquireOnce 로 선점한 키와 release 로 롤백하는 키가 갈리면 가드가 영구히
      // 남아 그 그룹의 발송이 하루 내내 막힌다 — 접미사 도입으로 이 불변식이 깨지지
      // 않는지 직접 확인한다.
      const task = makeTask('weekly-summary', {
        skip: false,
        summaryText: '본문',
        guardKeySuffix: 'contradicted-2',
      });
      const postMessage = jest
        .fn()
        .mockRejectedValue(new Error('Slack API 일시 오류'));
      const acquireOnce = jest.fn().mockResolvedValue(true);
      const release = jest.fn().mockResolvedValue(undefined);
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        {
          acquireOnce,
          release,
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await expect(
        orchestrator.runGroup(
          'weekly-summary',
          [makeEntry('weekly-summary', 'weekly-summary')],
          'U1',
          'C1',
        ),
      ).rejects.toThrow('Slack API 일시 오류');

      const acquiredKey: string = acquireOnce.mock.calls[0][0];
      expect(acquiredKey).toContain('contradicted-2');
      expect(release).toHaveBeenCalledWith(acquiredKey);
    });
  });

  // 메인 발송은 성공(ts 반환)했으나 스레드 상세 발송만 실패한 경우 — 이미 자체 try/catch 로
  // swallow 하므로 가드 롤백/rethrow 대상이 아니다(메인 요약은 전달됨 = 데이터 손실 아님).
  it('task.result.previews 배열이면 각 항목마다 PreviewGate 카드를 발송한다', async () => {
    const previewA = {
      kind: 'EVENING_BLOG_PUBLISH',
      payload: { a: 1 },
      previewText: 'A',
      slackText: '짧은 A',
    };
    const previewB = {
      kind: 'EVENING_CAREER_REFLECT',
      payload: { b: 2 },
      previewText: 'B',
    };
    const previewTask = {
      id: 'evening-retro-publish',
      run: jest
        .fn()
        .mockResolvedValue({ skip: true, previews: [previewA, previewB] }),
    };
    const createPreview = {
      execute: jest.fn().mockResolvedValue({ id: 'PV1' }),
    };
    const slackNotifier = {
      postMessage: jest.fn().mockResolvedValue({ ts: undefined }),
      postPreviewMessage: jest
        .fn()
        .mockResolvedValue({ channelId: 'C1', messageTs: '111.222' }),
    };
    const idempotency = {
      acquireOnce: jest.fn().mockResolvedValue(true),
      isDone: jest.fn().mockResolvedValue(false),
    };
    const previewRepository = {
      attachSlackMessage: jest.fn().mockResolvedValue(undefined),
    };
    const orchestrator = new AutopilotOrchestrator(
      [previewTask] as any,
      slackNotifier as any,
      idempotency as any,
      createPreview as any,
      previewRepository as any,
    );
    await orchestrator.runGroup(
      'evening',
      [
        {
          id: 'evening-retro-publish',
          taskId: 'evening-retro-publish',
          riskTier: 'T1_PREVIEW',
          trigger: {
            kind: 'CRON',
            schedule: '0 19 * * *',
            timezone: 'Asia/Seoul',
          },
        },
      ] as any,
      'U1',
      'C1',
    );
    expect(createPreview.execute).toHaveBeenCalledTimes(2);
    expect(createPreview.execute).toHaveBeenCalledWith(
      expect.objectContaining({ previewText: 'A', slackText: '짧은 A' }),
    );
    expect(slackNotifier.postPreviewMessage).toHaveBeenCalledTimes(2);
    expect(slackNotifier.postPreviewMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        preview: expect.objectContaining({ slackText: '짧은 A' }),
      }),
    );
    // preview 별로 좌표 저장 — 각 preview 행은 좌표 하나(첫 타깃)만 가진다.
    expect(previewRepository.attachSlackMessage).toHaveBeenCalledTimes(2);
  });

  it('스레드 상세 발송 실패는 swallow — release/throw 없음', async () => {
    const task = {
      id: 'weekly-summary',
      run: jest
        .fn()
        .mockResolvedValue({ skip: false, summaryText: 'S', detailText: 'D' }),
    };
    const postMessage = jest
      .fn()
      .mockResolvedValueOnce({ ts: 'TS1' }) // 메인 성공
      .mockRejectedValueOnce(new Error('thread 실패')); // 스레드 상세 실패
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce,
        release,
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1'),
    ).resolves.toBeUndefined();

    expect(release).not.toHaveBeenCalled();
  });

  // 상세를 스레드로 내리는 task 는 "메인만 나가고 목록은 유실" 이 가능하다. 그 상태로
  // 후처리까지 부르면 사용자가 목록을 못 본 채 처리 완료로 확정된다 — job-feed 는 후처리가
  // 알림 표식을 찍으므로 그 공고들이 영영 다시 안 뜬다.
  describe('스레드 상세 — 유실되면 후처리를 건너뛰고, 미리보기 설정을 함께 건다', () => {
    const makeOrchestrator = (
      postMessage: jest.Mock,
      onDelivered: jest.Mock,
      unfurlLinks?: boolean,
    ): AutopilotOrchestrator => {
      const task = {
        id: 'weekly-summary',
        run: jest.fn().mockResolvedValue({
          skip: false,
          summaryText: 'S',
          detailText: 'D',
          onDelivered,
          ...(unfurlLinks === undefined ? {} : { unfurlLinks }),
        }),
      };
      return new AutopilotOrchestrator(
        [task] as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release: jest.fn().mockResolvedValue(undefined),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );
    };

    const run = async (orchestrator: AutopilotOrchestrator): Promise<void> => {
      await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');
    };

    it('스레드 댓글 발송이 실패하면 onDelivered 를 부르지 않는다', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: 'TS1' })
        .mockRejectedValueOnce(new Error('thread 실패'));

      await run(makeOrchestrator(postMessage, onDelivered));

      expect(onDelivered).not.toHaveBeenCalled();
    });

    it('메인 ts 를 못 받아 상세를 붙일 수 없어도 onDelivered 를 부르지 않는다', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });

      await run(makeOrchestrator(postMessage, onDelivered));

      expect(onDelivered).not.toHaveBeenCalled();
    });

    it('상세가 정상 전달되면 onDelivered 를 부른다 — 위 두 케이스의 대조군', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });

      await run(makeOrchestrator(postMessage, onDelivered));

      expect(onDelivered).toHaveBeenCalledTimes(1);
    });

    // 건너뛰기는 task 단위여야 한다. 한 task 의 상세가 실패했다고 같은 메시지에 요약을
    // 실은 다른 task 의 후처리까지 막으면, 그 task 는 멀쩡히 전달됐는데도 상태가 확정되지
    // 않아 다음 회차에 통째로 다시 돈다. 단일 item 테스트만으로는 격리가 실제로
    // 인덱스 단위인지(전역 플래그가 아닌지) 드러나지 않는다.
    it('여러 task 중 하나의 상세만 실패하면 그 task 의 후처리만 건너뛴다', async () => {
      const failedItemOnDelivered = jest.fn().mockResolvedValue(undefined);
      const deliveredItemOnDelivered = jest.fn().mockResolvedValue(undefined);
      const taskA = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'A',
        detailText: 'DA',
        onDelivered: failedItemOnDelivered,
      });
      const taskB = makeTask('blog-revision-report', {
        skip: false,
        summaryText: 'B',
        detailText: 'DB',
        onDelivered: deliveredItemOnDelivered,
      });
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: 'TS1' }) // 메인
        .mockRejectedValueOnce(new Error('A 상세 실패')) // A 스레드
        .mockResolvedValueOnce({ ts: 'TS2' }); // B 스레드
      const orchestrator = new AutopilotOrchestrator(
        [taskA, taskB] as never,
        { postMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release: jest.fn().mockResolvedValue(undefined),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn() } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

      await orchestrator.runGroup(
        'morning',
        [
          makeEntry('weekly-summary', 'weekly-summary'),
          makeEntry('blog-revision-report', 'blog-revision-report'),
        ],
        'U1',
        'C1',
      );

      expect(failedItemOnDelivered).not.toHaveBeenCalled();
      expect(deliveredItemOnDelivered).toHaveBeenCalledTimes(1);
    });

    // 링크가 실리는 곳이 스레드 댓글이므로, 메인에만 끄면 정작 링크가 있는 쪽에서
    // 미리보기가 그대로 펼쳐진다.
    it('unfurlLinks=false 는 스레드 댓글 발송에도 함께 걸린다', async () => {
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });

      await run(
        makeOrchestrator(
          postMessage,
          jest.fn().mockResolvedValue(undefined),
          false,
        ),
      );

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ threadTs: 'TS1', unfurlLinks: false }),
      );
    });
  });

  // 승인 근거가 카드 밖(스레드 전문)에 있는 카드는 그 전문이 나간 회차에만 만든다.
  // blog-github-publish 카드는 본문에 "아래 전문을 확인한 뒤" 라고 적고 있는데, 전문이
  // 유실되면 확인할 것이 없는 채로 승인 버튼만 남는다 — 익명화가 잘못된 글이 공개
  // 저장소에 그대로 커밋될 수 있는 자리라 카드를 만들지 않는 쪽으로 닫는다.
  describe('requiresDetailDelivery — 전문이 나간 회차에만 카드를 만든다', () => {
    // 등록 id 와 playbook entry 의 taskId 가 어긋나면 orchestrator 가 fail-fast 한다.
    const entriesFor = (taskId: string): PlaybookEntry[] => [
      makeEntry(taskId, taskId),
    ];

    const GATED_PREVIEW = {
      kind: PREVIEW_KIND.BLOG_GITHUB_PUBLISH,
      payload: { path: 'a.md' },
      previewText: '아래 전문을 확인한 뒤',
      requiresDetailDelivery: true,
    };

    const makeOrchestrator = (
      tasks: unknown[],
      postMessage: jest.Mock,
      createPreview: { execute: jest.Mock },
      postPreviewMessage: jest.Mock,
    ): AutopilotOrchestrator =>
      new AutopilotOrchestrator(
        tasks as never,
        { postMessage, postPreviewMessage } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release: jest.fn().mockResolvedValue(undefined),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        createPreview as never,
        { attachSlackMessage: jest.fn().mockResolvedValue(undefined) } as never,
      );

    const makeCardMocks = (): {
      createPreview: { execute: jest.Mock };
      postPreviewMessage: jest.Mock;
    } => ({
      createPreview: {
        execute: jest.fn().mockResolvedValue({ id: 'PV1' }),
      },
      postPreviewMessage: jest
        .fn()
        .mockResolvedValue({ channelId: 'C1', messageTs: 'TS9' }),
    });

    it('전문 발송이 실패하면 카드를 만들지 않고 보류를 알린다', async () => {
      const task = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'S',
        detailText: '발행될 본문',
        preview: GATED_PREVIEW,
      });
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: 'TS1' }) // 메인
        .mockRejectedValueOnce(new Error('전문 실패')) // 스레드 전문
        .mockResolvedValueOnce({ ts: 'TS2' }); // 보류 통지
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [task],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup('evening', entriesFor('blog-github-publish'), 'U1', 'C1');

      expect(createPreview.execute).not.toHaveBeenCalled();
      expect(postPreviewMessage).not.toHaveBeenCalled();
      // 조용히 사라지면 안 된다 — 왜 오늘 카드가 없는지 owner 가 알아야 한다.
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          target: 'C1',
          text: expect.stringContaining('승인 카드 보류'),
        }),
      );
    });

    it('전문 파일(detailFile)은 상세 댓글 바로 뒤 같은 스레드에 올리고 카드를 만든다', async () => {
      const task = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'S',
        detailText: '발행될 파일 안내',
        detailFile: { content: '# 전문', filename: 'a.md', title: '제목' },
        preview: GATED_PREVIEW,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });
      const uploadTextFile = jest.fn().mockResolvedValue(undefined);
      const { createPreview, postPreviewMessage } = makeCardMocks();
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage, postPreviewMessage, uploadTextFile } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release: jest.fn().mockResolvedValue(undefined),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        createPreview as never,
        { attachSlackMessage: jest.fn().mockResolvedValue(undefined) } as never,
      );

      await orchestrator.runGroup(
        'evening',
        entriesFor('blog-github-publish'),
        'U1',
        'C1',
      );

      expect(uploadTextFile).toHaveBeenCalledWith(
        expect.objectContaining({
          target: 'C1',
          threadTs: 'TS1',
          content: '# 전문',
          filename: 'a.md',
          title: '제목',
        }),
      );
      expect(uploadTextFile.mock.invocationCallOrder[0]).toBeGreaterThan(
        postMessage.mock.invocationCallOrder[1],
      );
      expect(createPreview.execute).toHaveBeenCalledTimes(1);
    });

    it('전문 파일 업로드가 실패하면 상세 유실로 보고 카드를 만들지 않는다', async () => {
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const task = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'S',
        detailText: '발행될 파일 안내',
        detailFile: { content: '# 전문', filename: 'a.md', title: '제목' },
        preview: GATED_PREVIEW,
        onDelivered,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });
      const uploadTextFile = jest
        .fn()
        .mockRejectedValue(new Error('missing_scope'));
      const { createPreview, postPreviewMessage } = makeCardMocks();
      const orchestrator = new AutopilotOrchestrator(
        [task] as never,
        { postMessage, postPreviewMessage, uploadTextFile } as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(true),
          release: jest.fn().mockResolvedValue(undefined),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        createPreview as never,
        { attachSlackMessage: jest.fn().mockResolvedValue(undefined) } as never,
      );

      await orchestrator.runGroup(
        'evening',
        entriesFor('blog-github-publish'),
        'U1',
        'C1',
      );

      expect(createPreview.execute).not.toHaveBeenCalled();
      expect(onDelivered).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          target: 'C1',
          text: expect.stringContaining('승인 카드 보류'),
        }),
      );
    });

    it('메인 ts 를 못 받아 전문을 붙일 수 없어도 카드를 만들지 않는다', async () => {
      const task = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'S',
        detailText: '발행될 본문',
        preview: GATED_PREVIEW,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [task],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup('evening', entriesFor('blog-github-publish'), 'U1', 'C1');

      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    // 플래그를 켰는데 전문 자체가 없으면 확인할 것이 없는 것은 마찬가지다 — 닫는다.
    it('전문을 싣지 않은 task 가 플래그를 켜면 카드를 만들지 않는다', async () => {
      const task = makeTask('blog-github-publish', {
        skip: true,
        preview: GATED_PREVIEW,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [task],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup('evening', entriesFor('blog-github-publish'), 'U1', 'C1');

      expect(createPreview.execute).not.toHaveBeenCalled();
    });

    it('전문이 정상 전달되면 카드를 만든다 — 위 세 케이스의 대조군', async () => {
      const task = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'S',
        detailText: '발행될 본문',
        preview: GATED_PREVIEW,
      });
      const postMessage = jest.fn().mockResolvedValue({ ts: 'TS1' });
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [task],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup('evening', entriesFor('blog-github-publish'), 'U1', 'C1');

      expect(createPreview.execute).toHaveBeenCalledTimes(1);
      expect(postPreviewMessage).toHaveBeenCalledTimes(1);
    });

    // 플래그를 켜지 않은 카드는 종전 그대로다. 같은 그룹의 다른 카드(evening 경력 카드 등)는
    // 승인 근거가 카드 안에 다 있고, 전문 실패로 함께 죽으면 그 회차의 기회가 사라진다.
    it('플래그가 없는 카드는 전문이 유실돼도 종전대로 발송한다', async () => {
      const task = makeTask('evening-retro-publish', {
        skip: false,
        summaryText: 'S',
        detailText: '후보 상세',
        preview: {
          kind: PREVIEW_KIND.EVENING_CAREER_REFLECT,
          payload: {},
          previewText: '경력 반영 후보',
        },
      });
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: 'TS1' })
        .mockRejectedValueOnce(new Error('전문 실패'));
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [task],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup('evening', entriesFor('evening-retro-publish'), 'U1', 'C1');

      expect(createPreview.execute).toHaveBeenCalledTimes(1);
    });

    // 게이트는 카드를 낸 task 단위여야 한다. 단일 task 테스트만으로는 "전문이 하나라도
    // 실패하면 전부 막는" 전역 구현과 구분되지 않는다 — 같은 그룹에 전문 실패 task 를
    // 앞에 세워, 뒤 task 의 카드가 자기 전문만 본다는 것을 고정한다.
    it('다른 task 의 전문이 실패해도 자기 전문이 나갔으면 카드를 만든다', async () => {
      const noisy = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'A',
        detailText: '공고 목록',
      });
      const gated = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'B',
        detailText: '발행될 본문',
        preview: GATED_PREVIEW,
      });
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: 'TS1' }) // 메인
        .mockRejectedValueOnce(new Error('job-feed 전문 실패')) // 앞 task 전문
        .mockResolvedValueOnce({ ts: 'TS2' }); // 뒤 task 전문(성공)
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [noisy, gated],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup(
        'evening',
        [
          makeEntry('weekly-summary', 'weekly-summary'),
          makeEntry('blog-github-publish', 'blog-github-publish'),
        ],
        'U1',
        'C1',
      );

      expect(createPreview.execute).toHaveBeenCalledTimes(1);
    });

    // 위 케이스는 카드를 낸 task 가 그룹의 마지막이라, 인덱스를 `items.length - 1` 로 잘못
    // 잡은 구현도 통과한다. 카드를 낸 task 를 앞에 세워 그 착각을 갈라낸다 — 그 구현은 뒤
    // task(전달 성공)의 인덱스를 보고 카드를 만들어, 정확히 이 변경이 막으려는 사고가 난다.
    it('카드를 낸 task 가 앞에 있어도 자기 전문의 실패를 본다', async () => {
      const gated = makeTask('blog-github-publish', {
        skip: false,
        summaryText: 'A',
        detailText: '발행될 본문',
        preview: GATED_PREVIEW,
      });
      const later = makeTask('weekly-summary', {
        skip: false,
        summaryText: 'B',
        detailText: '공고 목록',
      });
      const postMessage = jest
        .fn()
        .mockResolvedValueOnce({ ts: 'TS1' }) // 메인
        .mockRejectedValueOnce(new Error('전문 실패')) // 앞 task(카드 주인) 전문 — 실패
        .mockResolvedValueOnce({ ts: 'TS2' }) // 뒤 task 전문 — 성공
        .mockResolvedValueOnce({ ts: 'TS3' }); // 보류 통지
      const { createPreview, postPreviewMessage } = makeCardMocks();

      await makeOrchestrator(
        [gated, later],
        postMessage,
        createPreview,
        postPreviewMessage,
      ).runGroup(
        'evening',
        [
          makeEntry('blog-github-publish', 'blog-github-publish'),
          makeEntry('weekly-summary', 'weekly-summary'),
        ],
        'U1',
        'C1',
      );

      expect(createPreview.execute).not.toHaveBeenCalled();
    });
  });

  // 다중 target 부분 실패 — 앞 target 성공 후 뒤 target 발송 실패 시 release 1회 + rethrow.
  // 가드가 group 단위 단일 키라 재시도는 성공 target 에도 재발송되는 트레이드오프를 고정한다
  // ("전 target 미전송" 보다 작은 해악으로 수용 — orchestrator 주석 참조).
  it('다중 target 부분 실패 → release 1회 + rethrow (성공 target 재발송 트레이드오프)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest
      .fn()
      .mockResolvedValueOnce({ ts: undefined }) // C1 메인 성공
      .mockRejectedValueOnce(new Error('C2 발송 실패')); // C2 메인 실패
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      {
        acquireOnce,
        release,
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup('evening', [T0_ENTRY], 'U1', 'C1, C2'),
    ).rejects.toThrow('C2 발송 실패');

    const acquiredKey: string = acquireOnce.mock.calls[0][0];
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(acquiredKey);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        target: 'C1',
        text: '본문',
      }),
    );
    expect(postMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        target: 'C2',
        text: '본문',
      }),
    );
  });

  // 회귀 방지 — 한 승인 카드(preview) 의 생성/발송 실패가 (1) 이후 카드를 죽이거나
  // (2) group 을 throw 시켜 메인 다이제스트·앞 카드를 중복 재발송(이중 발행)하지 않아야 한다.
  // 실패한 카드는 owner 에게 통지된다(조용한 유실 방지).
  it('한 preview 발송 실패는 격리 — 다른 preview 발송 + 실패 통지, group throw/release 없음', async () => {
    const previewA = {
      kind: 'EVENING_BLOG_PUBLISH',
      payload: {},
      previewText: 'A',
    };
    const previewB = {
      kind: 'EVENING_CAREER_REFLECT',
      payload: {},
      previewText: 'B',
    };
    const previewTask = {
      id: 'evening-retro-publish',
      run: jest
        .fn()
        .mockResolvedValue({ skip: true, previews: [previewA, previewB] }),
    };
    const createPreview = {
      execute: jest.fn().mockResolvedValue({ id: 'PV' }),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const postPreviewMessage = jest
      .fn()
      .mockRejectedValueOnce(new Error('Slack 카드 발송 실패')) // A 실패
      .mockResolvedValueOnce({ channelId: 'C1', messageTs: '1.2' }); // B 성공
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [previewTask] as never,
      { postMessage, postPreviewMessage } as never,
      {
        acquireOnce,
        release,
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      createPreview as never,
      { attachSlackMessage: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(
      orchestrator.runGroup(
        'evening',
        [makeEntry('evening-retro-publish', 'evening-retro-publish')],
        'U1',
        'C1',
      ),
    ).resolves.toBeUndefined();

    // A 실패해도 B 는 생성/발송된다(격리).
    expect(createPreview.execute).toHaveBeenCalledTimes(2);
    expect(postPreviewMessage).toHaveBeenCalledTimes(2);
    // 실패 카드는 owner 채널에 통지(조용한 유실 방지).
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: expect.stringContaining('승인 카드 발송 실패'),
      }),
    );
    // 메인 다이제스트 중복 재발송/이중 발행 방지 — throw/release 없음.
    expect(release).not.toHaveBeenCalled();
  });

  // 회귀 방지 — stalled 재처리로 같은 슬롯이 다시 들어오면, 완주 여부를 task 실행 "앞" 에서
  // 확인해 LLM 을 한 번도 호출하지 않고 끝나야 한다.
  // (이전엔 확인이 발송 직전에만 있어 재실행이 task 를 전부 다시 돌린 뒤 발송만 skip 했고,
  //  그 재실행이 또 lockDuration 을 넘겨 stalled 가 되는 자기 증폭 루프가 됐다 —
  //  2026-07-26 morning-briefing 12회 연쇄 재실행, 각 16~33분, LLM 12회 낭비.)
  it('완주된 슬롯 재진입(isDone=true) → task 를 한 개도 실행하지 않고 즉시 종료', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const isDone = jest.fn().mockResolvedValue(true);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      { acquireOnce, isDone } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'weekly-summary',
      [T0_ENTRY],
      'U1',
      'C1',
      'repeat:abc:1',
    );

    // 핵심 — LLM 을 태우는 task 가 실행되지 않아야 증폭 루프가 끊긴다.
    expect(task.run).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    // 진입에서 끊었으므로 발송 직전 선점까지 가지 않는다.
    expect(acquireOnce).not.toHaveBeenCalled();
  });

  // 재진입 확인은 "슬롯(job id)" 단위, 발송 가드는 "발화일" 단위 — 두 키는 달라야 한다.
  // 같은 키를 쓰면 하루 여러 번 도는 그룹이 첫 발송 이후 그날 내내 진입에서 끊긴다.
  it('진입 확인은 슬롯 키, 발송 선점은 날짜 키 — 서로 다른 키를 본다', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
    });
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const isDone = jest.fn().mockResolvedValue(false);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage: jest.fn().mockResolvedValue({ ts: undefined }) } as never,
      { acquireOnce, isDone } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'preview-sweeper',
      [T0_ENTRY],
      'U1',
      'C1',
      'repeat:abc:1',
    );

    const checkedKey: string = isDone.mock.calls[0][0];
    const sendGuardKey: string = acquireOnce.mock.calls[0][0];
    expect(checkedKey).toBe('autopilot:slot:preview-sweeper:repeat:abc:1');
    expect(sendGuardKey).toContain('autopilot:preview-sweeper:');
    expect(sendGuardKey).not.toContain('slot');
    // 완주 후 슬롯 표식을 남겨야 stalled 재큐가 진입에서 끊긴다.
    expect(acquireOnce).toHaveBeenCalledWith(
      'autopilot:slot:preview-sweeper:repeat:abc:1',
      expect.any(Number),
    );
  });

  // 회귀 방지 — preview-sweeper(*/10) / pr-review-sweep(*/3) / run-sweeper(매시간) 처럼 하루에
  // 여러 번 도는 그룹은, 그날 이미 한 번 발송해 날짜 가드가 소비된 뒤에도 다음 슬롯의 실제
  // 작업(만료 카드 정리·좀비 run 정리)이 계속 실행돼야 한다. 발송만 중복 차단된다.
  it('같은 날 다음 슬롯 → 날짜 가드가 소진돼도 task 는 실행된다 (발송만 차단)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '정리 1건',
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    // 날짜 가드는 이미 소비됨(false) / 이번 슬롯은 처음(isDone=false).
    const acquireOnce = jest.fn().mockResolvedValue(false);
    const isDone = jest.fn().mockResolvedValue(false);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      { acquireOnce, isDone } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup(
      'preview-sweeper',
      [T0_ENTRY],
      'U1',
      'C1',
      'repeat:abc:2',
    );

    expect(task.run).toHaveBeenCalledTimes(1);
    expect(postMessage).not.toHaveBeenCalled();
    // 발송만 차단됐을 뿐 task 는 다 돌았으므로 이 슬롯도 완주 표식을 남겨야 한다.
    // 안 남기면 하루에 여러 번 도는 그룹은 첫 슬롯 외 전부가 표식 없이 끝나, stalled
    // 재큐가 진입 확인을 통과해 task 를 전부 재실행한다(증폭 루프 잔존).
    expect(acquireOnce).toHaveBeenCalledWith(
      'autopilot:slot:preview-sweeper:repeat:abc:2',
      expect.any(Number),
    );
  });

  // 실행 도중 강제 종료된 슬롯은 표식이 없어야 재시도가 산다 — 발송 실패 경로에서
  // 완주 표식이 새지 않는지 고정한다(위 수정이 표식을 과하게 남기지 않도록).
  it('메인 발송 실패 → 슬롯 완주 표식을 남기지 않는다 (재시도 보존)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '보고',
    });
    const postMessage = jest.fn().mockRejectedValue(new Error('slack down'));
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const isDone = jest.fn().mockResolvedValue(false);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      { acquireOnce, isDone, release } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup(
        'morning-briefing',
        [T0_ENTRY],
        'U1',
        'C1',
        'repeat:abc:1',
      ),
    ).rejects.toThrow('slack down');

    // 날짜 가드는 롤백되고(재시도가 다시 발송 가능), 이 실행은 슬롯 표식을 남기지 않는다.
    const releasedKeys = release.mock.calls.map(([key]: [string]) => key);
    expect(releasedKeys.some((key) => !key.startsWith('autopilot:slot:'))).toBe(
      true,
    );
    const slotAcquires = acquireOnce.mock.calls.filter(([key]: [string]) =>
      key.startsWith('autopilot:slot:'),
    );
    expect(slotAcquires).toHaveLength(0);
  });

  // 회귀 방지 — 겹친 재실행이 "이미 발송됨" 으로 판단해 슬롯 표식을 남긴 뒤, 선점한 쪽의
  // 발송이 실패하면 그 표식이 남아 재시도가 진입에서 차단된다(보고가 25h 통째 누락).
  // 발송 실패 롤백은 날짜 가드뿐 아니라 슬롯 표식도 해제해야 한다.
  it('메인 발송 실패 → 슬롯 표식도 해제한다 (겹친 재실행이 남긴 표식까지 롤백)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '보고',
    });
    const postMessage = jest.fn().mockRejectedValue(new Error('slack down'));
    const acquireOnce = jest.fn().mockResolvedValue(true);
    const isDone = jest.fn().mockResolvedValue(false);
    const release = jest.fn().mockResolvedValue(undefined);
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage } as never,
      { acquireOnce, isDone, release } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup(
        'morning-briefing',
        [T0_ENTRY],
        'U1',
        'C1',
        'repeat:abc:1',
      ),
    ).rejects.toThrow('slack down');

    expect(release).toHaveBeenCalledWith(
      'autopilot:slot:morning-briefing:repeat:abc:1',
    );
  });

  // 최후 방어선 — 대상이 0개면 발송 루프가 전부 no-op 이 되는데 preview 생성은 그대로 돌아
  // 슬랙엔 한 건도 안 나간 채 PENDING 카드만 남고 cron 은 성공으로 끝난다(그 카드가 다음
  // 회차의 발행 큐를 24h 막는다). 정상 경로는 scheduler 가 막지만 여기서도 무동작은 만들지 않는다.
  it('발송 대상이 콤마뿐이면 owner DM 으로 떨어뜨린다 (조용한 무동작 금지)', async () => {
    const task = makeTask('weekly-summary', {
      skip: false,
      summaryText: '본문',
      preview: {
        kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
        payload: { pageId: 'p1' },
        previewText: '카드',
      },
    });
    const postMessage = jest.fn().mockResolvedValue({ ts: undefined });
    const postPreviewMessage = jest
      .fn()
      .mockResolvedValue({ channelId: 'D1', messageTs: '1.1' });
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      { postMessage, postPreviewMessage } as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn().mockResolvedValue({ id: 'pa1' }) } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('evening', [T0_ENTRY], 'U1', ', ,');

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'U1',
        text: expect.stringContaining('본문'),
      }),
    );
    expect(postPreviewMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'U1' }),
    );
  });

  // 그림은 메인 메시지가 아니라 그 스레드에 붙는다. 한 메시지에 여러 task 의 요약이
  // 합쳐지므로, 메인에 올리면 어느 task 의 그림인지 드러나지 않는다.
  it('detailImage 를 메인 메시지의 스레드에 이미지로 올린다', async () => {
    const png = Buffer.from('fake-png');
    const task = {
      id: 'weekly-summary',
      run: jest.fn().mockResolvedValue({
        skip: false,
        summaryText: '요약',
        detailImage: { png, filename: 'curve.png', title: '수익률 곡선' },
      }),
    };
    const uploadImage = jest.fn().mockResolvedValue({ fileId: 'F1' });
    const slackNotifier = {
      postMessage: jest.fn().mockResolvedValue({ ts: '111.222' }),
      postPreviewMessage: jest.fn(),
      uploadImage,
    };
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      slackNotifier as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

    expect(uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        threadTs: '111.222',
        png,
        filename: 'curve.png',
        title: '수익률 곡선',
      }),
    );
  });

  // 그림 업로드 실패로 후처리를 건너뛰면, 그 task 의 상태가 확정되지 않아 다음 회차에
  // 같은 요약이 다시 나간다. 그림은 요약을 보조하는 것이라 그 대가를 치를 값이 없다.
  it('이미지 업로드가 실패해도 요약 발송과 후처리는 유지한다', async () => {
    const onDelivered = jest.fn().mockResolvedValue(undefined);
    const task = {
      id: 'weekly-summary',
      run: jest.fn().mockResolvedValue({
        skip: false,
        summaryText: '요약',
        detailImage: {
          png: Buffer.from('x'),
          filename: 'curve.png',
          title: '곡선',
        },
        onDelivered,
      }),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: '111.222' });
    const slackNotifier = {
      postMessage,
      postPreviewMessage: jest.fn(),
      uploadImage: jest
        .fn()
        .mockRejectedValue(new Error('missing_scope: files:write')),
    };
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      slackNotifier as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await expect(
      orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1'),
    ).resolves.not.toThrow();

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'C1', text: '요약' }),
    );
    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it('이미지 업로드가 실패하면 task 가 준 대체 글을 스레드에 올린다', async () => {
    const task = {
      id: 'weekly-summary',
      run: jest.fn().mockResolvedValue({
        skip: false,
        summaryText: '요약',
        detailImage: {
          png: Buffer.from('x'),
          filename: 'table.png',
          title: '표',
          fallbackText: '편별 표 글',
        },
      }),
    };
    const postMessage = jest.fn().mockResolvedValue({ ts: '111.222' });
    const slackNotifier = {
      postMessage,
      postPreviewMessage: jest.fn(),
      uploadImage: jest.fn().mockRejectedValue(new Error('upload failed')),
    };
    const orchestrator = new AutopilotOrchestrator(
      [task] as never,
      slackNotifier as never,
      {
        acquireOnce: jest.fn().mockResolvedValue(true),
        isDone: jest.fn().mockResolvedValue(false),
      } as never,
      { execute: jest.fn() } as never,
      { attachSlackMessage: jest.fn() } as never,
    );

    await orchestrator.runGroup('weekly-summary', [T0_ENTRY], 'U1', 'C1');

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C1',
        text: '편별 표 글',
        threadTs: '111.222',
      }),
    );
  });

  describe('발송 경로', () => {
    const makeOrchestrator = (
      tasks: ReturnType<typeof makeTask>[],
      slackNotifier: Record<string, jest.Mock>,
      firstRun = true,
    ): AutopilotOrchestrator =>
      new AutopilotOrchestrator(
        tasks as never,
        slackNotifier as never,
        {
          acquireOnce: jest.fn().mockResolvedValue(firstRun),
          isDone: jest.fn().mockResolvedValue(false),
        } as never,
        { execute: jest.fn().mockResolvedValue({ id: 'preview-1' }) } as never,
        { attachSlackMessage: jest.fn() } as never,
      );

    it('빈 회차를 모든 대상의 EMPTY 원장에 기록하고 Slack 발송을 건너뛴다', async () => {
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      };
      const task = makeTask('weekly-summary', {
        skip: true,
        emptyReason: '보고 없음',
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'weekly-summary',
        [T0_ENTRY],
        'U1',
        'C1,C2',
      );

      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledTimes(2);
      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledWith({
        kind: 'autopilot:weekly-summary',
        itemKinds: ['weekly-summary'],
        target: 'C1',
        text: '보고 없음',
        reason: 'EMPTY',
      });
      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ target: 'C2', reason: 'EMPTY' }),
      );
      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
    });

    it('혼합 그룹은 빈 항목만 EMPTY 원장에 기록하고 요약만 Slack에 보낸다', async () => {
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: '1.1' }),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      };
      const tasks = [
        makeTask('weekly-summary', { skip: false, summaryText: '발송할 내용' }),
        makeTask('blog-revision-report', {
          skip: true,
          emptyReason: '보고 없음',
        }),
      ];

      await makeOrchestrator(tasks, slackNotifier).runGroup(
        'mixed',
        [T0_ENTRY, makeEntry('blog-revision-report', 'blog-revision-report')],
        'U1',
        'C1',
      );

      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          itemKinds: ['blog-revision-report'],
          reason: 'EMPTY',
        }),
      );
      expect(slackNotifier.postMessage).toHaveBeenCalledTimes(1);
      expect(slackNotifier.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          text: '발송할 내용',
          itemKinds: ['weekly-summary'],
        }),
      );
    });

    it('일반 skip은 원장에 기록하지 않고 빈 항목 원장 실패는 발송으로 대체하지 않는다', async () => {
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest
          .fn()
          .mockRejectedValue(new Error('DB 실패')),
      };
      const tasks = [
        makeTask('weekly-summary', { skip: true }),
        makeTask('blog-revision-report', {
          skip: true,
          emptyReason: '보고 없음',
        }),
      ];

      await expect(
        makeOrchestrator(tasks, slackNotifier).runGroup(
          'mixed',
          [T0_ENTRY, makeEntry('blog-revision-report', 'blog-revision-report')],
          'U1',
          'C1',
        ),
      ).resolves.toBeUndefined();

      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledTimes(1);
      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
    });

    it('실패 task와 빈 항목만 있으면 그룹 전멸 오류를 던진다', async () => {
      const failedTask = makeTask('weekly-summary', { skip: false });
      failedTask.run.mockRejectedValue(new Error('실패'));
      const tasks = [
        failedTask,
        makeTask('blog-revision-report', {
          skip: true,
          emptyReason: '보고 없음',
        }),
      ];
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest.fn(),
      };

      await expect(
        makeOrchestrator(tasks, slackNotifier).runGroup(
          'mixed',
          [T0_ENTRY, makeEntry('blog-revision-report', 'blog-revision-report')],
          'U1',
          'C1',
        ),
      ).rejects.toBeInstanceOf(AutopilotAllTasksFailedError);
      expect(slackNotifier.recordSuppressedDelivery).not.toHaveBeenCalled();
    });

    // 가드보다 먼저 쓰면 Slack 이라면 막혔을 같은 내용이 회차마다 쌓인다.
    it('하루 1회 가드에 막힌 회차는 콘솔 항목도 원장에 쓰지 않는다', async () => {
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      };
      const task = makeTask('pr-review-sweep', {
        skip: false,
        summaryText: '채택률 통계',
      });

      await makeOrchestrator([task], slackNotifier, false).runGroup(
        'pr-review-sweep',
        [makeEntry('pr-review-sweep', 'pr-review-sweep')],
        'U1',
        'C1',
      );

      expect(slackNotifier.recordSuppressedDelivery).not.toHaveBeenCalled();
      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
    });

    // 콘솔 항목도 전달 산출물이다 — 다른 task 실패에 끌려 전멸로 판정되면 안 된다.
    it('같은 그룹의 다른 task 가 실패해도 성공한 콘솔 항목은 원장에 남고 전멸로 보지 않는다', async () => {
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: '1.1' }),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      };
      const failing = makeTask('weekly-summary', {
        skip: false,
        summaryText: '',
      });
      failing.run.mockRejectedValue(new Error('모델 실패'));
      const tasks = [
        makeTask('run-sweeper', { skip: false, summaryText: '콘솔 요약' }),
        failing,
      ];

      await expect(
        makeOrchestrator(tasks, slackNotifier).runGroup(
          'mixed',
          [
            makeEntry('run-sweeper', 'run-sweeper'),
            makeEntry('weekly-summary', 'weekly-summary'),
          ],
          'U1',
          'C1',
        ),
      ).resolves.toBeUndefined();

      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ itemKinds: ['run-sweeper'] }),
      );
      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
    });

    // 되돌린 항목도 원래 발송 필드를 지녀야 한다 — detailIsOnlyCopy 를 잃으면 메인 ts 가 비는 회차에
    // 상세 대피가 빠져 원장에도 Slack 에도 전문이 남지 않는다.
    it('원장 실패로 되돌린 항목은 메인 ts 가 없어도 유일 사본 상세를 채널로 대피한다', async () => {
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: undefined }),
        recordSuppressedDelivery: jest
          .fn()
          .mockRejectedValue(new Error('db unavailable')),
      };
      const task = makeTask('run-sweeper', {
        skip: false,
        summaryText: '정리 요약',
        detailText: '정리 상세 전문',
        detailIsOnlyCopy: true,
        unfurlLinks: false,
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'run-sweeper',
        [makeEntry('run-sweeper', 'run-sweeper')],
        'U1',
        'C1',
      );

      expect(slackNotifier.postMessage).toHaveBeenCalledTimes(2);
      expect(slackNotifier.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          target: 'C1',
          text: '정리 상세 전문',
          unfurlLinks: false,
        }),
      );
      expect(slackNotifier.postMessage.mock.calls[1][0]).not.toHaveProperty(
        'threadTs',
      );
    });

    // 원장이 유일한 사본이라, 못 쓰면 버리지 않고 종전처럼 Slack 으로 보낸다.
    it('원장 기록에 실패한 콘솔 항목은 Slack 으로 되돌려 보낸다', async () => {
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: '1.1' }),
        recordSuppressedDelivery: jest
          .fn()
          .mockRejectedValue(new Error('db unavailable')),
      };
      const task = makeTask('run-sweeper', {
        skip: false,
        summaryText: '정리 요약',
        detailText: '정리 상세',
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'run-sweeper',
        [makeEntry('run-sweeper', 'run-sweeper')],
        'U1',
        'C1',
      );

      expect(slackNotifier.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'autopilot:run-sweeper',
          itemKinds: ['run-sweeper'],
          text: '정리 요약',
        }),
      );
      expect(slackNotifier.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: '정리 상세', threadTs: '1.1' }),
      );
    });

    it('콘솔 항목을 각 target 원장에 전문으로 기록하고 Slack 에 보내지 않는다', async () => {
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      };
      const task = makeTask('run-sweeper', {
        skip: false,
        summaryText: '요약',
        detailText: '상세 전문',
        detailIsOnlyCopy: true,
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'sweeper',
        [makeEntry('run-sweeper', 'run-sweeper')],
        'U1',
        'C1,C2',
      );

      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledTimes(2);
      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'autopilot:sweeper',
          itemKinds: ['run-sweeper'],
          target: 'C1',
          text: '요약\n\n상세 전문',
          reason: 'CONSOLE_ROUTE',
        }),
      );
      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledWith(
        expect.objectContaining({ target: 'C2' }),
      );
      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
    });

    // knowledge-lint 의 중복 정리처럼 "보고한 뒤에만" 도는 후처리가 콘솔 경로에서도 돌아야 한다.
    it('콘솔 항목의 onDelivered 는 원장 기록 뒤에 부른다', async () => {
      const calls: string[] = [];
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest.fn().mockImplementation(async () => {
          calls.push('record');
        }),
      };
      const onDelivered = jest.fn().mockImplementation(async () => {
        calls.push('onDelivered');
      });
      const task = makeTask('knowledge-lint', {
        skip: false,
        summaryText: '중복 3건 정리 예정',
        onDelivered,
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'knowledge-lint',
        [makeEntry('knowledge-lint', 'knowledge-lint')],
        'U1',
        'C1',
      );

      expect(calls).toEqual(['record', 'onDelivered']);
      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
    });

    it('원장 기록에 실패한 콘솔 항목의 onDelivered 는 Slack 발송 뒤에 부른다', async () => {
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: '1.1' }),
        recordSuppressedDelivery: jest
          .fn()
          .mockRejectedValue(new Error('db unavailable')),
      };
      const onDelivered = jest.fn().mockResolvedValue(undefined);
      const task = makeTask('knowledge-lint', {
        skip: false,
        summaryText: '중복 3건 정리 예정',
        onDelivered,
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'knowledge-lint',
        [makeEntry('knowledge-lint', 'knowledge-lint')],
        'U1',
        'C1',
      );

      expect(slackNotifier.postMessage).toHaveBeenCalledTimes(1);
      expect(onDelivered).toHaveBeenCalledTimes(1);
      expect(
        slackNotifier.postMessage.mock.invocationCallOrder[0],
      ).toBeLessThan(onDelivered.mock.invocationCallOrder[0]);
    });

    it('혼합 그룹은 Slack 항목만 합치고 taskId 를 기록한다', async () => {
      const slackNotifier = {
        postMessage: jest.fn().mockResolvedValue({ ts: undefined }),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
      };
      const tasks = [
        makeTask('run-sweeper', { skip: false, summaryText: '콘솔 요약' }),
        makeTask('weekly-summary', { skip: false, summaryText: 'Slack 요약' }),
      ];

      await makeOrchestrator(tasks, slackNotifier).runGroup(
        'mixed',
        [
          makeEntry('run-sweeper', 'run-sweeper'),
          makeEntry('weekly-summary', 'weekly-summary'),
        ],
        'U1',
        'C1',
      );

      expect(slackNotifier.postMessage).toHaveBeenCalledTimes(1);
      expect(slackNotifier.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'autopilot:mixed',
          itemKinds: ['weekly-summary'],
          text: 'Slack 요약',
        }),
      );
    });

    it('콘솔 항목의 승인 카드는 여전히 Slack 에 게시한다', async () => {
      const slackNotifier = {
        postMessage: jest.fn(),
        recordSuppressedDelivery: jest.fn().mockResolvedValue(undefined),
        postPreviewMessage: jest
          .fn()
          .mockResolvedValue({ channelId: 'C1', messageTs: '1.1' }),
      };
      const task = makeTask('docs-sync-audit', {
        skip: false,
        summaryText: '콘솔 요약',
        detailText: '콘솔 전문',
        preview: {
          kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
          payload: { pageId: 'p1' },
          previewText: '승인 카드',
        },
      });

      await makeOrchestrator([task], slackNotifier).runGroup(
        'docs-sync-audit',
        [makeEntry('docs-sync-audit', 'docs-sync-audit')],
        'U1',
        'C1',
      );

      expect(slackNotifier.postMessage).not.toHaveBeenCalled();
      expect(slackNotifier.postPreviewMessage).toHaveBeenCalledTimes(1);
      expect(slackNotifier.recordSuppressedDelivery).toHaveBeenCalledTimes(1);
    });
  });
});
