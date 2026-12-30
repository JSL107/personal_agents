import { redactPii } from '../../common/util/pii-redaction.util';

// 이 기능 전용 검사. 실수를 줄일 뿐 전부 막지는 못한다. 공용 redactPii 는 모든 프롬프트에 걸려 있어
// 넓히면 일반 글을 뭉개므로(그 파일 머리말의 실측) 바꾸지 않고 토큰 판정에 빌려 쓰기만 한다.

interface SensitivePattern {
  label: string;
  pattern: RegExp;
}

const PATTERNS: readonly SensitivePattern[] = [
  { label: '이메일', pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/ },
  {
    label: '전화번호',
    pattern:
      /(?<!\d)(?:01[016789][-. ]?\d{3,4}[-. ]?\d{4}|0\d{1,2}[-. )]{1,2}\d{3,4}[-. ]\d{4}|\+\d{1,3}[-. ]?\(?\d{1,3}\)?[-. ]?\d{3,4}[-. ]?\d{4})(?!\d)/,
  },
  {
    label: '토큰·비밀번호 모양',
    pattern:
      /\b(?:xapp-|xox[a-z]-|ntn_|secret_|glpat-|npm_)[A-Za-z0-9-]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:비밀번호|비번|암호)\s*[:=]\s*\S/,
  },
  {
    label: 'Slack·Notion 주소',
    pattern: /\b(?:slack\.com|slack-files\.com|notion\.(?:so|site|com))\b/i,
  },
  { label: 'Slack 사람 멘션', pattern: /<@[^>]+>/ },
];

const TOKEN_LABEL = '토큰·비밀번호 모양';
const URL_PATTERN = /https?:\/\/\S+/g;
const LONG_RANDOM = /[A-Za-z0-9_+=-]{32,}/g;

// 접두사가 없는 긴 무작위 문자열. 커밋 해시(소문자·숫자뿐)와 링크 속 값은 근거로 흔히 적어 뺀다.
const hasRandomToken = (text: string): boolean => {
  const candidates = text.replace(URL_PATTERN, ' ').match(LONG_RANDOM) ?? [];
  return candidates.some(
    (candidate) =>
      /[a-z]/.test(candidate) &&
      /[A-Z]/.test(candidate) &&
      /\d/.test(candidate),
  );
};

// 걸린 종류만 돌려준다. 걸린 내용은 답·로그 어디에도 싣지 않는다.
export const findSensitiveKinds = (text: string): string[] => {
  // 전각 숫자·여러 종류의 붙임표로 적어도 같은 모양으로 본다.
  const normalized = text.normalize('NFKC').replace(/[‐-―−]/g, '-');
  const kinds = PATTERNS.filter(({ pattern }) => pattern.test(normalized)).map(
    ({ label }) => label,
  );
  const hasToken =
    redactPii(normalized) !== normalized || hasRandomToken(normalized);
  if (hasToken) {
    kinds.push(TOKEN_LABEL);
  }
  return [...new Set(kinds)];
};
