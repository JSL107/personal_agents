import {
  PrGlance,
  PrGlanceChange,
  PrGlanceScene,
  PrGlanceStep,
} from '../../agent/code-reviewer/domain/pr-glance.type';

// 그림 한 줄의 폭(한글 1, 영문·숫자·공백 0.6). mermaid 기본 폭에서는 낱말 가운데서 줄이 바뀌어 끝 글자만
// 넘어가므로("승인한 / 다") 띄어쓰기에서 미리 끊고, 그 줄이 다시 접히지 않게 wrappingWidth 를 넓힌다.
const LINE_MAX_WIDTH = 20;
const LINE_WIDTHS = Array.from(
  { length: LINE_MAX_WIDTH },
  (_, index) => index + 1,
);
const MERMAID_INIT =
  '%%{init: {"flowchart": {"wrappingWidth": 400, "useMaxWidth": true}}}%%';

const toEntity = (character: string): string => `&#${character.charCodeAt(0)};`;

// 모델이 쓴 글을 마크다운 안에서 글자로만 보이게 한다. HTML·표식·표·강조·코드 구분자는 문자 참조로 바꾸고,
// 멘션·이슈 번호·주소는 폭 없는 공백을 끼워 GitHub 이 알림이나 링크로 만들지 못하게 한다.
const toMarkdownText = (text: string): string => {
  const escaped = text
    .replace(/[&<>\\`*_~[\]|#]/g, toEntity)
    // GitHub 은 문자 참조를 푼 뒤에 $…$ 를 수식으로 바꾼다(변환 API 로 확인).
    .replace(/\$/g, '＄')
    .replace(/&#35;(?=\d)/g, '&#35;&#8203;')
    .replace(/@/g, '@&#8203;')
    .replace(/:\/\//g, ':&#8203;//')
    .replace(/www\./gi, (match) => `${match.slice(0, 3)}&#8203;.`);
  return escaped;
};

// mermaid 문법으로 읽힐 문자는 모양이 같은 전각 문자로 바꾼다. 문자 참조(#quot;)는 mermaid 가 다시 해석한다.
const MERMAID_LOOKALIKES: Record<string, string> = {
  '"': '”',
  '`': '’',
  '<': '＜',
  '>': '＞',
  '&': '＆',
  '#': '＃',
  '%': '％',
  '{': '｛',
  '}': '｝',
  '\\': '＼',
  ';': '；',
  '*': '＊',
  $: '＄',
};

const widthOf = (text: string): number =>
  [...text].reduce(
    (width, character) => width + (character.charCodeAt(0) < 0x80 ? 0.6 : 1),
    0,
  );

interface WrapAtInput {
  text: string;
  width: number;
}

const wrapAt = ({ text, width }: WrapAtInput): string[] => {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const joined = [lines.at(-1), word].filter(Boolean).join(' ');
    if (lines.length > 0 && widthOf(joined) <= width) {
      lines[lines.length - 1] = joined;
    } else {
      lines.push(word);
    }
  }
  return lines;
};

// 줄 수는 최대 폭으로 끊을 때와 같게 두고, 그 안에서 가장 좁은 폭을 골라 끝 낱말 하나만 남지 않게 한다.
const wrapWords = (text: string): string[] => {
  const widest = wrapAt({ text, width: LINE_MAX_WIDTH });
  const balanced = LINE_WIDTHS.map((width) => wrapAt({ text, width })).find(
    (lines) => lines.length === widest.length,
  );
  return balanced ?? widest;
};

const toNodeLabel = (text: string): string => {
  const plain = text
    .replace(
      /["`<>&#%{}\\;*$]/g,
      (character) => MERMAID_LOOKALIKES[character] ?? ' ',
    )
    // 맨 앞의 "1. "·"- " 는 mermaid 가 목록으로 읽어 오류 문구를 그린다.
    .replace(/^(\d+)\. /, '$1) ')
    .replace(/^[-+] /, '');
  const label = wrapWords(plain).join('<br/>');
  return label;
};

interface BuildBranchInput {
  id: string;
  label: string;
  arrow: string;
  steps: PrGlanceStep[];
}

const buildBranch = ({ id, label, arrow, steps }: BuildBranchInput): string => {
  const texts = steps.map(({ emoji, text }) =>
    toNodeLabel(`${emoji} ${text}`.trim()),
  );
  const shown = texts.length === 0 ? ['확인 못 함'] : texts;
  const nodes = shown.map((text, index) => `${id}${index}["${text}"]`);
  const chain = ['S', `${id}(["<b>${label}</b>"])`, ...nodes];
  return `  ${chain.join(` ${arrow} `)}`;
};

const buildSceneLines = (scene: PrGlanceScene): string[] => [
  '',
  `**${toMarkdownText(scene.title)}**`,
  '',
  '```mermaid',
  MERMAID_INIT,
  'flowchart TB',
  `  S["${toNodeLabel(scene.situation)}"]`,
  buildBranch({ id: 'B', label: '이전', arrow: '-->', steps: scene.before }),
  buildBranch({ id: 'A', label: '이후', arrow: '==>', steps: scene.after }),
  '```',
];

interface BuildListInput {
  title: string;
  items: string[];
}

const buildListLines = ({ title, items }: BuildListInput): string[] => {
  if (items.length === 0) {
    return [];
  }
  const bullets = items.map((item) => `- ${item}`);
  return ['', `**${title}**`, '', ...bullets];
};

const buildRuleLines = ({ rules }: PrGlance): string[] => {
  if (rules.length === 0) {
    return [];
  }
  const rows = rules.map(({ name, before, after }) => {
    const cells = [name, before || '확인 못 함', after].map(toMarkdownText);
    return `| ${cells.join(' | ')} |`;
  });
  return [
    '',
    '**달라지는 규칙**',
    '',
    '| 규칙 | 이전 | 이후 |',
    '|---|---|---|',
    ...rows,
  ];
};

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
// 줄 머리에서 열고 닫힌 코드 블록만 센다. 문장 속 예시와, 더 긴 울타리로 감싸 글자로 보여 준 예시는 그림이 아니다.
const CODE_BLOCK =
  /^[ \t]*(?<fence>`{3,}|~{3,})(?<language>[^\n`]*)\n(?<code>[\s\S]*?)^[ \t]*\k<fence>[`~]*[ \t]*\r?$/gm;
// 갈래 이름으로 따로 쓰인 것만 센다("이전", <b>이전</b>). "이전 커밋" 같은 구조도의 낱말은 세지 않는다.
const BEFORE_LABEL = /[">]\s*이전\s*["<]/;
const AFTER_LABEL = /[">]\s*이후\s*["<]/;

// 못 알아보면 그림이 두 번 보일 뿐이지만, 잘못 알아보면 그림이 사라진다. 그래서 좁게 본다.
const hasBeforeAfterPicture = (prBody: string): boolean => {
  const blocks = prBody.replace(HTML_COMMENT, '').matchAll(CODE_BLOCK);
  for (const { groups } of blocks) {
    if (groups?.language.trim() !== 'mermaid') {
      continue;
    }
    if (BEFORE_LABEL.test(groups.code) && AFTER_LABEL.test(groups.code)) {
      return true;
    }
  }
  return false;
};

export interface BuildPrGlanceLinesInput {
  glance: PrGlance;
  prBody: string;
}

// 위험 지도 코멘트 위에 얹을 「한눈에 보기」. 빈 항목은 제목째 뺀다. 근거(evidence)는 줄 번호를 믿을 수 없어 싣지 않는다.
// PR 본문에 이미 전/후 그림이 있으면 본문에 없는 것(물음·본문과 다른 점)만 돌려준다. 더할 말이 없으면 빈 배열이다.
export const buildPrGlanceLines = ({
  glance,
  prBody,
}: BuildPrGlanceLinesInput): string[] => {
  const mismatches = buildListLines({
    title: '본문과 다른 점',
    items: glance.mismatches.map(
      ({ claim, actual }) =>
        `본문: ${toMarkdownText(claim)} → 실제: ${toMarkdownText(actual)}`,
    ),
  });
  if (glance.change === PrGlanceChange.NONE) {
    return [
      `**사용성·도메인 변화 없음** — ${toMarkdownText(glance.noneReason)}`,
      ...mismatches,
    ];
  }
  const questions = buildListLines({
    title: '리뷰어가 판단할 것',
    items: glance.questions.map(toMarkdownText),
  });
  const additions = [...questions, ...mismatches];
  if (hasBeforeAfterPicture(prBody)) {
    if (additions.length === 0) {
      return [];
    }
    return ['전/후 그림은 PR 본문에 있습니다.', ...additions];
  }
  return [
    `**${toMarkdownText(glance.headline)}**`,
    ...glance.scenes.flatMap(buildSceneLines),
    ...buildRuleLines(glance),
    ...buildListLines({
      title: '여전히 안 되는 것',
      items: glance.stillNot.map(({ text }) => toMarkdownText(text)),
    }),
    ...additions,
  ];
};
