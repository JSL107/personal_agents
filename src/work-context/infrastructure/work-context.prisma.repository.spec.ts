import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { PREVIEW_KIND } from '../../preview-gate/domain/preview-action.type';
import { PreviewActionPrismaRepository } from '../../preview-gate/infrastructure/preview-action.prisma.repository';
import { PrismaService } from '../../prisma/prisma.service';
import { ApplyWorkContextCorrectionsUsecase } from '../../schedule/application/apply-work-context-corrections.usecase';
import { ApproveWorkContextProposalUsecase } from '../application/approve-work-context-proposal.usecase';
import { CloseWorkContextProposalUsecase } from '../application/close-work-context-proposal.usecase';
import { DeleteWorkContextVersionUsecase } from '../application/delete-work-context-version.usecase';
import { DeleteWorkCorrectionUsecase } from '../application/delete-work-correction.usecase';
import { ProposeWorkContextFromFeedbackUsecase } from '../application/propose-work-context-from-feedback.usecase';
import { ReadWorkCorrectionUsecase } from '../application/read-work-correction.usecase';
import { SaveWorkContextUsecase } from '../application/save-work-context.usecase';
import { SaveWorkCorrectionUsecase } from '../application/save-work-correction.usecase';
import {
  WorkContextProposalStatus,
  WorkContextRuleEffect,
  WorkContextRuleSignal,
  WorkContextScope,
  WorkCorrectionChoice,
  WorkCorrectionRecordMarker,
} from '../domain/work-context.type';
import { WorkContextPreviewApplier } from './work-context.preview-applier';
import { WorkContextPrismaRepository } from './work-context.prisma.repository';
import { WorkContextPrismaUnitOfWork } from './work-context.prisma.unit-of-work';

const describeDatabase = process.env.WORK_CONTEXT_TEST_DATABASE_URL
  ? describe
  : describe.skip;

describeDatabase('업무 맥락 노트의 승인 저장', () => {
  const databaseUrl =
    process.env.WORK_CONTEXT_TEST_DATABASE_URL ??
    'postgresql://test:test@127.0.0.1:1/work_context_test';
  const parsed = new URL(databaseUrl);
  if (
    parsed.hostname !== '127.0.0.1' ||
    parsed.pathname !== '/work_context_test'
  ) {
    throw new Error(
      '업무 노트 통합 테스트는 격리된 로컬 테스트 DB만 허용합니다.',
    );
  }
  const client = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  const repository = new WorkContextPrismaRepository(client as PrismaService);
  const applyCorrections = new ApplyWorkContextCorrectionsUsecase(repository);
  const approve = new ApproveWorkContextProposalUsecase(
    new WorkContextPrismaUnitOfWork(client as PrismaService),
  );
  const reject = new CloseWorkContextProposalUsecase(
    new WorkContextPrismaUnitOfWork(client as PrismaService),
  );
  const saveCorrection = new SaveWorkCorrectionUsecase(
    new WorkContextPrismaUnitOfWork(client as PrismaService),
  );
  const deleteCorrection = new DeleteWorkCorrectionUsecase(
    new WorkContextPrismaUnitOfWork(client as PrismaService),
  );
  const readCorrection = new ReadWorkCorrectionUsecase(
    new WorkContextPrismaUnitOfWork(client as PrismaService),
  );
  const deleteVersion = new DeleteWorkContextVersionUsecase(
    new WorkContextPrismaUnitOfWork(client as PrismaService),
  );
  const owner = `work-context-test-${randomUUID()}`;
  const otherOwner = `work-context-test-${randomUUID()}`;

  const seedReport = async ({
    revisions = ['revision-1'],
    reportOwner = owner,
  }: {
    revisions?: Array<string | null>;
    reportOwner?: string;
  } = {}) => {
    const scheduleItems = await Promise.all(
      revisions.map((_, position) =>
        client.scheduleItem.create({
          data: {
            slackUserId: reportOwner,
            title: `보고 항목 ${position + 1}`,
            status: 'IN_PROGRESS',
          },
        }),
      ),
    );
    const report = await client.dailyTodoList.create({
      data: {
        slackUserId: reportOwner,
        kstDate: '2026-12-16',
        status: 'LISTED',
        entries: {
          create: scheduleItems.map((item, position) => ({
            scheduleItemId: item.id,
            turn: 'UNKNOWN',
            observed: false,
            position,
            signalRevision: revisions[position],
          })),
        },
      },
    });
    return {
      reportListId: report.id,
      scheduleItemIds: scheduleItems.map((item) => item.id),
    };
  };

  beforeEach(async () => {
    await client.dailyTodoList.deleteMany({
      where: { slackUserId: { in: [owner, otherOwner] } },
    });
    await client.scheduleItem.deleteMany({
      where: { slackUserId: { in: [owner, otherOwner] } },
    });
    await client.agentRunVerdict.deleteMany({ where: { slackUserId: owner } });
    await client.previewAction.deleteMany({ where: { slackUserId: owner } });
    await client.workContextCorrection.deleteMany({
      where: { ownerUserId: owner },
    });
    await client.workContextCorrectionHead.deleteMany({
      where: { ownerUserId: owner },
    });
    await client.workContextProposal.deleteMany({
      where: { ownerUserId: owner },
    });
    await client.workContextVersion.deleteMany({
      where: { ownerUserId: owner },
    });
    await client.workContextHead.deleteMany({ where: { ownerUserId: owner } });
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it('승인 전에는 다른 사람뿐 아니라 소유자에게도 제안이 활성 노트로 보이지 않는다', async () => {
    await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '개인 PR은 내 일' }], rules: [] },
    });

    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();
    expect(await repository.findActive({ ownerUserId: otherOwner })).toBeNull();
  });

  it('같은 항목에 동시에 정정하면 하나만 저장한다', async () => {
    const report = await seedReport({ revisions: ['rev-1'] });
    const request = {
      ownerUserId: owner,
      itemId: `schedule:${report.scheduleItemIds[0]}`,
      reportRunId: report.reportListId,
      requestId: 'race-a',
      expectedVersion: 0,
      signalRevision: 'rev-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: null,
    };
    const results = await Promise.all([
      saveCorrection.execute(request),
      saveCorrection.execute({
        ...request,
        requestId: 'race-b',
        choice: WorkCorrectionChoice.NOT_MINE,
      }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'APPLIED',
      'STALE',
    ]);
  });

  it('초기 노트가 없을 때도 동시에 제안을 생성할 수 있다', async () => {
    const input = {
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '역할' }], rules: [] },
    };
    const results = await Promise.all([
      repository.createProposal(input),
      repository.createProposal(input),
    ]);
    expect(new Set(results).size).toBe(2);
  });

  it('같은 피드백 제안 요청을 동시에 다시 받아도 제안과 카드 식별자는 하나다', async () => {
    const input = {
      ownerUserId: owner,
      requestKey: 'feedback-request',
      agentRunId: 10,
      baseVersion: 0,
      document: { entries: [{ text: '정정' }], rules: [] },
    };
    const [first, second] = await Promise.all([
      repository.createFeedbackProposal(input),
      repository.createFeedbackProposal(input),
    ]);
    expect(first).toEqual(second);
    expect(first.previewId).toBeTruthy();
    await expect(
      repository.createFeedbackProposal({
        ...input,
        document: { entries: [{ text: '다른 정정' }], rules: [] },
      }),
    ).rejects.toThrow('다른');
    const previews = new PreviewActionPrismaRepository(client as PrismaService);
    const preview = {
      id: first.previewId,
      slackUserId: owner,
      kind: PREVIEW_KIND.WORK_CONTEXT_NOTE,
      payload: { proposalId: first.proposalId },
      previewText: '제안',
      ttlMs: 60000,
    };
    const [cardA, cardB] = await Promise.all([
      previews.create(preview),
      previews.create(preview),
    ]);
    expect(cardA.id).toBe(cardB.id);
    await expect(
      previews.create({ ...preview, slackUserId: otherOwner }),
    ).rejects.toThrow();
    await client.previewAction.deleteMany({
      where: { id: first.previewId, slackUserId: owner },
    });
  });

  it('피드백은 제안으로 보관하고 승인 후에만 노트에 반영한다', async () => {
    const config = {
      get: jest.fn().mockReturnValue(owner),
    } as unknown as ConfigService;
    const previewRepository = new PreviewActionPrismaRepository(
      client as PrismaService,
    );
    const propose = new ProposeWorkContextFromFeedbackUsecase(
      repository,
      new CreatePreviewUsecase(previewRepository),
      config,
    );
    const feedback = {
      ownerUserId: owner,
      agentRunId: 50,
      note: '개인 PR은 내 일',
      requestId: '1730000000.000001',
    };
    await client.agentRunVerdict.create({
      data: {
        agentRunId: feedback.agentRunId,
        slackUserId: owner,
        facet: 'pm_plan',
        verdict: 'BAD',
        note: feedback.note,
        source: 'button',
      },
    });
    expect(await propose.execute(feedback)).toBe(true);
    expect(await propose.execute(feedback)).toBe(true);
    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();
    const cards = await client.previewAction.findMany({
      where: { slackUserId: owner },
    });
    expect(cards).toHaveLength(1);
    const card = await previewRepository.findById(cards[0].id);
    if (!card) {
      throw new Error('승인 카드가 없습니다.');
    }
    await new WorkContextPreviewApplier(approve, config).apply(card);
    expect(
      (await repository.findActive({ ownerUserId: owner }))?.document.entries[0]
        .text,
    ).toBe(feedback.note);
    const next = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '새 노트' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: next });
    expect(
      await deleteVersion.execute({ ownerUserId: owner, version: 1 }),
    ).toBe(true);
    const redactedCard = await client.previewAction.findUnique({
      where: { id: card.id },
    });
    expect(redactedCard?.previewText).not.toContain(feedback.note);
  });

  it('이유를 수정하거나 지운 뒤에는 이전 피드백 제안을 승인할 수 없다', async () => {
    const config = {
      get: jest.fn().mockReturnValue(owner),
    } as unknown as ConfigService;
    const previewRepository = new PreviewActionPrismaRepository(
      client as PrismaService,
    );
    const propose = new ProposeWorkContextFromFeedbackUsecase(
      repository,
      new CreatePreviewUsecase(previewRepository),
      config,
    );
    const feedback = {
      ownerUserId: owner,
      agentRunId: 52,
      note: '예전 이유',
      requestId: '1730000000.000001',
    };
    await client.agentRunVerdict.create({
      data: {
        agentRunId: 52,
        slackUserId: owner,
        facet: 'pm_plan',
        verdict: 'BAD',
        note: feedback.note,
        source: 'button',
      },
    });
    await propose.execute(feedback);
    const stored = await client.previewAction.findFirstOrThrow({
      where: { slackUserId: owner },
    });
    const card = await previewRepository.findById(stored.id);
    if (!card) {
      throw new Error('승인 카드가 없습니다.');
    }
    await client.agentRunVerdict.updateMany({
      where: { agentRunId: 52, slackUserId: owner },
      data: { note: '바뀐 이유' },
    });
    await expect(
      new WorkContextPreviewApplier(approve, config).apply(card),
    ).rejects.toThrow('바뀌');
    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();
  });

  it('처리된 피드백을 다시 입력하면 새 요청으로 제안할 수 있다', async () => {
    const config = {
      get: jest.fn().mockReturnValue(owner),
    } as unknown as ConfigService;
    const previewRepository = new PreviewActionPrismaRepository(
      client as PrismaService,
    );
    const propose = new ProposeWorkContextFromFeedbackUsecase(
      repository,
      new CreatePreviewUsecase(previewRepository),
      config,
    );
    const feedback = {
      ownerUserId: owner,
      agentRunId: 51,
      note: '같은 의견',
      requestId: '1730000000.000001',
    };
    await propose.execute(feedback);
    const first = await client.previewAction.findFirstOrThrow({
      where: { slackUserId: owner },
    });
    await previewRepository.transition({ id: first.id, status: 'CANCELLED' });
    expect(
      await propose.execute({ ...feedback, requestId: '1730000000.000002' }),
    ).toBe(true);
    const cards = await client.previewAction.findMany({
      where: { slackUserId: owner },
    });
    expect(cards).toHaveLength(2);
    expect(cards.filter((card) => card.status === 'PENDING')).toHaveLength(1);
  });

  it('너무 큰 제안은 승인하지 않고 기존 활성 노트를 유지한다', async () => {
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '가'.repeat(3000) }], rules: [] },
    });
    await expect(
      approve.execute({ ownerUserId: owner, proposalId }),
    ).rejects.toThrow('크기');
    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();
  });

  it('노트 반영 후 진행 기록에 실패해 다시 실행해도 버전은 한 번만 생긴다', async () => {
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '역할' }], rules: [] },
    });
    const config = {
      get: jest.fn().mockReturnValue(owner),
    } as unknown as ConfigService;
    const applier = new WorkContextPreviewApplier(approve, config);
    const preview = { slackUserId: owner, payload: { proposalId } } as never;
    await expect(
      applier.apply(preview, {
        done: [],
        record: jest.fn().mockRejectedValue(new Error('중단')),
      }),
    ).rejects.toThrow('중단');
    await applier.apply(preview, {
      done: [],
      record: jest.fn().mockResolvedValue(undefined),
    });
    expect(
      (
        await repository.findVersions({ ownerUserId: owner, before: null })
      ).items.map((entry) => entry.version),
    ).toEqual([1]);
  });

  it('이전 버전만 삭제하고 현재 버전과 다른 사용자의 버전은 지우지 않는다', async () => {
    const first = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '첫 버전' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: first });
    const second = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '둘째 버전' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: second });
    expect(
      (
        await repository.findVersions({ ownerUserId: owner, before: null })
      ).items.map((entry) => entry.version),
    ).toEqual([2, 1]);
    expect(
      await deleteVersion.execute({ ownerUserId: otherOwner, version: 1 }),
    ).toBe(false);
    expect(
      await deleteVersion.execute({ ownerUserId: owner, version: 2 }),
    ).toBe(false);
    expect(
      await deleteVersion.execute({ ownerUserId: owner, version: 1 }),
    ).toBe(true);
    expect(
      (await client.workContextProposal.findUnique({ where: { id: first } }))
        ?.documentJson,
    ).toBeNull();
    expect(
      await approve.execute({ ownerUserId: owner, proposalId: first }),
    ).toEqual({ status: 'APPLIED', version: 1 });
    expect(
      (
        await repository.findVersions({ ownerUserId: owner, before: null })
      ).items.map((entry) => entry.version),
    ).toEqual([2]);
  });

  it('이전 버전을 삭제하면 그 버전 사본이 든 미적용 제안도 지운다', async () => {
    const original = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '이전 비밀' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: original });
    const pending = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '이전 비밀' }], rules: [] },
    });
    const rejected = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '이전 비밀' }], rules: [] },
    });
    await reject.execute({
      ownerUserId: owner,
      proposalId: rejected,
      status: WorkContextProposalStatus.REJECTED,
    });
    const replacement = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '새 내용' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: replacement });
    await deleteVersion.execute({ ownerUserId: owner, version: 1 });
    const oldPending = await client.workContextProposal.findUnique({
      where: { id: pending },
    });
    const oldRejected = await client.workContextProposal.findUnique({
      where: { id: rejected },
    });
    expect(oldPending?.documentJson).toBeNull();
    expect(oldPending?.status).toBe('STALE');
    expect(oldRejected?.documentJson).toBeNull();
    expect(oldRejected?.status).toBe('REJECTED');
  });

  it('이전 버전 삭제와 동시에 옛 버전을 기준으로 한 새 제안을 거절한다', async () => {
    const first = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '지울 내용' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: first });
    const second = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '현재 내용' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: second });
    const oldDocument = { entries: [{ text: '지울 내용' }], rules: [] };
    const [deletion, ordinary, direct, feedback] = await Promise.allSettled([
      deleteVersion.execute({ ownerUserId: owner, version: 1 }),
      repository.createProposal({
        ownerUserId: owner,
        baseVersion: 1,
        document: oldDocument,
      }),
      repository.createDirectProposal({
        ownerUserId: owner,
        baseVersion: 1,
        document: oldDocument,
        requestId: 'deleted-version-save',
      }),
      repository.createFeedbackProposal({
        ownerUserId: owner,
        baseVersion: 1,
        document: oldDocument,
        requestKey: 'deleted-version-feedback',
        agentRunId: 44,
      }),
    ]);

    expect(deletion).toEqual({ status: 'fulfilled', value: true });
    for (const creation of [ordinary, direct, feedback]) {
      expect(creation.status).toBe('rejected');
    }
    expect(
      await client.workContextProposal.count({
        where: {
          ownerUserId: owner,
          baseVersion: 1,
          status: WorkContextProposalStatus.PENDING,
        },
      }),
    ).toBe(0);
    expect(
      await repository.findVersion({ ownerUserId: owner, version: 1 }),
    ).toBeNull();
  });

  it('제안 후 버전이 바뀌어도 같은 요청을 재전송하면 기존 식별자를 돌려준다', async () => {
    const directInput = {
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '첫 내용' }], rules: [] },
      requestId: 'replayed-console-save',
    };
    const directId = await repository.createDirectProposal(directInput);
    const feedbackInput = {
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '피드백' }], rules: [] },
      requestKey: 'replayed-feedback',
      agentRunId: 51,
    };
    const feedback = await repository.createFeedbackProposal(feedbackInput);
    await approve.execute({ ownerUserId: owner, proposalId: directId });

    expect(await repository.createDirectProposal(directInput)).toBe(directId);
    expect(await repository.createFeedbackProposal(feedbackInput)).toEqual(
      feedback,
    );
  });

  it('이전 버전 삭제 후 늦게 도착한 승인 카드가 지운 내용을 다시 남기지 않는다', async () => {
    const first = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '삭제할 사유' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: first });
    const feedback = await repository.createFeedbackProposal({
      ownerUserId: owner,
      baseVersion: 1,
      requestKey: 'late-card',
      agentRunId: 53,
      document: { entries: [{ text: '삭제할 사유' }], rules: [] },
    });
    const second = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 1,
      document: { entries: [{ text: '현재 내용' }], rules: [] },
    });
    await approve.execute({ ownerUserId: owner, proposalId: second });
    expect(
      await deleteVersion.execute({ ownerUserId: owner, version: 1 }),
    ).toBe(true);

    const createPreview = new CreatePreviewUsecase(
      new PreviewActionPrismaRepository(client as PrismaService),
    );
    await expect(
      createPreview.execute({
        id: feedback.previewId,
        slackUserId: owner,
        kind: PREVIEW_KIND.WORK_CONTEXT_NOTE,
        payload: { proposalId: feedback.proposalId },
        previewText: '업무 노트에 추가: 삭제할 사유',
        ttlMs: 60_000,
      }),
    ).rejects.toThrow();
    expect(
      await client.previewAction.findUnique({
        where: { id: feedback.previewId },
      }),
    ).toBeNull();
    const redacted = await client.workContextProposal.findUnique({
      where: { id: feedback.proposalId },
    });
    expect(redacted?.documentJson).toBeNull();
  });

  it('이력은 20개씩 요약으로 읽고 선택한 버전만 내용을 읽는다', async () => {
    await client.workContextHead.create({
      data: { ownerUserId: owner, version: 25 },
    });
    await client.workContextVersion.createMany({
      data: Array.from({ length: 25 }, (_, index) => ({
        ownerUserId: owner,
        version: index + 1,
        documentJson: { entries: [{ text: `버전 ${index + 1}` }], rules: [] },
      })),
    });
    const first = await repository.findVersions({
      ownerUserId: owner,
      before: null,
    });
    expect(first.items).toHaveLength(20);
    expect(first.nextBefore).toBe(6);
    expect(first.items[0]).not.toHaveProperty('document');
    const second = await repository.findVersions({
      ownerUserId: owner,
      before: first.nextBefore,
    });
    expect(second.items.map((item) => item.version)).toEqual([5, 4, 3, 2, 1]);
    expect(second.nextBefore).toBeNull();
    expect(
      (await repository.findVersion({ ownerUserId: owner, version: 2 }))
        ?.document.entries[0].text,
    ).toBe('버전 2');
    expect(
      await repository.findVersion({ ownerUserId: otherOwner, version: 2 }),
    ).toBeNull();
  });

  it('같은 요청 식별자를 서로 다른 항목에 동시에 쓰면 충돌로 처리한다', async () => {
    const report = await seedReport({ revisions: ['rev-1', 'rev-1'] });
    const request = {
      ownerUserId: owner,
      itemId: `schedule:${report.scheduleItemIds[0]}`,
      reportRunId: report.reportListId,
      requestId: 'same-request',
      expectedVersion: 0,
      signalRevision: 'rev-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: null,
    };
    const results = await Promise.all([
      saveCorrection.execute(request),
      saveCorrection.execute({
        ...request,
        itemId: `schedule:${report.scheduleItemIds[1]}`,
      }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'APPLIED',
      'CONFLICT',
    ]);
  });

  it('오래된 콘솔 저장은 내용을 다시 저장하지 않고 충돌을 반환한다', async () => {
    const save = new SaveWorkContextUsecase(repository, approve);
    const document = { entries: [{ text: '새 노트' }], rules: [] };
    await save.execute({
      ownerUserId: owner,
      baseVersion: 0,
      requestId: 'first',
      document,
    });
    const stale = await save.execute({
      ownerUserId: owner,
      baseVersion: 0,
      requestId: 'second',
      document,
    });
    expect(stale).toEqual({ status: 'STALE', version: null });
    expect(
      await client.workContextProposal.count({ where: { ownerUserId: owner } }),
    ).toBe(1);
  });

  it('콘솔 저장 응답을 잃어 같은 요청을 다시 보내도 같은 버전을 돌려준다', async () => {
    const save = new SaveWorkContextUsecase(repository, approve);
    const input = {
      ownerUserId: owner,
      baseVersion: 0,
      requestId: 'save-1',
      document: { entries: [{ text: '첫 내용' }], rules: [] },
    };
    expect(await save.execute(input)).toEqual({
      status: 'APPLIED',
      version: 1,
    });
    expect(await save.execute(input)).toEqual({
      status: 'APPLIED',
      version: 1,
    });
    await expect(
      save.execute({
        ...input,
        document: { entries: [{ text: '다른 내용' }], rules: [] },
      }),
    ).rejects.toThrow();
    expect(
      (await repository.findVersions({ ownerUserId: owner, before: null }))
        .items,
    ).toHaveLength(1);
  });

  it('같은 버전의 두 제안을 동시에 승인하면 하나만 적용하고 나머지는 STALE로 남긴다', async () => {
    const first = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '첫 번째 기준' }], rules: [] },
    });
    const second = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '두 번째 기준' }], rules: [] },
    });

    const results = await Promise.all([
      approve.execute({ ownerUserId: owner, proposalId: first }),
      approve.execute({ ownerUserId: owner, proposalId: second }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([
      'APPLIED',
      'STALE',
    ]);
    const active = await repository.findActive({ ownerUserId: owner });
    expect(active?.version).toBe(1);
    expect(active?.document.entries).toHaveLength(1);
    expect(await repository.findActive({ ownerUserId: otherOwner })).toBeNull();
  });

  it('버전 저장이 실패하면 활성 버전과 제안 상태도 함께 되돌린다', async () => {
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '새 기준' }], rules: [] },
    });
    await client.workContextVersion.create({
      data: { ownerUserId: owner, version: 1, documentJson: {} },
    });

    await expect(
      approve.execute({ ownerUserId: owner, proposalId }),
    ).rejects.toThrow();

    const head = await client.workContextHead.findUnique({
      where: { ownerUserId: owner },
    });
    const proposal = await client.workContextProposal.findUnique({
      where: { id: proposalId },
    });
    expect(head?.version).toBe(0);
    expect(proposal?.status).toBe('PENDING');
  });

  it('다른 사람은 제안을 승인할 수 없고 승인 재시도는 기존 버전을 돌려준다', async () => {
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '확인한 기준' }], rules: [] },
    });

    expect(
      await approve.execute({ ownerUserId: otherOwner, proposalId }),
    ).toEqual({ status: 'REJECTED', version: null });
    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();

    expect(await approve.execute({ ownerUserId: owner, proposalId })).toEqual({
      status: 'APPLIED',
      version: 1,
    });
    expect(await approve.execute({ ownerUserId: owner, proposalId })).toEqual({
      status: 'APPLIED',
      version: 1,
    });
    expect(
      await client.workContextVersion.count({ where: { ownerUserId: owner } }),
    ).toBe(1);
  });

  it('거절된 제안은 나중에 승인해도 노트를 바꾸지 않는다', async () => {
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '거절할 기준' }], rules: [] },
    });

    expect(
      await reject.execute({
        ownerUserId: owner,
        proposalId,
        status: WorkContextProposalStatus.REJECTED,
      }),
    ).toEqual({
      status: 'REJECTED',
      version: null,
    });
    expect(await approve.execute({ ownerUserId: owner, proposalId })).toEqual({
      status: 'REJECTED',
      version: null,
    });
    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();
  });

  it('만료된 제안은 거절로 기록하지 않고 나중에 적용하지 않는다', async () => {
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document: { entries: [{ text: '초안' }], rules: [] },
    });
    await reject.execute({
      ownerUserId: owner,
      proposalId,
      status: WorkContextProposalStatus.EXPIRED,
    });
    expect(
      (await approve.execute({ ownerUserId: owner, proposalId })).status,
    ).toBe('EXPIRED');
    expect(await repository.findActive({ ownerUserId: owner })).toBeNull();
  });

  it('승인된 노트의 적용 범위와 예외를 빠뜨리지 않고 다시 읽는다', async () => {
    const document = {
      entries: [{ text: '내가 맡은 저장소', source: '사용자 확인' }],
      rules: [
        {
          scope: WorkContextScope.REPOSITORY,
          scopeKey: 'schoolbell-e/api',
          signal: WorkContextRuleSignal.ALWAYS,
          effect: WorkContextRuleEffect.MINE,
          exceptions: ['schoolbell-e/api#10'],
          expiresAt: null,
        },
      ],
    };
    const proposalId = await repository.createProposal({
      ownerUserId: owner,
      baseVersion: 0,
      document,
    });

    await approve.execute({ ownerUserId: owner, proposalId });

    expect(await repository.findActive({ ownerUserId: owner })).toEqual({
      version: 1,
      document,
    });
  });

  it('같은 요청의 재전송은 한 번만 저장하고 다른 내용의 재사용은 거절한다', async () => {
    const report = await seedReport();
    const request = {
      ownerUserId: owner,
      itemId: `schedule:${report.scheduleItemIds[0]}`,
      reportRunId: report.reportListId,
      requestId: 'request-1',
      expectedVersion: 0,
      signalRevision: 'revision-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: null,
    };

    const first = await saveCorrection.execute(request);
    const repeated = await saveCorrection.execute(request);
    const changed = await saveCorrection.execute({
      ...request,
      choice: WorkCorrectionChoice.NOT_MINE,
    });

    expect(first).toEqual({ status: 'APPLIED', version: 1 });
    expect(repeated).toEqual(first);
    expect(changed).toEqual({ status: 'CONFLICT', version: null });
    expect(
      await client.workContextCorrection.count({
        where: { ownerUserId: owner },
      }),
    ).toBe(1);
  });

  it('같은 항목에 대한 오래된 다른 정정은 덮어쓰지 않는다', async () => {
    const report = await seedReport();
    const request = {
      ownerUserId: owner,
      itemId: `schedule:${report.scheduleItemIds[0]}`,
      reportRunId: report.reportListId,
      requestId: 'request-1',
      expectedVersion: 0,
      signalRevision: 'revision-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: null,
    };
    await saveCorrection.execute(request);

    const stale = await saveCorrection.execute({
      ...request,
      requestId: 'request-2',
      choice: WorkCorrectionChoice.NOT_MINE,
    });

    expect(stale).toEqual({ status: 'STALE', version: null });
    expect(
      await client.workContextCorrection.count({
        where: { ownerUserId: owner },
      }),
    ).toBe(1);
  });

  it('항목의 최신 정정은 같은 사용자에게만 조회된다', async () => {
    const report = await seedReport({ revisions: ['signal-1'] });
    const itemId = `schedule:${report.scheduleItemIds[0]}`;
    const request = {
      ownerUserId: owner,
      itemId,
      reportRunId: report.reportListId,
      requestId: 'r-1',
      expectedVersion: 0,
      signalRevision: 'signal-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: null,
    };
    await saveCorrection.execute(request);
    await saveCorrection.execute({
      ...request,
      requestId: 'r-2',
      expectedVersion: 1,
      choice: WorkCorrectionChoice.NOT_MINE,
    });
    expect(
      (
        await repository.findLatestCorrection({
          ownerUserId: owner,
          itemId,
        })
      )?.choice,
    ).toBe(WorkCorrectionChoice.NOT_MINE);
    expect(
      await repository.findLatestCorrection({
        ownerUserId: otherOwner,
        itemId,
      }),
    ).toBeNull();
  });

  it('저장된 아침 목록에서만 항목을 읽고 정정하면 목록의 차례도 함께 바뀐다', async () => {
    const report = await seedReport();
    const scheduleItemId = report.scheduleItemIds[0];
    await client.dailyTodoEntry.update({
      where: {
        listId_scheduleItemId: {
          listId: report.reportListId,
          scheduleItemId,
        },
      },
      data: { groupKey: 'schedule:1,2', groupKind: 'CONFIRMED' },
    });
    const before = await readCorrection.report({
      ownerUserId: owner,
      kstDate: '2026-12-16',
    });
    expect(before?.reportListId).toBe(report.reportListId);
    expect(before?.items[0]).toEqual({
      scheduleItemId,
      title: '보고 항목 1',
      url: null,
      turn: 'UNKNOWN',
      signalRevision: 'revision-1',
      expectedVersion: 0,
      latestChoice: null,
      note: null,
      groupKey: 'schedule:1,2',
      groupKind: 'CONFIRMED',
    });
    expect(
      await saveCorrection.execute({
        ownerUserId: owner,
        itemId: `schedule:${scheduleItemId}`,
        reportRunId: report.reportListId,
        requestId: 'correct-report',
        expectedVersion: 0,
        signalRevision: 'revision-1',
        choice: WorkCorrectionChoice.NOT_MINE,
        note: '내 담당 업무가 아님',
      }),
    ).toEqual({ status: 'APPLIED', version: 1 });
    const entry = await client.dailyTodoEntry.findUniqueOrThrow({
      where: {
        listId_scheduleItemId: {
          listId: report.reportListId,
          scheduleItemId,
        },
      },
    });
    expect(entry.turn).toBe('NOT_MINE');
    expect(entry.observed).toBe(true);
    const after = await readCorrection.item({
      ownerUserId: owner,
      reportListId: report.reportListId,
      scheduleItemId,
    });
    expect(after).toEqual(
      expect.objectContaining({
        turn: 'NOT_MINE',
        latestChoice: WorkCorrectionChoice.NOT_MINE,
        note: '내 담당 업무가 아님',
        expectedVersion: 1,
      }),
    );
  });

  it('소유자가 다르거나 목록에 없는 항목은 정정하지 않는다', async () => {
    const report = await seedReport();
    const foreign = await seedReport({ reportOwner: otherOwner });
    const requests = [
      {
        reportRunId: foreign.reportListId,
        itemId: `schedule:${foreign.scheduleItemIds[0]}`,
      },
      {
        reportRunId: report.reportListId,
        itemId: `schedule:${foreign.scheduleItemIds[0]}`,
      },
    ];
    for (const request of requests) {
      const result = await saveCorrection.execute({
        ownerUserId: owner,
        ...request,
        requestId: `foreign-${request.reportRunId}-${request.itemId}`,
        expectedVersion: 0,
        signalRevision: 'revision-1',
        choice: WorkCorrectionChoice.MY_TURN,
        note: null,
      });
      expect(result.status).toBe('STALE');
    }
    expect(
      await client.workContextCorrection.count({
        where: { ownerUserId: owner },
      }),
    ).toBe(0);
  });

  it('판본을 알 수 없거나 재생성된 목록의 옛 판본이면 정정을 보류한다', async () => {
    const report = await seedReport({ revisions: [null, 'revision-1'] });
    const unknownId = report.scheduleItemIds[0];
    const changedId = report.scheduleItemIds[1];
    const base = {
      ownerUserId: owner,
      reportRunId: report.reportListId,
      expectedVersion: 0,
      signalRevision: 'revision-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: null,
    };
    await client.dailyTodoEntry.update({
      where: {
        listId_scheduleItemId: {
          listId: report.reportListId,
          scheduleItemId: changedId,
        },
      },
      data: { signalRevision: 'revision-2' },
    });
    expect(
      await saveCorrection.execute({
        ...base,
        itemId: `schedule:${unknownId}`,
        requestId: 'unknown-revision',
      }),
    ).toEqual({ status: 'STALE', version: null });
    expect(
      await saveCorrection.execute({
        ...base,
        itemId: `schedule:${changedId}`,
        requestId: 'old-revision',
      }),
    ).toEqual({ status: 'STALE', version: null });
    const shown = await readCorrection.item({
      ownerUserId: owner,
      reportListId: report.reportListId,
      scheduleItemId: changedId,
    });
    expect(shown?.latestChoice).toBeNull();
    expect(
      await client.workContextCorrection.count({
        where: { ownerUserId: owner },
      }),
    ).toBe(0);
  });

  it('새 신호 판본이 들어오면 예전 정정은 현재 선택으로 표시하지 않는다', async () => {
    const report = await seedReport();
    const scheduleItemId = report.scheduleItemIds[0];
    await saveCorrection.execute({
      ownerUserId: owner,
      itemId: `schedule:${scheduleItemId}`,
      reportRunId: report.reportListId,
      requestId: 'old-choice',
      expectedVersion: 0,
      signalRevision: 'revision-1',
      choice: WorkCorrectionChoice.WAITING_OTHERS,
      note: '승인 대기',
    });
    await client.dailyTodoEntry.update({
      where: {
        listId_scheduleItemId: {
          listId: report.reportListId,
          scheduleItemId,
        },
      },
      data: { signalRevision: 'revision-2', turn: 'UNKNOWN' },
    });

    const shown = await readCorrection.item({
      ownerUserId: owner,
      reportListId: report.reportListId,
      scheduleItemId,
    });
    expect(shown).toEqual(
      expect.objectContaining({
        signalRevision: 'revision-2',
        expectedVersion: 1,
        latestChoice: null,
        note: null,
      }),
    );
  });

  it('항목 정정 이력을 지우면 모든 날짜의 선택이 확인 필요가 되고 옛 요청으로 복원되지 않는다', async () => {
    const report = await seedReport({
      revisions: ['revision-1', 'revision-1'],
    });
    const firstId = report.scheduleItemIds[0];
    const secondId = report.scheduleItemIds[1];
    const oldReport = await client.dailyTodoList.create({
      data: {
        slackUserId: owner,
        kstDate: '2026-12-15',
        status: 'LISTED',
        entries: {
          create: [
            {
              scheduleItemId: firstId,
              turn: WorkCorrectionChoice.MY_TURN,
              observed: true,
              signalRevision: 'revision-1',
              position: 0,
            },
          ],
        },
      },
    });
    const firstSave = {
      ownerUserId: owner,
      itemId: `schedule:${firstId}`,
      reportRunId: report.reportListId,
      requestId: 'first-choice',
      expectedVersion: 0,
      signalRevision: 'revision-1',
      choice: WorkCorrectionChoice.MY_TURN,
      note: '이전 개인 의견',
    };
    await saveCorrection.execute(firstSave);
    await saveCorrection.execute({
      ...firstSave,
      requestId: 'second-choice',
      expectedVersion: 1,
      choice: WorkCorrectionChoice.WAITING_OTHERS,
      note: '두 번째 개인 의견',
    });
    await saveCorrection.execute({
      ...firstSave,
      itemId: `schedule:${secondId}`,
      requestId: 'other-item',
      note: '다른 항목의 메모',
    });
    const deletion = {
      ownerUserId: owner,
      itemId: `schedule:${firstId}`,
      reportRunId: report.reportListId,
      requestId: 'delete-all-choices',
      expectedVersion: 2,
      signalRevision: 'revision-1',
    };
    const applied = await deleteCorrection.execute(deletion);
    expect(applied).toEqual({
      status: 'APPLIED',
      version: 3,
      scope: 'ALL_ITEM_CORRECTIONS',
    });
    expect(await deleteCorrection.execute(deletion)).toEqual(applied);
    expect(
      await repository.findLatestCorrection({
        ownerUserId: owner,
        itemId: `schedule:${firstId}`,
      }),
    ).toBeNull();
    expect(
      await repository.hasRedactedCorrectionRevision({
        ownerUserId: owner,
        itemId: `schedule:${firstId}`,
        signalRevision: 'revision-1',
      }),
    ).toBe(true);
    expect(
      await repository.hasRedactedCorrectionRevision({
        ownerUserId: owner,
        itemId: `schedule:${firstId}`,
        signalRevision: 'revision-2',
      }),
    ).toBe(false);
    expect(
      await repository.hasRedactedCorrectionRevision({
        ownerUserId: otherOwner,
        itemId: `schedule:${firstId}`,
        signalRevision: 'revision-1',
      }),
    ).toBe(false);
    const originalTurn = {
      turn: 'MY_TURN' as const,
      reason: null,
      observed: true,
      wait: null,
      signalRevision: 'revision-1',
    };
    const afterDeletion = await applyCorrections.execute({
      ownerId: owner,
      turns: new Map([[firstId, originalTurn]]),
    });
    expect(afterDeletion.get(firstId)).toMatchObject({
      turn: 'UNKNOWN',
      observed: false,
    });
    const changedRevision = await applyCorrections.execute({
      ownerId: owner,
      turns: new Map([
        [firstId, { ...originalTurn, signalRevision: 'revision-2' }],
      ]),
    });
    expect(changedRevision.get(firstId)).toEqual({
      ...originalTurn,
      signalRevision: 'revision-2',
    });
    expect(await saveCorrection.execute(firstSave)).toEqual({
      status: 'CONFLICT',
      version: null,
    });
    const entries = await client.dailyTodoEntry.findMany({
      where: { scheduleItemId: firstId },
      orderBy: { listId: 'asc' },
    });
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.turn)).toEqual(['UNKNOWN', 'UNKNOWN']);
    expect(entries.map((entry) => entry.observed)).toEqual([false, false]);
    expect(entries.some((entry) => entry.listId === oldReport.id)).toBe(true);
    const corrections = await client.workContextCorrection.findMany({
      where: { ownerUserId: owner, itemId: `schedule:${firstId}` },
      orderBy: { version: 'asc' },
    });
    expect(corrections.map((record) => record.choice)).toEqual([
      WorkCorrectionRecordMarker.REDACTED,
      WorkCorrectionRecordMarker.REDACTED,
      WorkCorrectionRecordMarker.DELETED,
    ]);
    expect(corrections.every((record) => record.note === null)).toBe(true);
    const other = await client.workContextCorrection.findFirst({
      where: { ownerUserId: owner, itemId: `schedule:${secondId}` },
    });
    expect(other?.note).toBe('다른 항목의 메모');
    expect(
      await saveCorrection.execute({
        ...firstSave,
        requestId: 'after-delete',
        expectedVersion: 3,
        choice: WorkCorrectionChoice.NOT_MINE,
        note: null,
      }),
    ).toEqual({ status: 'APPLIED', version: 4 });
    expect(await deleteCorrection.execute(deletion)).toEqual(applied);
    expect(
      (
        await repository.findLatestCorrection({
          ownerUserId: owner,
          itemId: `schedule:${firstId}`,
        })
      )?.choice,
    ).toBe(WorkCorrectionChoice.NOT_MINE);
    const afterNewCorrection = await applyCorrections.execute({
      ownerId: owner,
      turns: new Map([[firstId, originalTurn]]),
    });
    expect(afterNewCorrection.get(firstId)).toMatchObject({
      turn: 'MY_TURN',
      observed: true,
      notMine: true,
    });
    expect(
      await repository.hasRedactedCorrectionRevision({
        ownerUserId: owner,
        itemId: `schedule:${firstId}`,
        signalRevision: 'revision-1',
      }),
    ).toBe(true);
  });

  it('같은 항목의 삭제와 새 정정이 동시에 오면 하나만 적용한다', async () => {
    const report = await seedReport();
    const base = {
      ownerUserId: owner,
      itemId: `schedule:${report.scheduleItemIds[0]}`,
      reportRunId: report.reportListId,
      signalRevision: 'revision-1',
    };
    await saveCorrection.execute({
      ...base,
      requestId: 'initial-choice',
      expectedVersion: 0,
      choice: WorkCorrectionChoice.MY_TURN,
      note: '지울 수도 있는 의견',
    });
    const [deleted, changed] = await Promise.all([
      deleteCorrection.execute({
        ...base,
        requestId: 'race-delete',
        expectedVersion: 1,
      }),
      saveCorrection.execute({
        ...base,
        requestId: 'race-change',
        expectedVersion: 1,
        choice: WorkCorrectionChoice.WAITING_OTHERS,
        note: null,
      }),
    ]);
    expect([deleted.status, changed.status].sort()).toEqual([
      'APPLIED',
      'STALE',
    ]);
    const head = await client.workContextCorrectionHead.findUniqueOrThrow({
      where: {
        ownerUserId_itemId: { ownerUserId: owner, itemId: base.itemId },
      },
    });
    expect(head.version).toBe(2);
    if (deleted.status === 'APPLIED') {
      expect(
        await repository.findLatestCorrection({
          ownerUserId: owner,
          itemId: base.itemId,
        }),
      ).toBeNull();
    }
  });
});
