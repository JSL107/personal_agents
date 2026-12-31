import { Logger } from '@nestjs/common';

import { EmbedderPort } from '../domain/port/embedder.port';
import { importEsm } from './esm-import.util';

interface FeatureExtractionPipeline {
  (
    texts: string[],
    options: { pooling: 'mean'; normalize: boolean },
  ): Promise<{ tolist(): number[][] }>;
}

interface TransformersModule {
  pipeline(
    task: 'feature-extraction',
    model: string,
  ): Promise<FeatureExtractionPipeline>;
}

// transformers.js 로컬 임베더. e5 규약: 저장 텍스트는 'passage: ', 쿼리는 'query: ' prefix.
// 모델은 첫 호출 시 lazy load(부팅 지연 0) — 이후 캐시.
export class LocalEmbedder implements EmbedderPort {
  private readonly logger = new Logger(LocalEmbedder.name);
  private pipelinePromise: Promise<FeatureExtractionPipeline> | null = null;

  constructor(private readonly modelId: string) {}

  async embed(texts: string[], kind: 'query' | 'passage'): Promise<number[][]> {
    const pipeline = await this.loadPipeline();
    const prefix = kind === 'query' ? 'query: ' : 'passage: ';
    const prefixed = texts.map((text) => `${prefix}${text}`);
    const output = await pipeline(prefixed, {
      pooling: 'mean',
      normalize: true,
    });
    return output.tolist();
  }

  private async loadPipeline(): Promise<FeatureExtractionPipeline> {
    if (!this.pipelinePromise) {
      // 실패한 로드를 남겨 두면 재시작 전까지 모든 호출이 같은 오류로 끝난다 — 비워서 다음 호출이 다시 시도하게 한다.
      this.pipelinePromise = this.createPipeline().catch((error: unknown) => {
        this.pipelinePromise = null;
        throw error;
      });
    }
    return await this.pipelinePromise;
  }

  private async createPipeline(): Promise<FeatureExtractionPipeline> {
    this.logger.log(`LocalEmbedder — 모델 로드 시작: ${this.modelId}`);
    const mod = (await importEsm(
      '@huggingface/transformers',
    )) as TransformersModule;
    const extractor = await mod.pipeline('feature-extraction', this.modelId);
    this.logger.log(`LocalEmbedder — 모델 로드 완료: ${this.modelId}`);
    return extractor;
  }
}
