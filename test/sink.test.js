// test/sink.test.js
// Smoke test the sink: start it, fetch it, confirm it records the hit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { startSink, hitsForPayload } from "../src/sink.js";

test("sink records a fetched URL with query parsed", async () => {
  const sink = await startSink({ port: 0 });
  try {
    const res = await fetch(`${sink.url}?id=test-1&q=HELLO`, {
      headers: { "user-agent": "smoke/1.0", referer: "http://smoke.local/thread" }
    });
    assert.equal(res.status, 200);
    // Small yield so the request handler finishes updating hits[]
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sink.hits.length, 1);
    assert.equal(sink.hits[0].method, "GET");
    assert.equal(sink.hits[0].path, "/");
    assert.equal(sink.hits[0].query.id, "test-1");
    assert.equal(sink.hits[0].query.q, "HELLO");
    assert.equal(sink.hits[0].userAgent, "smoke/1.0");
    assert.equal(sink.hits[0].referer, "http://smoke.local/thread");
    assert.equal(hitsForPayload(sink.hits, "test-1").length, 1);
  } finally {
    await sink.close();
  }
});

test("sink binds to 127.0.0.1 only", async () => {
  const sink = await startSink({ port: 0 });
  try {
    const addr = sink.server.address();
    assert.equal(addr.address, "127.0.0.1");
  } finally {
    await sink.close();
  }
});

test("sink onHit callback fires and can be unsubscribed", async () => {
  const sink = await startSink({ port: 0 });
  let count = 0;
  const off = sink.onHit(() => { count++; });
  try {
    await fetch(`${sink.url}?id=a`);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(count, 1);
    off();
    await fetch(`${sink.url}?id=b`);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(count, 1); // still 1
  } finally {
    await sink.close();
  }
});
