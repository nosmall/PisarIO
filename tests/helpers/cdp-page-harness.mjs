/**
 * Pomocný headless CDP harness pro živé testy content skriptů PísařIO
 * na lokální testovací HTML stránce (bez externích balíčků).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const CONTENT_SCRIPT_FILES = [
  "src/ui-overlay-styles.js",
  "src/selection-pill-styles.js",
  "src/rich-format.js",
  "src/ui-overlay-interactions.js",
  "src/ui-overlay.js",
  "src/dom-helpers.js",
  "src/inline-replace.js",
  "src/shortcut-listener.js",
  "src/chrome-local-translator.js",
  "src/content.js",
  "src/selection-pill.js"
];

const TEST_PAGE_HTML = `<!doctype html>
<html lang="cs">
<head>
  <meta charset="UTF-8" />
  <title>PísařIO v1.2 • Testovací stránka</title>
  <style>
    body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; margin: 36px auto; max-width: 780px; line-height: 1.65; color: #0f172a; background: #f8fafc; }
    article { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 14px; padding: 26px 32px; box-shadow: 0 2px 12px rgba(15, 23, 42, 0.06); }
    h1 { margin: 0 0 6px; font-size: 23px; }
    .meta { margin: 0 0 18px; font-size: 13px; color: #64748b; }
    p { margin: 14px 0; font-size: 15.5px; }
    code { background: #e2e8f0; padding: 2px 6px; border-radius: 4px; font-size: 13.5px; }
    button { padding: 4px 10px; border-radius: 6px; border: 1px solid #cbd5e1; background: #f1f5f9; cursor: pointer; }
    #demo-textarea, #demo-ce, #demo-password { display: block; width: 100%; box-sizing: border-box; margin-top: 12px; padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 6px; font: inherit; background: #ffffff; color: #0f172a; }
  </style>
</head>
<body>
  <article>
    <h1>PísařIO v1.2 • Ukázkový článek na webu</h1>
    <p class="meta">Ukázka přímého překladu odstavce v DOMu i kompaktní tažitelné Čtecí bubliny</p>
    <p id="demo-p1">Artificial intelligence tools help teams write clearer messages across languages every day.</p>
    <p id="demo-p2">The new release includes <strong>instant inline translation</strong> and <em>lossless undo</em> for every paragraph.</p>
    <p id="demo-p3">Druhý odstavec pro test blokové hranice a zakázaných prvků: <code id="demo-code">const x = 42;</code> a <button id="demo-btn" type="button">Tlačítko</button>.</p>
    <textarea id="demo-textarea" rows="3">Toto je testovaci veta s preklepem pro pilulku.</textarea>
    <div id="demo-ce" contenteditable="true">Upravitelná věta v editoru pro PísařIO.</div>
    <input id="demo-password" type="password" value="tajneheslo123" />
  </article>
  ${CONTENT_SCRIPT_FILES.map((file) => `<script src="/${file}"></script>`).join("\n  ")}
</body>
</html>`;

const CONTENT_CHROME_MOCK = `
(() => {
  const localMap = new Map();
  const storageListeners = new Set();
  const runtimeListeners = new Set();
  const sentMessages = [];

  localMap.set("pisario_shortcuts_index", {
    shortcuts: [
      { templateId: "translate-smart-cz-en", shortcut: "Alt+C+C" },
      { templateId: "polish-cz", shortcut: "Alt+Shift+E" }
    ],
    domainBlacklist: []
  });

  localMap.set("pisario_pill_index", {
    mode: "all",
    templates: [
      { id: "fix-grammar-cz", title: "Opravit češtinu a pravopis", shortcut: "Alt+Q", isDefault: true },
      { id: "translate-smart-cz-en", title: "Přeložit (CZ ↔ EN)", shortcut: "Alt+C+C", isDefault: false }
    ],
    domainBlacklist: [],
    pillHiddenDomains: []
  });

  window.__PISARIO_TEST_BRIDGE__ = {
    sentMessages,
    clearSent() { sentMessages.length = 0; },
    async dispatchRuntimeMessage(message, sender = { id: "test-ext-id" }) {
      let response;
      for (const fn of runtimeListeners) {
        fn(message, sender, (res) => { response = res; });
      }
      await new Promise((r) => setTimeout(r, 20));
      return response;
    },
    setShortcutIndex(nextVal) {
      const oldValue = localMap.get("pisario_shortcuts_index");
      localMap.set("pisario_shortcuts_index", structuredClone(nextVal));
      for (const fn of storageListeners) {
        fn({ pisario_shortcuts_index: { oldValue, newValue: structuredClone(nextVal) } }, "local");
      }
    },
    setPillIndex(nextVal) {
      const oldValue = localMap.get("pisario_pill_index");
      localMap.set("pisario_pill_index", structuredClone(nextVal));
      for (const fn of storageListeners) {
        fn({ pisario_pill_index: { oldValue, newValue: structuredClone(nextVal) } }, "local");
      }
    }
  };

  window.chrome = {
    runtime: {
      id: "test-ext-id",
      lastError: null,
      async sendMessage(msg) {
        sentMessages.push(structuredClone(msg));
        if (msg?.type === "PISARIO_RERUN_POPOVER") {
          return {
            ok: true,
            result: "Přepnutý výsledek pro šablonu " + msg.templateId,
            templateId: msg.templateId,
            profileName: "Lokální Ollama",
            usedFallback: false
          };
        }
        if (msg?.type === "PISARIO_MUTE_PILL_DOMAIN") {
          return { ok: true, domain: window.location.hostname };
        }
        return { ok: true };
      },
      onMessage: {
        addListener(fn) { runtimeListeners.add(fn); },
        removeListener(fn) { runtimeListeners.delete(fn); }
      }
    },
    storage: {
      local: {
        get(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of list) {
            if (localMap.has(k)) out[k] = structuredClone(localMap.get(k));
          }
          if (typeof cb === "function") cb(out);
          return Promise.resolve(out);
        }
      },
      onChanged: {
        addListener(fn) { storageListeners.add(fn); },
        removeListener(fn) { storageListeners.delete(fn); }
      }
    }
  };
})();
`;

export const CONTRAST_HELPER_FN = `
const parseRgb = (str) => {
  const m = String(str || "").match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
};
const relLum = ({ r, g, b }) => {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const effectiveBg = (el) => {
  let cur = el;
  while (cur && cur.nodeType === 1) {
    const c = parseRgb(getComputedStyle(cur).backgroundColor);
    if (c && c.a > 0.05) return c;
    cur = cur.parentElement;
  }
  return parseRgb(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
};
const contrastRatio = (el) => {
  const fg = parseRgb(getComputedStyle(el).color);
  const bg = effectiveBg(el);
  if (!fg || !bg) return 21;
  const l1 = Math.max(relLum(fg), relLum(bg));
  const l2 = Math.min(relLum(fg), relLum(bg));
  return Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2));
};
`;

/**
 * Výraz pro přístup ke closed Shadow DOM overlaye. Reference žije jen v instanci overlaye
 * (izolovaný svět content scriptu), proto se vyhodnocuje ve světě, kde běží content skripty
 * (v page harnessu main world, u reálného MV3 rozšíření přes `evalIsolatedJson`).
 */
export const OVERLAY_SHADOW_EXPR = "globalThis.PisarContentBridge?.overlay?.shadow";

const CDP_MODIFIERS = Object.freeze({ alt: 1, ctrl: 2, meta: 4, shift: 8 });

/** Bitová maska modifikátorů pro CDP Input.dispatch* (např. `cdpModifiers({ alt: true })`). */
export function cdpModifiers(flags = {}) {
  return Object.entries(CDP_MODIFIERS).reduce((mask, [name, bit]) => (flags[name] ? mask | bit : mask), 0);
}

/** Důvěryhodný (isTrusted) stisk klávesy přes CDP: rawKeyDown + keyUp bez vložení znaku. */
export async function cdpKey(send, { key, code, keyCode = 0, modifiers = 0, autoRepeat = false, keyUp = true }) {
  const base = { key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", autoRepeat, ...base });
  if (keyUp) await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/** Důvěryhodné uvolnění myši (pointerup/mouseup) bez stisku, takže nezruší programový výběr. */
export async function cdpPointerUp(send, x, y) {
  const pt = { x: Math.round(x), y: Math.round(y) };
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pt });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pt, button: "left", clickCount: 1 });
}

export async function startPageTestServer(extRoot) {
  const root = path.resolve(extRoot);
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || "/").split("?")[0]);
    if (clean === "/__test__/page.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(TEST_PAGE_HTML);
      return;
    }
    const rel = clean.replace(/^\/+/, "");
    const full = path.resolve(root, rel);
    if (!full.startsWith(`${root}${path.sep}`) || !fs.existsSync(full)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
    fs.createReadStream(full).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

export async function launchTestPageSession(chromePath, pageUrl) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pisario-v12-page-"));
  const proc = spawn(
    chromePath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--window-size=1280,900",
      "about:blank"
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const browserWsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => reject(new Error(`Timeout startu prohlížeče: ${stderrBuf}`)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Prohlížeč skončil (${code}): ${stderrBuf}`));
    });
  });

  const debugOrigin = new URL(browserWsUrl).origin.replace(/^ws/, "http");
  const targets = await (await fetch(`${debugOrigin}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page");
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  const runtimeErrors = [];

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (msg.method && listeners.has(msg.method)) {
      for (const fn of [...listeners.get(msg.method)]) fn(msg.params);
    }
  });

  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
    return () => listeners.get(method)?.delete(fn);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });

  on("Runtime.exceptionThrown", (p) => {
    runtimeErrors.push(p?.exceptionDetails?.exception?.description || p?.exceptionDetails?.text || "JS exception");
  });
  on("Runtime.consoleAPICalled", (p) => {
    if (p?.type === "error") {
      runtimeErrors.push((p.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: CONTENT_CHROME_MOCK });

  const loaded = new Promise((resolve) => {
    const off = on("Page.loadEventFired", () => {
      off();
      resolve();
    });
  });
  await send("Page.navigate", { url: pageUrl });
  await loaded;

  const evalJson = async (expression) => {
    const res = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  };

  return {
    send,
    evalJson,
    async setColorScheme(colorScheme) {
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: colorScheme }]
      });
    },
    getRuntimeErrors: () => [...runtimeErrors],
    async close() {
      try { ws.close(); } catch {}
      try { proc.kill(); } catch {}
      await new Promise((r) => setTimeout(r, 150));
      try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
    }
  };
}
