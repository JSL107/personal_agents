import { stubOf } from '../../common/testing/stub.helper';
import { ApplyPreviewUsecase } from '../../preview-gate/application/apply-preview.usecase';
import { CancelPreviewUsecase } from '../../preview-gate/application/cancel-preview.usecase';
import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { ExpirePreviewsUsecase } from '../../preview-gate/application/expire-previews.usecase';
import { FindPreviewByIdUsecase } from '../../preview-gate/application/find-preview-by-id.usecase';
import { PreviewActionRepositoryPort } from '../../preview-gate/domain/port/preview-action.repository.port';
import {
  PREVIEW_KIND,
  PREVIEW_STATUS,
  PreviewAction,
} from '../../preview-gate/domain/preview-action.type';
import {
  AppendPriorityEntryResult,
  PriorityRecordRepositoryPort,
} from '../domain/port/priority-record.repository.port';
import {
  PriorityCommand,
  PriorityField,
  PriorityRecord,
} from '../domain/priority-record.type';
import { PriorityRecordApplier } from '../infrastructure/priority-record.applier';
import { PriorityRecordCanceller } from '../infrastructure/priority-record.canceller';
import { HandlePriorityRecordCommandUsecase } from './handle-priority-record-command.usecase';
import { PreparePriorityCardUsecase } from './prepare-priority-card.usecase';
import { PriorityRecordConsoleService } from './priority-record-console.service';

const OWNER = 'U_OWNER';
const NOW = new Date('2026-12-29T03:00:00.000Z');
const SECRET = '도서 앱';
const DECISION = [
  '우선순위 기록',
  '일: 도서 앱 1월 출시 준비',
  '정한 사람: 내가 정함',
  '기준: 독자가 바로 쓰는 것부터',
  '먼저: 도서 앱 검색 고치기 / 나 / 1월 5일',
  '나중: 도서 앱 책장 꾸미기 / 출시와 관계없음',
];
const RESULT = [
  '지킴: 못 지킴',
  '실제: 도서 앱 검색을 끝내지 못함',
  '숫자: 검색 실패 9건',
];

interface StoredEntry {
  previewId: string;
}

interface StoredRecord {
  slackUserId: string;
  previewId: string;
  record: PriorityRecord;
  entries: StoredEntry[];
}

const clone = <T>(value: T): T => structuredClone(value);

const buildStores = () => {
  const previews = new Map<string, PreviewAction>();
  const decisions: StoredRecord[] = [];
  const readPreview = (id: string): PreviewAction => {
    const found = previews.get(id);
    if (!found) {
      throw new Error('preview not found');
    }
    return found;
  };
  const change = (id: string, patch: Partial<PreviewAction>): PreviewAction => {
    const next = { ...readPreview(id), ...patch };
    previews.set(id, next);
    return clone(next);
  };
  const findDecision = (slackUserId: string, decisionId: number) =>
    decisions.find(
      ({ slackUserId: owner, record }) =>
        owner === slackUserId && record.id === decisionId,
    );
  const previewMethods: Partial<PreviewActionRepositoryPort> = {
    create: async ({ ttlMs, ...input }) => {
      const id = `p${previews.size + 1}`;
      previews.set(id, {
        ...clone(input),
        id,
        status: PREVIEW_STATUS.PENDING,
        createdAt: NOW,
        expiresAt: new Date(Date.now() + ttlMs),
        appliedAt: null,
        cancelledAt: null,
        slackChannelId: null,
        slackMessageTs: null,
        slackThreadTs: null,
        lastFailedAt: null,
        lastFailureReason: null,
        applyProgress: null,
      });
      return clone(readPreview(id));
    },
    findById: async (id) => clone(previews.get(id) ?? null),
    transition: async ({ id, status }) => change(id, { status }),
    transitionIfStatus: async ({ id, from, to }) =>
      readPreview(id).status === from ? change(id, { status: to }) : null,
    beginApply: jest.fn().mockResolvedValue({ done: [] }),
    endApply: jest.fn().mockResolvedValue(undefined),
    clearApplyProgress: jest.fn().mockResolvedValue(undefined),
    recordApplyFailure: async ({ id, reason, at }) => {
      change(id, { lastFailureReason: reason, lastFailedAt: at });
    },
    cancelIfProgressUnchanged: async ({ id }) =>
      change(id, { status: PREVIEW_STATUS.CANCELLED }),
    clearContent: async ({ id, previewText }) => {
      change(id, { payload: {}, previewText, slackText: null });
    },
    findByPayloadValue: async ({ slackUserId, payloadPath, payloadValue }) =>
      [...previews.values()]
        .filter(
          (preview) =>
            preview.slackUserId === slackUserId &&
            (preview.payload as Record<string, unknown>)[payloadPath[0]] ===
              payloadValue,
        )
        .map(clone),
    findExpiredPending: async ({ now }) =>
      [...previews.values()]
        .filter(
          ({ status, expiresAt }) =>
            status === PREVIEW_STATUS.PENDING && expiresAt <= now,
        )
        .map(clone),
  };
  const previewRepository = stubOf<PreviewActionRepositoryPort>(previewMethods);
  const repository: PriorityRecordRepositoryPort = {
    create: async ({ slackUserId, previewId, ...content }) => {
      const saved = decisions.find((row) => row.previewId === previewId);
      if (saved) {
        return saved.record.id;
      }
      const id = decisions.length + 1;
      const record = { ...clone(content), id, redactedAt: null, entries: [] };
      decisions.push({ slackUserId, previewId, record, entries: [] });
      return id;
    },
    append: async ({ slackUserId, decisionId, previewId, ...entry }) => {
      const row = findDecision(slackUserId, decisionId);
      if (!row) {
        return AppendPriorityEntryResult.NOT_FOUND;
      }
      if (row.record.redactedAt !== null) {
        return AppendPriorityEntryResult.REDACTED;
      }
      if (!row.entries.some((saved) => saved.previewId === previewId)) {
        const id = row.entries.length + 1;
        row.entries.push({ previewId });
        row.record.entries.push({ ...clone(entry), id });
      }
      return AppendPriorityEntryResult.SAVED;
    },
    redact: async ({ slackUserId, decisionId, redactedAt }) => {
      const row = findDecision(slackUserId, decisionId);
      if (!row) {
        return null;
      }
      row.record.cells = null;
      row.record.redactedAt ??= redactedAt;
      row.record.entries.forEach((entry) => {
        entry.content = null;
      });
      return [row.previewId, ...row.entries.map((entry) => entry.previewId)];
    },
    find: async ({ slackUserId, decisionId }) =>
      clone(findDecision(slackUserId, decisionId)?.record ?? null),
    findAll: async (slackUserId) =>
      decisions
        .filter((row) => row.slackUserId === slackUserId)
        .map(({ record }) => clone(record)),
  };
  // 두 표에 남은 것 전부. 가림·취소 뒤 원래 내용이 없는지 이 글자열로 본다.
  const dump = async (): Promise<string> =>
    JSON.stringify([[...previews.values()], decisions]);
  return { previewRepository, repository, dump };
};

const setup = () => {
  const { previewRepository, repository, dump } = buildStores();
  const card = { update: jest.fn().mockResolvedValue(undefined) };
  const cancellers = [new PriorityRecordCanceller(previewRepository)];
  const cancel = new CancelPreviewUsecase(previewRepository, cancellers, card);
  const applier = new PriorityRecordApplier(
    repository,
    previewRepository,
    cancel,
  );
  const apply = new ApplyPreviewUsecase(
    previewRepository,
    [applier],
    [],
    cancellers,
    card,
  );
  const expire = new ExpirePreviewsUsecase(previewRepository, cancellers, card);
  const prepare = new PreparePriorityCardUsecase(
    repository,
    new CreatePreviewUsecase(previewRepository),
    cancel,
  );
  const usecase = new HandlePriorityRecordCommandUsecase(repository, prepare);
  const consoleService = new PriorityRecordConsoleService(
    repository,
    prepare,
    new FindPreviewByIdUsecase(previewRepository),
    apply,
    cancel,
  );
  const send = (lines: string[], now = NOW) =>
    usecase.execute({ slackUserId: OWNER, text: lines.join('\n'), now });
  const makeCard = async (lines: string[], now = NOW): Promise<string> => {
    const [reply] = await send(lines, now);
    if (!reply.previewId) {
      throw new Error(`카드가 아니다: ${reply.text}`);
    }
    return reply.previewId;
  };
  const approve = (previewId: string) =>
    apply.execute({ previewId, slackUserId: OWNER });
  const save = async (lines: string[], now = NOW): Promise<number> => {
    await approve(await makeCard(lines, now));
    return (await repository.findAll(OWNER)).at(-1)?.id ?? 0;
  };
  const exportText = async (): Promise<string> =>
    (await send(['우선순위 내보내기'])).map(({ text }) => text).join('\n');
  return {
    previewRepository,
    repository,
    dump,
    applier,
    cancel,
    expire,
    apply,
    send,
    makeCard,
    approve,
    save,
    exportText,
    consoleService,
  };
};

describe('우선순위 기록 흐름', () => {
  beforeEach(() => {
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('승인 전에는 기록이 없고, 취소하면 카드 내용도 비워진다', async () => {
    const flow = setup();
    const previewId = await flow.makeCard(DECISION);

    expect(await flow.repository.findAll(OWNER)).toEqual([]);
    expect(await flow.dump()).toContain(SECRET);

    await flow.cancel.execute({ previewId, slackUserId: OWNER });

    expect(await flow.repository.findAll(OWNER)).toEqual([]);
    expect(await flow.dump()).not.toContain(SECRET);
  });

  it.each(['스위퍼', '늦은 승인'])(
    '%s 로 만료돼도 기록이 없고 카드 내용이 비워진다',
    async (path) => {
      const flow = setup();
      const previewId = await flow.makeCard(DECISION);
      const later = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);

      if (path === '스위퍼') {
        await flow.expire.execute({ now: later });
      } else {
        await expect(
          flow.apply.execute({ previewId, slackUserId: OWNER, now: later }),
        ).rejects.toThrow('만료');
      }

      expect((await flow.previewRepository.findById(previewId))?.status).toBe(
        PREVIEW_STATUS.EXPIRED,
      );
      expect(await flow.repository.findAll(OWNER)).toEqual([]);
      expect(await flow.dump()).not.toContain(SECRET);
    },
  );

  it('카드 비우기에 실패하면 취소하지 않고 번호를 알리며, 다시 누르면 된다', async () => {
    const flow = setup();
    const previewId = await flow.makeCard(DECISION);
    jest
      .spyOn(flow.previewRepository, 'clearContent')
      .mockRejectedValueOnce(new Error(SECRET));
    const press = () => flow.cancel.execute({ previewId, slackUserId: OWNER });

    await expect(press()).rejects.toThrow(previewId);
    expect((await flow.previewRepository.findById(previewId))?.status).toBe(
      PREVIEW_STATUS.PENDING,
    );

    await press();
    expect(await flow.dump()).not.toContain(SECRET);
  });

  it('같은 카드를 두 번 승인해도 하나만 저장한다', async () => {
    const flow = setup();
    const previewId = await flow.makeCard(DECISION);
    const preview = await flow.previewRepository.findById(previewId);

    await flow.approve(previewId);
    await expect(flow.approve(previewId)).rejects.toThrow();
    // 프로세스가 저장 직후 죽어 applier 가 처음부터 다시 도는 경우.
    await flow.applier.apply(preview as PreviewAction);

    expect(await flow.repository.findAll(OWNER)).toHaveLength(1);
  });

  it('12월 29일에 적은 12월 20일은 올해로 읽고 나중에 적음을 붙인다', async () => {
    const flow = setup();
    const [reply] = await flow.send([...DECISION, '정한 날: 12월 20일']);

    expect(reply.text).toContain('정한 날: 2026-12-20 · 나중에 적음(9일 뒤)');
    expect(reply.text).toContain('/ 2027-01-05');

    await flow.approve(reply.previewId ?? '');
    const [list] = await flow.send(['우선순위 목록']);
    expect(list.text).toContain('나중에 적음(9일 뒤)');
    const exported = await flow.exportText();
    expect(exported).toContain('나중에 적음(9일 뒤)');
    expect(exported).toContain('나중에 적음 1건');
  });

  it('오늘 적고 내일 승인해도 나중에 적음이 붙지 않고, 두 시각을 모두 남긴다', async () => {
    const flow = setup();
    const previewId = await flow.makeCard([...DECISION, '정한 날: 오늘']);
    const tomorrow = new Date(NOW.getTime() + 23 * 60 * 60 * 1000);
    jest.setSystemTime(tomorrow);
    await flow.approve(previewId);

    const [record] = await flow.repository.findAll(OWNER);
    expect(record.writtenAt).toEqual(NOW);
    expect(record.approvedAt).toEqual(tomorrow);
    expect(await flow.exportText()).not.toContain('나중에 적음(');
  });

  it('정한 날을 안 적으면 그렇게 표시한다', async () => {
    const flow = setup();
    const [reply] = await flow.send(DECISION);
    expect(reply.text).toContain('정한 날 안 적음(적은 날로 봄)');
    expect(reply.text).toContain('확인: 2027-01-12');
  });

  it('결과와 수정을 덧붙여도 처음 결정은 그대로이고 변천이 보인다', async () => {
    const flow = setup();
    const id = await flow.save([...DECISION, '정한 날: 12월 20일']);
    const [before] = await flow.repository.findAll(OWNER);

    await flow.save([`우선순위 결과 ${id}`, ...RESULT]);
    await flow.save(
      [
        `우선순위 수정 ${id}`,
        '종류: 잘못 적음',
        '칸: 지킴',
        '새 값: 지킴',
        '이유: 배포 날짜를 잘못 봄',
      ],
      new Date('2027-02-01T03:00:00.000Z'),
    );
    await flow.save([
      `우선순위 수정 ${id}`,
      '종류: 잘못 적음',
      '칸: 정한 날',
      '새 값: 12월 29일',
      '이유: 날짜를 잘못 봄',
    ]);

    const [after] = await flow.repository.findAll(OWNER);
    expect(after.cells).toEqual(before.cells);
    expect(after.writtenAt).toEqual(before.writtenAt);
    expect(after.entries).toHaveLength(3);
    const exported = await flow.exportText();
    expect(exported).toContain('못 지킴(2026-12-29) → 지킴(2027-02-01)');
    // 정한 날을 고쳐도 처음의 "나중에 적음" 은 남는다.
    expect(exported).toContain('나중에 적음(9일 뒤)');
  });

  it('가리면 기록과 관련 카드에서 내용이 사라지고 대기 카드는 취소된다', async () => {
    const flow = setup();
    const id = await flow.save(DECISION);
    await flow.save([`우선순위 결과 ${id}`, ...RESULT]);
    const waiting = await flow.makeCard([`우선순위 결과 ${id}`, ...RESULT]);
    const redactCard = await flow.makeCard([`우선순위 가림 ${id}`]);
    expect(await flow.dump()).toContain(SECRET);

    const { resultText } = await flow.approve(redactCard);

    expect(resultText).toContain('Slack에서 직접 지워 주세요');
    expect(resultText).toContain('DB 백업');
    const left = await flow.dump();
    expect(left).not.toContain(SECRET);
    expect(left).not.toContain('검색 실패');
    expect((await flow.previewRepository.findById(waiting))?.status).toBe(
      PREVIEW_STATUS.CANCELLED,
    );
    const [refused] = await flow.send([`우선순위 결과 ${id}`, ...RESULT]);
    expect(refused.previewId).toBeUndefined();
    expect(refused.text).toContain('가린 기록');
    expect(await flow.exportText()).toContain(`${id}번 (가림)`);
  });

  it('가림과 겹친 대기 카드는 저장 직전에 다시 확인해 거절한다', async () => {
    const flow = setup();
    const id = await flow.save(DECISION);
    const waiting = await flow.makeCard([`우선순위 결과 ${id}`, ...RESULT]);
    await flow.repository.redact({
      slackUserId: OWNER,
      decisionId: id,
      redactedAt: NOW,
    });

    await expect(flow.approve(waiting)).rejects.toThrow('가린 기록');
    expect((await flow.repository.findAll(OWNER))[0].entries).toEqual([]);
  });

  it('기록을 읽은 뒤 카드를 만들기 전에 가림이 끝나도 카드에 내용이 남지 않는다', async () => {
    const flow = setup();
    const id = await flow.save(DECISION);
    const redactCard = await flow.makeCard([`우선순위 가림 ${id}`]);
    const { create } = flow.previewRepository;
    jest
      .spyOn(flow.previewRepository, 'create')
      .mockImplementationOnce(async (input) => {
        await flow.approve(redactCard);
        return create(input);
      });

    const [reply] = await flow.send([`우선순위 결과 ${id}`, ...RESULT]);

    expect(reply.previewId).toBeUndefined();
    expect(reply.text).toContain('가린 기록');
    const left = await flow.dump();
    expect(left).not.toContain(SECRET);
    expect(left).not.toContain('검색 실패');
  });

  it('새 결과에서 비운 칸에 이전 결과의 근거와 숫자를 쓰지 않는다', async () => {
    const flow = setup();
    const id = await flow.save(DECISION);
    await flow.save([
      `우선순위 결과 ${id}`,
      '지킴: 일부',
      '실제: 검색만 고침',
      '숫자: 7건',
      '근거: https://example.com/old',
    ]);
    await flow.save([`우선순위 결과 ${id}`, '지킴: 지킴', '실제: 모두 끝냄']);

    const exported = await flow.exportText();
    expect(exported).toContain('### 근거\n- 근거: 본인 기록');
    expect(exported).not.toContain('결과 때 7건');
    expect(exported).toContain('숫자: 7건(2026-12-29) → 비움(2026-12-29)');
  });

  it('가림 중 카드 비우기가 실패하면 번호를 알리고, 다시 승인하면 마저 지운다', async () => {
    const flow = setup();
    const id = await flow.save(DECISION);
    const redactCard = await flow.makeCard([`우선순위 가림 ${id}`]);
    jest
      .spyOn(flow.previewRepository, 'clearContent')
      .mockRejectedValueOnce(new Error(SECRET));

    await expect(flow.approve(redactCard)).rejects.toThrow(`${id}번`);
    await flow.approve(redactCard);

    expect(await flow.dump()).not.toContain(SECRET);
  });

  it('저장 오류에 섞인 내용은 고정 문구로 바꾼다', async () => {
    const flow = setup();
    const previewId = await flow.makeCard(DECISION);
    jest
      .spyOn(flow.repository, 'create')
      .mockRejectedValueOnce(new Error(`Invalid value ${SECRET}`));

    await expect(flow.approve(previewId)).rejects.toThrow(
      /^우선순위 기록 저장 실패$/,
    );
    const saved = await flow.previewRepository.findById(previewId);
    expect(saved?.lastFailureReason).toBe('[apply] 우선순위 기록 저장 실패');
  });

  it('남의 기록은 번호를 알아도 보이지 않는다', async () => {
    const flow = setup();
    const id = await flow.save(DECISION);
    const found = await flow.repository.find({
      slackUserId: 'U_OTHER',
      decisionId: id,
    });
    expect(found).toBeNull();
  });

  it('민감한 모양이 있으면 카드를 만들지 않고 종류만 알린다', async () => {
    const flow = setup();
    const [reply] = await flow.send([
      ...DECISION,
      '볼 숫자: 문의 / reader@example.com',
    ]);

    expect(reply.previewId).toBeUndefined();
    expect(reply.text).toContain('이메일');
    expect(reply.text).toContain('직접 지우고');
    expect(reply.text).not.toContain('reader@');
    expect(reply.text).not.toContain(SECRET);
    expect(await flow.dump()).not.toContain('reader@');
  });

  it('빠진 칸은 추측하지 않고 적은 내용을 그대로 둔 채 표시해 돌려준다', async () => {
    const flow = setup();
    const lines = DECISION.filter((line) => !line.startsWith('기준'));
    const [reply] = await flow.send(lines);

    expect(reply.previewId).toBeUndefined();
    expect(reply.text).toContain('기준: ⟵ 적어 주세요');
    expect(reply.text).toContain('일: 도서 앱 1월 출시 준비');

    // 돌려받은 양식의 빈칸만 채워 다시 보내면 카드가 된다.
    const form = reply.text.split('```')[1].trim();
    const filled = form.replace('기준:', '기준: 독자가 바로 쓰는 것부터');
    const [again] = await flow.send([filled]);
    expect(again.previewId).toBeDefined();
    expect(again.text).not.toContain('⟵');
  });

  it('명령만 보내면 빈 양식, 결과 N 만 보내면 처음 결정 요약과 양식을 준다', async () => {
    const flow = setup();
    const [blank] = await flow.send(['우선순위 기록']);
    expect(blank.text).toContain('회사 정보는 빼고, 사람은 역할로 적어 주세요');
    const id = await flow.save(DECISION);
    const [overview] = await flow.send([`우선순위 결과 ${id}`]);
    expect(overview.text).toContain('일: 도서 앱 1월 출시 준비');
    expect(overview.text).toContain('실제:');
    expect(overview.previewId).toBeUndefined();
  });

  it('처음 결정의 칸은 payload 이름표와 같다', async () => {
    const flow = setup();
    await flow.save(DECISION);
    const [record] = await flow.repository.findAll(OWNER);
    expect(record.cells?.[PriorityField.FIRST]).toEqual([
      '도서 앱 검색 고치기 / 나 / 2027-01-05',
    ]);
  });
});

describe('콘솔 우선순위 탭', () => {
  const FORM = [
    { field: PriorityField.WORK, value: '도서 앱 R&D <1차>\n출시' },
    { field: PriorityField.DECIDER, value: '내가 정함' },
    { field: PriorityField.CRITERION, value: '급한 것' },
    { field: PriorityField.FIRST, value: '검색 고치기' },
    { field: PriorityField.LATER, value: '책장 / 급하지 않음' },
    { field: PriorityField.CHECK_ON, value: '2026-12-29' },
  ];
  const fill = ({
    flow,
    command = PriorityCommand.RECORD as const,
    number = null,
    lines = FORM,
  }: {
    flow: ReturnType<typeof setup>;
    command?: PriorityCommand.RECORD | PriorityCommand.REDACT;
    number?: number | null;
    lines?: typeof FORM;
  }) =>
    flow.consoleService.prepare({
      slackUserId: OWNER,
      command,
      number,
      lines,
      now: NOW,
    });

  it('적용을 눌러야 저장되고, 적은 글자를 바꾸지 않고 보여 준다', async () => {
    const flow = setup();
    const card = await fill({ flow });

    expect(card.lines).toContain('일: 도서 앱 R&D <1차> 출시');
    expect(card.problems).toEqual([]);
    expect(await flow.consoleService.list(OWNER)).toEqual([]);

    const message = await flow.consoleService.apply({
      slackUserId: OWNER,
      previewId: card.previewId ?? '',
    });

    expect(message).toContain('저장했어요');
    const [record] = await flow.consoleService.list(OWNER);
    expect(record).toMatchObject({
      id: 1,
      kept: null,
      hasResult: false,
      dateNotes: ['정한 날 안 적음(적은 날로 봄)'],
    });
    expect(record.current).toContainEqual({
      field: '먼저',
      values: ['검색 고치기 / 나 / 없음'],
    });
  });

  it('고칠 칸을 칸 이름과 함께 돌려주고 카드를 만들지 않는다', async () => {
    const flow = setup();
    const lines = FORM.filter(({ field }) => field !== PriorityField.CRITERION);
    const card = await fill({
      flow,
      lines: [...lines, { field: PriorityField.DECIDED_ON, value: '내일' }],
    });

    expect(card.previewId).toBeNull();
    expect(card.problems.map(({ field }) => field)).toEqual([
      '정한 날',
      '기준',
    ]);
    expect(await flow.dump()).not.toContain(SECRET);
  });

  it('민감한 모양은 종류만 알리고 내용을 되풀이하지 않는다', async () => {
    const flow = setup();
    const card = await fill({
      flow,
      lines: [
        ...FORM,
        { field: PriorityField.METRIC, value: 'reader@example.com / 1' },
      ],
    });
    expect(card.previewId).toBeNull();
    expect(card.notice).toContain('이메일');
    expect(JSON.stringify(card)).not.toContain('reader@');
  });

  it('이미 적용한 카드를 다시 눌러도 기록은 하나이고, 취소는 저장됐다고 알린다', async () => {
    const flow = setup();
    const card = await fill({ flow });
    const target = { slackUserId: OWNER, previewId: card.previewId ?? '' };
    await flow.consoleService.apply(target);

    expect(await flow.consoleService.apply(target)).toContain('이미 적용한');
    await expect(flow.consoleService.cancel(target)).rejects.toThrow(
      '이미 적용한',
    );
    expect(await flow.consoleService.list(OWNER)).toHaveLength(1);
  });

  it('취소가 실패하면 오류로 알려 다시 하게 하고, 이미 취소된 카드는 그대로 둔다', async () => {
    const flow = setup();
    const card = await fill({ flow });
    const target = { slackUserId: OWNER, previewId: card.previewId ?? '' };
    jest
      .spyOn(flow.previewRepository, 'clearContent')
      .mockRejectedValueOnce(new Error('db down'));

    await expect(flow.consoleService.cancel(target)).rejects.toThrow();
    await flow.consoleService.cancel(target);
    expect(await flow.dump()).not.toContain(SECRET);
    await expect(flow.consoleService.cancel(target)).resolves.toBeUndefined();
  });

  it('다른 종류의 승인 카드는 이 경로로 처리하지 못한다', async () => {
    const flow = setup();
    const other = await flow.previewRepository.create({
      slackUserId: OWNER,
      kind: PREVIEW_KIND.PRODUCT_GOAL,
      payload: {},
      previewText: '목표',
      ttlMs: 1000,
    });
    const target = { slackUserId: OWNER, previewId: other.id };

    await expect(flow.consoleService.apply(target)).rejects.toThrow('못했어요');
    await expect(flow.consoleService.cancel(target)).rejects.toThrow(
      '못했어요',
    );
    expect((await flow.previewRepository.findById(other.id))?.status).toBe(
      PREVIEW_STATUS.PENDING,
    );
  });

  it('취소하면 카드 내용이 비워지고, 가린 기록은 내용 없이 보인다', async () => {
    const flow = setup();
    const cancelled = await fill({ flow });
    await flow.consoleService.cancel({
      slackUserId: OWNER,
      previewId: cancelled.previewId ?? '',
    });
    expect(await flow.dump()).not.toContain(SECRET);

    const id = await flow.save(DECISION);
    const redact = await fill({
      flow,
      command: PriorityCommand.REDACT,
      number: id,
      lines: [],
    });
    expect(redact.lines.join()).toContain('되돌릴 수 없어요');
    await flow.consoleService.apply({
      slackUserId: OWNER,
      previewId: redact.previewId ?? '',
    });
    const [record] = await flow.consoleService.list(OWNER);
    expect(record.redactedAt).not.toBeNull();
    expect(JSON.stringify(record)).not.toContain(SECRET);
  });
});
