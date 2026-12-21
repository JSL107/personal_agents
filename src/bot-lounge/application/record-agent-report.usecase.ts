import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SlackService } from '../../slack/slack.service';
import {
  buildPicklePersona,
  neutralizeMentions,
  Participant,
  toReadableText,
} from '../domain/bot-lounge';
import {
  AGENT_REPORT_PORT,
  AgentReportPort,
} from '../domain/port/agent-report.port';

const REPOSTED_REPORT_LIMIT = 3_000;

interface RecordAgentReportInput {
  participant: Participant;
  text: string;
  channelId: string;
  messageTs: string;
}

// 에이전트 업무 보고를 보관하고, 피클 보고는 채널 본문에 "Pickle" 이름으로 옮겨 싣는다.
// 피클은 사용자 계정으로만 글을 써서 답안지 스레드에 보고하므로, 채널에서는 이 재게시본만 보인다.
@Injectable()
export class RecordAgentReportUsecase {
  private readonly logger = new Logger(RecordAgentReportUsecase.name);

  constructor(
    @Inject(AGENT_REPORT_PORT) private readonly reports: AgentReportPort,
    private readonly config: ConfigService,
    @Inject(forwardRef(() => SlackService))
    private readonly slack: SlackService,
  ) {}

  async execute(input: RecordAgentReportInput): Promise<void> {
    const isNew = await this.reports.record({
      report: {
        participant: input.participant,
        text: input.text,
        reportedAt: Date.now(),
      },
      messageTs: input.messageTs,
    });
    // 같은 메시지 이벤트가 다시 와도 저장·재게시는 한 번만 한다.
    if (!isNew || input.participant !== Participant.PICKLE) {
      return;
    }
    try {
      const readable = toReadableText(neutralizeMentions(input.text));
      const body = readable.slice(0, REPOSTED_REPORT_LIMIT);
      await this.slack.postMessage({
        kind: 'bot-lounge',
        target: input.channelId,
        text: `[피클 보고] ${body}`,
        persona: buildPicklePersona(
          this.config.get<string>('PICKLE_BOT_USER_ID'),
        ),
      });
    } catch (error) {
      this.logger.warn(
        `피클 보고 재게시 실패(보고는 저장됨): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
