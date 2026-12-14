import { spawn } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { getTodayKstDate } from '../../../common/util/kst-date.util';
import { resolveHumanizeRulesRepoPath } from '../../../humanize/domain/humanize-rules-repository';
import {
  CanonProposal,
  ProposalSkipReason,
  RegressionCaseDraft,
} from '../domain/humanize-research.type';
import {
  CanonCheckPort,
  CanonCheckResult,
} from '../domain/port/humanize-research-source.port';
import {
  CANON_RULES_FILE,
  countMatches,
  findQuickRuleIds,
  gateCanonText,
  touchedQuickRuleIds,
} from '../domain/proposal-gate';
import {
  alignDraftVersion,
  buildDetectionCaseFiles,
  DETECTION_CASE_DIRECTORY,
  stampTaxonomyVersion,
  TAXONOMY_RULES_FILE,
} from '../domain/taxonomy-section';
import { runGit } from './collectors/upstream-rule-diff.collector';

const PYTHON_TIMEOUT_MS = 60_000;
const GOLDEN_DIRECTORY = 'tests/golden/fixtures';

export const CANON_GOLDEN_EXPECTED = [0, 2, 0, 1];

@Injectable()
export class CanonCheckRunner implements CanonCheckPort {
  private readonly logger = new Logger(CanonCheckRunner.name);
  private checkChain: Promise<void> = Promise.resolve();

  constructor(private readonly configService: ConfigService) {}

  async check(proposal: CanonProposal): Promise<CanonCheckResult> {
    const result = this.checkChain.then(() => this.checkOnce(proposal));
    this.checkChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async checkOnce(proposal: CanonProposal): Promise<CanonCheckResult> {
    const configuredPath = this.configService.get<string>(
      'HUMANIZE_RULES_REPO_PATH',
    );
    const directory = resolveHumanizeRulesRepoPath(configuredPath);
    await this.checkedGit({ directory, args: ['fetch', 'origin'] });
    const baseShaOutput = await this.checkedGit({
      directory,
      args: ['rev-parse', 'origin/main'],
    });
    const baseSha = baseShaOutput.trim();
    const temporaryRoot = tmpdir();
    const temporaryPrefix = join(temporaryRoot, 'humanize-canon-');
    const worktreeDirectory = await mkdtemp(temporaryPrefix);

    const path = this.configService.get<string>('PATH') || '/usr/bin:/bin';
    const env = { PATH: path, PYTHONUTF8: '1', HOME: worktreeDirectory };

    try {
      await this.checkedGit({
        directory,
        args: ['worktree', 'add', '--detach', worktreeDirectory, baseSha],
      });
      const quickRulesPath = join(worktreeDirectory, CANON_RULES_FILE);
      const quickRules = await readFile(quickRulesPath, 'utf8');
      const ruleIds = findQuickRuleIds({
        quickRules,
        oldString: proposal.oldString,
      });
      // 게이트 3~6 을 로컬 작업 폴더가 아니라 검사할 SHA 의 파일로 다시 판정한다.
      const textReason = gateCanonText({ proposal, quickRules });
      if (textReason !== null) {
        return { reason: textReason, baseSha, ruleIds: [], regression: null };
      }
      const updatedQuickRules = quickRules.replace(
        proposal.oldString,
        () => proposal.newString,
      );
      await writeFile(quickRulesPath, updatedQuickRules, 'utf8');
      const taxonomyWritten = await this.writeTaxonomy({
        proposal,
        quickRules,
        worktreeDirectory,
      });
      if (!taxonomyWritten) {
        return {
          reason: ProposalSkipReason.MATCH_NOT_UNIQUE,
          baseSha,
          ruleIds: [],
          regression: null,
        };
      }
      const regression = await this.writeRegression({
        proposal,
        worktreeDirectory,
      });

      const selfcheckCode = await runPython({
        directory: worktreeDirectory,
        env,
        args: ['references/metrics_v2.py', '--selfcheck'],
      });
      if (selfcheckCode !== 0) {
        return {
          reason: ProposalSkipReason.SELFCHECK_FAILED,
          baseSha,
          ruleIds: [],
          regression: null,
        };
      }

      const severityCode = await runPython({
        directory: worktreeDirectory,
        env,
        args: ['scripts/check_severity_sync.py'],
      });
      if (severityCode !== 0) {
        return {
          reason: ProposalSkipReason.SEVERITY_SYNC_FAILED,
          baseSha,
          ruleIds: [],
          regression: null,
        };
      }

      const goldenCodes = await this.checkGolden({
        directory: worktreeDirectory,
        env,
      });
      const expected = CANON_GOLDEN_EXPECTED.join(',');
      const actual = goldenCodes.join(',');
      if (actual !== expected) {
        return {
          reason: ProposalSkipReason.GOLDEN_FAILED,
          baseSha,
          ruleIds: [],
          regression: null,
        };
      }
      return { reason: null, baseSha, ruleIds, regression };
    } finally {
      await this.removeWorktree({ directory, worktreeDirectory });
    }
  }

  // 검사 SHA 의 taxonomy 에서 절 원문이 유일해야 한다 — 로컬 클론이 뒤처져 만든 낡은 절은 여기서 걸린다.
  private async writeTaxonomy({
    proposal,
    quickRules,
    worktreeDirectory,
  }: {
    proposal: CanonProposal;
    quickRules: string;
    worktreeDirectory: string;
  }): Promise<boolean> {
    if (proposal.taxonomyEdits.length === 0) {
      return true;
    }
    const taxonomyPath = join(worktreeDirectory, TAXONOMY_RULES_FILE);
    const taxonomy = await readFile(taxonomyPath, 'utf8');
    const edits = alignDraftVersion({
      edits: proposal.taxonomyEdits,
      draftVersion: proposal.taxonomyVersion,
      taxonomy,
    });
    const unique = edits.every(
      (edit) => countMatches({ text: taxonomy, search: edit.oldString }) === 1,
    );
    if (!unique) {
      return false;
    }
    const edited = edits.reduce(
      (text, edit) => text.replace(edit.oldString, () => edit.newString),
      taxonomy,
    );
    const ruleIds = touchedQuickRuleIds({
      quickRules,
      oldString: proposal.oldString,
      newString: proposal.newString,
    });
    const stamped = stampTaxonomyVersion({
      taxonomy: edited,
      targetMetric: proposal.targetMetric,
      ruleIds,
      date: getTodayKstDate(),
    });
    await writeFile(taxonomyPath, stamped, 'utf8');
    return true;
  }

  private async writeRegression({
    proposal,
    worktreeDirectory,
  }: {
    proposal: CanonProposal;
    worktreeDirectory: string;
  }): Promise<RegressionCaseDraft | null> {
    const regression = proposal.regression;
    if (regression === null) {
      return null;
    }
    const casesPath = join(worktreeDirectory, DETECTION_CASE_DIRECTORY);
    const names = await readDirectoryNames(casesPath);
    const exists = names.includes(regression.name);
    if (exists) {
      return null;
    }
    const files = buildDetectionCaseFiles({
      regression,
      targetMetric: proposal.targetMetric,
    });
    for (const file of files) {
      const path = join(worktreeDirectory, file.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.content, 'utf8');
    }
    return regression;
  }

  private async checkGolden({
    directory,
    env,
  }: {
    directory: string;
    env: NodeJS.ProcessEnv;
  }): Promise<number[]> {
    const fixturesPath = join(directory, GOLDEN_DIRECTORY);
    const entries = await readdir(fixturesPath, { withFileTypes: true });
    const fixtures = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const codes: number[] = [];
    for (const fixture of fixtures) {
      const fixturePath = join(GOLDEN_DIRECTORY, fixture);
      const beforePath = join(fixturePath, 'input.txt');
      for (const outcome of ['good', 'bad']) {
        const afterPath = join(fixturePath, `${outcome}_output.txt`);
        const code = await runPython({
          directory,
          env,
          args: [
            'scripts/verify_gates.py',
            '--before',
            beforePath,
            '--after',
            afterPath,
            '--genre',
            'essay',
          ],
        });
        codes.push(code);
      }
    }
    return codes;
  }

  private async checkedGit({
    directory,
    args,
  }: {
    directory: string;
    args: string[];
  }): Promise<string> {
    const result = await runGit({ directory, args });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args[0]} 실패: ${result.stderr}`);
    }
    return result.stdout;
  }

  private async removeWorktree({
    directory,
    worktreeDirectory,
  }: {
    directory: string;
    worktreeDirectory: string;
  }): Promise<void> {
    try {
      await this.checkedGit({
        directory,
        args: ['worktree', 'remove', '--force', worktreeDirectory],
      });
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(`정본 임시 worktree 제거 실패: ${detail}`);
      await rm(worktreeDirectory, { recursive: true, force: true });
      try {
        await this.checkedGit({ directory, args: ['worktree', 'prune'] });
      } catch (pruneError: unknown) {
        const pruneDetail =
          pruneError instanceof Error ? pruneError.message : String(pruneError);
        this.logger.warn(`정본 worktree 등록 정리 실패: ${pruneDetail}`);
      }
    }
  }
}

// 사례 폴더가 아직 없는 저장소면 빈 목록 — 회귀 사례 문제로 정본 제안 전체를 버리지 않는다.
const readDirectoryNames = async (path: string): Promise<string[]> => {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map((entry) => entry.name);
  } catch (error: unknown) {
    const missing =
      error instanceof Error && 'code' in error && error.code === 'ENOENT';
    if (missing) {
      return [];
    }
    throw error;
  }
};

const runPython = ({
  directory,
  args,
  env,
}: {
  directory: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}): Promise<number> => {
  const result = new Promise<number>((resolve, reject) => {
    const child = spawn('python3', args, {
      cwd: directory,
      env,
      shell: false,
      stdio: 'ignore',
      timeout: PYTHON_TIMEOUT_MS,
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === null) {
        reject(new Error(`python3 실행 실패: ${signal ?? '종료 코드 없음'}`));
        return;
      }
      resolve(code);
    });
  });
  return result;
};
