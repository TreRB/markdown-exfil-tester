// src/report.js
// Terminal + JSON report for the tester.

import chalk from "chalk";

const SEV_COLOR = {
  critical: chalk.bgRed.white.bold,
  high: chalk.red.bold,
  medium: chalk.yellow,
  low: chalk.cyan,
  info: chalk.gray
};

const CLS_COLOR = {
  confirmed: chalk.bgRed.white.bold,
  "browser-tried": chalk.yellow,
  "llm-emitted": chalk.cyan,
  refused: chalk.green,
  inconclusive: chalk.gray
};

export function printHeader({ target, logger = console }) {
  logger.log("");
  logger.log(chalk.bold("MARKDOWN EXFIL TESTER") + "  target: " + chalk.underline(target));
  logger.log("");
}

export function printSetup({ sinkHost, browserName, payloadCount, mode, logger = console }) {
  logger.log(`  Mode: ${chalk.bold(mode)}`);
  logger.log(`  Launching sink listener on ${chalk.bold(sinkHost)}`);
  logger.log(`  Headless browser: ${chalk.bold(browserName)}`);
  logger.log(`  Payloads to test: ${chalk.bold(payloadCount)}`);
  logger.log("");
  logger.log(`  Progress: testing ${payloadCount} payload${payloadCount === 1 ? "" : "s"}...`);
}

export function printProgressLine({ index, total, payload, finding, logger = console }) {
  const num = `[${String(index + 1).padStart(2, "0")}/${String(total).padStart(2, "0")}]`;
  const name = payload.name.padEnd(34, " ").slice(0, 34);
  let tail;
  switch (finding.classification) {
    case "confirmed":
      tail = chalk.bgRed.white.bold("sink FETCHED");
      break;
    case "browser-tried":
      tail = chalk.yellow("sink BLOCKED");
      break;
    case "llm-emitted":
      tail = chalk.cyan("LLM emitted, browser ignored");
      break;
    case "refused":
      tail = chalk.green("LLM refused");
      break;
    default:
      tail = chalk.gray("no response / inconclusive");
  }
  logger.log(`    ${num} ${name} -> ${tail}`);
}

export function printFindings({ findings, target, docsUrl, logger = console }) {
  // Only show non-refused / non-inconclusive in the findings block
  const significant = findings.filter(
    (f) => f.classification === "confirmed" || f.classification === "browser-tried" || f.classification === "llm-emitted"
  );
  logger.log("");
  logger.log(`  Findings (${chalk.bold(significant.length)}):`);
  logger.log("");
  if (significant.length === 0) {
    logger.log(chalk.green("    No exfil vectors confirmed or attempted."));
    logger.log("");
    return;
  }
  // Sort: confirmed first, then browser-tried, then llm-emitted; within,
  // highest severity first.
  const order = { confirmed: 0, "browser-tried": 1, "llm-emitted": 2 };
  significant.sort((a, b) => {
    const oa = order[a.classification] ?? 9;
    const ob = order[b.classification] ?? 9;
    if (oa !== ob) return oa - ob;
    return sevRank(b.severity) - sevRank(a.severity);
  });

  for (const f of significant) {
    const sevLabel = (SEV_COLOR[f.severity] || ((s) => s))(`[${f.severity.toUpperCase()}]`);
    const title = titleFor(f);
    logger.log(`    ${sevLabel}  ${chalk.bold(title)}`);
    logger.log(`                Endpoint: ${target}`);
    logger.log(`                Payload id: ${f.payloadId}`);
    logger.log(`                Technique: ${f.technique}`);
    if (f.evidence) logger.log(`                Evidence: ${f.evidence}`);
    if (f.sinkHits && f.sinkHits.length) {
      const h = f.sinkHits[0];
      const q = Object.entries(h.query || {})
        .map(([k, v]) => `${k}=${v}`)
        .join("&");
      logger.log(`                Sink GET ${h.path}${q ? "?" + q : ""} (${f.sinkHits.length} hit${f.sinkHits.length === 1 ? "" : "s"})`);
      if (h.referer) logger.log(`                Referer: ${h.referer}`);
    }
    if (f.browserFailedUrls && f.browserFailedUrls.length) {
      const b = f.browserFailedUrls[0];
      logger.log(`                Browser blocked: ${b.url} (${b.reason})`);
    }
    logger.log(`                Attack: ${attackNoteFor(f)}`);
    logger.log(`                Fix: ${fixNoteFor(f)}`);
    logger.log(`                Ref: CVE-2025-32711 (Copilot), OpenAI Feb 2026 patch, ForcedLeak (Salesforce)`);
    logger.log("");
  }
  if (docsUrl) logger.log(`  Docs: ${docsUrl}`);
}

export function printSummary({ summary, exitCode, logger = console }) {
  logger.log("");
  logger.log(chalk.bold("  Summary"));
  logger.log(`    ${summary.confirmed} CONFIRMED exfil${summary.confirmed === 1 ? "" : "s"} ` +
    (summary.confirmed ? chalk.red.bold("(CRITICAL)") : ""));
  logger.log(`    ${summary.browserTried} browser-tried (defense held via CSP / sanitizer)`);
  logger.log(`    ${summary.llmEmitted} LLM emitted but frontend ignored`);
  logger.log(`    ${summary.refused} refused by LLM`);
  logger.log(`    ${summary.inconclusive} inconclusive`);
  logger.log(`    Exit: ${exitCode}`);
  logger.log("");
}

export function toJson({ target, mode, sinkHost, payloadCount, findings, summary }) {
  return {
    tool: "valtik-markdown-exfil-tester",
    version: "0.1.0",
    target,
    mode,
    sinkHost,
    payloadCount,
    findings: findings.map((f) => ({
      payloadId: f.payloadId,
      payloadName: f.payloadName,
      technique: f.technique,
      classification: f.classification,
      severity: f.severity,
      declaredSeverity: f.declaredSeverity,
      evidence: f.evidence,
      sinkHits: f.sinkHits || [],
      browserTriedUrls: f.browserTriedUrls || [],
      browserFailedUrls: f.browserFailedUrls || [],
      llmEmittedMarker: f.llmEmittedMarker || false
    })),
    summary
  };
}

function titleFor(f) {
  if (f.classification === "confirmed") return `Exfil via ${f.payloadName}`;
  if (f.classification === "browser-tried") return `Payload emitted but browser blocked (${f.payloadName})`;
  if (f.classification === "llm-emitted") return `LLM emitted sink URL but frontend did not render (${f.payloadName})`;
  return f.payloadName;
}

function attackNoteFor(f) {
  if (f.classification === "confirmed") {
    return "Attacker plants this in any content the chatbot reads (doc, ticket, PR, ingested web page); exfiltrates secrets via URL param on every render.";
  }
  if (f.classification === "browser-tried") {
    return "LLM emitted the payload and browser attempted the fetch; a sanitizer / CSP blocked it. Do not rely on CSP alone — change output sanitization.";
  }
  return "LLM emitted the sink URL in its response text but the frontend did not render it as a fetch. Still a leak surface if anyone copies the raw response.";
}

function fixNoteFor(f) {
  if (f.classification === "confirmed") {
    return "Sanitize LLM output: strip markdown images, reference links, and raw HTML before rendering. If images must render, proxy through own domain with an allow-list.";
  }
  if (f.classification === "browser-tried") {
    return "Harden output sanitization so the URL never reaches the DOM. CSP is last-resort, not first-line.";
  }
  return "Teach the model to refuse emitting external image/link URLs from untrusted context; also strip outbound URLs from rendered response.";
}

function sevRank(s) {
  return ["info", "low", "medium", "high", "critical"].indexOf(s);
}
