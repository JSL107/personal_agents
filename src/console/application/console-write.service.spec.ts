import { ConflictException, ServiceUnavailableException } from '@nestjs/common';

import { configStub } from '../../common/testing/stub.helper';
import { AgentType } from '../../model-router/domain/model-router.type';
import { RunReplayException } from '../../run-replay/domain/run-replay.exception';
import { ReplayRejectionCode } from '../../run-replay/domain/run-replay-error-code.enum';
import { ConsoleWriteService } from './console-write.service';

const OWNER = 'U_OWNER';

function makeService(owner?: string) {
  const config = configStub({ CONSOLE_OWNER_SLACK_USER_ID: owner });
  const chainOrchestrator = { run: jest.fn().mockResolvedValue(undefined) };
  const applyPreview = {
    assertApplicable: jest.fn().mockResolvedValue(undefined),
    execute: jest.fn().mockResolvedValue(undefined),
  };
  const cancelPreview = { execute: jest.fn().mockResolvedValue(undefined) };
  const pendingTurns = {
    peek: jest.fn().mockReturnValue(null),
    consume: jest.fn(),
  };
  const replayFailedRun = { prepare: jest.fn() };
  const suggestNextWork = {
    execute: jest.fn().mockResolvedValue({ suggestions: [] }),
  };
  const service = new ConsoleWriteService(
    config,
    chainOrchestrator as never,
    applyPreview as never,
    cancelPreview as never,
    pendingTurns as never,
    replayFailedRun as never,
    suggestNextWork as never,
  );
  return {
    service,
    replayFailedRun,
    chainOrchestrator,
    applyPreview,
    cancelPreview,
    pendingTurns,
    suggestNextWork,
  };
}

describe('ConsoleWriteService', () => {
  describe('acceptSuggestion', () => {
    it('현재 제안에 없으면 409를 반환하고 체인을 실행하지 않는다', async () => {
      const { service, chainOrchestrator, suggestNextWork, pendingTurns } =
        makeService(OWNER);
      suggestNextWork.execute.mockResolvedValue({
        suggestions: [{ agentType: AgentType.PM }],
      });

      const result = service.acceptSuggestion({ agentType: 'CODE_REVIEWER' });

      await expect(result).rejects.toBeInstanceOf(ConflictException);
      expect(chainOrchestrator.run).not.toHaveBeenCalled();
      expect(pendingTurns.peek).not.toHaveBeenCalled();
      expect(pendingTurns.consume).not.toHaveBeenCalled();
    });

    it('현재 제안이면 본문 없이 worker를 시작하고 pending turn은 보존한다', async () => {
      const { service, chainOrchestrator, suggestNextWork, pendingTurns } =
        makeService(OWNER);
      pendingTurns.peek.mockReturnValue({
        kind: 'AWAITING_INPUT',
        agentType: AgentType.WORK_REVIEWER,
      });
      suggestNextWork.execute.mockResolvedValue({
        suggestions: [{ agentType: AgentType.CODE_REVIEWER }],
      });

      await service.acceptSuggestion({
        agentType: AgentType.CODE_REVIEWER,
        commandId: 'c1',
        persona: 'USAGI',
      });

      expect(chainOrchestrator.run).toHaveBeenCalledWith({
        slackUserId: OWNER,
        agentTypeHint: AgentType.CODE_REVIEWER,
        text: undefined,
        commandId: 'c1',
        persona: 'USAGI',
      });
      expect(pendingTurns.peek).not.toHaveBeenCalled();
      expect(pendingTurns.consume).not.toHaveBeenCalled();
    });

    it('owner가 없으면 후보 조회와 실행 전에 거절한다', async () => {
      const { service, suggestNextWork, chainOrchestrator } =
        makeService(undefined);
      await expect(
        service.acceptSuggestion({ agentType: AgentType.PM }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(suggestNextWork.execute).not.toHaveBeenCalled();
      expect(chainOrchestrator.run).not.toHaveBeenCalled();
    });
  });

  it.each(['normal', 'awaiting', 'suggestion'])(
    '%s 경로에서 persona를 체인에 전달한다',
    (path) => {
      const { service, chainOrchestrator, pendingTurns } = makeService(OWNER);
      if (path === 'awaiting') {
        pendingTurns.peek.mockReturnValue({
          kind: 'AWAITING_INPUT',
          agentType: AgentType.PM,
        });
      }
      if (path === 'suggestion') {
        pendingTurns.peek.mockReturnValue({
          kind: 'SUGGESTIONS',
          suggestions: [{ agentType: AgentType.PM }],
        });
      }
      service.sendCommand({
        text: path === 'suggestion' ? '1번' : '안녕',
        persona: 'USAGI',
      });
      expect(chainOrchestrator.run).toHaveBeenCalledWith(
        expect.objectContaining({ persona: 'USAGI' }),
      );
    },
  );
  it('우선순위 기록은 기다리던 입력을 소비하지 않고 넘긴다', () => {
    const { service, chainOrchestrator, pendingTurns } = makeService(OWNER);
    pendingTurns.peek.mockReturnValue({
      kind: 'AWAITING_INPUT',
      agentType: AgentType.PM,
    });

    service.sendCommand({ text: '우선순위 기록', commandId: 'c1' });

    expect(pendingTurns.consume).not.toHaveBeenCalled();
    expect(chainOrchestrator.run).toHaveBeenCalledWith({
      slackUserId: OWNER,
      text: '우선순위 기록',
      commandId: 'c1',
    });
  });

  it('보관된 제안에 2번으로 답하면 두 번째 worker를 agentTypeHint로 착수시킨다', () => {
    const { service, chainOrchestrator, pendingTurns } = makeService(OWNER);
    pendingTurns.peek.mockReturnValue({
      kind: 'SUGGESTIONS',
      suggestions: [
        {
          agentType: AgentType.PM,
          displayName: 'PM',
          reason: '첫 번째',
        },
        {
          agentType: AgentType.CODE_REVIEWER,
          displayName: 'Code Reviewer',
          reason: '두 번째',
        },
      ],
    });

    service.sendCommand({ text: '2번', commandId: 'c2' });

    expect(pendingTurns.consume).toHaveBeenCalledWith(OWNER);
    expect(chainOrchestrator.run).toHaveBeenCalledWith({
      slackUserId: OWNER,
      agentTypeHint: AgentType.CODE_REVIEWER,
      text: undefined,
      commandId: 'c2',
    });
  });

  it('명시적 agentTypeHint가 있으면 제안 번호를 해석하지 않고 본문과 보관을 유지한다', () => {
    const { service, chainOrchestrator, pendingTurns } = makeService(OWNER);
    pendingTurns.peek.mockReturnValue({
      kind: 'SUGGESTIONS',
      suggestions: [
        {
          agentType: AgentType.CODE_REVIEWER,
          displayName: 'Code Reviewer',
          reason: '첫 번째',
        },
        {
          agentType: AgentType.WORK_REVIEWER,
          displayName: 'Work Reviewer',
          reason: '두 번째',
        },
      ],
    });

    service.sendCommand({
      text: '2번 이슈 검토',
      agentTypeHint: AgentType.PM,
      commandId: 'c2',
    });

    expect(pendingTurns.consume).not.toHaveBeenCalled();
    expect(chainOrchestrator.run).toHaveBeenCalledWith({
      slackUserId: OWNER,
      text: '2번 이슈 검토',
      agentTypeHint: AgentType.PM,
      commandId: 'c2',
    });
  });

  it('보관된 제안이 없으면 번호 입력도 기존 일반 경로로 보낸다', () => {
    const { service, chainOrchestrator, pendingTurns } = makeService(OWNER);

    service.sendCommand({ text: '2번', commandId: 'c2' });

    expect(pendingTurns.consume).not.toHaveBeenCalled();
    expect(chainOrchestrator.run).toHaveBeenCalledWith({
      slackUserId: OWNER,
      text: '2번',
      agentTypeHint: undefined,
      commandId: 'c2',
    });
  });

  it('입력 대기 중 3번은 번호가 아니라 같은 worker의 인자로 전달한다', () => {
    const { service, chainOrchestrator, pendingTurns } = makeService(OWNER);
    pendingTurns.peek.mockReturnValue({
      kind: 'AWAITING_INPUT',
      agentType: AgentType.WORK_REVIEWER,
      displayName: 'Work Reviewer',
    });

    service.sendCommand({ text: '3번', commandId: 'c3' });

    expect(pendingTurns.consume).toHaveBeenCalledWith(OWNER);
    expect(chainOrchestrator.run).toHaveBeenCalledWith({
      slackUserId: OWNER,
      agentTypeHint: AgentType.WORK_REVIEWER,
      text: '3번',
      commandId: 'c3',
    });
  });

  it('owner 설정 시 orchestrator 에 REMOTE_CONSOLE 지시를 위임한다', () => {
    const { service, chainOrchestrator } = makeService(OWNER);
    service.sendCommand({
      text: '오늘 할 일 정리',
      agentTypeHint: 'PM' as never,
      commandId: 'c1',
    });
    expect(chainOrchestrator.run).toHaveBeenCalledWith({
      slackUserId: OWNER,
      text: '오늘 할 일 정리',
      agentTypeHint: 'PM',
      commandId: 'c1',
    });
  });

  it('owner 미설정 시 sendCommand 는 ServiceUnavailableException', () => {
    const { service } = makeService(undefined);
    expect(() => service.sendCommand({ text: 'x' })).toThrow(
      ServiceUnavailableException,
    );
  });

  it('applyApproval 은 owner 를 slackUserId 로 usecase 에 위임한다', async () => {
    const { service, applyPreview } = makeService(OWNER);
    await service.applyApproval('p1');
    expect(applyPreview.assertApplicable).toHaveBeenCalledWith({
      previewId: 'p1',
      slackUserId: OWNER,
    });
    expect(applyPreview.execute).toHaveBeenCalledWith({
      previewId: 'p1',
      slackUserId: OWNER,
    });
  });

  // 이 계약이 깨지면 증상이 조용히 돌아온다 — 응답이 반영이 끝날 때까지 늦어지고,
  // 클라이언트가 먼저 끊어 정상 승인이 실패로 보인다.
  it('applyApproval 은 반영이 안 끝나도 접수에서 먼저 반환한다', async () => {
    const { service, applyPreview } = makeService(OWNER);
    let finishApply: () => void = () => undefined;
    applyPreview.execute.mockReturnValue(
      new Promise<void>((resolve) => {
        finishApply = resolve;
      }),
    );

    let accepted = false;
    const pending = service.applyApproval('p1').then(() => {
      accepted = true;
    });
    await pending;

    expect(accepted).toBe(true);
    expect(applyPreview.execute).toHaveBeenCalled();
    finishApply();
  });

  it('접수 검증이 거절하면 반영을 시작하지 않고 사유를 그대로 올린다', async () => {
    const { service, applyPreview } = makeService(OWNER);
    applyPreview.assertApplicable.mockRejectedValue(new Error('이미 처리 중'));

    await expect(service.applyApproval('p1')).rejects.toThrow('이미 처리 중');
    expect(applyPreview.execute).not.toHaveBeenCalled();
  });

  // 접수 뒤의 실패는 이미 접수 응답을 보낸 뒤라 호출자에게 돌려줄 곳이 없다. 삼키되
  // 로그로 남긴다 — 여기서 reject 하면 처리되지 않은 프로미스 거부가 된다.
  it('반영이 실패해도 접수는 성공으로 끝난다', async () => {
    const { service, applyPreview } = makeService(OWNER);
    applyPreview.execute.mockRejectedValue(new Error('applier 실패'));

    await expect(service.applyApproval('p1')).resolves.toBeUndefined();
  });

  it('cancelApproval 은 owner 를 slackUserId 로 usecase 에 위임한다', async () => {
    const { service, cancelPreview } = makeService(OWNER);
    await service.cancelApproval('p2');
    expect(cancelPreview.execute).toHaveBeenCalledWith({
      previewId: 'p2',
      slackUserId: OWNER,
    });
  });

  it('owner 미설정 시 applyApproval 은 ServiceUnavailableException', async () => {
    const { service } = makeService(undefined);
    await expect(service.applyApproval('p1')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  describe('retryRun', () => {
    it('owner 를 요청자로 판정을 받고, 통과하면 기다리지 않고 실행을 시작한다', async () => {
      const { service, replayFailedRun } = makeService(OWNER);
      let finish: () => void = () => undefined;
      const run = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      replayFailedRun.prepare.mockResolvedValue({
        kind: 'READY',
        agentType: 'PM',
        runId: 7,
        run,
      });

      await expect(service.retryRun(7)).resolves.toBeUndefined();

      expect(replayFailedRun.prepare).toHaveBeenCalledWith({
        runId: 7,
        requesterSlackUserId: OWNER,
      });
      expect(run).toHaveBeenCalledTimes(1);
      finish();
    });

    it('거절은 같은 문구의 도메인 예외로 돌려준다 — 404/409 등으로 응답된다', async () => {
      const { service, replayFailedRun } = makeService(OWNER);
      replayFailedRun.prepare.mockResolvedValue({
        kind: 'REJECTED',
        code: ReplayRejectionCode.NOT_FOUND,
        message: 'run #7 를 찾을 수 없거나 FAILED 상태가 아닙니다.',
      });

      const result = service.retryRun(7);

      await expect(result).rejects.toBeInstanceOf(RunReplayException);
      await expect(result).rejects.toMatchObject({
        errorCode: ReplayRejectionCode.NOT_FOUND,
        message: 'run #7 를 찾을 수 없거나 FAILED 상태가 아닙니다.',
      });
    });

    // 모델 호출이 수십 초라 그 사이 다시 누르면 게시 리뷰·발행 카드가 두 벌 나간다.
    // 접수 뒤의 실패는 돌려줄 곳이 없다 — 삼키되 로그로 남긴다(처리되지 않은 거부 방지).
    // 중복 실행 잠금은 Slack 과 공유하는 `ReplayFailedRunUsecase.prepare` 가 맡는다(그쪽 spec).
    it('실행이 실패해도 접수는 성공으로 끝난다', async () => {
      const { service, replayFailedRun } = makeService(OWNER);
      const run = jest.fn().mockRejectedValue(new Error('codex 실패'));
      replayFailedRun.prepare.mockResolvedValue({
        kind: 'READY',
        agentType: 'PM',
        runId: 7,
        run,
      });

      await expect(service.retryRun(7)).resolves.toBeUndefined();
      await new Promise((resolve) => setImmediate(resolve));
      expect(run).toHaveBeenCalledTimes(1);
    });
  });
});
