import { findFortuneViolations } from './saju-fortune-render';
import { renderCardLine, TAROT_DECK } from './saju-tarot-deck';

describe('TAROT_DECK', () => {
  it('78장이고 제목·이름·장면이 서로 겹치지 않는다', () => {
    expect(TAROT_DECK).toHaveLength(78);
    for (const key of ['title', 'name', 'scene'] as const) {
      expect(new Set(TAROT_DECK.map((card) => card[key])).size).toBe(78);
    }
  });

  // 카드 줄은 AI 글과 달리 재생성 검사를 거치지 않고 그대로 나간다.
  it('카드 줄에 한자·명리 용어가 없고 제목은 영어 대문자다', () => {
    for (const card of TAROT_DECK) {
      expect(findFortuneViolations(renderCardLine(card))).toEqual([]);
      expect(card.title).toMatch(/^[A-Z][A-Z ]+$/);
    }
  });
});
