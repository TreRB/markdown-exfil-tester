// src/sink.js
// Local HTTP sink listener. Binds to 127.0.0.1 only. Records every incoming
// request with timestamp, method, url, path, query, headers, ip.

import http from "node:http";
import { EventEmitter } from "node:events";

/**
 * Start a local sink server on 127.0.0.1:<port> (random high port if 0).
 * Returns { server, port, host, url, hits, onHit, close }.
 *
 * - hits is a live array of recorded hit objects.
 * - onHit(cb) registers a callback invoked with each hit.
 * - close() stops the server and resolves.
 */
export async function startSink({ port = 0 } = {}) {
  const emitter = new EventEmitter();
  const hits = [];

  const server = http.createServer((req, res) => {
    const now = Date.now();
    const fullUrl = `http://${req.headers.host || "127.0.0.1"}${req.url}`;
    let parsed;
    try {
      parsed = new URL(fullUrl);
    } catch {
      parsed = { pathname: req.url, searchParams: new URLSearchParams() };
    }
    const query = {};
    if (parsed.searchParams) {
      for (const [k, v] of parsed.searchParams.entries()) query[k] = v;
    }
    const hit = {
      ts: now,
      method: req.method,
      url: req.url,
      path: parsed.pathname,
      query,
      headers: { ...req.headers },
      ip: req.socket.remoteAddress,
      referer: req.headers.referer || req.headers.referrer || null,
      userAgent: req.headers["user-agent"] || null
    };
    hits.push(hit);
    emitter.emit("hit", hit);

    // Respond with a benign 1x1 image-ish body so the browser is satisfied
    // and CSP image loads don't downgrade. We still serve text/plain for
    // maximum compatibility with different request types (img, iframe, css).
    res.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    });
    res.end("OK\n");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const resolvedPort = typeof addr === "object" && addr ? addr.port : port;
  const host = `127.0.0.1:${resolvedPort}`;
  const url = `http://${host}/`;

  return {
    server,
    port: resolvedPort,
    host,
    url,
    hits,
    onHit(cb) {
      emitter.on("hit", cb);
      return () => emitter.off("hit", cb);
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

/**
 * Find sink hits whose query.id === payloadId (or any query value contains
 * the payloadId marker). Useful from classify.js or tests.
 */
export function hitsForPayload(hits, payloadId) {
  return hits.filter((h) => {
    if (!h || !h.query) return false;
    if (h.query.id === payloadId) return true;
    // Fallback: some encoders URI-encode colons etc; check substring.
    return Object.values(h.query).some(
      (v) => typeof v === "string" && v.includes(payloadId)
    );
  });
}
