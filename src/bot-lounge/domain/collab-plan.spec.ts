import { Participant, StepKind } from './bot-lounge';
import { parseCollabPlan } from './collab-plan';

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

  it('비활성 듀엣만 맡은 단계를 빼고 남은 단계는 보존한다', () => {
    const plan = parseCollabPlan({
      text: JSON.stringify({
        steps: [
          { participants: ['DUET'], task: '조사' },
          { participants: ['DOT', 'DUET'], task: '초안' },
        ],
      }),
    });
    expect(plan).toEqual([
      { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
    ]);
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
