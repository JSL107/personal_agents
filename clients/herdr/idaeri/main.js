// 이대리 무대: 직원 중 지금 볼 사람만 최대 3명이 말을 걸고, 그 자리에서 처리하거나 일을 시킨다.
// 누구를 올릴지는 stage.js 가 정한다. 사이드바 블록이 본체이고 props.part 로 창을 겸한다:
//   approval(승인 보기) · talk(직원과 대화) · today(오늘 상황) · roster(전체 직원)
// shortcut: 10초 조회다. 이 앱의 fetch 는 스트림을 못 읽는다. 지원되면 /v1/console/stream 으로 바꾼다.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { appHome, closeOverlay, exec, openOverlay, props, run, setShared, settings, shared, theme, window } from "herdr";
import { ago, buildStage, facePath } from "./stage.js";

const POLL_MS = 10_000;
const SUBMITTED_HIDE_MS = 30_000;
const SNOOZE_MS = 3 * 60 * 60_000;
const ROW = 52;
const base = () => props()?.base ?? "http://127.0.0.1:3099";
const submitted = () => shared("idaeri.submitted") ?? [];
// 이대리에게 시킨 마지막 일. 창은 적기만 하고, 늘 떠 있는 사이드바가 보내고 답을 받는다.
const lastAsk = () => shared("idaeri.ask") ?? null;
const patchAsk = (id, change) => { if (lastAsk()?.id === id) setShared("idaeri.ask", { ...lastAsk(), ...change }); };
const isAsking = () => ["queued", "running"].includes(lastAsk()?.status);

const ask = (text, agent) => {
  if (!text.trim() || isAsking()) return false;
  const now = Date.now();
  setShared("idaeri.ask", { id: `herdr-${now}`, text: text.trim(), agentType: agent?.agentType ?? null, status: "queued", at: now });
  return true;
};

const read = async (path) => {
  const response = await fetch(`${base()}/v1/console/${path}`);
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  return (await response.json()).data;
};

const post = async (path) => {
  const response = await fetch(`${base()}/v1/console/${path}`, { method: "POST" });
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(body?.message ?? `서버 응답 ${response.status}`);
};

const openLink = (url) => { if (url?.startsWith("https://")) exec("open", [url]).catch((error) => console.log(`idaeri: ${error}`)); };

const face = (agentType, pose, height) => image(facePath(agentType, pose)).h(height).w(height * (750 / 900)).flex_none();
// 일하는 사람과 나를 부르는 사람만 움직인다.
const lively = (picture, height, move) => {
  const box = div().relative().flex_none().h(height + 3).w(height * (750 / 900));
  return box.child(div().absolute().left(0).top(3).when(!!move, (el) => el.loop("top", { from: 3, to: 0, period: move })).child(picture));
};

const open = (part, width, height, more) => openOverlay({ mod: "idaeri", kind: "dialog", width, height, props: { part, base: base(), ...more } });

export default class Idaeri extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "stage";
    if (this.part === "stage" || this.part === "talk") this.makeInput();
    if (this.part !== "stage") {
      this.handle = cx.focus_handle();
      this.handle.focus();
      if (this.part === "talk") {
        this.input.focus();
        // 이미 읽은 답이면 무대에서 내린다. 창이 열린 채 도착한 답도 같다.
        cx.timer.every(500, () => this.markSeen());
        this.markSeen();
      }
      return;
    }
    this.lingering = [];
    this.working = [];
    this.dismissed = JSON.parse(localStorage.getItem("dismissed") ?? "[]");
    this.snoozed = JSON.parse(localStorage.getItem("snoozed") ?? "{}");
    // 앱이 꺼지면 기다리던 답도 끊긴다. 영원히 "보내는 중" 으로 두지 않는다.
    if (lastAsk()?.status === "running") patchAsk(lastAsk().id, { status: "error", answer: "답을 기다리던 중에 화면이 다시 시작됐어요. 일은 계속됐을 수 있어요." });
    cx.timer.every(POLL_MS, (cx) => { if (window()?.visible) this.refresh(cx); });
    cx.timer.every(300, (cx) => { if (lastAsk()?.status === "queued") this.send(cx); });
    this.refresh(cx);
  }

  makeInput() {
    this.input = InputState.new({ value: "", placeholder: this.part === "stage" ? "이대리에게 시키기" : "무엇을 맡길까요?" });
    this.input.on("submit", (_e, cx) => {
      if (!ask(this.input.value(), props()?.agent)) return;
      this.input.set_value("");
      if (this.part === "stage") { this.input.blur(); open("talk", 560, 520, {}); }
      cx.notify();
    });
  }

  markSeen() {
    const last = lastAsk();
    const shown = !props().agent || last?.agentType === props().agent.agentType;
    if (last && shown && !last.seen && !isAsking()) patchAsk(last.id, { seen: true });
  }

  send(cx) {
    const { id, text, agentType } = lastAsk();
    patchAsk(id, { status: "running" });
    const body = JSON.stringify({ text, commandId: id, ...(agentType ? { agentTypeHint: agentType } : {}) });
    cx.spawn(async (cx) => {
      let result;
      try {
        // Finder 에서 연 앱의 PATH 에는 nvm 의 node 가 없다. 셸 설정을 읽혀 찾고, 셸이 찍는 글은 버린다.
        const done = await exec("/bin/zsh", ["-lic", 'node "$@"', "idaeri", `${appHome()}/mods/idaeri/ask.mjs`, base(), body], { timeout: 600_000 });
        const line = done.stdout.trim().split("\n").pop();
        if (!line.startsWith("{")) throw new Error(done.stderr.trim().split("\n").pop() || "node 실행 실패");
        result = JSON.parse(line);
      } catch (error) {
        result = { error: `보내지 못했어요 (${error?.message ?? error})` };
      }
      patchAsk(id, { status: result.error ? "error" : "done", answer: result.error ?? result.answer });
      this.refresh(cx);
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        // 브리핑이 실패해도 승인·진행은 보여야 한다.
        const [snapshot, activity, briefing] = await Promise.all([read("snapshot"), read("activity"), read("briefing").catch(() => this.briefing)]);
        const now = Date.now();
        const current = buildStage({ snapshot, activity, now }).working;
        // 창이 오래 가려졌다 돌아온 경우 옛 완료를 "방금" 으로 띄우지 않는다.
        if (this.updatedAt && now - this.updatedAt < POLL_MS * 3) {
          for (const agentType of this.working) if (!current.includes(agentType)) this.lingering.push({ agentType, endedAt: now });
        }
        this.lingering = this.lingering.filter((item) => now - item.endedAt < 60_000);
        this.working = current;
        // 누른 카드는 서버 목록에서 빠질 때까지 숨긴다. 빠졌다 돌아오면 반영 실패이므로 다시 보인다.
        const waiting = new Set(snapshot.approvals.map((approval) => approval.id));
        const kept = submitted().filter((item) => waiting.has(item.id) && now - item.at < SUBMITTED_HIDE_MS);
        if (kept.length !== submitted().length) setShared("idaeri.submitted", kept);
        Object.assign(this, { snapshot, activity, briefing, updatedAt: now, offline: false });
      } catch (error) {
        this.offline = true;
        console.log(`idaeri: 조회 실패 ${error}`);
      }
      this.loading = false;
      // 다시 그리면 창 전체가 그려진다. 보이는 내용이 바뀔 때만 알린다.
      const next = JSON.stringify([this.offline, this.view(), this.briefing?.dailyReport]);
      if (next !== this.drawn) { this.drawn = next; cx.notify(); }
    });
  }

  view() {
    if (!this.snapshot) return null;
    const { snapshot, activity, briefing, lingering, dismissed, snoozed } = this;
    return buildStage({ snapshot, activity, briefing, lingering, dismissed, snoozed, ask: lastAsk(), now: Date.now(), submitted: submitted().map((item) => item.id) });
  }

  dismiss(runId, cx) {
    this.dismissed = [...this.dismissed, runId].slice(-50);
    localStorage.setItem("dismissed", JSON.stringify(this.dismissed));
    cx.notify();
  }

  snooze(key, cx) {
    this.snoozed = { [key]: Date.now() + SNOOZE_MS };
    localStorage.setItem("snoozed", JSON.stringify(this.snoozed));
    cx.notify();
  }

  retry(row, cx) {
    if (this.retrying) return;
    this.retrying = row.runId;
    this.retryError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await post(`runs/${encodeURIComponent(row.runId)}/retry`);
        this.dismiss(row.runId, cx);
      } catch (error) {
        this.retryError = { runId: row.runId, text: error?.message ?? String(error) };
      }
      this.retrying = null;
      cx.notify();
      this.refresh(cx);
    });
  }

  talkTo(agentType) {
    const agent = this.snapshot.agents.find((item) => item.agentType === agentType);
    open("talk", 560, 520, agentType === "ROUTER" ? {} : { agent, runs: this.activity.recentRuns.filter((item) => item.agentType === agentType).slice(0, 3) });
  }

  // 사이드바 칸 높이를 무대 인원에 맞춘다. 값이 바뀔 때만 명령을 보낸다.
  fit(px) {
    if (this.height === px) return;
    this.height = px;
    run("layout.resize", { id: "idaeri", px });
  }

  row(t, row) {
    const color = { answer: t.accent, approval: t.blocked, failed: t.ansi1, working: t.working, todo: t.accent, done: t.done, rest: t.dim }[row.kind];
    const pose = { working: "writing", rest: "drinking" }[row.kind] ?? "idle";
    const move = { working: 700, answer: 420, approval: 420 }[row.kind];
    const text = this.retryError && this.retryError.runId === row.runId ? this.retryError.text : row.text;
    const action = (id, label, onClick, quiet) =>
      h_flex().id(`${id}-${row.agentType}`).h(22).px(quiet ? 4 : 8).flex_none().items_center().rounded(6)
        .text_size(11).text_color(quiet ? t.dim : color).cursor_pointer()
        .when(!quiet, (el) => el.bg(color + "26").font_semibold()).hover((s) => s.opacity(0.75))
        .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }).child(label);
    const buttons = {
      answer: () => [action("read", "보기", () => open("talk", 560, 520, {}))],
      approval: () => [action("see", "보기", () => open("approval", 620, 520, { card: row.card, name: row.name }))],
      failed: () => [
        action("skip", "됐어요", (_e, cx) => this.dismiss(row.runId, cx), row.retryable),
        ...(row.retryable ? [action("retry", this.retrying === row.runId ? "…" : "다시", (_e, cx) => this.retry(row, cx))] : []),
      ],
      todo: () => [
        action("later", "나중에", (_e, cx) => this.snooze(row.key, cx), true),
        action("go", "보기", () => (row.targets.length === 1 ? openLink(row.targets[0].url) : this.openToday())),
      ],
    }[row.kind]?.() ?? [];
    return h_flex().id(`row-${row.agentType}`).h(ROW).px(8).gap(8).flex_none().items_center().rounded(7).cursor_pointer()
      .when(row.kind === "approval" || row.kind === "answer", (el) => el.bg(color + "14"))
      .hover((s) => s.bg(t.hover)).on_click(() => this.talkTo(row.agentType))
      .child(lively(face(row.agentType, pose, 42), 42, move))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(row.name))
          .when(row.kind === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(color).spin(900)))
          .child(div().min_w(0).truncate().text_size(11).text_color(color)
            .child([row.label, row.time, row.count > 1 ? `${row.count}건` : ""].filter(Boolean).join(" · "))))
        .child(h_flex().gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(text))
          .children(buttons)));
  }

  openToday() {
    open("today", 620, 600, { briefing: this.briefing, runs: this.activity.recentRuns, agents: this.snapshot.agents });
  }

  stage() {
    const t = theme();
    const view = this.view();
    const { approval = 0, failed = 0, working = 0 } = view?.counts ?? {};
    const root = v_flex().id("idaeri").size_full().px(8).pt(8).gap(2).border_t_1().border_color(t.border).text_size(12.5)
      .on_size_change((size, cx) => {
        const narrow = size.width / (settings().zoom ?? 1) < 160;
        if (narrow !== this.narrow) { this.narrow = narrow; cx.notify(); }
      });
    if (this.narrow) {
      this.fit(64);
      const urgent = approval + failed;
      return root.items_center().child(lively(face("ROUTER", working ? "writing" : "idle", 34), 34, urgent ? 420 : working ? 700 : 0))
        .when(urgent > 0, (el) => el.child(div().text_size(11).font_semibold().text_color(t.blocked).child(String(urgent))));
    }
    const report = this.briefing?.dailyReport;
    const today = report ? `오늘 ${report.succeeded}건${report.failed ? ` · 실패 ${report.failed}` : ""}` : "";
    const status = this.offline
      ? view ? `연결 끊김 · ${ago(Date.now() - this.updatedAt)} 전 기준` : "서버 연결 안 됨"
      : [approval && `승인 ${approval}`, failed && `실패 ${failed}`, working && `진행 ${working}`].filter(Boolean).join(" · ") || today;
    const header = root.child(h_flex().id("header").h(22).px(8).flex_none().items_center().justify_between().rounded(6)
      .when(!!view, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openToday()))
      .child(div().text_color(t.muted).child("이대리"))
      .child(div().text_size(11.5).text_color(this.offline || failed ? t.ansi1 : approval ? t.blocked : t.dim).child(view ? `${status} ›` : status)));
    if (!view) { this.fit(36); return header; }

    const [latest] = view.recent;
    // 볼 일이 없으면 마지막으로 일한 사람이 무엇을 끝냈는지 말한다.
    const rows = view.stage.length > 0 ? view.stage : [latest
      ? { kind: "rest", agentType: latest.agentType, name: latest.name, label: `${latest.time} 전`, text: `${latest.title} 끝냈어요` }
      : { kind: "rest", agentType: "ROUTER", name: "이대리", label: "", text: "시킬 일 있으면 불러 주세요" }];
    const link = (id, label, onClick) => h_flex().id(id).h(24).px(8).items_center().rounded(6).cursor_pointer()
      .text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
    this.fit(36 + rows.length * (ROW + 2) + 36 + 30);
    return header
      .child(v_flex().flex_none().gap(2).when(!!this.offline, (el) => el.opacity(0.45)).children(rows.map((row) => this.row(t, row))))
      .child(isAsking()
        ? h_flex().id("asking").h(32).px(10).gap(7).flex_none().items_center().rounded(8).bg(t.raised).cursor_pointer().on_click(() => open("talk", 560, 520, {}))
          .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(lastAsk().text))
        : Input.new(this.input).h(32).px(10).flex_none().rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12).text_color(t.foreground))
      .child(h_flex().flex_none().pt(2).items_center().justify_between()
        .child(link("today", "오늘 상황", () => this.openToday()))
        .child(link("roster", view.hidden > 0 ? `외 ${view.hidden}명 · 전체 ${this.snapshot.agents.length}명` : `직원 ${this.snapshot.agents.length}명`, () => open("roster", 640, 620, { agents: this.snapshot.agents }))));
  }

  decide(action, cx) {
    if (this.busy) return;
    this.busy = action;
    this.error = null;
    cx.notify();
    const { card, overlay } = props();
    cx.spawn(async (cx) => {
      try {
        await post(`approvals/${encodeURIComponent(card.id)}/${action}`);
        setShared("idaeri.submitted", [...submitted(), { id: card.id, at: Date.now() }]);
        // 2주 뒤 "승인의 30% 이상을 여기서 처리했나" 를 재는 기록. shared.json 에 남는다.
        setShared("idaeri.decisions", [...(shared("idaeri.decisions") ?? []), { id: card.id, action, at: new Date().toISOString() }]);
        closeOverlay(overlay);
      } catch (error) {
        this.busy = null;
        this.error = error?.message ?? String(error);
        cx.notify();
      }
    });
  }

  dialog(t, title, detail) {
    const close = () => closeOverlay(props().overlay);
    return v_flex().id("idaeri-dialog").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
      .size_full().min_h(0).p(18).gap(12).rounded(8).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(h_flex().flex_none().items_center().gap(8)
        .child(div().text_size(15).font_semibold().child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(detail))
        .child(div().id("close").px(6).text_size(11).text_color(t.dim).cursor_pointer().on_click(close).child("닫기 Esc")));
  }

  lines(text) {
    return v_flex().gap(3).children((text ?? "").split("\n").map((line) => div().min_h(8).child(line)));
  }

  // 외부 게시가 많아 Enter 로는 승인되지 않는다. 내용을 보고 버튼을 눌러야 한다.
  approval() {
    const t = theme();
    const { card, name } = props();
    const button = (action, label, bg, fg) =>
      h_flex().id(action).h(32).px(16).items_center().rounded(8).bg(bg).text_color(fg).font_semibold().cursor_pointer()
        .when(!!this.busy, (el) => el.opacity(0.5)).hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => this.decide(action, cx)).child(this.busy === action ? "보내는 중…" : label);
    const left = Date.parse(card.expiresAt) - Date.now();
    return this.dialog(t, `${name}의 승인 요청`, left > 0 ? `${ago(left)} 뒤 만료` : "만료됨")
      .when(!!card.failureReason, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`지난 반영 실패: ${card.failureReason}`)))
      .child(div().id("body").flex_1().min_h(0).p(12).rounded(8).bg(t.background).overflow_y_scrollbar().child(this.lines(card.title)))
      .when(!!this.error, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`처리하지 못했어요: ${this.error}`)))
      .child(h_flex().flex_none().justify_end().gap(8)
        .child(button("cancel", "거절", t.raised, t.foreground))
        .child(button("apply", "승인", t.solid, t.solid_foreground)));
  }

  // 직원 한 명(agent) 또는 이대리와 대화한다. 답은 사이드바가 받아 공유 상태로 넘겨 준다.
  talk() {
    const t = theme();
    const { agent, runs = [] } = props();
    const last = lastAsk();
    const mine = last && (!agent || last.agentType === agent.agentType) ? last : null;
    const busy = isAsking();
    const canAsk = !agent || agent.canDispatch;
    const who = agent?.agentType ?? "ROUTER";
    const chip = (text) => h_flex().id(text).h(28).px(12).items_center().rounded_full().border_1().border_color(t.input).text_size(12).text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { ask(text, null); cx.notify(); }).child(text);
    const speech = mine
      ? { queued: "보내고 있어요…", running: "하고 있어요. 창을 닫아도 끝나면 알려 드릴게요." }[mine.status] ?? mine.answer
      : agent ? { IN_PROGRESS: `지금 ${agent.bubble}`, AWAITING_APPROVAL: "승인을 기다리고 있어요.", FAILED: "방금 일을 실패했어요." }[agent.state]
        ?? (canAsk ? "지금은 비어 있어요. 무엇을 맡길까요?" : "저는 정해진 때에 자동으로만 일해요.")
      : "무엇이든 말씀하세요. 맞는 직원에게 맡길게요.";
    return this.dialog(t, agent?.nickname ?? "이대리", agent ? `${agent.departmentLabel} · ${agent.job}` : "")
      .child(h_flex().flex_1().min_h(0).gap(14).items_start()
        .child(lively(face(who, busy && mine ? "writing" : "idle", 120), 120, busy && mine ? 700 : 0))
        .child(v_flex().flex_1().min_w(0).h_full().min_h(0).gap(8)
          .when(!!mine, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(`나: ${mine.text}`)))
          .child(div().id("speech").flex_1().min_h(0).p(12).rounded(10).bg(t.background).overflow_y_scrollbar()
            .text_color(mine?.status === "error" ? t.ansi1 : t.foreground).child(this.lines(speech)))
          .when(runs.length > 0, (el) => el.child(v_flex().flex_none().gap(2).children(runs.map((item) => this.history(t, item)))))))
      .when(!agent && !busy, (el) => el.child(h_flex().flex_none().gap(6).child(chip("지금 시킬 만한 일 추천해줘")).child(chip("오늘 무슨 일이 있었어?"))))
      .when(!!canAsk && !busy, (el) => el.child(Input.new(this.input).h(38).px(12).flex_none().rounded(9).border_1().border_color(t.input).bg(t.background).text_size(13).text_color(t.foreground)));
  }

  history(t, item, name) {
    const failed = item.status === "FAILED";
    const at = Date.parse(item.finishedAt ?? item.startedAt);
    return h_flex().gap(8).items_center().text_size(12)
      .child(div().w(52).flex_none().text_color(t.dim).child(ago(Date.now() - at) === "방금" ? "방금" : `${ago(Date.now() - at)} 전`))
      .when(!!name, (el) => el.child(div().w(64).flex_none().font_semibold().child(name)))
      .child(div().flex_1().min_w(0).truncate().text_color(failed ? t.ansi1 : t.muted).child(`${item.title}${item.count > 1 ? ` ${item.count}회` : ""}${failed ? " · 실패" : ""}`));
  }

  today() {
    const t = theme();
    const { briefing, runs, agents } = props();
    const report = briefing?.dailyReport;
    const names = new Map(agents.map((agent) => [agent.agentType, agent.nickname]));
    const heading = (text) => div().pt(6).text_size(12).font_semibold().text_color(t.muted).child(text);
    const number = (label, value, color) => v_flex().flex_1().p(10).gap(2).rounded(8).bg(t.background)
      .child(div().text_size(18).font_semibold().text_color(color ?? t.foreground).child(String(value))).child(div().text_size(11.5).text_color(t.dim).child(label));
    const links = (briefing?.todos ?? []).flatMap((todo) => todo.targets.filter((target) => target.url).map((target) => ({ ...target, detail: todo.detail })));
    return this.dialog(t, "오늘 상황", report?.date ?? "")
      .when(!!report, (el) => el.child(h_flex().flex_none().gap(8)
        .child(number("끝낸 일", report.succeeded)).child(number("실패", report.failed, report.failed ? t.ansi1 : undefined))
        .child(number("승인 처리", `${report.approvalsHandled}/${report.approvalsOpened}`)).child(number("볼 리뷰", report.pendingReviewPulls, report.pendingReviewPulls ? t.accent : undefined))))
      .child(div().id("scroll").flex_1().min_h(0).overflow_y_scrollbar().child(v_flex().gap(6).pr(10)
        .child(heading("내가 볼 것"))
        .when(links.length === 0, (el) => el.child(div().text_color(t.dim).child("지금은 없어요.")))
        .children(links.map((target) => h_flex().id(target.url).h(34).px(10).gap(8).items_center().rounded(8).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openLink(target.url))
          .child(div().flex_1().min_w(0).truncate().child(target.label)).child(div().flex_none().text_size(12).text_color(t.accent).child("열기 ↗"))))
        .child(heading("최근에 한 일"))
        .children(runs.map((item) => h_flex().gap(8).items_center().child(face(item.agentType, "idle", 30)).child(div().flex_1().min_w(0).child(this.history(t, item, names.get(item.agentType) ?? item.agentType)))))));
  }

  roster() {
    const t = theme();
    const { agents } = props();
    const busy = { IN_PROGRESS: ["일하는 중", t.working, "writing"], AWAITING_APPROVAL: ["승인 기다림", t.blocked, "idle"], FAILED: ["실패", t.ansi1, "idle"] };
    const departments = [...new Set(agents.map((agent) => agent.departmentLabel))];
    return this.dialog(t, "이대리 직원", `${agents.length}명 · 누르면 말을 걸 수 있어요`)
      .child(div().id("list").flex_1().min_h(0).overflow_y_scrollbar().child(v_flex().gap(14).pr(10).children(departments.map((label) => {
        const members = agents.filter((agent) => agent.departmentLabel === label);
        return v_flex().gap(4)
          .child(div().text_size(12).font_semibold().text_color(t.muted).child(`${label} ${members.length}`))
          .children(members.map((agent) => {
            const [text, color, pose] = busy[agent.state] ?? ["", t.dim, "drinking"];
            return h_flex().id(agent.agentType).gap(10).h(40).px(6).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click(() => { closeOverlay(props().overlay); open("talk", 560, 520, { agent }); })
              .child(face(agent.agentType, pose, 36))
              .child(div().w(84).flex_none().font_semibold().child(agent.nickname))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(agent.job))
              .child(div().flex_none().text_size(12).text_color(color).child(text || (agent.doneToday ? `오늘 ${agent.doneToday}건` : "")));
          }));
      }))));
  }

  render() {
    return this[this.part]();
  }
}
