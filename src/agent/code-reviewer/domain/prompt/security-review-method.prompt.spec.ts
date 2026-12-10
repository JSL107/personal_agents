import { SECURITY_REVIEW_METHOD } from './security-review-method.prompt';

it('방법 요약은 4KB 이하다', () => {
  expect(
    Buffer.byteLength(SECURITY_REVIEW_METHOD, 'utf-8'),
  ).toBeLessThanOrEqual(4_000);
});
it.each(['MUST_FIX', 'NICE_TO_HAVE', 'SECURITY', 'Not wanted', 'critical'])(
  '핵심 규칙 어휘 %s 를 담는다',
  (word) => {
    expect(SECURITY_REVIEW_METHOD).toContain(word);
  },
);

it('번호는 본문 끝 근거 줄로 보내고 맨 앞에는 두지 않게 한다', () => {
  expect(SECURITY_REVIEW_METHOD).toContain('본문 맨 앞에 번호를 두지 않는다');
  expect(SECURITY_REVIEW_METHOD).toContain('본문 마지막 줄에만');
  expect(SECURITY_REVIEW_METHOD).not.toContain('첫 줄에는');
  expect(SECURITY_REVIEW_METHOD).toContain('근거: THREAT-MODEL.md');
  expect(SECURITY_REVIEW_METHOD).toContain('짧은 이름을 괄호로');
});

it('threat model 에 없는 경로는 번호를 지어내지 않고 코드 위치를 근거로 쓰게 한다', () => {
  expect(SECURITY_REVIEW_METHOD).toContain('번호를 지어내지 말고');
  expect(SECURITY_REVIEW_METHOD).toContain('확인한 코드 위치');
});

it('공격자를 번호 대신 말로 쓰게 한다', () => {
  expect(SECURITY_REVIEW_METHOD).not.toContain('공격자(P 번호)');
  expect(SECURITY_REVIEW_METHOD).toContain('번호로 부르지 말고');
});
