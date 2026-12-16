import {
  closeSync,
  constants,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { FileHandle, open } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

import { getKstDayStartAsUtc } from '../../common/util/kst-date.util';
import {
  ReadWorkSessionsAsyncParams,
  ReadWorkSessionsParams,
  WorkSessionReadDiagnostics,
} from '../domain/port/work-session-transcript.port';
import {
  parseClaudeTranscript,
  parseCodexRollout,
  WORK_SESSION_ACTIVITY_INCOMPLETE_MARKER,
  WORK_SESSION_FILE_TAIL_BYTES,
  WORK_SESSION_MAX_FILES,
  WorkSessionDigest,
} from '../domain/work-session-digest';

const CLAUDE_SESSION_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const CODEX_ROLLOUT_NAME = /^rollout-.*\.jsonl$/;
const FIRST_LINE_MAX_BYTES = 64 * 1024;
const STREAM_LINE_MAX_BYTES = 1024 * 1024;
const STREAM_RECENT_MAX_BYTES =
  WORK_SESSION_FILE_TAIL_BYTES - 2 * STREAM_LINE_MAX_BYTES;
const HISTORICAL_CANDIDATE_PROBE_FACTOR = 4;

// 파싱 전 후보 — 회고 시각이 있으면 그 시각에 가까운 수정 기록부터 상한까지만 연다.
interface SessionFileCandidate {
  readonly modifiedAtMs: number;
  readonly createdAtMs: number;
  readonly path: string;
  readonly includeCodexMetadata: boolean;
  readonly parse: (lines: string[]) => WorkSessionDigest | null;
}

interface CandidateSelection {
  readonly candidates: SessionFileCandidate[];
  readonly selectionLimited: boolean;
  readonly scanFailed: boolean;
  readonly failedFileCount: number;
}

interface ScanState {
  scanFailed: boolean;
  failedFileCount: number;
}

enum CodexCandidateProbe {
  INTERACTIVE = 'interactive',
  EXCLUDED = 'excluded',
  FAILED = 'failed',
}

enum SessionEntryKind {
  DIRECTORY = 'directory',
  FILE = 'file',
}

interface CandidateReadResult {
  readonly digest: WorkSessionDigest | null;
  readonly failed: boolean;
}

// 비동기 경로의 동시 읽기 수. 파일당 최대 8MB 라 한꺼번에 열면 메모리가 튄다.
const ASYNC_READ_CONCURRENCY = 4;

const listRecentCandidateSelection = ({
  claudeProjectsDir,
  codexSessionsDir,
  since,
  until,
  maxFiles = WORK_SESSION_MAX_FILES,
}: ReadWorkSessionsAsyncParams): CandidateSelection => {
  const empty: CandidateSelection = {
    candidates: [],
    selectionLimited: false,
    scanFailed: false,
    failedFileCount: 0,
  };
  if (Number.isNaN(since.getTime())) {
    return { ...empty, scanFailed: true };
  }
  if (until && Number.isNaN(until.getTime())) {
    return { ...empty, scanFailed: true };
  }
  if (until && until.getTime() <= since.getTime()) {
    return { ...empty, scanFailed: true };
  }
  const scanState: ScanState = { scanFailed: false, failedFileCount: 0 };
  const candidates = [
    ...listClaudeCandidates(claudeProjectsDir, since, until, scanState),
    ...listCodexCandidates(codexSessionsDir, since, until, scanState),
  ];
  if (until) {
    const boundary = until.getTime();
    const start = since.getTime();
    candidates.sort((left, right) => {
      const leftCreated =
        left.createdAtMs >= start && left.createdAtMs < boundary;
      const rightCreated =
        right.createdAtMs >= start && right.createdAtMs < boundary;
      if (leftCreated !== rightCreated) {
        if (leftCreated) {
          return -1;
        }
        return 1;
      }
      const leftDistance = Math.abs(left.modifiedAtMs - boundary);
      const rightDistance = Math.abs(right.modifiedAtMs - boundary);
      const distance = leftDistance - rightDistance;
      return distance;
    });
  } else {
    candidates.sort((left, right) => right.modifiedAtMs - left.modifiedAtMs);
  }
  const currentKstDayStart = getKstDayStartAsUtc(0, Date.now());
  if (!until || until.getTime() > currentKstDayStart.getTime()) {
    const selectedCandidates = candidates.slice(0, maxFiles);
    const selectionLimited = candidates.length > maxFiles;
    return {
      candidates: selectedCandidates,
      selectionLimited,
      scanFailed: scanState.scanFailed,
      failedFileCount: scanState.failedFileCount,
    };
  }
  const selected: SessionFileCandidate[] = [];
  const probeLimit = maxFiles * HISTORICAL_CANDIDATE_PROBE_FACTOR;
  for (const candidate of candidates.slice(0, probeLimit)) {
    if (candidate.includeCodexMetadata) {
      const probe = probeCodexCandidate(candidate.path);
      if (probe === CodexCandidateProbe.FAILED) {
        scanState.failedFileCount += 1;
        continue;
      }
      if (probe === CodexCandidateProbe.EXCLUDED) {
        continue;
      }
    }
    selected.push(candidate);
    if (selected.length >= maxFiles) {
      break;
    }
  }
  const selectionLimited =
    (selected.length >= maxFiles && candidates.length > maxFiles) ||
    candidates.length > probeLimit;
  return {
    candidates: selected,
    selectionLimited,
    scanFailed: scanState.scanFailed,
    failedFileCount: scanState.failedFileCount,
  };
};

const listRecentCandidates = (
  params: ReadWorkSessionsAsyncParams,
): SessionFileCandidate[] => {
  const selection = listRecentCandidateSelection(params);
  return selection.candidates;
};

const probeCodexCandidate = (path: string): CodexCandidateProbe => {
  try {
    const descriptor = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const prefix = Buffer.alloc(FIRST_LINE_MAX_BYTES);
      const bytesRead = readSync(descriptor, prefix, 0, prefix.length, 0);
      const newline = prefix.subarray(0, bytesRead).indexOf(10);
      if (newline < 0) {
        return CodexCandidateProbe.FAILED;
      }
      const record = parseStreamRecord(
        prefix.subarray(0, newline).toString('utf8'),
      );
      const payload = isRecord(record?.payload) ? record.payload : null;
      if (record?.type !== 'session_meta' || !payload) {
        return CodexCandidateProbe.FAILED;
      }
      if (payload.originator === 'codex_exec' || payload.source === 'exec') {
        return CodexCandidateProbe.EXCLUDED;
      }
      // subagent source는 객체다. 기존 digest 파서도 읽지 않는 정상 제외 대상이다.
      if (isRecord(payload.source)) {
        return CodexCandidateProbe.EXCLUDED;
      }
      if (
        typeof payload.source !== 'string' ||
        typeof payload.id !== 'string'
      ) {
        return CodexCandidateProbe.FAILED;
      }
      return CodexCandidateProbe.INTERACTIVE;
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    void error;
    return CodexCandidateProbe.FAILED;
  }
};

const parseSafely = ({
  candidate,
  readCandidate,
}: {
  candidate: SessionFileCandidate;
  readCandidate: () => string[];
}): WorkSessionDigest | null => {
  try {
    return candidate.parse(readCandidate());
  } catch (error) {
    void error;
    return null;
  }
};

export const readWorkSessionDigests = (
  params: ReadWorkSessionsParams,
): WorkSessionDigest[] => {
  if ('until' in params && params.until !== undefined) {
    throw new Error(
      'Bounded work session reads require readWorkSessionDigestsAsync',
    );
  }
  try {
    const digests = listRecentCandidates(params).map((candidate) =>
      parseSafely({
        candidate,
        readCandidate: () =>
          readLines(candidate.path, candidate.includeCodexMetadata),
      }),
    );
    return digests.filter((digest): digest is WorkSessionDigest => !!digest);
  } catch (error) {
    void error;
    return [];
  }
};

/**
 * 저녁 회고용 — 하루 전체(파일 최대 90개)를 읽으므로 파일 내용은 비동기로 읽는다. 동기 경로로
 * 읽으면 19:40 회차 동안 Slack 소켓·다른 cron 이 함께 멈춘다. 목록 훑기(stat)는 가벼워 동기로 둔다.
 */
const readCandidateAsync = async ({
  candidate,
  since,
  until,
}: {
  candidate: SessionFileCandidate;
  since: Date;
  until?: Date;
}): Promise<CandidateReadResult> => {
  try {
    const lines = await readLinesAsync({
      path: candidate.path,
      includeCodexMetadata: candidate.includeCodexMetadata,
      since,
      until,
    });
    const digest = candidate.parse(lines);
    return { digest, failed: false };
  } catch (error) {
    void error;
    return { digest: null, failed: true };
  }
};

export const readWorkSessionDigestsAsync = async (
  params: ReadWorkSessionsAsyncParams,
): Promise<WorkSessionDigest[]> => {
  const result = await readWorkSessionDigestsWithDiagnosticsAsync(params);
  return result.sessions;
};

export const readWorkSessionDigestsWithDiagnosticsAsync = async (
  params: ReadWorkSessionsAsyncParams,
): Promise<WorkSessionReadDiagnostics> => {
  try {
    const selection = listRecentCandidateSelection(params);
    const candidates = selection.candidates;
    const batchCount = Math.ceil(candidates.length / ASYNC_READ_CONCURRENCY);
    const batches = Array.from({ length: batchCount }, (_, batchIndex) =>
      candidates.slice(
        batchIndex * ASYNC_READ_CONCURRENCY,
        (batchIndex + 1) * ASYNC_READ_CONCURRENCY,
      ),
    );
    const results: CandidateReadResult[] = [];
    // 묶음 단위로 차례로 읽는다 — 동시에 여는 파일 수를 ASYNC_READ_CONCURRENCY 로 묶는다.
    for (const batch of batches) {
      const parsed = await Promise.all(
        batch.map((candidate) =>
          readCandidateAsync({
            candidate,
            since: params.since,
            until: params.until,
          }),
        ),
      );
      results.push(...parsed);
    }
    const digests = results
      .map((result) => result.digest)
      .filter((digest): digest is WorkSessionDigest => digest !== null);
    const readFailureCount = results.filter((result) => result.failed).length;
    const failedFileCount = selection.failedFileCount + readFailureCount;
    return {
      sessions: digests,
      failedFileCount,
      scanFailed: selection.scanFailed,
      selectionLimited: selection.selectionLimited,
    };
  } catch (error) {
    void error;
    return {
      sessions: [],
      failedFileCount: 0,
      scanFailed: true,
      selectionLimited: false,
    };
  }
};

const listClaudeCandidates = (
  projectsDir: string,
  since: Date,
  until?: Date,
  scanState?: ScanState,
): SessionFileCandidate[] => {
  const root = safeRealpath({ path: projectsDir, scanState });
  if (!root) {
    return [];
  }
  const candidates: SessionFileCandidate[] = [];
  for (const projectDirectory of listDirectories({
    parent: root,
    root,
    scanState,
  })) {
    for (const filename of listFiles({
      parent: projectDirectory,
      root,
      scanState,
    })) {
      if (!CLAUDE_SESSION_NAME.test(filename)) {
        continue;
      }
      const path = join(projectDirectory, filename);
      const times = recentRegularFileTimes({ path, root, since, scanState });
      if (times === null) {
        continue;
      }
      const sessionId = filename.slice(0, -'.jsonl'.length);
      candidates.push({
        ...times,
        path,
        includeCodexMetadata: false,
        parse: (lines) => parseClaudeTranscript(lines, since, sessionId, until),
      });
    }
  }
  return candidates;
};

const listCodexCandidates = (
  sessionsDir: string,
  since: Date,
  until?: Date,
  scanState?: ScanState,
): SessionFileCandidate[] => {
  const root = safeRealpath({ path: sessionsDir, scanState });
  if (!root) {
    return [];
  }
  // 날짜 폴더로 거르지 않는다 — Codex 는 세션을 시작한 날짜 폴더에 계속 기록해서,
  // 2주 전에 연 Desktop 세션이 오늘까지 쓰인다(2026-10-15 실측: 09/29 폴더의 82MB 파일).
  // 기간 판정은 파일 mtime 과 레코드 timestamp 가 맡는다.
  const candidates: SessionFileCandidate[] = [];
  for (const yearDirectory of listDirectories({
    parent: root,
    root,
    scanState,
  })) {
    if (!/^\d{4}$/.test(yearDirectory.slice(-4))) {
      continue;
    }
    for (const monthDirectory of listDirectories({
      parent: yearDirectory,
      root,
      scanState,
    })) {
      if (!/^(0[1-9]|1[0-2])$/.test(monthDirectory.slice(-2))) {
        continue;
      }
      for (const dayDirectory of listDirectories({
        parent: monthDirectory,
        root,
        scanState,
      })) {
        if (!/^([0-2]\d|3[0-1])$/.test(dayDirectory.slice(-2))) {
          continue;
        }
        for (const filename of listFiles({
          parent: dayDirectory,
          root,
          scanState,
        })) {
          if (!CODEX_ROLLOUT_NAME.test(filename)) {
            continue;
          }
          const path = join(dayDirectory, filename);
          const times = recentRegularFileTimes({
            path,
            root,
            since,
            scanState,
          });
          if (times === null) {
            continue;
          }
          candidates.push({
            ...times,
            path,
            includeCodexMetadata: true,
            parse: (lines) => parseCodexRollout(lines, since, until),
          });
        }
      }
    }
  }
  return candidates;
};

const listDirectories = ({
  parent,
  root,
  scanState,
}: {
  parent: string;
  root: string;
  scanState?: ScanState;
}): string[] => {
  try {
    return readdirSync(parent)
      .map((name) => join(parent, name))
      .filter((path) =>
        isSafeEntry({
          path,
          root,
          kind: SessionEntryKind.DIRECTORY,
          scanState,
        }),
      );
  } catch (error) {
    void error;
    if (scanState) {
      scanState.scanFailed = true;
    }
    return [];
  }
};

const listFiles = ({
  parent,
  root,
  scanState,
}: {
  parent: string;
  root: string;
  scanState?: ScanState;
}): string[] => {
  try {
    return readdirSync(parent).filter((name) =>
      isSafeEntry({
        path: join(parent, name),
        root,
        kind: SessionEntryKind.FILE,
        scanState,
      }),
    );
  } catch (error) {
    void error;
    if (scanState) {
      scanState.scanFailed = true;
    }
    return [];
  }
};

interface SessionFileTimes {
  modifiedAtMs: number;
  createdAtMs: number;
}

// 파일 생성 시각은 날짜별 후보 선택의 힌트이며, 실제 활동 판정은 레코드 시각으로 한다.
const recentRegularFileTimes = ({
  path,
  root,
  since,
  scanState,
}: {
  path: string;
  root: string;
  since: Date;
  scanState?: ScanState;
}): SessionFileTimes | null => {
  try {
    const file = lstatSync(path);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.mtimeMs < since.getTime() ||
      !isWithinRoot(realpathSync(path), root)
    ) {
      return null;
    }
    return { modifiedAtMs: file.mtimeMs, createdAtMs: file.birthtimeMs };
  } catch (error) {
    void error;
    if (scanState) {
      scanState.scanFailed = true;
    }
    return null;
  }
};

const isSafeEntry = ({
  path,
  root,
  kind,
  scanState,
}: {
  path: string;
  root: string;
  kind: SessionEntryKind;
  scanState?: ScanState;
}): boolean => {
  try {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      return false;
    }
    if (kind === SessionEntryKind.DIRECTORY && !entry.isDirectory()) {
      return false;
    }
    if (kind === SessionEntryKind.FILE && !entry.isFile()) {
      return false;
    }
    return isWithinRoot(realpathSync(path), root);
  } catch (error) {
    void error;
    if (scanState) {
      scanState.scanFailed = true;
    }
    return false;
  }
};

const isWithinRoot = (path: string, root: string): boolean => {
  const difference = relative(root, path);
  return (
    difference !== '..' &&
    !difference.startsWith(`..${sep}`) &&
    !isAbsolute(difference)
  );
};

const safeRealpath = ({
  path,
  scanState,
}: {
  path: string;
  scanState?: ScanState;
}): string | null => {
  try {
    return realpathSync(path);
  } catch (error) {
    void error;
    if (scanState) {
      scanState.scanFailed = true;
    }
    return null;
  }
};

// 꼬리 버퍼의 첫 줄은 잘린 줄이라 버린다.
const splitTail = ({
  tail,
  bytesRead,
}: {
  tail: Buffer;
  bytesRead: number;
}): string[] => {
  const firstNewline = tail.subarray(0, bytesRead).indexOf(10);
  if (firstNewline < 0) {
    return [];
  }
  const text = tail.subarray(firstNewline + 1, bytesRead).toString('utf8');
  return text.split('\n');
};

const withCodexMetadata = ({
  prefix,
  prefixBytesRead,
  lines,
}: {
  prefix: Buffer;
  prefixBytesRead: number;
  lines: string[];
}): string[] => {
  const metadataEnd = prefix.subarray(0, prefixBytesRead).indexOf(10);
  if (metadataEnd < 0) {
    return lines;
  }
  return [prefix.subarray(0, metadataEnd).toString('utf8'), ...lines];
};

const readLinesAsync = async ({
  path,
  includeCodexMetadata,
  since,
  until,
}: {
  path: string;
  includeCodexMetadata: boolean;
  since: Date;
  until?: Date;
}): Promise<string[]> => {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size } = await handle.stat();
    const currentKstDayStart = getKstDayStartAsUtc(0, Date.now());
    const historicalWindow =
      until !== undefined && until.getTime() <= currentKstDayStart.getTime();
    if (historicalWindow && until && size > WORK_SESSION_FILE_TAIL_BYTES) {
      return await readWindowLinesAsync({
        handle,
        since,
        until,
        includeCodexMetadata,
      });
    }
    if (size <= WORK_SESSION_FILE_TAIL_BYTES) {
      const text = await handle.readFile('utf8');
      return text.split('\n');
    }
    const tail = Buffer.alloc(WORK_SESSION_FILE_TAIL_BYTES);
    const { bytesRead } = await handle.read(
      tail,
      0,
      tail.length,
      size - tail.length,
    );
    const lines = splitTail({ tail, bytesRead });
    if (!includeCodexMetadata) {
      return [WORK_SESSION_ACTIVITY_INCOMPLETE_MARKER, ...lines];
    }
    const prefix = Buffer.alloc(FIRST_LINE_MAX_BYTES);
    const prefixRead = await handle.read(prefix, 0, prefix.length, 0);
    const retained = withCodexMetadata({
      prefix,
      prefixBytesRead: prefixRead.bytesRead,
      lines,
    });
    return [WORK_SESSION_ACTIVITY_INCOMPLETE_MARKER, ...retained];
  } finally {
    await handle.close();
  }
};

const readWindowLinesAsync = async ({
  handle,
  since,
  until,
  includeCodexMetadata,
}: {
  handle: FileHandle;
  since: Date;
  until: Date;
  includeCodexMetadata: boolean;
}): Promise<string[]> => {
  const state: {
    metadata: string | null;
    firstRequest: { line: string; order: number } | null;
    lastRequest: { line: string; order: number } | null;
    lastActivity: string | null;
    lastActivityAtMs: number;
    recent: { line: string; bytes: number; order: number }[];
    recentBytes: number;
    nextOrder: number;
    pending: string;
    oversized: boolean;
    activityIncomplete: boolean;
    responseContextKnown: boolean;
  } = {
    metadata: null,
    firstRequest: null,
    lastRequest: null,
    lastActivity: null,
    lastActivityAtMs: Number.NEGATIVE_INFINITY,
    recent: [],
    recentBytes: 0,
    nextOrder: 0,
    pending: '',
    oversized: false,
    activityIncomplete: false,
    responseContextKnown: true,
  };
  const decoder = new TextDecoder();
  const stream = handle.createReadStream({
    autoClose: false,
    highWaterMark: 64 * 1024,
  });
  const markOversized = (): void => {
    state.activityIncomplete = true;
    state.responseContextKnown = false;
    state.recent = state.recent.filter((entry) => {
      const record = parseStreamRecord(entry.line);
      const keep =
        !record || !isReplyRecord({ record, codex: includeCodexMetadata });
      return keep;
    });
    state.recentBytes = state.recent.reduce(
      (sum, entry) => sum + entry.bytes,
      0,
    );
  };
  const retain = (line: string): void => {
    const record = parseStreamRecord(line);
    if (!record) {
      return;
    }
    if (
      includeCodexMetadata &&
      record.type === 'session_meta' &&
      !state.metadata
    ) {
      state.metadata = line;
      return;
    }
    const timestamp =
      typeof record.timestamp === 'string' ? new Date(record.timestamp) : null;
    const inWindow =
      timestamp &&
      !Number.isNaN(timestamp.getTime()) &&
      timestamp >= since &&
      timestamp < until;
    const earlierTitle =
      record.type === 'custom-title' &&
      timestamp &&
      !Number.isNaN(timestamp.getTime()) &&
      timestamp < since;
    if (!inWindow && !earlierTitle) {
      return;
    }
    if (inWindow && timestamp && timestamp.getTime() > state.lastActivityAtMs) {
      state.lastActivityAtMs = timestamp.getTime();
      state.lastActivity = includeCodexMetadata
        ? JSON.stringify({
            type: 'event_msg',
            timestamp: timestamp.toISOString(),
            payload: {},
          })
        : JSON.stringify({
            type: 'progress',
            timestamp: timestamp.toISOString(),
          });
    }
    if (!isDigestRelevantRecord({ record, codex: includeCodexMetadata })) {
      return;
    }
    if (isHumanRequestRecord({ record, codex: includeCodexMetadata })) {
      state.responseContextKnown = true;
    } else if (
      !state.responseContextKnown &&
      isReplyRecord({ record, codex: includeCodexMetadata })
    ) {
      return;
    }
    if (
      inWindow &&
      isHumanRequestRecord({ record, codex: includeCodexMetadata })
    ) {
      state.lastRequest = { line, order: state.nextOrder };
      if (!state.firstRequest) {
        state.firstRequest = state.lastRequest;
        state.nextOrder += 1;
        return;
      }
    }
    const bytes = Buffer.byteLength(line, 'utf8') + 1;
    state.recent.push({ line, bytes, order: state.nextOrder });
    state.nextOrder += 1;
    state.recentBytes += bytes;
    while (state.recentBytes > STREAM_RECENT_MAX_BYTES) {
      const removed = state.recent.shift();
      if (!removed) {
        break;
      }
      state.recentBytes -= removed.bytes;
      state.activityIncomplete = true;
    }
  };
  for await (const chunk of stream) {
    const text = decoder.decode(chunk as Buffer, { stream: true });
    const fragments = text.split('\n');
    for (const [index, fragment] of fragments.slice(0, -1).entries()) {
      if (!(index === 0 && state.oversized)) {
        const line = index === 0 ? state.pending + fragment : fragment;
        if (Buffer.byteLength(line, 'utf8') <= STREAM_LINE_MAX_BYTES) {
          retain(line);
        } else {
          markOversized();
        }
      }
    }
    if (fragments.length > 1) {
      state.pending = '';
      state.oversized = false;
    }
    if (!state.oversized) {
      state.pending += fragments.at(-1) ?? '';
      if (Buffer.byteLength(state.pending, 'utf8') > STREAM_LINE_MAX_BYTES) {
        state.pending = '';
        state.oversized = true;
        markOversized();
      }
    }
  }
  state.pending += decoder.decode();
  if (!state.oversized && state.pending) {
    retain(state.pending);
  }
  const retained = new Map(state.recent.map((entry) => [entry.order, entry]));
  for (const request of [state.firstRequest, state.lastRequest]) {
    if (request) {
      retained.set(request.order, { ...request, bytes: 0 });
    }
  }
  const ordered = [...retained.values()].sort(
    (left, right) => left.order - right.order,
  );
  const lines = [
    state.activityIncomplete ? WORK_SESSION_ACTIVITY_INCOMPLETE_MARKER : null,
    state.metadata,
    ...ordered.map((entry) => entry.line),
    state.lastActivity,
  ];
  return lines.filter((line): line is string => line !== null);
};

const isReplyRecord = ({
  record,
  codex,
}: {
  record: Record<string, unknown>;
  codex: boolean;
}): boolean => {
  if (!codex) {
    return record.type === 'assistant';
  }
  const payload = isRecord(record.payload) ? record.payload : null;
  return payload?.type === 'task_complete';
};

const isHumanRequestRecord = ({
  record,
  codex,
}: {
  record: Record<string, unknown>;
  codex: boolean;
}): boolean => {
  if (codex) {
    const payload = isRecord(record.payload) ? record.payload : null;
    const item = isRecord(payload?.item) ? payload.item : null;
    const humanRequest =
      payload?.type === 'item_completed' && item?.type === 'UserMessage';
    return humanRequest;
  }
  const origin = isRecord(record.origin) ? record.origin : null;
  const message = isRecord(record.message) ? record.message : null;
  const humanRequest =
    record.type === 'user' &&
    origin?.kind === 'human' &&
    record.isMeta !== true &&
    message?.role === 'user';
  return humanRequest;
};

const isDigestRelevantRecord = ({
  record,
  codex,
}: {
  record: Record<string, unknown>;
  codex: boolean;
}): boolean => {
  if (codex) {
    const payload = isRecord(record.payload) ? record.payload : null;
    const relevant =
      isHumanRequestRecord({ record, codex: true }) ||
      payload?.type === 'task_complete';
    return relevant;
  }
  const relevant =
    isHumanRequestRecord({ record, codex: false }) ||
    record.type === 'assistant' ||
    record.type === 'pr-link' ||
    record.type === 'custom-title';
  return relevant;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseStreamRecord = (line: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed)) {
      return null;
    }
    return parsed;
  } catch (error) {
    void error;
    return null;
  }
};

const readLines = (path: string, includeCodexMetadata = false): string[] => {
  const size = lstatSync(path).size;
  if (size <= WORK_SESSION_FILE_TAIL_BYTES) {
    return readFileSync(path, 'utf8').split('\n');
  }
  const descriptor = openSync(path, 'r');
  try {
    const tail = Buffer.alloc(WORK_SESSION_FILE_TAIL_BYTES);
    const bytesRead = readSync(
      descriptor,
      tail,
      0,
      tail.length,
      size - tail.length,
    );
    const lines = splitTail({ tail, bytesRead });
    if (!includeCodexMetadata) {
      return [WORK_SESSION_ACTIVITY_INCOMPLETE_MARKER, ...lines];
    }
    const prefix = Buffer.alloc(FIRST_LINE_MAX_BYTES);
    const prefixBytesRead = readSync(descriptor, prefix, 0, prefix.length, 0);
    const retained = withCodexMetadata({ prefix, prefixBytesRead, lines });
    return [WORK_SESSION_ACTIVITY_INCOMPLETE_MARKER, ...retained];
  } finally {
    closeSync(descriptor);
  }
};
