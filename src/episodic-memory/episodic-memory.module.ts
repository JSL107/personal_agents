import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ContradictionJudgeModule } from '../agent/contradiction-judge/contradiction-judge.module';
import { EpisodicMemoryService } from './application/episodic-memory.service';
import { KnowledgeLintService } from './application/knowledge-lint.service';
import { EMBEDDER_PORT } from './domain/port/embedder.port';
import { EPISODIC_MEMORY_PORT } from './domain/port/episodic-memory.port';
import { EPISODIC_MEMORY_REPOSITORY_PORT } from './domain/port/episodic-memory.repository.port';
import { KNOWLEDGE_LINT_PORT } from './domain/port/knowledge-lint.port';
import { KNOWLEDGE_LINT_REPOSITORY_PORT } from './domain/port/knowledge-lint.repository.port';
import { EpisodicMemoryPrismaRepository } from './infrastructure/episodic-memory.prisma.repository';
import { KnowledgeLintPrismaRepository } from './infrastructure/knowledge-lint.prisma.repository';
import { LocalEmbedder } from './infrastructure/local-embedder.adapter';

// PrismaService / ConfigService 는 각각 @Global() PrismaModule / isGlobal ConfigModule 로
// 전역 제공되므로 별도 imports 불필요.
export const DEFAULT_EMBED_MODEL = 'Xenova/multilingual-e5-small';

@Module({
  // ContradictionJudgeModule(CONTRADICTION_JUDGE_PORT export) → KnowledgeLintService 의 옵셔널 judge 주입.
  // contradiction-judge → model-router 단방향(model-router 는 episodic 미참조) → 순환 없음.
  imports: [ContradictionJudgeModule],
  providers: [
    {
      provide: EPISODIC_MEMORY_REPOSITORY_PORT,
      useClass: EpisodicMemoryPrismaRepository,
    },
    EpisodicMemoryService,
    {
      provide: KNOWLEDGE_LINT_REPOSITORY_PORT,
      useClass: KnowledgeLintPrismaRepository,
    },
    KnowledgeLintService,
    {
      provide: EMBEDDER_PORT,
      useFactory: (configService: ConfigService) => {
        const modelId =
          configService.get<string>('EPISODIC_EMBED_MODEL') ??
          DEFAULT_EMBED_MODEL;
        return new LocalEmbedder(modelId);
      },
      inject: [ConfigService],
    },
    {
      provide: EPISODIC_MEMORY_PORT,
      useExisting: EpisodicMemoryService,
    },
    {
      provide: KNOWLEDGE_LINT_PORT,
      useExisting: KnowledgeLintService,
    },
  ],
  exports: [EPISODIC_MEMORY_PORT, KNOWLEDGE_LINT_PORT],
})
export class EpisodicMemoryModule {}
