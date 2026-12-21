import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { TriggerType } from '../../agent-run/domain/agent-run.type';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import { AgentType } from '../../model-router/domain/model-router.type';
import { SlackService } from '../../slack/slack.service';
import {
  buildFallbackSummary,
  buildSummaryPrompt,
  DebateSession,
  formatSummary,
  parseSummaryOutput,
} from '../domain/bot-lounge';

@Injectable()
export class FinishDebateUsecase {
  private readonly logger = new Logger(FinishDebateUsecase.name);

  constructor(
    private readonly runs: AgentRunService,
    private readonly model: ModelRouterUsecase,
    @Inject(forwardRef(() => SlackService))
    private readonly slack: SlackService,
  ) {}

  async execute(session: DebateSession): Promise<void> {
    const summary = await this.summarize(session);
    const text = formatSummary(summary);
    const deliveries = await Promise.allSettled([
      this.slack.postMessage({
        kind: 'bot-lounge',
        target: session.channelId,
        threadTs: session.rootTs,
        text,
      }),
      this.slack.postMessage({
        kind: 'bot-lounge',
        target: session.starterUserId,
        text,
      }),
    ]);
    const failure = deliveries.find(
      (delivery) => delivery.status === 'rejected',
    );
    if (failure?.status === 'rejected') {
      throw failure.reason;
    }
  }

  private async summarize(session: DebateSession) {
    try {
      const outcome = await this.runs.execute({
        agentType: AgentType.BOT_LOUNGE,
        triggerType: TriggerType.SLACK_MENTION_BOT_LOUNGE,
        inputSnapshot: { debateId: session.debateId, topic: session.topic },
        run: async () => {
          const completion = await this.model.route({
            agentType: AgentType.BOT_LOUNGE,
            request: { prompt: buildSummaryPrompt(session) },
          });
          const parsed = parseSummaryOutput(completion.text);
          if (!parsed) {
            throw new Error('토론 요약 형식이 올바르지 않습니다.');
          }
          return {
            result: parsed,
            output: parsed,
            modelUsed: completion.modelUsed,
          };
        },
      });
      return outcome.result;
    } catch (error) {
      this.logger.warn(
        `토론 요약 실패, 기본 보고 사용: ${error instanceof Error ? error.message : String(error)}`,
      );
      return buildFallbackSummary(session);
    }
  }
}
