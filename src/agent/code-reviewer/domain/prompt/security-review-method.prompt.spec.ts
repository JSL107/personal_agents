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
