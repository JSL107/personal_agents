import { TarotCard } from './saju-tarot-deck';

// 날마다 돌아가는 그림풍. 하나로 고정하면 카드가 달라도 같은 그림으로 보였다.
// 2:3 비율과 아래 제목 띠만 같게 두어 카드 모음에서 한 덱처럼 보이게 한다.
export const CARD_ART_STYLES = [
  'Loose watercolor on textured white paper, soft bleeding washes, unpainted white space, palette of coral, mint and pale yellow, thin hand-drawn pencil border. Write the title in dark, clearly readable ink.',
  'Traditional Korean minhwa folk painting on aged hanji paper, flat mineral pigments in obangsaek red, blue, yellow, white and green, bold ink outlines, stylised clouds and pine, simple red line border.',
  // 빨강 잉크는 쏟아진 컵 같은 장면에서 피처럼 보였다.
  'Bold woodblock linocut print, only three flat inks: black, teal and cream paper, visible carving marks, strong graphic shapes, thick black border.',
  'Stained glass window, thick black lead lines, luminous jewel colours of emerald, ruby, amber and violet, geometric facets, light glowing through the glass, lead frame border.',
  'Art nouveau poster, flowing whiplash curves, flat pastel colours of sage, dusty rose and ivory, elegant botanical outline, decorative arch border.',
  'Layered paper-cut craft diorama photographed from the front, stacked coloured cardstock with real soft shadows, playful palette of tangerine, teal, pink and cream, cut-paper border.',
  '16-bit pixel art, crisp large square pixels, limited palette of magenta, cyan, purple and lemon, retro game item-card look, chunky pixel border.',
] as const;

export interface FortuneCardImagePromptInput {
  card: TarotCard;
  artStyle: string;
}

// 그림 모델에 넘기는 지시.
export const buildFortuneCardImagePrompt = ({
  card,
  artStyle,
}: FortuneCardImagePromptInput): string =>
  [
    'Generate exactly one image with your image generation tool. Do not run any shell commands.',
    `A tarot card, portrait 2:3. Art style: ${artStyle}`,
    `Scene: ${card.scene}.`,
    `The only text on the card is the title "${card.title}" in a banner at the bottom, drawn in the same art style, with no punctuation after it. No other letters or numbers. No human faces.`,
    'After the image is generated, reply with the single word DONE.',
  ].join('\n');
