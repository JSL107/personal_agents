import { findTextProblem, toSendText } from './herdr-send-text';

describe('Herdr 로 보낼 글', () => {
  it.each([
    '계속해줘',
    'PR 올려줘. 테스트도 돌려줄래?',
    'src/a.ts 3번~5번, 50% 까지만',
    'npm test 돌려줘',
  ])('평문은 보낼 수 있다: %s', (text) => {
    expect(findTextProblem(toSendText(text))).toBeNull();
  });

  it.each([
    '계속; rm -rf x',
    '계속 && ls',
    '계속 | sh',
    '계속 > a',
    '계속 < a',
    '계속 $(ls)',
    '계속 `ls`',
    '계속 $HOME',
    '계속 (e)',
    "계속 'a",
    '계속 "a',
    '계속 \\',
    '계속 !!',
    '계속 \u001b[201~',
    '계속 \u0003',
  ])('셸이 해석하는 글은 보내지 않는다: %j', (text) => {
    expect(findTextProblem(toSendText(text))).toContain('기호');
  });

  it('줄바꿈을 펴서 둘째 줄이 명령이 되지 않게 한다', () => {
    expect(toSendText('계속\nrm x\r\nls')).toBe('슬랙답장: 계속 rm x ls');
  });

  it('빈 글, 긴 글, 앞말이 없는 글은 거른다', () => {
    expect(findTextProblem(toSendText(' \n '))).toContain('보낼 글이 없어요');
    expect(findTextProblem(toSendText('가'.repeat(2_000)))).toContain('2000자');
    expect(findTextProblem('ls')).toContain('형식');
  });
});
