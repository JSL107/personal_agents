export interface PortfolioSyncPlanCard {
  slug: string;
  repo: string;
  topicIndex: number;
  anonymized: boolean;
  siteProjectId: string | null;
  siteBaseline: { id: string; sortOrder: number; links: unknown } | null;
  action: 'create' | 'update';
  memberPrs: string[];
  coverHash: string;
  regenerate: boolean;
  coverPassed: boolean;
  sortOrderSent: number | null;
  sortOrderOwned: number | null;
  body: Record<string, unknown>;
}

export interface PortfolioSyncPlan {
  version: 2;
  createdAt: string;
  baseFingerprint: string;
  agentRunId: number;
  cards: PortfolioSyncPlanCard[];
  report: {
    skippedTitles: string[];
    unnamedKeys: string[];
    planViolations: string[];
    notInPlan: string[];
    unknownTechTerms: string[];
    ambiguousAssignments: string[];
    coverRetry: string[];
    sortOrderKeptByHuman: string[];
  };
}
