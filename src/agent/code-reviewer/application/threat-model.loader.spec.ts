import { DomainStatus } from '../../../common/exception/domain-status.enum';
import { stubOf } from '../../../common/testing/stub.helper';
import { GithubException } from '../../../github/domain/github.exception';
import { GithubErrorCode } from '../../../github/domain/github-error-code.enum';
import { GithubClientPort } from '../../../github/domain/port/github-client.port';
import { ThreatModelLoader } from './threat-model.loader';

interface BuildLoaderInput {
  tree?: string[];
  treeTruncated?: boolean;
  treeError?: Error;
  files: Record<string, string | undefined>;
}

const notFound = (): GithubException =>
  new GithubException({
    code: GithubErrorCode.REQUEST_FAILED,
    message: 'GitHub 요청 실패: Not Found',
    status: DomainStatus.NOT_FOUND,
  });

const buildLoader = ({
  tree = [],
  treeTruncated = false,
  treeError,
  files,
}: BuildLoaderInput): {
  loader: ThreatModelLoader;
  listTree: jest.Mock;
  getFileFromBranch: jest.Mock;
} => {
  const listTree = jest.fn(async () => {
    if (treeError !== undefined) {
      throw treeError;
    }
    return {
      entries: tree.map((path) => ({ path, size: 100 })),
      truncated: treeTruncated,
    };
  });
  const getFileFromBranch = jest.fn(async ({ path }: { path: string }) => {
    if (!(path in files)) {
      throw notFound();
    }
    return {
      fileUrl: `https://github.com/o/r/blob/b/${path}`,
      content: files[path],
    };
  });
  const githubClient = stubOf<GithubClientPort>({
    listTree,
    getFileFromBranch,
  });
  return {
    loader: new ThreatModelLoader(githubClient),
    listTree,
    getFileFromBranch,
  };
};

describe('ThreatModelLoader', () => {
  it('트리에서 첫 후보를 찾아 base 커밋으로 읽는다', async () => {
    const { loader, listTree, getFileFromBranch } = buildLoader({
      tree: ['docs/threat-model.md', 'THREAT-MODEL.md'],
      files: { 'THREAT-MODEL.md': 'X' },
    });

    await expect(
      loader.load({ repo: 'o/r', baseSha: 'base1' }),
    ).resolves.toEqual({
      path: 'THREAT-MODEL.md',
      content: 'X',
    });
    expect(listTree).toHaveBeenCalledWith({ repo: 'o/r', ref: 'base1' });
    expect(getFileFromBranch).toHaveBeenCalledWith({
      repo: 'o/r',
      branch: 'base1',
      path: 'THREAT-MODEL.md',
    });
  });

  it('후보가 없으면 null 이고 같은 base 는 다시 조회하지 않는다', async () => {
    const { loader, listTree } = buildLoader({
      tree: ['README.md'],
      files: {},
    });

    await expect(
      loader.load({ repo: 'o/r', baseSha: 'b' }),
    ).resolves.toBeNull();
    await expect(
      loader.load({ repo: 'O/R', baseSha: 'b' }),
    ).resolves.toBeNull();
    expect(listTree).toHaveBeenCalledTimes(1);
  });

  it('base SHA 가 바뀌면 다시 조회한다', async () => {
    const { loader, listTree } = buildLoader({ files: {} });
    await loader.load({ repo: 'o/r', baseSha: 'b1' });
    await loader.load({ repo: 'o/r', baseSha: 'b2' });
    expect(listTree).toHaveBeenCalledTimes(2);
  });

  it('트리가 잘렸으면 후보를 순서대로 직접 조회한다', async () => {
    const { loader, getFileFromBranch } = buildLoader({
      tree: [],
      treeTruncated: true,
      files: { 'docs/threat-model.md': 'Y' },
    });
    await expect(loader.load({ repo: 'o/r', baseSha: 'b' })).resolves.toEqual({
      path: 'docs/threat-model.md',
      content: 'Y',
    });
    expect(getFileFromBranch.mock.calls.map(([input]) => input.path)).toEqual([
      'THREAT-MODEL.md',
      'THREAT_MODEL.md',
      'THREATMODEL.md',
      'threat-model.md',
      'docs/THREAT-MODEL.md',
      'docs/threat-model.md',
    ]);
  });

  it('트리가 잘렸고 모든 후보가 404 면 null 을 캐시한다', async () => {
    const { loader, listTree, getFileFromBranch } = buildLoader({
      tree: [],
      treeTruncated: true,
      files: {},
    });
    await expect(
      loader.load({ repo: 'o/r', baseSha: 'b' }),
    ).resolves.toBeNull();
    await loader.load({ repo: 'o/r', baseSha: 'b' });
    expect(listTree).toHaveBeenCalledTimes(1);
    expect(getFileFromBranch).toHaveBeenCalledTimes(12);
  });

  it('본문이 없는 파일은 null 을 캐시한다', async () => {
    const { loader, getFileFromBranch } = buildLoader({
      tree: ['THREAT-MODEL.md'],
      files: { 'THREAT-MODEL.md': undefined },
    });
    await expect(
      loader.load({ repo: 'o/r', baseSha: 'b' }),
    ).resolves.toBeNull();
    await loader.load({ repo: 'o/r', baseSha: 'b' });
    expect(getFileFromBranch).toHaveBeenCalledTimes(1);
  });

  it('404 가 아닌 트리 실패는 null 이고 캐시하지 않는다', async () => {
    const { loader, listTree } = buildLoader({
      treeError: new Error('boom'),
      files: {},
    });
    await expect(
      loader.load({ repo: 'o/r', baseSha: 'b' }),
    ).resolves.toBeNull();
    await loader.load({ repo: 'o/r', baseSha: 'b' });
    expect(listTree).toHaveBeenCalledTimes(2);
  });

  it('404 가 아닌 파일 조회 실패는 null 이고 캐시하지 않는다', async () => {
    const { loader, listTree, getFileFromBranch } = buildLoader({
      tree: ['THREAT-MODEL.md'],
      files: { 'THREAT-MODEL.md': 'X' },
    });
    getFileFromBranch.mockRejectedValueOnce(new Error('boom'));
    await expect(
      loader.load({ repo: 'o/r', baseSha: 'b' }),
    ).resolves.toBeNull();
    await expect(loader.load({ repo: 'o/r', baseSha: 'b' })).resolves.toEqual({
      path: 'THREAT-MODEL.md',
      content: 'X',
    });
    expect(listTree).toHaveBeenCalledTimes(2);
  });
});
