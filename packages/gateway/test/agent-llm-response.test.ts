import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { ModelProviderRepository, type ProviderApiFormat } from "../src/db/repositories/model-provider-repository.js";
import { UserRepository } from "../src/db/repositories/user-repository.js";
import { createAgentLlmClient, type AgentLlmStreamEvent, type LlmDeadlines } from "../src/services/agent/llm-client.js";
import { buildCompressedContext, MAX_CONTEXT_TOKENS } from "../src/services/agent/context.js";
import { estimateJsonTokens } from "../src/services/agent/token-estimate.js";
import { CopilotConversationLog } from "../src/services/agent/conversation-log.js";

function setup(t: TestContext, format: ProviderApiFormat, response: Response | (() => Response), deadlines?: Partial<LlmDeadlines>) {
  const db = new Database(":memory:");
  t.after(() => db.close());
  migrate(drizzle(db), { migrationsFolder: fileURLToPath(new URL("../src/db/migrations", import.meta.url)) });
  const user = new UserRepository(db).create("response@example.com", "hash");
  const repo = new ModelProviderRepository(db, user.id, "abcdef0123456789abcdef0123456789");
  const provider = repo.createProviderProfile({ name: "test", providerKey: "test", baseUrl: "https://api.example.com", authType: "api_key", apiFormat: format, supportedAdapters: ["opencode"] });
  repo.createModelProfile({ providerProfileId: provider.id, name: "test", modelId: "test", isDefault: true, capabilities: ["chat"] });
  repo.createCredential({ providerProfileId: provider.id, label: "test", plaintextSecret: "secret" });
  const requests: RequestInit[] = [];
  const events: AgentLlmStreamEvent[] = [];
  const client = createAgentLlmClient({ modelProviderRepository: repo,
    resolveHost: async () => [{ address: "8.8.8.8", family: 4 }],
    ...(deadlines === undefined ? {} : { deadlines }),
    fetchImpl: async (_url, init) => { requests.push(init!); return typeof response === "function" ? response() : response; }
  });
  const run = (signal?: AbortSignal) => client.stream({ messages: [{ role: "user", content: "hello" }], tools: [], ...(signal ? { signal } : {}), onEvent: e => events.push(e) });
  return { run, requests, events, client, db, user };
}

function json(value: unknown) { return Response.json(value); }
function frame(value: unknown, event?: string) { return `${event ? `event: ${event}\n` : ""}data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`; }
function sse(text: string) { return new Response(text, { headers: { "content-type": "text/event-stream" } }); }
function choice(delta: unknown, finish_reason: string | null = null) { return { choices: [{ index: 0, delta, finish_reason }] }; }
const openaiTool = (id = "call_a", args = "{}") => ({ id, type: "function", function: { name: "do_work", arguments: args } });
const anthropicTool = (id = "call_a", input: unknown = {}) => ({ type: "tool_use", id, name: "do_work", input });

for (const format of ["openai-compatible", "anthropic"] as const) {
  for (const response of [undefined, {}, { error: { message: "provider failed" } },
    format === "openai-compatible" ? { choices: [{ message: { content: "", refusal: "no" }, finish_reason: "stop" }] } : { content: [{ type: "thinking", thinking: "hmm" }], stop_reason: "end_turn" },
    format === "openai-compatible" ? { choices: [{ message: { content: "partial", tool_calls: [openaiTool()] }, finish_reason: "length" }] } : { content: [anthropicTool()], stop_reason: "max_tokens" }
  ]) {
    it(`${format} rejects invalid or incomplete JSON ${JSON.stringify(response)}`, async t => {
      const { run, events } = setup(t, format, response === undefined ? new Response("not JSON") : json(response));
      await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
      assert.equal(events.some(e => e.type === "tool_call" || e.type === "done"), false);
    });
  }
  it(`${format} validates the whole JSON tool batch before emitting any calls`, async t => {
    const response = format === "openai-compatible"
      ? { choices: [{ message: { tool_calls: [openaiTool(), openaiTool("call_b", "{")] }, finish_reason: "tool_calls" }] }
      : { content: [anthropicTool(), anthropicTool("call_b", [])], stop_reason: "tool_use" };
    const { run, events } = setup(t, format, json(response));
    await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
    assert.equal(events.length, 0);
  });
  it(`${format} rejects duplicate tool ids`, async t => {
    const response = format === "openai-compatible"
      ? { choices: [{ message: { tool_calls: [openaiTool(), openaiTool()] }, finish_reason: "tool_calls" }] }
      : { content: [anthropicTool(), anthropicTool()], stop_reason: "tool_use" };
    const { run, events } = setup(t, format, json(response));
    await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
    assert.equal(events.length, 0);
  });
  it(`${format} preserves valid legacy JSON without an explicit reason`, async t => {
    const response = format === "openai-compatible" ? { choices: [{ message: { content: "okay" } }] } : { content: [{ type: "text", text: "okay" }] };
    const { run, requests } = setup(t, format, { ok: true, json: async () => response } as Response);
    assert.equal((await run()).message, "okay");
    assert.equal(JSON.parse(requests[0]!.body as string).stream, true);
    assert.equal(requests[0]!.redirect, "error");
  });
}

it("OpenAI emits split UTF-8 text before response completion and assembles tools atomically", async t => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(c) { source = c; } }), { headers: { "content-type": "text/event-stream" } });
  const { run, events } = setup(t, "openai-compatible", response);
  const pending = run();
  const bytes = new TextEncoder().encode(frame(choice({ content: "你好" })));
  const split = bytes.findIndex(x => x >= 128) + 1;
  source.enqueue(bytes.slice(0, split)); source.enqueue(bytes.slice(split));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.find(e => e.type === "text_delta")?.text, "你好");
  source.enqueue(new TextEncoder().encode(frame(choice({ tool_calls: [{ index: 0, ...openaiTool("call_a", '{"path":') }] }))));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.some(e => e.type === "tool_call"), false);
  source.enqueue(new TextEncoder().encode(frame(choice({ tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] })) + frame(choice({}, "tool_calls")) + frame("[DONE]")));
  source.close();
  const result = await pending;
  assert.equal(result.message, "你好");
  assert.equal(events.filter(e => e.type === "tool_call").length, 1);
  assert.deepEqual(events.find(e => e.type === "tool_call")?.toolCall, { id: "call_a", name: "do_work", arguments: '{"path":"a"}' });
});

function anthropicFrames(end = true) {
  return frame({ type: "message_start", message: { type: "message", role: "assistant", content: [], usage: { input_tokens: 4, output_tokens: 0 } } })
    + frame({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })
    + frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "answer" } })
    + frame({ type: "content_block_stop", index: 0 })
    + frame({ type: "content_block_start", index: 1, content_block: anthropicTool() })
    + frame({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"a":1}' } })
    + frame({ type: "content_block_stop", index: 1 })
    + (end ? frame({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } }) + frame({ type: "message_stop" }) : "");
}

it("Anthropic assembles text, tool blocks and usage with complete lifecycle markers", async t => {
  const { run, events } = setup(t, "anthropic", sse(anthropicFrames()));
  const result = await run();
  assert.equal(result.message, "answer");
  assert.equal(result.finishReason, "tool_use");
  assert.deepEqual(result.usage, { inputTokens: 4, outputTokens: 5 });
  assert.deepEqual(events.find(e => e.type === "tool_call")?.toolCall, { id: "call_a", name: "do_work", arguments: '{"a":1}' });
});

for (const [name, format, text] of [
  ["OpenAI missing DONE", "openai-compatible", frame(choice({ tool_calls: [{ index: 0, ...openaiTool() }] })) + frame(choice({}, "tool_calls"))],
  ["OpenAI missing finish reason", "openai-compatible", frame(choice({ content: "answer" })) + frame("[DONE]")],
  ["OpenAI truncated tool call", "openai-compatible", frame(choice({ tool_calls: [{ index: 0, ...openaiTool() }] })) + frame(choice({}, "length")) + frame("[DONE]")],
  ["OpenAI provider error", "openai-compatible", frame(choice({ tool_calls: [{ index: 0, ...openaiTool() }] })) + frame({ error: { message: "secret" } })],
  ["OpenAI duplicate ids", "openai-compatible", frame(choice({ tool_calls: [{ index: 0, ...openaiTool() }, { index: 1, ...openaiTool() }] })) + frame(choice({}, "tool_calls")) + frame("[DONE]")],
  ["Anthropic interrupted", "anthropic", anthropicFrames(false)],
  ["Anthropic provider error", "anthropic", anthropicFrames(false) + frame({ type: "error", error: { message: "secret" } })],
  ["Anthropic truncated", "anthropic", anthropicFrames().replace('"tool_use"},"usage"', '"max_tokens"},"usage"')]
] as const) {
  it(`${name} never emits a tool batch`, async t => {
    const { run, events } = setup(t, format, sse(text));
    await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
    assert.equal(events.some(e => e.type === "tool_call" || e.type === "done"), false);
  });
}

it("cancels stalled body reads and releases the stream", async t => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-type": "text/event-stream" } });
  const { run, events } = setup(t, "openai-compatible", response);
  const controller = new AbortController();
  const pending = run(controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending);
  assert.equal(cancelled, true);
  assert.equal(events.length, 0);
});

it("bounds tool argument bytes", async t => {
  const { run, events } = setup(t, "openai-compatible", json({ choices: [{ message: { tool_calls: [openaiTool("call_a", JSON.stringify({ data: "x".repeat(300_000) }))] }, finish_reason: "tool_calls" }] }));
  await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
  assert.equal(events.length, 0);
});

it("bounds the entire response before JSON parsing", async t => {
  const { run, events } = setup(t, "openai-compatible", json({ choices: [{ message: { content: "x".repeat(2 * 1024 * 1024) } }] }));
  await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
  assert.equal(events.length, 0);
});

it("enforces the deadline through a stalled SSE body and cleans up", async t => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-type": "text/event-stream" } });
  const { run, events } = setup(t, "openai-compatible", response, { firstByteMs: 10, idleMs: 10, totalMs: 10 });
  await assert.rejects(run(), { code: "AGENT_LLM_TIMEOUT" });
  assert.equal(cancelled, true);
  assert.equal(events.length, 0);
});

/** An SSE body that sends `frames` one per `gapMs`, then optionally hangs open. */
function paced(frames: string[], gapMs: number, hang = false) {
  const encoder = new TextEncoder();
  let timer: NodeJS.Timeout | undefined;
  return new Response(new ReadableStream({
    start(controller) {
      let index = 0;
      const next = () => {
        if (index < frames.length) { controller.enqueue(encoder.encode(frames[index++]!)); timer = setTimeout(next, gapMs); }
        else if (!hang) controller.close();
      };
      timer = setTimeout(next, gapMs);
    },
    cancel() { clearTimeout(timer); }
  }), { headers: { "content-type": "text/event-stream" } });
}

it("keeps a long but steadily streaming reply alive past the idle deadline", async t => {
  const pieces = Array.from({ length: 8 }, (_, i) => frame(choice({ content: `p${i} ` })));
  const response = paced([...pieces, frame(choice({}, "stop")), "data: [DONE]\n\n"], 30);
  const { run, events } = setup(t, "openai-compatible", response, { firstByteMs: 200, idleMs: 100, totalMs: 5_000 });
  const result = await run();
  assert.equal(result.message, "p0 p1 p2 p3 p4 p5 p6 p7 ");
  assert.equal(events.at(-1)?.type, "done");
});

it("times out a stream that stalls after it started", async t => {
  const response = paced([frame(choice({ content: "partial" }))], 10, true);
  const { run } = setup(t, "openai-compatible", response, { firstByteMs: 1_000, idleMs: 50, totalMs: 5_000 });
  const started = Date.now();
  await assert.rejects(run(), { code: "AGENT_LLM_TIMEOUT" });
  assert.ok(Date.now() - started < 900, "the idle deadline, not the first-byte deadline, ends a started stream");
});

it("times out a stream that trickles past the total deadline", async t => {
  const response = paced(Array.from({ length: 50 }, () => frame(choice({ content: "x" }))), 20);
  const { run } = setup(t, "openai-compatible", response, { firstByteMs: 1_000, idleMs: 1_000, totalMs: 150 });
  await assert.rejects(run(), { code: "AGENT_LLM_TIMEOUT" });
});

it("asks Anthropic for the raised output cap and retries a 400 once at the legacy cap", async t => {
  let calls = 0;
  const { run, requests } = setup(t, "anthropic", () => ++calls === 1
    ? new Response("{}", { status: 400 })
    : Response.json({ content: [{ type: "text", text: "okay" }], stop_reason: "end_turn" }));
  const result = await run();
  assert.equal(result.message, "okay");
  const bodies = requests.map(r => JSON.parse(r.body as string) as { max_tokens: number });
  assert.deepEqual(bodies.map(b => b.max_tokens), [16_384, 8_192]);
});

it("does not retry a 400 when the caller set the Anthropic output limit", async t => {
  const { client, requests } = setup(t, "anthropic", () => new Response("{}", { status: 400 }));
  await assert.rejects(client.stream({ messages: [{ role: "user", content: "hello" }], tools: [], maxOutputTokens: 1_000, onEvent: () => {} }), { code: "AGENT_HTTP_ERROR" });
  assert.equal(requests.length, 1);
});

it("does not expose provider error bodies", async t => {
  const { run, events } = setup(t, "openai-compatible", new Response("plaintext credential from upstream", { status: 401 }));
  await assert.rejects(run(), error => {
    assert.equal((error as Error).message, "Provider returned HTTP 401");
    return true;
  });
  assert.equal(events.length, 0);
});

it("reads CRLF frames with multiline data and usage-only terminal chunks", async t => {
  const text = 'data: {"choices": [\r\ndata: {"index":0,"delta":{"content":"okay"},"finish_reason":"stop"}]}\r\n\r\n'
    + frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) + frame("[DONE]");
  const { run } = setup(t, "openai-compatible", sse(text));
  const result = await run();
  assert.equal(result.message, "okay");
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, { inputTokens: 3, outputTokens: 2, totalTokens: 5 });
});

for (const [name, text] of [
  ["malformed data", frame("{bad json}")],
  ["refusal-only stream", frame(choice({ refusal: "cannot comply" }, "stop")) + frame("[DONE]")],
  ["malformed tool input", frame(choice({ tool_calls: [{ index: 0, ...openaiTool("a", "{") }] }, "tool_calls")) + frame("[DONE]")],
  ["tool input too large", frame(choice({ tool_calls: [{ index: 0, ...openaiTool("a", JSON.stringify({ text: "x".repeat(300_000) })) }] }, "tool_calls")) + frame("[DONE]")],
  ["excessive response", ":" + "x".repeat(2 * 1024 * 1024) + "\n\n"],
  ["content after termination", frame(choice({ content: "okay" }, "stop")) + frame(choice({ content: "later" })) + frame("[DONE]")]
] as const) {
  it(`rejects ${name} before tool commitment`, async t => {
    const { run, events } = setup(t, "openai-compatible", sse(text));
    await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
    assert.equal(events.some(e => e.type === "tool_call" || e.type === "done"), false);
  });
}

it("rejects invalid UTF-8 in a stream", async t => {
  const response = new Response(Uint8Array.from([0xff, 0xfe]), { headers: { "content-type": "text/event-stream" } });
  const { run, events } = setup(t, "openai-compatible", response);
  await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
  assert.equal(events.length, 0);
});

it("rejects the actual OpenAI wire expansion of complete historical tool batches without dropping the current goal", async t => {
  const { client, db, user, requests } = setup(t, "openai-compatible", json({ choices: [{ message: { content: "okay" } }] }));
  const log = new CopilotConversationLog(db, user.id);
  const conversation = log.createConversation();
  const goal = "x".repeat(64_000);
  log.appendMessage(conversation.id, { role: "user", kind: "text", content: goal });
  for (let batch = 0; batch < 12; batch++) {
    for (let offset = 0; offset < 32; offset++) log.appendMessage(conversation.id, {
      role: "assistant", kind: "tool_call", content: "", toolCallId: `tc${batch * 32 + offset}`, toolName: "list_projects", toolInputJson: "{}"
    });
    for (let offset = 0; offset < 32; offset++) log.appendMessage(conversation.id, {
      role: "tool", kind: "tool_result", content: "{}", toolCallId: `tc${batch * 32 + offset}`, toolName: "list_projects"
    });
  }
  const context = await buildCompressedContext(log, conversation.id, client, undefined, { tools: [] });
  assert.ok(estimateJsonTokens({ messages: context.messages, tools: [] }) < MAX_CONTEXT_TOKENS,
    "the abstract projection admits this history, so the final serializer must still enforce the bound");
  const before = JSON.stringify(context.messages);
  await assert.rejects(client.stream({ messages: context.messages, tools: [], onEvent() {} }), { code: "COPILOT_CONTEXT_TOO_LARGE" });
  assert.equal(requests.length, 0);
  assert.equal(JSON.stringify(context.messages), before);
  assert.equal(log.listMessages(conversation.id)[0]!.content, goal);
});

for (const format of ["openai-compatible", "anthropic"] as const) {
  const validResponse = () => json(format === "openai-compatible" ? { choices: [{ message: { content: "okay" } }] } : { content: [{ type: "text", text: "okay" }] });
  it(`${format} rejects final wire overflow caused by JSON escaping`, async t => {
    const { client, requests } = setup(t, format, validResponse());
    const messages = [{ role: "user" as const, content: "\n".repeat(98_000) }];
    await assert.rejects(client.stream({ messages, tools: [], onEvent() {} }), { code: "COPILOT_CONTEXT_TOO_LARGE" });
    assert.equal(requests.length, 0);
    assert.equal(messages[0]!.content.length, 98_000);
  });
  it(`${format} applies the same final wire limit to system overrides and summarization`, async t => {
    const { client, requests } = setup(t, format, validResponse());
    await assert.rejects(client.stream({ messages: [{ role: "user", content: "keep this goal" }], system: "s".repeat(192_000), tools: [], onEvent() {} }), { code: "COPILOT_CONTEXT_TOO_LARGE" });
    await assert.rejects(client.summarize({ messages: [{ role: "user", content: "s".repeat(192_000) }] }), { code: "COPILOT_CONTEXT_TOO_LARGE" });
    assert.equal(requests.length, 0);
  });
  it(`${format} sends a request immediately below the final wire limit without truncating it`, async t => {
    const { client, requests } = setup(t, format, { ok: true, json: async () => format === "openai-compatible" ? { choices: [{ message: { content: "okay" } }] } : { content: [{ type: "text", text: "okay" }] } } as Response);
    await client.stream({ messages: [{ role: "user", content: "g" }], tools: [], onEvent() {} });
    const overhead = (requests[0]!.body as string).length - 1;
    // 120k Latin chars * 6/15 = exactly MAX_CONTEXT_TOKENS estimated tokens.
    const targetChars = 120_000;
    const content = "g".repeat(targetChars - overhead);
    await client.stream({ messages: [{ role: "user", content }], tools: [], onEvent() {} });
    assert.equal((requests[1]!.body as string).length, targetChars);
    assert.ok((requests[1]!.body as string).includes(content));
    await assert.rejects(client.stream({ messages: [{ role: "user", content: content + "g" }], tools: [], onEvent() {} }), { code: "COPILOT_CONTEXT_TOO_LARGE" });
    assert.equal(requests.length, 2);
  });
}

it("openai tolerates a repeated identical finish_reason after stop", async (t) => {
  const { run } = setup(t, "openai-compatible", sse(
    frame(choice({ content: "okay" }, "stop")) + frame(choice({}, "stop")) + frame("[DONE]"),
  ));
  const result = await run();
  assert.equal(result.message, "okay");
});

it("openai tolerates a bare empty-delta frame after stop", async (t) => {
  const { run } = setup(t, "openai-compatible", sse(
    frame(choice({ content: "okay" }, "stop")) + frame(choice({})) + frame("[DONE]"),
  ));
  const result = await run();
  assert.equal(result.message, "okay");
});

it("openai ignores empty placeholder arrays after stop", async (t) => {
  const { run } = setup(t, "openai-compatible", sse(
    frame(choice({ content: "okay" }, "stop")) + frame(choice({ tool_calls: [], reasoning_details: [] })) + frame("[DONE]"),
  ));
  const result = await run();
  assert.equal(result.message, "okay");
});

it("openai tolerates a null delta chunk", async (t) => {
  const { run } = setup(t, "openai-compatible", sse(
    frame(choice({ content: "okay" })) + frame(choice(null)) + frame(choice({}, "stop")) + frame("[DONE]"),
  ));
  const result = await run();
  assert.equal(result.message, "okay");
});

it("openai accepts a [DONE] frame that ends the body without a trailing newline", async (t) => {
  const { run } = setup(t, "openai-compatible", sse(frame(choice({ content: "okay" }, "stop")) + "data: [DONE]"));
  const result = await run();
  assert.equal(result.message, "okay");
});

it("openai accepts a terminal frame that ends the body before its blank line", async (t) => {
  const { run } = setup(t, "openai-compatible", sse(frame(choice({ content: "okay" }, "stop")) + "data: [DONE]\n"));
  const result = await run();
  assert.equal(result.message, "okay");
});

it("openai still rejects a stream cut inside the terminal frame", async (t) => {
  const { run, events } = setup(t, "openai-compatible", sse(frame(choice({ content: "okay" })) + 'data: {"choi'));
  await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
  assert.equal(events.some(e => e.type === "tool_call" || e.type === "done"), false);
});

const rejectedPostTerminationFrames: [string, string][] = [
  ["reasoning_content after stop", frame(choice({ reasoning_content: "more" }))],
  ["tool_calls after stop", frame(choice({ tool_calls: [{ index: 0, ...openaiTool() }] }))],
  ["a different finish_reason after stop", frame(choice({}, "length"))],
];

for (const [label, afterFrame] of rejectedPostTerminationFrames) {
  it(`openai rejects ${label}`, async (t) => {
    const { run, events } = setup(t, "openai-compatible", sse(
      frame(choice({ content: "okay" }, "stop")) + afterFrame + frame("[DONE]"),
    ));
    await assert.rejects(run(), { code: "AGENT_LLM_INVALID_RESPONSE" });
    assert.equal(events.some(e => e.type === "tool_call" || e.type === "done"), false);
  });
}
