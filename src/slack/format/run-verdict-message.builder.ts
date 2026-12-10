import {
  CORRECTION_CONSUMED_FACETS,
  HUMAN_CORRECTION_MAX_CHARS,
} from '../../agent-run/domain/human-correction';
import {
  getRunVerdictHeading,
  getRunVerdictLabel,
  isAllowedRunVerdict,
  isRunVerdictFacet,
  RUN_VERDICT_FACETS,
  RunVerdictFacet,
} from '../../agent-run/domain/run-verdict';
import { SlackBlock } from './message-blocks.builder';

// 버튼마다 action_id 가 다르다(한 actions 블록 안에서 action_id 는 겹칠 수 없다). 핸들러는
// 이 접두사로 한 번에 받는다.
export const RUN_VERDICT_ACTION_PREFIX = 'run_verdict:';
export const RUN_VERDICT_ACTION_PATTERN = /^run_verdict:/;

// 알림용 대체 문구. 머리는 댓글의 축이 정한다 — 같은 버튼 틀을 저녁 회고·PO 대행·아침 계획이 같이 쓴다.
export const buildRunVerdictFallbackText = (
  facets: RunVerdictFacet[],
): string => `${getRunVerdictHeading(facets)} — 누른 것만 판정으로 셉니다.`;

// 인용 블록 — 판정 대상 문장을 댓글 머리에 싣는다. 누른 뒤 다시 그릴 때 서버에는 그 문장이
// 없으므로(버튼 값에 본문을 싣지 않는다), 핸들러가 원래 메시지에서 이 block_id 의 텍스트를
// 그대로 되읽어 넘긴다. 그래서 인용은 이미 만들어진 mrkdwn 으로 오간다 — 평문으로 되받아
// 다시 이스케이프하면 `&amp;` 가 `&amp;amp;` 로 불어난다.
export const RUN_VERDICT_QUOTE_BLOCK_ID = 'run-verdict-quote';
// 스레드 댓글 머리라 두세 줄 안에서 끝나야 한다. 넘으면 자르고 말줄임을 붙인다.
const RUN_VERDICT_QUOTE_MAX_CHARS = 200;

// `label` 은 인용 머리 이름(`getRunVerdictQuoteLabel`). 없으면 인용만 싣는다.
export const formatRunVerdictQuote = (
  quote: string | undefined,
  label?: string,
): string | undefined => {
  const trimmed = quote?.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return undefined;
  }
  const clipped =
    trimmed.length > RUN_VERDICT_QUOTE_MAX_CHARS
      ? `${trimmed.slice(0, RUN_VERDICT_QUOTE_MAX_CHARS)}…`
      : trimmed;
  const escaped = clipped
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return label ? `*${label}*\n> ${escaped}` : `> ${escaped}`;
};

// 버튼을 누른 action body 의 원래 판정 댓글에서 인용 블록의 mrkdwn 을 되읽는다. 없거나 모양이
// 다르면 undefined — 인용 없이 다시 그린다(판정 저장은 이미 끝났으니 인용 하나로 갱신을 막지 않는다).
export const readRunVerdictQuote = (
  blocks: SlackBlock[] | undefined,
): string | undefined => {
  const found = blocks?.find(
    (block) => block.block_id === RUN_VERDICT_QUOTE_BLOCK_ID,
  );
  const text = (found?.text as { text?: unknown } | undefined)?.text;
  if (typeof text !== 'string' || text.length === 0) {
    return undefined;
  }
  return text;
};

// 버튼 값 — 슬랙이 그대로 되돌려 주는 입력이다. 사람 이름·본문은 싣지 않는다(설계 §3 공통 규칙).
// `facets` 는 이 댓글에 나간 축 목록이다. 누른 뒤 댓글을 다시 그릴 때 "아쉬운 점이 비어 축 ① 을
// 내지 않은 날" 을 되살리지 않으려면 처음 낸 축을 알아야 하는데, 서버에는 그 기록이 없다.
interface RunVerdictButtonValue {
  agentRunId: number;
  facet: RunVerdictFacet;
  verdict: string;
  facets: RunVerdictFacet[];
}

export type RunVerdictSelection = RunVerdictButtonValue;

// 한 사람이 한 축에 내린 판정.
export interface RunVerdictChoice {
  slackUserId: string;
  verdict: string;
}

// 실행 하나에 내려진 판정 — 축마다 누른 사람 모두. 메시지는 채널에 하나라 누른 사람을 다 적는다.
export type RunVerdictChoices = ReadonlyMap<
  RunVerdictFacet,
  RunVerdictChoice[]
>;

// 축마다 "물음 + 상태" 줄의 block_id. 누른 뒤 핸들러가 메시지에서 이 줄만 찾아 상태를 다시 쓴다 —
// 한 메시지에 실행이 여럿 실린 옛 주간 카드(2026-11 제거, 이미 나간 메시지는 남아 있다)도 같은 방식으로 갱신된다.
const RUN_VERDICT_STATUS_BLOCK_ID_PATTERN = /^run-verdict-status:(\d+):(\w+)$/;

export interface RunVerdictStatusTarget {
  agentRunId: number;
  facet: RunVerdictFacet;
}

const toRunVerdictStatusBlockId = ({
  agentRunId,
  facet,
}: RunVerdictStatusTarget): string =>
  `run-verdict-status:${agentRunId}:${facet}`;

interface RunVerdictStatusInput {
  facet: RunVerdictFacet;
  chosen: RunVerdictChoice[];
}

// 판정 전이면 물음만 둔다. "판정 전" 꼬리표는 읽을 거리만 늘렸다.
const formatRunVerdictStatus = ({
  facet,
  chosen,
}: RunVerdictStatusInput): string => {
  const question = `*${RUN_VERDICT_FACETS[facet].question}*`;
  if (chosen.length === 0) {
    return question;
  }
  const picked = chosen
    .map(
      ({ slackUserId, verdict }) =>
        `${getRunVerdictLabel(facet, verdict)} <@${slackUserId}>`,
    )
    .join(' · ');
  return `${question}\n✅ 판정됨: ${picked} _(바꾸려면 다시 누르기)_`;
};

interface RunVerdictFacetBlocksInput extends RunVerdictStatusInput {
  agentRunId: number;
  // 버튼 값에 함께 싣는, 이 메시지에 나간 실행의 축 목록(RunVerdictButtonValue.facets).
  facets: RunVerdictFacet[];
}

const buildRunVerdictFacetBlocks = ({
  agentRunId,
  facet,
  facets,
  chosen,
}: RunVerdictFacetBlocksInput): SlackBlock[] => {
  const buttons = Object.entries(RUN_VERDICT_FACETS[facet].verdicts).map(
    ([verdict, label]) => ({
      type: 'button',
      action_id: `${RUN_VERDICT_ACTION_PREFIX}${facet}:${verdict}`,
      text: { type: 'plain_text', text: label },
      value: JSON.stringify({ agentRunId, facet, verdict, facets }),
    }),
  );
  return [
    {
      type: 'section',
      block_id: toRunVerdictStatusBlockId({ agentRunId, facet }),
      text: { type: 'mrkdwn', text: formatRunVerdictStatus({ facet, chosen }) },
    },
    {
      type: 'actions',
      block_id: `run-verdict:${agentRunId}:${facet}`,
      elements: buttons,
    },
  ];
};

interface RunVerdictBlocksInput {
  agentRunId: number;
  facets: RunVerdictFacet[];
  // `formatRunVerdictQuote` 결과 또는 원래 댓글에서 되읽은 값. 없으면 인용 블록을 내지 않는다.
  quoteMrkdwn?: string;
  // 이미 내린 판정. 댓글은 채널에 하나라 누른 사람 모두를 적는다.
  verdicts: RunVerdictChoices;
}

export const buildRunVerdictBlocks = ({
  agentRunId,
  facets,
  verdicts,
  quoteMrkdwn,
}: RunVerdictBlocksInput): SlackBlock[] => {
  const heading: SlackBlock = {
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: `*${getRunVerdictHeading(facets)}* — 누른 것만 판정으로 셉니다.`,
    },
  };
  const quote: SlackBlock[] = quoteMrkdwn
    ? [
        {
          type: 'section',
          block_id: RUN_VERDICT_QUOTE_BLOCK_ID,
          text: { type: 'mrkdwn', text: quoteMrkdwn },
        },
      ]
    : [];
  const facetBlocks = facets.flatMap((facet) =>
    buildRunVerdictFacetBlocks({
      agentRunId,
      facet,
      facets,
      chosen: verdicts.get(facet) ?? [],
    }),
  );
  const readsNote = facets.some((facet) =>
    CORRECTION_CONSUMED_FACETS.includes(facet),
  );
  const note = readsNote ? [buildRunVerdictNoteBlock(agentRunId)] : [];
  return [heading, ...quote, ...facetBlocks, ...note];
};

// 부정 판정의 「무엇이 틀렸나」 한 줄. 버튼만으로는 다음 생성이 무엇을 고칠지 몰랐다(2026-12-10 피드백).
// 모달이 아니라 댓글 위 입력칸인 이유는 경력 맥락 입력칸(career-context-input.builder)과 같다 — 적은 값이
// 곧 결과라 view_submission 배선이 필요 없다. 실행 하나에 칸 하나 — 이유는 그 실행의 부정 판정 전부에 붙는다.
// action_id 는 판정 버튼 패턴(`run_verdict:`)에 걸리지 않게 콜론 없이 둔다.
export const RUN_VERDICT_NOTE_ACTION_ID = 'run_verdict_note';
const RUN_VERDICT_NOTE_BLOCK_ID_PATTERN = /^run-verdict-note:(\d+)$/;

const buildRunVerdictNoteBlock = (agentRunId: number): SlackBlock => ({
  type: 'input',
  block_id: `run-verdict-note:${agentRunId}`,
  // 메시지 안의 input 은 제출 버튼이 없다. 이 값이 없으면 적어도 전달되지 않는다.
  dispatch_action: true,
  label: {
    type: 'plain_text',
    text: '👎 를 눌렀다면 무엇이 틀렸나요? (선택)',
  },
  element: {
    type: 'plain_text_input',
    action_id: RUN_VERDICT_NOTE_ACTION_ID,
    max_length: HUMAN_CORRECTION_MAX_CHARS,
    placeholder: {
      type: 'plain_text',
      text: '예: 이미 머지한 PR 을 오늘 할 일로 올렸다',
    },
    dispatch_action_config: { trigger_actions_on: ['on_enter_pressed'] },
  },
  hint: {
    type: 'plain_text',
    text: '적고 Enter 를 누르면 저장되고, 다음 날 같은 보고를 만들 때 반영됩니다.',
  },
});

// 입력 이벤트의 block_id 에서 실행 id 를 복원한다. 형식이 다르면 null — 다른 블록의 이벤트를 처리하지 않게.
export const parseRunVerdictNoteBlockId = (
  blockId: string | null,
): number | null => {
  if (blockId === null) {
    return null;
  }
  const matched = RUN_VERDICT_NOTE_BLOCK_ID_PATTERN.exec(blockId);
  if (!matched) {
    return null;
  }
  const agentRunId = Number(matched[1]);
  if (!Number.isSafeInteger(agentRunId) || agentRunId <= 0) {
    return null;
  }
  return agentRunId;
};

const parseRunVerdictStatusBlockId = (
  blockId: unknown,
): RunVerdictStatusTarget | undefined => {
  if (typeof blockId !== 'string') {
    return undefined;
  }
  const matched = RUN_VERDICT_STATUS_BLOCK_ID_PATTERN.exec(blockId);
  if (!matched || !isRunVerdictFacet(matched[2])) {
    return undefined;
  }
  return { agentRunId: Number(matched[1]), facet: matched[2] };
};

// 메시지에 실린 상태 줄 전부. 비어 있으면 상태 줄 block_id 를 달기 전(2026-10-28 이전)에 나간 댓글이다.
export const readRunVerdictStatusTargets = (
  blocks: SlackBlock[],
): RunVerdictStatusTarget[] => {
  const targets = blocks.map((block) =>
    parseRunVerdictStatusBlockId(block.block_id),
  );
  return targets.filter(
    (target): target is RunVerdictStatusTarget => target !== undefined,
  );
};

interface RefreshRunVerdictStatusesInput {
  blocks: SlackBlock[];
  // 실행 id → 그 실행에 내려진 판정.
  verdictsByRun: ReadonlyMap<number, RunVerdictChoices>;
}

// 상태 줄만 원장 값으로 다시 쓰고 나머지 블록(머리·인용·버튼)은 그대로 둔다. 상태 줄을 전부 다시
// 쓰므로 action body 의 메시지가 직전 갱신보다 오래된 사본이어도 결과는 최신이다.
export const refreshRunVerdictStatuses = ({
  blocks,
  verdictsByRun,
}: RefreshRunVerdictStatusesInput): SlackBlock[] =>
  blocks.map((block) => {
    const target = parseRunVerdictStatusBlockId(block.block_id);
    if (!target) {
      return block;
    }
    const chosen = verdictsByRun.get(target.agentRunId)?.get(target.facet);
    const text = formatRunVerdictStatus({
      facet: target.facet,
      chosen: chosen ?? [],
    });
    return { ...block, text: { type: 'mrkdwn', text } };
  });

// 허용 목록 밖이면 null — 저장하지 않는다. 버튼 값은 클라이언트에서 온 입력이다.
export const parseRunVerdictValue = (
  raw: string | null,
): RunVerdictSelection | null => {
  if (!raw) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const { agentRunId, facet, verdict, facets } = parsed as Record<
    string,
    unknown
  >;
  if (
    typeof agentRunId !== 'number' ||
    !Number.isSafeInteger(agentRunId) ||
    agentRunId <= 0 ||
    !isRunVerdictFacet(facet) ||
    !isAllowedRunVerdict(facet, verdict) ||
    !Array.isArray(facets) ||
    !facets.every(isRunVerdictFacet) ||
    !facets.includes(facet)
  ) {
    return null;
  }
  return { agentRunId, facet, verdict, facets: [...new Set(facets)] };
};
