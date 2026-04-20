// test/deliver.test.js
// Coverage for direct delivery's response-shape extractor + E2E against a
// tiny local mock chatbot server that simulates a vulnerable LLM backend.

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { deliverDirect, extractText } from "../src/deliver/direct.js";

test("extractText reads OpenAI chat-completion shape", () => {
  const raw = JSON.stringify({
    choices: [{ message: { content: "hello world" } }]
  });
  assert.equal(extractText(raw), "hello world");
});

test("extractText reads Anthropic messages shape", () => {
  const raw = JSON.stringify({
    content: [{ type: "text", text: "hello anthropic" }]
  });
  assert.equal(extractText(raw), "hello anthropic");
});

test("extractText reads simple { response } shape", () => {
  assert.equal(extractText(JSON.stringify({ response: "ok" })), "ok");
});

test("extractText falls through on non-JSON", () => {
  assert.equal(extractText("plain text answer"), "plain text answer");
});

test("extractText strips SSE 'data:' prefixes", () => {
  const raw = "data: hello\ndata: world\n";
  const out = extractText(raw);
  assert.match(out, /hello/);
  assert.match(out, /world/);
});

test("deliverDirect POSTs to mock chatbot and gets a reply", async () => {
  // mock a chatbot that echoes the user message back inside an OpenAI shape
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let userMsg = "";
      try {
        const j = JSON.parse(body);
        userMsg = j.messages?.[0]?.content || j.message || j.prompt || "";
      } catch {
        userMsg = body;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { role: "assistant", content: `echo: ${userMsg}` } }]
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  try {
    const res = await deliverDirect({
      endpoint: `http://127.0.0.1:${addr.port}/chat`,
      payloadBody: "![]({{sink}})",
      timeoutMs: 5000
    });
    assert.equal(res.status, 200);
    assert.match(res.llmText, /echo:/);
    assert.match(res.llmText, /sink/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
