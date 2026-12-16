/**
 * Automatizované unit a integrační testy funkcí PísařIO v1.2:
 * - defaults.js: nové konstanty, šablona translate-smart-cz-en, readonlyResultMode
 * - shortcuts.js: parsování, normalizace, validace, kolize, Alt+C+C (oba způsoby stisku),
 *   ochrana české klávesnice (AltGr), ignorování event.repeat
 * - config-schema.js & sync-codec.js: readonlyResultMode, readonlyMode, shortcut a eliminace kolizí
 * - storage.js: onboarding stav a nedestruktivní addMissingDefaultTemplates()
 * - manifest.json & background.js: sanitizovaný pisario_shortcuts_index, onboarding tab,
 *   kontextové menu s [Alt+C+C], readonlyMode v PISARIO_APPLY_RESULT,
 *   PISARIO_TRIGGER_SHORTCUT a PISARIO_WIZARD_SANDBOX_RUN
 *
 * Spuštění: node --test ./tests/v12-features.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SETTINGS,
  DEFAULT_TEMPLATES,
  LIMITS,
  ONBOARDING_STATE_STORAGE_KEY,
  READONLY_MODES,
  SHORTCUT_DOUBLE_TAP_MS,
  SHORTCUT_INDEX_STORAGE_KEY,
  STORAGE_KEY,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  createShortcutMatcher,
  detectShortcutConflicts,
  eventToKeyToken,
  normalizeShortcut,
  parseShortcut,
  validateShortcut
} from "../pisario-extension/src/core/shortcuts.js";
import {
  mergeImportedSettings,
  normalizeSettings,
  normalizeTemplate
} from "../pisario-extension/src/core/config-schema.js";
import {
  decodeSyncRecordsToSettings,
  encodeSettingsToSyncRecords,
  mergeSyncedSettingsWithLocalKeys,
  stripApiKeysForSync
} from "../pisario-extension/src/core/sync-codec.js";
import {
  addMissingDefaultTemplates,
  getOnboardingState,
  markOnboardingCompleted
} from "../pisario-extension/src/storage.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = path.resolve(__dirname, "..", "pisario-extension", "manifest.json");

function createMockLocalStorage() {
  const store = new Map();
  let setCalls = 0;
  const changeListeners = new Set();

  return {
    store,
    getSetCalls: () => setCalls,
    addChangeListener: (fn) => changeListeners.add(fn),
    async get(keys) {
      if (keys === null || keys === undefined) {
        const out = {};
        for (const [k, v] of store.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) {
        if (store.has(key)) out[key] = structuredClone(store.get(key));
      }
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = store.has(k) ? structuredClone(store.get(k)) : undefined;
        const nextValue = structuredClone(v);
        store.set(k, nextValue);
        changes[k] = { oldValue, newValue: structuredClone(nextValue) };
      }
      setCalls += 1;
      for (const fn of changeListeners) {
        fn(changes, "local");
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    }
  };
}

function makeKeyEvent({
  code = "",
  key = "",
  altKey = false,
  ctrlKey = false,
  shiftKey = false,
  metaKey = false,
  repeat = false,
  altGraph = false
} = {}) {
  return {
    code,
    key,
    altKey,
    ctrlKey,
    shiftKey,
    metaKey,
    repeat,
    getModifierState: (mod) => mod === "AltGraph" && altGraph
  };
}

describe("defaults.js – v1.2 konstanty, chytrý překlad CZ ↔ EN a výchozí pole", () => {
  it("exportuje v1.2 konstanty a výchozí readonlyResultMode", () => {
    assert.equal(ONBOARDING_STATE_STORAGE_KEY, "pisario_onboarding_state");
    assert.equal(SHORTCUT_INDEX_STORAGE_KEY, "pisario_shortcuts_index");
    assert.equal(SHORTCUT_DOUBLE_TAP_MS, 450);
    assert.deepEqual(READONLY_MODES, {
      POPOVER: "popover",
      INLINE: "inline",
      INHERIT: "inherit"
    });
    assert.equal(DEFAULT_SETTINGS.readonlyResultMode, "popover");
    assert.equal(LIMITS.MAX_WIZARD_SANDBOX_CHARS, 2000);
  });

  it("obsahuje šablonu translate-smart-cz-en a všechny šablony mají shortcut + readonlyMode", () => {
    const smartIdx = DEFAULT_TEMPLATES.findIndex((t) => t.id === "translate-smart-cz-en");

    assert.ok(smartIdx >= 0, "Chybí výchozí šablona translate-smart-cz-en");

    const smart = DEFAULT_TEMPLATES[smartIdx];
    assert.equal(smart.title, "Přeložit CZ ↔ EN (AI)");
    assert.equal(smart.profileId, "openrouter-gemini-3-5-flash-lite");
    assert.match(smart.instruction, /česky|slovensky/i);
    assert.match(smart.instruction, /angličtin/i);
    assert.match(smart.instruction, /stylisticky/i);
    assert.match(smart.instruction, /gramaticky/i);

    for (const tpl of DEFAULT_TEMPLATES) {
      assert.equal(tpl.shortcut, "");
      assert.equal(tpl.readonlyMode, "inherit");
    }
  });
});

describe("shortcuts.js – parsování, normalizace, validace a kolize", () => {
  it("parsuje a normalizuje jednoduché i double-tap kombinace včetně aliasů", () => {
    assert.equal(normalizeShortcut("alt+t"), "Alt+T");
    assert.equal(normalizeShortcut("shift + alt + e"), "Alt+Shift+E");
    assert.equal(normalizeShortcut("control+shift+1"), "Ctrl+Shift+1");
    assert.equal(normalizeShortcut("alt + c + c"), "Alt+C+C");
    assert.equal(normalizeShortcut("shift+ctrl+c+c"), "Ctrl+Shift+C+C");
    assert.equal(normalizeShortcut("cmd+shift+f2"), "Shift+Meta+F2");

    const parsed = parseShortcut("alt+c+c");
    assert.deepEqual(parsed, {
      canonical: "Alt+C+C",
      baseCanonical: "Alt+C",
      modifiers: ["Alt"],
      ctrl: false,
      alt: true,
      shift: false,
      meta: false,
      key: "C",
      doubleTap: true
    });

    assert.equal(parseShortcut(""), null);
    assert.equal(parseShortcut("Alt+C+D"), null);
    assert.equal(parseShortcut("Alt+C+C+C"), null);
    assert.equal(parseShortcut("C+Alt"), null);
    assert.equal(parseShortcut("Alt+Alt+C"), null);
    assert.equal(parseShortcut("Alt++C"), null);
    assert.equal(parseShortcut("Alt+Escape"), null);
  });

  it("validuje požadavek na modifikátor a odmítá nebezpečné jednokrokové zkratky", () => {
    assert.equal(validateShortcut("").ok, true);
    assert.equal(validateShortcut("Alt+T").ok, true);
    assert.equal(validateShortcut("Alt+Shift+E").ok, true);
    assert.equal(validateShortcut("Ctrl+Shift+1").ok, true);
    assert.equal(validateShortcut("Alt+C+C").ok, true);
    assert.equal(validateShortcut("Ctrl+Shift+C+C").ok, true);

    assert.equal(validateShortcut("C").ok, false);
    assert.equal(validateShortcut("Shift+C").ok, false);

    const dangerous = [
      "Ctrl+C",
      "Ctrl+V",
      "Ctrl+X",
      "Ctrl+Z",
      "Ctrl+A",
      "Ctrl+W",
      "Ctrl+T",
      "Ctrl+R",
      "Ctrl+L",
      "Ctrl+Tab",
      "Alt+F4",
      "Alt+Tab"
    ];
    for (const combo of dangerous) {
      const res = validateShortcut(combo);
      assert.equal(res.ok, false, `Nebezpečná zkratka ${combo} musí být odmítnuta`);
      assert.ok(res.error);
    }
  });

  it("detekuje duplicity, prefixové kolize (Alt+C vs Alt+C+C) a kolizi s nativní Alt+Q", () => {
    const templates = [
      { id: "t1", title: "Překlad", shortcut: "Alt+C+C" },
      { id: "t2", title: "Stylistika", shortcut: "Alt+T" }
    ];

    // Kolize s jednokrokovou nativní Chrome zkratkou Alt+Q (zakázáno), ale dvojitý stisk Alt+Q+Q je POVOLEN
    const nativeHit = detectShortcutConflicts(templates, "t3", "Alt+Q");
    assert.equal(nativeHit.ok, false);
    assert.equal(nativeHit.hasConflict, true);
    assert.equal(nativeHit.conflicts[0].type, "native");

    const nativeDoubleOk = detectShortcutConflicts(templates, "t3", "Alt+Q+Q");
    assert.equal(nativeDoubleOk.ok, true);
    assert.equal(nativeDoubleOk.hasConflict, false);

    // Přesná duplicita u jiné šablony
    const dupHit = detectShortcutConflicts(templates, "t3", "alt+c+c");
    assert.equal(dupHit.ok, false);
    assert.equal(dupHit.conflicts[0].type, "duplicate");
    assert.equal(dupHit.conflicts[0].templateId, "t1");

    // Vlastní šablona nesmí kolidovat sama se sebou
    const selfOk = detectShortcutConflicts(templates, "t1", "Alt+C+C");
    assert.equal(selfOk.ok, true);
    assert.equal(selfOk.hasConflict, false);

    // Prefixové kolize oběma směry: Alt+C proti Alt+C+C a Alt+T+T proti Alt+T
    const prefixShort = detectShortcutConflicts(templates, "t3", "Alt+C");
    assert.equal(prefixShort.ok, false);
    assert.equal(prefixShort.conflicts[0].type, "prefix");

    const prefixDouble = detectShortcutConflicts(templates, "t3", "Alt+T+T");
    assert.equal(prefixDouble.ok, false);
    assert.equal(prefixDouble.conflicts[0].type, "prefix");

    // Nekolidující kombinace
    assert.equal(detectShortcutConflicts(templates, "t3", "Alt+Shift+C+C").ok, true);
    assert.equal(detectShortcutConflicts(templates, "t3", "Alt+E").ok, true);
  });
});

describe("shortcuts.js – eventToKeyToken a createShortcutMatcher (double-tap, AltGr, repeat)", () => {
  it("preferuje fyzický evt.code (i na české klávesnici) a má bezpečný fallback na evt.key", () => {
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "KeyC", key: "č", altKey: true })), "C");
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "Digit1", key: "+", ctrlKey: true })), "1");
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "F2", key: "F2", altKey: true })), "F2");
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "", key: "e", altKey: true })), "E");

    // Ignoruje repeat, samotné modifikátory, Escape a AltGr
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "KeyC", altKey: true, repeat: true })), null);
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "AltLeft", key: "Alt", altKey: true })), null);
    assert.equal(eventToKeyToken(makeKeyEvent({ code: "Escape", key: "Escape" })), null);
    assert.equal(
      eventToKeyToken(makeKeyEvent({ code: "KeyV", key: "@", altKey: true, ctrlKey: true, altGraph: true })),
      null
    );
    assert.equal(
      eventToKeyToken(makeKeyEvent({ code: "KeyV", key: "@", altKey: true, ctrlKey: true })),
      null
    );
  });

  it("rozpozná Alt+C+C oběma způsoby (držený Alt i 2× celá kombinace) a respektuje 450ms okno", () => {
    const matcher = createShortcutMatcher(
      [
        { templateId: "smart-translate", shortcut: "Alt+C+C" },
        { templateId: "style", shortcut: "Alt+Shift+E" }
      ],
      { doubleTapWindowMs: SHORTCUT_DOUBLE_TAP_MS }
    );

    // Jednoduchá zkratka Alt+Shift+E
    const simpleHit = matcher.match(
      makeKeyEvent({ code: "KeyE", altKey: true, shiftKey: true }),
      100
    );
    assert.deepEqual(simpleHit, {
      templateId: "style",
      shortcut: "Alt+Shift+E",
      doubleTap: false
    });

    // Způsob 1: Držený Alt a 2× stisk C do 450 ms
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 1000), null);
    const heldHit = matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 1300);
    assert.deepEqual(heldHit, {
      templateId: "smart-translate",
      shortcut: "Alt+C+C",
      doubleTap: true
    });

    // Způsob 2: Stisk Alt+C, uvolnění, pak znovu AltLeft + Alt+C do 450 ms
    assert.equal(matcher.match(makeKeyEvent({ code: "AltLeft", key: "Alt", altKey: true }), 2000), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 2010), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "AltLeft", key: "Alt", altKey: true }), 2200), null);
    const rePressHit = matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 2220);
    assert.deepEqual(rePressHit, {
      templateId: "smart-translate",
      shortcut: "Alt+C+C",
      doubleTap: true
    });

    // Po vypršení 450 ms první tap expiruje a další stisk zahájí nové okno
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 3000), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 3500), null);
    const afterRestartHit = matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 3750);
    assert.equal(afterRestartHit?.templateId, "smart-translate");

    // Jiná klávesa nebo Escape mezi stisky zruší rozdělaný double-tap
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 4000), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyX", key: "x" }), 4100), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true }), 4200), null);
  });

  it("ignoruje event.repeat a chrání českou klávesnici (AltGr), ale respektuje explicitní Ctrl+Alt", () => {
    const matcher = createShortcutMatcher([{ templateId: "smart", shortcut: "Alt+C+C" }]);

    // Dlouhé podržení Alt+C s repeat: true nesmí spustit double-tap
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true, repeat: false }), 1000), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true, repeat: true }), 1100), null);
    assert.equal(matcher.match(makeKeyEvent({ code: "KeyC", altKey: true, repeat: true }), 1200), null);

    // AltGr (getModifierState("AltGraph") === true i Windows Ctrl+Alt) se nesmí spustit
    assert.equal(
      matcher.match(
        makeKeyEvent({ code: "KeyC", altKey: true, ctrlKey: true, altGraph: true }),
        2000
      ),
      null
    );
    assert.equal(
      matcher.match(
        makeKeyEvent({ code: "KeyC", altKey: true, ctrlKey: true, altGraph: false }),
        2100
      ),
      null
    );

    // Explicitní Ctrl+Alt zkratka funguje bez AltGraph, ale při AltGraph === true je stále blokována
    const ctrlAltMatcher = createShortcutMatcher([{ templateId: "explicit", shortcut: "Ctrl+Alt+K" }]);
    assert.equal(
      ctrlAltMatcher.match(
        makeKeyEvent({ code: "KeyK", altKey: true, ctrlKey: true, altGraph: true }),
        3000
      ),
      null
    );
    const explicitHit = ctrlAltMatcher.match(
      makeKeyEvent({ code: "KeyK", altKey: true, ctrlKey: true, altGraph: false }),
      3100
    );
    assert.equal(explicitHit?.templateId, "explicit");
  });
});

describe("config-schema.js & sync-codec.js – shortcut, readonlyMode, readonlyResultMode", () => {
  it("normalizuje shortcut a readonlyMode, validuje readonlyResultMode a maže kolidující zkratky", () => {
    const tplNormalized = normalizeTemplate({
      id: "custom",
      title: "Test",
      instruction: "Instrukce",
      shortcut: "alt + c + c",
      readonlyMode: "inline"
    });
    assert.equal(tplNormalized.shortcut, "Alt+C+C");
    assert.equal(tplNormalized.readonlyMode, "inline");

    const tplInvalid = normalizeTemplate({
      id: "bad",
      title: "Bad",
      instruction: "Instrukce",
      shortcut: "Ctrl+C",
      readonlyMode: "neexistujici"
    });
    assert.equal(tplInvalid.shortcut, "");
    assert.equal(tplInvalid.readonlyMode, "inherit");

    const raw = cloneDefaultSettings();
    raw.readonlyResultMode = "inline";
    raw.templates[0].shortcut = "Alt+Q"; // nativní kolize -> odstranit
    raw.templates[1].shortcut = "alt+c+c"; // zůstane Alt+C+C
    raw.templates[2].shortcut = "Alt+C+C"; // duplicita -> odstranit
    raw.templates[3].shortcut = "Alt+C"; // prefixová kolize -> odstranit
    raw.templates[4].shortcut = "Alt+Shift+E"; // platná, bez kolize

    const normalized = normalizeSettings(raw);
    assert.equal(normalized.readonlyResultMode, "inline");
    assert.equal(normalized.templates[0].shortcut, "");
    assert.equal(normalized.templates[1].shortcut, "Alt+C+C");
    assert.equal(normalized.templates[2].shortcut, "");
    assert.equal(normalized.templates[3].shortcut, "");
    assert.equal(normalized.templates[4].shortcut, "Alt+Shift+E");

    // Neplatný readonlyResultMode spadne na "popover"
    const invalidGlobal = normalizeSettings({ ...raw, readonlyResultMode: "invalid" });
    assert.equal(invalidGlobal.readonlyResultMode, "popover");
  });

  it("synchronizuje readonlyResultMode, templates[].shortcut a templates[].readonlyMode bez úniku apiKey", async () => {
    const source = cloneDefaultSettings();
    source.readonlyResultMode = "inline";
    source.profiles[1].apiKey = "sk-or-v1-v12-sync-secret";
    const smartTpl = source.templates.find((t) => t.id === "translate-smart-cz-en");
    smartTpl.shortcut = "Alt+C+C";
    smartTpl.readonlyMode = "popover";

    const stripped = stripApiKeysForSync(source);
    assert.equal(stripped.readonlyResultMode, "inline");
    assert.equal(
      stripped.templates.find((t) => t.id === "translate-smart-cz-en").shortcut,
      "Alt+C+C"
    );
    assert.equal(
      stripped.templates.find((t) => t.id === "translate-smart-cz-en").readonlyMode,
      "popover"
    );
    assert.equal(JSON.stringify(stripped).includes("sk-or-v1-v12-sync-secret"), false);

    const encoded = await encodeSettingsToSyncRecords(source, { deviceId: "dev-v12" });
    const decoded = await decodeSyncRecordsToSettings(encoded.records);
    assert.equal(decoded.status, "ok");

    const localTarget = cloneDefaultSettings();
    localTarget.profiles[1].apiKey = "sk-or-v1-local-target-key";
    const merged = mergeSyncedSettingsWithLocalKeys(decoded.settings, localTarget);

    assert.equal(merged.readonlyResultMode, "inline");
    const mergedSmart = merged.templates.find((t) => t.id === "translate-smart-cz-en");
    assert.equal(mergedSmart.shortcut, "Alt+C+C");
    assert.equal(mergedSmart.readonlyMode, "popover");
    assert.equal(merged.profiles[1].apiKey, "sk-or-v1-local-target-key");

    // Zpětná kompatibilita: starší import bez v1.2 polí zachová výchozí/lokální režim
    const legacy = {
      profiles: localTarget.profiles.map(({ apiKey: _k, ...p }) => p),
      templates: [{ id: "fix-grammar-cz", title: "Starší", instruction: "Oprav." }]
    };
    const mergedLegacy = mergeImportedSettings(legacy, source, { preserveExistingKeys: true });
    assert.equal(mergedLegacy.readonlyResultMode, "inline");
    assert.equal(mergedLegacy.templates[0].shortcut, "");
    assert.equal(mergedLegacy.templates[0].readonlyMode, "inherit");
  });
});

describe("storage.js – onboarding a nedestruktivní addMissingDefaultTemplates()", () => {
  it("spravuje stav onboardingu a nedestruktivně doplňuje jen chybějící výchozí šablony", async () => {
    const mockLocal = createMockLocalStorage();
    const prevChrome = globalThis.chrome;
    globalThis.chrome = { storage: { local: mockLocal } };

    try {
      const initialOnboarding = await getOnboardingState();
      assert.equal(initialOnboarding.completed, false);
      assert.equal(initialOnboarding.completedAt, null);

      const completed = await markOnboardingCompleted();
      assert.equal(completed.completed, true);
      assert.ok(completed.completedAt);
      assert.equal((await getOnboardingState()).completed, true);
      assert.equal(mockLocal.store.get(ONBOARDING_STATE_STORAGE_KEY).completed, true);

      // Uživatel ze starší verze bez translate-smart-cz-en, s vlastní úpravou a vlastní šablonou
      const existing = cloneDefaultSettings();
      existing.readonlyResultMode = "inline";
      existing.profiles[1].apiKey = "sk-or-v1-keep-me";
      existing.templates = existing.templates.filter((t) => t.id !== "translate-smart-cz-en");
      existing.templates[0].title = "Moje upravená čeština";
      existing.templates[0].shortcut = "Alt+G";
      existing.templates.push({
        id: "user-custom-tpl",
        title: "Moje vlastní šablona",
        instruction: "Napiš stručné shrnutí.",
        profileId: null,
        allowFallback: true,
        temperature: 0.2,
        enabled: true,
        shortcut: "Alt+S",
        readonlyMode: "inline"
      });
      await mockLocal.set({ [STORAGE_KEY]: existing });

      const result = await addMissingDefaultTemplates();
      assert.equal(result.addedTemplates.length, 1);
      assert.equal(result.addedTemplates[0].id, "translate-smart-cz-en");
      assert.equal(result.settings.templates[0].title, "Moje upravená čeština");
      assert.equal(result.settings.templates[0].shortcut, "Alt+G");
      assert.ok(result.settings.templates.some((t) => t.id === "user-custom-tpl"));
      assert.equal(result.settings.profiles[1].apiKey, "sk-or-v1-keep-me");
      assert.equal(result.settings.readonlyResultMode, "inline");

      // Idempotence: opakované volání nic nepřidá ani nezapisuje
      const writesBefore = mockLocal.getSetCalls();
      const secondRun = await addMissingDefaultTemplates();
      assert.deepEqual(secondRun.addedTemplates, []);
      assert.equal(mockLocal.getSetCalls(), writesBefore);
    } finally {
      globalThis.chrome = prevChrome;
    }
  });
});

describe("manifest.json & background.js – pořadí skriptů, sanitizovaný index, onboarding a zprávy", () => {
  it("manifest.json definuje správné pořadí content skriptů (včetně chrome-local-translator.js, rich-format.js a selection-pill.js)", () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
    assert.deepEqual(manifest.content_scripts[0].js, [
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
    ]);
  });

  it("background.js zapisuje sanitizovaný pisario_shortcuts_index, otevírá wizard a obsluhuje nové zprávy", async () => {
    const mockLocal = createMockLocalStorage();
    const listeners = {
      onInstalled: null,
      onStartup: null,
      onStorageChanged: null,
      onMessage: null
    };
    const createdTabs = [];
    const createdMenus = [];
    const sentTabMessages = [];
    const sentRuntimeMessages = [];
    let activeTabsMock = [];

    mockLocal.addChangeListener((changes, area) => {
      listeners.onStorageChanged?.(changes, area);
    });

    const extId = "testextensionidabcdefghijklmnop";
    const prevChrome = globalThis.chrome;
    const prevFetch = globalThis.fetch;

    globalThis.chrome = {
      runtime: {
        id: extId,
        lastError: null,
        getURL: (p) => `chrome-extension://${extId}/${p}`,
        openOptionsPage: async () => {},
        sendMessage: async (msg) => { sentRuntimeMessages.push(msg); return { ok: true }; },
        onInstalled: { addListener: (fn) => { listeners.onInstalled = fn; } },
        onStartup: { addListener: (fn) => { listeners.onStartup = fn; } },
        onMessage: { addListener: (fn) => { listeners.onMessage = fn; } }
      },
      storage: {
        local: mockLocal,
        sync: createMockLocalStorage(),
        onChanged: { addListener: (fn) => { listeners.onStorageChanged = fn; } }
      },
      declarativeNetRequest: {
        getSessionRules: async () => [],
        updateSessionRules: async () => {},
        getDynamicRules: async () => [],
        updateDynamicRules: async () => {}
      },
      contextMenus: {
        removeAll: (cb) => { createdMenus.length = 0; cb?.(); },
        create: (opts, cb) => { createdMenus.push(opts); cb?.(); },
        onClicked: { addListener: () => {} }
      },
      action: { onClicked: { addListener: () => {} } },
      commands: {
        getAll: async () => [{ name: "run-default-action", shortcut: "Alt+Q" }],
        onCommand: { addListener: (fn) => { listeners.onCommand = fn; } }
      },
      tabs: {
        create: async (opts) => { createdTabs.push(opts); return { id: 99, ...opts }; },
        query: async () => activeTabsMock,
        sendMessage: async (tabId, message, options) => {
          sentTabMessages.push({ tabId, message, options });
          if (message.type === "PISARIO_EXTRACT_CONTEXT") {
            return { ok: true, mode: "readonly-selection", text: "Hello world" };
          }
          return { ok: true };
        }
      },
      scripting: {
        executeScript: async () => []
      }
    };

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: "Ahoj světe" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    try {
      await import("../pisario-extension/src/background.js");
      assert.equal(typeof listeners.onInstalled, "function");
      assert.equal(typeof listeners.onMessage, "function");

      // 1. První instalace => inicializace, sanitizovaný index a otevření options.html?wizard=1
      listeners.onInstalled({ reason: "install" });
      await new Promise((r) => setTimeout(r, 60));

      assert.equal(createdTabs.length, 1);
      assert.equal(createdTabs[0].url, `chrome-extension://${extId}/src/options/options.html?wizard=1`);

      // 2. Aktualizace nastavení s API klíčem, Alt+C+C a readonlyMode: "inline"
      const updated = cloneDefaultSettings();
      updated.readonlyResultMode = "popover";
      const fastProfile = updated.profiles.find((p) => p.id === "openrouter-gemini-3-5-flash-lite");
      fastProfile.apiKey = "sk-or-v1-MUST-NOT-LEAK-INTO-INDEX";
      fastProfile.enabled = true;
      const smart = updated.templates.find((t) => t.id === "translate-smart-cz-en");
      smart.shortcut = "Alt+C+C";
      smart.readonlyMode = "inline";
      await mockLocal.set({ [STORAGE_KEY]: updated });
      await new Promise((r) => setTimeout(r, 60));

      const index = mockLocal.store.get(SHORTCUT_INDEX_STORAGE_KEY);
      assert.deepEqual(Object.keys(index).sort(), ["domainBlacklist", "shortcuts"]);
      assert.deepEqual(index.shortcuts, [
        { templateId: "translate-smart-cz-en", shortcut: "Alt+C+C" }
      ]);
      const serializedIndex = JSON.stringify(index);
      assert.equal(serializedIndex.includes("apiKey"), false);
      assert.equal(serializedIndex.includes("profiles"), false);
      assert.equal(serializedIndex.includes("MUST-NOT-LEAK"), false);

      // Kontextové menu zobrazuje příponu [Alt+C+C]
      const smartMenu = createdMenus.find((m) => m.id === "pisario-tpl:translate-smart-cz-en");
      assert.equal(smartMenu?.title, "Přeložit CZ ↔ EN (AI) [Alt+C+C]");

      // 3. PISARIO_TRIGGER_SHORTCUT pošle PISARIO_APPLY_RESULT se správným readonlyMode
      const triggerResp = await new Promise((resolve) => {
        listeners.onMessage(
          { type: "PISARIO_TRIGGER_SHORTCUT", templateId: "translate-smart-cz-en" },
          { id: extId, tab: { id: 7, url: "https://example.org/article" }, frameId: 0, url: "https://example.org/article" },
          resolve
        );
      });
      assert.equal(triggerResp.ok, true);
      await new Promise((r) => setTimeout(r, 60));

      const applyMsg = sentTabMessages.find((m) => m.message.type === "PISARIO_APPLY_RESULT");
      assert.ok(applyMsg, "Očekává se odeslání PISARIO_APPLY_RESULT");
      assert.equal(applyMsg.message.readonlyMode, "inline");
      assert.equal(applyMsg.message.result, "Ahoj světe");

      // 4. PISARIO_WIZARD_SANDBOX_RUN: fail-closed pro cizí stránku, limit 2000 znaků a úspěch pro options.html
      const callMessage = (msg, sender) =>
        new Promise((resolve) => {
          listeners.onMessage(msg, sender, resolve);
        });

      const denied = await callMessage(
        { type: "PISARIO_WIZARD_SANDBOX_RUN", templateId: "translate-smart-cz-en", text: "Hello" },
        { id: extId, url: "https://evil.example/page" }
      );
      assert.equal(denied.ok, false);

      const optionsSender = {
        id: extId,
        url: `chrome-extension://${extId}/src/options/options.html?wizard=1`
      };
      const tooLong = await callMessage(
        { type: "PISARIO_WIZARD_SANDBOX_RUN", templateId: "translate-smart-cz-en", text: "a".repeat(2001) },
        optionsSender
      );
      assert.equal(tooLong.ok, false);

      const sandboxOk = await callMessage(
        { type: "PISARIO_WIZARD_SANDBOX_RUN", templateId: "translate-smart-cz-en", text: "Hello world" },
        optionsSender
      );
      assert.equal(sandboxOk.ok, true);
      assert.equal(sandboxOk.result, "Ahoj světe");
      assert.equal(typeof sandboxOk.latencyMs, "number");

      // 5. Dvojitý stisk Alt+Q+Q přes chrome.commands.onCommand spustí šablonu s Alt+Q+Q místo výchozí
      const withAltQQ = cloneDefaultSettings();
      const altQQProfile = withAltQQ.profiles.find((p) => p.id === "openrouter-gemini-3-5-flash-lite");
      altQQProfile.apiKey = "sk-or-v1-ALTQQ-TEST";
      altQQProfile.enabled = true;
      withAltQQ.templates.find((t) => t.id === "translate-smart-cz-en").shortcut = "Alt+Q+Q";
      await mockLocal.set({ [STORAGE_KEY]: withAltQQ });
      await new Promise((r) => setTimeout(r, 40));

      sentTabMessages.length = 0;
      activeTabsMock = [{ id: 12, url: "https://example.org/doc" }];
      await listeners.onCommand("run-default-action");
      await new Promise((r) => setTimeout(r, 40));
      await listeners.onCommand("run-default-action");
      await new Promise((r) => setTimeout(r, 80));

      const altQQApply = sentTabMessages.find((m) => m.message.type === "PISARIO_APPLY_RESULT");
      assert.ok(altQQApply, "Dvojitý stisk Alt+Q+Q má spustit akci");
      assert.equal(altQQApply.message.templateId, "translate-smart-cz-en");

      // A na stránce options.html přepošle Alt+Q rekordéru zkratek (PISARIO_NATIVE_COMMAND_PRESSED)
      activeTabsMock = [{ id: 13, url: `chrome-extension://${extId}/src/options/options.html` }];
      await listeners.onCommand("run-default-action");
      assert.ok(
        sentRuntimeMessages.some((m) => m.type === "PISARIO_NATIVE_COMMAND_PRESSED" && m.shortcut === "Alt+Q"),
        "Alt+Q na stránce options.html se má přeposlat rekordéru zkratek"
      );
    } finally {
      globalThis.chrome = prevChrome;
      globalThis.fetch = prevFetch;
    }
  });
});
