import { Injectable } from '@nestjs/common';

import { ChangedSotFilesPort } from '../domain/port/docs-audit.port';
import { SOT_CHANGE_WINDOW_DAYS } from '../domain/sot-context';
import { CommandRunner } from './deterministic-docs.checker';

const WINDOW_START = `${SOT_CHANGE_WINDOW_DAYS} days ago`;
// runner 는 stderr 도 섞어 돌려주므로 기준 커밋은 해시 모양일 때만 믿는다.
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;

// 문서 드리프트를 잘 일으키는 SoT 파일 화이트리스트 — sync-docs.ts 의 생성 소스와 일치.
const SOT_WHITELIST: readonly string[] = [
  'src/agent-registry/agent-registry.ts',
  'src/config/app.config.ts',
  'src/model-router/application/model-router.usecase.ts',
];

// Task 7 모듈에서 DeterministicDocsChecker 와 동일한 공유 runner 를 주입한다 — 미주입 시 즉시 실패.
const DEFAULT_GIT_RUNNER: CommandRunner = () =>
  Promise.reject(new Error('GitChangedFilesProvider 는 runner 주입 필요'));

@Injectable()
export class GitChangedFilesProvider implements ChangedSotFilesPort {
  constructor(private readonly runner: CommandRunner = DEFAULT_GIT_RUNNER) {}

  async recentlyChangedSotFiles(maxFiles: number): Promise<string[]> {
    const result = await this.runner('git', [
      'log',
      `--since=${WINDOW_START}`,
      '--name-only',
      '--pretty=format:',
    ]);
    if (result.exitCode !== 0) {
      return [];
    }
    const changed = new Set(
      result.output
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );
    return SOT_WHITELIST.filter((path) => changed.has(path)).slice(0, maxFiles);
  }

  // 기간 시작 직전 커밋과 HEAD 사이의 순 변경. 같은 줄을 여러 번 고쳐도 최종 차이만 남는다.
  async recentSotDiff(sotFile: string): Promise<string> {
    const base = await this.runner('git', [
      'rev-list',
      '-1',
      `--before=${WINDOW_START}`,
      'HEAD',
    ]);
    const baseSha = base.output.trim();
    if (base.exitCode !== 0 || !COMMIT_SHA_PATTERN.test(baseSha)) {
      return '';
    }
    const diff = await this.runner('git', [
      'diff',
      '--unified=5',
      baseSha,
      'HEAD',
      '--',
      sotFile,
    ]);
    if (diff.exitCode !== 0) {
      return '';
    }
    return diff.output;
  }
}
