import { extractDocSection } from './doc-section';

const DOC = [
  '# 제목',
  '머리말',
  '## 가',
  '가 본문',
  '### 가-1',
  '가-1 본문',
  '## 나',
  '```bash',
  '# 코드 블록 안의 주석',
  '```',
  '나 본문',
  '## 다',
  '다 본문',
].join('\n');

it('제목 줄부터 같은 급의 다음 제목 직전까지 자르고, 하위 제목은 포함한다', () => {
  expect(
    extractDocSection({ fullDoc: DOC, heading: '## 가', maxChars: 1000 }),
  ).toBe(['## 가', '가 본문', '### 가-1', '가-1 본문'].join('\n'));
});

it('하위 절은 상위 급의 다음 제목에서 끝난다', () => {
  expect(
    extractDocSection({ fullDoc: DOC, heading: '### 가-1', maxChars: 1000 }),
  ).toBe(['### 가-1', '가-1 본문'].join('\n'));
});

it('코드 블록 안의 # 줄은 제목으로 보지 않는다', () => {
  expect(
    extractDocSection({ fullDoc: DOC, heading: '## 나', maxChars: 1000 }),
  ).toBe(
    ['## 나', '```bash', '# 코드 블록 안의 주석', '```', '나 본문'].join('\n'),
  );
});

it('마지막 절은 문서 끝까지 간다', () => {
  expect(
    extractDocSection({ fullDoc: DOC, heading: '## 다', maxChars: 1000 }),
  ).toBe(['## 다', '다 본문'].join('\n'));
});

it('제목을 못 찾으면 문서 앞부분을 준다', () => {
  expect(
    extractDocSection({ fullDoc: DOC, heading: '## 없음', maxChars: 4 }),
  ).toBe('# 제목');
});

it('절이 상한보다 길면 상한에서 자른다', () => {
  expect(
    extractDocSection({ fullDoc: DOC, heading: '## 가', maxChars: 4 }),
  ).toBe('## 가');
});

it('물결표 울타리 안의 # 줄도 제목으로 보지 않는다', () => {
  const doc = ['## 가', '~~~', '## 안쪽', '~~~', '가 본문', '## 나'].join('\n');
  expect(
    extractDocSection({ fullDoc: doc, heading: '## 가', maxChars: 1000 }),
  ).toBe(['## 가', '~~~', '## 안쪽', '~~~', '가 본문'].join('\n'));
});

it('긴 울타리 안의 짧은 울타리 줄은 블록을 닫지 않는다', () => {
  const doc = [
    '## 가',
    '````md',
    '```',
    '## 안쪽',
    '```',
    '````',
    '가 본문',
    '## 나',
  ].join('\n');
  expect(
    extractDocSection({ fullDoc: doc, heading: '## 가', maxChars: 1000 }),
  ).toBe(
    ['## 가', '````md', '```', '## 안쪽', '```', '````', '가 본문'].join('\n'),
  );
});

it('다른 문자의 울타리는 열린 블록을 닫지 않는다', () => {
  const doc = ['## 가', '```', '~~~', '## 안쪽', '```', '## 나'].join('\n');
  expect(
    extractDocSection({ fullDoc: doc, heading: '## 가', maxChars: 1000 }),
  ).toBe(['## 가', '```', '~~~', '## 안쪽', '```'].join('\n'));
});
