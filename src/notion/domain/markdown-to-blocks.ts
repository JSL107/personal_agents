import { NotionPlanBlock, NotionRichText } from './port/notion-client.port';

const RICH_TEXT_LIMIT = 2_000;
const SUPPORTED_CODE_LANGUAGES = new Set([
  'bash',
  'c',
  'c#',
  'c++',
  'css',
  'diff',
  'docker',
  'go',
  'graphql',
  'html',
  'java',
  'javascript',
  'json',
  'kotlin',
  'markdown',
  'mermaid',
  'php',
  'plain text',
  'powershell',
  'python',
  'ruby',
  'rust',
  'shell',
  'sql',
  'swift',
  'typescript',
  'xml',
  'yaml',
]);
const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  sh: 'shell',
  text: 'plain text',
  ts: 'typescript',
  txt: 'plain text',
};
const CONTINUATION_INDENTATION = /^ {2,}/;
const DIVIDER_SYNTAX = /^-{3,}\s*$/;
const BLOCK_SYNTAX = /^(?:[-*]\s+|-{3,}\s*$|\d+\.\s+|#+(?:\s|$)|>\s*|```)/;

export const markdownToBlocks = (markdown: string): NotionPlanBlock[] => {
  const blocks: NotionPlanBlock[] = [];
  // 같은 iterator 를 바깥·안쪽 루프가 공유한다 — 코드 펜스 본문은 안쪽 루프가 소비하고 닫는 펜스도 함께 넘긴다.
  const lineIterator = markdown.split(/\r?\n/).values();
  // eslint-disable-next-line no-restricted-syntax -- 줄 단위 상태 기계: 직전 줄이 블록이었는지를 다음 줄로 넘긴다.
  let continuationAllowed = false;

  for (const line of lineIterator) {
    const fence = line.match(/^```\s*([^\s`]*)\s*$/);
    if (fence) {
      const codeLines: string[] = [];
      for (const codeLine of lineIterator) {
        if (/^```\s*$/.test(codeLine)) {
          break;
        }
        codeLines.push(codeLine);
      }
      const text = codeLines.join('\n');
      blocks.push({
        type: 'code',
        text,
        richText: buildPlainRichText({ text, annotations: { code: true } }),
        language: resolveCodeLanguage(fence[1]),
      });
      continuationAllowed = false;
      continue;
    }

    const continuation = continuationAllowed ? getContinuation(line) : null;
    if (continuation !== null && appendContinuation({ blocks, continuation })) {
      continue;
    }

    const block = toBlock(line);
    if (block) {
      blocks.push(block);
    }
    continuationAllowed = block !== null;
  }

  return blocks;
};

const getContinuation = (line: string): string | null => {
  if (!CONTINUATION_INDENTATION.test(line)) {
    return null;
  }

  const content = line.trimStart();
  if (content.length === 0 || BLOCK_SYNTAX.test(content)) {
    return null;
  }

  return content;
};

interface AppendContinuationOptions {
  blocks: NotionPlanBlock[];
  continuation: string;
}

const appendContinuation = ({
  blocks,
  continuation,
}: AppendContinuationOptions): boolean => {
  const previousBlock = blocks.at(-1);
  if (
    !previousBlock ||
    previousBlock.type === 'code' ||
    !('text' in previousBlock) ||
    !previousBlock.richText
  ) {
    return false;
  }

  const text = `${previousBlock.text}\n${stripInlineMarkers(continuation)}`;
  const richText = [
    ...previousBlock.richText,
    ...buildAnnotatedRichText(`\n${continuation}`),
  ];
  Object.assign(previousBlock, { text, richText });
  return true;
};

export const buildAnnotatedRichText = (text: string): NotionRichText[] => {
  const richText: NotionRichText[] = [];
  // eslint-disable-next-line no-restricted-syntax -- 마커를 만날 때마다 건너뛰는 거리가 달라지는 커서 스캔이다.
  let cursor = 0;

  while (cursor < text.length) {
    if (text.startsWith('**', cursor)) {
      const end = text.indexOf('**', cursor + 2);
      if (end >= 0) {
        appendRichText({
          target: richText,
          text: text.slice(cursor + 2, end),
          annotations: { bold: true },
        });
        cursor = end + 2;
        continue;
      }
    }
    if (text[cursor] === '`') {
      const end = text.indexOf('`', cursor + 1);
      if (end >= 0) {
        appendRichText({
          target: richText,
          text: text.slice(cursor + 1, end),
          annotations: { code: true },
        });
        cursor = end + 1;
        continue;
      }
    }

    const nextBold = text.indexOf('**', cursor + 1);
    const nextCode = text.indexOf('`', cursor + 1);
    const candidates = [nextBold, nextCode].filter((index) => index >= 0);
    const end = candidates.length > 0 ? Math.min(...candidates) : text.length;
    appendRichText({ target: richText, text: text.slice(cursor, end) });
    cursor = end;
  }

  return richText;
};

// 줄 머리 문법 → 블록. 리터럴 나열 타입 대신 블록을 만드는 함수를 들고 있어 type 값은 NotionPlanBlock 이 정한다.
interface LinePattern {
  expression: RegExp;
  build: (fields: {
    text: string;
    richText: NotionRichText[];
  }) => NotionPlanBlock;
}

const toBlock = (line: string): NotionPlanBlock | null => {
  if (line.trim().length === 0) {
    return null;
  }
  if (DIVIDER_SYNTAX.test(line.trimStart())) {
    return { type: 'divider' };
  }

  const patterns: LinePattern[] = [
    {
      expression: /^##\s+/,
      build: (fields) => ({ type: 'heading', ...fields }),
    },
    {
      expression: /^###\s+/,
      build: (fields) => ({ type: 'subheading', ...fields }),
    },
    {
      expression: /^[-*]\s+/,
      build: (fields) => ({ type: 'bullet', ...fields }),
    },
    {
      expression: /^\d+\.\s+/,
      build: (fields) => ({ type: 'numbered', ...fields }),
    },
    { expression: /^>\s+/, build: (fields) => ({ type: 'quote', ...fields }) },
  ];
  for (const pattern of patterns) {
    if (pattern.expression.test(line)) {
      const content = line.replace(pattern.expression, '');
      return pattern.build({
        text: stripInlineMarkers(content),
        richText: buildAnnotatedRichText(content),
      });
    }
  }
  return {
    type: 'paragraph',
    text: stripInlineMarkers(line),
    richText: buildAnnotatedRichText(line),
  };
};

const stripInlineMarkers = (text: string): string =>
  buildAnnotatedRichText(text)
    .map((item) => item.text.content)
    .join('');

interface BuildPlainRichTextOptions {
  text: string;
  annotations?: NotionRichText['annotations'];
}

const buildPlainRichText = ({
  text,
  annotations,
}: BuildPlainRichTextOptions): NotionRichText[] => {
  const richText: NotionRichText[] = [];
  appendRichText({ target: richText, text, annotations });
  return richText;
};

interface AppendRichTextOptions extends BuildPlainRichTextOptions {
  target: NotionRichText[];
}

const appendRichText = ({
  target,
  text,
  annotations,
}: AppendRichTextOptions): void => {
  const characters = Array.from(text);
  const chunkCount = Math.ceil(characters.length / RICH_TEXT_LIMIT);
  for (const chunk of Array.from({ length: chunkCount }, (_, index) =>
    characters
      .slice(index * RICH_TEXT_LIMIT, (index + 1) * RICH_TEXT_LIMIT)
      .join(''),
  )) {
    target.push({
      type: 'text',
      text: { content: chunk },
      ...(annotations !== undefined ? { annotations } : {}),
    });
  }
};

const resolveCodeLanguage = (raw: string): string => {
  const normalized = raw.trim().toLowerCase();
  const language = CODE_LANGUAGE_ALIASES[normalized] ?? normalized;
  if (SUPPORTED_CODE_LANGUAGES.has(language)) {
    return language;
  }
  return 'plain text';
};
