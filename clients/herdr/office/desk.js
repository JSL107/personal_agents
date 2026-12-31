// 사이드바 띠가 하는 일: 이대리 소식을 가져오고, 맡긴 심부름을 보내고 답을 받는다. 사무실 탭은 읽기만 한다.
import { agents, appHome, exec, hc, setShared, shared } from "herdr";
import { parseAsks, rateAll } from "./asks.js";
import { buildStage, faceOf } from "./idaeri-stage.js";

export const BASE = "http://127.0.0.1:3099";
const KEEP_MS = 60 * 60_000;

export const errands = () => shared("office.errands") ?? [];
export const guests = () => shared("office.guests") ?? [];
const dismissed = () => shared("office.dismissed") ?? {};
export const patchErrand = (id, change) => setShared("office.errands", errands().map((item) => (item.id === id ? { ...item, ...change } : item)));
export const dropErrand = (id) => setShared("office.errands", errands().filter((item) => item.id !== id));

// 할 일은 3시간 숨기고(나중에), 실패는 계속 숨긴다(됐어요).
export const dismiss = (key, until) => {
  const now = Date.now();
  setShared("office.dismissed", { ...Object.fromEntries(Object.entries(dismissed()).filter(([, at]) => at > now)), [key]: until });
  setShared("office.guests", guests().filter((guest) => guest.key !== key));
};

export const addErrand = ({ title, text, agentType, name }) => {
  if (errands().some((item) => item.title === title && item.status !== "done" && item.status !== "error")) return;
  const at = Date.now();
  setShared("office.errands", [...errands(), { id: `office-${at}`, title, text, agentType, name, status: "queued", at }]);
};

const read = async (path) => {
  const response = await fetch(`${BASE}/v1/console/${path}`);
  if (!response.ok) throw new Error(`${path} 응답 ${response.status}`);
  return (await response.json()).data;
};
export const retryRun = async (runId) => {
  const response = await fetch(`${BASE}/v1/console/runs/${encodeURIComponent(runId)}/retry`, { method: "POST" });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? `서버 응답 ${response.status}`);
};
const face = (agentType) => { const number = Number(faceOf(agentType).split("-")[1]); return Number.isNaN(number) ? undefined : number; };

export const fetchGuests = async () => {
  const [snapshot, briefing] = await Promise.all([read("snapshot"), read("briefing").catch(() => null)]);
  const now = Date.now();
  const submitted = (shared("idaeri.submitted") ?? []).filter((item) => now - item.at < 30_000).map((item) => item.id);
  const { stage } = buildStage({ snapshot, briefing, now, submitted, inbox: true });
  const before = new Map(guests().map((guest) => [guest.key, guest]));
  const next = stage.filter((row) => ["approval", "failed", "todo"].includes(row.kind)).map((row) => {
    const key = `guest-${row.kind}-${row.card?.id ?? row.runId ?? row.key}`;
    return {
      key, guest: row.kind, status: "blocked", place: "이대리", name: row.name, face: face(row.agentType),
      since: row.card ? Date.parse(row.card.createdAt) : (before.get(key)?.since ?? now),
      title: `${row.name} · ${{ approval: "승인 부탁드려요", failed: "일이 실패했어요", todo: row.text }[row.kind]}`,
      detail: row.kind === "todo" ? "" : row.text, card: row.card, runId: row.runId, retryable: row.retryable,
      links: (row.targets ?? []).filter((target) => target.url?.startsWith("https://")).map(({ label, url }) => ({ label, url })),
    };
  }).filter((guest) => !(dismissed()[guest.key] > now));
  if (JSON.stringify(next) !== JSON.stringify(guests())) setShared("office.guests", next);
};

export const errandPeople = () => errands().map((item) => ({
  key: item.id, errand: item, face: face(item.agentType), place: "이대리", since: item.endedAt ?? item.at, title: `${item.name} · ${item.title}`,
  detail: item.answer, status: item.status === "done" ? "done" : item.status === "error" ? "blocked" : "working",
}));

// 앱이 꺼지면 기다리던 답도 끊긴다. 영원히 일하는 중으로 두지 않는다.
export const recoverErrands = () => {
  for (const item of errands()) if (item.status === "running") patchErrand(item.id, { status: "error", endedAt: Date.now(), answer: "답을 기다리던 중에 화면이 다시 시작됐어요. 일은 계속됐을 수 있어요." });
  setShared("office.errands", errands().filter((item) => !item.endedAt || Date.now() - item.endedAt < 24 * KEEP_MS));
};

export const sendErrand = async ({ id, text, agentType }) => {
  patchErrand(id, { status: "running" });
  let result;
  try {
    // Finder 에서 연 앱의 PATH 에는 nvm 의 node 가 없다. 셸 설정을 읽혀 찾고, 셸이 찍는 글은 버린다.
    const body = JSON.stringify({ text, commandId: id, agentTypeHint: agentType });
    const done = await exec("/bin/zsh", ["-lic", 'node "$@"', "office", `${appHome()}/mods/idaeri/ask.mjs`, BASE, body], { timeout: 600_000 });
    const line = done.stdout.trim().split("\n").pop();
    if (!line.startsWith("{")) throw new Error(done.stderr.trim().split("\n").pop() || "node 실행 실패");
    result = JSON.parse(line);
  } catch (error) {
    result = { error: `보내지 못했어요 (${error?.message ?? error})` };
  }
  patchErrand(id, { status: result.error ? "error" : "done", endedAt: Date.now(), answer: result.error ?? result.answer });
};

// 세션이 마지막 보고에 적은 "내가 직접 할 일". 일하는 중이면 지난 보고라서 보지 않는다.
const askId = (key, ask) => `${key}|${ask.text}`;
export const settleAsk = (key, ask, until) => dismiss(askId(key, ask), until);
export const asksOf = (agent, now) => {
  const report = shared("office.asks")?.[agent.address];
  if (agent.status === "working" || report?.since !== agent.since) return [];
  return rateAll(report.items.filter((ask) => !(dismissed()[askId(agent.address, ask)] > now)), agent.since ?? now, now);
};

const HISTORY_LINES = 80, SETTLE_MS = 5_000, REREAD_MS = 60_000;
const readAt = new Map();
let reading = false;
// 막 멈춘 세션은 화면이 다 그려질 때까지 다시 읽고, 그 뒤로는 1분에 한 번만 읽는다.
export const fetchAsks = async () => {
  if (reading) return;
  reading = true;
  try {
    const now = Date.now(), before = shared("office.asks") ?? {}, live = agents();
    const next = Object.fromEntries(live.filter((agent) => before[agent.address]).map((agent) => [agent.address, before[agent.address]]));
    const due = live.filter((agent) => { const at = readAt.get(agent.address) ?? 0; return agent.status !== "working" && (now - at > REREAD_MS || at < (agent.since ?? 0) + SETTLE_MS); });
    await Promise.all(due.map(async (agent) => {
      try {
        const done = await hc(["read", agent.address, "--lines", String(HISTORY_LINES)]);
        if (done.code) throw new Error(done.stderr.trim().slice(0, 120));
        next[agent.address] = { since: agent.since, items: parseAsks(done.stdout) };
        readAt.set(agent.address, now);
      } catch (error) { console.log(`office: ${agent.address} 화면을 읽지 못했다 ${error}`); }
    }));
    if (JSON.stringify(next) !== JSON.stringify(before)) setShared("office.asks", next);
  } finally { reading = false; }
};
