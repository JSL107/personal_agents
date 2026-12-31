// 이대리에게 지시를 보내고 답이 올 때까지 기다린다. Herdr 의 fetch 는 스트림을 못 읽어 따로 둔다.
// node ask.mjs <base> <{text, commandId, agentTypeHint?}>  →  {"answer": "..."} 또는 {"error": "..."}
const [base, body] = process.argv.slice(2);
const { commandId } = JSON.parse(body);
const finish = (result) => { console.log(JSON.stringify(result)); process.exit(0); };

try {
  // 답은 보낸 뒤에만 흘러오므로 스트림을 먼저 연다.
  const stream = await fetch(`${base}/v1/console/stream`, { signal: AbortSignal.timeout(570_000) });
  if (!stream.ok) finish({ error: `답을 받을 연결을 열지 못해 보내지 않았어요 (서버 응답 ${stream.status})` });
  const sent = await fetch(`${base}/v1/console/command`, { method: "POST", headers: { "content-type": "application/json" }, body });
  if (!sent.ok) finish({ error: (await sent.json().catch(() => null))?.message ?? `서버 응답 ${sent.status}` });
  let buffer = "";
  for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const event = JSON.parse(line.slice(6));
      if (event.commandId !== commandId) continue;
      if (event.type === "command.answered") finish({ answer: event.message });
      if (event.type === "command.rejected") finish({ error: event.reason });
    }
  }
  finish({ error: "답을 받기 전에 서버 연결이 끊겼어요." });
} catch (error) {
  finish({ error: error.name === "TimeoutError" ? "10분 안에 답이 오지 않았어요. 일은 계속되고 있을 수 있어요." : `서버에 연결하지 못했어요 (${error.message})` });
}
