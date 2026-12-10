import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  STUDY_CONCEPT_SYSTEM_PROMPT,
  STUDY_TOOL_SYSTEM_PROMPT,
} from '../domain/prompt/study-topic.prompt';
import { EvaluateStudyTopicUsecase } from './evaluate-study-topic.usecase';

describe('EvaluateStudyTopicUsecase', () => {
  const makeUsecase = () => {
    const modelRouter = { route: jest.fn() };
    const recordModelResponse = jest.fn().mockResolvedValue(undefined);
    const agentRunService = {
      execute: jest.fn(async (input) => {
        const execution = await input.run({
          agentRunId: 41,
          recordModelResponse,
        });
        return { ...execution, agentRunId: 41 };
      }),
    };
    return {
      usecase: new EvaluateStudyTopicUsecase(
        stubOf<ModelRouterUsecase>(modelRouter),
        stubOf<AgentRunService>(agentRunService),
      ),
      modelRouter,
      agentRunService,
      recordModelResponse,
    };
  };

  it.each([
    [
      'CONCEPT',
      STUDY_CONCEPT_SYSTEM_PROMPT,
      {
        whyNow: '지금 필요',
        whereItLands: 'src/agent-run/',
        minutes: 20,
      },
    ],
    [
      'TOOL',
      STUDY_TOOL_SYSTEM_PROMPT,
      {
        whatImproves: '검색 개선',
        adoptionCost: '낮음',
        minutes: 10,
      },
    ],
  ] as const)(
    '%s kind에 맞는 systemPrompt를 전달한다',
    async (kind, systemPrompt, modelOutput) => {
      const dependencies = makeUsecase();
      dependencies.modelRouter.route.mockResolvedValue({
        text: JSON.stringify(modelOutput),
        modelUsed: 'codex-cli',
      });

      const outcome = await dependencies.usecase.execute({
        slackUserId: 'U1',
        research: {
          kind,
          topic: 'durable execution',
          sourceUrls: ['https://example.com'],
          reportMd: '긴 조사 전문',
        },
        profileSummary: '백엔드 개발자',
        profileSkills: ['TypeScript(EXPERT)'],
      });

      expect(dependencies.modelRouter.route).toHaveBeenCalledWith({
        agentType: AgentType.CTO_STUDY,
        request: expect.objectContaining({ systemPrompt }),
      });
      const execution = dependencies.agentRunService.execute.mock.calls[0][0];
      expect(execution.triggerType).toBe(TriggerType.STUDY_BRIEF_CRON);
      expect(execution.inputSnapshot).toEqual({
        slackUserId: 'U1',
        kind,
        topic: 'durable execution',
      });
      expect(execution.inputSnapshot).not.toHaveProperty('reportMd');
      expect(execution.evidence).toEqual([
        {
          sourceType: 'HERMES_RESEARCH',
          sourceId: 'durable execution',
          payload: { sourceUrls: ['https://example.com'] },
        },
      ]);
      expect(outcome.result).toMatchObject({ kind });
    },
  );

  it('형식 위반으로 판정이 실패해도 모델 원문을 먼저 남긴다', async () => {
    const dependencies = makeUsecase();
    const raw = JSON.stringify({
      whatImproves: '개선',
      adoptionCost: '낮음',
      minutes: null,
    });
    dependencies.modelRouter.route.mockResolvedValue({
      text: raw,
      modelUsed: 'codex-cli',
    });

    await expect(
      dependencies.usecase.execute({
        slackUserId: 'U1',
        research: {
          kind: 'TOOL',
          topic: 'codex app server',
          sourceUrls: [],
          reportMd: '조사',
        },
      }),
    ).rejects.toThrow('minutes');
    expect(dependencies.recordModelResponse).toHaveBeenCalledWith(raw);
  });
});
