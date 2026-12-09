import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

import {
  parseClaudeTranscript,
  parseCodexRollout,
  WORK_SESSION_FILE_TAIL_BYTES,
  WORK_SESSION_MAX_FILES,
  WorkSessionDigest,
} from '../domain/work-session-digest';

export interface ReadWorkSessionsParams {
  readonly claudeProjectsDir: string;
  readonly codexSessionsDir: string;
  readonly since: Date;
  // 열어 볼 파일 수 상한. 기본은 /today·/worklog 용 WORK_SESSION_MAX_FILES — 저녁 회고는 하루 전체를 본다.
  readonly maxFiles?: number;
}

const CLAUDE_SESSION_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const CODEX_ROLLOUT_NAME = /^rollout-.*\.jsonl$/;
const FIRST_LINE_MAX_BYTES = 64 * 1024;

// 파싱 전 후보 — 수정 시각만 먼저 모아 최근 것부터 상한까지만 연다.
interface SessionFileCandidate {
  readonly modifiedAtMs: number;
  readonly path: string;
  readonly includeCodexMetadata: boolean;
  readonly parse: (lines: string[]) => WorkSessionDigest | null;
}

// 비동기 경로의 동시 읽기 수. 파일당 최대 8MB 라 한꺼번에 열면 메모리가 튄다.
const ASYNC_READ_CONCURRENCY = 4;

const listRecentCandidates = ({
  claudeProjectsDir,
  codexSessionsDir,
  since,
  maxFiles = WORK_SESSION_MAX_FILES,
}: ReadWorkSessionsParams): SessionFileCandidate[] => {
  if (Number.isNaN(since.getTime())) {
    return [];
  }
  const candidates = [
    ...listClaudeCandidates(claudeProjectsDir, since),
    ...listCodexCandidates(codexSessionsDir, since),
  ];
  candidates.sort((left, right) => right.modifiedAtMs - left.modifiedAtMs);
  return candidates.slice(0, maxFiles);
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
const readCandidateAsync = async (
  candidate: SessionFileCandidate,
): Promise<WorkSessionDigest | null> => {
  const lines = await readLinesAsync({
    path: candidate.path,
    includeCodexMetadata: candidate.includeCodexMetadata,
  }).catch(() => null);
  if (!lines) {
    return null;
  }
  return parseSafely({ candidate, readCandidate: () => lines });
};

export const readWorkSessionDigestsAsync = async (
  params: ReadWorkSessionsParams,
): Promise<WorkSessionDigest[]> => {
  try {
    const candidates = listRecentCandidates(params);
    const batchCount = Math.ceil(candidates.length / ASYNC_READ_CONCURRENCY);
    const batches = Array.from({ length: batchCount }, (_, batchIndex) =>
      candidates.slice(
        batchIndex * ASYNC_READ_CONCURRENCY,
        (batchIndex + 1) * ASYNC_READ_CONCURRENCY,
      ),
    );
    const digests: (WorkSessionDigest | null)[] = [];
    // 묶음 단위로 차례로 읽는다 — 동시에 여는 파일 수를 ASYNC_READ_CONCURRENCY 로 묶는다.
    for (const batch of batches) {
      const parsed = await Promise.all(batch.map(readCandidateAsync));
      digests.push(...parsed);
    }
    return digests.filter((digest): digest is WorkSessionDigest => !!digest);
  } catch (error) {
    void error;
    return [];
  }
};

const listClaudeCandidates = (
  projectsDir: string,
  since: Date,
): SessionFileCandidate[] => {
  const root = safeRealpath(projectsDir);
  if (!root) {
    return [];
  }
  const candidates: SessionFileCandidate[] = [];
  for (const projectDirectory of listDirectories(root, root)) {
    for (const filename of listFiles(projectDirectory, root)) {
      if (!CLAUDE_SESSION_NAME.test(filename)) {
        continue;
      }
      const path = join(projectDirectory, filename);
      const modifiedAtMs = recentRegularFileModifiedAt(path, root, since);
      if (modifiedAtMs === null) {
        continue;
      }
      const sessionId = filename.slice(0, -'.jsonl'.length);
      candidates.push({
        modifiedAtMs,
        path,
        includeCodexMetadata: false,
        parse: (lines) => parseClaudeTranscript(lines, since, sessionId),
      });
    }
  }
  return candidates;
};

const listCodexCandidates = (
  sessionsDir: string,
  since: Date,
): SessionFileCandidate[] => {
  const root = safeRealpath(sessionsDir);
  if (!root) {
    return [];
  }
  // 날짜 폴더로 거르지 않는다 — Codex 는 세션을 시작한 날짜 폴더에 계속 기록해서,
  // 2주 전에 연 Desktop 세션이 오늘까지 쓰인다(2026-10-15 실측: 09/29 폴더의 82MB 파일).
  // 기간 판정은 파일 mtime 과 레코드 timestamp 가 맡는다.
  const candidates: SessionFileCandidate[] = [];
  for (const yearDirectory of listDirectories(root, root)) {
    if (!/^\d{4}$/.test(yearDirectory.slice(-4))) {
      continue;
    }
    for (const monthDirectory of listDirectories(yearDirectory, root)) {
      if (!/^(0[1-9]|1[0-2])$/.test(monthDirectory.slice(-2))) {
        continue;
      }
      for (const dayDirectory of listDirectories(monthDirectory, root)) {
        if (!/^([0-2]\d|3[0-1])$/.test(dayDirectory.slice(-2))) {
          continue;
        }
        for (const filename of listFiles(dayDirectory, root)) {
          if (!CODEX_ROLLOUT_NAME.test(filename)) {
            continue;
          }
          const path = join(dayDirectory, filename);
          const modifiedAtMs = recentRegularFileModifiedAt(path, root, since);
          if (modifiedAtMs === null) {
            continue;
          }
          candidates.push({
            modifiedAtMs,
            path,
            includeCodexMetadata: true,
            parse: (lines) => parseCodexRollout(lines, since),
          });
        }
      }
    }
  }
  return candidates;
};

const listDirectories = (parent: string, root: string): string[] => {
  try {
    return readdirSync(parent)
      .map((name) => join(parent, name))
      .filter((path) => isSafeEntry(path, root, 'directory'));
  } catch (error) {
    void error;
    return [];
  }
};

const listFiles = (parent: string, root: string): string[] => {
  try {
    return readdirSync(parent).filter((name) =>
      isSafeEntry(join(parent, name), root, 'file'),
    );
  } catch (error) {
    void error;
    return [];
  }
};

// 기간 안에 수정된 일반 파일이면 수정 시각, 아니면 null. 읽기 실패도 null.
const recentRegularFileModifiedAt = (
  path: string,
  root: string,
  since: Date,
): number | null => {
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
    return file.mtimeMs;
  } catch (error) {
    void error;
    return null;
  }
};

const isSafeEntry = (
  path: string,
  root: string,
  kind: 'directory' | 'file',
): boolean => {
  try {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      return false;
    }
    if (kind === 'directory' && !entry.isDirectory()) {
      return false;
    }
    if (kind === 'file' && !entry.isFile()) {
      return false;
    }
    return isWithinRoot(realpathSync(path), root);
  } catch (error) {
    void error;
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

const safeRealpath = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch (error) {
    void error;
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
}: {
  path: string;
  includeCodexMetadata: boolean;
}): Promise<string[]> => {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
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
      return lines;
    }
    const prefix = Buffer.alloc(FIRST_LINE_MAX_BYTES);
    const prefixRead = await handle.read(prefix, 0, prefix.length, 0);
    return withCodexMetadata({
      prefix,
      prefixBytesRead: prefixRead.bytesRead,
      lines,
    });
  } finally {
    await handle.close();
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
      return lines;
    }
    const prefix = Buffer.alloc(FIRST_LINE_MAX_BYTES);
    const prefixBytesRead = readSync(descriptor, prefix, 0, prefix.length, 0);
    return withCodexMetadata({ prefix, prefixBytesRead, lines });
  } finally {
    closeSync(descriptor);
  }
};
