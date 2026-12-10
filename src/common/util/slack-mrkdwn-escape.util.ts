// Slack mrkdwn 제어문자 escape — LLM 자유텍스트(리뷰 요약/코멘트, worklog 등)에 `&`/`<`/`>` 가 섞이면
// Slack 이 `<...>` 를 링크 태그로, `&...;` 를 엔티티로 오인해 텍스트가 잘리거나 사라진다. 렌더 위조 방지.
// 주의: 인라인 코드(백틱) 안 텍스트에는 쓰지 말 것 — Slack 이 백틱 내부를 리터럴 렌더해 `&lt;` 가 그대로 노출됨.
// domain formatter 도 쓰는 순수 함수라 slack 모듈이 아닌 common 에 둔다.
const MRKDWN_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
};

export const escapeSlackMrkdwn = (text: string): string =>
  text.replace(/[&<>]/g, (character) => MRKDWN_ENTITIES[character]);
