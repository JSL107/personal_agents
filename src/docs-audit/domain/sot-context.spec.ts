import { buildSotDiffContext } from './sot-context';

it('머리말에 파일과 기간을 밝히고 diff 를 그대로 붙인다', () => {
  expect(
    buildSotDiffContext({ sotFile: 'a.ts', diff: '+x', maxChars: 100 }),
  ).toBe(
    'a.ts — 최근 7일 동안 바뀐 부분(git diff). 문서가 이 변경을 반영하는지 본다.\n+x',
  );
});

const LONG_DIFF = [
  '@@ -1,3 +1,3 @@',
  ' 바뀌지 않은 앞 문맥 줄',
  '-OLD_ENV',
  '+NEW_ENV',
  ' 바뀌지 않은 뒤 문맥 줄',
  '@@ -40,2 +40,3 @@',
  ' 또 다른 문맥 줄',
  '+TAIL_ENV',
].join('\n');

it('상한을 넘으면 문맥 줄을 빼고 뒤쪽 변경까지 모두 남긴다', () => {
  const changedOnly = [
    '@@ -1,3 +1,3 @@',
    '-OLD_ENV',
    '+NEW_ENV',
    '@@ -40,2 +40,3 @@',
    '+TAIL_ENV',
  ].join('\n');
  const context = buildSotDiffContext({
    sotFile: 'a.ts',
    diff: LONG_DIFF,
    maxChars: changedOnly.length,
  });
  expect(
    context.endsWith(
      `\n${changedOnly}\n… (상한을 넘어 바뀌지 않은 문맥 줄을 뺐다)`,
    ),
  ).toBe(true);
});

it('문맥 줄을 빼고도 넘치면 그때 자르고 생략한 글자 수를 적는다', () => {
  const context = buildSotDiffContext({
    sotFile: 'a.ts',
    diff: LONG_DIFF,
    maxChars: 15,
  });
  expect(context).toContain(
    '\n@@ -1,3 +1,3 @@\n… (문맥 줄을 빼고도 상한을 넘어 변경 뒤',
  );
  expect(context).not.toContain('바뀌지 않은');
});
