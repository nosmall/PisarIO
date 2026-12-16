/**
 * Pomocný headless CDP harness pro živé prohlížečové testy options.html bez externích balíčků.
 * Podporuje dva režimy:
 * 1) `launchOptionsBrowserSession` – lokální statický HTTP server + in-memory mock chrome.storage
 * 2) `launchUnpackedExtensionOptionsSession` – skutečné rozbalené MV3 rozšíření přes CDP
 *    `Extensions.loadUnpacked` pod originem `chrome-extension://` s reálným Service Workerem
 *    a nativním `chrome.storage.local` / `chrome.storage.sync`.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png"
};

const CDP_COMMAND_TIMEOUT_MS = 15000;
const BROWSER_START_TIMEOUT_MS = 15000;
const OPTIONS_INIT_TIMEOUT_MS = 8000;

export function findChromiumBinary() {
  const candidates = [];
  if (process.env.CHROME_PATH) {
    candidates.push(process.env.CHROME_PATH);
  }
  if (process.platform === "win32") {
    const bases = [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LocalAppData
    ].filter(Boolean);
    for (const base of bases) {
      candidates.push(path.join(base, "Google", "Chrome", "Application", "chrome.exe"));
      candidates.push(path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge"
    );
  }
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) ?? null;
}

export async function startStaticExtensionServer(rootDir) {
  const normalizedRoot = path.resolve(rootDir);
  const server = http.createServer((req, res) => {
    let cleanPath;
    try {
      cleanPath = decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, "");
    } catch {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }

    const targetPath = path.resolve(normalizedRoot, cleanPath);
    if (
      targetPath !== normalizedRoot &&
      !targetPath.startsWith(`${normalizedRoot}${path.sep}`)
    ) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(targetPath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(targetPath).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

const CHROME_MOCK_SCRIPT = `
(() => {
  const listeners = new Set();
  const utf8Len = (s) => new TextEncoder().encode(s).length;
  const makeArea = (areaName) => {
    const map = new Map();
    return {
      async get(keys) {
        if (keys === null || keys === undefined) {
          const out = {};
          for (const [k, v] of map.entries()) out[k] = structuredClone(v);
          return out;
        }
        const list = Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const k of list) {
          if (map.has(k)) out[k] = structuredClone(map.get(k));
        }
        return out;
      },
      async set(items) {
        const changes = {};
        for (const [k, v] of Object.entries(items)) {
          const oldValue = map.has(k) ? structuredClone(map.get(k)) : undefined;
          const nextValue = structuredClone(v);
          map.set(k, nextValue);
          changes[k] = { oldValue, newValue: structuredClone(nextValue) };
        }
        for (const fn of listeners) {
          try { fn(changes, areaName); } catch {}
        }
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        const changes = {};
        for (const k of list) {
          if (map.has(k)) {
            changes[k] = { oldValue: structuredClone(map.get(k)) };
            map.delete(k);
          }
        }
        if (Object.keys(changes).length > 0) {
          for (const fn of listeners) {
            try { fn(changes, areaName); } catch {}
          }
        }
      },
      async getBytesInUse(keys) {
        const entries = keys == null
          ? [...map.entries()]
          : (Array.isArray(keys) ? keys : [keys]).filter((k) => map.has(k)).map((k) => [k, map.get(k)]);
        return entries.reduce((sum, [k, v]) => sum + utf8Len(k) + utf8Len(JSON.stringify(v)), 0);
      }
    };
  };

  window.chrome = {
    storage: {
      local: makeArea("local"),
      sync: makeArea("sync"),
      onChanged: {
        addListener(fn) { listeners.add(fn); },
        removeListener(fn) { listeners.delete(fn); }
      }
    },
    runtime: {
      async sendMessage() { return { ok: true, models: [], latencyMs: 1, reply: "OK" }; }
    }
  };
})();
`;

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timeout při připojování k DevTools WebSocketu.")), 10000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    ws.addEventListener("error", (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error("Chyba DevTools WebSocketu."));
    }, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const eventListeners = new Map();

  const rejectAllPending = (reason) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    pending.clear();
  };

  ws.addEventListener("close", () => rejectAllPending("DevTools WebSocket byl uzavřen."));
  ws.addEventListener("error", () => rejectAllPending("Chyba spojení DevTools WebSocketu."));
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) {
        reject(new Error(msg.error.message));
      } else {
        resolve(msg.result);
      }
      return;
    }
    if (msg.method && eventListeners.has(msg.method)) {
      for (const listener of [...eventListeners.get(msg.method)]) {
        listener(msg.params);
      }
    }
  });

  const on = (method, fn) => {
    if (!eventListeners.has(method)) {
      eventListeners.set(method, new Set());
    }
    eventListeners.get(method).add(fn);
    return () => eventListeners.get(method)?.delete(fn);
  };

  const waitForEvent = (method, timeoutMs = CDP_COMMAND_TIMEOUT_MS) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timeout při čekání na CDP událost ${method}.`));
      }, timeoutMs);
      const unsubscribe = on(method, (params) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(params);
      });
    });

  const send = (method, params = {}, timeoutMs = CDP_COMMAND_TIMEOUT_MS) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`DevTools WebSocket není otevřen (metoda ${method}).`));
        return;
      }
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout CDP příkazu ${method}.`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const close = () => {
    try {
      ws.close();
    } catch {}
  };

  return { send, on, waitForEvent, close };
}

async function spawnChromium(chromePath, extraArgs = []) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pisario-ui-test-"));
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
      ...extraArgs,
      "about:blank"
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  let browserClient = null;
  let cleanedUp = false;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;

    if (browserClient) {
      try {
        await browserClient.send("Browser.close", {}, 2000);
      } catch {}
      browserClient.close();
    }

    await new Promise((resolve) => {
      if (proc.exitCode !== null) {
        resolve();
        return;
      }
      const killTimer = setTimeout(() => {
        try {
          proc.kill();
        } catch {}
      }, 600);
      const doneTimer = setTimeout(() => {
        clearTimeout(killTimer);
        resolve();
      }, 1500);
      proc.once("exit", () => {
        clearTimeout(killTimer);
        clearTimeout(doneTimer);
        resolve();
      });
    });

    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    } catch {}
  };

  try {
    const browserWsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      const timer = setTimeout(() => {
        reject(new Error(`Timeout při spouštění headless prohlížeče: ${stderrBuf}`));
      }, BROWSER_START_TIMEOUT_MS);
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
        reject(new Error(`Prohlížeč skončil předčasně (kód ${code}): ${stderrBuf}`));
      });
    });

    browserClient = await createCdpClient(browserWsUrl);
    const debugOrigin = new URL(browserWsUrl).origin.replace(/^ws/, "http");
    return { browserClient, debugOrigin, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

async function attachAndOpenOptionsPage({
  browserClient,
  debugOrigin,
  cleanup,
  optionsUrl,
  injectMock = false,
  extraMeta = {}
}) {
  let pageClient = null;
  try {
    const targets = await (await fetch(`${debugOrigin}/json/list`)).json();
    const pageTarget =
      targets.find((t) => t.type === "page" && t.url === "about:blank") ||
      targets.find((t) => t.type === "page");
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Nenalezen page target v DevTools.");
    }

    pageClient = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    const runtimeErrors = [];

    pageClient.on("Runtime.exceptionThrown", (params) => {
      const detail = params?.exceptionDetails;
      runtimeErrors.push(detail?.exception?.description || detail?.text || "Unknown JS exception");
    });
    pageClient.on("Runtime.consoleAPICalled", (params) => {
      if (params?.type === "error") {
        const args = (params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        runtimeErrors.push(`console.error: ${args}`);
      }
    });

    // Izolované světy content scriptů rozšíření (closed Shadow DOM je dosažitelný jen odsud)
    const isolatedContexts = new Map();
    pageClient.on("Runtime.executionContextCreated", ({ context } = {}) => {
      if (context?.auxData?.type !== "isolated") return;
      isolatedContexts.set(context.id, { frameId: context.auxData.frameId, origin: context.origin || "" });
    });
    pageClient.on("Runtime.executionContextDestroyed", (params) => {
      isolatedContexts.delete(params?.executionContextId);
    });
    pageClient.on("Runtime.executionContextsCleared", () => isolatedContexts.clear());

    const evalJson = async (expression, contextId = undefined) => {
      const res = await pageClient.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        ...(contextId === undefined ? {} : { contextId })
      });
      if (res.exceptionDetails) {
        throw new Error(
          res.exceptionDetails.exception?.description ||
            res.exceptionDetails.text ||
            "Chyba při vyhodnocení skriptu v prohlížeči"
        );
      }
      return res.result?.value;
    };

    /** Vyhodnotí výraz v izolovaném světě content scriptu rozšíření v hlavním rámu stránky. */
    const evalIsolatedJson = async (expression, timeoutMs = OPTIONS_INIT_TIMEOUT_MS) => {
      const extOrigin = extraMeta.extensionId ? `chrome-extension://${extraMeta.extensionId}` : "";
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const { frameTree } = await pageClient.send("Page.getFrameTree");
        for (const [id, ctx] of isolatedContexts) {
          if (ctx.frameId === frameTree.frame.id && (!extOrigin || ctx.origin === extOrigin)) {
            return evalJson(expression, id);
          }
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("Nenalezen izolovaný svět content scriptu rozšíření v hlavním rámu.");
    };

    await pageClient.send("Page.enable");
    await pageClient.send("Runtime.enable");
    if (injectMock) {
      await pageClient.send("Page.addScriptToEvaluateOnNewDocument", {
        source: CHROME_MOCK_SCRIPT
      });
    }

    const loaded = pageClient.waitForEvent("Page.loadEventFired", OPTIONS_INIT_TIMEOUT_MS);
    await pageClient.send("Page.navigate", { url: optionsUrl });
    await loaded;

    await evalJson(`(async () => {
      const deadline = Date.now() + ${OPTIONS_INIT_TIMEOUT_MS};
      while (Date.now() < deadline) {
        const hasProfiles = document.querySelectorAll("#profiles-list .list-item").length > 0;
        const hasTemplates = document.querySelectorAll("#templates-list .list-item").length > 0;
        const syncReady = document.getElementById("sync-cloud-status")?.textContent !== "Kontroluji…";
        if (hasProfiles && hasTemplates && syncReady) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("options.html init() nedoběhl v časovém limitu.");
    })()`);

    return {
      ...extraMeta,
      send: pageClient.send,
      evalJson,
      evalIsolatedJson,
      async setViewportAndTheme({ width = 1280, height = 900, colorScheme = "light" } = {}) {
        await pageClient.send("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false
        });
        await pageClient.send("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: colorScheme }]
        });
      },
      async captureScreenshot(filePath) {
        const { data } = await pageClient.send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true
        });
        fs.writeFileSync(filePath, Buffer.from(data, "base64"));
      },
      getRuntimeErrors: () => [...runtimeErrors],
      async close() {
        pageClient.close();
        await cleanup();
      }
    };
  } catch (err) {
    if (pageClient) {
      pageClient.close();
    }
    await cleanup();
    throw err;
  }
}

export async function launchOptionsBrowserSession(chromePath, optionsUrl) {
  const { browserClient, debugOrigin, cleanup } = await spawnChromium(chromePath);
  return attachAndOpenOptionsPage({
    browserClient,
    debugOrigin,
    cleanup,
    optionsUrl,
    injectMock: true
  });
}

export async function launchUnpackedExtensionOptionsSession(chromePath, extensionDir) {
  const resolvedExtDir = path.resolve(extensionDir);
  const { browserClient, debugOrigin, cleanup } = await spawnChromium(chromePath, [
    "--enable-unsafe-extension-debugging"
  ]);

  try {
    const loadResult = await browserClient.send("Extensions.loadUnpacked", {
      path: resolvedExtDir
    });
    const extensionId = loadResult?.id;
    if (!extensionId) {
      throw new Error("CDP Extensions.loadUnpacked nevrátil ID rozšíření.");
    }

    let serviceWorkerUrl = null;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const targets = await (await fetch(`${debugOrigin}/json/list`)).json();
      const sw = targets.find(
        (t) =>
          t.type === "service_worker" &&
          t.url === `chrome-extension://${extensionId}/src/background.js`
      );
      if (sw) {
        serviceWorkerUrl = sw.url;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    const optionsUrl = `chrome-extension://${extensionId}/src/options/options.html`;
    return await attachAndOpenOptionsPage({
      browserClient,
      debugOrigin,
      cleanup,
      optionsUrl,
      injectMock: false,
      extraMeta: {
        extensionId,
        serviceWorkerUrl
      }
    });
  } catch (err) {
    await cleanup();
    throw err;
  }
}
