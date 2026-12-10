import { Injectable } from '@nestjs/common';

import {
  DOC_EXCERPT_MAX_CHARS,
  DocTarget,
  extractDocSection,
} from '../domain/doc-section';
import {
  precheckEdits,
  REQUIRED_RUBRIC_KEYS,
  simulateEdits,
} from '../domain/docs-audit-rubric';
import { RubricItemKey } from '../domain/docs-audit-rubric.type';
import {
  ChangedSotFilesPort,
  DeterministicDocsCheckPort,
  DocEdit,
  DocsAuditPort,
  DocsAuditResult,
  DocsJudgePort,
  DocsRevisionPort,
  DocsRevisionProposal,
} from '../domain/port/docs-audit.port';
import { buildSotDiffContext, SOT_DIFF_MAX_CHARS } from '../domain/sot-context';

// 코드/문서 발췌 로더 — 테스트 주입용. 실제 구현은 모듈에서 fs.readFile 래퍼 주입.
export type DocExcerptReader = (filePath: string) => Promise<string>;

// 문서 드리프트를 일으키는 SoT → 대조/수정 대상 문서(hand-curated) 매핑.
// 운영 상세(에이전트 목록·환경변수·모델 라우팅)는 README 가 아니라 OPERATIONS.md 에 있다.
// README 는 소개 문서라 SoT 변경을 따라 고치지 않는다. 생성 카탈로그(agent-catalog/env-catalog)는 Layer1 담당이라 제외.
// 판정 모델에는 문서 전체가 아니라 해당 절만 넘긴다 — 앞에서부터 자르면 뒤쪽 절(환경변수)이 통째로 빠졌다.
export const SOT_TO_DOC: Readonly<Record<string, DocTarget>> = {
  'src/agent-registry/agent-registry.ts': {
    doc: 'OPERATIONS.md',
    section: '### 에이전트 목록',
  },
  'src/config/app.config.ts': {
    doc: 'OPERATIONS.md',
    section: '## 환경변수',
  },
  'src/model-router/application/model-router.usecase.ts': {
    doc: 'OPERATIONS.md',
    section: '### 기반 — Model Router · AgentRun · Preview Gate',
  },
};

interface BestProposal {
  edits: DocEdit[];
  rationale: string;
  score: number;
  failedRequired: RubricItemKey[];
}

// 한 파일의 판정 재료 — 회차가 바뀌어도 그대로다.
interface AuditContext {
  targetDoc: string;
  sotContext: string;
  docExcerpt: string;
  // 원문 유일성은 발췌(8000자)가 아니라 문서 전체로 본다 — 적용기와 같은 기준.
  fullDoc: string;
}

// 회차 하나의 제안과 순위. 순위가 낮을수록 낫다 — 평가까지 간 회차는 실패한 필수 항목 수,
// 사전검사에서 떨어진 회차는 그보다 하나 더 많게 친다(적용조차 안 되는 편집이라 평가받은 어떤 회차보다 나쁘다).
interface RankedProposal {
  proposal: BestProposal;
  rank: number;
}

interface IterationState {
  context: AuditContext;
  remaining: number;
  feedback: string | undefined;
  best: RankedProposal | null;
  // 직전 회차의 순위. 첫 회차는 비교 대상이 없어 무한대.
  previousRank: number;
}

interface JudgeRoundParams {
  context: AuditContext;
  edits: DocEdit[];
}

interface JudgeRoundResult {
  pass: boolean;
  score: number;
  failedRequired: RubricItemKey[];
  feedback: string;
  rank: number;
}

interface FinishUnconfirmedParams {
  context: AuditContext;
  best: RankedProposal | null;
}

interface AuditOneFileParams {
  sotFile: string;
  // 대상 문서별로, 앞서 확정된 제안의 편집까지 반영한 내용. 적용기는 같은 문서의 확정 제안을
  // 합쳐 순서대로 적용하므로, 다음 제안의 사전검사도 그 결과 위에서 해야 한다.
  docState: Map<string, string>;
}

interface ToProposalParams {
  filePath: string;
  best: BestProposal;
  confirmed: boolean;
}

const PRECHECK_FAILED_RANK = REQUIRED_RUBRIC_KEYS.length + 1;

const toProposal = ({
  filePath,
  best,
  confirmed,
}: ToProposalParams): DocsRevisionProposal => ({
  filePath,
  ...best,
  confirmed,
});

// 미확정으로 끝날 때 남길 제안 — 마지막 회차가 아니라 순위가 가장 나았던 회차.
// 같으면 피드백을 더 반영한 뒤 회차를 남긴다.
const pickBetter = ({ best, candidate }: PickBetterParams): RankedProposal => {
  if (!best) {
    return candidate;
  }
  if (candidate.rank <= best.rank) {
    return candidate;
  }
  return best;
};

interface PickBetterParams {
  best: RankedProposal | null;
  candidate: RankedProposal;
}

@Injectable()
export class RunDocsAuditUseCase implements DocsAuditPort {
  constructor(
    private readonly checker: DeterministicDocsCheckPort,
    private readonly gitFiles: ChangedSotFilesPort,
    private readonly judge: DocsJudgePort,
    private readonly readExcerpt: DocExcerptReader,
    private readonly maxFiles: number = 5,
    private readonly maxIterations: number = 3,
    private readonly revisionApplier: DocsRevisionPort,
    private readonly readFullDoc: DocExcerptReader,
  ) {}

  async runAudit(): Promise<DocsAuditResult> {
    const deterministic = await this.checker.check();
    const files = await this.gitFiles.recentlyChangedSotFiles(this.maxFiles);
    // 매핑이 없는 SoT 는 판정 루프의 첫 분기에서 빠져 LLM 을 한 번도 부르지 않는다.
    // 후보 수를 이 필터 **전** 값으로 세면 흔적(AutopilotTaskTrace)이 "후보가 있었으니
    // LLM 을 불렀다" 고 잘못 적어, 정작 가리려던 원인("판정 대상이 없었다")을 덮는다.
    const judgeTargets = files.filter(
      (sotFile) => SOT_TO_DOC[sotFile] !== undefined,
    );

    const proposals: DocsRevisionProposal[] = [];
    const docState = new Map<string, string>();
    for (const sotFile of judgeTargets) {
      const proposal = await this.auditOneFile({ sotFile, docState });
      if (proposal) {
        proposals.push(proposal);
      }
    }
    const confirmed = proposals.filter((proposal) => proposal.confirmed);
    const revision =
      confirmed.length > 0
        ? await this.revisionApplier.buildRevision(confirmed)
        : null;
    return {
      deterministic,
      proposals,
      revision,
      candidateFileCount: judgeTargets.length,
    };
  }

  // SoT 는 최근 변경분을 넘긴다. diff 를 못 구하면(기준 커밋 없음·git 실패) 예전처럼 파일 앞부분으로 돌아간다.
  private async readSotContext(sotFile: string): Promise<string> {
    const diff = await this.gitFiles.recentSotDiff(sotFile);
    if (diff.trim().length === 0) {
      return await this.readExcerpt(sotFile);
    }
    const context = buildSotDiffContext({
      sotFile,
      diff,
      maxChars: SOT_DIFF_MAX_CHARS,
    });
    return context;
  }

  // 한 파일에 대한 optimizer↔evaluator 자기수정 루프. 종료 조건은 iterate 한 곳에 다 보인다.
  private async auditOneFile({
    sotFile,
    docState,
  }: AuditOneFileParams): Promise<DocsRevisionProposal | null> {
    const sotContext = await this.readSotContext(sotFile);
    const target = SOT_TO_DOC[sotFile];
    if (!target) {
      return null; // 매핑 없는 SoT 는 skip
    }
    const targetDoc = target.doc;
    const fullDoc =
      docState.get(targetDoc) ?? (await this.readFullDoc(targetDoc));
    // 앞선 SoT 의 확정 제안이 반영된 문서에서 자른다 — 판정 모델이 보는 본문과 적용 기준이 같아진다.
    const docExcerpt = extractDocSection({
      fullDoc,
      heading: target.section,
      maxChars: DOC_EXCERPT_MAX_CHARS,
    });
    const proposal = await this.iterate({
      context: { targetDoc, sotContext, docExcerpt, fullDoc },
      remaining: this.maxIterations,
      feedback: undefined,
      best: null,
      previousRank: Number.POSITIVE_INFINITY,
    });
    if (proposal?.confirmed) {
      const applied = simulateEdits({ fullDoc, edits: proposal.edits });
      docState.set(targetDoc, applied.content);
    }
    return proposal;
  }

  // 회차 하나를 돌고, 끝나지 않았으면 다음 회차로 넘어간다. 종료 조건:
  // - 고칠 게 없음 → null (제안 없음).
  // - 필수 채점 항목 모두 통과 → 확정.
  // - 순위가 직전보다 나아지지 않음(정체) 또는 반복 상한 → 가장 나았던 회차를 미확정으로.
  // 쿼터 예외는 judge.* 가 throw 하면 그대로 전파되어 루프가 끊긴다.
  private async iterate({
    context,
    remaining,
    feedback,
    best,
    previousRank,
  }: IterationState): Promise<DocsRevisionProposal | null> {
    if (remaining === 0) {
      return this.finishUnconfirmed({ context, best });
    }
    const optimized = await this.judge.optimize({
      filePath: context.targetDoc,
      codeContext: context.sotContext,
      docExcerpt: context.docExcerpt,
      evaluatorFeedback: feedback,
    });
    if (!optimized.needsRevision) {
      return null;
    }

    const round = await this.judgeRound({ context, edits: optimized.edits });
    const candidate: BestProposal = {
      edits: optimized.edits,
      rationale: optimized.rationale,
      score: round.score,
      failedRequired: round.failedRequired,
    };
    if (round.pass) {
      return toProposal({
        filePath: context.targetDoc,
        best: candidate,
        confirmed: true,
      });
    }
    const nextBest = pickBetter({
      best,
      candidate: { proposal: candidate, rank: round.rank },
    });
    if (round.rank >= previousRank) {
      return this.finishUnconfirmed({ context, best: nextBest });
    }
    return this.iterate({
      context,
      remaining: remaining - 1,
      feedback: round.feedback,
      best: nextBest,
      previousRank: round.rank,
    });
  }

  private finishUnconfirmed({
    context,
    best,
  }: FinishUnconfirmedParams): DocsRevisionProposal | null {
    if (!best) {
      return null;
    }
    return toProposal({
      filePath: context.targetDoc,
      best: best.proposal,
      confirmed: false,
    });
  }

  // 결정론 사전검사가 먼저다. 걸리면 평가자를 부르지 않고, 필수 항목 전부 실패로 센다.
  private async judgeRound({
    context,
    edits,
  }: JudgeRoundParams): Promise<JudgeRoundResult> {
    const precheckFailures = precheckEdits({ fullDoc: context.fullDoc, edits });
    if (precheckFailures.length > 0) {
      return {
        pass: false,
        score: 0,
        failedRequired: [...REQUIRED_RUBRIC_KEYS],
        feedback: precheckFailures.join('\n'),
        rank: PRECHECK_FAILED_RANK,
      };
    }
    const verdict = await this.judge.evaluate({
      filePath: context.targetDoc,
      codeContext: context.sotContext,
      docExcerpt: context.docExcerpt,
      editsSummary: summarizeEdits(edits),
    });
    return {
      pass: verdict.pass,
      score: verdict.score,
      failedRequired: verdict.failedRequired,
      feedback: verdict.feedback,
      rank: verdict.failedRequired.length,
    };
  }
}

// edits 를 evaluator 가 읽을 텍스트로 요약.
function summarizeEdits(
  edits: { oldString: string; newString: string }[],
): string {
  return edits
    .map((e, i) => `#${i + 1}\n- old:\n${e.oldString}\n- new:\n${e.newString}`)
    .join('\n\n');
}
