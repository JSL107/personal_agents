import { GitChangedFilesProvider } from './git-changed-files.provider';

describe('GitChangedFilesProvider', () => {
  it('SoT 화이트리스트에 든 변경 파일만, maxFiles 까지 반환', async () => {
    const runner = jest.fn().mockResolvedValue({
      exitCode: 0,
      output: [
        'src/agent-registry/agent-registry.ts',
        'src/config/app.config.ts',
        'src/some/unrelated.ts',
        'README.md',
      ].join('\n'),
    });
    const provider = new GitChangedFilesProvider(runner);
    const files = await provider.recentlyChangedSotFiles(5);
    expect(files).toContain('src/agent-registry/agent-registry.ts');
    expect(files).toContain('src/config/app.config.ts');
    expect(files).not.toContain('src/some/unrelated.ts');
  });

  describe('recentSotDiff', () => {
    const SHA = 'a'.repeat(40);

    it('기간 시작 직전 커밋과 HEAD 사이의 해당 파일 diff 를 돌려준다', async () => {
      const runner = jest
        .fn()
        .mockResolvedValueOnce({ exitCode: 0, output: `${SHA}\n` })
        .mockResolvedValueOnce({ exitCode: 0, output: 'diff --git a b' });
      const provider = new GitChangedFilesProvider(runner);

      const diff = await provider.recentSotDiff('src/config/app.config.ts');

      expect(diff).toBe('diff --git a b');
      expect(runner).toHaveBeenNthCalledWith(1, 'git', [
        'rev-list',
        '-1',
        '--before=7 days ago',
        'HEAD',
      ]);
      expect(runner).toHaveBeenNthCalledWith(2, 'git', [
        'diff',
        '--unified=5',
        SHA,
        'HEAD',
        '--',
        'src/config/app.config.ts',
      ]);
    });

    it('기준 커밋이 해시 모양이 아니면(stderr 섞임·빈 결과) diff 를 부르지 않고 빈 문자열', async () => {
      const runner = jest
        .fn()
        .mockResolvedValue({ exitCode: 0, output: 'warning: something\n' });
      const provider = new GitChangedFilesProvider(runner);

      expect(await provider.recentSotDiff('x.ts')).toBe('');
      expect(runner).toHaveBeenCalledTimes(1);
    });

    it('diff 가 실패하면 빈 문자열', async () => {
      const runner = jest
        .fn()
        .mockResolvedValueOnce({ exitCode: 0, output: SHA })
        .mockResolvedValueOnce({
          exitCode: 128,
          output: 'fatal: bad revision',
        });
      const provider = new GitChangedFilesProvider(runner);

      expect(await provider.recentSotDiff('x.ts')).toBe('');
    });
  });
});
