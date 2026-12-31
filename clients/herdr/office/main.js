// Herdr 사무실: 떠 있는 AI 세션이 사무실에서 일하고, 쉬고, 나를 찾아온다. 이대리 직원은 볼일이 있을 때만 온다.
// props.part 가 "strip" 이면 사이드바 한 줄(입구 겸 이대리 연락 담당), "mini" 면 그 줄 위로 펼쳐지는 내 결재함(답이 필요한 사람만 줄을 선다), 아니면 사무실 탭이다.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { agents, exec, hc, layout, nextCommand, openOverlay, panes, props, run, settings, spaces, terminals, theme, window } from "herdr";
import { DESKS, ROOM, SPOTS, advance, heightAt, minutes, placePeople, step } from "./office.js";
import { demoPeople } from "./demo.js";
import { BASE, addErrand, asksOf, dismiss, dropErrand, errandPeople, errands, fetchAsks, fetchGuests, guests, recoverErrands, retryRun, sendErrand, settleAsk } from "./desk.js";
import { toSendText } from "./send.js";
import { countAsks, headline, lineUp } from "./asks.js";
import { drawMini, miniHeight } from "./mini.js";

// 다시 그리면 창 전체가 그려진다. 움직이는 사람이 있을 때만 이 박자로 그린다.
const FRAME_MS = 180;
const FRAMES_PER_STEP = 4;
// 작은 사무실은 늘 펼쳐져 있으니 세 박자에 한 번만 그린다.
const MINI_FRAMES = 3;
const MINI_BLOCK = "office-room";
const GUEST_MS = 10_000;
const ASK_MS = 3_000;
const LATER_MS = 3 * 60 * 60_000, DONE_MS = 30 * 24 * 60 * 60_000;
const NEVER = 8_640_000_000_000_000;
const TAB_NAME = "사무실";
const ART = "mods/office/art";
const INK = "#3b2f2a", PAPER = "#fffaf2", SOFT = "#8a7a6d";
const TONE = { work: "#2f9e6e", ask: "#e0523f", report: "#d9902a", rest: "#9a8c80" };
const WORD = { work: "일하는 중", ask: "답을 기다려요", report: "다 했어요", rest: "쉬는 중" };
const HOP = [0, 7, 13, 7];

const titleOf = (agent) => {
  const title = (agent.title || agent.tab_name || "").replace(/^[^\p{L}\p{N}[(]+/u, "");
  return title && title !== agent.address ? title : `${agent.space_name} 세션`;
};
const sessions = () => agents().map((agent) => ({
  key: agent.address, status: agent.status, since: agent.since, place: agent.space_name,
  title: titleOf(agent), asks: asksOf(agent, Date.now()),
}));
const everyone = () => [...sessions(), ...guests(), ...errandPeople()];

const allTabs = () => spaces().flatMap((space) => space.tabs.map((tab) => ({ ...tab, shown: space.active && tab.active })));
const officeTab = () => { const ids = panes().filter((pane) => pane.mod === "office").map((pane) => pane.tab); return allTabs().find((tab) => ids.includes(tab.id)); };
const openOffice = () => { const tab = officeTab(); if (tab) run("tab.select", { id: tab.id }); else run("tab.new", { name: TAB_NAME, mod: "office" }); };

const isMini = () => props()?.part === "mini";
const findBlock = (node, id) => (node?.id === id ? node : (node?.children ?? []).reduce((found, child) => found ?? findBlock(child, id), null));
const miniOpen = () => { const block = findBlock(layout(), MINI_BLOCK); return !!block && !block.hidden; };
const toggleMini = () => run("layout.toggle", { id: MINI_BLOCK });

export default class Office extends View {
  init(_props, cx) {
    if (props()?.part === "strip") {
      recoverErrands();
      const refresh = (cx) => cx.spawn(async () => { try { await fetchGuests(); } catch (error) { console.log(`office: 이대리 조회 실패 ${error}`); } });
      cx.timer.every(GUEST_MS, (cx) => { if (window()?.visible) refresh(cx); });
      cx.timer.every(500, (cx) => { for (const item of errands()) if (item.status === "queued") cx.spawn(async () => sendErrand(item)); });
      refresh(cx);
      const readAsks = (cx) => cx.spawn(async () => { try { await fetchAsks(); } catch (error) { console.log(`office: 할 일 읽기 실패 ${error}`); } });
      cx.timer.every(ASK_MS, (cx) => { if (window()?.visible) readAsks(cx); });
      readAsks(cx);
      // `herdr-app do office.toggle` 이나 단축키로도 여닫는다.
      cx.spawn(async () => { for (;;) if ((await nextCommand()) === "toggle") toggleMini(); });
      return;
    }
    this.actors = [];
    this.demo = props()?.demo === true;
    this.demoFrom = Date.now();
    this.first = true;
    this.frame = 0;
    this.pulls = {};
    this.input = InputState.new({ value: "", placeholder: "이어서 시킬 일 (Enter)" });
    this.input.on("submit", (_event, cx) => this.follow(cx));
    cx.timer.every(FRAME_MS, (cx) => this.beat(cx));
  }

  people(now) {
    return placePeople(this.demo ? demoPeople(now - this.demoFrom, now) : everyone(), now);
  }

  beat(cx) {
    // 다른 탭을 보는 동안은 쉰다. 오래 비웠다 돌아오면 걷지 않고 제자리에서 시작한다.
    const tab = isMini() ? null : officeTab();
    if (!window()?.visible || (isMini() && !miniOpen()) || (tab && !tab.shown)) return;
    const now = Date.now();
    if (now - (this.beatAt ?? now) > 30_000) { this.actors = []; this.first = true; }
    this.beatAt = now;
    this.frame += 1;
    if (isMini()) return this.miniBeat(now, cx);
    let changed = advance(this.actors, now);
    if (this.first || this.frame % FRAMES_PER_STEP === 0) changed = this.tick(now) || changed;
    const moving = this.actors.some((actor) => actor.walk || actor.zone === "work" || actor.zone === "ask");
    if (changed || moving) cx.notify();
  }

  gather(now) {
    this.list = this.people(now);
    this.line = lineUp(this.list);
  }

  miniBeat(now, cx) {
    if (this.frame % MINI_FRAMES !== 0) return;
    this.gather(now);
    if (this.picked && !this.line.some((person) => person.key === this.picked)) this.picked = null;
    const height = miniHeight(this.line.length, this.picked);
    if (this.size && Math.abs(this.size.height / (Number(settings()?.zoom) || 1) - height) > 1) run("layout.resize", { id: MINI_BLOCK, px: height });
    const shown = JSON.stringify([this.picked, this.line.map((person) => [person.key, person.title, person.asks?.map((ask) => [ask.text, ask.label]), minutes(person.since ?? now, now)])]);
    // 맨 앞사람만 움직인다. 카드를 보는 동안에는 움직일 것이 없다.
    if ((!this.picked && this.line.length) || shown !== this.shown) cx.notify();
    this.shown = shown;
  }

  drawMini(width, height, now) {
    this.gather(now);
    const act = {
      big: openOffice,
      // 고르는 창이 떠 있는 세션은 그 화면에서만 답할 수 있다.
      open: (person, cx) => { if (person.asks?.length || person.guest || person.errand) { this.picked = null; this.pick(person, cx); } else run("agent.focus", { terminal: person.key }); },
    };
    const person = this.line.find((item) => item.key === this.picked);
    return drawMini({ line: this.line, width, height, frame: Math.floor(this.frame / MINI_FRAMES), now, act })
      .when(!!person && width > 0, (el) => el.child(div().absolute().left(4).top(4).w(width - 8).child(div().id("card-scroll").max_h(height - 8).overflow_y_scrollbar().child(this.card(null, person, 1, now)))));
  }

  tick(now) {
    const people = this.people(now);
    const moved = step(this.actors, people, now, { first: this.first });
    this.first = false;
    this.list = people;
    const shown = JSON.stringify(people.map((person) => [person.key, person.zone, person.state, person.title, minutes(person.since ?? now, now)]));
    const same = shown === this.shown;
    this.shown = shown;
    return moved || !same;
  }

  pick(person, cx) {
    this.picked = this.picked === person.key ? null : person.key;
    this.note = null;
    this.writing = false;
    this.replyTo = null;
    if (this.picked && person.status === "done" && !this.demo && !person.errand) this.findPull(person, cx);
  }

  // 그 세션 폴더의 브랜치에 열린 PR 이 있을 때만 리뷰 버튼을 보인다.
  findPull(person, cx) {
    const cwd = terminals().find((terminal) => terminal.address === person.key)?.cwd;
    if (!cwd) return;
    cx.spawn(async (cx) => {
      let pull = null;
      try {
        const done = await exec("gh", ["pr", "view", "--json", "number,url,state,title"], { cwd, timeout: 15_000 });
        const found = JSON.parse(done.stdout);
        if (found.state === "OPEN") pull = found;
      } catch { /* 열린 PR 이 없거나 저장소가 아니다 */ }
      this.pulls = { ...this.pulls, [person.key]: pull };
      cx.notify();
    });
  }

  follow(cx) {
    const person = this.list?.find((item) => item.key === this.picked);
    const text = this.input.value().trim();
    if (!person || !text || this.sending) return;
    this.sending = true;
    this.note = "보내는 중…";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // hc 는 답을 고르는 중인 세션에는 스스로 보내지 않는다. --if idle 은 "done" 을 받지 않아 쉬는 세션에만 건다.
        const result = await hc(["send", "--json", ...(person.status === "idle" ? ["--if", "idle"] : []), person.key, toSendText(this.replyTo ? `남은 일 ${this.replyTo.no}번 답: ${text}` : text)]);
        if (result.code) throw new Error((result.stderr || result.stdout).trim().slice(0, 120));
        this.input.set_value("");
        this.writing = false;
        this.replyTo = null;
        this.note = "보냈어요.";
      } catch (error) { this.note = `보내지 못했어요 (${error?.message ?? error})`; }
      this.sending = false;
      cx.notify();
    });
  }

  switchMode(cx) {
    Object.assign(this, { demo: !this.demo, demoFrom: Date.now(), actors: [], first: true, picked: null, note: null });
    cx.notify();
  }

  strip() {
    const t = theme();
    const now = Date.now(), line = lineUp(everyone()), count = countAsks(line);
    // 오늘까지이거나 지금 멈춰 있는 일이 있으면 빨갛게 알린다.
    const hot = line.filter((person) => person.rank <= 1 && person.due <= now).length;
    return h_flex().id("office-strip").size_full().px(14).gap(10).items_center().text_size(12).text_color(t.muted).cursor_pointer().hover((style) => style.bg(t.hover))
      .on_click(() => toggleMini())
      .child(div().font_semibold().text_color(t.foreground).child(TAB_NAME))
      .child(count ? `내가 할 일 ${count}` : "할 일 없음")
      .when(hot > 0, (el) => el.child(h_flex().gap(4).items_center().text_color(TONE.ask).child("●").child(`급함 ${hot}`)))
      .child(div().flex_1()).child(div().text_color(t.dim).child(miniOpen() ? "⌄" : "⌃"));
  }

  render(_cx) {
    if (props()?.part === "strip") return this.strip();
    // 재는 크기는 화면 픽셀, 그리는 크기는 확대 전 단위다.
    const zoom = Number(settings()?.zoom) || 1;
    const width = (this.size?.width ?? 0) / zoom, height = (this.size?.height ?? 0) / zoom;
    const k = Math.min(width / ROOM.width, height / ROOM.height);
    const root = div().id("office").size_full().relative().overflow_hidden().bg("#e9c9a8")
      .on_size_change((size, cx) => {
        this.size = size;
        cx.notify();
      });
    if (isMini()) return root.child(this.drawMini(width, height, Date.now()));
    if (!k) return root;
    const scene = div().absolute().left((width - ROOM.width * k) / 2).top((height - ROOM.height * k) / 2).w(ROOM.width * k).h(ROOM.height * k).overflow_hidden();
    const put = (name, x, foot, h, ratio) => image(`${ART}/${name}`).absolute().left((x - (h * ratio) / 2) * k).top((foot - h) * k).w(h * ratio * k).h(h * k);
    const list = this.list ?? [];
    const now = Date.now();
    const doorOpen = this.actors.some((actor) => actor.fresh || actor.leaving);

    scene.child(image(`${ART}/room.jpg`).absolute().left(0).top(0).size_full())
      .child(put(doorOpen ? "door-open.png" : "door-closed.png", 440, 374, 185, 206 / 390));

    const busy = new Set(this.actors.filter((actor) => actor.zone === "work" && !actor.walk).map((actor) => actor.spot));
    const things = [
      ...DESKS.map((desk, index) => ({ y: desk.y, node: put(busy.has(index) ? `desk-on-${Math.floor(this.frame / 2 + index) % 4}.png` : "desk.png", desk.x, desk.y, 185, 473 / 370) })),
      { y: 570, node: put("sofa.png", 1130, 600, 165, 499 / 330) },
      { y: 760, node: put("coffee-station.png", 1290, 760, 210, 459 / 420) },
      ...this.actors.map((actor) => ({ y: actor.y, node: this.person(actor, list.find((item) => item.key === actor.key), k) })),
    ].sort((left, right) => left.y - right.y);
    for (const thing of things) scene.child(thing.node);
    for (const actor of this.actors) {
      const person = list.find((item) => item.key === actor.key);
      // 자리가 없어 휴게 공간에서 기다리는 사람은 이름표가 겹쳐 붙이지 않는다. 할 일은 사이드바 줄에 다 있다.
      if (person && person.state !== "rest" && person.zone === person.state) scene.child(this.tag(actor, person, k, now));
    }
    scene.child(this.board(list, k));
    const picked = this.actors.find((actor) => actor.key === this.picked);
    const person = list.find((item) => item.key === this.picked);
    if (picked && person) scene.child(this.card(picked, person, k, now));
    return root.child(scene).child(this.modeButton());
  }

  moving(node, actor) {
    const policy = { duration: actor.ms ?? 1, easing: "linear" };
    return node.transition("left", policy).transition("top", policy);
  }

  person(actor, person, k) {
    const h = heightAt(actor.y), w = (h * 250) / 300;
    const pose = actor.walk ? `${actor.walk}-${this.frame % (SIDEWAYS.has(actor.walk) ? 2 : 4)}.png` : actor.leaving ? "stand.png" : poseFile(actor, this.frame);
    if (!actor.walk) actor.fresh = false;
    const calling = !actor.walk && person?.zone === "ask";
    const picture = image(`${ART}/${actor.face}-${pose}`).w(w * k).h(h * k);
    return this.moving(div().id(`p-${actor.key}`).absolute().left((actor.x - w / 2) * k).top((actor.y - h) * k).w(w * k).h(h * k), actor)
      .cursor_pointer()
      .on_click((_event, cx) => { if (person) this.pick(person, cx); cx.notify(); })
      .child(div().absolute().left(0).top(calling ? -HOP[(this.frame + actor.face) % 4] * k : 0).child(picture));
  }

  tag(actor, person, k, now) {
    const h = heightAt(actor.y), w = (person.state === "work" ? 215 : 235) * k;
    // 앞줄은 옆 사람과 이름표가 겹치지 않게 한 칸씩 엇갈린다.
    const above = person.state === "work" ? 26 : 34 + ((actor.spot ?? 0) % 2) * 34;
    const text = Math.max(10, 17 * k);
    return this.moving(h_flex().id(`t-${actor.key}`).absolute().left(actor.x * k - w / 2).top((actor.y - h - above) * k).w(w).justify_center(), actor)
      .child(h_flex().max_w(w).gap(4 * k).px(8 * k).py(2 * k).rounded(9 * k).bg(person.state === "ask" ? TONE.ask : "#fffaf2ee").text_size(text).text_color(person.state === "ask" ? "#ffffff" : INK)
        .child(div().flex_none().text_color(person.state === "ask" ? "#ffffff" : TONE[person.state]).child(person.state === "ask" ? "!" : person.state === "report" ? "✓" : "●"))
        .child(div().min_w(0).truncate().child(person.asks?.length ? headline(person.asks[0].text) : person.title)));
  }

  // 벽 화이트보드가 곧 현황판이다.
  board(list, k) {
    const count = (zone) => list.filter((person) => person.state === zone).length;
    const rows = [["ask", "나를 기다림"], ["work", "일하는 중"], ["report", "방금 끝남"], ["rest", "쉬는 중"]];
    return v_flex().absolute().left(560 * k).top(52 * k).w(264 * k).h(162 * k).bg("#f6e6da").px(12 * k).justify_center().gap(4 * k).text_size(23 * k).text_color(INK)
      .children(rows.map(([zone, label]) => h_flex().justify_between().child(h_flex().gap(8 * k).child(div().text_color(TONE[zone]).child("●")).child(label)).child(div().font_semibold().child(`${count(zone)}명`))));
  }

  card(actor, person, k, now) {
    const button = (label, act, strong) => div().id(`c-${label}`).px(isMini() ? 8 : 10).py(isMini() ? 3 : 5).rounded(7).text_size(isMini() ? 11 : 12).cursor_pointer()
      .bg(strong ? TONE.work : "#efe3d4").text_color(strong ? "#ffffff" : INK).hover((style) => style.opacity(0.85)).on_click((_event, cx) => { act(cx); cx.notify(); }).max_w_full().truncate().child(label);
    const close = () => { this.picked = null; this.note = null; };
    const link = (url) => { exec("open", [url]).catch((error) => console.log(`office: ${error}`)); };
    const sleeping = person.state === "rest" && person.status === "done";
    const word = person.guest === "failed" ? "실패" : person.guest === "todo" ? "확인 부탁드려요" : person.asks?.length ? `부탁 ${person.asks.length}건` : person.errand?.status === "error" ? "못 했어요" : sleeping ? "끝내고 쉬는 중" : WORD[person.state];
    const pull = this.pulls[person.key];
    const buttons = this.demo ? [] : person.errand ? (person.errand.endedAt ? [button("확인했어요", () => { close(); dropErrand(person.key); }, true)] : [])
      : person.guest === "approval" ? [button("승인 보기", () => { close(); openOverlay({ mod: "idaeri", kind: "dialog", width: 620, height: 520, props: { part: "approval", base: BASE, card: person.card, name: person.name } }); }, true)]
      : person.guest === "failed" ? [
        person.retryable && button("다시 해보기", (cx) => cx.spawn(async (cx) => {
          try { await retryRun(person.runId); close(); dismiss(person.key, NEVER); } catch (error) { this.note = `다시 하지 못했어요 (${error?.message ?? error})`; }
          cx.notify();
        }), true), button("됐어요", () => { close(); dismiss(person.key, NEVER); })]
      : person.guest === "todo" ? [...(person.links ?? []).slice(0, 5).map((item) => button(item.label, () => link(item.url), true)), button("나중에", () => { close(); dismiss(person.key, now + LATER_MS); })]
      : [button({ work: "보러 가기", ask: "터미널로 가기", report: "결과 보기", rest: "터미널 열기" }[person.state], () => { close(); run("agent.focus", { terminal: person.key }); }, true),
        ["done", "idle"].includes(person.status) && !this.writing && button("이어서 시키기", () => { this.writing = true; this.replyTo = null; this.note = null; this.input.focus(); }),
        pull && button(`PR #${pull.number} 리뷰 맡기기`, () => { close(); addErrand({ title: `PR #${pull.number} 리뷰`, text: `${pull.url} 리뷰해줘`, agentType: "CODE_REVIEWER", name: "박꼼꼼" }); })];
    // 할 일마다 답하거나 치운다. 번호는 세션이 보고에 적은 번호라 그대로 답에 붙인다.
    const small = (id, label, act) => div().id(id).px(6).py(1).rounded(5).bg("#efe3d4").text_size(11).cursor_pointer().hover((style) => style.opacity(0.8)).on_click((_event, cx) => { act(); cx.notify(); }).child(label);
    const inputBox = () => Input.new(this.input).h(32).px(9).rounded(7).border_1().border_color("#dcc7b0").bg("#ffffff").text_size(12.5).text_color(INK);
    const asks = (person.asks ?? []).map((ask) => v_flex().gap(4).p(6).rounded(7).bg(this.replyTo?.text === ask.text ? "#fbe6cf" : "#fbf1e4")
      .child(div().text_size(12).child(`${ask.label ? `[${ask.label}] ` : ""}${ask.text}`))
      .child(h_flex().gap(5)
        .child(small(`re-${ask.no}`, "답하기", () => { this.replyTo = ask; this.writing = true; this.note = `${ask.no}번에 답을 보냅니다.`; this.input.focus(); }))
        .child(small(`ok-${ask.no}`, "했어요", () => settleAsk(person.key, ask, now + DONE_MS)))
        .child(small(`la-${ask.no}`, "나중에", () => settleAsk(person.key, ask, now + LATER_MS))))
      .when(this.replyTo?.text === ask.text, (el) => el.child(inputBox()).child(div().text_size(11).text_color(SOFT).child(this.note ?? ""))));
    const box = v_flex().id("card").p(12).gap(7).rounded(12).bg(PAPER).border(1).border_color("#dcc7b0").text_color(INK).text_size(13)
      .on_click(() => {})
      .child(h_flex().justify_between().child(div().text_size(11).text_color(TONE[person.state]).child(`${word} · ${minutes(person.since ?? now, now)}`))
        .child(div().id("c-close").px(5).cursor_pointer().text_color(SOFT).on_click((_event, cx) => { close(); cx.notify(); }).child("✕")))
      .child(div().font_semibold().child(person.title))
      .child(div().text_size(11).text_color(SOFT).child(person.place ?? ""))
      .when(!!person.detail, (el) => el.child(div().id("c-detail").max_h(isMini() ? 60 : 150).overflow_y_scrollbar().child(v_flex().gap(2).children(String(person.detail).split("\n").map((line) => div().min_h(6).child(line))))))
      .when(asks.length > 0, (el) => el.child(isMini() ? v_flex().gap(5).children(asks) : div().id("c-asks").max_h(220).overflow_y_scrollbar().child(v_flex().gap(5).children(asks))))
      .child(h_flex().gap(6).flex_wrap().children(buttons.filter(Boolean)))
      .when(!!this.writing && !this.replyTo, (el) => el.child(inputBox()))
      .when((!!this.note && !this.replyTo) || this.demo, (el) => el.child(div().text_size(11).text_color(SOFT).child(this.note ?? "시연용이라 버튼이 없어요.")));
    if (isMini()) return box.p(8).gap(4).rounded(8);
    const w = 250;
    // 앞줄 사람은 머리 위에, 나머지는 옆에 띄워 얼굴을 가리지 않는다.
    const front = actor.y > 800, side = actor.x > 900 ? actor.x * k - w - 50 * k : actor.x * k + 60 * k;
    const left = Math.min(Math.max(8, front ? actor.x * k - w / 2 : side), ROOM.width * k - w - 8);
    const top = Math.max(8, Math.min((actor.y - heightAt(actor.y)) * k, ROOM.height * k - 330));
    // 앞줄은 아래를 기준으로 붙여, 내용이 길어져도 위로 자란다.
    return front ? box.absolute().left(left).w(w).bottom((ROOM.height - actor.y + heightAt(actor.y) + 75) * k) : box.absolute().left(left).w(w).top(top);
  }

  modeButton() {
    const side = (label, on) => div().px(10).py(4).rounded(7).text_size(12).bg(on ? INK : "#00000000").text_color(on ? "#ffffff" : INK).child(label);
    return h_flex().id("mode").absolute().right(12).bottom(12).p(3).gap(2).rounded(10).bg("#fffaf2ee").cursor_pointer()
      .on_click((_event, cx) => this.switchMode(cx)).child(side("내 세션", !this.demo)).child(side("시연", this.demo));
  }
}

const SIDEWAYS = new Set(["left", "right"]);
const poseFile = (actor, frame) => {
  const pose = SPOTS[actor.zone]?.[actor.spot]?.pose ?? "stand";
  return pose === "type" ? `type-${(frame + actor.face) % 4}.png` : `${pose}.png`;
};
