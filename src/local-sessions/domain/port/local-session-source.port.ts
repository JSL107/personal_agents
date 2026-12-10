import { LocalSession } from '../local-session.type';

export const LOCAL_SESSION_SOURCE_PORT = Symbol('LOCAL_SESSION_SOURCE_PORT');

export interface ReadClaudeSessionsParams {
  readonly sessionsDir: string;
  readonly projectsDir: string;
  readonly now: () => Date;
}

export interface ReadCodexSessionsParams {
  readonly sessionsDir: string;
  readonly now: () => Date;
  readonly isAlive: (pid: number) => boolean;
  readonly procStartsOf: (pids: number[]) => Map<number, string>;
  readonly argsOf: (pids: number[]) => Map<number, string>;
  readonly removeFile: (path: string) => void;
}

// 이 머신의 Claude·Codex CLI 세션 파일을 읽어 세션 목록을 만든다.
export interface LocalSessionSourcePort {
  readClaudeSessions(params: ReadClaudeSessionsParams): LocalSession[];
  readCodexSessions(params: ReadCodexSessionsParams): LocalSession[];
}
