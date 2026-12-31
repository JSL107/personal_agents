// 결재함 규칙: 세션의 마지막 보고에서 내가 직접 할 일을 뽑고, 급한 순서를 정한다. 화면은 모른다.
const HEADER = /^\s*(?:⏺\s*)?남은 일\s*(?::.*)?$/;
const ITEM = /^\s*(\d+)\.\s+(.*)$/;
const RULE = /^\s*[─━]{5}/;
// 이 명령들은 답이 아니다. 대화를 정리했을 뿐 할 일은 그대로 남아 있다.
const HOUSEKEEPING = /^\/(compact|rename|context|cost|usage|model|effort|fast|config|status|btw)\b/;
const DAY = 86_400_000;

// 보고 뒤에 내가 보낸 글이 있으면 이미 답한 것이다. 가로줄 바로 아래의 ❯ 는 아직 보내지 않은 입력칸이다.
const answered = (lines) => lines.some((line, index) => {
  const text = line.match(/^❯\s+(\S.*)$/)?.[1];
  return !!text && !RULE.test(lines[index - 1] ?? "") && !HOUSEKEEPING.test(text);
});

export const parseAsks = (screen) => {
  const lines = screen.split("\n");
  const from = lines.findLastIndex((line) => HEADER.test(line));
  if (from < 0 || answered(lines.slice(from + 1))) return [];
  const items = [];
  let blank = false;
  for (const line of lines.slice(from + 1)) {
    if (!line.trim()) { blank = true; continue; }
    const found = line.match(ITEM);
    if (found) items.push({ no: Number(found[1]), text: found[2].trim() });
    // 터미널이 줄을 바꾼 긴 항목은 이어 붙인다. 빈 줄 뒤의 글은 목록 밖이다.
    else if (!items.length || blank || !/^\s/.test(line)) break;
    else items.at(-1).text += ` ${line.trim()}`;
    blank = false;
  }
  return items.filter((item) => item.text.startsWith("(직접)")).map((item) => ({ ...item, text: item.text.slice(4).trim() }));
};

const dayOf = (time) => new Date(time).setHours(0, 0, 0, 0);

// 글에 적힌 날짜. "오늘"은 보고한 날 기준이고, 12월에 적은 1월은 다음 해다.
const dateIn = (text, reportedAt) => {
  const found = text.match(/(\d{1,2})월\s*(\d{1,2})(?:\s*[~-]\s*\d{1,2})?일/);
  const word = found ?? text.match(/오늘|내일/);
  if (!word) return null;
  const base = new Date(reportedAt);
  let due = dayOf(reportedAt) + (word[0] === "내일" ? DAY : 0);
  if (found) {
    const month = Number(found[1]) - 1;
    due = new Date(base.getFullYear() + (month - base.getMonth() < -6 ? 1 : 0), month, Number(found[2])).getTime();
  }
  const after = text.slice(word.index + word[0].length, word.index + word[0].length + 14);
  return { due, until: /까지/.test(after), later: /이후|부터/.test(after) };
};

const DECIDE = /결정|여부|승인|머지|선택|답하|답해|확정/;
export const RANK = { blocked: 0, dated: 1, decide: 2, check: 3, later: 4 };

// rank 가 작을수록 앞에 선다: 지금 멈춰 있음 → 날짜가 있음 → 결정 → 확인 → 아직 때가 아님.
export const rate = (text, reportedAt, now) => {
  const date = dateIn(text, reportedAt);
  if (!date) return { rank: DECIDE.test(text) ? RANK.decide : RANK.check, due: Infinity, label: "" };
  const days = Math.round((date.due - dayOf(now)) / DAY), day = new Date(date.due);
  const name = days === 0 ? "오늘" : days === 1 ? "내일" : `${day.getMonth() + 1}/${day.getDate()}`;
  if (date.later && days > 0) return { rank: RANK.later, due: date.due, label: `${name}부터` };
  return { rank: RANK.dated, due: date.due, label: days < 0 ? `${name} 지남` : `${name}${date.until ? "까지" : ""}` };
};

// 말풍선에 넣을 짧은 말. 첫 문장이나 콜론 앞까지가 할 일이고 뒤는 설명이다.
export const headline = (text) => text.split(/(?<=\S): |\. | — /)[0].replace(/\.$/, "");

const order = (left, right) => left.rank - right.rank || (left.due === right.due ? 0 : left.due - right.due);
export const rateAll = (asks, reportedAt, now) => asks.map((ask) => ({ ...ask, ...rate(ask.text, reportedAt, now) })).sort(order);

const GUEST = { approval: RANK.decide, failed: RANK.decide, todo: RANK.check };
// 나에게 볼일이 있는 사람만, 급한 순서로 세운다. 같은 급이면 오래 기다린 사람이 먼저다.
export const lineUp = (people) => people.flatMap((person) => {
  const top = person.asks?.[0]
    ?? (person.guest ? { rank: GUEST[person.guest] ?? RANK.check, due: Infinity }
      : person.errand ? (person.errand.endedAt ? { rank: RANK.check, due: Infinity } : null)
      : person.status === "blocked" ? { rank: RANK.blocked, due: 0 } : null);
  return top ? [{ ...person, rank: top.rank, due: top.due }] : [];
}).sort((left, right) => order(left, right) || (left.since ?? 0) - (right.since ?? 0));
export const countAsks = (line) => line.reduce((sum, person) => sum + (person.asks?.length || 1), 0);

// 그림 4, 5, 8번은 0, 1, 2번과 거의 같은 얼굴이라 줄에서는 하나로 친다.
const TWIN = { 4: 0, 5: 1, 8: 2 };
const FACES = Array.from({ length: 20 }, (_none, face) => face).filter((face) => !(face in TWIN));
const faceOf = (text) => [...text].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) % 9973, 7) % FACES.length;
// 같은 사람은 되도록 같은 얼굴을, 한 줄에는 되도록 다른 얼굴을 준다.
export const facesOf = (line) => {
  const used = new Set();
  return line.map((person) => {
    let index = person.face == null ? faceOf(person.key) : FACES.indexOf(TWIN[person.face] ?? person.face);
    for (let tries = 0; used.has(index) && tries < FACES.length; tries += 1) index = (index + 1) % FACES.length;
    used.add(index);
    return FACES[index];
  });
};
