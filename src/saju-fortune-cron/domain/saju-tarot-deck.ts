// 타로 78장. 카드 이름·뜻·장면을 코드가 정한다 — AI 가 카드를 지으면 매번 비슷한 제목(THE QUIET …)과
// 비슷한 풍경(노을·오솔길·새싹)으로 쏠렸다(2026-12-29 실측 97장 중 39장이 THE QUIET).
// 뜻은 겁주지 않는 말로 쓴다. 장면에는 사람 얼굴과 글자를 넣지 않는다(그림 모델이 깨뜨린다).
export interface TarotCard {
  // 그림에 찍히는 글자이자 하루 기록에 남는 이름.
  title: string;
  name: string;
  meaning: string;
  scene: string;
}

type TarotCardRow = readonly [
  title: string,
  name: string,
  meaning: string,
  scene: string,
];

const TAROT_ROWS: readonly TarotCardRow[] = [
  [
    'THE FOOL',
    '바보',
    '가벼운 마음으로 떼는 첫걸음',
    'A traveler seen from behind at a cliff edge with a small bundle on a stick, a little white dog leaping beside them',
  ],
  [
    'THE MAGICIAN',
    '마법사',
    '가진 재주를 꺼내 쓰기',
    'A table holding a cup, a sword, a wand and a coin, one raised hand holding a glowing wand, an infinity symbol floating above',
  ],
  [
    'THE HIGH PRIESTESS',
    '여사제',
    '말보다 직감에 귀 기울이기',
    'A veil patterned with pomegranates hanging between one black and one white pillar, a crescent moon resting at its foot',
  ],
  [
    'THE EMPRESS',
    '여황제',
    '넉넉하게 돌보고 누리기',
    'A cushioned throne in a ripe wheat field, a crown of stars on the seat and a heart-shaped shield leaning on it',
  ],
  [
    'THE EMPEROR',
    '황제',
    '중심을 잡고 기준 세우기',
    'A massive stone throne carved with ram heads in front of bare red mountains, a golden orb and scepter on the seat',
  ],
  [
    'THE HIEROPHANT',
    '교황',
    '배움과 믿을 만한 조언',
    'Two crossed golden keys beneath a triple crown, tall temple columns on both sides',
  ],
  [
    'THE LOVERS',
    '연인',
    '마음이 끌리는 쪽을 고르기',
    'Two swans forming a heart with their necks beneath a radiant winged sun, an apple tree on one side',
  ],
  [
    'THE CHARIOT',
    '전차',
    '방향을 정하고 밀고 나가기',
    'A star-canopied chariot pulled by one black and one white sphinx in front of a walled city',
  ],
  [
    'STRENGTH',
    '힘',
    '부드럽게 다스리는 용기',
    'A gentle lion wearing a flower garland, a calm hand resting on its mane',
  ],
  [
    'THE HERMIT',
    '은둔자',
    '혼자만의 시간에서 찾는 답',
    'A hooded cloaked figure seen from behind on a snowy peak, holding up a lantern with a star inside',
  ],
  [
    'WHEEL OF FORTUNE',
    '운명의 수레바퀴',
    '흐름이 바뀌는 때',
    'A huge ornate wheel turning among clouds, a sphinx on top and a snake sliding down one side',
  ],
  [
    'JUSTICE',
    '정의',
    '공평하게 따져 보고 정하기',
    'Balanced golden scales in front of an upright sword, a purple drape hung between two stone pillars',
  ],
  [
    'THE HANGED MAN',
    '매달린 사람',
    '잠깐 멈춰 다르게 보기',
    'A bat hanging happily upside down from a T-shaped living tree, a bright halo glowing around it',
  ],
  [
    'DEATH',
    '죽음',
    '잘 끝내고 새로 시작하기',
    'A black banner with a white rose, a white horse walking toward a sun rising between two towers',
  ],
  [
    'TEMPERANCE',
    '절제',
    '서로 다른 것을 알맞게 섞기',
    'Large feathered wings behind two goblets, water flowing in an arc from one goblet to the other, irises around',
  ],
  [
    'THE DEVIL',
    '악마',
    '나를 붙잡는 습관 알아차리기',
    'A mischievous horned goat statue holding a torch, two loose open chains lying at its feet',
  ],
  [
    'THE TOWER',
    '탑',
    '낡은 틀을 깨고 다시 짓기',
    'Lightning lifting the crown off the top of a tall stone tower, sparks and bricks scattering in the wind',
  ],
  [
    'THE STAR',
    '별',
    '희망과 천천히 돌아오는 힘',
    'One large eight-pointed star and seven smaller stars above a pool, two tilted jugs pouring water',
  ],
  [
    'THE MOON',
    '달',
    '또렷하지 않은 마음 살피기',
    'A large moon between two towers, a dog and a wolf howling, a crayfish climbing out of the water',
  ],
  [
    'THE SUN',
    '태양',
    '환하고 솔직한 기쁨',
    'A blazing sun over a wall of tall sunflowers, a white pony wearing a red ribbon',
  ],
  [
    'JUDGEMENT',
    '심판',
    '지난 일을 딛고 다시 부름받기',
    'A golden trumpet with a cross banner emerging from clouds, doors opening upward out of the sea',
  ],
  [
    'THE WORLD',
    '세계',
    '한 바퀴를 채운 완성',
    'A large oval laurel wreath tied with red ribbons, an eagle, a lion, a bull and an angel wing in the four corners',
  ],

  [
    'ACE OF WANDS',
    '지팡이 에이스',
    '불꽃처럼 떠오른 의욕',
    'One hand emerging from a cloud holding a single leafy wand that sparks at the tip',
  ],
  [
    'TWO OF WANDS',
    '지팡이 2',
    '멀리 내다보고 계획하기',
    'Two tall wands on a castle rooftop, a small globe resting on the wall between them',
  ],
  [
    'THREE OF WANDS',
    '지팡이 3',
    '보낸 배를 기다리는 설렘',
    'Three wands planted on a cliff, trading ships sailing across a golden bay below',
  ],
  [
    'FOUR OF WANDS',
    '지팡이 4',
    '함께 축하하는 자리',
    'Four wands holding up a flower garland like a festive gate, bunting and a castle behind',
  ],
  [
    'FIVE OF WANDS',
    '지팡이 5',
    '부딪치며 맞춰 가는 의견',
    'Five wands clashing in midair at different angles, dust and leaves flying around',
  ],
  [
    'SIX OF WANDS',
    '지팡이 6',
    '애쓴 일을 인정받기',
    'A decorated white horse in a parade, a laurel wreath hanging on the tallest of six wands',
  ],
  [
    'SEVEN OF WANDS',
    '지팡이 7',
    '내 자리를 당당히 지키기',
    'One wand standing firm on a hilltop, six wands rising toward it from below',
  ],
  [
    'EIGHT OF WANDS',
    '지팡이 8',
    '빠르게 풀리는 소식',
    'Eight wands flying in parallel across an open sky like arrows',
  ],
  [
    'NINE OF WANDS',
    '지팡이 9',
    '끝까지 버티는 힘',
    'Nine wands standing like a fence at night, a patched shield leaning against the middle one',
  ],
  [
    'TEN OF WANDS',
    '지팡이 10',
    '짐을 나누고 덜어 내기',
    'A heavy bundle of ten wands strapped to a small wooden cart outside a town gate',
  ],
  [
    'PAGE OF WANDS',
    '지팡이 시종',
    '호기심으로 여는 새 소식',
    'A salamander on a desert dune looking up at a single budding wand, a feathered cap hung on it',
  ],
  [
    'KNIGHT OF WANDS',
    '지팡이 기사',
    '망설임 없이 뛰어드는 열정',
    'A rearing chestnut horse with a flame-shaped mane, a wand strapped to its saddle, pyramids behind',
  ],
  [
    'QUEEN OF WANDS',
    '지팡이 여왕',
    '밝은 자신감으로 끌어당기기',
    'A black cat sitting proudly before a throne carved with lions, a sunflower and a wand on the seat',
  ],
  [
    'KING OF WANDS',
    '지팡이 왕',
    '큰 그림을 그리는 추진력',
    'A throne patterned with lions and salamanders, a flame-shaped crown and a blooming wand on it',
  ],

  [
    'ACE OF CUPS',
    '컵 에이스',
    '마음이 차오르는 시작',
    'A single overflowing chalice held by a hand from a cloud, five streams of water, a white dove diving down',
  ],
  [
    'TWO OF CUPS',
    '컵 2',
    '마음이 통하는 만남',
    'Two cups clinking together, two snakes entwined around a staff topped with a winged lion head',
  ],
  [
    'THREE OF CUPS',
    '컵 3',
    '친구와 나누는 즐거움',
    'Three raised cups meeting in a toast, garlands of grapes and pumpkins below',
  ],
  [
    'FOUR OF CUPS',
    '컵 4',
    '놓치고 있던 것 돌아보기',
    'Three cups on the grass under a big tree, a fourth cup offered by a hand from a small cloud',
  ],
  [
    'FIVE OF CUPS',
    '컵 5',
    '아쉬움 뒤에 남은 것 보기',
    'Three tipped cups in the foreground and two full cups standing behind, a bridge leading to a small castle',
  ],
  [
    'SIX OF CUPS',
    '컵 6',
    '그리운 기억과 다정함',
    'Six cups filled with white flowers in an old village courtyard, a pair of childhood mittens on the step',
  ],
  [
    'SEVEN OF CUPS',
    '컵 7',
    '많은 바람 중에서 추리기',
    'Seven cups floating on clouds, holding a castle, jewels, a wreath, a dragon, a snake, a veil and a mask',
  ],
  [
    'EIGHT OF CUPS',
    '컵 8',
    '미련을 두고 다음으로 가기',
    'Eight stacked cups left on a rocky shore under an eclipsed moon, footprints leading toward mountains',
  ],
  [
    'NINE OF CUPS',
    '컵 9',
    '바라던 만족과 여유',
    'Nine golden cups arranged on a curved shelf draped in blue cloth, a cozy bench in front',
  ],
  [
    'TEN OF CUPS',
    '컵 10',
    '편안한 사람들과의 행복',
    'Ten cups shining along a rainbow above a small cottage, kites flying in the yard',
  ],
  [
    'PAGE OF CUPS',
    '컵 시종',
    '뜻밖에 찾아온 귀여운 마음',
    'A small fish popping its head out of a golden cup, playful waves behind',
  ],
  [
    'KNIGHT OF CUPS',
    '컵 기사',
    '진심을 담아 건네는 제안',
    'A white horse with a winged helmet on its saddle stepping calmly across a stream, a cup carried on a cushion',
  ],
  [
    'QUEEN OF CUPS',
    '컵 여왕',
    '다정하게 마음 알아주기',
    'An ornate lidded cup on a shell-shaped throne at the seashore, colorful pebbles all around',
  ],
  [
    'KING OF CUPS',
    '컵 왕',
    '출렁여도 잔잔한 마음',
    'A stone throne floating on rolling waves, a cup and a fish amulet on the seat, a dolphin jumping nearby',
  ],

  [
    'ACE OF SWORDS',
    '검 에이스',
    '한 번에 또렷해지는 생각',
    'A single upright sword held by a hand from a cloud, a crown and an olive branch hanging on its tip',
  ],
  [
    'TWO OF SWORDS',
    '검 2',
    '둘 사이에서 천천히 고르기',
    'Two crossed swords with a blindfold ribbon tied around them, a calm sea with a thin crescent moon',
  ],
  [
    'THREE OF SWORDS',
    '검 3',
    '속상한 마음 솔직히 달래기',
    'A red heart with three swords through it, rain clouds parting to let light in',
  ],
  [
    'FOUR OF SWORDS',
    '검 4',
    '제대로 쉬며 힘 모으기',
    'Three swords hanging on a chapel wall and one laid flat beneath a soft bed, light from an arched window',
  ],
  [
    'FIVE OF SWORDS',
    '검 5',
    '이기는 것보다 중요한 것 보기',
    'Five swords scattered on a windy beach, jagged clouds racing across the sky',
  ],
  [
    'SIX OF SWORDS',
    '검 6',
    '더 잔잔한 곳으로 옮겨 가기',
    'A small ferry carrying six upright swords from choppy water into smooth water',
  ],
  [
    'SEVEN OF SWORDS',
    '검 7',
    '꾀보다 솔직한 방법 찾기',
    'A sly fox tiptoeing away from striped tents with five swords, two swords left standing behind',
  ],
  [
    'EIGHT OF SWORDS',
    '검 8',
    '스스로 묶은 매듭 풀기',
    'Eight swords standing in a ring around a loosened ribbon, an open gap in the ring, a castle on a rock',
  ],
  [
    'NINE OF SWORDS',
    '검 9',
    '밤새 커진 걱정 내려놓기',
    'Nine swords on a dark wall above an empty bed, a quilt decorated with roses, a candle still burning',
  ],
  [
    'TEN OF SWORDS',
    '검 10',
    '바닥을 짚고 다시 일어서기',
    'Ten swords planted in the ground, a bright yellow dawn breaking under a black sky',
  ],
  [
    'PAGE OF SWORDS',
    '검 시종',
    '궁금한 것 똑똑하게 묻기',
    'A sword raised on a windy ridge, a flock of birds circling, a scarf streaming in the gust',
  ],
  [
    'KNIGHT OF SWORDS',
    '검 기사',
    '빠르게 결단하고 달리기',
    'A white horse charging at full gallop into the wind, a sword and torn storm clouds stretched by speed',
  ],
  [
    'QUEEN OF SWORDS',
    '검 여왕',
    '분명하고 솔직한 말',
    'A throne carved with butterflies high above the clouds, an upright sword and a single bird',
  ],
  [
    'KING OF SWORDS',
    '검 왕',
    '차분하고 공정한 판단',
    'A tall blue throne with a sword laid across it, a chessboard at its foot, cypress trees behind',
  ],

  [
    'ACE OF PENTACLES',
    '동전 에이스',
    '손에 잡히는 좋은 기회',
    'A single large gold coin with a star held by a hand from a cloud, a garden arch covered in lilies',
  ],
  [
    'TWO OF PENTACLES',
    '동전 2',
    '여러 일을 가볍게 저글링하기',
    'Two coins looped by an infinity-shaped ribbon in the air, two ships riding tall waves',
  ],
  [
    'THREE OF PENTACLES',
    '동전 3',
    '솜씨를 모아 함께 만들기',
    'Three coins carved in a cathedral arch, a stonemason hammer, chisel and blueprint scroll on a bench',
  ],
  [
    'FOUR OF PENTACLES',
    '동전 4',
    '쥔 손을 조금 느슨하게',
    'A dragon curled tightly around four gold coins in front of a city skyline',
  ],
  [
    'FIVE OF PENTACLES',
    '동전 5',
    '힘들 땐 도움 청하기',
    'Five coins glowing in a lit chapel window on a snowy night, a welcoming open door beside it',
  ],
  [
    'SIX OF PENTACLES',
    '동전 6',
    '주고받는 마음의 균형',
    'Balanced scales with six coins falling gently into open hands below',
  ],
  [
    'SEVEN OF PENTACLES',
    '동전 7',
    '자라는 것을 기다려 주기',
    'A leafy vine with seven coins growing like fruit, a hoe resting against it',
  ],
  [
    'EIGHT OF PENTACLES',
    '동전 8',
    '꾸준히 갈고닦는 솜씨',
    'A craft workbench with a hammer and one half-carved coin, seven finished coins hanging on a post',
  ],
  [
    'NINE OF PENTACLES',
    '동전 9',
    '혼자서도 넉넉한 여유',
    'A hooded falcon perched on a glove in a vineyard, nine coins among the ripe grapes',
  ],
  [
    'TEN OF PENTACLES',
    '동전 10',
    '오래 쌓아 온 든든함',
    'Ten coins arranged on a family manor gate, two white greyhounds resting under the archway',
  ],
  [
    'PAGE OF PENTACLES',
    '동전 시종',
    '배우며 차근차근 모으기',
    'A rabbit in a green meadow gazing up at a single floating coin, plowed fields in the distance',
  ],
  [
    'KNIGHT OF PENTACLES',
    '동전 기사',
    '느려도 믿음직한 걸음',
    'A sturdy black draft horse standing still in a plowed field, a coin on its saddle and oak leaves on its bridle',
  ],
  [
    'QUEEN OF PENTACLES',
    '동전 여왕',
    '살림을 살뜰히 챙기기',
    'A throne carved with fruit and goats under a rose arbor, a large coin on a cushion, a hare nearby',
  ],
  [
    'KING OF PENTACLES',
    '동전 왕',
    '든든하게 이룬 풍요',
    'A throne decorated with bull heads and grapevines in front of a castle, a large coin and scepter on the seat',
  ],
];

export const TAROT_DECK: readonly TarotCard[] = TAROT_ROWS.map(
  ([title, name, meaning, scene]) => ({ title, name, meaning, scene }),
);

export const CARD_LINE_PREFIX = '🃏 오늘의 카드:';

export const renderCardLine = ({ name, title, meaning }: TarotCard): string =>
  `${CARD_LINE_PREFIX} ${name}(${title}) · ${meaning}`;
