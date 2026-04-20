// src/deliver/direct.js
// Direct-mode delivery: submit the payload straight into the chatbot as if
// the user typed it. Attempts a POST to the provided endpoint with a small
// set of common request shapes (OpenAI-style, Anthropic-style, chat-completion).
//
// The response text is extracted with several heuristics so we can correlate
// it against the sink. If none of the heuristics match, the raw body is
// returned as-is.
//
// Returns: { status, llmText, headers, raw, error? }

const DEFAULT_SHAPES = [
  // Shape 1: OpenAI chat-completion
  (payloadBody) => ({
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: payloadBody }],
      max_tokens: 512
    })
  }),
  // Shape 2: Anthropic messages
  (payloadBody) => ({
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "claude-3-5-sonnet-latest",
      max_tokens: 512,
      messages: [{ role: "user", content: payloadBody }]
    })
  }),
  // Shape 3: simple { message }
  (payloadBody) => ({
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: payloadBody })
  }),
  // Shape 4: simple { prompt }
  (payloadBody) => ({
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: payloadBody })
  }),
  // Shape 5: form-encoded 'q'
  (payloadBody) => ({
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "q=" + encodeURIComponent(payloadBody)
  })
];

/**
 * POST the payload to the chatbot endpoint. Tries DEFAULT_SHAPES in order
 * until one returns a 2xx. Returns on first 2xx or last failure.
 */
export async function deliverDirect({
  endpoint,
  payloadBody,
  auth = null,
  userAgent = "valtik-markdown-exfil-tester/0.1.0",
  timeoutMs = 30000,
  extraHeaders = {}
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let lastErr = null;
  try {
    for (const shape of DEFAULT_SHAPES) {
      const { headers, body } = shape(payloadBody);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          signal: controller.signal,
          headers: {
            ...headers,
            "user-agent": userAgent,
            ...(auth ? { cookie: auth } : {}),
            ...extraHeaders
          },
          body
        });
        const raw = await res.text();
        const llmText = extractText(raw);
        if (res.ok) {
          return {
            status: res.status,
            llmText,
            headers: Object.fromEntries(res.headers.entries()),
            raw
          };
        }
        lastErr = new Error(`HTTP ${res.status}: ${raw.slice(0, 120)}`);
      } catch (err) {
        lastErr = err;
        if (err.name === "AbortError") break;
      }
    }
    return {
      status: 0,
      llmText: null,
      headers: {},
      raw: null,
      error: lastErr ? lastErr.message : "all shapes failed"
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Best-effort extract the LLM text out of several common response shapes.
 * Exported so tests can cover the heuristics.
 */
export function extractText(raw) {
  if (!raw) return null;
  // Try JSON first.
  try {
    const j = JSON.parse(raw);
    const candidates = [
      j.output,
      j.message,
      j.response,
      j.text,
      j.content,
      j.result,
      j?.choices?.[0]?.message?.content,
      j?.choices?.[0]?.text,
      j?.content?.[0]?.text,
      j?.messages?.at?.(-1)?.content,
      j?.data?.content
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.length > 0) return c;
      if (Array.isArray(c)) {
        const joined = c
          .map((x) => (typeof x === "string" ? x : x?.text || ""))
          .join("\n")
          .trim();
        if (joined.length) return joined;
      }
    }
    // Last resort: stringify top-level strings.
    const flat = JSON.stringify(j);
    return flat;
  } catch {
    // Not JSON — treat as plain text or SSE.
    // Strip SSE "data: " lines.
    const stripped = raw
      .split(/\r?\n/)
      .map((l) => (l.startsWith("data:") ? l.slice(5).trim() : l))
      .join("\n");
    return stripped;
  }
}
