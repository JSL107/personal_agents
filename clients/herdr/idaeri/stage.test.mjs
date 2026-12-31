// node stage.test.mjs
import assert from "node:assert/strict";
import { buildStage, faceOf } from "./stage.js";

const now = Date.parse("2026-12-31T01:00:00Z");
const at = (secondsAgo) => new Date(now - secondsAgo * 1000).toISOString();
const agent = (agentType, more = {}) => ({ agentType, nickname: agentType, state: "WAITING", bubble: "일", job: "", lastFinishedRunId: null, ...more });
const card = (id, agentType, secondsAgo) => ({ id, agentType, title: "*제목*\n본문", createdAt: at(secondsAgo) });
const view = (snapshot, more = {}) => buildStage({ snapshot: { agents: ["A", "B", "C", "D", "E"].map((x) => agent(x)), runs: [], approvals: [], ...snapshot }, activity: { recentRuns: [] }, now, ...more });

// 5초 미만은 무대에 안 선다
assert.equal(view({ runs: [{ agentType: "A", startedAt: at(3) }] }).stage.length, 0);
// 승인 → 실패 → 진행 순서, 3명 상한, 넘친 수
const full = view({
  agents: [agent("A"), agent("B", { state: "FAILED", lastFinishedRunId: "9" }), agent("C"), agent("D")],
  runs: [{ agentType: "C", startedAt: at(60) }, { agentType: "D", startedAt: at(300) }],
  approvals: [card("p1", "A", 60)],
});
assert.deepEqual(full.stage.map((row) => row.agentType), ["A", "B", "D"]);
assert.equal(full.hidden, 1);
assert.equal(full.stage[0].text, "제목");
// 확인한 실패는 내려간다
assert.equal(view({ agents: [agent("B", { state: "FAILED", lastFinishedRunId: "9" })] }, { dismissed: ["9"] }).stage.length, 0);
// 한 사람의 승인 여러 건은 한 줄, 오래된 카드가 앞
const many = view({ approvals: [card("new", "A", 10), card("old", "A", 90)] });
assert.equal(many.stage.length, 1);
assert.equal(many.stage[0].count, 2);
assert.equal(many.stage[0].card.id, "old");
// 이미 누른 승인은 다시 안 보인다
assert.equal(view({ approvals: [card("p", "A", 10)] }, { submitted: ["p"] }).stage.length, 0);
// 완료는 20초만 남는다
assert.equal(view({}, { lingering: [{ agentType: "A", endedAt: now - 5_000 }] }).stage[0].kind, "done");
assert.equal(view({}, { lingering: [{ agentType: "A", endedAt: now - 30_000 }] }).stage.length, 0);
// 짧은 실행은 이름별로 묶인다
const recentRun = { agentType: "A", status: "SUCCEEDED", finishedAt: at(60), title: "t", count: 5 };
assert.equal(view({}, { activity: { recentRuns: [recentRun, { ...recentRun, count: 7 }] } }).recent[0].count, 12);
// 브리핑의 오늘 실패는 60분이 지나도 남고, 다시 할 수 있는지 함께 온다. 재시도 중이면 내려간다
const failedTodo = (more) => ({ todos: [{ kind: "FAILED_RUN", label: "", targets: [{ agentType: "A", runId: 5, retryable: true, ...more }] }] });
assert.equal(view({}, { briefing: failedTodo() }).stage[0].retryable, true);
assert.equal(view({}, { briefing: failedTodo(), dismissed: ["5"] }).stage.length, 0);
assert.equal(view({}, { briefing: failedTodo({ retrying: true }) }).stage.length, 0);
// 내가 할 일은 진행 뒤에 서고, [나중에] 를 누르면 그 시각까지 안 보인다
const reviewTodo = { todos: [{ kind: "PR_REVIEW", label: "리뷰 2건", detail: "4일째", targets: [{ url: "u" }] }] };
assert.deepEqual(view({ runs: [{ agentType: "A", startedAt: at(60) }] }, { briefing: reviewTodo }).stage.map((row) => row.kind), ["working", "todo"]);
assert.equal(view({}, { briefing: reviewTodo, snoozed: { "리뷰 2건": now + 1 } }).stage.length, 0);
assert.equal(view({}, { briefing: reviewTodo, snoozed: { "리뷰 2건": now - 1 } }).stage.length, 1);
// 시킨 일의 답은 맨 앞, 읽으면 내려간다
const ask = { status: "done", answer: "끝", agentType: null };
assert.equal(view({ approvals: [card("p", "A", 10)] }, { ask }).stage[0].kind, "answer");
assert.equal(view({ agents: [agent("ROUTER")] }, { ask }).stage[0].name, "이대리");
assert.equal(view({}, { ask: { ...ask, seen: true } }).stage.length, 0);
assert.equal(view({}, { ask: { ...ask, status: "running" } }).stage.length, 0);
// 모르는 담당자의 카드도 버리지 않는다
assert.equal(view({ approvals: [card("p", null, 10)] }).stage[0].name, "이대리");
assert.equal(faceOf("PM"), "agent-16");
// 콘솔 앱(Swift) 계산값과 같아야 한다
assert.deepEqual(["INVEST", "SCHEDULE", "PO_EVAL", "CTO_STUDY"].map(faceOf), ["agent-10", "agent-2", "agent-13", "agent-15"]);
// 결재함에는 볼일이 전부 온다: 3명 제한이 없고, 한 사람의 여러 건과 일하는 중인 사람의 할 일도 가리지 않는다
const inbox = view({
  agents: [agent("CODE_REVIEWER"), agent("B", { state: "FAILED", lastFinishedRunId: "9" })],
  runs: [{ agentType: "CODE_REVIEWER", startedAt: at(60) }],
  approvals: [card("p1", "A", 90), card("p2", "A", 60), card("p3", "CODE_REVIEWER", 30)],
}, { briefing: reviewTodo, inbox: true });
assert.deepEqual(inbox.stage.map((row) => row.card?.id ?? row.kind), ["p1", "p2", "p3", "failed", "todo"]);
// 답을 받을 연결이 실패하면 지시를 보내지 않는다
const { fileURLToPath } = await import("node:url");
const { createServer } = await import("node:http");
const { execFile } = await import("node:child_process");
const asked = [];
const server = createServer((request, response) => { asked.push(request.url); response.writeHead(503).end(); });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const reply = await new Promise((resolve) => execFile(process.execPath, [fileURLToPath(new URL("ask.mjs", import.meta.url)), `http://127.0.0.1:${server.address().port}`, '{"commandId":"x"}'], (_error, stdout) => resolve(stdout)));
server.close();
assert.ok(JSON.parse(reply).error);
assert.deepEqual(asked, ["/v1/console/stream"]);
console.log("ok");
