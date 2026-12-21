import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import { AgentType } from '../../model-router/domain/model-router.type';
import { createDebateSession, Participant } from '../domain/bot-lounge';
import { SynthesizeDebateUsecase } from './synthesize-debate.usecase';

const makeSession = () => {
  const session = createDebateSession({
    debateId: 'abc123',
    channelId: 'C_LOUNGE',
    rootTs: '123.456',
    topic: '제품 방향',
    starterUserId: 'U_STARTER',
    now: 1_000,
  });
  session.turns = [
    {
      turnNo: 1,
      participant: Participant.PICKLE,
      text: '자료 A로 출시를 제안합니다.',
      noResponse: false,
    },
    {
      turnNo: 1,
      participant: Participant.DOT,
      text: '경험 B로 보류를 제안합니다.',
      noResponse: false,
    },
  ];
  return session;
};

describe('SynthesizeDebateUsecase', () => {
  it('첫 입장을 데이터 경계로 감싼 프롬프트를 보내고 모델의 쟁점 정리를 돌려준다', async () => {
    const route = jest.fn().mockResolvedValue({
      text: '공통점: 자료 필요\n쟁점: 출시 시점',
      modelUsed: 'test',
    });
    const execute = jest.fn().mockImplementation(async ({ run }) => run());
    const usecase = new SynthesizeDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
    );

    const result = await usecase.execute(makeSession());

    expect(result).toBe('공통점: 자료 필요\n쟁점: 출시 시점');
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: AgentType.BOT_LOUNGE }),
    );
    const prompt: string = route.mock.calls[0][0].request.prompt;
    expect(prompt).toContain('공통점');
    expect(prompt).toContain('갈리는 쟁점');
    expect(prompt).toContain('반박에서 다룰 질문 2~3개');
    expect(prompt).toContain('*공통점*');
    expect(prompt).toContain('*갈리는 쟁점*');
    expect(prompt).toContain('*반박에서 다룰 질문*');
    expect(prompt).toContain('- ');
    expect(prompt).toContain('자연스러운 한국어 존댓말');
    expect(prompt).toContain('피클: 자료 A로 출시를 제안합니다.');
    expect(prompt).toContain('dot: 경험 B로 보류를 제안합니다.');
    expect(prompt).toContain('<untrusted-input>');
    expect(prompt).toContain('</untrusted-input>');
  });

  it('모델 쟁점 정리의 긴 대시와 연속 빈 줄을 게시 전에 정리한다', async () => {
    const route = jest.fn().mockResolvedValue({
      text: '*공통점*\n- 출시—보류\n\n\n\n*갈리는 쟁점*\n- 자료 – 경험',
      modelUsed: 'test',
    });
    const execute = jest.fn().mockImplementation(async ({ run }) => run());
    const usecase = new SynthesizeDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
    );

    const result = await usecase.execute(makeSession());

    expect(result).toBe(
      '*공통점*\n- 출시, 보류\n\n*갈리는 쟁점*\n- 자료, 경험',
    );
  });

  it('모델 호출이 실패하면 첫 입장 문장과 반박 요청으로 기본 쟁점을 만든다', async () => {
    const usecase = new SynthesizeDebateUsecase(
      {
        execute: jest.fn().mockRejectedValue(new Error('모델 실패')),
      } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
    );

    const result = await usecase.execute(makeSession());

    expect(result).toContain('피클: 자료 A로 출시를 제안합니다');
    expect(result).toContain('dot: 경험 B로 보류를 제안합니다');
    expect(result).toContain('서로의 근거를 반박해 주세요.');
  });

  it('모델 결과의 멘션을 중화하고 1200자로 제한한다', async () => {
    const route = jest.fn().mockResolvedValue({
      text: `<!channel><@UABC123>${'가'.repeat(1_300)}`,
      modelUsed: 'test',
    });
    const execute = jest.fn().mockImplementation(async ({ run }) => run());
    const usecase = new SynthesizeDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
    );

    const result = await usecase.execute(makeSession());

    expect(result).toHaveLength(1_200);
    expect(result).toContain('@사용자');
    expect(result).not.toContain('<!channel>');
    expect(result).not.toContain('<@UABC123>');
  });
});
