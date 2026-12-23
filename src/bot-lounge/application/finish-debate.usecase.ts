import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { TriggerType } from '../../agent-run/domain/agent-run.type';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import {
  AgentType,
  OutputJsonSchema,
} from '../../model-router/domain/model-router.type';
import { SlackService } from '../../slack/slack.service';
import {
  buildCollabSummaryPrompt,
  buildFallbackCollabSummary,
  buildFallbackSummary,
  buildSummaryPrompt,
  DebateFinishReason,
  DebateMode,
  DebateSession,
  formatSummary,
  parseCollabSummaryOutput,
  parseSummaryOutput,
} from '../domain/bot-lounge';
import { buildCollabResultFile } from '../domain/collab-result-file';
import {
  COLLAB_RESULT_FILE_PORT,
  CollabResultFilePort,
} from '../domain/port/collab-result-file.port';

const DEBATE_SUMMARY_SCHEMA: OutputJsonSchema = {
  type: 'object',
  properties: {
    conclusion: { type: 'string', minLength: 1, maxLength: 600 },
    issues: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: { type: 'string', minLength: 1, maxLength: 150 },
    },
    decisions: {
      type: 'array',
      maxItems: 3,
      items: { type: 'string', minLength: 1, maxLength: 150 },
    },
  },
  required: ['conclusion', 'issues', 'decisions'],
  additionalProperties: false,
};

const COLLAB_SUMMARY_SCHEMA: OutputJsonSchema = {
  type: 'object',
  properties: {
    result: { type: 'string', minLength: 1, maxLength: 1_500 },
    assignments: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: { type: 'string', minLength: 1, maxLength: 200 },
    },
    approvals: {
      type: 'array',
      maxItems: 10,
      items: { type: 'string', minLength: 1, maxLength: 300 },
    },
  },
  required: ['result', 'assignments', 'approvals'],
  additionalProperties: false,
};

const NO_OPENING_NOTICE =
  '*토론 정리*\n\n참가자가 아무도 첫 입장을 내지 않아 쟁점 정리와 반박 없이 토론을 마칩니다.\n각 봇의 예약 작업과 호출 형식을 확인해 주세요.';

@Injectable()
export class FinishDebateUsecase {
  private readonly logger = new Logger(FinishDebateUsecase.name);

  constructor(
    private readonly runs: AgentRunService,
    private readonly model: ModelRouterUsecase,
    @Inject(forwardRef(() => SlackService))
    private readonly slack: SlackService,
    @Inject(COLLAB_RESULT_FILE_PORT)
    private readonly resultFile: CollabResultFilePort,
  ) {}

  async execute(session: DebateSession): Promise<void> {
    // 첫 입장이 전부 무응답으로 끝난 토론은 요약할 발언이 없으므로 모델을 부르지 않고 사유만 알린다.
    const text =
      session.finishReason === DebateFinishReason.NO_OPENING
        ? NO_OPENING_NOTICE
        : formatSummary(await this.summarize(session));
    // 스레드 게시가 실패하면 던져서 보류 큐가 다시 시도하게 한다. DM 은 그 뒤에 보내고 실패해도
    // 던지지 않는다 — 던지면 재시도가 이미 올라간 스레드 요약을 한 번 더 게시한다.
    await this.slack.postMessage({
      kind: 'bot-lounge',
      target: session.channelId,
      threadTs: session.rootTs,
      text,
    });
    const fileNotice = await this.saveResultFile({ session, report: text });
    try {
      await this.slack.postMessage({
        kind: 'bot-lounge',
        target: session.starterUserId,
        text: `${text}${fileNotice}`,
      });
    } catch (error) {
      this.logger.warn(
        `토론 요약 DM 실패(스레드에는 게시됨): ${session.debateId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // 저장에 실패해도 던지지 않는다(재시도가 스레드 요약을 중복 게시한다). 대신 DM 에 실패를 알린다.
  private async saveResultFile({
    session,
    report,
  }: {
    session: DebateSession;
    report: string;
  }): Promise<string> {
    if (session.mode !== DebateMode.COLLAB) {
      return '';
    }
    try {
      const file = buildCollabResultFile({ session, report });
      const saved = await this.resultFile.save(file);
      if (!saved) {
        return '';
      }
      return `\n\n파일 저장: \`${file.fileName}\``;
    } catch (error) {
      this.logger.warn(
        `협업 결과 파일 저장 실패: ${session.debateId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return '\n\n파일 저장에 실패했어요. 저장 폴더와 드라이브 앱 상태를 확인해 주세요.';
    }
  }

  private async summarize(session: DebateSession) {
    try {
      const outcome = await this.runs.execute({
        agentType: AgentType.BOT_LOUNGE,
        triggerType: TriggerType.SLACK_MENTION_BOT_LOUNGE,
        inputSnapshot: { debateId: session.debateId, topic: session.topic },
        run: async () => {
          const isCollab = session.mode === DebateMode.COLLAB;
          const buildPrompt = isCollab
            ? buildCollabSummaryPrompt
            : buildSummaryPrompt;
          const parseOutput = isCollab
            ? parseCollabSummaryOutput
            : parseSummaryOutput;
          const outputSchema = isCollab
            ? COLLAB_SUMMARY_SCHEMA
            : DEBATE_SUMMARY_SCHEMA;
          const completion = await this.model.route({
            agentType: AgentType.BOT_LOUNGE,
            request: { prompt: buildPrompt(session), outputSchema },
          });
          const parsed = parseOutput(completion.text);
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
      if (session.mode === DebateMode.COLLAB) {
        return buildFallbackCollabSummary(session);
      }
      return buildFallbackSummary(session);
    }
  }
}
