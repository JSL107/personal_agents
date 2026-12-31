import { getKstDateOf } from '../../common/util/kst-date.util';
import {
  CollabAnswerStatus,
  DebateFinishReason,
  DebateSession,
  DebateTurn,
  neutralizeMentions,
  PARTICIPANT_LABEL,
  readCollabAnswerStatus,
} from './bot-lounge';
import { CollabResultFile } from './port/collab-result-file.port';

// 파일명 상한은 255바이트이고 한글은 한 글자가 3바이트라 넉넉히 줄인다.
const TOPIC_NAME_LIMIT = 40;

const toFileNamePart = (topic: string): string => {
  const spaced = topic
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const shortened = Array.from(spaced).slice(0, TOPIC_NAME_LIMIT).join('');
  const name = shortened.trim().replace(/ /g, '-');
  if (!name) {
    return '협업';
  }
  return name;
};

const INCOMPLETE_STATUSES = [
  CollabAnswerStatus.NO_RESPONSE,
  CollabAnswerStatus.FAILED,
  CollabAnswerStatus.INCOMPLETE,
];

const isIncompleteTurn = (turn: DebateTurn): boolean =>
  INCOMPLETE_STATUSES.includes(readCollabAnswerStatus(turn));

const STOPPED_REASONS = [
  DebateFinishReason.STOPPED_BY_HUMAN,
  DebateFinishReason.COLLAB_STEP_FAILED,
  DebateFinishReason.DELIVERY_FAILED,
];

const readStatus = (session: DebateSession): string => {
  if (session.finishReason && STOPPED_REASONS.includes(session.finishReason)) {
    return '중단';
  }
  if (session.turns.some(isIncompleteTurn)) {
    return '일부 미완료';
  }
  return '완료';
};

// 재시도해도 같은 파일을 덮어쓰도록 이름은 시작 시각(rootTs)과 협업 ID 로만 정한다.
export const buildCollabResultFile = ({
  session,
  report,
}: {
  session: DebateSession;
  report: string;
}): CollabResultFile => {
  const topic = neutralizeMentions(session.topic).replace(/\s+/g, ' ').trim();
  const startedOn = getKstDateOf(new Date(Number(session.rootTs) * 1_000));
  const assigned = (session.plan ?? []).flatMap((step) => step.participants);
  const speakers = [...new Set(assigned)].map(
    (participant) => PARTICIPANT_LABEL[participant],
  );
  const header = [
    `제목: ${topic}`,
    `담당: ${speakers.join(', ')}`,
    `상태: ${readStatus(session)}`,
    '다음: 결과와 승인 필요 항목 확인',
  ].join('\n');
  const reportMarkdown = report.replace(/^\*([^*\n]+)\*$/gm, '## $1');
  const answers = session.turns.map((turn) => {
    const heading = `### ${turn.turnNo}단계 ${PARTICIPANT_LABEL[turn.participant]}`;
    if (turn.noResponse) {
      return `${heading}\n\n무응답`;
    }
    const body = neutralizeMentions(turn.text ?? '');
    return `${heading}\n\n${body}`;
  });
  const sections = [header, reportMarkdown, '## 단계별 답변', ...answers];
  const content = `${sections.join('\n\n')}\n`;
  const fileName = `${startedOn}_${toFileNamePart(topic)}_${session.debateId}.md`;
  return { fileName, content };
};
