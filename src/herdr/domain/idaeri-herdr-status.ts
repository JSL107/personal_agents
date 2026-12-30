import { isRecord } from '../../common/util/type-guard.util';
import { HerdrState, IDAERI_HERDR_APP } from './herdr-terminal.type';

export interface IdaeriHerdrStatus {
  state: HerdrState;
  message: string;
}

const readList = (value: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isRecord);
};

const readFirstLine = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const [firstLine] = value.split('\n');
  return firstLine.trim();
};

// 콘솔 스냅샷 응답({ data: { runs, approvals } })을 사이드바 상태로 바꾼다.
// 승인 카드가 하나라도 있으면 실행 중이어도 blocked 다 — 사람이 할 일이 먼저 보여야 한다.
export const toIdaeriHerdrStatus = (response: unknown): IdaeriHerdrStatus => {
  if (!isRecord(response) || !isRecord(response.data)) {
    return { state: HerdrState.ERROR, message: '이대리 응답을 읽지 못함' };
  }
  const approvals = readList(response.data.approvals);
  if (approvals.length > 0) {
    return {
      state: HerdrState.BLOCKED,
      message: `승인 대기 ${approvals.length}건: ${readFirstLine(approvals[0].title)}`,
    };
  }
  const runs = readList(response.data.runs);
  if (runs.length > 0) {
    const names = [...new Set(runs.map((run) => readFirstLine(run.agentType)))];
    return {
      state: HerdrState.WORKING,
      message: `${names.join(', ')} 실행 중`,
    };
  }
  return { state: HerdrState.IDLE, message: '대기 중' };
};

// Program Status Protocol(OSC 7501). 메시지는 base64 로 싣는다.
export const toStatusSequence = ({
  state,
  message,
}: IdaeriHerdrStatus): string => {
  const encoded = Buffer.from(message, 'utf8').toString('base64');
  const kind = state === HerdrState.BLOCKED ? ':kind=permission' : '';
  return `\u001b]7501;state=${state}:app=${IDAERI_HERDR_APP}${kind}:msg=${encoded}\u0007`;
};
