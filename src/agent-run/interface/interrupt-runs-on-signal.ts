import { INestApplicationContext, Logger } from '@nestjs/common';

import { AgentRunService } from '../application/agent-run.service';

// SIGHUP: `pnpm dev` 를 띄운 터미널을 닫으면 이 신호로 죽는다. 빠져 있던 동안 그렇게 끊긴 run 은
// 마감 없이 IN_PROGRESS 로 남아 정각 스위퍼가 61분 뒤에야 닫았다(실측 2026-12-09 agent_run 15924).
const SIGNALS: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

// 종료 신호를 받으면 실행 중이던 run 에 중단 사유만 남기고, 곧바로 종전처럼 죽는다.
//
// `app.enableShutdownHooks()` 를 쓰지 않는 이유: 그것을 켜면 BullMQ 의 onApplicationShutdown 이
// `worker.close()` 로 **활성 job 이 끝날 때까지 제한 없이** 기다린다. 그런데 HTTP 포트는 그보다 먼저
// 닫히므로, 포트를 기준으로 종료를 판정하는 `scripts/console-dev.sh` 의 release_port 가 "죽었다" 고
// 보고 새 백엔드를 띄운다 — 옛 프로세스가 워커를 쥔 채 남는다. Nest 는 종료 진행 중 들어온 추가
// 신호도 무시하므로(nest-application-context 의 receivedSignal) Ctrl+C 로 끊을 수도 없다.
//
// 마감하는 동안 온 신호는 무시하고, 끝나면 리스너를 걷은 뒤 같은 신호를 다시 올려 기본 동작(즉시 종료)
// 으로 간다. 그래서 이 배선이 늘리는 종료 시간은 마감 기록 한 번(상한 2초)뿐이다.
// 무시해야 하는 이유: 터미널 Ctrl+C 는 프로세스 그룹 전체에 가고 nest CLI 가 같은 신호를 자식에게 한 번 더
// 넘긴다. `once` 로 걸었을 때는 두 번째 신호가 기본 동작으로 떨어져 마감 전에 죽었다(재현 확인 2026-12-31).
//
// onSignal 은 마감과 병렬로 도는 추가 정리(중단 안내 답장 등). 각자 자기 상한을 지킨다.
export const interruptRunsOnSignal = (
  application: INestApplicationContext,
  onSignal: ReadonlyArray<() => Promise<void>> = [],
): void => {
  const logger = new Logger('InterruptRunsOnSignal');
  // 스트림은 지금(부팅 중) 잡아 둔다. process.stderr 같은 getter 는 처음 읽을 때 터미널을 여는데,
  // 닫힌 터미널에서는 그 open 이 멈춰 신호 처리가 통째로 걸린다(재현 확인).
  const screens = [process.stdout, process.stderr];
  const ignoreSignal = (): void => undefined;
  const handleSignal = (received: NodeJS.Signals): void => {
    // 무시 리스너를 먼저 붙인다. 떼기부터 하면 리스너가 0개인 순간이 생기고, 그때 온 신호에 죽는다.
    for (const signal of SIGNALS) {
      process.on(signal, ignoreSignal);
      process.removeListener(signal, handleSignal);
    }
    // 터미널이 닫히면(SIGHUP) 그 뒤 화면 출력이 EIO 로 실패하고, 그 error 이벤트를 받는 곳이 없으면
    // 마감을 기록하기 전에 프로세스가 죽는다(재현 확인). 곧 종료할 프로세스라 화면 출력 실패는 버린다 —
    // 파일 로그(teeStreamsToFile)는 화면 쓰기와 별개로 계속 남는다.
    for (const stream of screens) {
      stream.on('error', () => undefined);
    }
    const tasks = [
      () => application.get(AgentRunService).interruptActiveRuns(),
      ...onSignal,
    ];
    // then 으로 감싸 application.get 같은 동기 throw 도 같은 catch 로 받는다.
    void Promise.all(
      tasks.map((task) =>
        Promise.resolve()
          .then(task)
          .catch((error: unknown) => {
            const message =
              error instanceof Error ? error.message : String(error);
            logger.warn(`중단 마감 실패, 그대로 종료한다: ${message}`);
          }),
      ),
    ).finally(() => {
      for (const signal of SIGNALS) {
        process.removeListener(signal, ignoreSignal);
      }
      process.kill(process.pid, received);
    });
  };
  for (const signal of SIGNALS) {
    process.on(signal, handleSignal);
  }
};
