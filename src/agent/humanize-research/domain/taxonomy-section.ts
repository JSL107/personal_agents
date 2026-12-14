import {
  RegressionCaseDraft,
  TaxonomySectionDraft,
  TextEdit,
} from './humanize-research.type';

export const TAXONOMY_RULES_FILE = 'references/ai-tell-taxonomy.md';
export const DETECTION_CASE_DIRECTORY = 'tests/detection';
export const TAXONOMY_LINE_HEADROOM = 40;
// 줄 수 제한은 아주 긴 한 줄을 못 막는다 — 2단계가 쓴 절 text 합계 상한.
export const TAXONOMY_SECTION_TEXT_LIMIT = 6_000;

const PATTERN_HEADER = /^### ([A-Z]-\d+)\./u;
const TITLE = /^(# AI 한글 티 분류 체계 v)(\d+)\.(\d+)(?:\.\d+)?/mu;
const VERSION_SECTION = '## 버전 관리\n\n';

interface AnchorEntry {
  replacement: string | null;
  appended: string[];
}

// `### {id}.` 줄부터 다음 `### `·`## ` 직전까지. 대분류 마지막 절 뒤의 빈 줄과 구분선 `---` 은
// 절이 아니다 — 포함하면 절 치환이 구분선을 지우고, 새 절이 구분선 뒤에 붙는다.
export interface RepositoryFile {
  path: string;
  content: string;
}

// humanize-korean scripts/check_detection.py 가 읽는 사례 폴더 형식.
export const buildDetectionCaseFiles = ({
  regression,
  targetMetric,
}: {
  regression: RegressionCaseDraft;
  targetMetric: string;
}): RepositoryFile[] => {
  const directory = `${DETECTION_CASE_DIRECTORY}/${regression.name}`;
  const input = regression.input.trim();
  const include = Object.fromEntries(
    regression.include.map((entry) => [entry.id, entry.severity]),
  );
  const expect = { note: targetMetric, include, exclude: regression.exclude };
  const files = [
    { path: `${directory}/input.txt`, content: `${input}\n` },
    {
      path: `${directory}/expect.json`,
      content: `${JSON.stringify(expect, null, 2)}\n`,
    },
  ];
  return files;
};

// 카드·요약에 보일 strict 쪽 패턴 ID — 편집 후 문구의 절 헤더에서 뽑아 정렬한다.
export const strictIdsOf = (edits: TextEdit[]): string[] => {
  const ids = edits.flatMap((edit) =>
    Array.from(
      edit.newString.matchAll(/^### ([A-Z]-\d+)\./gmu),
      (match) => match[1],
    ),
  );
  const sorted = [...new Set(ids)].sort();
  return sorted;
};

export const extractTaxonomySection = ({
  taxonomy,
  id,
}: {
  taxonomy: string;
  id: string;
}): string | null => {
  const lines = taxonomy.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`### ${id}.`));
  if (start < 0) {
    return null;
  }
  const nextHeading = lines.findIndex(
    (line, index) =>
      index > start && (line.startsWith('### ') || line.startsWith('## ')),
  );
  const end = nextHeading < 0 ? lines.length : nextHeading;
  const sectionLines = lines.slice(start, end);
  while (sectionLines.length > 1) {
    const last = sectionLines[sectionLines.length - 1].trim();
    if (last !== '' && last !== '---') {
      break;
    }
    sectionLines.pop();
  }
  const section = sectionLines.join('\n');
  return section;
};

// 새 패턴은 그 대분류의 마지막 절 뒤에 붙는다. 같은 앵커를 쓰는 편집(그 절 수정·새 절 여럿)은
// 하나로 합친다 — 따로 두면 첫 치환 뒤 둘째 oldString 이 사라진다.
export const buildTaxonomyEdits = ({
  taxonomy,
  sections,
}: {
  taxonomy: string;
  sections: TaxonomySectionDraft[];
}): TextEdit[] | null => {
  const anchors = new Map<string, AnchorEntry>();
  const entryOf = (anchorId: string): AnchorEntry => {
    const found = anchors.get(anchorId);
    if (found) {
      return found;
    }
    const created: AnchorEntry = { replacement: null, appended: [] };
    anchors.set(anchorId, created);
    return created;
  };
  for (const section of sections) {
    const text = section.text.trimEnd();
    const current = extractTaxonomySection({ taxonomy, id: section.id });
    if (current !== null) {
      entryOf(section.id).replacement = text;
      continue;
    }
    const anchorId = lastSectionIdOfCategory({ taxonomy, id: section.id });
    if (anchorId === null) {
      return null;
    }
    entryOf(anchorId).appended.push(text);
  }
  const edits: TextEdit[] = [];
  for (const [anchorId, entry] of anchors) {
    const oldString = extractTaxonomySection({ taxonomy, id: anchorId });
    if (oldString === null) {
      return null;
    }
    const head = entry.replacement ?? oldString;
    const newString = [head, ...entry.appended].join('\n\n');
    edits.push({ oldString, newString });
  }
  return edits;
};

// 제목 `v{M}.{N}` 의 minor +1. 2단계 프롬프트(절 안 버전 표기)와 버전 줄이 같은 값을 쓴다.
export const nextTaxonomyVersion = (taxonomy: string): string | null => {
  const title = TITLE.exec(taxonomy);
  if (title === null) {
    return null;
  }
  const minor = Number(title[3]) + 1;
  const version = `v${title[2]}.${minor}`;
  return version;
};

// 초안 뒤 다른 제안이 머지돼 정본 버전이 오르면, 대상 절은 그대로라 재검사를 통과한다 —
// 우리 편집문 안의 초안 버전 표기만 적용 시점의 다음 버전으로 바꿔 제목·버전 줄과 맞춘다.
export const alignDraftVersion = ({
  edits,
  draftVersion,
  taxonomy,
}: {
  edits: TextEdit[];
  draftVersion: string | null;
  taxonomy: string;
}): TextEdit[] => {
  const version = nextTaxonomyVersion(taxonomy);
  if (draftVersion === null || version === null || version === draftVersion) {
    return edits;
  }
  const aligned = edits.map((edit) => ({
    oldString: edit.oldString,
    newString: edit.newString.split(draftVersion).join(version),
  }));
  return aligned;
};

export const stampTaxonomyVersion = ({
  taxonomy,
  targetMetric,
  ruleIds,
  date,
}: {
  taxonomy: string;
  targetMetric: string;
  ruleIds: string[];
  date: string;
}): string => {
  const version = nextTaxonomyVersion(taxonomy);
  const versionAt = taxonomy.indexOf(VERSION_SECTION);
  if (version === null || versionAt < 0) {
    throw new Error(
      'taxonomy 제목 버전 또는 「버전 관리」 절을 찾지 못했습니다.',
    );
  }
  const metric = targetMetric.replace(/\s+/gu, ' ').trim();
  const entry = `- **${version}** (${date}): ${metric} — ${ruleIds.join('·')}. 이대리 규칙 제안.\n`;
  const insertAt = versionAt + VERSION_SECTION.length;
  const withEntry = `${taxonomy.slice(0, insertAt)}${entry}${taxonomy.slice(insertAt)}`;
  const stamped = withEntry.replace(
    TITLE,
    (_match, prefix: string) => `${prefix}${version.slice(1)}`,
  );
  return stamped;
};

export const lastSectionIdOfCategory = ({
  taxonomy,
  id,
}: {
  taxonomy: string;
  id: string;
}): string | null => {
  const category = id.split('-')[0];
  const lines = taxonomy.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`## ${category}. `));
  if (start < 0) {
    return null;
  }
  const nextCategory = lines.findIndex(
    (line, index) => index > start && line.startsWith('## '),
  );
  const end = nextCategory < 0 ? lines.length : nextCategory;
  const headerIds = lines
    .slice(start, end)
    .map((line) => PATTERN_HEADER.exec(line)?.[1])
    .filter((headerId): headerId is string => headerId !== undefined);
  const lastId = headerIds[headerIds.length - 1] ?? null;
  return lastId;
};
