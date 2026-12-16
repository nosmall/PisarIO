/**
 * Negativní testy zpevnění Service Workeru PísařIO (F1.2 + F1.3):
 * - výjimka ze storage (getSettings) => odpověď { ok:false } a kanál nevisí, bez unhandled rejection
 * - blacklistovaný / systémový frame v PISARIO_RERUN_POPOVER a PISARIO_TRIGGER_SHORTCUT je odmítnut
 * - PISARIO_CANCEL_REQUEST z jiného tabu/framu neabortne cizí požadavek, kolize requestId abortne starý
 * - content typy zpráv bez sender.tab jsou odmítnuty
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { STORAGE_KEY, cloneDefaultSettings } from "../pisario-extension/src/core/defaults.js";

const EXT_ID = "testextensionidabcdefghijklmnop";
const OPTIONS_URL = `chrome-extension://${EXT_ID}/src/options/options.html`;
const TEMPLATE_ID = "translate-smart-cz-en";
const RESPONSE_TIMEOUT_MS = 1500;

const state = {
  failStorageGet: false,
  sentTabMessages: [],
  fetchCalls: [],
  fetchImpl: null,
  unhandled: []
};
const listeners = {};
const store = new Map();

function createMockStorage(area) {
  const local = area === "local";
  return {
    async get(keys) {
      if (local && state.failStorageGet) throw new Error("Simulovaná chyba storage");
      const list = keys === null || keys === undefined ? [...store.keys()] : [].concat(keys);
      const out = {};
      if (!local) return out;
      for (const key of list) if (store.has(key)) out[key] = structuredClone(store.get(key));
      return out;
    },
    async set(items) {
      if (!local) return;
      const changes = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: structuredClone(v) };
        store.set(k, structuredClone(v));
      }
      listeners.onStorageChanged?.(changes, "local");
    },
    async remove(keys) {
      if (local) for (const k of [].concat(keys)) store.delete(k);
    }
  };
}

function okCompletionResponse(text = "Ahoj světe") {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

/** fetch, který visí, dokud jej test ručně nevyřeší nebo dokud nepřijde abort. */
function createHangingFetch() {
  const pending = [];
  const impl = (_url, opts = {}) =>
    new Promise((resolve, reject) => {
      const entry = { signal: opts.signal, resolve };
      pending.push(entry);
      opts.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
        once: true
      });
    });
  return { impl, pending };
}

/** Zavolá onMessage a čeká na sendResponse; selže, pokud odpověď nepřijde (visící kanál). */
function callMessage(message, sender) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Odpověď na ${message.type} nepřišla do ${RESPONSE_TIMEOUT_MS} ms`)),
      RESPONSE_TIMEOUT_MS
    );
    listeners.onMessage(message, sender, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, label, timeoutMs = 1000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout: ${label}`);
    await tick(5);
  }
}

const contentSender = (tabId, frameId = 0, frameUrl = "https://allowed.example/article", tabUrl = frameUrl) => ({
  id: EXT_ID,
  tab: { id: tabId, url: tabUrl },
  frameId,
  url: frameUrl
});

async function seedSettings(mutate = () => {}) {
  const settings = cloneDefaultSettings();
  const profile = settings.profiles.find((p) => p.id === "openrouter-gemini-3-5-flash-lite");
  profile.apiKey = "sk-or-v1-SW-HARDENING-TEST";
  profile.enabled = true;
  mutate(settings);
  store.set(STORAGE_KEY, settings);
}

let prevChrome;
let prevFetch;
const onUnhandled = (reason) => state.unhandled.push(reason);

before(async () => {
  prevChrome = globalThis.chrome;
  prevFetch = globalThis.fetch;
  process.on("unhandledRejection", onUnhandled);

  globalThis.chrome = {
    runtime: {
      id: EXT_ID,
      lastError: null,
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      openOptionsPage: async () => {},
      sendMessage: async () => ({ ok: true }),
      onInstalled: { addListener: (fn) => { listeners.onInstalled = fn; } },
      onStartup: { addListener: (fn) => { listeners.onStartup = fn; } },
      onMessage: { addListener: (fn) => { listeners.onMessage = fn; } }
    },
    storage: {
      local: createMockStorage("local"),
      sync: createMockStorage("sync"),
      onChanged: { addListener: (fn) => { listeners.onStorageChanged = fn; } }
    },
    declarativeNetRequest: {
      getDynamicRules: async () => [],
      updateDynamicRules: async () => {}
    },
    contextMenus: {
      removeAll: (cb) => cb?.(),
      create: (_opts, cb) => cb?.(),
      onClicked: { addListener: (fn) => { listeners.onMenuClicked = fn; } }
    },
    action: { onClicked: { addListener: () => {} } },
    commands: {
      getAll: async () => [{ name: "run-default-action", shortcut: "Alt+Q" }],
      onCommand: { addListener: (fn) => { listeners.onCommand = fn; } }
    },
    tabs: {
      create: async (opts) => ({ id: 99, ...opts }),
      query: async () => [],
      sendMessage: async (tabId, message, options) => {
        state.sentTabMessages.push({ tabId, message, options });
        if (message.type === "PISARIO_EXTRACT_CONTEXT") {
          return { ok: true, mode: "readonly-selection", text: "Hello world" };
        }
        return { ok: true };
      }
    },
    scripting: { executeScript: async () => [] }
  };
  globalThis.fetch = (...args) => {
    state.fetchCalls.push(args);
    return state.fetchImpl ? state.fetchImpl(...args) : Promise.resolve(okCompletionResponse());
  };

  await seedSettings();
  await import("../pisario-extension/src/background.js");
  assert.equal(typeof listeners.onMessage, "function");
});

after(() => {
  process.off("unhandledRejection", onUnhandled);
  globalThis.chrome = prevChrome;
  globalThis.fetch = prevFetch;
});

describe("SW hardening – výjimka ze storage nenechá kanál viset (F1.2)", () => {
  it("getSettings vyhodí výjimku => všechny async handlery odpoví { ok:false }", async () => {
    await seedSettings();
    state.failStorageGet = true;
    try {
      const rerun = await callMessage(
        { type: "PISARIO_RERUN_POPOVER", requestId: "popover-storage-fail", templateId: TEMPLATE_ID, text: "Hello" },
        contentSender(7)
      );
      assert.equal(rerun.ok, false);
      assert.match(rerun.error, /Simulovaná chyba storage/);

      const trigger = await callMessage(
        { type: "PISARIO_TRIGGER_SHORTCUT", templateId: TEMPLATE_ID },
        contentSender(7)
      );
      assert.equal(trigger.ok, false);

      const mute = await callMessage({ type: "PISARIO_MUTE_PILL_DOMAIN" }, contentSender(7));
      assert.equal(mute.ok, false);

      const optionsSender = { id: EXT_ID, url: OPTIONS_URL };
      const testProfile = await callMessage(
        { type: "PISARIO_TEST_PROFILE", profile: { id: "x", baseUrl: "https://api.example/v1" } },
        optionsSender
      );
      assert.equal(testProfile.ok, false);

      const models = await callMessage(
        { type: "PISARIO_LIST_MODELS", profile: { id: "x", baseUrl: "https://api.example/v1" } },
        optionsSender
      );
      assert.equal(models.ok, false);
      assert.deepEqual(models.models, []);

      const sandbox = await callMessage(
        { type: "PISARIO_WIZARD_SANDBOX_RUN", templateId: TEMPLATE_ID, text: "Hello" },
        optionsSender
      );
      assert.equal(sandbox.ok, false);
    } finally {
      state.failStorageGet = false;
    }
  });

  it("top-level listenery (onStartup, storage.onChanged, contextMenus, commands) nevyvolají unhandled rejection", async () => {
    state.unhandled.length = 0;
    state.failStorageGet = true;
    try {
      listeners.onStartup();
      listeners.onInstalled({ reason: "update" });
      listeners.onStorageChanged({ [STORAGE_KEY]: { newValue: {} } }, "local");
      listeners.onMenuClicked(
        { menuItemId: `pisario-tpl:${TEMPLATE_ID}`, frameId: 0 },
        { id: 7, url: "https://allowed.example/article" }
      );
      await listeners.onCommand("run-default-action");
      await tick(80);
    } finally {
      state.failStorageGet = false;
    }
    assert.deepEqual(state.unhandled, []);
  });
});

describe("SW hardening – validace odesílatele a URL (F1.3)", () => {
  it("content typy zpráv bez sender.tab jsou odmítnuty", async () => {
    await seedSettings();
    const noTab = { id: EXT_ID, frameId: 0, url: "https://allowed.example/article" };
    for (const message of [
      { type: "PISARIO_CANCEL_REQUEST", requestId: "popover-1" },
      { type: "PISARIO_MUTE_PILL_DOMAIN" },
      { type: "PISARIO_RERUN_POPOVER", requestId: "popover-1", templateId: TEMPLATE_ID, text: "Hello" },
      { type: "PISARIO_TRIGGER_SHORTCUT", templateId: TEMPLATE_ID }
    ]) {
      const res = await callMessage(message, noTab);
      assert.equal(res.ok, false, `${message.type} bez sender.tab musí být odmítnuto`);
      assert.match(res.error, /Neoprávněný původ/);
    }
    assert.equal(state.fetchCalls.length, 0);
  });

  it("zpráva z cizího rozšíření je ignorována bez odpovědi", () => {
    let responded = false;
    const ret = listeners.onMessage(
      { type: "PISARIO_RERUN_POPOVER", templateId: TEMPLATE_ID, text: "Hello" },
      { id: "foreign-extension-id", tab: { id: 7, url: "https://allowed.example/" }, frameId: 0 },
      () => { responded = true; }
    );
    assert.equal(ret, false);
    assert.equal(responded, false);
  });

  it("RERUN_POPOVER odmítne blacklistovaný i systémový frame na povolené stránce", async () => {
    await seedSettings((s) => { s.domainBlacklist = ["blocked.example"]; });
    state.fetchCalls.length = 0;
    const blockedFrame = await callMessage(
      { type: "PISARIO_RERUN_POPOVER", requestId: "popover-bl", templateId: TEMPLATE_ID, text: "Hello" },
      contentSender(7, 3, "https://ads.blocked.example/frame", "https://allowed.example/article")
    );
    assert.equal(blockedFrame.ok, false);
    assert.match(blockedFrame.error, /Blacklist/);

    const restrictedFrame = await callMessage(
      { type: "PISARIO_RERUN_POPOVER", requestId: "popover-rs", templateId: TEMPLATE_ID, text: "Hello" },
      contentSender(7, 4, "chrome://settings/", "https://allowed.example/article")
    );
    assert.equal(restrictedFrame.ok, false);
    assert.match(restrictedFrame.error, /systémové stránce/);
    assert.equal(state.fetchCalls.length, 0, "Odmítnutý požadavek nesmí volat AI API");

    const allowed = await callMessage(
      { type: "PISARIO_RERUN_POPOVER", requestId: "popover-ok", templateId: TEMPLATE_ID, text: "Hello" },
      contentSender(7, 5, "https://cdn.allowed.example/frame", "https://allowed.example/article")
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.result, "Ahoj světe");
  });

  it("RERUN_POPOVER odmítne requestId delší než 128 znaků", async () => {
    await seedSettings();
    const res = await callMessage(
      { type: "PISARIO_RERUN_POPOVER", requestId: "x".repeat(129), templateId: TEMPLATE_ID, text: "Hello" },
      contentSender(7)
    );
    assert.equal(res.ok, false);
  });

  it("TRIGGER_SHORTCUT z blacklistovaného framu odpoví { ok:false } a nespustí extrakci", async () => {
    await seedSettings((s) => { s.domainBlacklist = ["blocked.example"]; });
    state.sentTabMessages.length = 0;
    const res = await callMessage(
      { type: "PISARIO_TRIGGER_SHORTCUT", templateId: TEMPLATE_ID },
      contentSender(7, 2, "https://blocked.example/embed", "https://allowed.example/article")
    );
    assert.equal(res.ok, false);
    assert.match(res.error, /Blacklist/);
    await tick();
    assert.equal(
      state.sentTabMessages.some((m) => m.message.type === "PISARIO_EXTRACT_CONTEXT"),
      false
    );
  });
});

describe("SW hardening – vlastnictví běžících požadavků (F1.3)", () => {
  it("cancel z jiného tabu/framu neabortne, cancel ze stejného framu ano", async () => {
    await seedSettings();
    const hanging = createHangingFetch();
    state.fetchImpl = hanging.impl;
    try {
      const msg = { type: "PISARIO_RERUN_POPOVER", requestId: "popover-own", templateId: TEMPLATE_ID, text: "Hello" };
      const first = callMessage(msg, contentSender(7, 0));
      await waitFor(() => hanging.pending.length === 1, "fetch prvního požadavku");

      for (const foreign of [contentSender(8, 0), contentSender(7, 2), { id: EXT_ID, url: "https://x.example/" }]) {
        await callMessage({ type: "PISARIO_CANCEL_REQUEST", requestId: "popover-own" }, foreign);
      }
      await tick();
      assert.equal(hanging.pending[0].signal.aborted, false, "Cizí cancel nesmí abortnout požadavek");

      hanging.pending[0].resolve(okCompletionResponse("Dokončeno"));
      const firstRes = await first;
      assert.equal(firstRes.ok, true);
      assert.equal(firstRes.result, "Dokončeno");

      const second = callMessage(msg, contentSender(7, 0));
      await waitFor(() => hanging.pending.length === 2, "fetch druhého požadavku");
      await callMessage({ type: "PISARIO_CANCEL_REQUEST", requestId: "popover-own" }, contentSender(7, 0));
      const secondRes = await second;
      assert.equal(secondRes.ok, false);
      assert.equal(secondRes.cancelled, true);
    } finally {
      state.fetchImpl = null;
    }
  });

  it("kolize requestId ve stejném framu nejprve abortne starý požadavek", async () => {
    await seedSettings();
    const hanging = createHangingFetch();
    state.fetchImpl = hanging.impl;
    try {
      const msg = { type: "PISARIO_RERUN_POPOVER", requestId: "popover-dup", templateId: TEMPLATE_ID, text: "Hello" };
      const first = callMessage(msg, contentSender(9, 1, "https://allowed.example/a"));
      await waitFor(() => hanging.pending.length === 1, "fetch prvního požadavku");
      const second = callMessage(msg, contentSender(9, 1, "https://allowed.example/a"));

      const firstRes = await first;
      assert.equal(firstRes.cancelled, true, "Starý požadavek se stejným klíčem musí být abortnut");
      await waitFor(() => hanging.pending.length === 2, "fetch druhého požadavku");
      assert.equal(hanging.pending[1].signal.aborted, false);

      // Dokončení starého požadavku nesmí odregistrovat nový: cancel jej stále najde
      await callMessage({ type: "PISARIO_CANCEL_REQUEST", requestId: "popover-dup" }, contentSender(9, 1));
      const secondRes = await second;
      assert.equal(secondRes.cancelled, true);
    } finally {
      state.fetchImpl = null;
    }
  });
});
