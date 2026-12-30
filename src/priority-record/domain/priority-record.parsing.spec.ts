import {
  decodeSlackText,
  isPriorityRecordText,
  parsePriorityCommand,
} from './priority-record.command';
import { parseDecidedOn, parseUpcomingDate } from './priority-record.date';
import { parseDecisionForm, parseResultForm } from './priority-record.form';
import { findSensitiveKinds } from './priority-record.sensitive';
import { PriorityCommand, PriorityField } from './priority-record.type';

const TODAY = '2026-12-29';
const REQUIRED = [
  '일: 도서 앱',
  '정한 사람: 내가정함',
  '기준: 급한 것',
  '먼저: 검색',
  '안 함: 책장 / 급하지 않음',
];

describe('명령 읽기', () => {
  it.each([
    '우선순위 기록',
    '우선 순위 결과 3',
    '```우선순위 기록\n일: x```',
    '&gt; 우선순위 목록',
    '<@UBOT> 우선순위 기록',
  ])('%s 는 이 기능이 받는다', (text) => {
    expect(isPriorityRecordText(text)).toBe(true);
  });

  it.each(['오늘 우선순위 알려줘', '우선순위를 정리해줘', ''])(
    '"%s" 는 받지 않는다',
    (text) => {
      expect(isPriorityRecordText(text)).toBe(false);
    },
  );

  it.each([
    ['우선순위 결과 3', PriorityCommand.RESULT, 3],
    ['우선순위 가림 #12번', PriorityCommand.REDACT, 12],
    ['우선순위 결과', PriorityCommand.RESULT, null],
    ['우선순위 결과 99999999999', PriorityCommand.RESULT, 0],
  ])('%s 의 번호를 읽는다', (text, command, number) => {
    expect(parsePriorityCommand(text)).toEqual({ command, number, lines: [] });
  });

  it('Slack 이 붙인 링크와 글자 표기를 되돌린다', () => {
    expect(decodeSlackText('<https://example.com/a|example.com/a> &lt;b')).toBe(
      'https://example.com/a <b',
    );
  });
});

describe('날짜 읽기', () => {
  it.each([
    ['12월 20일', '2026-12-20'],
    ['12/30', '2025-12-30'],
    ['2월 29일', '2024-02-29'],
    ['2월 30일', null],
    ['어제', '2026-12-28'],
  ])('정한 날 %s → %s', (text, expected) => {
    expect(parseDecidedOn({ text, today: TODAY, latest: TODAY })).toBe(
      expected,
    );
  });

  it.each([
    ['1월 10일', '2027-01-10'],
    ['12월 29일', '2026-12-29'],
    ['언젠가', null],
  ])('기한 %s → %s', (text, expected) => {
    expect(parseUpcomingDate({ text, today: TODAY, earliest: TODAY })).toBe(
      expected,
    );
  });
});

describe('양식 읽기', () => {
  const parse = (extra: string[] = []) =>
    parseDecisionForm({ lines: [...REQUIRED, ...extra], today: TODAY });

  it('담당은 나, 기한은 없음이 기본이다', () => {
    const { cells, retryLines } = parse();
    expect(retryLines).toBeNull();
    expect(cells[PriorityField.FIRST]).toEqual(['검색 / 나 / 없음']);
  });

  it('링크 속 / 로는 나누지 않는다', () => {
    const { cells } = parse(['나중: 책장 / https://example.com/a/b 참고']);
    expect(cells[PriorityField.LATER]).toEqual([
      '책장 / https://example.com/a/b 참고',
    ]);
  });

  it.each([
    ['정한 날: 내일', '정한 날: 내일 ⟵'],
    ['나중: 이유 없는 일', '나중: 이유 없는 일 ⟵'],
    ['확인: 곧', '확인: 곧 ⟵'],
    ['이름표 없는 줄', '이름표 없는 줄 ⟵'],
    ['일: 두 번째', '일: 두 번째 ⟵'],
  ])('%s 는 표시해 돌려준다', (line, marked) => {
    expect(parse([line]).retryLines?.join('\n')).toContain(marked);
  });

  it('나중과 안 함이 모두 없으면 돌려준다', () => {
    const lines = REQUIRED.filter((line) => !line.startsWith('안 함'));
    const { retryLines } = parseDecisionForm({ lines, today: TODAY });
    expect(retryLines?.join('\n')).toContain('나중: ⟵');
  });

  it('결과는 지킴과 실제가 있어야 한다', () => {
    expect(parseResultForm(['지킴: 일부']).retryLines).toEqual([
      '지킴: 일부',
      '실제: ⟵ 적어 주세요',
    ]);
  });
});

describe('민감한 모양', () => {
  it.each([
    ['reader@example.com', '이메일'],
    ['010-1234-5678', '전화번호'],
    ['０１０ １２３４ ５６７８', '전화번호'],
    [`xoxb-${'1234567890'}-abcdef`, '토큰·비밀번호 모양'],
    [`ghp_${'a1B2'.repeat(9)}`, '토큰·비밀번호 모양'],
    ['비밀번호: hello', '토큰·비밀번호 모양'],
    ['https://book.slack.com/archives/C1/p1', 'Slack·Notion 주소'],
    ['https://www.notion.so/page', 'Slack·Notion 주소'],
    ['<@U123>', 'Slack 사람 멘션'],
  ])('%s → %s', (text, kind) => {
    expect(findSensitiveKinds(text)).toContain(kind);
  });

  it.each([
    '검색 실패 1,234건, 2026-12-29 배포',
    'https://github.com/books/app/commit/0123456789abcdef0123456789abcdef01234567',
    '1월 5일까지 3번 확인',
  ])('%s 는 걸리지 않는다', (text) => {
    expect(findSensitiveKinds(text)).toEqual([]);
  });
});
