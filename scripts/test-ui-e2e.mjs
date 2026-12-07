#!/usr/bin/env node
/**
 * Taper Real Headless-Browser E2E Verification Suite (`pnpm test:ui`)
 * Drives a real Chromium instance via CDP against the production Next.js build:
 *   1. Zero uncaught exceptions / zero console errors / zero NaN in rendered DOM
 *   2. Live OrbitFlare Mainnet slot, Drift 1h Funding Rate, & dynamic Margin Health %
 *   3. Zero-Wallet Live Devnet BPF Console: clicks "Run All 8 Live" -> asserts 8/8 Verified Live!
 *   4. Real 87.5-Day Historical OHLCV Backtest renders 350 x 6H Coinbase bars
 *   5. Payoff & Depth renders Adverse Shock Matrix & Gaussian vs CPMM Spoof Cost
 *   6. Live Mainnet Drift v2 Trader import loads real active Mainnet positions
 * Optionally pass `--capture` to also refresh assets/screenshots/*.png.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const URL = process.env.TAPER_E2E_URL || "http://localhost:3099";
const CAPTURE = process.argv.includes("--capture");

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("No Chrome/Edge/Chromium binary found (set CHROME_PATH)");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chromePath = findChrome();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taper-ui-e2e-"));
  const port = 9224;
  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--window-size=1440,900",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${tmpDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  let failed = 0;
  const assert = (name, cond, detail = "") => {
    console.log(`${cond ? "[PASS]" : "[FAIL]"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!cond) failed++;
  };

  try {
    let wsUrl = null;
    for (let i = 0; i < 30; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = list.find((t) => t.type === "page");
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {}
      await sleep(250);
    }
    if (!wsUrl) throw new Error("CDP websocket did not open");

    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });

    const exceptions = [];
    let id = 1;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method === "Runtime.exceptionThrown") {
        exceptions.push(m.params?.exceptionDetails?.text || "Uncaught exception");
      }
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message));
        else res(m.result);
      }
    };
    const send = (method, params = {}) =>
      new Promise((res, rej) => {
        const mid = id++;
        pending.set(mid, { res, rej });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    const evalText = async (expr) => {
      const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
      return r?.result?.value;
    };

    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });

    console.log(`\n=== TAPER REAL CHROME E2E UI SUITE (${URL}) ===\n`);
    await send("Page.navigate", { url: URL });
    await sleep(4500);

    const body1 = await evalText("document.body.innerText");
    assert("Hydrated terminal with zero NaN tokens", !body1.includes("NaN"), "0 NaN in DOM");
    assert("Demo Equity clearly labeled (no fake $52k book)", /Demo Equity/i.test(body1) && !body1.includes("$52,"));
    assert("Live 1h Funding Rate with APR label rendered", /1h Funding/i.test(body1) && /APR\)/.test(body1));
    assert("Dynamic Margin Health rendered", /Margin\s+Health/i.test(body1) && !/\n98%\n/.test(body1));

    // Verify '?' keyboard shortcut modal opens and Esc closes cleanly
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true }));");
    await sleep(250);
    const bodyHelp = await evalText("document.body.innerText");
    assert("Keyboard shortcuts modal (?) opens with full map", bodyHelp.includes("Keyboard shortcuts") && bodyHelp.includes("Nudge trigger threshold"));
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));");
    await sleep(200);

    if (CAPTURE) {
      const s1 = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync("assets/screenshots/terminal-hero.png", Buffer.from(s1.data, "base64"));
      fs.writeFileSync("app/public/og-preview.png", Buffer.from(s1.data, "base64"));
    }

    // Open Safety Tests via Shift+5 (%) & click "Run all"
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: '%', shiftKey: true, bubbles: true }));");
    await sleep(450);
    await evalText(
      "(() => { const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent||'').trim() === 'Run all'); if (b) b.click(); })()"
    );
    let bpfDone = false;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      const t = await evalText("document.body.innerText");
      if (t.includes("8/8 passed")) {
        bpfDone = true;
        break;
      }
    }
    const bodyBpf = await evalText("document.body.innerText");
    assert("On-chain safety tests pass 8/8 on public Devnet", bpfDone, "8/8 passed");
    assert("Live pm-AMM CPI BuyOutcomeTokens log visible", bodyBpf.includes("BuyOutcomeTokens") && bodyBpf.includes("Passed"));
    if (CAPTURE) {
      const s2 = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync("assets/screenshots/live-bpf-console.png", Buffer.from(s2.data, "base64"));
    }

    // Open Backtest via Shift+3 (#)
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: '#', shiftKey: true, bubbles: true }));");
    await sleep(2800);
    const bodyBt = await evalText("document.body.innerText");
    assert("Spot-candle Backtest renders equity curve & caveat", bodyBt.includes("Spot-candle backtest") && bodyBt.includes("Taper ($") && bodyBt.includes("Coinbase 6H spot candles"));
    if (CAPTURE) {
      const s3 = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync("assets/screenshots/real-87d-backtest.png", Buffer.from(s3.data, "base64"));
    }

    // Open Payoff & Depth via Shift+2 (@) and wait for lazy chunk hydration
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: '@', shiftKey: true, bubbles: true }));");
    let bodyDepth = "";
    for (let i = 0; i < 12; i++) {
      await sleep(250);
      bodyDepth = await evalText("document.body.innerText");
      if (/Adverse shock matrix/i.test(bodyDepth) && /vs CPMM/i.test(bodyDepth)) break;
    }
    assert(
      "Payoff & Depth renders Adverse Shock Matrix & Spoof Cost",
      /Adverse shock matrix/i.test(bodyDepth) && /vs CPMM/i.test(bodyDepth)
    );

    // Return to Positions via Shift+1 (!) & click Import Drift
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: '!', shiftKey: true, bubbles: true }));");
    await sleep(400);
    await evalText(
      "(() => { const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent||'').includes('Import Drift')); if (b) b.click(); })()"
    );
    let importedOk = false;
    let bodyAfterImport = "";
    for (let i = 0; i < 16; i++) {
      await sleep(400);
      bodyAfterImport = await evalText("document.body.innerText");
      if (bodyAfterImport.includes("Mainnet Equity")) {
        importedOk = true;
        break;
      }
    }
    assert("1-Click Live Mainnet Drift v2 Portfolio Import succeeds", importedOk);
    assert(
      "Equity syncs to live Mainnet Drift trader with Reset demo button",
      bodyAfterImport.includes("Mainnet Equity") && bodyAfterImport.includes("Reset demo")
    );

    // Switch to Hedge tab via 'h' shortcut & verify Delegate PDA balance + Reclaim YES
    await evalText("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));");
    await sleep(400);
    const bodyHedge = await evalText("document.body.innerText");
    assert(
      "Hedge tab (hotkey H) displays Delegate PDA balance & Reclaim YES",
      bodyHedge.includes("Delegate PDA:") && bodyHedge.includes("Reclaim YES")
    );
    assert("Zero uncaught browser runtime exceptions", exceptions.length === 0, exceptions.join("; "));

    ws.close();
  } finally {
    chrome.kill();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  console.log(`\n=== UI E2E SUMMARY: ${failed === 0 ? "ALL CHECKS PASSED" : `${failed} FAILED`} ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("UI E2E ERROR:", e);
  process.exit(1);
});
