import { EpisodeKind } from '../episode.type';

export const EPISODIC_MEMORY_REPOSITORY_PORT = Symbol(
  'EPISODIC_MEMORY_REPOSITORY_PORT',
);

export interface InsertEpisodeRow {
  kind: EpisodeKind;
  agentRunId?: number;
  agentType?: string;
  content: string;
  embedding: number[];
  occurredAt: Date;
  skipIfSameContent?: boolean;
}

export interface VectorSearchInput {
  embedding: number[];
  kind?: EpisodeKind;
  agentType?: string;
  limit: number;
  exact?: boolean;
}

export interface VectorSearchRow {
  id: number;
  agentRunId: number | null;
  agentType: string | null;
  content: string;
  distance: number;
  occurredAt: Date;
}

export interface EpisodicMemoryRepositoryPort {
  // 넣은 행 수(0 또는 1)를 돌려준다 — skipIfSameContent 로 건너뛰면 0.
  insert(input: InsertEpisodeRow): Promise<number>;
  searchByVector(input: VectorSearchInput): Promise<VectorSearchRow[]>;
}
