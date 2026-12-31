import assert from "node:assert/strict";
import { DESKS, DOOR, SPOTS, placePeople, route, step } from "./office.js";
const now = 10_000_000_000;
const person = (key, status, since = now) => ({ key, status, since });
const zones = (list) => Object.fromEntries(placePeople(list, now).map((item) => [item.key, item.zone]));
assert.deepEqual(zones([person("a", "working"), person("b", "blocked"), person("c", "done"), person("d", "done", now - 7_200_000), person("e", "idle")]), { a: "work", b: "ask", c: "report", d: "rest", e: "rest" });
assert.equal(placePeople(Array.from({ length: 9 }, (_n, i) => person(`w${i}`, "working")), now).filter((item) => item.zone === "work").length, 6);

assert.equal(placePeople(Array.from({ length: 9 }, (_n, i) => person(`w${i}`, "working")), now).filter((item) => item.state === "work").length, 9, "책상이 모자라도 일하는 사람으로 센다");
let actors = [], time = now;
const tick = (list, options) => { time += 700; return step(actors, placePeople(list, time), time, options); };
tick([person("a", "idle"), person("b", "working")], { first: true });
assert.ok(actors.every((actor) => !actor.walk), "처음엔 제자리에 있다");
tick([person("a", "working"), person("b", "working")]);
const a = actors.find((actor) => actor.key === "a");
assert.ok(a.walk && a.zone === "work" && a.spot === 1, "일을 시작하면 빈 책상으로 걷는다");
for (let i = 0; i < 60; i += 1) tick([person("a", "working"), person("b", "working")]);
assert.equal(a.walk, null);
tick([person("b", "working")]);
assert.ok(a.leaving && a.path.at(-1)?.x === DOOR.x, "끝난 세션은 문으로 나간다");
for (let i = 0; i < 60; i += 1) tick([person("b", "working")]);
assert.equal(actors.length, 1);
actors = [];
const crowd = Array.from({ length: 16 }, (_n, i) => person(`r${i}`, "idle"));
tick(crowd, { first: true });
for (let i = 0; i < 200; i += 1) {
  tick(crowd);
  assert.equal(new Set(actors.map((actor) => actor.spot)).size, 16, "두 명이 한자리에 겹치지 않는다");
}
assert.ok(SPOTS.rest.length > 16);

// 어느 자리에서 어느 자리로 가든 책상 다리(책상 앞면)를 지나지 않는다.
const spots = [DOOR, ...Object.values(SPOTS).flat()];
const blocked = (point) => DESKS.some((desk) => Math.abs(point.x - desk.x) < 100 && point.y > desk.y - 60 && point.y < desk.y - 5);
for (const from of spots) for (const to of spots) {
  if (from === to) continue;
  const path = route(from, to);
  assert.equal(path.at(-1), to);
  let last = from;
  for (const point of path) {
    for (let t = 0; t <= 1; t += 0.02) assert.ok(!blocked({ x: last.x + (point.x - last.x) * t, y: last.y + (point.y - last.y) * t }), `책상을 뚫는다 ${JSON.stringify([from, to, last, point])}`);
    last = point;
  }
}

const { RANK, countAsks, facesOf, headline, lineUp, parseAsks, rate } = await import("./asks.js");
const RULE = "─".repeat(40);
const report = `⏺ 정리했습니다.

  남은 일

  1. (AI) CI 결과 확인
  2. (직접) [PR #415] 머지: 끝나면 "머지했어"라고
  알려 주세요.
  3. (직접) 1월 12일까지 답하기

  이 대화는 약 21만 토큰입니다.
  4. (직접) 목록 밖의 글

✻ Baked for 3s · done 오전 11:47`;
const mine = [{ no: 2, text: '[PR #415] 머지: 끝나면 "머지했어"라고 알려 주세요.' }, { no: 3, text: "1월 12일까지 답하기" }];
assert.deepEqual(parseAsks(report), mine, "직접 할 일만, 줄이 바뀐 항목은 이어서");
assert.deepEqual(parseAsks(`${report}\n\n❯ /compact\n  ⎿  Compacted\n\n${RULE}\n❯ 아직 안 보낸 글\n${RULE}`), mine, "정리 명령과 입력칸의 글은 답이 아니다");
assert.deepEqual(parseAsks(`${report}\n\n❯ 1. 승인\n\n⏺ 진행합니다.\n${RULE}\n❯ \n`), [], "답한 보고는 버린다");
assert.deepEqual(parseAsks(`${report}\n\n❯ 네\n\n  남은 일: 없음\n`), []);
assert.deepEqual(parseAsks("아무 보고도 없다"), []);
const dec31 = new Date(2026, 11, 31, 11).getTime();
const rated = (text, now = dec31) => { const { rank, label } = rate(text, dec31, now); return [rank, label]; };
assert.equal(rate("1월 12일까지 답", dec31, dec31).due, new Date(2027, 0, 12).getTime(), "12월에 적은 1월은 내년이다");
assert.deepEqual(rated("1월 12일까지 답"), [RANK.dated, "1/12까지"]);
assert.deepEqual(rated("1월 1~4일 매일 승인"), [RANK.dated, "내일"]);
assert.deepEqual(rated("오늘 23:12까지 켜 두기"), [RANK.dated, "오늘까지"]);
assert.deepEqual(rated("오늘 23:12까지 켜 두기", dec31 + 86_400_000), [RANK.dated, "12/31 지남"], "오늘은 보고한 날이다");
assert.deepEqual(rated("1월 5일 오전 9시 이후 말하기"), [RANK.later, "1/5부터"]);
assert.deepEqual(rated("머지 여부 결정"), [RANK.decide, ""]);
assert.deepEqual(rated("DM 내용 보기"), [RANK.check, ""]);
assert.equal(headline("[PR #415] 머지: 끝나면 알려 주세요."), "[PR #415] 머지");
const ask = (text) => ({ no: 1, text, ...rate(text, dec31, dec31) });
const line = lineUp([
  { key: "일함", status: "working", asks: [] }, { key: "끝남", status: "done", asks: [] }, { key: "맡긴 일", status: "working", errand: {} },
  { key: "결정", status: "idle", since: 2, asks: [ask("머지 여부"), ask("DM 보기")] }, { key: "먼저 온 결정", status: "idle", since: 1, asks: [ask("머지 여부")] },
  { key: "날짜", status: "done", asks: [ask("1월 12일까지 답")] }, { key: "손님", status: "blocked", guest: "todo" }, { key: "멈춤", status: "blocked", asks: [] },
]);
assert.deepEqual(line.map((item) => item.key), ["멈춤", "날짜", "먼저 온 결정", "결정", "손님"], "볼일 있는 사람만 급한 순서로");
assert.equal(countAsks(line), 6);
const crowdAsks = placePeople(Array.from({ length: 9 }, (_n, i) => ({ ...person(`a${i}`, "idle"), asks: [{}] })), now);
assert.deepEqual([crowdAsks.filter((item) => item.zone === "ask").length, crowdAsks.filter((item) => item.state === "ask").length], [4, 9], "앞줄이 차면 휴게 공간에서 기다린다");
const faces = facesOf([{ key: "손님", face: 4 }, ...Array.from({ length: 16 }, (_n, i) => ({ key: `t${i}` }))]);
assert.equal(faces[0], 0);
assert.equal(new Set(faces).size, 17, "한 줄에 같은 얼굴이 없다");
const { toSendText } = await import("./send.js");
const { spawnSync } = await import("node:child_process");
const { existsSync } = await import("node:fs");
const shell = existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash";
for (const text of ["테스트도 돌려줘", "a; touch /tmp/office-pwned", "$(touch /tmp/office-pwned)", "`touch /tmp/office-pwned`", "x\ntouch /tmp/office-pwned", "a && touch /tmp/office-pwned", "a > /tmp/office-pwned"]) {
  const run = spawnSync(shell, ["-c", toSendText(text)]);
  assert.equal(run.status, 127, "명령으로 실행되지 않는다");
}
assert.ok(!existsSync("/tmp/office-pwned"));
console.log("ok");
