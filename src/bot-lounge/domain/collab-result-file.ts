import { getKstDateOf } from '../../common/util/kst-date.util';
import {
  DebateFinishReason,
  DebateSession,
  neutralizeMentions,
  PARTICIPANT_LABEL,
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
  const isStopped =
    session.finishReason === DebateFinishReason.STOPPED_BY_HUMAN;
  const status = isStopped ? '중단' : '완료';
  const header = [
    `제목: ${topic}`,
    `담당: ${speakers.join(', ')}`,
    `상태: ${status}`,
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
