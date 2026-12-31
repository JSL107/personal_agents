import { PrGlanceChange } from '../pr-glance.type';
import { parsePrGlance } from './pr-glance.parser';

const step = (text: string, emoji = '🔔') => ({
  emoji,
  text,
  evidence: 'PR 본문',
});
const response = (overrides: Record<string, unknown> = {}) => ({
  change: 'changed',
  noneReason: '',
  headline: '멈춘 작업을 알림으로 안다',
  scenes: [
    {
      title: '알림',
      situation: '작업이 멈춘다',
      before: [step('화면을 열어 본다')],
      after: [step('알림을 받는다')],
      beforeUnknown: false,
    },
  ],
  rules: [],
  stillNot: [],
  questions: [],
  mismatches: [],
  ...overrides,
});
const parse = (overrides?: Record<string, unknown>) =>
  parsePrGlance(JSON.stringify(response(overrides)));

describe('parsePrGlance', () => {
  it('형태가 맞는 응답을 근거까지 그대로 읽는다', () => {
    const glance = parse();

    expect(glance.change).toBe(PrGlanceChange.CHANGED);
    expect(glance.scenes[0].before).toEqual([step('화면을 열어 본다')]);
  });

  it('개수와 길이가 상한을 넘으면 자른다', () => {
    const scene = {
      ...response().scenes[0],
      after: Array.from({ length: 9 }, () => step('가'.repeat(100))),
    };
    const glance = parse({
      scenes: [scene, scene, scene],
      questions: ['하나', '둘', '셋'],
    });

    expect(glance.scenes).toHaveLength(2);
    expect(glance.scenes[0].after).toHaveLength(5);
    expect(glance.scenes[0].after[0].text).toHaveLength(60);
    expect(glance.questions).toEqual(['하나', '둘']);
  });

  it('줄바꿈·제어문자·보이지 않는 문자를 걷어내고 이모지 칸의 글을 버린다', () => {
    const glance = parse({
      headline: '첫 줄\n둘째\u202E줄\u200B끝',
      scenes: [
        { ...response().scenes[0], after: [step('본다', '"] --> X["')] },
      ],
    });

    expect(glance.headline).toBe('첫 줄 둘째 줄 끝');
    expect(glance.scenes[0].after[0].emoji).toBe('');
  });

  it('이전을 모른다고 한 장면은 채워 온 이전 칸을 싣지 않는다', () => {
    const glance = parse({
      scenes: [{ ...response().scenes[0], beforeUnknown: true }],
    });

    expect(glance.scenes[0].before).toEqual([]);
  });

  it('변화 없음이면 이유와 본문과 다른 점만 남긴다', () => {
    const mismatch = { claim: '알린다', actual: '안 알린다', evidence: 'a:1' };
    const glance = parse({
      change: 'none',
      noneReason: '문서만 바뀐다',
      mismatches: [mismatch],
    });

    expect(glance).toMatchObject({
      noneReason: '문서만 바뀐다',
      headline: '',
      scenes: [],
      mismatches: [mismatch],
    });
  });

  it.each([
    ['change 값이 틀림', { change: 'maybe' }],
    ['한 줄 요약이 빔', { headline: ' ' }],
    ['장면이 없음', { scenes: [] }],
    ['목록이 배열이 아님', { rules: '없음' }],
    ['문자열 칸이 숫자', { headline: 3 }],
    ['변화 없음의 이유가 빔', { change: 'none' }],
  ])('%s 이면 던진다', (_, overrides) => {
    expect(() => parse(overrides)).toThrow('한눈에 보기 응답');
  });
});
