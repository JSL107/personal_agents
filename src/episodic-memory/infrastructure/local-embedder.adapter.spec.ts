import { Logger } from '@nestjs/common';

import { importEsm } from './esm-import.util';
import { LocalEmbedder } from './local-embedder.adapter';

jest.mock('./esm-import.util', () => ({ importEsm: jest.fn() }));

describe('LocalEmbedder — 모델 로드', () => {
  const extractor = jest.fn(async (texts: string[]) => ({
    tolist: () => texts.map(() => [1]),
  }));
  const pipeline = jest.fn();
  let log: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    pipeline.mockReset().mockResolvedValue(extractor);
    jest.mocked(importEsm).mockReset().mockResolvedValue({ pipeline });
    log = jest.spyOn(Logger.prototype, 'log').mockReturnValue();
  });
  afterEach(() => {
    log.mockRestore();
  });

  it('로드가 실패하면 다음 호출이 새로 시도한다', async () => {
    pipeline.mockRejectedValueOnce(new Error('fetch failed'));
    const embedder = new LocalEmbedder('model');

    await expect(embedder.embed(['a'], 'query')).rejects.toThrow(
      'fetch failed',
    );
    await expect(embedder.embed(['a'], 'query')).resolves.toEqual([[1]]);
    expect(pipeline).toHaveBeenCalledTimes(2);
  });

  it('라이브러리 import 실패도 다음 호출이 새로 시도한다', async () => {
    jest.mocked(importEsm).mockRejectedValueOnce(new Error('import failed'));
    const embedder = new LocalEmbedder('model');

    await expect(embedder.embed(['a'], 'query')).rejects.toThrow(
      'import failed',
    );
    await expect(embedder.embed(['a'], 'query')).resolves.toEqual([[1]]);
  });

  it('동시 호출은 로드 하나를 공유하고, 실패도 함께 받는다', async () => {
    pipeline.mockRejectedValueOnce(new Error('fetch failed'));
    const embedder = new LocalEmbedder('model');

    const failed = await Promise.allSettled([
      embedder.embed(['a'], 'query'),
      embedder.embed(['b'], 'passage'),
    ]);
    expect(failed.map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
    ]);
    expect(pipeline).toHaveBeenCalledTimes(1);

    await Promise.all([
      embedder.embed(['a'], 'query'),
      embedder.embed(['b'], 'passage'),
    ]);
    expect(pipeline).toHaveBeenCalledTimes(2);
  });

  it('성공한 뒤에는 다시 로드하지 않는다', async () => {
    const embedder = new LocalEmbedder('model');

    await embedder.embed(['a'], 'query');
    await embedder.embed(['b'], 'passage');

    expect(pipeline).toHaveBeenCalledTimes(1);
    expect(extractor).toHaveBeenLastCalledWith(['passage: b'], {
      pooling: 'mean',
      normalize: true,
    });
  });
});
