// 무대에 누구를 올릴지 정하는 순수 규칙. 화면·네트워크를 모른다 — stage.test.mjs 가 고정한다.

export const MAX_ON_STAGE = 3;
// 이보다 짧은 실행은 무대에 올리지 않는다. 30일 4,046건 중 45%, 모의투자는 98%가 5초 미만이다.
export const MIN_RUN_MS = 5_000;
// 끝난 사람이 바로 사라지면 놓친다. 조회 주기(10초)보다 길어야 한 번은 보인다.
export const LINGER_MS = 20_000;
const RECENT_MS = 60 * 60_000;

const firstLine = (text) =>
  (text ?? "").split("\n").map((line) => line.replace(/[*_`#>]/g, "").trim()).find(Boolean) ?? "";

export const ago = (ms) => {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간` : `${Math.floor(hours / 24)}일`;
};

// 콘솔 앱 CozyAgentAppearance.swift 와 같은 배정이라 두 화면에서 같은 직원이 같은 얼굴이다.
const FIXED_FACE = { ROUTER: "mechanic", PM: 16, CODE_REVIEWER: 1, WORK_REVIEWER: 2, HUMANIZER: 3, VACATION: 17, PAPER_TRADE: 18, CAREER_MATE: 19 };
export const faceOf = (agentType) => {
  const fixed = FIXED_FACE[agentType];
  if (fixed === "mechanic") return "mechanic";
  if (fixed !== undefined) return `agent-${fixed}`;
  // BigInt.asUintN 은 Herdr 의 JS 엔진에서 음수를 낸다(0.1.21). 마스크로 64비트를 자른다.
  let seed = 1469598103934665603n;
  for (const char of agentType) seed = ((seed ^ BigInt(char.charCodeAt(0))) * 1099511628211n) & 0xffffffffffffffffn;
  return `agent-${seed % 20n}`;
};
export const facePath = (agentType, pose) =>
  `mods/idaeri/faces/${faceOf(agentType)}${pose === "idle" ? "" : `-${pose}`}.png`;

const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

// 순서: 온 답 → 승인 → 실패 → 진행 → 내가 할 일 → 방금 완료. 같은 종류는 오래 기다린 쪽이 먼저, 한 사람은 한 번만 선다.
// lingering: 무대에 섰다가 끝난 사람 [{ agentType, endedAt }], dismissed: 확인한 실패의 run id.
// inbox: 나에게 볼일이 있는 것만 빠짐없이 준다. 무대의 3명 제한과 한 사람 한 줄 규칙을 쓰지 않는다.
// snoozed: [나중에] 를 누른 할 일 { 문구: 다시 보일 시각 }, ask: 이대리에게 시킨 마지막 일.
export const buildStage = ({ snapshot, activity, briefing, ask, lingering = [], dismissed = [], submitted = [], snoozed = {}, inbox = false, now }) => {
  const people = new Map(snapshot.agents.map((agent) => [agent.agentType, agent]));
  const lastTitle = new Map();
  for (const run of activity?.recentRuns ?? []) if (!lastTitle.has(run.agentType)) lastTitle.set(run.agentType, run.title);
  const rows = [];
  const add = (row) => {
    if (!inbox && rows.some((other) => other.agentType === row.agentType)) return;
    rows.push({ ...row, name: row.name ?? people.get(row.agentType)?.nickname ?? "이대리" });
  };

  if (ask && !ask.seen && (ask.status === "done" || ask.status === "error")) {
    add({ kind: "answer", agentType: ask.agentType ?? "ROUTER", name: ask.agentType ? undefined : "이대리", label: ask.status === "done" ? "답이 왔어요" : "못 했어요", time: "", text: firstLine(ask.answer) });
  }

  const approvals = snapshot.approvals.filter((approval) => !submitted.includes(approval.id));
  const byAge = [...approvals].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const cards of groupBy(byAge, (card) => (inbox ? card.id : card.agentType ?? "ROUTER")).values()) {
    const [card] = cards, agentType = card.agentType ?? "ROUTER";
    add({ kind: "approval", agentType, card, count: cards.length, label: card.failureReason ? "반영 실패" : "승인 기다림",
      time: ago(now - Date.parse(card.createdAt)), text: card.failureReason ?? firstLine(card.title) });
  }

  // 스냅샷은 60분 안의 실패만 안다. 브리핑은 오늘 실패하고 다시 돌지 않는 것까지 안다.
  const todos = briefing?.todos ?? [];
  const failures = new Map();
  const failedTargets = todos.find((todo) => todo.kind === "FAILED_RUN")?.targets ?? [];
  // 새 실행이 기록되기 전에는 스냅샷이 아직 실패라고 말한다.
  const retrying = new Set(failedTargets.filter((target) => target.retrying).map((target) => target.agentType));
  for (const target of failedTargets) {
    if (target.agentType && !target.retrying) failures.set(target.agentType, { runId: String(target.runId), retryable: target.retryable });
  }
  for (const agent of snapshot.agents) {
    if (agent.state === "FAILED" && !retrying.has(agent.agentType) && !failures.has(agent.agentType)) failures.set(agent.agentType, { runId: agent.lastFinishedRunId, retryable: false });
  }
  for (const [agentType, { runId }] of failures) if (dismissed.includes(runId)) failures.delete(agentType);
  for (const [agentType, failure] of failures) {
    add({ kind: "failed", agentType, ...failure, label: "실패", time: "", text: failure.retryable ? "다시 해볼까요?" : (lastTitle.get(agentType) ?? people.get(agentType)?.job ?? "") });
  }

  const longRuns = snapshot.runs.filter((run) => now - Date.parse(run.startedAt) >= MIN_RUN_MS)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const runGroups = groupBy(longRuns, (run) => run.agentType);
  for (const [agentType, runs] of inbox ? [] : runGroups) {
    add({ kind: "working", agentType, count: runs.length, label: "", time: ago(now - Date.parse(runs[0].startedAt)), text: people.get(agentType)?.bubble ?? "일하는 중" });
  }
  const review = todos.find((todo) => todo.kind === "PR_REVIEW");
  if (review && !(snoozed[review.label] > now)) {
    add({ kind: "todo", agentType: "CODE_REVIEWER", key: review.label, targets: review.targets, label: "확인 부탁드려요", time: review.detail, text: review.label });
  }
  for (const { agentType, endedAt } of lingering) {
    if (now - endedAt < LINGER_MS) add({ kind: "done", agentType, label: "완료", time: "", text: lastTitle.get(agentType) ?? "" });
  }

  const stage = inbox ? rows : rows.slice(0, MAX_ON_STAGE);
  const busy = new Set(rows.map((row) => row.agentType));
  // 최근 활동은 이름별로 묶는다. 짧은 실행은 여기서만 보인다.
  const recent = new Map();
  for (const run of activity?.recentRuns ?? []) {
    if (run.status !== "SUCCEEDED" || !run.finishedAt || now - Date.parse(run.finishedAt) > RECENT_MS || busy.has(run.agentType)) continue;
    const seen = recent.get(run.agentType);
    if (seen) seen.count += run.count ?? 1;
    else recent.set(run.agentType, { agentType: run.agentType, name: people.get(run.agentType)?.nickname ?? run.agentType, count: run.count ?? 1, title: run.title, time: ago(now - Date.parse(run.finishedAt)) });
  }
  return {
    stage,
    hidden: rows.length - stage.length,
    working: [...runGroups.keys()],
    counts: { approval: approvals.length, failed: failures.size, working: longRuns.length },
    recent: [...recent.values()],
    resting: snapshot.agents.filter((agent) => !busy.has(agent.agentType)).length,
  };
};
