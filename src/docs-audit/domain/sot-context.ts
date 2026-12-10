// 감사가 "최근에 바뀐 SoT" 를 고르는 기간. 대상 선정과 diff 범위가 같은 기간을 써야 한다.
export const SOT_CHANGE_WINDOW_DAYS = 7;

// 판정 모델에 넘기는 SoT diff 의 상한. 7일치 순 변경은 보통 수 KB 라 넉넉하다.
export const SOT_DIFF_MAX_CHARS = 12_000;

interface BuildSotDiffContextInput {
  sotFile: string;
  diff: string;
  maxChars: number;
}

// 코드 파일 앞부분 대신 최근 변경분을 넘긴다 — 문서가 어긋나는 곳은 바뀐 곳이고, 긴 파일은 앞부분만으론 그곳이 안 보인다.
export function buildSotDiffContext({
  sotFile,
  diff,
  maxChars,
}: BuildSotDiffContextInput): string {
  const header = `${sotFile} — 최근 ${SOT_CHANGE_WINDOW_DAYS}일 동안 바뀐 부분(git diff). 문서가 이 변경을 반영하는지 본다.`;
  const body = fitDiffToLimit({ diff, maxChars });
  const context = `${header}\n${body}`;
  return context;
}

interface FitDiffInput {
  diff: string;
  maxChars: number;
}

// 상한을 넘으면 뒤를 자르기 전에 바뀌지 않은 문맥 줄부터 뺀다 — 변경 줄은 끝까지 지킨다.
function fitDiffToLimit({ diff, maxChars }: FitDiffInput): string {
  if (diff.length <= maxChars) {
    return diff;
  }
  const changedOnly = diff.split('\n').filter(isChangeLine).join('\n');
  if (changedOnly.length <= maxChars) {
    const compact = `${changedOnly}\n… (상한을 넘어 바뀌지 않은 문맥 줄을 뺐다)`;
    return compact;
  }
  const body = changedOnly.slice(0, maxChars);
  const omitted = changedOnly.length - body.length;
  const truncated = `${body}\n… (문맥 줄을 빼고도 상한을 넘어 변경 뒤 ${omitted}자 생략)`;
  return truncated;
}

// 위치 표시(@@)와 파일 머리(+++/---)를 포함한 추가·삭제 줄.
function isChangeLine(line: string): boolean {
  const isHunk = line.startsWith('@@');
  const isAddOrRemove = line.startsWith('+') || line.startsWith('-');
  const kept = isHunk || isAddOrRemove;
  return kept;
}
