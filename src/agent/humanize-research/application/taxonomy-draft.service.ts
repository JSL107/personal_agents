import { Injectable, Logger } from '@nestjs/common';

import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  CanonProposal,
  HumanizeResearchProposal,
  ProposalSkipReason,
} from '../domain/humanize-research.type';
import {
  HUMANIZE_TAXONOMY_DRAFT_OUTPUT_SCHEMA,
  HUMANIZE_TAXONOMY_DRAFT_SYSTEM_PROMPT,
} from '../domain/prompt/humanize-taxonomy-draft.prompt';
import { touchedQuickRuleIds } from '../domain/proposal-gate';
import {
  buildTaxonomyDraftPrompt,
  checkRegressionCase,
  gateTaxonomyDraft,
  parseTaxonomyDraft,
} from '../domain/taxonomy-draft';
import { nextTaxonomyVersion } from '../domain/taxonomy-section';

// 2단계: canon 제안마다 같은 패턴의 strict 정본 절을 다시 쓰게 해 fast·strict 를 한 PR 로 맞춘다.
@Injectable()
export class TaxonomyDraftService {
  private readonly logger = new Logger(TaxonomyDraftService.name);

  constructor(private readonly modelRouter: ModelRouterUsecase) {}

  async draft({
    proposal,
    quickRules,
    taxonomy,
  }: {
    proposal: HumanizeResearchProposal;
    quickRules: string;
    taxonomy: string;
  }): Promise<CanonProposal | ProposalSkipReason> {
    const ruleIds = touchedQuickRuleIds({
      quickRules,
      oldString: proposal.oldString,
      newString: proposal.newString,
    });
    if (ruleIds.length === 0) {
      return ProposalSkipReason.CANON_PAIR_MISMATCH;
    }
    const text = await this.complete({ proposal, ruleIds, taxonomy });
    const draft = text === null ? null : parseTaxonomyDraft(text);
    if (draft === null) {
      return ProposalSkipReason.TAXONOMY_DRAFT_FAILED;
    }
    const gate = gateTaxonomyDraft({
      ruleIds,
      sections: draft.sections,
      taxonomy,
    });
    if ('reason' in gate) {
      return gate.reason;
    }
    const regression =
      draft.regression === null
        ? null
        : checkRegressionCase({ regression: draft.regression, ruleIds });
    const taxonomyVersion = nextTaxonomyVersion(taxonomy);
    return {
      ...proposal,
      taxonomyEdits: gate.edits,
      regression,
      taxonomyVersion,
    };
  }

  private async complete({
    proposal,
    ruleIds,
    taxonomy,
  }: {
    proposal: HumanizeResearchProposal;
    ruleIds: string[];
    taxonomy: string;
  }): Promise<string | null> {
    try {
      const completion = await this.modelRouter.route({
        agentType: AgentType.HUMANIZE_RESEARCH,
        request: {
          systemPrompt: HUMANIZE_TAXONOMY_DRAFT_SYSTEM_PROMPT,
          prompt: buildTaxonomyDraftPrompt({ proposal, ruleIds, taxonomy }),
          outputSchema: HUMANIZE_TAXONOMY_DRAFT_OUTPUT_SCHEMA,
        },
      });
      return completion.text;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(`strict 정본 초안 호출 실패: ${detail}`);
      return null;
    }
  }
}
