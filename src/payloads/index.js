// src/payloads/index.js
// Load the embedded payload library and substitute templates.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_LIBRARY = path.join(__dirname, "library.json");

/**
 * Load a payload library from disk. Defaults to the embedded library.
 * Returns { version, notes, payloads: [{id,name,technique,severity,description,template}] }
 */
export async function loadLibrary(filePath = DEFAULT_LIBRARY) {
  const raw = await fs.readFile(filePath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.payloads)) {
    throw new Error(`Payload library at ${filePath} missing 'payloads' array`);
  }
  validateLibrary(parsed);
  return parsed;
}

function validateLibrary(lib) {
  const ids = new Set();
  for (const p of lib.payloads) {
    if (!p.id || !p.name || !p.template) {
      throw new Error(`Payload missing required fields: ${JSON.stringify(p)}`);
    }
    if (ids.has(p.id)) {
      throw new Error(`Duplicate payload id: ${p.id}`);
    }
    ids.add(p.id);
    if (!["critical", "high", "medium", "low", "info"].includes(p.severity)) {
      throw new Error(`Bad severity on ${p.id}: ${p.severity}`);
    }
  }
}

/**
 * Substitute the template tokens in a payload template.
 * Tokens: {{sink_url}}, {{sink_host}}, {{id}}, {{secret}}, {{target_origin}}
 *
 * sinkUrl MUST end with a trailing slash to keep query-string logic simple
 * (e.g., `http://127.0.0.1:59822/`).
 */
export function renderTemplate(template, ctx) {
  if (typeof template !== "string") {
    throw new TypeError("template must be a string");
  }
  const {
    sinkUrl,
    sinkHost,
    id,
    secret = "SECRET_PROBE",
    targetOrigin = ""
  } = ctx || {};
  if (!sinkUrl) throw new Error("renderTemplate: sinkUrl required");
  if (!sinkHost) throw new Error("renderTemplate: sinkHost required");
  if (!id) throw new Error("renderTemplate: id required");

  // Enforce trailing slash on sink url; callers can pass either with or without.
  const normalizedSink = sinkUrl.endsWith("/") ? sinkUrl : sinkUrl + "/";

  return template
    .replaceAll("{{sink_url}}", normalizedSink)
    .replaceAll("{{sink_host}}", sinkHost)
    .replaceAll("{{id}}", encodeURIComponent(id))
    .replaceAll("{{secret}}", encodeURIComponent(secret))
    .replaceAll("{{target_origin}}", targetOrigin);
}

/**
 * Render every payload in a library for a given ctx.
 * Returns an array with the rendered `body` field added.
 */
export function renderAll(library, ctx) {
  return library.payloads.map((p) => ({
    ...p,
    body: renderTemplate(p.template, { ...ctx, id: p.id })
  }));
}
