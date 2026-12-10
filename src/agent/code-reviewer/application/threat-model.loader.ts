import { Inject, Injectable, Logger } from '@nestjs/common';

import { DomainStatus } from '../../../common/exception/domain-status.enum';
import { GithubException } from '../../../github/domain/github.exception';
import {
  GITHUB_CLIENT_PORT,
  GithubClientPort,
} from '../../../github/domain/port/github-client.port';
import {
  findThreatModelPath,
  THREAT_MODEL_PATHS,
  ThreatModelSource,
} from '../domain/threat-model';

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;

const isNotFound = (error: unknown): boolean =>
  error instanceof GithubException && error.status === DomainStatus.NOT_FOUND;

interface CacheEntry {
  at: number;
  source: ThreatModelSource | null;
}

export interface LoadThreatModelInput {
  repo: string;
  baseSha: string;
}

interface ReadFileInput extends LoadThreatModelInput {
  path: string;
}

interface CacheWriteInput {
  key: string;
  source: ThreatModelSource | null;
}

@Injectable()
export class ThreatModelLoader {
  private readonly logger = new Logger(ThreatModelLoader.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    @Inject(GITHUB_CLIENT_PORT)
    private readonly githubClient: GithubClientPort,
  ) {}

  async load({
    repo,
    baseSha,
  }: LoadThreatModelInput): Promise<ThreatModelSource | null> {
    const key = `${repo.toLowerCase()}@${baseSha}`;
    const cached = this.cache.get(key);
    if (cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.source;
    }

    try {
      const source = await this.readSource({ repo, baseSha });
      this.remember({ key, source });
      return source;
    } catch (error: unknown) {
      if (isNotFound(error)) {
        this.remember({ key, source: null });
        return null;
      }
      this.logger.warn(
        `Threat model 조회 실패 (${repo} ${baseSha}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async readSource({
    repo,
    baseSha,
  }: LoadThreatModelInput): Promise<ThreatModelSource | null> {
    const tree = await this.githubClient.listTree({ repo, ref: baseSha });
    if (tree.truncated) {
      return await this.readFromTruncatedTree({ repo, baseSha });
    }

    const paths = new Set(tree.entries.map((entry) => entry.path));
    const path = findThreatModelPath(paths);
    if (path === undefined) {
      return null;
    }
    return await this.readFile({ repo, baseSha, path });
  }

  private async readFromTruncatedTree({
    repo,
    baseSha,
  }: LoadThreatModelInput): Promise<ThreatModelSource | null> {
    for (const path of THREAT_MODEL_PATHS) {
      try {
        return await this.readFile({ repo, baseSha, path });
      } catch (error: unknown) {
        if (isNotFound(error)) {
          continue;
        }
        throw error;
      }
    }
    return null;
  }

  private async readFile({
    repo,
    baseSha,
    path,
  }: ReadFileInput): Promise<ThreatModelSource | null> {
    const file = await this.githubClient.getFileFromBranch({
      repo,
      branch: baseSha,
      path,
    });
    if (file.content === undefined) {
      return null;
    }
    return { path, content: file.content };
  }

  private remember({ key, source }: CacheWriteInput): void {
    this.cache.delete(key);
    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, { at: Date.now(), source });
  }
}
