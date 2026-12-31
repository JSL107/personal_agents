import { Module } from '@nestjs/common';

import { AgentRunModule } from '../../agent-run/agent-run.module';
import { GithubModule } from '../../github/github.module';
import { ModelRouterModule } from '../../model-router/model-router.module';
import { PrReviewPublishModule } from '../../pr-review-loop/pr-review-publish.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { PrGlanceGenerator } from './application/pr-glance.generator';
import { ReviewPullRequestUsecase } from './application/review-pull-request.usecase';
import { SaveReviewOutcomeUsecase } from './application/save-review-outcome.usecase';
import { TargetRepoRulesLoader } from './application/target-repo-rules.loader';
import { ThreatModelLoader } from './application/threat-model.loader';
import { PR_REVIEW_OUTCOME_REPOSITORY_PORT } from './domain/port/pr-review-outcome.repository.port';
import { REPO_SNAPSHOT_PORT } from './domain/port/repo-snapshot.port';
import { CodeReviewerDispatcher } from './infrastructure/code-reviewer.dispatcher';
import { PrReviewOutcomePrismaRepository } from './infrastructure/pr-review-outcome.prisma.repository';
import { RepoSnapshotAdapter } from './infrastructure/repo-snapshot.adapter';

@Module({
  imports: [
    ModelRouterModule,
    AgentRunModule,
    GithubModule,
    PrismaModule,
    PrReviewPublishModule,
  ],
  providers: [
    ReviewPullRequestUsecase,
    SaveReviewOutcomeUsecase,
    TargetRepoRulesLoader,
    ThreatModelLoader,
    PrGlanceGenerator,
    {
      provide: PR_REVIEW_OUTCOME_REPOSITORY_PORT,
      useClass: PrReviewOutcomePrismaRepository,
    },
    CodeReviewerDispatcher,
    { provide: REPO_SNAPSHOT_PORT, useClass: RepoSnapshotAdapter },
  ],
  exports: [
    ReviewPullRequestUsecase,
    SaveReviewOutcomeUsecase,
    CodeReviewerDispatcher,
    REPO_SNAPSHOT_PORT,
  ],
})
export class CodeReviewerModule {}
