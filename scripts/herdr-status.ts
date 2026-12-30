// 이대리 상태를 Herdr 사이드바에 보여 준다. Herdr 탭에서 `pnpm herdr:status` 로 띄워 둔다.
// 콘솔 스냅샷을 주기로 읽어 바뀔 때만 상태 신호(OSC 7501)를 터미널에 쓴다.
// shortcut: 10초 주기 조회라 더 짧은 실행은 안 보일 수 있다. 실시간이 필요하면 /v1/console/stream 으로 바꾼다.
import { HerdrState } from '../src/herdr/domain/herdr-terminal.type';
import {
  IdaeriHerdrStatus,
  toIdaeriHerdrStatus,
  toStatusSequence,
} from '../src/herdr/domain/idaeri-herdr-status';

const SNAPSHOT_URL = `http://127.0.0.1:${process.env.CONSOLE_PORT ?? '3099'}/v1/console/snapshot`;
const INTERVAL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 8_000;

const readStatus = async (): Promise<IdaeriHerdrStatus> => {
  try {
    const response = await fetch(SNAPSHOT_URL, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return toIdaeriHerdrStatus(await response.json());
  } catch {
    return { state: HerdrState.ERROR, message: '이대리 서버에 연결할 수 없음' };
  }
};

const shown = { sequence: '' };

const report = async (): Promise<void> => {
  const status = await readStatus();
  const sequence = toStatusSequence(status);
  if (sequence === shown.sequence) {
    return;
  }
  shown.sequence = sequence;
  const time = new Date().toLocaleTimeString('ko-KR');
  process.stdout.write(
    `${sequence}${time} [${status.state}] ${status.message}\n`,
  );
};

void report();
setInterval(() => void report(), INTERVAL_MS);
