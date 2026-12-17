import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { App } from '@slack/bolt';

import { normalizeHumanCorrection } from '../../agent-run/domain/human-correction';
import {
  AGENT_RUN_VERDICT_REPOSITORY_PORT,
  AgentRunVerdictRepositoryPort,
} from '../../agent-run/domain/port/agent-run-verdict.repository.port';
import { ProposeWorkContextFromFeedbackUsecase } from '../../work-context/application/propose-work-context-from-feedback.usecase';
import {
  extractActionBlockId,
  extractActionTimestamp,
  extractActionUserId,
  extractInputValue,
} from '../bolt/action-body.parser';
import { SlackHandler } from '../domain/port/slack-handler.port';
import {
  parseRunVerdictNoteBlockId,
  RUN_VERDICT_NOTE_ACTION_ID,
} from '../format/run-verdict-message.builder';
import { toUserFacingErrorMessage } from './slack-handler.helper';

// 판정 댓글의 「무엇이 틀렸나」 입력칸 처리 — 누른 사람의 그 실행 부정 판정에 이유를 붙인다.
// 저장 결과는 누른 사람에게만 알린다. 실패를 조용히 넘기면 적은 이유가 반영된 줄 알고 떠난다.
@Injectable()
export class RunVerdictNoteActionHandler implements SlackHandler {
  private readonly logger = new Logger(RunVerdictNoteActionHandler.name);

  constructor(
    @Inject(AGENT_RUN_VERDICT_REPOSITORY_PORT)
    private readonly verdictRepository: AgentRunVerdictRepositoryPort,
    @Optional()
    private readonly proposeWorkContext?: ProposeWorkContextFromFeedbackUsecase,
  ) {}

  register(app: App): void {
    app.action(RUN_VERDICT_NOTE_ACTION_ID, async ({ ack, body, respond }) => {
      await ack();
      const agentRunId = parseRunVerdictNoteBlockId(extractActionBlockId(body));
      const slackUserId = extractActionUserId(body);
      const typed = extractInputValue(body);
      const requestId = extractActionTimestamp(body);
      if (agentRunId === null || !slackUserId) {
        this.logger.warn(
          '판정 이유 입력 해석 실패 — block_id / 사용자 누락, 저장하지 않음.',
        );
        return;
      }
      if (typed === null) {
        this.logger.warn(
          '판정 이유 입력 해석 실패 — 입력값 누락, 저장하지 않음.',
        );
        return;
      }
      const note = normalizeHumanCorrection(typed);
      try {
        const updated = await this.verdictRepository.recordNote({
          agentRunId,
          slackUserId,
          note,
        });
        this.logger.log(
          `판정 이유 저장 — agentRunId=${agentRunId} ${updated}줄 (${note.length}자)`,
        );
        const proposalMessage = await this.proposeFeedback({
          updated,
          note,
          agentRunId,
          slackUserId,
          requestId,
        });
        const reply = [replyOf({ updated, note }), proposalMessage]
          .filter(Boolean)
          .join(' ');
        await respond({
          response_type: 'ephemeral',
          replace_original: false,
          text: reply,
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `판정 이유 저장 실패 — agentRunId=${agentRunId}: ${message}`,
        );
        await respond({
          response_type: 'ephemeral',
          replace_original: false,
          text: `이유 저장 실패: ${toUserFacingErrorMessage(error)}`,
        });
      }
    });
  }

  private async proposeFeedback({
    updated,
    note,
    agentRunId,
    slackUserId,
    requestId,
  }: ProposeFeedbackInput): Promise<string | null> {
    if (!updated || !note) {
      return null;
    }
    if (!this.proposeWorkContext) {
      return null;
    }
    if (!requestId) {
      return '이유는 저장했지만 요청을 식별할 수 없어 업무 노트 제안은 만들지 못했어요.';
    }
    try {
      const created = await this.proposeWorkContext.execute({
        ownerUserId: slackUserId,
        agentRunId,
        note,
        requestId,
      });
      if (created) {
        return '업무 노트 변경 제안은 콘솔 대시보드의 승인 대기에서 확인해 주세요.';
      }
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `업무 노트 제안 생성 실패 — agentRunId=${agentRunId}: ${message}`,
      );
      return '이유는 저장했지만 업무 노트 제안은 만들지 못했어요.';
    }
  }
}

interface ProposeFeedbackInput {
  updated: number;
  note: string;
  agentRunId: number;
  slackUserId: string;
  requestId: string | null;
}

interface ReplyInput {
  updated: number;
  note: string;
}

const replyOf = ({ updated, note }: ReplyInput): string => {
  if (updated === 0) {
    return '아직 👎(헛다리·지어낸 것) 판정이 없어 이유를 붙이지 않았어요. 버튼을 먼저 누른 뒤 다시 적어 주세요.';
  }
  if (note.length === 0) {
    return '적어 둔 이유를 지웠어요.';
  }
  return '이유를 저장했어요. 다음 날 같은 보고를 만들 때 반영됩니다.';
};
