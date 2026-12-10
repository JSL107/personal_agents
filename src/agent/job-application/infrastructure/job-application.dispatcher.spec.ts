import { stubOf } from '../../../common/testing/stub.helper';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AddApplicationUsecase } from '../application/add-application.usecase';
import { AnswerJobQuestionUsecase } from '../application/answer-job-question.usecase';
import { ListApplicationsUsecase } from '../application/list-applications.usecase';
import { UpdateApplicationUsecase } from '../application/update-application.usecase';
import { JobApplicationDispatcher } from './job-application.dispatcher';

const makeRoute = (text: string) =>
  jest.fn().mockResolvedValue({
    text,
    modelUsed: 'codex-cli',
    provider: 'CHATGPT',
  });

describe('JobApplicationDispatcher', () => {
  it('ADD → addApplication.execute 호출 + formattedText', async () => {
    const route = makeRoute(
      '{"action":"ADD","company":"토스","role":"백엔드"}',
    );
    const addExecute = jest.fn().mockResolvedValue({
      agentRunId: 7,
      modelUsed: 'deterministic',
      result: {
        id: 1,
        slackUserId: 'U1',
        company: '토스',
        role: '백엔드',
        jdUrl: null,
        status: 'APPLIED',
        appliedAt: { year: 2026, month: 6, day: 16 },
        deadline: null,
        nextFollowUpAt: null,
        notes: null,
        createdAt: new Date(),
      },
    });
    const dispatcher = new JobApplicationDispatcher(
      stubOf<ModelRouterUsecase>({ route }),
      stubOf<AddApplicationUsecase>({ execute: addExecute }),
      {} as UpdateApplicationUsecase,
      {} as ListApplicationsUsecase,
      {} as AnswerJobQuestionUsecase,
    );

    const outcome = await dispatcher.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '토스 백엔드 지원했어',
    });

    expect(route).toHaveBeenCalled();
    expect(addExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        slackUserId: 'U1',
        company: '토스',
        role: '백엔드',
        status: 'APPLIED',
      }),
    );
    expect(outcome.agentRunId).toBe(7);
    expect(outcome.formattedText).toContain('등록');
  });

  it('UPDATE_STATUS → updateApplication.execute 호출', async () => {
    const route = makeRoute(
      '{"action":"UPDATE_STATUS","ref":"토스","status":"SCREENING"}',
    );
    const updateExecute = jest.fn().mockResolvedValue({
      agentRunId: 9,
      modelUsed: 'deterministic',
      result: {
        id: 1,
        slackUserId: 'U1',
        company: '토스',
        role: '백엔드',
        jdUrl: null,
        status: 'SCREENING',
        appliedAt: { year: 2026, month: 6, day: 16 },
        deadline: null,
        nextFollowUpAt: null,
        notes: null,
        createdAt: new Date(),
      },
    });
    const dispatcher = new JobApplicationDispatcher(
      stubOf<ModelRouterUsecase>({ route }),
      {} as AddApplicationUsecase,
      stubOf<UpdateApplicationUsecase>({ execute: updateExecute }),
      {} as ListApplicationsUsecase,
      {} as AnswerJobQuestionUsecase,
    );

    const outcome = await dispatcher.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '토스 서류 합격',
    });

    expect(updateExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        slackUserId: 'U1',
        ref: '토스',
        status: 'SCREENING',
      }),
    );
    // dispatcher 가 today 를 주입한다(usecase 가 팔로업 클럭 리셋에 사용).
    expect(updateExecute.mock.calls[0][0].today).toBeDefined();
    expect(outcome.formattedText).toContain('서류심사');
  });

  it('LIST → listApplications.execute 호출 (agentRunId 0)', async () => {
    const route = makeRoute('{"action":"LIST"}');
    const listExecute = jest.fn().mockResolvedValue([]);
    const dispatcher = new JobApplicationDispatcher(
      stubOf<ModelRouterUsecase>({ route }),
      {} as AddApplicationUsecase,
      {} as UpdateApplicationUsecase,
      stubOf<ListApplicationsUsecase>({ execute: listExecute }),
      {} as AnswerJobQuestionUsecase,
    );

    const outcome = await dispatcher.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '지원 현황',
    });

    expect(listExecute).toHaveBeenCalledWith({ slackUserId: 'U1' });
    expect(outcome.agentRunId).toBe(0);
    expect(outcome.formattedText).toContain('지원 현황');
  });

  it('UNKNOWN → 고정 예시 문구 대신 지원 기록으로 답한다', async () => {
    const route = makeRoute('{"action":"UNKNOWN"}');
    const answerExecute = jest.fn().mockResolvedValue({
      agentRunId: 12,
      modelUsed: 'codex-cli',
      result: {
        text: '이번 달에는 아직 지원 기록이 없어요.',
        usedFallback: false,
      },
    });
    const dispatcher = new JobApplicationDispatcher(
      stubOf<ModelRouterUsecase>({ route }),
      {} as AddApplicationUsecase,
      {} as UpdateApplicationUsecase,
      {} as ListApplicationsUsecase,
      stubOf<AnswerJobQuestionUsecase>({ execute: answerExecute }),
    );

    const outcome = await dispatcher.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '이번 달에 몇 개 지원했어?',
    });

    expect(answerExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '이번 달에 몇 개 지원했어?',
        parsedIntent: { action: 'UNKNOWN' },
      }),
    );
    expect(outcome.agentRunId).toBe(12);
    expect(outcome.formattedText).toBe('이번 달에는 아직 지원 기록이 없어요.');
  });

  it.each([
    [
      'ADD',
      '{"action":"ADD","company":"토스","role":"백엔드"}',
      '토스 백엔드 지원하면 몇 번째 지원이야?',
      '토스 백엔드 지원 기록해줘',
    ],
    [
      'UPDATE_STATUS',
      '{"action":"UPDATE_STATUS","ref":"카카오","status":"INTERVIEW"}',
      '카카오 서류 합격이라면 상태 뭐로 바꿔야 돼',
      '카카오 면접(으)로 바꿔줘',
    ],
  ])(
    '파서가 %s 를 내도 원문이 질문·가정형이면 쓰지 않는다',
    async (action, parsed, text, expectedCommand) => {
      const addExecute = jest.fn();
      const updateExecute = jest.fn();
      const answerExecute = jest.fn().mockResolvedValue({
        agentRunId: 13,
        modelUsed: 'codex-cli',
        result: {
          text: '지금까지 지원 기록은 0건이에요.',
          usedFallback: false,
        },
      });
      const dispatcher = new JobApplicationDispatcher(
        stubOf<ModelRouterUsecase>({ route: makeRoute(parsed) }),
        stubOf<AddApplicationUsecase>({ execute: addExecute }),
        stubOf<UpdateApplicationUsecase>({ execute: updateExecute }),
        {} as ListApplicationsUsecase,
        stubOf<AnswerJobQuestionUsecase>({ execute: answerExecute }),
      );

      const outcome = await dispatcher.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text,
      });

      expect(addExecute).not.toHaveBeenCalled();
      expect(updateExecute).not.toHaveBeenCalled();
      expect(answerExecute).toHaveBeenCalledWith(
        expect.objectContaining({
          parsedIntent: expect.objectContaining({
            heldWrite: expect.objectContaining({
              action,
              intent: expect.objectContaining({ action }),
            }),
          }),
        }),
      );
      expect(outcome.agentRunId).toBe(13);
      expect(outcome.output).toMatchObject({
        action: 'UNKNOWN',
        heldWrite: { action },
      });
      expect(
        (outcome.output as { heldWrite: object }).heldWrite,
      ).not.toHaveProperty('intent');
      expect(outcome.formattedText).toContain(
        '지금까지 지원 기록은 0건이에요.',
      );
      expect(outcome.formattedText).toContain('질문으로 보여서');
      expect(outcome.formattedText).toContain(expectedCommand);
    },
  );
});
