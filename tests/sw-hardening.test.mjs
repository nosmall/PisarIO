/**
 * Negativní a zpevňovací testy Service Workeru PísařIO (F1.2, F1.3, F2.1, F2.3):
 * - výjimka ze storage (getSettings) => odpověď { ok:false } a kanál nevisí, bez unhandled rejection
 * - blacklistovaný / systémový frame v PISARIO_RERUN_POPOVER a PISARIO_TRIGGER_SHORTCUT je odmítnut
 * - PISARIO_CANCEL_REQUEST z jiného tabu/framu neabortne cizí požadavek, kolize requestId abortne starý
 * - content typy zpráv bez sender.tab jsou odmítnuty
 * - DNR session rules: ensureDnrSynced jen 1× za lifetime, filtr p.enabled, úklid ve finally, purge legacy dynamic rules
 * - PISARIO_MUTE_PILL_DOMAIN používá serializované updateSettings (souběžný zápis neztratí doménu)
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
  storageGetDelayMs: 0,
  sentTabMessages: [],
  fetchCalls: [],
  fetchImpl: null,
  unhandled: [],
  sessionRules: [],
  dynamicRules: [],
  dnrStats: {
    getSession: 0,
    updateSession: 0,
    getDynamic: 0,
    updateDynamic: 0
  }
};
const listeners = {};
const store = new Map();

function resetDnrMock({ sessionRules = [], dynamicRules = [] } = {}) {
  state.sessionRules = structuredClone(sessionRules);
  state.dynamicRules = structuredClone(dynamicRules);
  state.dnrStats.getSession = 0;
  state.dnrStats.updateSession = 0;
  state.dnrStats.getDynamic = 0;
  state.dnrStats.updateDynamic = 0;
}

function applyRuleUpdate(current, { removeRuleIds = [], addRules = [] } = {}) {
  const removed = new Set(removeRuleIds);
  return [...current.filter((rule) => !removed.has(rule.id)), ...structuredClone(addRules)];
}

function createMockStorage(area) {
  const local = area === "local";
  return {
    async get(keys) {
      if (local && state.storageGetDelayMs > 0) {
        await tick(state.storageGetDelayMs);
      }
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
      getSessionRules: async () => {
        state.dnrStats.getSession += 1;
        return structuredClone(state.sessionRules);
      },
      updateSessionRules: async (delta) => {
        state.dnrStats.updateSession += 1;
        state.sessionRules = applyRuleUpdate(state.sessionRules, delta);
      },
      getDynamicRules: async () => {
        state.dnrStats.getDynamic += 1;
        return structuredClone(state.dynamicRules);
      },
      updateDynamicRules: async (delta) => {
        state.dnrStats.updateDynamic += 1;
        state.dynamicRules = applyRuleUpdate(state.dynamicRules, delta);
      }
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

describe("SW hardening – DNR session rules a MUTE_PILL_DOMAIN (F2.1, F2.3)", () => {
  it("ensureDnrSynced synchronizuje jen 1× za lifetime, filtruje p.enabled a extraProfiles nenastaví lifetime příznak", async () => {
    await seedSettings((s) => {
      s.profiles.push(
        {
          id: "local-enabled",
          name: "Lokální aktivní",
          baseUrl: "http://ollama-enabled:11434/v1",
          model: "llama3",
          apiKey: "",
          enabled: true
        },
        {
          id: "local-disabled",
          name: "Lokální vypnutý",
          baseUrl: "http://ollama-disabled:11434/v1",
          model: "llama3",
          apiKey: "",
          enabled: false
        }
      );
    });
    resetDnrMock();

    // Izolovaná instance modulu s čerstvým stavem syncedThisLifetime = false
    const dnr = await import("../pisario-extension/src/background-dnr.js?case=ensure-lifetime");

    // 1. Dočasný extra profil nesmí nastavit syncedThisLifetime = true
    await dnr.syncDnrRules([{ id: "tmp", baseUrl: "http://ollama-temp:11434/v1", enabled: false }]);
    assert.equal(state.dnrStats.updateSession, 1);
    const filtersWithExtra = state.sessionRules.map((r) => r.condition.urlFilter);
    assert.ok(filtersWithExtra.includes("|http://127.0.0.1^"), "Výchozí loopback zůstává");
    assert.ok(filtersWithExtra.includes("|http://ollama-enabled:11434^"), "Povolený profil přidán");
    assert.equal(filtersWithExtra.includes("|http://ollama-disabled:11434^"), false, "Vypnutý profil nesmí být přidán");
    assert.ok(filtersWithExtra.includes("|http://ollama-temp:11434^"), "Extra profil přidán");

    // 2. Následné souběžné ensureDnrSynced provede čistou synchronizaci přesně jednou
    await Promise.all([dnr.ensureDnrSynced(), dnr.ensureDnrSynced()]);
    assert.equal(state.dnrStats.updateSession, 2, "ensureDnrSynced musí doběhnout právě jednou");
    const cleanFilters = state.sessionRules.map((r) => r.condition.urlFilter);
    assert.equal(cleanFilters.includes("|http://ollama-temp:11434^"), false, "Dočasný profil odstraněn");
    assert.ok(cleanFilters.includes("|http://ollama-enabled:11434^"));

    // 3. Opakovaná volání ensureDnrSynced už session rules nemění
    await dnr.ensureDnrSynced();
    await dnr.ensureDnrSynced();
    assert.equal(state.dnrStats.updateSession, 2, "Další volání v témže lifetime nic nesynchronizují");
  });

  it("purgeLegacyDynamicRules smaže stará dynamická pravidla jen jednou (a volá se při onStartup)", async () => {
    await seedSettings();
    resetDnrMock({
      dynamicRules: [
        { id: 1001, priority: 1, action: { type: "modifyHeaders" }, condition: { urlFilter: "|http://127.0.0.1^" } },
        { id: 1002, priority: 1, action: { type: "modifyHeaders" }, condition: { urlFilter: "|http://localhost^" } }
      ]
    });

    const dnr = await import("../pisario-extension/src/background-dnr.js?case=purge-legacy");
    const removedFirst = await dnr.purgeLegacyDynamicRules();
    assert.equal(removedFirst, 2);
    assert.equal(state.dynamicRules.length, 0);
    assert.equal(state.dnrStats.updateDynamic, 1);

    // Při prázdných dynamických pravidlech už updateDynamicRules nevolá
    const removedSecond = await dnr.purgeLegacyDynamicRules();
    assert.equal(removedSecond, 0);
    assert.equal(state.dnrStats.updateDynamic, 1);

    // Ověření volání při startu SW (initializeExtensionState)
    resetDnrMock({
      dynamicRules: [
        { id: 1005, priority: 1, action: { type: "modifyHeaders" }, condition: { urlFilter: "|http://127.0.0.1^" } }
      ]
    });
    listeners.onStartup();
    await waitFor(() => state.dynamicRules.length === 0 && state.dnrStats.updateSession >= 1, "onStartup purge + sync");
    assert.equal(state.dnrStats.updateDynamic, 1);
    assert.ok(state.sessionRules.length > 0, "Session rules musí být po startu naplněné");
  });

  it("TEST_PROFILE a LIST_MODELS dočasně přidají profil do session rules a ve finally jej uklidí i při chybě", async () => {
    await seedSettings();
    resetDnrMock();
    const optionsSender = { id: EXT_ID, url: OPTIONS_URL };
    const unsavedLocal = {
      id: "unsaved-lan",
      name: "Dočasná Ollama",
      baseUrl: "http://ollama-probe:11434/v1",
      model: "llama3.2",
      apiKey: "",
      enabled: false
    };
    const expectedFilter = "|http://ollama-probe:11434^";

    let filtersDuringFetch = null;
    state.fetchImpl = async () => {
      filtersDuringFetch = state.sessionRules.map((r) => r.condition.urlFilter);
      return okCompletionResponse("OK");
    };
    try {
      // Úspěšný TEST_PROFILE musí dočasné pravidlo přidat během fetch a ve finally jej uklidit
      const testOk = await callMessage({ type: "PISARIO_TEST_PROFILE", profile: unsavedLocal }, optionsSender);
      assert.equal(testOk.ok, true);
      assert.ok(filtersDuringFetch?.includes(expectedFilter), "Během úspěšného TEST_PROFILE musí být profil v session rules");
      assert.equal(
        state.sessionRules.some((r) => r.condition.urlFilter === expectedFilter),
        false,
        "Po úspěšném TEST_PROFILE musí finally dočasný profil uklidit"
      );

      // Chybový TEST_PROFILE i LIST_MODELS musí rovněž uklidit ve finally
      filtersDuringFetch = null;
      state.fetchImpl = async () => {
        filtersDuringFetch = state.sessionRules.map((r) => r.condition.urlFilter);
        throw new TypeError("Failed to fetch");
      };
      const testRes = await callMessage({ type: "PISARIO_TEST_PROFILE", profile: unsavedLocal }, optionsSender);
      assert.equal(testRes.ok, false);
      assert.ok(
        filtersDuringFetch?.includes(expectedFilter),
        "Během TEST_PROFILE musí být dočasný profil v session rules"
      );
      assert.equal(
        state.sessionRules.some((r) => r.condition.urlFilter === expectedFilter),
        false,
        "Po selhání TEST_PROFILE musí finally dočasný profil uklidit"
      );

      filtersDuringFetch = null;
      const modelsRes = await callMessage({ type: "PISARIO_LIST_MODELS", profile: unsavedLocal }, optionsSender);
      assert.equal(modelsRes.ok, false);
      assert.deepEqual(modelsRes.models, []);
      assert.ok(
        filtersDuringFetch?.includes(expectedFilter),
        "Během LIST_MODELS musí být dočasný profil v session rules"
      );
      assert.equal(
        state.sessionRules.some((r) => r.condition.urlFilter === expectedFilter),
        false,
        "Po selhání LIST_MODELS musí finally dočasný profil uklidit"
      );
    } finally {
      state.fetchImpl = null;
    }
  });

  it("opakované AI dotazy (RERUN_POPOVER) po synchronizaci už zbytečně nepřepisují session rules", async () => {
    await seedSettings();
    // Předchozí testy už syncedThisLifetime nastavily na true; resetujeme jen počítadla
    state.dnrStats.updateSession = 0;

    const r1 = await callMessage(
      { type: "PISARIO_RERUN_POPOVER", requestId: "popover-dnr-1", templateId: TEMPLATE_ID, text: "Hello" },
      contentSender(11, 0)
    );
    const r2 = await callMessage(
      { type: "PISARIO_RERUN_POPOVER", requestId: "popover-dnr-2", templateId: TEMPLATE_ID, text: "Hello" },
      contentSender(11, 0)
    );
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(state.dnrStats.updateSession, 0, "Po synchronizaci v lifetime se session rules nepřepisují");
  });

  it("MUTE_PILL_DOMAIN používá updateSettings pod zámkem (souběžné skrytí dvou domén zachová obě)", async () => {
    await seedSettings((s) => { s.pillHiddenDomains = []; });
    state.storageGetDelayMs = 20;
    try {
      const [resA, resB] = await Promise.all([
        callMessage(
          { type: "PISARIO_MUTE_PILL_DOMAIN" },
          contentSender(21, 0, "https://alpha.example/page")
        ),
        callMessage(
          { type: "PISARIO_MUTE_PILL_DOMAIN" },
          contentSender(22, 0, "https://beta.example/page")
        )
      ]);
      assert.equal(resA.ok, true);
      assert.equal(resA.domain, "alpha.example");
      assert.equal(resB.ok, true);
      assert.equal(resB.domain, "beta.example");

      const saved = store.get(STORAGE_KEY);
      assert.deepEqual(
        [...saved.pillHiddenDomains].sort(),
        ["alpha.example", "beta.example"],
        "Souběžné MUTE_PILL_DOMAIN nesmí přepsat druhou doménu"
      );
    } finally {
      state.storageGetDelayMs = 0;
    }
  });
});
