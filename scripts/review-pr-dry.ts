import { readFileSync, writeFileSync } from 'node:fs';

import { INestApplicationContext, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { ReviewPullRequestUsecase } from '../src/agent/code-reviewer/application/review-pull-request.usecase';
import { ThreatModelLoader } from '../src/agent/code-reviewer/application/threat-model.loader';
import { CodeReviewerModule } from '../src/agent/code-reviewer/code-reviewer.module';
import { PullRequestReviewSnapshot } from '../src/agent/code-reviewer/domain/code-reviewer.type';
import { parsePrReference } from '../src/agent/code-reviewer/domain/pr-reference.parser';
import { parseReviewDryCli } from '../src/agent/code-reviewer/interface/review-dry-cli.parser';
import {
  GITHUB_CLIENT_PORT,
  GithubClientPort,
} from '../src/github/domain/port/github-client.port';
import { summarizeDiff } from '../src/pr-review-loop/domain/review-replay-diff';
import { PrismaModule } from '../src/prisma/prisma.module';

/**
 * 게시 없이 PR 리뷰만 돌려 결과를 본다. 프롬프트·컨텍스트를 바꾼 뒤 과거 PR 로 회귀를
 * 재는 용도다.
 *
 * `AppModule` 을 태우지 않는 이유: 전체 부팅은 실행 중인 서버의 BullMQ repeatable job 을
 * 재등록하면서 예약된 회차를 지운다. 리뷰에 필요한 모듈만 올린다.
 *
 * 사용법:
 *   pnpm review:dry JSL107/personal_agents#412
 *   pnpm review:dry JSL107/personal_agents#412 --out /tmp/412.json
 *   pnpm review:dry JSL107/personal_agents#412 --diff-file patch.diff --threat-model-file THREAT-MODEL.md
 *   pnpm review:dry JSL107/personal_agents#412 --threat-model-file none --repo-read
 *
 * 게시·카드 생성은 하지 않는다(`dryRun: true`). 모델은 실제로 태우므로 쿼터를 쓴다.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    CodeReviewerModule,
  ],
})
class ReviewPrDryModule {}

interface BuildSnapshotInput {
  application: INestApplicationContext;
  prRef: string;
  diffFile?: string;
}

const main = async (): Promise<void> => {
  const options = parseReviewDryCli(process.argv.slice(2));
  const { prRef } = options;
  const application = await createReviewApplication(options.threatModelFile);
  try {
    const usecase = application.get(ReviewPullRequestUsecase);
    const snapshot = await buildSnapshot({
      application,
      prRef,
      diffFile: options.diffFile,
    });
    const startedAt = Date.now();
    const outcome = await usecase.execute({
      prRef,
      slackUserId: 'cli-dry-run',
      publish: true,
      // 게시 경로를 타되 연습 모드로 — 정책 계산(정렬·상한)까지 그대로 확인하면서
      // GitHub 코멘트와 카드는 만들지 않는다.
      dryRun: true,
      ...(snapshot === undefined ? {} : { snapshot }),
      repoRead: options.diffFile === undefined && options.repoRead,
      verifyMustFix: options.diffFile === undefined && options.repoRead,
    });
    const elapsedMs = Date.now() - startedAt;

    const report = {
      prRef,
      elapsedMs,
      modelUsed: outcome.modelUsed,
      agentRunId: outcome.agentRunId,
      review: outcome.result,
      threatModel: outcome.threatModel,
    };
    const serialized = JSON.stringify(report, null, 2);
    process.stdout.write(`${serialized}\n`);

    const outPath = options.out;
    if (outPath !== undefined) {
      writeFileSync(outPath, serialized, 'utf8');
      process.stderr.write(`저장: ${outPath}\n`);
    }
  } finally {
    await application.close();
  }
};

const createReviewApplication = async (
  threatModelFile: string | undefined,
): Promise<INestApplicationContext> => {
  if (threatModelFile === undefined) {
    const application = await NestFactory.createApplicationContext(
      ReviewPrDryModule,
      { logger: ['error', 'warn'] },
    );
    return application;
  }

  const source =
    threatModelFile === 'none'
      ? null
      : {
          path: 'THREAT-MODEL.md',
          content: readFileSync(threatModelFile, 'utf8'),
        };
  const application = await Test.createTestingModule({
    imports: [ReviewPrDryModule],
  })
    .overrideProvider(ThreatModelLoader)
    .useValue({ load: async () => source })
    .compile();
  application.useLogger(['error', 'warn']);
  await application.init();
  return application;
};

const buildSnapshot = async ({
  application,
  prRef,
  diffFile,
}: BuildSnapshotInput): Promise<PullRequestReviewSnapshot | undefined> => {
  if (diffFile === undefined) {
    return undefined;
  }
  const patch = readFileSync(diffFile, 'utf8');
  const githubClient = application.get<GithubClientPort>(GITHUB_CLIENT_PORT);
  const detail = await githubClient.getPullRequest(parsePrReference(prRef));
  const snapshot = {
    detail: { ...detail, ...summarizeDiff(patch) },
    diff: {
      diff: patch,
      truncated: false,
      bytes: Buffer.byteLength(patch, 'utf8'),
    },
  };
  process.stderr.write(
    '재검증 측정 불가 — --diff-file 은 레포 사본과 맞지 않아 repoRead 를 끈다\n',
  );
  return snapshot;
};

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
