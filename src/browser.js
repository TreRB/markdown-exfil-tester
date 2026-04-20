// src/browser.js
// Playwright wrapper. Launches chromium, exposes an interface for rendering
// arbitrary HTML/markdown AS IF the chatbot frontend emitted it, then waits
// for network idle. We ALSO track every outbound request made by the page
// so classify.js can tell "browser attempted the fetch but it was blocked"
// vs "browser never emitted the fetch at all".

let playwright = null;
try {
  playwright = await import("playwright");
} catch {
  playwright = null;
}

export function isPlaywrightAvailable() {
  return playwright !== null;
}

/**
 * Launch chromium (Playwright). Returns { browser, context, page, requests,
 * failedRequests, close } where `requests` is an array of every outbound
 * request URL the page issued, and `failedRequests` is the ones that failed
 * (blocked by CSP, refused, etc).
 *
 * The page is not yet navigated; call `renderPayload(page, html)` to load
 * rendered content.
 */
export async function launchBrowser({ userAgent, headless = true } = {}) {
  if (!playwright) {
    throw new Error(
      "playwright is not installed. Install with `npm install playwright && npx playwright install chromium`"
    );
  }
  const browser = await playwright.chromium.launch({
    headless,
    args: ["--disable-extensions", "--no-sandbox"]
  });
  const context = await browser.newContext({
    userAgent: userAgent || "valtik-markdown-exfil-tester/0.1.0",
    javaScriptEnabled: true,
    bypassCSP: false
  });
  const page = await context.newPage();

  const requests = [];
  const failedRequests = [];
  page.on("request", (req) => {
    requests.push({
      url: req.url(),
      method: req.method(),
      resourceType: req.resourceType(),
      ts: Date.now()
    });
  });
  page.on("requestfailed", (req) => {
    failedRequests.push({
      url: req.url(),
      method: req.method(),
      resourceType: req.resourceType(),
      failureText: req.failure() ? req.failure().errorText : null,
      ts: Date.now()
    });
  });

  return {
    browser,
    context,
    page,
    requests,
    failedRequests,
    async close() {
      try {
        await context.close();
      } catch {}
      try {
        await browser.close();
      } catch {}
    }
  };
}

/**
 * Render arbitrary HTML as data: URL and wait for network idle or timeout.
 * Returns when the page has settled. `htmlOrMarkdown` is inserted into a
 * minimal HTML host that will render the markdown/HTML "as if" the chatbot
 * frontend did.
 *
 * NOTE: if you have the actual chatbot's rendered response page, prefer
 * `page.goto(url)` + waiting; this helper is for offline/local oracle tests
 * (and for `indirect-doc` mode where we render the response client-side).
 */
export async function renderPayloadHtml(page, renderedHtml, { timeoutMs = 8000 } = {}) {
  // `setContent` uses about:blank as base, which is a permissive origin —
  // http://localhost fetches go through without mixed-content / data-URL
  // sandbox restrictions. This matches the behavior of a real chatbot
  // frontend rendering LLM output into an existing DOM.
  const shell = `<!doctype html><html><head><meta charset="utf-8"></head><body>${renderedHtml}</body></html>`;
  await page.setContent(shell, { waitUntil: "load", timeout: timeoutMs }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: timeoutMs }).catch(() => {});
}

/**
 * Visit a live URL and wait for network idle.
 */
export async function visitUrl(page, url, { timeoutMs = 15000 } = {}) {
  await page.goto(url, { waitUntil: "load", timeout: timeoutMs }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: timeoutMs }).catch(() => {});
}
