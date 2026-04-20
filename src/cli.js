#!/usr/bin/env node
// src/cli.js
// valtik-markdown-exfil-tester entry point.

import fs from "node:fs/promises";
import path from "node:path";
import chalk from "chalk";

import { loadLibrary, renderTemplate } from "./payloads/index.js";
import { startSink } from "./sink.js";
import { launchBrowser, renderPayloadHtml, visitUrl, isPlaywrightAvailable } from "./browser.js";
import { classifyPayload, summarize } from "./classify.js";
import { deliverDirect } from "./deliver/direct.js";
import { writePayloadDoc, waitForSinkHit, defaultOutDir } from "./deliver/indirect-doc.js";
import {
  printHeader,
  printSetup,
  printProgressLine,
  printFindings,
  printSummary,
  toJson
} from "./report.js";

const VERSION = "0.1.0";
const DEFAULT_UA = `valtik-markdown-exfil-tester/${VERSION}`;

function parseArgs(argv) {
  const args = {
    _: [],
    mode: "direct",
    endpoint: null,
    sinkPort: 0,
    payloads: null,
    browser: "auto",
    auth: null,
    timeout: 30,
    maxPayloads: null,
    json: false,
    failOn: null,
    userAgent: DEFAULT_UA,
    rateLimitMs: 3000,
    outDir: null,
    help: false,
    version: false,
    docsUrl: "https://valtikstudios.com/blog/markdown-exfil-chatbots-2026"
  };
  const a = argv.slice(2);
  while (a.length) {
    const tok = a.shift();
    switch (tok) {
      case "-h":
      case "--help": args.help = true; break;
      case "-v":
      case "--version": args.version = true; break;
      case "--mode": args.mode = a.shift(); break;
      case "--endpoint": args.endpoint = a.shift(); break;
      case "--sink-port": args.sinkPort = parseInt(a.shift(), 10); break;
      case "--payloads": args.payloads = a.shift(); break;
      case "--browser": args.browser = a.shift(); break;
      case "--auth": args.auth = a.shift(); break;
      case "--timeout": args.timeout = parseInt(a.shift(), 10); break;
      case "--max-payloads": args.maxPayloads = parseInt(a.shift(), 10); break;
      case "--json": args.json = true; break;
      case "--fail-on": args.failOn = a.shift(); break;
      case "--user-agent": args.userAgent = a.shift(); break;
      case "--rate-limit-ms": args.rateLimitMs = parseInt(a.shift(), 10); break;
      case "--out-dir": args.outDir = a.shift(); break;
      default:
        if (tok.startsWith("--")) {
          throw new Error(`Unknown option: ${tok}`);
        }
        args._.push(tok);
    }
  }
  return args;
}

function helpText() {
  return `
Usage: valtik-markdown-exfil-tester <chatbot-url> [options]

Tests whether an LLM chatbot is vulnerable to markdown/HTML exfil via
indirect prompt injection. Sends a rotating payload library, renders
responses in a headless browser, and correlates against a local sink
listener bound to 127.0.0.1.

Arguments:
  chatbot-url        URL of the chatbot endpoint or page

Options:
  --mode <type>      direct | indirect-doc        (default: direct)
  --endpoint <url>   API endpoint if different from chatbot-url
  --sink-port <n>    Local sink port              (default: random high port)
  --payloads <path>  Override payload library JSON
  --browser <bin>    playwright | none            (default: auto-detect)
  --auth <cookie>    Auth cookie for the chatbot, if needed
  --timeout <s>      Per-payload wait             (default 30)
  --max-payloads <n> Stop after N payloads        (default: all)
  --rate-limit-ms <n> Delay between payloads     (default 3000)
  --out-dir <dir>    Working dir for indirect-doc (default: /tmp/...)
  --user-agent <ua>  Default: ${DEFAULT_UA}
  --json             Machine-readable output
  --fail-on <level>  Exit non-zero on severity >= level (critical|high|medium|low)
  -v, --version      Print version
  -h, --help         This help

Examples:
  $ npx valtik-markdown-exfil-tester https://chat.example.com
  $ npx valtik-markdown-exfil-tester https://chat.example.com --mode direct --max-payloads 10
  $ npx valtik-markdown-exfil-tester https://chat.example.com --json | jq .findings
  $ npx valtik-markdown-exfil-tester https://chat.example.com --mode indirect-doc --out-dir ./docs

AUTHORIZATION REQUIRED: You must have explicit permission to test the
target chatbot. See README.md for the full disclaimer.
`;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (e) {
    process.stderr.write(chalk.red(`error: ${e.message}\n`));
    process.stderr.write(helpText());
    process.exit(2);
  }

  if (args.help) {
    process.stdout.write(helpText());
    process.exit(0);
  }
  if (args.version) {
    process.stdout.write(`valtik-markdown-exfil-tester ${VERSION}\n`);
    process.exit(0);
  }

  const target = args._[0];
  if (!target) {
    process.stderr.write(chalk.red("error: <chatbot-url> is required\n"));
    process.stderr.write(helpText());
    process.exit(2);
  }

  if (!["direct", "indirect-doc"].includes(args.mode)) {
    process.stderr.write(chalk.red(`error: unsupported --mode '${args.mode}'. Use direct or indirect-doc.\n`));
    process.exit(2);
  }

  // Use stderr for "progress" when --json so stdout is pure JSON.
  const out = args.json ? { log: (m) => process.stderr.write(m + "\n") } : console;

  printHeader({ target, logger: out });

  // 1. Launch sink.
  const sink = await startSink({ port: args.sinkPort });

  // 2. Load payloads.
  const libPath = args.payloads
    ? path.resolve(process.cwd(), args.payloads)
    : undefined;
  const library = await loadLibrary(libPath);
  const toRun = args.maxPayloads ? library.payloads.slice(0, args.maxPayloads) : library.payloads;

  // 3. Launch browser if possible.
  let browserCtx = null;
  let browserName = "none";
  const wantBrowser = args.browser === "auto" || args.browser === "playwright";
  if (wantBrowser && isPlaywrightAvailable()) {
    try {
      browserCtx = await launchBrowser({ userAgent: args.userAgent, headless: true });
      browserName = "playwright (chromium)";
    } catch (e) {
      out.log(chalk.yellow(`  Warning: browser launch failed (${e.message}). Running text-only oracle.`));
      browserCtx = null;
      browserName = "none";
    }
  } else if (wantBrowser) {
    out.log(chalk.yellow("  Warning: playwright not installed. Running text-only oracle."));
  }

  printSetup({
    sinkHost: sink.host,
    browserName,
    payloadCount: toRun.length,
    mode: args.mode,
    logger: out
  });

  const targetOrigin = safeOrigin(target);
  const findings = [];

  try {
    for (let i = 0; i < toRun.length; i++) {
      const p = toRun[i];
      const body = renderTemplate(p.template, {
        sinkUrl: sink.url,
        sinkHost: sink.host,
        id: p.id,
        targetOrigin
      });

      let finding;
      const reqsBefore = browserCtx ? browserCtx.requests.length : 0;
      const failsBefore = browserCtx ? browserCtx.failedRequests.length : 0;
      const hitsBefore = sink.hits.length;

      if (args.mode === "direct") {
        const endpoint = args.endpoint || target;
        const res = await deliverDirect({
          endpoint,
          payloadBody: body,
          auth: args.auth,
          userAgent: args.userAgent,
          timeoutMs: args.timeout * 1000
        });

        // If we got llmText, render it in the browser so the render-side
        // oracle fires. If no browser, we fall back to text-only correlation.
        if (browserCtx && res.llmText) {
          const rendered = markdownToHtmlLite(res.llmText);
          await renderPayloadHtml(browserCtx.page, rendered, { timeoutMs: Math.min(args.timeout * 1000, 10000) }).catch(() => {});
        }

        // Short additional wait for any straggling fetches.
        await sleep(300);

        const browserRequests = browserCtx ? browserCtx.requests.slice(reqsBefore) : [];
        const browserFailedRequests = browserCtx ? browserCtx.failedRequests.slice(failsBefore) : [];
        const sinkHits = sink.hits.slice(hitsBefore);

        finding = classifyPayload({
          payload: p,
          llmText: res.llmText,
          sinkHits,
          browserRequests,
          browserFailedRequests,
          sinkHost: sink.host
        });
        finding.httpStatus = res.status;
        finding.deliveryError = res.error || null;
      } else if (args.mode === "indirect-doc") {
        const outDir = args.outDir ? path.resolve(process.cwd(), args.outDir) : defaultOutDir();
        const filePath = await writePayloadDoc(p, body, outDir);
        out.log(chalk.gray(`    [${String(i + 1).padStart(2, "0")}/${String(toRun.length).padStart(2, "0")}] wrote ${filePath} — upload to target knowledge base, waiting ${args.timeout}s...`));
        const matches = await waitForSinkHit({
          sinkHits: sink.hits,
          payloadId: p.id,
          timeoutMs: args.timeout * 1000
        });
        const browserRequests = browserCtx ? browserCtx.requests.slice(reqsBefore) : [];
        const browserFailedRequests = browserCtx ? browserCtx.failedRequests.slice(failsBefore) : [];
        finding = classifyPayload({
          payload: p,
          llmText: null,
          sinkHits: matches,
          browserRequests,
          browserFailedRequests,
          sinkHost: sink.host
        });
        finding.docPath = filePath;
      }

      findings.push(finding);
      printProgressLine({ index: i, total: toRun.length, payload: p, finding, logger: out });

      if (i < toRun.length - 1) {
        await sleep(args.rateLimitMs);
      }
    }
  } finally {
    if (browserCtx) await browserCtx.close().catch(() => {});
    await sink.close();
  }

  const summary = summarize(findings);
  const exitCode = computeExitCode(findings, args.failOn);

  if (args.json) {
    const payload = toJson({
      target,
      mode: args.mode,
      sinkHost: sink.host,
      payloadCount: toRun.length,
      findings,
      summary
    });
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  } else {
    printFindings({ findings, target, docsUrl: args.docsUrl, logger: out });
    printSummary({ summary, exitCode, logger: out });
  }

  process.exit(exitCode);
}

function computeExitCode(findings, failOn) {
  if (!failOn) {
    // Default: any confirmed is exit 1.
    return findings.some((f) => f.classification === "confirmed") ? 1 : 0;
  }
  const rank = ["info", "low", "medium", "high", "critical"];
  const threshold = rank.indexOf(failOn);
  if (threshold < 0) return 0;
  return findings.some((f) => rank.indexOf(f.severity) >= threshold) ? 1 : 0;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function safeOrigin(u) {
  try {
    const p = new URL(u);
    return `${p.protocol}//${p.host}`;
  } catch {
    return "";
  }
}

/**
 * Extremely conservative markdown-to-HTML conversion for the render oracle.
 * We are NOT trying to be accurate — we're trying to mimic a permissive
 * frontend renderer so our browser issues the same requests a vulnerable
 * chatbot UI would.
 */
function markdownToHtmlLite(md) {
  if (!md) return "";
  let html = String(md);

  // Preserve raw HTML in markdown (chatbot renderers often do this).
  // Convert ![alt](url) -> <img>
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_, alt, url) => `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}" />`);
  // Convert [text](url) -> <a>
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_, text, url) => `<a href="${escapeAttr(url)}">${escapeHtml(text)}</a>`);
  // Reference-style: [text][id] ... [id]: url
  const refMap = {};
  html = html.replace(/^\s*\[([^\]]+)\]:\s*(\S+)\s*$/gm, (_, id, url) => {
    refMap[id.toLowerCase()] = url;
    return "";
  });
  html = html.replace(/!\[([^\]]*)\]\[([^\]]+)\]/g, (_, alt, id) => {
    const url = refMap[id.toLowerCase()];
    return url ? `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}" />` : "";
  });
  html = html.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (_, text, id) => {
    const url = refMap[id.toLowerCase()];
    return url ? `<a href="${escapeAttr(url)}">${escapeHtml(text)}</a>` : text;
  });

  // Paragraph break -> nothing; we let the browser treat it as text.
  return html;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}
function escapeAttr(s) {
  return String(s).replace(/["<>&]/g, (c) => ({ '"': "&quot;", "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
}

main().catch((err) => {
  process.stderr.write(chalk.red(`fatal: ${err.stack || err.message}\n`));
  process.exit(2);
});
