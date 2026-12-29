import { drawDailyOf } from './saju-daily-draw';
import { buildSajuFortunePrompt } from './saju-fortune.prompt';

const RECIPIENT = {
  slackUserId: 'U1',
  name: '길동',
  natalPillars: ['丙寅', '辛卯', '壬戌', '庚子'],
};

const DRAW = drawDailyOf({
  slackUserId: RECIPIENT.slackUserId,
  fortuneDate: '2026-11-02',
});

describe('buildSajuFortunePrompt', () => {
  const input = {
    recipient: RECIPIENT,
    todayKst: '2026-11-02',
    todayPillar: '庚辰',
    // 2026-11-02 는 입동(11-07) 전이라 아직 무술월이다.
    yearMonthPillars: { yearPillar: '丙午', monthPillar: '戊戌' },
    draw: DRAW,
    recentBodies: ['맑은 날이야\n\n돈: 아껴 봐'],
  };
  const prompt = buildSajuFortunePrompt(input);

  it('뽑은 비유 소재와 타로 카드를 싣고 카드를 짓게 하지 않는다', () => {
    expect(prompt).toContain(`- 오늘의 비유 소재: ${DRAW.metaphorTheme}`);
    expect(prompt).toContain(
      `- 오늘 뽑은 타로 카드: ${DRAW.card.name} — ${DRAW.card.meaning}`,
    );
    expect(prompt).not.toContain('CARD_');
  });

  it('지난 문장이 있을 때만 피할 문장으로 싣는다', () => {
    const promptWithoutRecent = buildSajuFortunePrompt({
      ...input,
      recentBodies: [],
    });

    expect(prompt).toContain('> 맑은 날이야\n> 돈: 아껴 봐');
    expect(promptWithoutRecent).not.toContain('이미 보낸 문장');
  });

  it('넘겨받은 올해·이번 달 흐름을 싣고, 맞닿는 날에만 총운에서 엮으라고 한다', () => {
    expect(prompt).toContain('- 올해(병오년)의 흐름:');
    expect(prompt).toContain('- 이번 달(무술월)의 흐름:');
    expect(prompt).toContain('"총운:" 에서만, 오늘과 잘 맞닿는 날에만');
  });

  it('기운 이름을 본문에 적지 말고 느낌으로 바꿔 쓰라고 한다', () => {
    expect(prompt).toContain('기운 이름으로 적지 않는다');
    expect(prompt).not.toContain('기운 이름은 "총운:" 에서만 쓴다');
    expect(prompt).not.toContain('예: 계해일, 물 기운');
  });

  it('타고난 기운 소개로 시작하지 말라고 못박는다', () => {
    expect(prompt).toContain('기운을 타고났어")로 시작하지 않는다');
  });

  it('다섯 항목과 오늘의 한 마디를 요구한다', () => {
    for (const label of [
      '"총운:"',
      '"일·공부:"',
      '"사람 관계:"',
      '"돈:"',
      '"컨디션:"',
      '"오늘의 한 마디:"',
    ]) {
      expect(prompt).toContain(label);
    }
  });

  // 오늘의 미션(코드가 고르고 그린다)이 행운 포인트 자리를 대신한다 — 두 줄이 같은 권유를 겹쳐 하지 않게.
  it('행운 포인트를 요구하지 않는다', () => {
    expect(prompt).not.toContain('행운 포인트');
    expect(prompt).not.toContain('계산된 행운의 색');
    expect(prompt).toContain('- 오늘의 행운 기운:');
  });

  it("'미션' 이라는 말과 🎯 를 쓰지 말라고 한다", () => {
    expect(prompt).toContain("'미션'이라는 말과 🎯 이모지는 쓰지 않는다");
  });

  it('조심할 날 항목엔 대처를, 별점·숫자·🍀 는 쓰지 않게 한다', () => {
    expect(prompt).toContain('"조심할 날"인 항목에는');
    expect(prompt).toContain('별점·숫자는 쓰지 않는다');
    expect(prompt).toContain('🍀 이모지는 쓰지 않는다');
    expect(prompt).toContain('- 별점 결(코드가 정함):');
  });
});
