import { Injectable, Logger } from '@nestjs/common';

import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { PrGlanceResult, PrGlanceStatus } from '../domain/pr-glance.type';
import {
  parsePrGlance,
  PR_GLANCE_OUTPUT_SCHEMA,
} from '../domain/prompt/pr-glance.parser';
import {
  buildPrGlancePrompt,
  BuildPrGlancePromptInput,
  PR_GLANCE_SYSTEM_PROMPT,
} from '../domain/prompt/pr-glance.prompt';

// PR 「한눈에 보기」를 결함 리뷰와 별도 호출로 만든다. 던지지 않는다 — 실패해도 리뷰와 위험 지도는 그대로 나간다.
@Injectable()
export class PrGlanceGenerator {
  private readonly logger = new Logger(PrGlanceGenerator.name);

  constructor(private readonly modelRouter: ModelRouterUsecase) {}

  async generate(input: BuildPrGlancePromptInput): Promise<PrGlanceResult> {
    const { detail, snapshotRoot } = input;
    const label = `${detail.repo}#${detail.number}`;
    const startedAt = Date.now();
    try {
      const completion = await this.modelRouter.route({
        agentType: AgentType.CODE_REVIEWER,
        request: {
          prompt: buildPrGlancePrompt(input),
          systemPrompt: PR_GLANCE_SYSTEM_PROMPT,
          outputSchema: PR_GLANCE_OUTPUT_SCHEMA,
          ...(snapshotRoot === undefined
            ? {}
            : { readableRoots: [snapshotRoot] }),
        },
        noFallback: true,
        // CODE_REVIEWER 의 직무 계약은 결함 리뷰의 산출물 칸을 요구해 이 출력 형식과 부딪힌다.
        noContractPreamble: true,
      });
      const glance = parsePrGlance(completion.text);
      this.logger.log(
        `한눈에 보기 생성 (${label}): ${glance.change} · ${Date.now() - startedAt}ms`,
      );
      return { status: PrGlanceStatus.GENERATED, glance };
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `한눈에 보기 생성 실패 (${label}), 위험 지도만 게시: ${reason}`,
      );
      return { status: PrGlanceStatus.FAILED, reason };
    }
  }
}
