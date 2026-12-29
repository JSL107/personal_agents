import { buildFortuneCardImagePrompt } from './saju-fortune-card';
import { TAROT_DECK } from './saju-tarot-deck';

describe('buildFortuneCardImagePrompt', () => {
  it('카드 제목·장면·그림풍을 싣고 셸 명령을 금지한다', () => {
    const [card] = TAROT_DECK;

    const prompt = buildFortuneCardImagePrompt({
      card,
      artStyle: 'Pixel art.',
    });

    expect(prompt).toContain(`"${card.title}"`);
    expect(prompt).toContain(`Scene: ${card.scene}`);
    expect(prompt).toContain('Art style: Pixel art.');
    expect(prompt).toContain('Do not run any shell commands');
  });
});
