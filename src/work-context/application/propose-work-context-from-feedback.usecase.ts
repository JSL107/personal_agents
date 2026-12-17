import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import {
  PREVIEW_KIND,
  PREVIEW_STATUS,
} from '../../preview-gate/domain/preview-action.type';
import {
  WORK_CONTEXT_REPOSITORY_PORT,
  WorkContextRepositoryPort,
} from '../domain/port/work-context.repository.port';
import { WorkContextDocument } from '../domain/work-context.type';
import { WORK_CONTEXT_MAX_BYTES } from '../domain/work-context-load.type';
import { renderWorkContext } from './render-work-context';

interface ProposeFeedbackInput {
  ownerUserId: string;
  agentRunId: number;
  note: string;
  requestId: string;
}

const PREVIEW_TTL_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class ProposeWorkContextFromFeedbackUsecase {
  constructor(
    @Inject(WORK_CONTEXT_REPOSITORY_PORT)
    private readonly repository: WorkContextRepositoryPort,
    private readonly createPreview: CreatePreviewUsecase,
    private readonly config: ConfigService,
  ) {}

  async execute({
    ownerUserId,
    agentRunId,
    note,
    requestId,
  }: ProposeFeedbackInput): Promise<boolean> {
    const owner = this.config
      .get<string>('CONSOLE_OWNER_SLACK_USER_ID')
      ?.trim();
    const text = note.trim();
    if (!owner || owner !== ownerUserId) {
      return false;
    }
    if (!text) {
      return false;
    }
    const active = await this.repository.findActive({ ownerUserId });
    const document: WorkContextDocument = {
      entries: [
        ...(active?.document.entries ?? []),
        {
          text,
          source: `피드백 #${agentRunId}`,
          scope: `agent-run:${agentRunId}`,
        },
      ],
      rules: active?.document.rules ?? [],
    };
    if (
      Buffer.byteLength(renderWorkContext(document), 'utf8') >
      WORK_CONTEXT_MAX_BYTES
    ) {
      throw new Error('업무 노트 크기가 허용 한도를 초과했습니다.');
    }
    const requestKey = createHash('sha256')
      .update(`${agentRunId}\0${requestId}`)
      .digest('hex');
    const proposal = await this.repository.createFeedbackProposal({
      ownerUserId,
      requestKey,
      agentRunId,
      baseVersion: active?.version ?? 0,
      document,
    });
    const preview = await this.createPreview.execute({
      id: proposal.previewId,
      slackUserId: ownerUserId,
      kind: PREVIEW_KIND.WORK_CONTEXT_NOTE,
      payload: { proposalId: proposal.proposalId },
      previewText: `보고 #${agentRunId}에 관한 의견을 업무 노트에 추가: ${text}`,
      ttlMs: PREVIEW_TTL_MS,
    });
    const open =
      preview.status === PREVIEW_STATUS.PENDING &&
      preview.expiresAt.getTime() > Date.now();
    return open;
  }
}
