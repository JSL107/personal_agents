import {
  WorkContextRule,
  WorkContextRuleEffect,
  WorkContextRuleSignal,
  WorkContextScope,
} from './work-context.type';
import {
  WorkClassificationInput,
  WorkDisposition,
  WorkDispositionTurn,
  WorkOwnership,
} from './work-disposition.type';

export const classifyWorkContext = (
  input: WorkClassificationInput,
): WorkDisposition => {
  const { correction, signalRevision, observed } = input;
  const correctionApplies =
    correction && signalRevision === correction.signalRevision;
  if (correctionApplies && signalRevision) {
    if (correction.ownership !== WorkOwnership.MINE || !observed) {
      return {
        ownership: correction.ownership,
        turn: WorkDispositionTurn.UNKNOWN,
        observed,
      };
    }
    return { ownership: correction.ownership, turn: correction.turn, observed };
  }
  const ownership = classifyOwnership(input);
  if (ownership !== WorkOwnership.MINE || !observed) {
    return { ownership, turn: WorkDispositionTurn.UNKNOWN, observed };
  }
  if (input.ownerActionRequired) {
    return { ownership, turn: WorkDispositionTurn.MY_ACTION, observed };
  }
  if (input.reviewRequested) {
    return { ownership, turn: WorkDispositionTurn.WAITING_APPROVAL, observed };
  }
  return { ownership, turn: WorkDispositionTurn.UNKNOWN, observed };
};

const classifyOwnership = (input: WorkClassificationInput): WorkOwnership => {
  const effects = input.rules
    .filter((rule) => matchesRule({ rule, input }))
    .map((rule) => rule.effect);
  const mineRule = effects.includes(WorkContextRuleEffect.MINE);
  const otherRule = effects.includes(WorkContextRuleEffect.NOT_MINE);
  if (mineRule && otherRule) {
    return WorkOwnership.UNKNOWN;
  }
  if (mineRule) {
    return WorkOwnership.MINE;
  }
  if (otherRule) {
    return WorkOwnership.NOT_MINE;
  }
  if (input.personalRepository) {
    return WorkOwnership.MINE;
  }
  const mine = input.authoredByOwner || input.assignedToOwner;
  if (mine && input.confirmedOtherOwner) {
    return WorkOwnership.UNKNOWN;
  }
  if (mine) {
    return WorkOwnership.MINE;
  }
  if (input.confirmedOtherOwner) {
    return WorkOwnership.NOT_MINE;
  }
  return WorkOwnership.UNKNOWN;
};

interface RuleMatchInput {
  rule: WorkContextRule;
  input: WorkClassificationInput;
}

const matchesRule = ({ rule, input }: RuleMatchInput): boolean => {
  if (rule.exceptions.includes(input.itemId)) {
    return false;
  }
  if (rule.expiresAt !== null) {
    const expiry = Date.parse(rule.expiresAt);
    const now = Date.parse(input.now);
    const hasValidDates = Number.isFinite(expiry) && Number.isFinite(now);
    if (!hasValidDates || expiry <= now) {
      return false;
    }
  }
  if (rule.scope === WorkContextScope.REPOSITORY) {
    if (!input.repository || !rule.scopeKey) {
      return false;
    }
    if (rule.scopeKey.toLowerCase() !== input.repository.toLowerCase()) {
      return false;
    }
  }
  if (rule.scope === WorkContextScope.PROJECT) {
    if (!input.project || !rule.scopeKey) {
      return false;
    }
    if (rule.scopeKey !== input.project) {
      return false;
    }
  }
  if (rule.scope === WorkContextScope.GLOBAL && rule.scopeKey !== null) {
    return false;
  }
  if (rule.signal === WorkContextRuleSignal.ALWAYS) {
    return true;
  }
  if (!input.observed) {
    return false;
  }
  if (rule.signal === WorkContextRuleSignal.AUTHORED_BY_OWNER) {
    return input.authoredByOwner;
  }
  if (rule.signal === WorkContextRuleSignal.ASSIGNED_TO_OWNER) {
    return input.assignedToOwner;
  }
  return false;
};
