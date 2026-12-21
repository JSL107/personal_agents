import { Participant, StepKind } from './bot-lounge';
import {
  buildCollabPlanSchema,
  buildCollabPlanSystemPrompt,
  parseCollabPlan,
} from './collab-plan';

describe('협업 계획 검증', () => {
  it('한 단계의 중복 담당자를 제거하고 듀엣을 포함한다', () => {
    const plan = parseCollabPlan({
      text: JSON.stringify({
        steps: [
          { participants: ['PICKLE', 'DUET', 'PICKLE'], task: '공동 조사' },
        ],
      }),
      activeParticipants: [
        Participant.PICKLE,
        Participant.DOT,
        Participant.DUET,
      ],
    });
    expect(plan).toEqual([
      {
        kind: StepKind.TASK,
        participants: [Participant.PICKLE, Participant.DUET],
        task: '공동 조사',
      },
    ]);
  });

  it('꺼진 듀엣이 배정되면 몫이 빠진 계획 대신 null 을 돌려 기본 계획으로 가게 한다', () => {
    const plan = parseCollabPlan({
      text: JSON.stringify({
        steps: [
          { participants: ['DUET'], task: '조사' },
          { participants: ['DOT', 'DUET'], task: '초안' },
        ],
      }),
    });
    expect(plan).toBeNull();
  });

  it('계획 프롬프트와 스키마에는 켜진 참가자만 담는다', () => {
    const active = [Participant.PICKLE, Participant.DOT];
    const prompt = buildCollabPlanSystemPrompt(active);
    const schema = JSON.stringify(buildCollabPlanSchema(active));

    expect(prompt).toContain('PICKLE:');
    expect(prompt).toContain('DOT:');
    expect(prompt).not.toContain('DUET:');
    expect(schema).toContain('"enum":["PICKLE","DOT"]');
    expect(
      buildCollabPlanSystemPrompt([...active, Participant.DUET]),
    ).toContain('DUET: 자료를 정리·조사하고 초안을 작성합니다.');
  });

  it('담당자 배열이 없거나 모르는 담당자가 있으면 거부한다', () => {
    expect(
      parseCollabPlan({
        text: JSON.stringify({ steps: [{ participant: 'DOT', task: '초안' }] }),
      }),
    ).toBeNull();
    expect(
      parseCollabPlan({
        text: JSON.stringify({
          steps: [{ participants: ['OTHER'], task: '초안' }],
        }),
      }),
    ).toBeNull();
    expect(
      parseCollabPlan({
        text: JSON.stringify({
          steps: [{ participants: ['DUET'], task: '조사' }],
        }),
      }),
    ).toBeNull();
  });
});
