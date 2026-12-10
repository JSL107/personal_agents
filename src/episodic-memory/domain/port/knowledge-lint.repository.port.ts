export const KNOWLEDGE_LINT_REPOSITORY_PORT = Symbol(
  'KNOWLEDGE_LINT_REPOSITORY_PORT',
);

export interface NearestNeighborRow {
  id: number;
  relatedId: number;
  distance: number;
  occurredAt: Date;
}

export interface EmbeddingNullRow {
  id: number;
  occurredAt: Date;
}

export interface BandPairRow {
  idA: number;
  idB: number;
  distance: number;
  contentA: string;
  contentB: string;
  occurredAt: Date;
}

export interface NearestNeighborQuery {
  maxDistance: number;
  // 판정 임계가 아니라 폭주 안전망 — 도달하면 호출자의 총계가 과소 보고된다.
  scanLimit: number;
}

export interface DuplicateQuery {
  maxDistance: number;
}

// 거리 밴드(minDistance < d <= maxDistance) 내 "유사하나 동일 아님" 쌍.
export interface BandPairQuery {
  minDistance: number;
  maxDistance: number;
  limit: number;
}

// episodic_memory 무결성 점검용 후보 조회. 판정(임계값 적용/이슈 분류)은 service 책임이다.
export interface KnowledgeLintRepositoryPort {
  findNearestNeighbors(
    input: NearestNeighborQuery,
  ): Promise<NearestNeighborRow[]>;
  findEmbeddingNull(limit: number): Promise<EmbeddingNullRow[]>;
  // 정리 대상 행 수만 센다(읽기 전용).
  countOlderDuplicates(input: DuplicateQuery): Promise<number>;
  // 정리 대상에 superseded_at 을 찍고 찍은 행 수를 돌려준다. 행은 지우지 않는다.
  supersedeOlderDuplicates(input: DuplicateQuery): Promise<number>;
  findBandPairs(input: BandPairQuery): Promise<BandPairRow[]>;
}
