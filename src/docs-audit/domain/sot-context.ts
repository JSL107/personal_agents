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
  const body = diff.slice(0, maxChars);
  const omitted = diff.length - body.length;
  const tail = omitted > 0 ? `\n… (diff 뒤 ${omitted}자 생략)` : '';
  const context = `${header}\n${body}${tail}`;
  return context;
}
