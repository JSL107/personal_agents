import { buildSotDiffContext } from './sot-context';

it('머리말에 파일과 기간을 밝히고 diff 를 그대로 붙인다', () => {
  expect(
    buildSotDiffContext({ sotFile: 'a.ts', diff: '+x', maxChars: 100 }),
  ).toBe(
    'a.ts — 최근 7일 동안 바뀐 부분(git diff). 문서가 이 변경을 반영하는지 본다.\n+x',
  );
});

it('상한을 넘으면 자르고 생략한 글자 수를 적는다', () => {
  const context = buildSotDiffContext({
    sotFile: 'a.ts',
    diff: '0123456789',
    maxChars: 4,
  });
  expect(context.endsWith('\n0123\n… (diff 뒤 6자 생략)')).toBe(true);
});
