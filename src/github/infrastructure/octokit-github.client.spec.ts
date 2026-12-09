import { Octokit } from '@octokit/rest';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { stubOf } from '../../common/testing/stub.helper';
import { GithubException } from '../domain/github.exception';
import { PullRequestDiff, TarballDownloadKind } from '../domain/github.type';
import { GithubErrorCode } from '../domain/github-error-code.enum';
import {
  computeIsApprovedFromReviews,
  OctokitGithubClient,
  PullsReview,
} from './octokit-github.client';

describe('OctokitGithubClient', () => {
  it('getItemLifecycle reads issue closedAt and stateReason', async () => {
    const get = jest.fn().mockResolvedValue({
      data: {
        state: 'closed',
        closed_at: '2026-11-04T05:00:00Z',
        state_reason: 'not_planned',
      },
    });
    const client = new OctokitGithubClient(
      stubOf<Octokit>({
        rest: { issues: { get } },
      }),
    );

    await expect(
      client.getItemLifecycle({ repo: 'Acme/API', number: 12 }),
    ).resolves.toEqual({
      state: 'closed',
      mergedAt: null,
      isPullRequest: false,
      closedAt: '2026-11-04T05:00:00Z',
      stateReason: 'not_planned',
    });
  });
  // listMyAssignedTasks 가 PR 별 listReviews 로 isApproved 를 채우므로,
  // 기본 mock 은 빈 reviews 배열을 돌려주는 paginate 도 함께 제공한다 (default isApproved=false).
  // listReviews 별 시나리오 검증이 필요한 테스트는 paginateOverride 로 reviewer 시퀀스를 주입한다.
  const buildOctokitMock = (
    items: Array<Record<string, unknown>>,
    paginateOverride?: jest.Mock,
  ): Octokit =>
    stubOf<Octokit>({
      rest: {
        search: {
          issuesAndPullRequests: jest
            .fn()
            .mockResolvedValue({ data: { items } }),
        },
        pulls: { listReviews: jest.fn() },
      },
      paginate: paginateOverride ?? jest.fn().mockResolvedValue([]),
    });

  it('Octokit 인스턴스가 null 이면 TOKEN_NOT_CONFIGURED 예외', async () => {
    const client = new OctokitGithubClient(null);

    await expect(client.listMyAssignedTasks()).rejects.toMatchObject({
      githubErrorCode: GithubErrorCode.TOKEN_NOT_CONFIGURED,
    });
  });

  // 진입 메서드가 확인을 따로 하지 않고, 처음 부르는 보조 조회(resolveLogin)의 requireOctokit 이
  // try 밖에서 던진다 — 보조 조회의 실패 삼킴(graceful)에 묻히지 않아야 한다.
  it('engagement 보강도 Octokit 이 null 이면 TOKEN_NOT_CONFIGURED 예외', async () => {
    const client = new OctokitGithubClient(null);

    await expect(client.fetchPullRequestEngagement([])).rejects.toMatchObject({
      githubErrorCode: GithubErrorCode.TOKEN_NOT_CONFIGURED,
    });
  });

  // 힌트 사전이 실제로 이 경로를 지나는지 — 겨냥한 조건(Octokit RequestError)에서 확인한다.
  it('GitHub 이 404 를 주면 실패 문구에 다음 행동이 붙는다', async () => {
    const notFound = Object.assign(new Error('Not Found'), {
      name: 'HttpError',
      status: 404,
    });
    const octokit = stubOf<Octokit>({
      rest: {
        search: {
          issuesAndPullRequests: jest.fn().mockRejectedValue(notFound),
        },
        pulls: { listReviews: jest.fn() },
      },
      paginate: jest.fn().mockResolvedValue([]),
    });
    const client = new OctokitGithubClient(octokit);

    await expect(client.listMyAssignedTasks()).rejects.toMatchObject({
      githubErrorCode: GithubErrorCode.REQUEST_FAILED,
      message: expect.stringContaining('repo'),
    });
  });

  it('search 응답을 issues / pullRequests 로 분리한다', async () => {
    const octokit = buildOctokitMock([
      {
        number: 12,
        title: 'Bug: 크롤러 timeout',
        html_url: 'https://github.com/foo/bar/issues/12',
        repository_url: 'https://api.github.com/repos/foo/bar',
        updated_at: '2026-04-23T05:00:00Z',
        labels: [{ name: 'bug' }, 'priority:high'],
      },
      {
        number: 34,
        title: 'PR: GitHub 커넥터 추가',
        html_url: 'https://github.com/foo/bar/pull/34',
        repository_url: 'https://api.github.com/repos/foo/bar',
        updated_at: '2026-04-23T06:00:00Z',
        pull_request: { url: '...' },
        draft: true,
      },
    ]);
    const client = new OctokitGithubClient(octokit);

    const result = await client.listMyAssignedTasks();

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      number: 12,
      repo: 'foo/bar',
      labels: ['bug', 'priority:high'],
    });

    expect(result.pullRequests).toHaveLength(1);
    expect(result.pullRequests[0]).toMatchObject({
      number: 34,
      draft: true,
      repo: 'foo/bar',
    });
  });

  it('search 호출이 throw 하면 REQUEST_FAILED 예외로 감싼다', async () => {
    const octokit = stubOf<Octokit>({
      rest: {
        search: {
          issuesAndPullRequests: jest
            .fn()
            .mockRejectedValue(new Error('rate limit')),
        },
      },
    });
    const client = new OctokitGithubClient(octokit);

    await expect(client.listMyAssignedTasks()).rejects.toBeInstanceOf(
      GithubException,
    );
  });

  it('limit 은 100 으로 cap 되어 per_page 에 전달된다', async () => {
    const search = jest.fn().mockResolvedValue({ data: { items: [] } });
    const octokit = stubOf<Octokit>({
      rest: { search: { issuesAndPullRequests: search } },
    });
    const client = new OctokitGithubClient(octokit);

    await client.listMyAssignedTasks({ limit: 999 });

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ per_page: 100 }),
    );
  });

  describe('getPullRequest', () => {
    const buildPrOctokit = ({
      changedFilesTotalCount,
      pages,
    }: {
      changedFilesTotalCount: number;
      pages: Array<
        { filename: string; additions?: number; deletions?: number }[]
      >;
    }): { octokit: Octokit; get: jest.Mock; listFiles: jest.Mock } => {
      const get = jest.fn().mockResolvedValue({
        data: {
          title: 'feat: foo',
          body: 'body text',
          html_url: 'https://github.com/foo/bar/pull/34',
          base: { ref: 'main', sha: 'base-sha-main' },
          head: { ref: 'feature/foo' },
          user: { login: 'octocat' },
          additions: 120,
          deletions: 30,
          merged_at: '2026-06-01T10:00:00Z',
          changed_files: changedFilesTotalCount,
        },
      });
      const listFiles = jest.fn();
      const iterator = jest.fn(() => ({
        async *[Symbol.asyncIterator]() {
          for (const data of pages) {
            yield { data };
          }
        },
      }));
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get, listFiles } },
        paginate: { iterator },
      });
      return { octokit, get, listFiles };
    };

    it('PR 메타 + changedFiles 를 합쳐 PullRequestDetail 로 반환한다', async () => {
      const { octokit, get } = buildPrOctokit({
        changedFilesTotalCount: 2,
        pages: [
          [
            { filename: 'src/a.ts', additions: 100, deletions: 20 },
            { filename: 'src/b.ts', additions: 20, deletions: 10 },
          ],
        ],
      });
      const client = new OctokitGithubClient(octokit);

      const detail = await client.getPullRequest({
        repo: 'foo/bar',
        number: 34,
      });

      expect(detail).toMatchObject({
        number: 34,
        title: 'feat: foo',
        repo: 'foo/bar',
        baseRef: 'main',
        baseSha: 'base-sha-main',
        headRef: 'feature/foo',
        authorLogin: 'octocat',
        changedFiles: ['src/a.ts', 'src/b.ts'],
        changedFilesTotalCount: 2,
        changedLinesByFile: { 'src/a.ts': 120, 'src/b.ts': 30 },
        changedFilesTruncated: false,
        additions: 120,
        deletions: 30,
        mergedAt: '2026-06-01T10:00:00Z',
      });
      expect(get).toHaveBeenCalledWith({
        owner: 'foo',
        repo: 'bar',
        pull_number: 34,
      });
    });

    it('변경 파일이 CHANGED_FILES_MAX(500) 초과하면 잘리고 truncated=true', async () => {
      const huge: { filename: string }[] = [];
      for (let i = 0; i < 600; i++) {
        huge.push({ filename: `f${i}.ts` });
      }
      const { octokit } = buildPrOctokit({
        changedFilesTotalCount: 600,
        pages: [
          huge.slice(0, 100),
          huge.slice(100, 200),
          huge.slice(200, 300),
          huge.slice(300, 400),
          huge.slice(400, 500),
          huge.slice(500, 600),
        ],
      });
      const client = new OctokitGithubClient(octokit);

      const detail = await client.getPullRequest({
        repo: 'foo/bar',
        number: 1,
      });

      expect(detail.changedFiles).toHaveLength(500);
      expect(detail.changedFilesTruncated).toBe(true);
      expect(detail.changedFilesTotalCount).toBe(600);
    });

    it('잘못된 repo 형식이면 REQUEST_FAILED 예외', async () => {
      const client = new OctokitGithubClient({} as Octokit);

      await expect(
        client.getPullRequest({ repo: 'invalid', number: 1 }),
      ).rejects.toBeInstanceOf(GithubException);
    });
  });

  describe('listTree', () => {
    it('재귀 트리를 문자열 recursive 로 받아 파일만 경로·크기로 돌려준다', async () => {
      const getTree = jest.fn().mockResolvedValue({
        data: {
          truncated: false,
          tree: [
            { path: 'src', type: 'tree' },
            { path: 'src/a.spec.ts', type: 'blob', size: 12 },
            { path: 'vendor/lib', type: 'commit' },
          ],
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { git: { getTree } },
        }),
      );

      await expect(
        client.listTree({ repo: 'o/r', ref: 'head-sha' }),
      ).resolves.toEqual({
        entries: [{ path: 'src/a.spec.ts', size: 12 }],
        truncated: false,
      });
      expect(getTree).toHaveBeenCalledWith({
        owner: 'o',
        repo: 'r',
        tree_sha: 'head-sha',
        recursive: 'true',
      });
    });
  });

  describe('downloadTarball', () => {
    it('ref 시점 tarball 을 Buffer 로 돌려준다', async () => {
      const downloadTarballArchive = jest
        .fn()
        .mockResolvedValue({ data: new Uint8Array([1, 2, 3]).buffer });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { downloadTarballArchive } },
        }),
      );

      await expect(
        client.downloadTarball({ repo: 'o/r', ref: 'head-sha', maxBytes: 3 }),
      ).resolves.toEqual({
        kind: TarballDownloadKind.OK,
        data: Buffer.from([1, 2, 3]),
      });
      expect(downloadTarballArchive).toHaveBeenCalledWith({
        owner: 'o',
        repo: 'r',
        ref: 'head-sha',
      });
    });

    it('상한을 넘으면 본문 없이 TOO_LARGE 와 크기를 돌려준다', async () => {
      const downloadTarballArchive = jest
        .fn()
        .mockResolvedValue({ data: new Uint8Array(4).buffer });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { downloadTarballArchive } },
        }),
      );

      await expect(
        client.downloadTarball({ repo: 'o/r', ref: 'head-sha', maxBytes: 3 }),
      ).resolves.toEqual({ kind: TarballDownloadKind.TOO_LARGE, bytes: 4 });
    });

    it('요청 실패는 GithubException 으로 감싼다', async () => {
      const downloadTarballArchive = jest
        .fn()
        .mockRejectedValue(new Error('boom'));
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { downloadTarballArchive } },
        }),
      );

      await expect(
        client.downloadTarball({ repo: 'o/r', ref: 'head-sha', maxBytes: 3 }),
      ).rejects.toBeInstanceOf(GithubException);
    });
  });

  describe('searchCode', () => {
    it('repo 한정 검색으로 경로만 돌려준다', async () => {
      const code = jest.fn().mockResolvedValue({
        data: { items: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { search: { code } },
        }),
      );

      await expect(
        client.searchCode({ repo: 'o/r', query: 'RULE_VERSION', limit: 10 }),
      ).resolves.toEqual(['src/a.ts', 'src/b.ts']);
      expect(code).toHaveBeenCalledWith({
        q: 'RULE_VERSION repo:o/r',
        per_page: 10,
      });
    });

    // 분당 10회를 넘겨 403 을 맞으면 그 뒤 검색이 더 오래 막힌다 — 넘기기 전에 스스로 멈춘다.
    it('1분 안 11번째 호출은 API 를 치지 않고 거절하고, 창이 지나면 다시 연다', async () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const code = jest.fn().mockResolvedValue({ data: { items: [] } });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { search: { code } },
        }),
      );
      const call = () =>
        client.searchCode({ repo: 'o/r', query: 'x', limit: 1 });

      for (let index = 0; index < 10; index += 1) {
        await call();
      }
      await expect(call()).rejects.toThrow('예산 소진');
      expect(code).toHaveBeenCalledTimes(10);

      now.mockReturnValue(1_000_000 + 60_000);
      await expect(call()).resolves.toEqual([]);
      expect(code).toHaveBeenCalledTimes(11);
      now.mockRestore();
    });
  });

  describe('getPullRequestDiff', () => {
    it('mediaType=diff 로 호출하고 diff 텍스트를 그대로 반환', async () => {
      const get = jest.fn().mockResolvedValue({
        data: 'diff --git a/x b/x\n+hello\n',
      });
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.getPullRequestDiff({
        repo: 'foo/bar',
        number: 1,
      });

      expect(result.diff).toContain('diff --git a/x b/x');
      expect(result.truncated).toBe(false);
      expect(get).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaType: { format: 'diff' },
        }),
      );
    });

    it('maxBytes 초과 시 잘리고 truncated=true', async () => {
      const big = 'x'.repeat(200);
      const get = jest.fn().mockResolvedValue({ data: big });
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.getPullRequestDiff({
        repo: 'foo/bar',
        number: 1,
        maxBytes: 50,
      });

      expect(result.diff).toHaveLength(50);
      expect(result.truncated).toBe(true);
      expect(result.bytes).toBe(200);
    });

    // 판정은 바이트, 절단은 글자로 하던 때는 #1005(56,814 B / 49,462자)가
    // truncated=true 인데 전문이 들어갔다. 판정과 절단이 같은 바이트 기준인지 본다.
    it('한글 diff 는 바이트 기준으로 잘리고, 글자 수가 한도 안이어도 truncated 면 실제로 잘린다', async () => {
      const big = '+한글'.repeat(20); // 20 × 7 B = 140 B, 60자
      const get = jest.fn().mockResolvedValue({ data: big });
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.getPullRequestDiff({
        repo: 'foo/bar',
        number: 1,
        maxBytes: 100, // 글자(60)는 안 넘고 바이트(140)는 넘는다
      });

      expect(result.truncated).toBe(true);
      expect(result.bytes).toBe(140);
      expect(Buffer.byteLength(result.diff, 'utf-8')).toBeLessThanOrEqual(100);
      expect(result.diff.length).toBeLessThan(big.length);
      expect(big.startsWith(result.diff)).toBe(true);
    });

    it('멀티바이트 문자 중간에서 잘려도 끝에 U+FFFD 를 남기지 않는다', async () => {
      const get = jest.fn().mockResolvedValue({ data: 'ab한글' }); // 2 + 3 + 3 = 8 B
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.getPullRequestDiff({
        repo: 'foo/bar',
        number: 1,
        maxBytes: 6, // '한' 뒤 '글' 의 첫 바이트에서 잘린다
      });

      expect(result.diff).toBe('ab한');
      expect(result.truncated).toBe(true);
    });

    it('원본에 있던 U+FFFD 는 경계 직후에서 잘려도 지우지 않는다', async () => {
      const get = jest.fn().mockResolvedValue({ data: 'ab�x' }); // 2 + 3 + 1 = 6 B
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.getPullRequestDiff({
        repo: 'foo/bar',
        number: 1,
        maxBytes: 5,
      });

      expect(result.diff).toBe('ab�');
    });

    it('바이트가 한도와 같으면 자르지 않는다', async () => {
      const get = jest.fn().mockResolvedValue({ data: '한글' }); // 6 B
      const octokit = stubOf<Octokit>({
        rest: { pulls: { get } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.getPullRequestDiff({
        repo: 'foo/bar',
        number: 1,
        maxBytes: 6,
      });

      expect(result).toEqual({
        diff: '한글',
        truncated: false,
        bytes: 6,
        omittedPaths: [],
        secretPaths: [],
        omittedDiff: '',
      });
    });

    describe('리뷰할 필요 없는 파일을 뺀다', () => {
      const section = (path: string): string =>
        `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n+${path}\n`;
      const fetch = async (
        diff: string,
        maxBytes?: number,
      ): Promise<PullRequestDiff> => {
        const get = jest.fn().mockResolvedValue({ data: diff });
        const octokit = stubOf<Octokit>({
          rest: { pulls: { get } },
        });
        return await new OctokitGithubClient(octokit).getPullRequestDiff({
          repo: 'foo/bar',
          number: 1,
          maxBytes,
        });
      };

      it.each([
        'pnpm-lock.yaml',
        'apps/web/package-lock.json',
        'yarn.lock',
        'go.sum',
        'src/__snapshots__/view.spec.ts.snap',
        'public/app.min.js',
        'public/app.js.map',
        'packages/ui/dist/index.js',
      ])('%s 는 빼고 경로를 남긴다', async (path) => {
        const result = await fetch(section('src/a.ts') + section(path));

        expect(result.diff).toBe(section('src/a.ts'));
        expect(result.omittedPaths).toEqual([path]);
        expect(result.bytes).toBe(Buffer.byteLength(section('src/a.ts')));
      });

      it.each([
        'prisma/migrations/1_init/migration.sql',
        'src/i18n/ko.json',
        'src/lockfile.ts',
        'src/distribution.ts',
        'package.json',
      ])('%s 는 리뷰 대상으로 남긴다', async (path) => {
        const result = await fetch(section(path));

        expect(result.diff).toBe(section(path));
        expect(result.omittedPaths).toEqual([]);
      });

      it.each([
        '.env',
        'apps/api/.env.production',
        'certs/server.pem',
        'deploy/id_rsa',
        '.npmrc',
      ])('%s 는 비밀 파일이라 빼고 경로만 따로 남긴다', async (path) => {
        const result = await fetch(section('src/a.ts') + section(path));

        expect(result.diff).toBe(section('src/a.ts'));
        expect(result.secretPaths).toEqual([path]);
        expect(result.omittedPaths).toEqual([]);
        // 원문은 모델로 가지 않지만 비밀값 탐지(risk-map)는 본다.
        expect(result.omittedDiff).toBe(section(path));
      });

      it('.env.example 같은 견본은 리뷰 대상으로 남긴다', async () => {
        const result = await fetch(section('.env.example'));

        expect(result.diff).toBe(section('.env.example'));
        expect(result.secretPaths).toEqual([]);
      });

      it('비밀 파일을 다른 이름으로 옮긴 변경도 뺀다', async () => {
        const diff = `diff --git a/.env b/config/app.ts\nsimilarity index 90%\nrename from .env\nrename to config/app.ts\n@@ -1 +1 @@\n+changed\n`;

        const result = await fetch(diff);

        expect(result.diff).toBe('');
        expect(result.secretPaths).toEqual(['config/app.ts']);
      });

      it.each([
        ['rename', 'x b/.env', 'diff --git a/x b/.env b/src/config.ts'],
        [
          'rename',
          '"\\355\\225\\234 b/.env"',
          'diff --git "a/\\355\\225\\234 b/.env" b/src/config.ts',
        ],
        ['copy', 'x b/.env', 'diff --git a/x b/.env b/src/config.ts'],
      ])(
        '%s 옛 경로 %s 처럼 헤더가 모호해도 확장 헤더 줄로 비밀 파일을 알아본다',
        async (kind, from, header) => {
          const diff = `${header}\nsimilarity index 100%\n${kind} from ${from}\n${kind} to src/config.ts\n`;

          const result = await fetch(diff);

          expect(result.diff).toBe('');
          expect(result.secretPaths).toEqual(['src/config.ts']);
        },
      );

      it('뺀 파일의 원문은 비밀값 탐지용으로 따로 돌려준다', async () => {
        const result = await fetch(
          section('src/a.ts') + section('dist/app.js'),
        );

        expect(result.omittedDiff).toBe(section('dist/app.js'));
      });

      describe('이름이 바뀐 파일', () => {
        const renamed = (from: string, to: string): string =>
          `diff --git a/${from} b/${to}\nsimilarity index 90%\nrename from ${from}\nrename to ${to}\n@@ -1 +1 @@\n+changed\n`;

        it('소스 파일을 dist/ 로 옮긴 변경은 남긴다', async () => {
          const diff = renamed('src/app.js', 'dist/app.js');

          const result = await fetch(diff);

          expect(result.diff).toBe(diff);
          expect(result.omittedPaths).toEqual([]);
        });

        it('옛 경로와 새 경로가 모두 노이즈면 뺀다', async () => {
          const result = await fetch(renamed('dist/old.js', 'dist/new.js'));

          expect(result.diff).toBe('');
          expect(result.omittedPaths).toEqual(['dist/new.js']);
        });
      });

      // 뺀 만큼 동작 코드가 상한 안에 들어와야 이 기능의 의미가 있다.
      it('상한으로 자르기 전에 빼서, 뺀 파일만큼 동작 코드가 더 들어온다', async () => {
        const code = section('src/a.ts') + section('src/b.ts');

        const result = await fetch(
          section('pnpm-lock.yaml') + code,
          Buffer.byteLength(code),
        );

        expect(result.truncated).toBe(false);
        expect(result.diff).toBe(code);
      });
    });

    describe('넘칠 때 테스트 파일을 뒤로 보낸다', () => {
      const section = (path: string): string =>
        `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n+${path}\n`;
      const diff = [
        section('src/a.spec.ts'),
        section('test/e2e.ts'),
        section('src/b.ts'),
        section('src/c.ts'),
      ].join('');
      const fetch = async (maxBytes: number): Promise<PullRequestDiff> => {
        const get = jest.fn().mockResolvedValue({ data: diff });
        const octokit = stubOf<Octokit>({
          rest: { pulls: { get } },
        });
        return await new OctokitGithubClient(octokit).getPullRequestDiff({
          repo: 'foo/bar',
          number: 1,
          maxBytes,
        });
      };

      it('동작 코드가 원래 순서대로 앞에 오고, 테스트가 그 뒤에서 잘린다', async () => {
        const codeBytes = Buffer.byteLength(
          section('src/b.ts') + section('src/c.ts'),
        );

        const result = await fetch(codeBytes);

        expect(result.truncated).toBe(true);
        expect(result.bytes).toBe(Buffer.byteLength(diff));
        expect(result.diff).toBe(section('src/b.ts') + section('src/c.ts'));
      });

      it('테스트 무리 안의 순서도 유지한다', async () => {
        const result = await fetch(Buffer.byteLength(diff) - 1);

        expect(result.diff.indexOf('src/a.spec.ts')).toBeLessThan(
          result.diff.indexOf('test/e2e.ts'),
        );
        expect(result.diff.indexOf('test/e2e.ts')).toBeGreaterThan(
          result.diff.indexOf('src/c.ts'),
        );
      });

      it('비ASCII 경로라 따옴표로 감싼 헤더의 테스트 파일도 뒤로 보낸다', async () => {
        const quoted =
          'diff --git "a/test/\\355\\225\\234.spec.ts" "b/test/\\355\\225\\234.spec.ts"\n+t\n';
        const code = section('src/b.ts');
        const get = jest.fn().mockResolvedValue({ data: quoted + code });
        const octokit = stubOf<Octokit>({
          rest: { pulls: { get } },
        });

        const result = await new OctokitGithubClient(
          octokit,
        ).getPullRequestDiff({
          repo: 'foo/bar',
          number: 1,
          maxBytes: Buffer.byteLength(code),
        });

        expect(result.diff).toBe(code);
      });

      it('안 넘치면 순서를 바꾸지 않는다', async () => {
        const result = await fetch(Buffer.byteLength(diff));

        expect(result).toEqual({
          diff,
          truncated: false,
          bytes: Buffer.byteLength(diff),
          omittedPaths: [],
          secretPaths: [],
          omittedDiff: '',
        });
      });
    });

    it('Octokit 인스턴스가 null 이면 TOKEN_NOT_CONFIGURED 예외', async () => {
      const client = new OctokitGithubClient(null);

      await expect(
        client.getPullRequestDiff({ repo: 'foo/bar', number: 1 }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.TOKEN_NOT_CONFIGURED,
      });
    });
  });

  describe('compareCommits', () => {
    const section = (path: string): string =>
      `diff --git a/${path} b/${path}\n+${path}\n`;
    const diff = section('src/a.spec.ts') + section('src/b.ts');
    const compare = async (
      testFilesLast?: boolean,
    ): Promise<PullRequestDiff> => {
      const compareCommits = jest.fn().mockResolvedValue({ data: diff });
      const octokit = stubOf<Octokit>({
        rest: { repos: { compareCommits } },
      });
      return await new OctokitGithubClient(octokit).compareCommits({
        repo: 'foo/bar',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        maxBytes: Buffer.byteLength(section('src/a.spec.ts')),
        ...(testFilesLast === undefined ? {} : { testFilesLast }),
      });
    };

    // 해소 판정은 지적한 파일만 뽑아 쓴다 — 재배열하면 테스트 파일 카드만 상한 밖으로 밀린다.
    it('기본은 순서를 바꾸지 않고 자른다', async () => {
      expect((await compare()).diff).toBe(section('src/a.spec.ts'));
    });

    it('testFilesLast 면 리뷰 입력과 같이 테스트를 뒤로 보내고 자른다', async () => {
      expect((await compare(true)).diff.startsWith(section('src/b.ts'))).toBe(
        true,
      );
    });

    it('getPullRequestDiff 와 같은 바이트 기준으로 판정·절단한다', async () => {
      const big = '+한글'.repeat(20); // 140 B, 60자
      const compareCommits = jest.fn().mockResolvedValue({ data: big });
      const octokit = stubOf<Octokit>({
        rest: { repos: { compareCommits } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.compareCommits({
        repo: 'foo/bar',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        maxBytes: 100,
      });

      expect(result.truncated).toBe(true);
      expect(result.bytes).toBe(140);
      expect(Buffer.byteLength(result.diff, 'utf-8')).toBeLessThanOrEqual(100);
      expect(result.diff).not.toMatch(/�$/);
      expect(big.startsWith(result.diff)).toBe(true);
    });

    // 이 diff 는 지적 해소 판정 프롬프트로 간다 — 비밀 파일 원문이 실리면 안 된다.
    it('비밀 파일 섹션은 빼고, 노이즈 파일은 hunk 대조용으로 남긴다', async () => {
      const input =
        section('src/a.ts') + section('.env.production') + section('yarn.lock');
      const compareCommits = jest.fn().mockResolvedValue({ data: input });
      const octokit = stubOf<Octokit>({
        rest: { repos: { compareCommits } },
      });

      const result = await new OctokitGithubClient(octokit).compareCommits({
        repo: 'foo/bar',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
      });

      expect(result.diff).toBe(section('src/a.ts') + section('yarn.lock'));
    });

    it('헤더가 모호한 비밀 파일 rename 도 rename 줄로 알아보고 뺀다', async () => {
      const secretRename =
        'diff --git a/x b/.env b/src/config.ts\nsimilarity index 100%\nrename from x b/.env\nrename to src/config.ts\n';
      const compareCommits = jest
        .fn()
        .mockResolvedValue({ data: section('src/a.ts') + secretRename });
      const octokit = stubOf<Octokit>({
        rest: { repos: { compareCommits } },
      });

      const result = await new OctokitGithubClient(octokit).compareCommits({
        repo: 'foo/bar',
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
      });

      expect(result.diff).toBe(section('src/a.ts'));
    });
  });

  describe('listMyAssignedTasks — PR isApproved 판정', () => {
    const prItem = {
      number: 7,
      title: 'test PR',
      html_url: 'https://github.com/foo/bar/pull/7',
      repository_url: 'https://api.github.com/repos/foo/bar',
      updated_at: '2026-05-15T00:00:00Z',
      pull_request: { url: '...' },
      draft: false,
    };

    it('reviewer 모두 APPROVED 면 isApproved=true', async () => {
      const reviews: PullsReview[] = [
        {
          state: 'APPROVED',
          submitted_at: '2026-05-15T01:00:00Z',
          user: { id: 1, login: 'alice' },
        },
      ];
      const paginate = jest.fn().mockResolvedValue(reviews);
      const client = new OctokitGithubClient(
        buildOctokitMock([prItem], paginate),
      );

      const { pullRequests } = await client.listMyAssignedTasks();
      expect(pullRequests[0].isApproved).toBe(true);
    });

    it('어떤 reviewer 가 CHANGES_REQUESTED 면 isApproved=false', async () => {
      const reviews: PullsReview[] = [
        {
          state: 'APPROVED',
          submitted_at: '2026-05-15T01:00:00Z',
          user: { id: 1, login: 'alice' },
        },
        {
          state: 'CHANGES_REQUESTED',
          submitted_at: '2026-05-15T02:00:00Z',
          user: { id: 2, login: 'bob' },
        },
      ];
      const paginate = jest.fn().mockResolvedValue(reviews);
      const client = new OctokitGithubClient(
        buildOctokitMock([prItem], paginate),
      );

      const { pullRequests } = await client.listMyAssignedTasks();
      expect(pullRequests[0].isApproved).toBe(false);
    });

    it('APPROVED → DISMISSED 시퀀스는 isApproved=false (codex/omc P1)', async () => {
      const reviews: PullsReview[] = [
        {
          state: 'APPROVED',
          submitted_at: '2026-05-15T01:00:00Z',
          user: { id: 1, login: 'alice' },
        },
        {
          state: 'DISMISSED',
          submitted_at: '2026-05-15T03:00:00Z',
          user: { id: 1, login: 'alice' },
        },
      ];
      const paginate = jest.fn().mockResolvedValue(reviews);
      const client = new OctokitGithubClient(
        buildOctokitMock([prItem], paginate),
      );

      const { pullRequests } = await client.listMyAssignedTasks();
      expect(pullRequests[0].isApproved).toBe(false);
    });

    it('listReviews 가 throw 하면 isApproved=false 로 fallback (graceful)', async () => {
      const paginate = jest.fn().mockRejectedValue(new Error('scope missing'));
      const client = new OctokitGithubClient(
        buildOctokitMock([prItem], paginate),
      );

      const { pullRequests } = await client.listMyAssignedTasks();
      expect(pullRequests[0].isApproved).toBe(false);
    });
  });

  describe('computeIsApprovedFromReviews — unit', () => {
    const review = (
      state: string,
      submittedAt: string,
      user: { id?: number; login?: string } | null,
    ): PullsReview => ({ state, submitted_at: submittedAt, user });

    it('빈 reviews → false', () => {
      expect(computeIsApprovedFromReviews([])).toBe(false);
    });

    it('COMMENTED 만 있으면 결정적 상태가 없으므로 false', () => {
      expect(
        computeIsApprovedFromReviews([
          review('COMMENTED', '2026-05-15T01:00:00Z', { id: 1 }),
        ]),
      ).toBe(false);
    });

    it('같은 reviewer 의 APPROVED → CHANGES_REQUESTED 시퀀스 → false', () => {
      expect(
        computeIsApprovedFromReviews([
          review('APPROVED', '2026-05-15T01:00:00Z', { id: 1 }),
          review('CHANGES_REQUESTED', '2026-05-15T02:00:00Z', { id: 1 }),
        ]),
      ).toBe(false);
    });

    it('같은 reviewer 의 CHANGES_REQUESTED → APPROVED 시퀀스 → true', () => {
      expect(
        computeIsApprovedFromReviews([
          review('CHANGES_REQUESTED', '2026-05-15T01:00:00Z', { id: 1 }),
          review('APPROVED', '2026-05-15T02:00:00Z', { id: 1 }),
        ]),
      ).toBe(true);
    });

    it('식별 불가 reviewer (user=null) 는 reduction 에서 제외 (omc P1)', () => {
      // user=null reviewer 의 CHANGES_REQUESTED 가 다른 reviewer 의 APPROVED 를 덮으면 안 됨
      expect(
        computeIsApprovedFromReviews([
          review('APPROVED', '2026-05-15T01:00:00Z', { id: 1, login: 'alice' }),
          review('CHANGES_REQUESTED', '2026-05-15T02:00:00Z', null),
        ]),
      ).toBe(true);
    });
  });

  describe('isRepositoryPublic — 블로그 초안 익명화 계약 선택', () => {
    const clientWith = (get: jest.Mock): OctokitGithubClient =>
      new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { get } },
        }),
      );

    it('visibility=public 만 공개로 본다', async () => {
      const get = jest
        .fn()
        .mockResolvedValue({ data: { private: false, visibility: 'public' } });

      await expect(clientWith(get).isRepositoryPublic('foo/bar')).resolves.toBe(
        true,
      );
      expect(get).toHaveBeenCalledWith({ owner: 'foo', repo: 'bar' });
    });

    it.each([
      ['internal', { private: false, visibility: 'internal' }],
      ['visibility 없음', { private: false }],
    ])('%s 는 비공개로 떨어진다 (fail-closed)', async (_label, data) => {
      const get = jest.fn().mockResolvedValue({ data });

      await expect(clientWith(get).isRepositoryPublic('foo/bar')).resolves.toBe(
        false,
      );
    });

    it('private=true 는 비공개', async () => {
      const get = jest.fn().mockResolvedValue({ data: { private: true } });

      await expect(clientWith(get).isRepositoryPublic('foo/bar')).resolves.toBe(
        false,
      );
    });

    it('조회 실패는 REQUEST_FAILED 로 감싼다 — 호출부가 회사 계약으로 떨어진다', async () => {
      const get = jest.fn().mockRejectedValue(new Error('Not Found'));

      await expect(
        clientWith(get).isRepositoryPublic('foo/bar'),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.REQUEST_FAILED,
      });
    });
  });

  describe('listRepoLabels — issues.opened 자동 라벨링 vocab 회복', () => {
    it('paginate 결과를 RepoLabel[] 로 정규화 (description 누락은 null)', async () => {
      const paginate = jest
        .fn()
        .mockResolvedValue([
          { name: 'bug', description: '버그 보고서' },
          { name: 'docs', description: null },
          { name: 'wontfix' },
        ]);
      const octokit = stubOf<Octokit>({
        rest: { issues: { listLabelsForRepo: jest.fn() } },
        paginate,
      });
      const client = new OctokitGithubClient(octokit);

      const labels = await client.listRepoLabels('foo/bar');

      expect(labels).toEqual([
        { name: 'bug', description: '버그 보고서' },
        { name: 'docs', description: null },
        { name: 'wontfix', description: null },
      ]);
      expect(paginate).toHaveBeenCalledWith(
        stubOf<{
          rest: { issues: { listLabelsForRepo: unknown } };
        }>(octokit).rest.issues.listLabelsForRepo,
        expect.objectContaining({ owner: 'foo', repo: 'bar', per_page: 100 }),
      );
    });

    it('paginate throw 시 REQUEST_FAILED 로 감싼다', async () => {
      const octokit = stubOf<Octokit>({
        rest: { issues: { listLabelsForRepo: jest.fn() } },
        paginate: jest.fn().mockRejectedValue(new Error('rate limited')),
      });
      const client = new OctokitGithubClient(octokit);

      await expect(client.listRepoLabels('foo/bar')).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.REQUEST_FAILED,
      });
    });

    it('Octokit null → TOKEN_NOT_CONFIGURED', async () => {
      const client = new OctokitGithubClient(null);
      await expect(client.listRepoLabels('foo/bar')).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.TOKEN_NOT_CONFIGURED,
      });
    });
  });

  describe('listAuthorMergedPullRequestsSince — state/updatedAt 필드 확장', () => {
    it('머지 PR 에 state="merged" + updatedAt + mergedAt 채움', async () => {
      const search = jest.fn().mockResolvedValue({
        data: {
          items: [
            {
              number: 10,
              repository_url: 'https://api.github.com/repos/foo/bar',
            },
          ],
        },
      });
      const prGet = jest.fn().mockResolvedValue({
        data: {
          title: 'feat: something',
          body: 'body',
          html_url: 'https://github.com/foo/bar/pull/10',
          merged_at: '2026-06-01T10:00:00Z',
          updated_at: '2026-06-01T11:00:00Z',
          additions: 5,
          deletions: 2,
          changed_files: 1,
        },
      });
      const octokit = stubOf<Octokit>({
        rest: {
          search: { issuesAndPullRequests: search },
          pulls: { get: prGet },
        },
      });
      const client = new OctokitGithubClient(octokit);

      const results = await client.listAuthorMergedPullRequestsSince({
        repo: 'foo/bar',
        author: 'JSL107',
        sinceIsoDate: '2026-05-01',
        limit: 10,
      });

      expect(results).toHaveLength(1);
      expect(results[0].state).toBe('merged');
      expect(results[0].mergedAt).toBe('2026-06-01T10:00:00Z');
      expect(results[0].updatedAt).toBe('2026-06-01T11:00:00Z');
    });

    it('untilIsoDate 지정 시 merged 기간 범위 쿼리를 사용한다', async () => {
      const search = jest.fn().mockResolvedValue({ data: { items: [] } });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: {
            search: { issuesAndPullRequests: search },
            pulls: { get: jest.fn() },
          },
        }),
      );

      await client.listAuthorMergedPullRequestsSince({
        repo: 'foo/bar',
        author: 'JSL107',
        sinceIsoDate: '2026-08-10T15:00:00.000Z',
        untilIsoDate: '2026-08-11T15:00:00.000Z',
        limit: 10,
      });

      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'repo:foo/bar is:pr is:merged author:JSL107 merged:2026-08-10T15:00:00.000Z..2026-08-11T15:00:00.000Z',
        }),
      );
    });

    it('untilIsoDate 미지정 시 기존 merged 하한 쿼리를 유지한다', async () => {
      const search = jest.fn().mockResolvedValue({ data: { items: [] } });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: {
            search: { issuesAndPullRequests: search },
            pulls: { get: jest.fn() },
          },
        }),
      );

      await client.listAuthorMergedPullRequestsSince({
        repo: 'foo/bar',
        author: 'JSL107',
        sinceIsoDate: '2026-08-10T15:00:00.000Z',
        limit: 10,
      });

      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'repo:foo/bar is:pr is:merged author:JSL107 merged:>=2026-08-10T15:00:00.000Z',
        }),
      );
    });

    it('throwOnDetailFailure=true 이고 상세 조회가 실패하면 실패/전체 건수와 함께 예외를 던진다', async () => {
      const search = jest.fn().mockResolvedValue({
        data: {
          items: [
            {
              number: 10,
              repository_url: 'https://api.github.com/repos/foo/bar',
            },
            {
              number: 11,
              repository_url: 'https://api.github.com/repos/foo/bar',
            },
          ],
        },
      });
      const prGet = jest
        .fn()
        .mockRejectedValueOnce(new Error('rate limited'))
        .mockResolvedValueOnce({
          data: {
            title: 'success',
            body: '',
            html_url: 'https://github.com/foo/bar/pull/11',
            merged_at: '2026-08-11T04:00:00Z',
            updated_at: '2026-08-11T04:00:00Z',
            additions: 1,
            deletions: 0,
            changed_files: 1,
          },
        });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: {
            search: { issuesAndPullRequests: search },
            pulls: { get: prGet },
          },
        }),
      );

      await expect(
        client.listAuthorMergedPullRequestsSince({
          repo: 'foo/bar',
          author: 'JSL107',
          sinceIsoDate: '2026-08-10T15:00:00.000Z',
          limit: 10,
          throwOnDetailFailure: true,
        }),
      ).rejects.toThrow('머지 PR 상세 조회 1/2건 실패');
    });

    it('throwOnDetailFailure 미지정이면 상세 조회 실패분만 제외하고 정상 반환한다', async () => {
      const search = jest.fn().mockResolvedValue({
        data: {
          items: [
            {
              number: 10,
              repository_url: 'https://api.github.com/repos/foo/bar',
            },
            {
              number: 11,
              repository_url: 'https://api.github.com/repos/foo/bar',
            },
          ],
        },
      });
      const prGet = jest
        .fn()
        .mockRejectedValueOnce(new Error('rate limited'))
        .mockResolvedValueOnce({
          data: {
            title: 'success',
            body: '',
            html_url: 'https://github.com/foo/bar/pull/11',
            merged_at: '2026-08-11T04:00:00Z',
            updated_at: '2026-08-11T04:00:00Z',
            additions: 1,
            deletions: 0,
            changed_files: 1,
          },
        });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: {
            search: { issuesAndPullRequests: search },
            pulls: { get: prGet },
          },
        }),
      );

      const results = await client.listAuthorMergedPullRequestsSince({
        repo: 'foo/bar',
        author: 'JSL107',
        sinceIsoDate: '2026-08-10T15:00:00.000Z',
        limit: 10,
      });

      expect(results).toHaveLength(1);
      expect(results[0].number).toBe(11);
    });
  });

  describe('listOpenPullRequestRefs — 식별자만 받는 열린 PR 조회', () => {
    const buildOctokit = (
      items: Array<{
        number: number;
        repository_url: string;
        updated_at: string;
        draft?: boolean;
      }>,
    ): { octokit: Octokit; search: jest.Mock; prGet: jest.Mock } => {
      const search = jest.fn().mockResolvedValue({ data: { items } });
      const prGet = jest.fn();
      const octokit = stubOf<Octokit>({
        rest: {
          search: { issuesAndPullRequests: search },
          pulls: { get: prGet },
        },
      });
      return { octokit, search, prGet };
    };

    const searchedQueries = (search: jest.Mock): string[] =>
      (search.mock.calls as Array<[{ q: string }]>).map((call) => call[0].q);

    const item = (
      repo: string,
      number: number,
      updatedAt: string,
      draft?: boolean,
    ) => ({
      number,
      repository_url: `https://api.github.com/repos/${repo}`,
      updated_at: updatedAt,
      ...(draft === undefined ? {} : { draft }),
    });

    it('레포를 한 쿼리에 묶어 검색 1회로 끝내고 PR 상세는 치지 않는다', async () => {
      // 검색을 sort=updated&order=desc 로 요청하므로 GitHub 이 이미 정렬해 준다 —
      // mock 도 그 순서로 둔다(정렬된 척하는 mock 은 거짓 초록불을 만든다).
      const { octokit, search, prGet } = buildOctokit([
        item('org/b', 2, '2026-09-02T00:00:00Z'),
        item('org/a', 1, '2026-09-01T00:00:00Z'),
      ]);
      const client = new OctokitGithubClient(octokit);

      const refs = await client.listOpenPullRequestRefs({
        repos: ['org/a', 'org/b'],
        author: 'JSL107',
        sinceIsoDate: '2026-08-31',
        limit: 50,
      });

      expect(search).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenCalledWith({
        q: 'repo:org/a repo:org/b is:pr is:open author:JSL107 updated:>=2026-08-31',
        per_page: 50,
        sort: 'updated',
        order: 'desc',
      });
      // 상세 조회가 스윕 GitHub 호출량의 대부분이었다 — 한 건도 치지 않아야 한다.
      expect(prGet).not.toHaveBeenCalled();
      expect(refs).toEqual([
        {
          repo: 'org/b',
          number: 2,
          updatedAt: '2026-09-02T00:00:00Z',
          isDraft: false,
        },
        {
          repo: 'org/a',
          number: 1,
          updatedAt: '2026-09-01T00:00:00Z',
          isDraft: false,
        },
      ]);
    });

    // 이 조회가 `draft:false` 로 draft 를 걸러내던 동안 draft PR 은 리뷰를 한 번도 못 받았다.
    // 쿼리에서 그 조건이 사라졌는지, 그리고 draft 여부가 호출자까지 실려 가는지 함께 본다 —
    // 값이 유실되면 스윕이 ready 전환을 알아보지 못해 미완성 리뷰 한 번으로 끝난다.
    it('draft PR 도 후보에 넣고 draft 여부를 그대로 실어 보낸다', async () => {
      const { octokit, search } = buildOctokit([
        item('org/a', 3, '2026-09-03T00:00:00Z', true),
        item('org/a', 4, '2026-09-02T00:00:00Z', false),
      ]);
      const client = new OctokitGithubClient(octokit);

      const refs = await client.listOpenPullRequestRefs({
        repos: ['org/a'],
        author: 'JSL107',
        sinceIsoDate: '2026-08-31',
        limit: 50,
      });

      const [query] = searchedQueries(search);
      expect(query).not.toContain('draft:false');
      expect(refs.map((ref) => ref.isDraft)).toEqual([true, false]);
    });

    // GitHub 검색 응답의 draft 는 optional 이다. 누락을 draft 로 접으면 ready 전환 재리뷰가
    // 한 번 더 돌아 이미 리뷰가 끝난 PR 에 코멘트가 두 벌 달린다.
    it('작성자를 주지 않으면 author 조건 없이 검색한다', async () => {
      const { octokit, search } = buildOctokit([]);
      const client = new OctokitGithubClient(octokit);

      await client.listOpenPullRequestRefs({
        repos: ['org/a'],
        sinceIsoDate: '2026-08-31',
        limit: 50,
      });

      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({
          q: 'repo:org/a is:pr is:open updated:>=2026-08-31',
        }),
      );
    });

    it('draft 필드가 없는 응답은 ready 로 본다', async () => {
      const { octokit } = buildOctokit([
        item('org/a', 5, '2026-09-03T00:00:00Z'),
      ]);
      const client = new OctokitGithubClient(octokit);

      const refs = await client.listOpenPullRequestRefs({
        repos: ['org/a'],
        author: 'JSL107',
        sinceIsoDate: '2026-08-31',
        limit: 50,
      });

      expect(refs[0].isDraft).toBe(false);
    });

    // 레포가 늘어도 호출 수가 따라 늘면 이번 수정의 의미가 없다.
    it('레포가 많아도 검색은 한 번이고 어느 레포도 빠뜨리지 않는다', async () => {
      const repos = Array.from(
        { length: 12 },
        (_, index) => `acme-corp/acme-repo-${index}`,
      );
      const { octokit, search, prGet } = buildOctokit([]);
      const client = new OctokitGithubClient(octokit);

      await client.listOpenPullRequestRefs({
        repos,
        author: 'JSL107',
        sinceIsoDate: '2026-08-31',
        limit: 50,
      });

      expect(search).toHaveBeenCalledTimes(1);
      expect(prGet).not.toHaveBeenCalled();
      const [query] = searchedQueries(search);
      const queried = [...query.matchAll(/repo:(\S+)/g)].map(
        (match) => match[1],
      );
      expect(queried).toEqual(repos);
    });

    it('레포 목록이 비면 검색 자체를 하지 않는다', async () => {
      const { octokit, search } = buildOctokit([]);
      const client = new OctokitGithubClient(octokit);

      const refs = await client.listOpenPullRequestRefs({
        repos: [],
        author: 'JSL107',
        sinceIsoDate: '2026-08-31',
        limit: 50,
      });

      expect(search).not.toHaveBeenCalled();
      expect(refs).toEqual([]);
    });
  });

  describe('listAuthorOpenPullRequests — open PR 조회', () => {
    const buildOpenOctokit = ({
      searchItems,
      prData,
    }: {
      searchItems: Array<{ number: number; repository_url: string }>;
      prData: Record<string, unknown>;
    }): { octokit: Octokit; search: jest.Mock; prGet: jest.Mock } => {
      const search = jest.fn().mockResolvedValue({
        data: { items: searchItems },
      });
      const prGet = jest.fn().mockResolvedValue({ data: prData });
      const octokit = stubOf<Octokit>({
        rest: {
          search: { issuesAndPullRequests: search },
          pulls: { get: prGet },
        },
      });
      return { octokit, search, prGet };
    };

    it('is:open author: 쿼리로 검색하고 state="open" + mergedAt=null + updatedAt 채움', async () => {
      const { octokit, search } = buildOpenOctokit({
        searchItems: [
          {
            number: 42,
            repository_url: 'https://api.github.com/repos/foo/bar',
          },
        ],
        prData: {
          title: 'feat: wip',
          body: 'WIP body',
          html_url: 'https://github.com/foo/bar/pull/42',
          merged_at: null,
          updated_at: '2026-06-08T09:00:00Z',
          additions: 30,
          deletions: 5,
          changed_files: 3,
        },
      });
      const client = new OctokitGithubClient(octokit);

      const results = await client.listAuthorOpenPullRequests({
        repo: 'foo/bar',
        author: 'JSL107',
        sinceIsoDate: '2026-06-01',
        limit: 10,
      });

      expect(results).toHaveLength(1);
      expect(results[0].state).toBe('open');
      expect(results[0].mergedAt).toBeNull();
      expect(results[0].updatedAt).toBe('2026-06-08T09:00:00Z');
      expect(results[0].number).toBe(42);
      expect(results[0].title).toBe('feat: wip');
      // search 쿼리에 is:open + draft:false 포함 확인 (draft 노이즈 제외)
      const queryArg = search.mock.calls[0][0].q as string;
      expect(queryArg).toContain('is:open');
      expect(queryArg).toContain('draft:false');
      expect(queryArg).toContain('author:JSL107');
    });

    it('repo=null 이면 repo: 한정 없이 author 전체 검색', async () => {
      const { octokit, search } = buildOpenOctokit({
        searchItems: [
          {
            number: 7,
            repository_url: 'https://api.github.com/repos/other/repo',
          },
        ],
        prData: {
          title: 'fix: something',
          body: '',
          html_url: 'https://github.com/other/repo/pull/7',
          merged_at: null,
          updated_at: '2026-06-07T00:00:00Z',
          additions: 1,
          deletions: 0,
          changed_files: 1,
        },
      });
      const client = new OctokitGithubClient(octokit);

      await client.listAuthorOpenPullRequests({
        repo: null,
        author: 'JSL107',
        sinceIsoDate: '2026-06-01',
        limit: 10,
      });

      const queryArg = search.mock.calls[0][0].q as string;
      expect(queryArg).not.toContain('repo:');
    });

    it('수집 옵션은 draft를 포함하고 생성 시각·브랜치명을 돌려준다', async () => {
      const { octokit, search } = buildOpenOctokit({
        searchItems: [
          { number: 4, repository_url: 'https://api.github.com/repos/foo/bar' },
        ],
        prData: {
          title: '작업',
          body: '',
          html_url: 'https://github.com/foo/bar/pull/4',
          merged_at: null,
          updated_at: '2026-11-04T00:00:00Z',
          created_at: '2026-11-03T00:00:00Z',
          head: { ref: 'feat/payment' },
          additions: 1,
          deletions: 0,
          changed_files: 1,
        },
      });
      const result = await new OctokitGithubClient(
        octokit,
      ).listAuthorOpenPullRequests({
        repo: null,
        author: 'JSL107',
        sinceIsoDate: '2026-11-01',
        limit: 100,
        includeDraft: true,
        throwOnDetailFailure: true,
      });
      expect(search.mock.calls[0][0].q).not.toContain('draft:false');
      expect(result[0]).toMatchObject({
        createdAt: '2026-11-03T00:00:00Z',
        headRef: 'feat/payment',
      });
    });

    it('수집 옵션에서 PR 상세 한 건이 실패하면 부분 목록 대신 예외를 던진다', async () => {
      const { octokit, prGet } = buildOpenOctokit({
        searchItems: [
          { number: 4, repository_url: 'https://api.github.com/repos/foo/bar' },
        ],
        prData: {},
      });
      prGet.mockRejectedValue(new Error('rate limited'));
      await expect(
        new OctokitGithubClient(octokit).listAuthorOpenPullRequests({
          repo: null,
          author: 'JSL107',
          sinceIsoDate: '2026-11-01',
          limit: 100,
          throwOnDetailFailure: true,
        }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.REQUEST_FAILED,
      });
    });

    it('search 실패 시 REQUEST_FAILED 예외', async () => {
      const search = jest.fn().mockRejectedValue(new Error('network error'));
      const octokit = stubOf<Octokit>({
        rest: {
          search: { issuesAndPullRequests: search },
          pulls: { get: jest.fn() },
        },
      });
      const client = new OctokitGithubClient(octokit);

      await expect(
        client.listAuthorOpenPullRequests({
          repo: 'foo/bar',
          author: 'JSL107',
          sinceIsoDate: '2026-06-01',
          limit: 10,
        }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.REQUEST_FAILED,
      });
    });

    it('Octokit null 이면 TOKEN_NOT_CONFIGURED', async () => {
      const client = new OctokitGithubClient(null);

      await expect(
        client.listAuthorOpenPullRequests({
          repo: 'foo/bar',
          author: 'JSL107',
          sinceIsoDate: '2026-06-01',
          limit: 10,
        }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.TOKEN_NOT_CONFIGURED,
      });
    });

    it('검색 후 머지된 PR(merged_at 존재)은 결과에서 skip (race 중복 방지)', async () => {
      const { octokit } = buildOpenOctokit({
        searchItems: [
          {
            number: 42,
            repository_url: 'https://api.github.com/repos/foo/bar',
          },
        ],
        prData: {
          title: 'feat: just merged between search and get',
          body: '',
          html_url: 'https://github.com/foo/bar/pull/42',
          merged_at: '2026-06-09T00:00:00Z', // is:open 검색 후 상세 조회 사이 머지됨
          updated_at: '2026-06-09T00:00:00Z',
          additions: 1,
          deletions: 0,
          changed_files: 1,
        },
      });
      const client = new OctokitGithubClient(octokit);

      const results = await client.listAuthorOpenPullRequests({
        repo: 'foo/bar',
        author: 'JSL107',
        sinceIsoDate: '2026-06-01',
        limit: 10,
      });

      // merged_at 이 채워지면 merged 결과셋과 중복되므로 open 결과에서 제외.
      expect(results).toHaveLength(0);
    });
  });

  describe('fetchPullRequestEngagement', () => {
    it('clean + 내 승인 리뷰 → isApproved=true, mergeableState=clean', async () => {
      const octokit = {
        rest: {
          users: {
            getAuthenticated: jest
              .fn()
              .mockResolvedValue({ data: { login: 'me' } }),
          },
          pulls: {
            get: jest.fn().mockResolvedValue({
              data: {
                user: { login: 'author' },
                requested_reviewers: [],
                draft: false,
                mergeable_state: 'clean',
              },
            }),
            listReviews: jest.fn(),
          },
          issues: { listComments: jest.fn().mockResolvedValue({ data: [] }) },
        },
        paginate: jest.fn().mockResolvedValue([
          {
            state: 'APPROVED',
            submitted_at: '2026-06-30T00:00:00Z',
            user: { id: 1, login: 'me' },
          },
        ]),
      };
      const client = new OctokitGithubClient(stubOf<Octokit>(octokit));
      const [s] = await client.fetchPullRequestEngagement([
        {
          number: 1,
          title: 't',
          repo: 'o/r',
          url: 'u',
          draft: false,
          updatedAt: '',
          requestedReviewers: [],
          isApproved: false,
        },
      ]);
      expect(s.isApproved).toBe(true);
      expect(s.mergeableState).toBe('clean');
      expect(s.iAmAuthor).toBe(false);
    });

    it('pulls.get 실패 → 중립 신호(unknown, flag false)로 graceful', async () => {
      const octokit = {
        rest: {
          users: {
            getAuthenticated: jest
              .fn()
              .mockResolvedValue({ data: { login: 'me' } }),
          },
          pulls: {
            get: jest.fn().mockRejectedValue(new Error('boom')),
            listReviews: jest.fn(),
          },
          issues: { listComments: jest.fn() },
        },
        paginate: jest.fn().mockResolvedValue([]),
      };
      const client = new OctokitGithubClient(stubOf<Octokit>(octokit));
      const [s] = await client.fetchPullRequestEngagement([
        {
          number: 1,
          title: 't',
          repo: 'o/r',
          url: 'u',
          draft: false,
          updatedAt: '',
          requestedReviewers: [],
          isApproved: false,
        },
      ]);
      expect(s.mergeableState).toBe('unknown');
      expect(s.isApproved).toBe(false);
      expect(s.iActedRecently).toBe(false);
    });
  });

  describe('addLabelsToIssue — issues.opened 자동 라벨링 apply', () => {
    it('labels 비어 있으면 호출 자체 skip (network noop)', async () => {
      const addLabels = jest.fn();
      const octokit = stubOf<Octokit>({
        rest: { issues: { addLabels } },
        paginate: jest.fn(),
      });
      const client = new OctokitGithubClient(octokit);

      await client.addLabelsToIssue({
        repo: 'foo/bar',
        issueNumber: 42,
        labels: [],
      });
      expect(addLabels).not.toHaveBeenCalled();
    });

    it('labels 가 있으면 owner/repo/issue_number/labels 전달', async () => {
      const addLabels = jest.fn().mockResolvedValue(undefined);
      const octokit = stubOf<Octokit>({
        rest: { issues: { addLabels } },
        paginate: jest.fn(),
      });
      const client = new OctokitGithubClient(octokit);

      await client.addLabelsToIssue({
        repo: 'foo/bar',
        issueNumber: 42,
        labels: ['bug', 'docs'],
      });
      expect(addLabels).toHaveBeenCalledWith({
        owner: 'foo',
        repo: 'bar',
        issue_number: 42,
        labels: ['bug', 'docs'],
      });
    });

    it('addLabels throw 시 REQUEST_FAILED 로 감싼다', async () => {
      const addLabels = jest.fn().mockRejectedValue(
        new GithubException({
          code: GithubErrorCode.REQUEST_FAILED,
          message: 'forbidden',
        }),
      );
      const octokit = stubOf<Octokit>({
        rest: { issues: { addLabels } },
        paginate: jest.fn(),
      });
      const client = new OctokitGithubClient(octokit);

      await expect(
        client.addLabelsToIssue({
          repo: 'foo/bar',
          issueNumber: 42,
          labels: ['bug'],
        }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.REQUEST_FAILED,
      });
    });
  });

  describe('createReviewComment', () => {
    it('line 이 있으면 줄 단위로 게시하고 id·nodeId 를 반환한다', async () => {
      const createReviewComment = jest.fn().mockResolvedValue({
        data: { id: 555, node_id: 'PRRC_abc' },
      });
      const octokit = stubOf<Octokit>({
        rest: { pulls: { createReviewComment } },
      });
      const client = new OctokitGithubClient(octokit);

      const result = await client.createReviewComment({
        repo: 'JSL107/personal_agents',
        pullNumber: 180,
        commitSha: 'abc1234',
        filePath: 'src/foo.service.ts',
        line: 42,
        body: '트랜잭션 밖에서 저장한다',
      });

      expect(createReviewComment).toHaveBeenCalledWith({
        owner: 'JSL107',
        repo: 'personal_agents',
        pull_number: 180,
        commit_id: 'abc1234',
        path: 'src/foo.service.ts',
        body: '트랜잭션 밖에서 저장한다',
        line: 42,
        side: 'RIGHT',
      });
      expect(result).toEqual({ commentId: '555', nodeId: 'PRRC_abc' });
    });

    it('line 이 null 이면 파일 단위(subject_type=file)로 게시한다', async () => {
      const createReviewComment = jest.fn().mockResolvedValue({
        data: { id: 556, node_id: 'PRRC_def' },
      });
      const octokit = stubOf<Octokit>({
        rest: { pulls: { createReviewComment } },
      });
      const client = new OctokitGithubClient(octokit);

      await client.createReviewComment({
        repo: 'JSL107/personal_agents',
        pullNumber: 180,
        commitSha: 'abc1234',
        filePath: 'src/foo.service.ts',
        line: null,
        body: '본문',
      });

      expect(createReviewComment).toHaveBeenCalledWith({
        owner: 'JSL107',
        repo: 'personal_agents',
        pull_number: 180,
        commit_id: 'abc1234',
        path: 'src/foo.service.ts',
        body: '본문',
        subject_type: 'file',
      });
    });

    it('API 실패는 GithubException 으로 감싼다', async () => {
      const createReviewComment = jest
        .fn()
        .mockRejectedValue(new Error('422 Unprocessable Entity'));
      const octokit = stubOf<Octokit>({
        rest: { pulls: { createReviewComment } },
      });
      const client = new OctokitGithubClient(octokit);

      await expect(
        client.createReviewComment({
          repo: 'JSL107/personal_agents',
          pullNumber: 180,
          commitSha: 'abc1234',
          filePath: 'src/foo.service.ts',
          line: 42,
          body: '본문',
        }),
      ).rejects.toThrow('인라인 리뷰 코멘트 게시 실패');
    });

    it('Octokit 이 없으면 TOKEN_NOT_CONFIGURED 예외', async () => {
      const client = new OctokitGithubClient(null);

      await expect(
        client.createReviewComment({
          repo: 'JSL107/personal_agents',
          pullNumber: 180,
          commitSha: 'abc1234',
          filePath: 'src/foo.service.ts',
          line: 42,
          body: '본문',
        }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.TOKEN_NOT_CONFIGURED,
      });
    });
  });

  describe('listReviewThreads', () => {
    it('GraphQL 스레드·코멘트·리액션을 포트 타입으로 매핑한다', async () => {
      const graphql = jest.fn().mockResolvedValue({
        repository: {
          pullRequest: {
            author: { login: 'pr-author' },
            state: 'OPEN',
            merged: false,
            reviewThreads: {
              nodes: [
                {
                  id: 'PRRT_thread',
                  isResolved: false,
                  comments: {
                    nodes: [
                      {
                        databaseId: 555,
                        body: '리뷰 본문',
                        createdAt: '2026-07-31T00:00:00Z',
                        author: { login: 'idaeri-bot' },
                        reactions: {
                          nodes: [
                            {
                              content: 'THUMBS_UP',
                              createdAt: '2026-07-31T01:00:00Z',
                              user: { login: 'owner' },
                            },
                          ],
                          pageInfo: { hasNextPage: false },
                        },
                      },
                    ],
                    pageInfo: { hasNextPage: false },
                  },
                },
              ],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          graphql,
        }),
      );

      const result = await client.listReviewThreads({
        repo: 'JSL107/personal_agents',
        number: 180,
      });

      expect(graphql).toHaveBeenCalledWith(
        expect.stringContaining(
          'pullRequest(number:$number) {\n        author { login }',
        ),
        { owner: 'JSL107', name: 'personal_agents', number: 180 },
      );
      expect(result).toEqual({
        pullRequestAuthorLogin: 'pr-author',
        pullRequestState: 'OPEN',
        truncated: false,
        threads: [
          {
            threadId: 'PRRT_thread',
            isResolved: false,
            comments: [
              {
                databaseId: 555,
                authorLogin: 'idaeri-bot',
                body: '리뷰 본문',
                createdAt: '2026-07-31T00:00:00Z',
                reactions: [
                  {
                    content: 'THUMBS_UP',
                    userLogin: 'owner',
                    createdAt: '2026-07-31T01:00:00Z',
                  },
                ],
              },
            ],
          },
        ],
      });
    });

    it('merged=true면 GraphQL state보다 MERGED를 우선한다', async () => {
      const graphql = jest.fn().mockResolvedValue({
        repository: {
          pullRequest: {
            author: { login: 'pr-author' },
            state: 'CLOSED',
            merged: true,
            reviewThreads: {
              nodes: [],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          graphql,
        }),
      );

      const result = await client.listReviewThreads({
        repo: 'foo/bar',
        number: 1,
      });

      expect(result.pullRequestState).toBe('MERGED');
    });

    it('삭제된 PR 작성자는 null로 보존한다', async () => {
      const graphql = jest.fn().mockResolvedValue({
        repository: {
          pullRequest: {
            author: null,
            state: 'OPEN',
            merged: false,
            reviewThreads: {
              nodes: [],
              pageInfo: { hasNextPage: false },
            },
          },
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          graphql,
        }),
      );

      const result = await client.listReviewThreads({
        repo: 'foo/bar',
        number: 1,
      });

      expect(result.pullRequestAuthorLogin).toBeNull();
    });

    it.each(['threads', 'comments', 'reactions'] as const)(
      '%s pagination이 남아 있으면 truncated=true를 반환한다',
      async (truncatedLevel) => {
        const graphql = jest.fn().mockResolvedValue({
          repository: {
            pullRequest: {
              author: { login: 'pr-author' },
              state: 'OPEN',
              merged: false,
              reviewThreads: {
                nodes: [
                  {
                    id: 'PRRT_thread',
                    isResolved: false,
                    comments: {
                      nodes: [
                        {
                          databaseId: 555,
                          body: '리뷰 본문',
                          createdAt: '2026-07-31T00:00:00Z',
                          author: { login: 'idaeri-bot' },
                          reactions: {
                            nodes: [],
                            pageInfo: {
                              hasNextPage: truncatedLevel === 'reactions',
                            },
                          },
                        },
                      ],
                      pageInfo: {
                        hasNextPage: truncatedLevel === 'comments',
                      },
                    },
                  },
                ],
                pageInfo: {
                  hasNextPage: truncatedLevel === 'threads',
                },
              },
            },
          },
        });
        const client = new OctokitGithubClient(
          stubOf<Octokit>({
            graphql,
          }),
        );

        const result = await client.listReviewThreads({
          repo: 'foo/bar',
          number: 1,
        });

        expect(result.truncated).toBe(true);
      },
    );
  });

  describe('resolveReviewThread', () => {
    it('GraphQL mutation에 PRRT thread id를 전달한다', async () => {
      const graphql = jest.fn().mockResolvedValue({
        resolveReviewThread: { thread: { id: 'PRRT_thread' } },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          graphql,
        }),
      );

      await client.resolveReviewThread('PRRT_thread');

      expect(graphql).toHaveBeenCalledWith(
        expect.stringContaining('resolveReviewThread'),
        { threadId: 'PRRT_thread' },
      );
    });
  });

  describe('blog file publish', () => {
    it('commitFileToBranch — UTF-8 본문을 base64로 단 한 번 createOrUpdateFileContents 호출한다', async () => {
      const createOrUpdateFileContents = jest.fn().mockResolvedValue({
        data: {
          commit: { sha: 'commit-sha' },
          content: {
            html_url:
              'https://github.com/JSL107/JSL107.github.io/blob/main/src/content/posts/hello.md',
          },
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { createOrUpdateFileContents } },
        }),
      );

      const result = await stubOf<{
        commitFileToBranch: (input: {
          repo: string;
          branch: string;
          path: string;
          content: string;
          commitMessage: string;
        }) => Promise<{ commitSha: string; fileUrl: string }>;
      }>(client).commitFileToBranch({
        repo: 'JSL107/JSL107.github.io',
        branch: 'main',
        path: 'src/content/posts/hello.md',
        content: '한글 본문',
        commitMessage: 'feat(blog): hello',
      });

      expect(createOrUpdateFileContents).toHaveBeenCalledTimes(1);
      expect(createOrUpdateFileContents).toHaveBeenCalledWith({
        owner: 'JSL107',
        repo: 'JSL107.github.io',
        branch: 'main',
        path: 'src/content/posts/hello.md',
        message: 'feat(blog): hello',
        content: Buffer.from('한글 본문', 'utf-8').toString('base64'),
      });
      expect(result).toEqual({
        commitSha: 'commit-sha',
        fileUrl:
          'https://github.com/JSL107/JSL107.github.io/blob/main/src/content/posts/hello.md',
      });
    });

    it('commitFileToBranch — sha 없이 생긴 422 충돌은 이미 발행된 경로로 안내한다', async () => {
      const createOrUpdateFileContents = jest.fn().mockRejectedValue({
        status: 422,
        message: 'Invalid request. "sha" wasn\'t supplied.',
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { createOrUpdateFileContents } },
        }),
      );

      await expect(
        stubOf<{
          commitFileToBranch: (input: {
            repo: string;
            branch: string;
            path: string;
            content: string;
            commitMessage: string;
          }) => Promise<unknown>;
        }>(client).commitFileToBranch({
          repo: 'JSL107/JSL107.github.io',
          branch: 'main',
          path: 'src/content/posts/hello.md',
          content: '본문',
          commitMessage: 'feat(blog): hello',
        }),
      ).rejects.toThrow('이미 발행된 경로');
      expect(createOrUpdateFileContents).toHaveBeenCalledWith(
        expect.not.objectContaining({ sha: expect.anything() }),
      );
    });

    it('commitFileToBranch — 기존 파일 sha 누락을 response message로 확인한 422만 이미 발행된 경로로 변환한다', async () => {
      const createOrUpdateFileContents = jest.fn().mockRejectedValue({
        status: 422,
        message: 'Request failed',
        response: { data: { message: 'File already exists' } },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { createOrUpdateFileContents } },
        }),
      );

      await expect(
        client.commitFileToBranch({
          repo: 'JSL107/JSL107.github.io',
          branch: 'main',
          path: 'src/content/posts/hello.md',
          content: '본문',
          commitMessage: 'feat(blog): hello',
        }),
      ).rejects.toMatchObject({
        githubErrorCode: GithubErrorCode.REQUEST_FAILED,
        status: 'CONFLICT',
      });
    });

    it('commitFileToBranch — 기존 파일 충돌 근거가 없는 422는 원인을 보존해 REQUEST_FAILED로 감싼다', async () => {
      const error = Object.assign(
        new Error('Validation Failed: branch is protected'),
        { status: 422 },
      );
      const createOrUpdateFileContents = jest.fn().mockRejectedValue(error);
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { createOrUpdateFileContents } },
        }),
      );

      await expect(
        client.commitFileToBranch({
          repo: 'JSL107/JSL107.github.io',
          branch: 'main',
          path: 'src/content/posts/hello.md',
          content: '본문',
          commitMessage: 'feat(blog): hello',
        }),
      ).rejects.toThrow(
        'GitHub JSL107/JSL107.github.io 파일 커밋 실패 (main:src/content/posts/hello.md): Validation Failed: branch is protected',
      );
    });

    it('getFileFromBranch — branch의 파일을 재조회한다', async () => {
      const getContent = jest.fn().mockResolvedValue({
        data: {
          html_url:
            'https://github.com/JSL107/JSL107.github.io/blob/main/src/content/posts/hello.md',
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { getContent } },
        }),
      );

      const result = await stubOf<{
        getFileFromBranch: (input: {
          repo: string;
          branch: string;
          path: string;
        }) => Promise<{ fileUrl: string }>;
      }>(client).getFileFromBranch({
        repo: 'JSL107/JSL107.github.io',
        branch: 'main',
        path: 'src/content/posts/hello.md',
      });

      expect(getContent).toHaveBeenCalledWith({
        owner: 'JSL107',
        repo: 'JSL107.github.io',
        path: 'src/content/posts/hello.md',
        ref: 'main',
      });
      expect(result.fileUrl).toContain('/hello.md');
    });

    // 본문은 주간 수정률 집계가 발행본과 대조하는 값이다. 디코딩이 어긋나면 글 전체가
    // 「바뀐 것」으로 잡혀 수정률이 100% 로 튄다.
    it('getFileFromBranch — base64 본문을 디코딩해 함께 돌려준다', async () => {
      const getContent = jest.fn().mockResolvedValue({
        data: {
          html_url: 'https://github.com/owner/repo/blob/main/a.md',
          encoding: 'base64',
          content: Buffer.from('첫 줄이에요.\n둘째 줄이에요.', 'utf8').toString(
            'base64',
          ),
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { getContent } },
        }),
      );

      const result = await client.getFileFromBranch({
        repo: 'owner/repo',
        branch: 'main',
        path: 'a.md',
      });

      expect(result.content).toBe('첫 줄이에요.\n둘째 줄이에요.');
    });

    it('getFileFromBranch — 없는 파일(404)은 NOT_FOUND, 그 밖의 실패는 BAD_GATEWAY 로 던진다', async () => {
      const getContent = jest
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error('Not Found'), { status: 404 }),
        )
        .mockRejectedValueOnce(
          Object.assign(new Error('Service Unavailable'), { status: 503 }),
        );
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { getContent } },
        }),
      );
      const input = { repo: 'owner/repo', branch: 'main', path: 'a.md' };

      await expect(client.getFileFromBranch(input)).rejects.toMatchObject({
        status: DomainStatus.NOT_FOUND,
      });
      await expect(client.getFileFromBranch(input)).rejects.toMatchObject({
        status: DomainStatus.BAD_GATEWAY,
      });
    });

    // GitHub 은 1MB 를 넘는 파일에 본문을 싣지 않고 encoding 을 'none' 으로 준다. 그때
    // base64 로 디코딩하면 빈 문자열이 「내용이 없는 파일」로 읽혀, 부르는 쪽이 그 글을
    // 「통째로 지워졌다」로 집계한다.
    it('getFileFromBranch — 본문이 실려 오지 않으면 content 를 넘기지 않는다', async () => {
      const getContent = jest.fn().mockResolvedValue({
        data: {
          html_url: 'https://github.com/owner/repo/blob/main/big.md',
          encoding: 'none',
          content: '',
        },
      });
      const client = new OctokitGithubClient(
        stubOf<Octokit>({
          rest: { repos: { getContent } },
        }),
      );

      const result = await client.getFileFromBranch({
        repo: 'owner/repo',
        branch: 'main',
        path: 'big.md',
      });

      expect(result.content).toBeUndefined();
    });
  });
  describe('pushBranchAndOpenPr assignee', () => {
    const makeClient = (addAssignees: jest.Mock): OctokitGithubClient => {
      const octokit = stubOf<Octokit>({
        rest: {
          git: {
            getRef: jest
              .fn()
              .mockResolvedValue({ data: { object: { sha: 'base-sha' } } }),
            getCommit: jest
              .fn()
              .mockResolvedValue({ data: { tree: { sha: 'base-tree' } } }),
            createBlob: jest
              .fn()
              .mockResolvedValue({ data: { sha: 'blob-sha' } }),
            createTree: jest
              .fn()
              .mockResolvedValue({ data: { sha: 'new-tree' } }),
            createCommit: jest
              .fn()
              .mockResolvedValue({ data: { sha: 'new-commit' } }),
            createRef: jest.fn().mockResolvedValue({ data: {} }),
          },
          pulls: {
            create: jest.fn().mockResolvedValue({
              data: { html_url: 'https://github.com/x/pull/7', number: 7 },
            }),
          },
          issues: { addAssignees },
        },
      });
      return new OctokitGithubClient(octokit);
    };

    const input = {
      repo: 'JSL107/personal_agents',
      baseBranch: 'main',
      branchName: 'humanize-rule/1',
      commitMessage: 'feat(humanize): 규칙',
      files: [{ path: 'a.md', content: '내용' }],
      prTitle: '규칙',
      prBody: '근거',
      assignees: ['JSL107'],
    };

    it('assignees 가 있으면 PR 생성 뒤 addAssignees 를 호출한다', async () => {
      const addAssignees = jest.fn().mockResolvedValue({ data: {} });
      const client = makeClient(addAssignees);
      const result = await client.pushBranchAndOpenPr(input);
      expect(addAssignees).toHaveBeenCalledWith({
        owner: 'JSL107',
        repo: 'personal_agents',
        issue_number: 7,
        assignees: ['JSL107'],
      });
      expect(result.prNumber).toBe(7);
    });

    it('addAssignees 실패해도 생성된 PR 결과를 돌려준다', async () => {
      const addAssignees = jest.fn().mockRejectedValue(new Error('forbidden'));
      const client = makeClient(addAssignees);
      const result = await client.pushBranchAndOpenPr(input);
      expect(result.prNumber).toBe(7);
    });
  });
});
