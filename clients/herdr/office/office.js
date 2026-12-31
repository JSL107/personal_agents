// 사무실 규칙: 누가 어느 구역에 있어야 하는지, 자리는 어디인지만 정한다. 그리기는 main.js.
export const ROOM = { width: 1400, height: 900 };
export const DOOR = { x: 440, y: 385 };
const RECENT_MS = 60 * 60_000;

// 좌표는 발끝 위치다.
export const DESKS = [545, 725].flatMap((y) => [290, 550, 810].map((x) => ({ x, y })));
export const SPOTS = {
  work: DESKS.map((desk) => ({ x: desk.x - 5, y: desk.y + 30, pose: "type" })),
  // 앞줄 왼쪽은 나를 부르는 사람, 오른쪽은 끝낸 사람. 겹치지 않게 나눠 쓴다.
  ask: [370, 490, 610, 250].map((x) => ({ x, y: 885, pose: "stand" })),
  report: [750, 880, 1010, 1140].map((x) => ({ x, y: 880, pose: "papers" })),
  rest: [
    { x: 1085, y: 575, pose: "sofa" }, { x: 1170, y: 590, pose: "sofa" }, { x: 1150, y: 760, pose: "drink" },
    { x: 1100, y: 430, pose: "read" }, { x: 170, y: 500, pose: "water" }, { x: 985, y: 415, pose: "stand" },
    { x: 110, y: 630, pose: "stand" }, { x: 1290, y: 520, pose: "read" }, { x: 960, y: 690, pose: "drink" },
    { x: 1265, y: 865, pose: "stand" }, { x: 1050, y: 500, pose: "read" }, { x: 420, y: 610, pose: "write" },
    { x: 680, y: 610, pose: "drink" }, { x: 975, y: 560, pose: "stand" }, { x: 1055, y: 700, pose: "write" },
    { x: 150, y: 760, pose: "stand" }, { x: 1215, y: 450, pose: "stand" },
  ],
};

// 뒤쪽에 있을수록 작게 보인다.
export const heightAt = (y) => 122 + ((y - 380) / 520) * 53;

export const minutes = (since, now) => {
  const total = Math.max(0, Math.floor((now - since) / 60_000));
  if (total < 1) return "방금";
  if (total < 60) return `${total}분`;
  if (total < 1440) return `${Math.floor(total / 60)}시간`;
  return `${Math.floor(total / 1440)}일`;
};

const zoneOf = (person, now) => {
  if (person.status === "working") return "work";
  if (person.status === "blocked" || person.asks?.length) return "ask";
  if (person.status === "done" && now - (person.since ?? 0) < RECENT_MS) return "report";
  return "rest";
};

// zone 은 서 있는 구역, state 는 실제 상태다. 자리가 모자라면 둘이 달라진다.
// 구역을 정한다. 앞줄이 차면 최근 것만 앞에 서고 나머지는 휴게 공간에서 기다린다.
export const placePeople = (people, now) => {
  const used = {};
  return [...people]
    .sort((left, right) => (right.since ?? 0) - (left.since ?? 0))
    .map((person) => {
      const wanted = zoneOf(person, now);
      used[wanted] = (used[wanted] ?? 0) + 1;
      const zone = person.status === "blocked" || used[wanted] <= SPOTS[wanted].length ? wanted : "rest";
      return { ...person, zone, state: wanted };
    });
};

const distance = (from, to) => Math.hypot(to.x - from.x, to.y - from.y);
export const walkPose = (from, to) => {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (Math.abs(dx) > Math.abs(dy) * 0.6) return dx > 0 ? "right" : "left";
  return dy < 0 ? "up" : "down";
};
const walkMs = (from, to) => Math.max(250, Math.round((distance(from, to) / 210) * 1000));

const freeSpot = (actors, zone, random) => {
  const free = SPOTS[zone].map((_spot, index) => index).filter((index) => !actors.some((actor) => actor.zone === zone && actor.spot === index));
  if (!free.length) return null;
  return zone === "rest" ? free[Math.floor(random() * free.length)] : free[0];
};

// 책상 줄 사이의 가로 통로 셋과, 그 양옆의 세로 통로로만 다닌다.
const LANES = [400, 610, 820], LEFT_AISLE = 120, RIGHT_AISLE = 985;
const laneOf = (y) => LANES.reduce((best, lane) => (Math.abs(lane - y) < Math.abs(best - y) ? lane : best));
const amongDesks = (point) => point.x > LEFT_AISLE + 40 && point.x < RIGHT_AISLE - 40;
export const route = (from, to) => {
  if (!amongDesks(from) && !amongDesks(to) && (from.x < 500) === (to.x < 500)) return [to];
  const start = laneOf(from.y), end = laneOf(to.y);
  const points = [];
  if (amongDesks(from)) points.push({ x: from.x, y: start });
  if (start !== end || !amongDesks(from) || !amongDesks(to)) {
    const viaLeft = Math.abs(from.x - LEFT_AISLE) + Math.abs(to.x - LEFT_AISLE), viaRight = Math.abs(from.x - RIGHT_AISLE) + Math.abs(to.x - RIGHT_AISLE);
    const aisle = !amongDesks(from) ? (from.x < 500 ? LEFT_AISLE : RIGHT_AISLE) : !amongDesks(to) ? (to.x < 500 ? LEFT_AISLE : RIGHT_AISLE) : viaLeft < viaRight ? LEFT_AISLE : RIGHT_AISLE;
    if (amongDesks(from)) points.push({ x: aisle, y: start });
    points.push({ x: aisle, y: end });
    if (!amongDesks(from) && !amongDesks(to)) points.push({ x: to.x < 500 ? LEFT_AISLE : RIGHT_AISLE, y: end });
  }
  if (amongDesks(to)) points.push({ x: to.x, y: end });
  // 거의 제자리인 꺾임은 걸음으로 치지 않는다.
  return [...points.filter((point, index) => distance(index ? points[index - 1] : from, point) > 25), to];
};
const nextLeg = (actor, now) => {
  const target = actor.path.shift();
  const ms = walkMs(actor, target);
  Object.assign(actor, { walk: walkPose(actor, target), ms, arriveAt: now + ms, x: target.x, y: target.y });
};
const send = (actor, target, now) => { actor.path = route(actor, target); nextLeg(actor, now); };

// 도착한 사람을 다음 모퉁이로 보내거나 세운다. 바뀐 게 있으면 true.
export const advance = (actors, now) => {
  let changed = false;
  for (const actor of actors) {
    if (!actor.walk || now < actor.arriveAt) continue;
    if (actor.path.length) nextLeg(actor, now); else actor.walk = null;
    changed = true;
  }
  return changed;
};

// 한 박자. actors 를 고치고, 다시 그려야 하면 true 를 준다.
export const step = (actors, people, now, { random = Math.random, first = false, characters = 20 } = {}) => {
  let changed = advance(actors, now);
  for (let index = actors.length - 1; index >= 0; index -= 1) {
    const actor = actors[index];
    if (people.some((person) => person.key === actor.key)) { actor.leaving = false; continue; }
    if (!actor.leaving) { actor.leaving = true; actor.zone = null; actor.spot = null; send(actor, DOOR, now); changed = true; }
    else if (!actor.walk) { actors.splice(index, 1); changed = true; }
  }
  for (const person of people) {
    let actor = actors.find((item) => item.key === person.key);
    if (!actor) {
      const taken = actors.map((item) => item.face);
      const free = Array.from({ length: characters }, (_none, face) => face).filter((face) => !taken.includes(face));
      actor = { key: person.key, face: person.face ?? (free.length ? free[Math.floor(random() * free.length)] : actors.length % characters), ...DOOR, zone: null, spot: null, walk: null, nextMove: 0, fresh: true };
      actors.push(actor); changed = true;
    }
    if (actor.zone === person.zone && actor.spot !== null) continue;
    const spot = freeSpot(actors.filter((item) => item !== actor), person.zone, random) ?? Math.floor(random() * SPOTS[person.zone].length);
    Object.assign(actor, { zone: person.zone, spot });
    const target = SPOTS[person.zone][spot];
    if (first) Object.assign(actor, { x: target.x, y: target.y });
    else send(actor, target, now);
    actor.nextMove = now + 4000 + random() * 9000;
    changed = true;
  }
  // 쉬는 사람은 한 번에 한 명씩 자리를 옮긴다.
  const restless = actors.find((actor) => actor.zone === "rest" && !actor.walk && now >= actor.nextMove);
  if (restless) {
    const spot = freeSpot(actors, "rest", random);
    restless.nextMove = now + 8000 + random() * 14000;
    if (spot !== null) { restless.spot = spot; send(restless, SPOTS.rest[spot], now); changed = true; }
  }
  return changed;
};
