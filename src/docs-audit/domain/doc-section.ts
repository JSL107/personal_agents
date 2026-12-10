// SoT 하나가 대조할 문서와 그 안의 절. 문서 전체를 넘기면 발췌 상한에 걸려 정작 대조할 절이 잘린다.
export interface DocTarget {
  doc: string;
  // 마크다운 제목 줄 그대로 ('## 환경변수'). 이 줄부터 같은 급 이상의 다음 제목 직전까지가 발췌다.
  section: string;
}

// 판정 모델에 넘기는 문서 발췌의 상한. 가장 긴 대상 절(환경변수)이 통째로 들어가는 크기다.
export const DOC_EXCERPT_MAX_CHARS = 12_000;

interface ExtractDocSectionInput {
  fullDoc: string;
  heading: string;
  maxChars: number;
}

interface HeadingScan {
  // 열린 코드 블록의 울타리('```', '~~~~' 등). 블록 밖이면 null.
  openFence: string | null;
  levels: number[];
}

// CommonMark 울타리: 들여쓰기 3칸까지, 같은 문자(` 또는 ~) 3개 이상.
const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
const HEADING_PATTERN = /^(#{1,6}) /;

// heading 절을 잘라 낸다. 제목을 못 찾으면 문서 앞부분을 준다 — 절 이름이 바뀌어도 감사는 멈추지 않는다.
export function extractDocSection({
  fullDoc,
  heading,
  maxChars,
}: ExtractDocSectionInput): string {
  const lines = fullDoc.split('\n');
  const initial: HeadingScan = { openFence: null, levels: [] };
  const { levels } = lines.reduce(
    (scan, line) => scanLine({ scan, line }),
    initial,
  );
  const wanted = heading.trim();
  const start = lines.findIndex(
    (line, index) => levels[index] > 0 && line.trim() === wanted,
  );
  if (start === -1) {
    const front = fullDoc.slice(0, maxChars);
    return front;
  }
  const level = levels[start];
  const offset = levels
    .slice(start + 1)
    .findIndex((next) => next > 0 && next <= level);
  const end = offset === -1 ? lines.length : start + 1 + offset;
  const section = lines.slice(start, end).join('\n');
  const excerpt = section.slice(0, maxChars);
  return excerpt;
}

interface ScanLineInput {
  scan: HeadingScan;
  line: string;
}

// 줄마다 제목 급을 매긴다. 제목이 아니거나 코드 블록 안의 '# 주석' 줄이면 0 이다.
function scanLine({ scan, line }: ScanLineInput): HeadingScan {
  const fence = FENCE_PATTERN.exec(line)?.[1] ?? null;
  if (scan.openFence !== null) {
    scan.levels.push(0);
    const closed = closesFence({ openFence: scan.openFence, fence, line });
    const openFence = closed ? null : scan.openFence;
    return { openFence, levels: scan.levels };
  }
  if (fence !== null) {
    scan.levels.push(0);
    return { openFence: fence, levels: scan.levels };
  }
  scan.levels.push(headingLevel(line));
  return scan;
}

interface ClosesFenceInput {
  openFence: string;
  fence: string | null;
  line: string;
}

// 닫는 울타리는 여는 것과 같은 문자에 길이가 같거나 길고, 뒤에 공백 말고는 없어야 한다.
function closesFence({ openFence, fence, line }: ClosesFenceInput): boolean {
  if (fence === null) {
    return false;
  }
  const sameChar = fence[0] === openFence[0];
  const longEnough = fence.length >= openFence.length;
  const bare = line.trim() === fence;
  const closed = sameChar && longEnough && bare;
  return closed;
}

function headingLevel(line: string): number {
  const matched = HEADING_PATTERN.exec(line);
  if (!matched) {
    return 0;
  }
  return matched[1].length;
}
