import { Module } from '@nestjs/common';

import { AgentRunModule } from '../../agent-run/agent-run.module';
import { ModelRouterModule } from '../../model-router/model-router.module';
import { BlogModule } from '../blog/blog.module';
import { RunHumanizeResearchUsecase } from './application/run-humanize-research.usecase';
import { TaxonomyDraftService } from './application/taxonomy-draft.service';
import {
  ARXIV_ABSTRACT_COLLECTOR,
  BLOG_REVISION_COLLECTOR,
  CANON_CHECK_PORT,
  CANON_LOG_COLLECTOR,
  HUMANIZER_SIGNALS_COLLECTOR,
  REVIEW_CANDIDATE_COLLECTOR,
  UPSTREAM_RULE_DIFF_COLLECTOR,
} from './domain/port/humanize-research-source.port';
import { CanonCheckRunner } from './infrastructure/canon-check.runner';
import { ArxivAbstractCollector } from './infrastructure/collectors/arxiv-abstract.collector';
import { BlogRevisionCollector } from './infrastructure/collectors/blog-revision.collector';
import { CanonLogCollector } from './infrastructure/collectors/canon-log.collector';
import { HumanizerSignalsCollector } from './infrastructure/collectors/humanizer-signals.collector';
import { ReviewCandidateCollector } from './infrastructure/collectors/review-candidate.collector';
import { UpstreamRuleDiffCollector } from './infrastructure/collectors/upstream-rule-diff.collector';

@Module({
  imports: [AgentRunModule, BlogModule, ModelRouterModule],
  providers: [
    RunHumanizeResearchUsecase,
    TaxonomyDraftService,
    CanonCheckRunner,
    HumanizerSignalsCollector,
    BlogRevisionCollector,
    UpstreamRuleDiffCollector,
    ArxivAbstractCollector,
    CanonLogCollector,
    ReviewCandidateCollector,
    // application 이 쓰는 port — 각각 위 클래스와 같은 인스턴스다. CanonCheckRunner 는 다른 모듈도 클래스로 쓴다.
    { provide: CANON_CHECK_PORT, useExisting: CanonCheckRunner },
    {
      provide: HUMANIZER_SIGNALS_COLLECTOR,
      useExisting: HumanizerSignalsCollector,
    },
    { provide: BLOG_REVISION_COLLECTOR, useExisting: BlogRevisionCollector },
    {
      provide: UPSTREAM_RULE_DIFF_COLLECTOR,
      useExisting: UpstreamRuleDiffCollector,
    },
    { provide: ARXIV_ABSTRACT_COLLECTOR, useExisting: ArxivAbstractCollector },
    { provide: CANON_LOG_COLLECTOR, useExisting: CanonLogCollector },
    {
      provide: REVIEW_CANDIDATE_COLLECTOR,
      useExisting: ReviewCandidateCollector,
    },
  ],
  exports: [RunHumanizeResearchUsecase, CanonCheckRunner],
})
export class HumanizeResearchModule {}
