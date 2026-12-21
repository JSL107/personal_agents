import { Injectable, Logger } from '@nestjs/common';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { TriggerType } from '../../agent-run/domain/agent-run.type';
import { wrapUntrustedInput } from '../../common/llm/untrusted-input.util';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import { AgentType } from '../../model-router/domain/model-router.type';
import { CollabStep, neutralizeMentions } from '../domain/bot-lounge';
import {
  COLLAB_PLAN_SCHEMA,
  COLLAB_PLAN_SYSTEM_PROMPT,
  fallbackCollabPlan,
  parseCollabPlan,
} from '../domain/collab-plan';

@Injectable()
export class PlanCollabUsecase {
  private readonly logger = new Logger(PlanCollabUsecase.name);

  constructor(
    private readonly model: ModelRouterUsecase,
    private readonly runs: AgentRunService,
  ) {}

  async execute(request: string): Promise<CollabStep[]> {
    try {
      const safeRequest = neutralizeMentions(request).slice(0, 4000);
      const outcome = await this.runs.execute<CollabStep[]>({
        agentType: AgentType.BOT_LOUNGE,
        triggerType: TriggerType.SLACK_MENTION_BOT_LOUNGE,
        inputSnapshot: { request: safeRequest },
        run: async () => {
          const completion = await this.model.route({
            agentType: AgentType.BOT_LOUNGE,
            request: {
              prompt: wrapUntrustedInput(safeRequest),
              systemPrompt: COLLAB_PLAN_SYSTEM_PROMPT,
              outputSchema: COLLAB_PLAN_SCHEMA,
            },
          });
          const plan = parseCollabPlan(completion.text);
          if (!plan) {
            throw new Error('협업 계획 형식이 올바르지 않습니다.');
          }
          return {
            result: plan,
            output: plan,
            modelUsed: completion.modelUsed,
          };
        },
      });
      return outcome.result;
    } catch (error) {
      this.logger.warn(
        `협업 계획 실패, 기본 계획 사용: ${error instanceof Error ? error.message : String(error)}`,
      );
      return fallbackCollabPlan();
    }
  }
}
