import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { TriggerType } from '../../agent-run/domain/agent-run.type';
import { wrapUntrustedInput } from '../../common/llm/untrusted-input.util';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import { AgentType } from '../../model-router/domain/model-router.type';
import {
  buildReportContext,
  CollabStep,
  neutralizeMentions,
  Participant,
  REPORT_CONTEXT_WINDOW_MS,
} from '../domain/bot-lounge';
import {
  buildCollabPlanSchema,
  buildCollabPlanSystemPrompt,
  fallbackCollabPlan,
  parseCollabPlan,
} from '../domain/collab-plan';
import {
  AGENT_REPORT_PORT,
  AgentReportPort,
} from '../domain/port/agent-report.port';

export const resolveParticipants = (config: ConfigService): Participant[] => {
  const participants = [Participant.PICKLE, Participant.DOT];
  // 듀엣은 사람이 지켜보지 않는 예약 실행에서 Slack 에 직접 글을 못 써서 자동 참가는 명시적으로 켤 때만 한다.
  const duetEnabled =
    config.get<string>('BOT_LOUNGE_DUET_ENABLED') === 'true' &&
    Boolean(config.get<string>('DUET_BOT_USER_ID'));
  if (duetEnabled) {
    participants.push(Participant.DUET);
  }
  return participants;
};

@Injectable()
export class PlanCollabUsecase {
  private readonly logger = new Logger(PlanCollabUsecase.name);

  constructor(
    private readonly model: ModelRouterUsecase,
    private readonly runs: AgentRunService,
    @Inject(AGENT_REPORT_PORT) private readonly reports: AgentReportPort,
    private readonly config: ConfigService,
  ) {}

  async execute(request: string): Promise<CollabStep[]> {
    const participants = resolveParticipants(this.config);
    try {
      const safeRequest = neutralizeMentions(request).slice(0, 4000);
      const reportContext = await this.readReportContext();
      const prompt = reportContext
        ? `${wrapUntrustedInput(reportContext)}\n\n${wrapUntrustedInput(safeRequest)}`
        : wrapUntrustedInput(safeRequest);
      const outcome = await this.runs.execute<CollabStep[]>({
        agentType: AgentType.BOT_LOUNGE,
        triggerType: TriggerType.SLACK_MENTION_BOT_LOUNGE,
        inputSnapshot: { request: safeRequest },
        run: async () => {
          const completion = await this.model.route({
            agentType: AgentType.BOT_LOUNGE,
            request: {
              prompt,
              systemPrompt: buildCollabPlanSystemPrompt(participants),
              outputSchema: buildCollabPlanSchema(participants),
            },
          });
          const plan = parseCollabPlan({
            text: completion.text,
            activeParticipants: participants,
          });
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

  // 보고 조회가 실패해도 계획은 세운다 — 보고는 있으면 좋은 맥락일 뿐이다.
  private async readReportContext(): Promise<string> {
    try {
      const recent = await this.reports.listSince(
        Date.now() - REPORT_CONTEXT_WINDOW_MS,
      );
      return buildReportContext(recent);
    } catch (error) {
      this.logger.warn(
        `에이전트 보고 조회 실패(보고 없이 계획): ${error instanceof Error ? error.message : String(error)}`,
      );
      return '';
    }
  }
}
