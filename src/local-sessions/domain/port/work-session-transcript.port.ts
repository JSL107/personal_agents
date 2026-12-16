import { WorkSessionDigest } from '../work-session-digest';

export const WORK_SESSION_TRANSCRIPT_PORT = Symbol(
  'WORK_SESSION_TRANSCRIPT_PORT',
);

export interface ReadWorkSessionsParams {
  readonly claudeProjectsDir: string;
  readonly codexSessionsDir: string;
  readonly since: Date;
  // 열어 볼 파일 수 상한. 기본은 /today·/worklog 용 WORK_SESSION_MAX_FILES — 저녁 회고는 하루 전체를 본다.
  readonly maxFiles?: number;
}

export interface ReadWorkSessionsAsyncParams extends ReadWorkSessionsParams {
  readonly until?: Date;
}

export interface WorkSessionReadDiagnostics {
  readonly sessions: WorkSessionDigest[];
  readonly failedFileCount: number;
  readonly scanFailed: boolean;
  readonly selectionLimited: boolean;
}

// 작업 세션 기록(transcript)을 읽어 세션별 요약을 만든다.
export interface WorkSessionTranscriptPort {
  readDigests(params: ReadWorkSessionsParams): WorkSessionDigest[];
  // 파일 내용을 비동기로 읽어 이벤트 루프를 막지 않는다 — 하루 전체를 읽는 호출용.
  readDigestsAsync(
    params: ReadWorkSessionsAsyncParams,
  ): Promise<WorkSessionDigest[]>;
  readDigestsWithDiagnosticsAsync(
    params: ReadWorkSessionsAsyncParams,
  ): Promise<WorkSessionReadDiagnostics>;
}
