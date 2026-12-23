import * as fs from 'node:fs/promises';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CollabResultFileWriter } from './collab-result-file.writer';

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, writeFile: jest.fn(actual.writeFile) };
});

describe('CollabResultFileWriter', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'collab-result-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('같은 이름으로 다시 저장하면 덮어쓴다', async () => {
    const writer = new CollabResultFileWriter(directory);
    await writer.save({ fileName: '결과.md', content: '처음' });
    await expect(
      writer.save({ fileName: '결과.md', content: '다시' }),
    ).resolves.toBe(true);
    await expect(readFile(join(directory, '결과.md'), 'utf8')).resolves.toBe(
      '다시',
    );
  });

  it('재저장이 중간에 실패해도 앞서 저장한 결과를 유지하고 임시 파일을 남기지 않는다', async () => {
    const writer = new CollabResultFileWriter(directory);
    await writer.save({ fileName: '결과.md', content: '처음' });
    const actual =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    jest.mocked(fs.writeFile).mockImplementationOnce(async (path) => {
      await actual.writeFile(path, '일부');
      throw new Error('ENOSPC');
    });

    await expect(
      writer.save({ fileName: '결과.md', content: '다시' }),
    ).rejects.toThrow('ENOSPC');

    await expect(readFile(join(directory, '결과.md'), 'utf8')).resolves.toBe(
      '처음',
    );
    await expect(readdir(directory)).resolves.toHaveLength(1);
  });

  it('폴더 설정이 없으면 저장하지 않는다', async () => {
    const writer = new CollabResultFileWriter(undefined);
    await expect(
      writer.save({ fileName: '결과.md', content: '내용' }),
    ).resolves.toBe(false);
  });

  it('폴더가 없으면 만들지 않고 실패한다', async () => {
    const writer = new CollabResultFileWriter(join(directory, '없는-폴더'));
    await expect(
      writer.save({ fileName: '결과.md', content: '내용' }),
    ).rejects.toThrow('ENOENT');
  });
});
