import {
  createDebateSession,
  DebateFinishReason,
  DebateMode,
  Participant,
  StepKind,
} from './bot-lounge';
import { buildCollabResultFile } from './collab-result-file';

const makeSession = (topic: string) =>
  createDebateSession({
    debateId: 'abc123',
    channelId: 'CLOUNGE',
    // 2026-12-22T15:30:00Z = KST 12월 23일 00:30
    rootTs: '1797953400.000100',
    topic,
    mode: DebateMode.COLLAB,
    plan: [
      { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
    ],
    starterUserId: 'UHUMAN',
    now: 1_000,
  });

describe('buildCollabResultFile', () => {
  it('KST 시작일과 협업 ID로 이름을 짓고 보고와 답변 전문을 담는다', () => {
    const longAnswer = '가'.repeat(5_000);
    const session = makeSession('회의 준비');
    session.turns = [
      {
        turnNo: 1,
        participant: Participant.DOT,
        text: longAnswer,
        noResponse: false,
      },
      {
        turnNo: 2,
        participant: Participant.PICKLE,
        text: null,
        noResponse: true,
      },
    ];
    const file = buildCollabResultFile({
      session,
      report: '*협업 결과*\n\n*결과물*\n안건',
    });
    expect(file.fileName).toBe('2026-12-23_회의-준비_abc123.md');
    expect(file.content).toMatch(
      /^제목: 회의 준비\n담당: dot\n상태: 일부 미완료\n다음: /,
    );
    expect(file.content).toContain('## 결과물\n안건');
    expect(file.content).toContain(longAnswer);
    expect(file.content).toContain('### 2단계 피클\n\n무응답');
  });

  it('경로 문자를 없애고 긴 요청은 파일명 상한 안으로 줄인다', () => {
    const { fileName } = buildCollabResultFile({
      session: makeSession(`../../etc/${'회의'.repeat(200)}`),
      report: '',
    });
    expect(fileName).not.toMatch(/[/\\]|\.\./);
    expect(Buffer.byteLength(fileName)).toBeLessThan(255);
  });

  it.each([
    DebateFinishReason.STOPPED_BY_HUMAN,
    DebateFinishReason.COLLAB_STEP_FAILED,
    DebateFinishReason.DELIVERY_FAILED,
  ])('%s 로 멈춘 협업은 중단으로 적는다', (finishReason) => {
    const session = makeSession('회의');
    session.finishReason = finishReason;
    const { content } = buildCollabResultFile({ session, report: '' });
    expect(content).toContain('상태: 중단');
  });

  it.each([
    ['결과: 미완료 - 원문이 없어 확인하지 못했습니다.', '일부 미완료'],
    ['*결과:* 미완료\n- 자료가 없습니다.', '일부 미완료'],
    ['결과: 미완료', '일부 미완료'],
    ['결과: 미완료입니다. 자료가 없습니다.', '일부 미완료'],
    ['결과: 실패 - 자료에 접근하지 못했습니다.', '일부 미완료'],
    ['결과: 성공 - 실패 사례 3건을 정리했습니다.', '완료'],
    ['결과: 미완료 업무 3건을 정리했습니다.', '완료'],
    ['결과: 완료 - 미완료 업무 3건을 정리했습니다.', '완료'],
    ['미완료 업무 3건을 정리했습니다.', '완료'],
  ])('답변 "%s"는 상태를 %s로 적는다', (text, status) => {
    const session = makeSession('회의');
    session.turns = [
      { turnNo: 1, participant: Participant.DOT, text, noResponse: false },
    ];
    const { content } = buildCollabResultFile({ session, report: '' });
    expect(content).toContain(`\n상태: ${status}\n`);
  });

  it('미완료 단계가 있어도 사람이 멈췄으면 중단으로 적는다', () => {
    const session = makeSession('회의');
    session.finishReason = DebateFinishReason.STOPPED_BY_HUMAN;
    session.turns = [
      {
        turnNo: 1,
        participant: Participant.DOT,
        text: '결과: 미완료 - 자료가 없습니다.',
        noResponse: false,
      },
    ];
    const { content } = buildCollabResultFile({ session, report: '' });
    expect(content).toContain('\n상태: 중단\n');
  });
});
