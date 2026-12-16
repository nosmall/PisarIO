/**
 * Automatizované unit, bezpečnostní a živé Chrome CDP E2E testy
 * pro PísařIO v1.7.0 (Plovoucí výběrová pilulka, sanitizovaný pisario_pill_index,
 * režimy zobrazení, ochrana citlivých polí, WCAG AA kontrast a nastavení + Průvodce).
 *
 * Spuštění: node --test ./tests/v17-selection-pill.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SETTINGS,
  LIMITS,
  SELECTION_PILL_INDEX_STORAGE_KEY,
  SELECTION_PILL_MODES,
  SHORTCUT_INDEX_STORAGE_KEY,
  STORAGE_KEY,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  mergeImportedSettings,
  normalizeSettings,
  sanitizeSettingsForExport
} from "../pisario-extension/src/core/config-schema.js";
import {
  decodeSyncRecordsToSettings,
  encodeSettingsToSyncRecords,
  mergeSyncedSettingsWithLocalKeys,
  stripApiKeysForSync
} from "../pisario-extension/src/core/sync-codec.js";
import { buildSanitizedPillIndex } from "../pisario-extension/src/background-content-sync.js";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";
import {
  CONTRAST_HELPER_FN,
  cdpPointerUp,
  launchTestPageSession,
  startPageTestServer
} from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")
).version;
const CHROME_BINARY = findChromiumBinary();

const DEFAULT_MOCK_PILL_INDEX = Object.freeze({
  mode: "all",
  templates: [
    { id: "fix-grammar-cz", title: "Opravit češtinu a pravopis", shortcut: "Alt+Q", isDefault: true },
    { id: "translate-smart-cz-en", title: "Přeložit (CZ ↔ EN)", shortcut: "Alt+C+C", isDefault: false }
  ],
  domainBlacklist: [],
  pillHiddenDomains: []
});

async function cdpClick(session, x, y) {
  const pt = { x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 };
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...pt });
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pt });
}

async function waitForShadowElement(session, selector, timeoutMs = 1500) {
  return session.evalJson(`(async () => {
    const deadline = Date.now() + ${timeoutMs};
    while (Date.now() < deadline) {
      const el = globalThis.PisarContentBridge?.overlay?.shadow?.querySelector(${JSON.stringify(selector)});
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return {
            found: true,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
          };
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    return { found: false, rect: null };
  })()`);
}

async function clickShadowElement(session, selector, timeoutMs = 1500) {
  const state = await waitForShadowElement(session, selector, timeoutMs);
  assert.equal(state.found, true, `Element ${selector} nebyl nalezen v #pisario-root`);
  await cdpClick(session, state.rect.left + state.rect.width / 2, state.rect.top + state.rect.height / 2);
  return state.rect;
}

async function resetPageState(session, nextPillIndex = null) {
  await session.evalJson(`(async () => {
    window.getSelection()?.removeAllRanges();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.dispatchEvent(new Event("selectionchange"));
    if (${JSON.stringify(Boolean(nextPillIndex))}) {
      window.__PISARIO_TEST_BRIDGE__.setPillIndex(${JSON.stringify(nextPillIndex)});
    }
    window.__PISARIO_TEST_BRIDGE__.clearSent();
    await new Promise((r) => setTimeout(r, 30));
  })()`);
}

async function selectNodeRangeAndPointerUp(session, elId, start, end, { focusFirst = false } = {}) {
  const info = await session.evalJson(`(() => {
    const el = document.getElementById(${JSON.stringify(elId)});
    if (${Boolean(focusFirst)}) el.focus();
    const range = document.createRange();
    range.setStart(el.firstChild, ${start});
    range.setEnd(el.firstChild, ${end});
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const rect = rects[rects.length - 1] || range.getBoundingClientRect();
    return {
      selectedText: sel.toString(),
      selRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    };
  })()`);
  // Důvěryhodný (isTrusted) pointerup přes CDP, synthetic dispatchEvent pilulka ignoruje
  await cdpPointerUp(session.send, info.selRect.right, info.selRect.bottom);
  return info;
}

async function selectControlAndPointerUp(session, elId, start, end, { alsoKeyup = false } = {}) {
  const pt = await session.evalJson(`(() => {
    const el = document.getElementById(${JSON.stringify(elId)});
    el.focus();
    el.setSelectionRange(${start}, ${end});
    const r = el.getBoundingClientRect();
    return { x: r.left + 100, y: r.top + 18 };
  })()`);
  await cdpPointerUp(session.send, pt.x, pt.y);
  if (alsoKeyup) {
    // Shift keyup bez keyDown (keyDown by v poli nezměnil výběr, ale držíme původní sémantiku testu)
    await session.send("Input.dispatchKeyEvent", {
      type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16
    });
  }
}

async function isTriggerPresentAfterWait(session, waitMs = 260) {
  return session.evalJson(`(async () => {
    await new Promise((r) => setTimeout(r, ${waitMs}));
    const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
    return Boolean(shadow?.querySelector(".pisario-sel-trigger") || shadow?.querySelector(".pisario-sel-menu"));
  })()`);
}

describe("v1.7 defaults.js & config-schema.js – selectionPillMode a pillHiddenDomains", () => {
  it("exportuje výchozí hodnoty pilulky, režimy a klíč sanitizovaného indexu", () => {
    assert.equal(SELECTION_PILL_INDEX_STORAGE_KEY, "pisario_pill_index");
    assert.deepEqual(SELECTION_PILL_MODES, {
      ALL: "all",
      EDITABLE: "editable",
      READONLY: "readonly",
      OFF: "off"
    });
    assert.equal(DEFAULT_SETTINGS.selectionPillMode, "all");
    assert.deepEqual(DEFAULT_SETTINGS.pillHiddenDomains, []);
    assert.equal(LIMITS.MIN_PILL_SELECTION_CHARS, 2);
  });

  it("normalizeSettings() validuje selectionPillMode s fallbackem na all a normalizuje + deduplikuje pillHiddenDomains", () => {
    const base = cloneDefaultSettings();
    assert.equal(normalizeSettings({ ...base, selectionPillMode: " EDITABLE " }).selectionPillMode, "editable");
    assert.equal(normalizeSettings({ ...base, selectionPillMode: "readonly" }).selectionPillMode, "readonly");
    assert.equal(normalizeSettings({ ...base, selectionPillMode: "off" }).selectionPillMode, "off");
    assert.equal(normalizeSettings({ ...base, selectionPillMode: "neplatny" }).selectionPillMode, "all");
    assert.equal(normalizeSettings({ ...base, selectionPillMode: null }).selectionPillMode, "all");

    const normalized = normalizeSettings({
      ...base,
      pillHiddenDomains: [
        "https://Notion.so/page",
        "notion.so",
        "  *.Medium.COM/post ",
        "NOTION.SO",
        "neplatna domena s mezerami",
        "example.org"
      ]
    });
    assert.deepEqual(normalized.pillHiddenDomains, ["notion.so", "*.medium.com", "example.org"]);
    assert.deepEqual(normalizeSettings({ ...base, pillHiddenDomains: "not-array" }).pillHiddenDomains, []);
  });
});

describe("v1.7 config-schema.js & sync-codec.js – import/export a Chrome Sync bez úniku apiKey", () => {
  it("mergeImportedSettings() a sync-codec přenášejí selectionPillMode i pillHiddenDomains a nikdy neukládají apiKey", async () => {
    const source = cloneDefaultSettings();
    source.selectionPillMode = SELECTION_PILL_MODES.READONLY;
    source.pillHiddenDomains = ["https://Notion.so/page", "*.medium.com", "notion.so"];
    source.profiles[1].apiKey = "sk-or-v1-v17-sync-secret-never-leak";

    const exported = sanitizeSettingsForExport(source);
    assert.equal(exported.selectionPillMode, "readonly");
    assert.deepEqual(exported.pillHiddenDomains, ["notion.so", "*.medium.com"]);
    assert.equal(JSON.stringify(exported).includes("v17-sync-secret-never-leak"), false);

    const localTarget = cloneDefaultSettings();
    localTarget.profiles[1].apiKey = "sk-or-v1-local-preserved-key";

    const mergedImport = mergeImportedSettings(exported, localTarget, { preserveExistingKeys: true });
    assert.equal(mergedImport.selectionPillMode, "readonly");
    assert.deepEqual(mergedImport.pillHiddenDomains, ["notion.so", "*.medium.com"]);
    assert.equal(mergedImport.profiles[1].apiKey, "sk-or-v1-local-preserved-key");

    // Částečný import s pillHiddenDomains i zpětná kompatibilita pro legacy import bez v1.7 polí
    const partial = mergeImportedSettings(
      { selectionPillMode: "editable", pillHiddenDomains: ["https://Docs.Example.org/a"] },
      localTarget,
      { preserveExistingKeys: true }
    );
    assert.equal(partial.selectionPillMode, "editable");
    assert.deepEqual(partial.pillHiddenDomains, ["docs.example.org"]);

    const legacy = mergeImportedSettings(
      { templates: [{ id: "fix-grammar-cz", title: "Starší", instruction: "Oprav." }] },
      source,
      { preserveExistingKeys: true }
    );
    assert.equal(legacy.selectionPillMode, "readonly");
    assert.deepEqual(legacy.pillHiddenDomains, ["notion.so", "*.medium.com"]);

    // Chrome Sync round-trip
    const stripped = stripApiKeysForSync(source);
    assert.equal(stripped.selectionPillMode, "readonly");
    assert.deepEqual(stripped.pillHiddenDomains, ["notion.so", "*.medium.com"]);
    assert.equal(JSON.stringify(stripped).includes("apiKey"), false);
    assert.equal(JSON.stringify(stripped).includes("v17-sync-secret-never-leak"), false);

    const encoded = await encodeSettingsToSyncRecords(source, { deviceId: "dev-v17" });
    assert.equal(JSON.stringify(encoded.records).includes("v17-sync-secret-never-leak"), false);

    const decoded = await decodeSyncRecordsToSettings(encoded.records);
    assert.equal(decoded.status, "ok");
    const synced = mergeSyncedSettingsWithLocalKeys(decoded.settings, localTarget);
    assert.equal(synced.selectionPillMode, "readonly");
    assert.deepEqual(synced.pillHiddenDomains, ["notion.so", "*.medium.com"]);
    assert.equal(synced.profiles[1].apiKey, "sk-or-v1-local-preserved-key");
  });
});

describe("v1.7 background-content-sync.js – buildSanitizedPillIndex()", () => {
  it("generuje přesný sanitizovaný index aktivních šablon, výchozí zkratky a domén bez apiKey a profiles", () => {
    const settings = cloneDefaultSettings();
    settings.selectionPillMode = SELECTION_PILL_MODES.EDITABLE;
    settings.defaultTemplateId = "writing-assistant";
    settings.profiles[1].apiKey = "sk-or-v1-PILL-INDEX-SECRET-MUST-NOT-LEAK";
    settings.domainBlacklist = ["vault.bitwarden.com", "bank.example"];
    settings.pillHiddenDomains = ["notion.so", "*.medium.com"];
    settings.templates.find((t) => t.id === "translate-smart-cz-en").shortcut = "Alt+C+C";
    settings.templates.find((t) => t.id === "shorten-clear").enabled = false;

    const index = buildSanitizedPillIndex(settings);
    assert.deepEqual(Object.keys(index).sort(), [
      "domainBlacklist",
      "mode",
      "pillHiddenDomains",
      "templates"
    ]);
    assert.equal(index.mode, "editable");
    assert.deepEqual(index.domainBlacklist, ["vault.bitwarden.com", "bank.example"]);
    assert.deepEqual(index.pillHiddenDomains, ["notion.so", "*.medium.com"]);
    assert.equal(index.templates.length, 3);
    assert.equal(index.templates.some((t) => t.id === "shorten-clear"), false);
    assert.equal(index.templates.some((t) => t.id === "format-structured"), false);

    assert.deepEqual(index.templates.find((t) => t.id === "writing-assistant"), {
      id: "writing-assistant",
      title: "Psaní – úprava a doplnění",
      shortcut: "Alt+Q",
      isDefault: true
    });
    assert.deepEqual(index.templates.find((t) => t.id === "translate-smart-cz-en"), {
      id: "translate-smart-cz-en",
      title: "Přeložit CZ ↔ EN (AI)",
      shortcut: "Alt+C+C",
      isDefault: false
    });

    const customNative = buildSanitizedPillIndex(settings, "Alt+Shift+Q");
    assert.equal(customNative.templates.find((t) => t.id === "writing-assistant")?.shortcut, "Alt+Shift+Q");

    const serialized = JSON.stringify(index);
    assert.equal(serialized.includes("apiKey"), false);
    assert.equal(serialized.includes("profiles"), false);
    assert.equal(serialized.includes("PILL-INDEX-SECRET-MUST-NOT-LEAK"), false);
  });
});

describe(
  "PísařIO v1.7 • Živé Chrome CDP E2E testy plovoucí výběrové pilulky na testovací HTML stránce",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let server;
    let pageSession;

    before(async () => {
      server = await startPageTestServer(EXT_ROOT);
      pageSession = await launchTestPageSession(CHROME_BINARY, `${server.origin}/__test__/page.html`);
    });

    after(async () => {
      if (pageSession) await pageSession.close();
      if (server) await server.close();
    });

    it("zobrazí SVG trigger pod výběrem v #demo-p1, klik zachová výběr a otevře menu, klik na šablonu odešle PISARIO_TRIGGER_SHORTCUT a zachová kontext", async () => {
      await resetPageState(pageSession, DEFAULT_MOCK_PILL_INDEX);
      const selInfo = await selectNodeRangeAndPointerUp(pageSession, "demo-p1", 0, 29);

      const triggerState = await waitForShadowElement(pageSession, ".pisario-sel-trigger");
      assert.equal(triggerState.found, true, "Po označení textu v #demo-p1 se má zobrazit .pisario-sel-trigger");

      const triggerAudit = await pageSession.evalJson(`(() => {
        const btn = globalThis.PisarContentBridge?.overlay?.shadow?.querySelector(".pisario-sel-trigger");
        const svg = btn?.querySelector("svg");
        return {
          hasSvg: Boolean(svg),
          svgShapeCount: svg ? svg.querySelectorAll("path, rect, circle, ellipse, polygon, line").length : 0,
          imgCount: btn ? btn.querySelectorAll("img").length : 0
        };
      })()`);

      assert.equal(triggerAudit.hasSvg, true);
      assert.ok(triggerAudit.svgShapeCount > 0);
      assert.equal(triggerAudit.imgCount, 0);
      assert.ok(
        triggerState.rect.top >= selInfo.selRect.bottom - 2,
        `Trigger má být pod výběrem: trigger.top=${triggerState.rect.top}, sel.bottom=${selInfo.selRect.bottom}`
      );

      // Reálný CDP klik (pointerdown + mousedown + click) na trigger zachová výběr
      await cdpClick(
        pageSession,
        triggerState.rect.left + triggerState.rect.width / 2,
        triggerState.rect.top + triggerState.rect.height / 2
      );
      assert.equal((await waitForShadowElement(pageSession, ".pisario-sel-menu", 1000)).found, true);

      const menuAudit = await pageSession.evalJson(`(() => {
        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        return {
          selectionAfterClick: window.getSelection()?.toString() || "",
          items: [...(shadow?.querySelectorAll(".pisario-sel-item") || [])].map((el) => ({
            templateId: el.dataset.templateId || "",
            hasStar: (el.textContent || "").includes("★"),
            kbd: el.querySelector(".pisario-sel-kbd, kbd")?.textContent?.trim() || ""
          }))
        };
      })()`);

      assert.equal(menuAudit.selectionAfterClick, selInfo.selectedText);
      assert.equal(menuAudit.items.length, 2);
      assert.equal(menuAudit.items[0].templateId, "fix-grammar-cz");
      assert.equal(menuAudit.items[0].hasStar, true);
      assert.equal(menuAudit.items[0].kbd, "Alt+Q");
      assert.equal(menuAudit.items[1].templateId, "translate-smart-cz-en");
      assert.equal(menuAudit.items[1].kbd, "Alt+C+C");

      await pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.clearSent()`);
      await clickShadowElement(pageSession, '.pisario-sel-item[data-template-id="translate-smart-cz-en"]');

      const afterItem = await pageSession.evalJson(`(async () => {
        await new Promise((r) => setTimeout(r, 40));
        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        const extracted = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: "req-pill-p1",
          templateId: "translate-smart-cz-en",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        return {
          sentMessages: window.__PISARIO_TEST_BRIDGE__.sentMessages,
          pillHidden: !shadow?.querySelector(".pisario-sel-trigger") && !shadow?.querySelector(".pisario-sel-menu"),
          extracted
        };
      })()`);

      assert.ok(
        afterItem.sentMessages.some(
          (m) => m.type === "PISARIO_TRIGGER_SHORTCUT" && m.templateId === "translate-smart-cz-en"
        )
      );
      assert.equal(afterItem.pillHidden, true);
      assert.equal(afterItem.extracted?.ok, true);
      assert.equal(afterItem.extracted?.text, selInfo.selectedText);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("funguje v <textarea> i contenteditable (se zachováním výběru a fokusu), ale NIKDY se nezobrazí v type=password", async () => {
      await resetPageState(pageSession, DEFAULT_MOCK_PILL_INDEX);

      // 1. <textarea id="demo-textarea">
      await selectControlAndPointerUp(pageSession, "demo-textarea", 8, 22);
      await clickShadowElement(pageSession, ".pisario-sel-trigger");
      assert.equal((await waitForShadowElement(pageSession, ".pisario-sel-menu", 1000)).found, true);

      const taState = await pageSession.evalJson(`(() => {
        const ta = document.getElementById("demo-textarea");
        return { activeId: document.activeElement?.id || "", start: ta.selectionStart, end: ta.selectionEnd };
      })()`);
      assert.equal(taState.activeId, "demo-textarea");
      assert.equal(taState.start, 8);
      assert.equal(taState.end, 22);

      await clickShadowElement(pageSession, '.pisario-sel-item[data-template-id="fix-grammar-cz"]');
      const taExtracted = await pageSession.evalJson(`(async () => {
        await new Promise((r) => setTimeout(r, 40));
        return window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: "req-pill-ta",
          templateId: "fix-grammar-cz",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
      })()`);
      assert.equal(taExtracted?.ok, true);
      assert.equal(taExtracted?.text, "testovaci veta");

      // 2. <div id="demo-ce" contenteditable="true">
      await resetPageState(pageSession);
      await selectNodeRangeAndPointerUp(pageSession, "demo-ce", 0, 16, { focusFirst: true });
      assert.equal((await waitForShadowElement(pageSession, ".pisario-sel-trigger")).found, true);

      // 3. <input id="demo-password" type="password">
      await resetPageState(pageSession);
      await selectControlAndPointerUp(pageSession, "demo-password", 0, 8, { alsoKeyup: true });
      assert.equal(await isTriggerPresentAfterWait(pageSession), false, "V type=password se pilulka nesmí zobrazit");
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("respektuje režimy editable, readonly a off i domainBlacklist", async () => {
      // Režim "editable": v #demo-p1 NE, v #demo-textarea ANO
      await resetPageState(pageSession, { ...DEFAULT_MOCK_PILL_INDEX, mode: "editable" });
      await selectNodeRangeAndPointerUp(pageSession, "demo-p1", 11, 35);
      assert.equal(await isTriggerPresentAfterWait(pageSession), false);
      await selectControlAndPointerUp(pageSession, "demo-textarea", 8, 22);
      assert.equal((await waitForShadowElement(pageSession, ".pisario-sel-trigger")).found, true);

      // Režim "readonly": v #demo-textarea NE, v #demo-p1 ANO
      await resetPageState(pageSession, { ...DEFAULT_MOCK_PILL_INDEX, mode: "readonly" });
      await selectControlAndPointerUp(pageSession, "demo-textarea", 8, 22);
      assert.equal(await isTriggerPresentAfterWait(pageSession), false);
      await resetPageState(pageSession);
      await selectNodeRangeAndPointerUp(pageSession, "demo-p1", 11, 35);
      assert.equal((await waitForShadowElement(pageSession, ".pisario-sel-trigger")).found, true);

      // Režim "off": nikde
      await resetPageState(pageSession, { ...DEFAULT_MOCK_PILL_INDEX, mode: "off" });
      await selectNodeRangeAndPointerUp(pageSession, "demo-p1", 11, 35);
      assert.equal(await isTriggerPresentAfterWait(pageSession), false);
      await resetPageState(pageSession);
      await selectControlAndPointerUp(pageSession, "demo-textarea", 8, 22);
      assert.equal(await isTriggerPresentAfterWait(pageSession), false);

      // Doména na blacklistu
      await resetPageState(pageSession, { ...DEFAULT_MOCK_PILL_INDEX, mode: "all", domainBlacklist: ["127.0.0.1"] });
      await selectNodeRangeAndPointerUp(pageSession, "demo-p1", 11, 35);
      assert.equal(await isTriggerPresentAfterWait(pageSession), false);

      await resetPageState(pageSession, DEFAULT_MOCK_PILL_INDEX);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("ověřuje WCAG AA kontrast (>= 4.5) ve světlém i tmavém režimu, zavření přes Escape bez zrušení výběru a tlačítka v patičce", async () => {
      await resetPageState(pageSession, DEFAULT_MOCK_PILL_INDEX);

      const openMenu = async (elId, start, end) => {
        const info = await selectNodeRangeAndPointerUp(pageSession, elId, start, end);
        await clickShadowElement(pageSession, ".pisario-sel-trigger");
        assert.equal((await waitForShadowElement(pageSession, ".pisario-sel-menu", 1000)).found, true);
        return info.selectedText;
      };

      // 1. Kontrast >= 4.5 ve světlém i tmavém režimu
      const selectedForEsc = await openMenu("demo-p1", 0, 29);
      for (const theme of ["light", "dark"]) {
        await pageSession.setColorScheme(theme);
        const ratios = await pageSession.evalJson(`(async () => {
          await new Promise((r) => setTimeout(r, 30));
          ${CONTRAST_HELPER_FN}
          const shadow = globalThis.PisarContentBridge.overlay.shadow;
          return {
            menu: contrastRatio(shadow.querySelector(".pisario-sel-menu")),
            items: [...shadow.querySelectorAll(".pisario-sel-item")].map((el) => contrastRatio(el)),
            titles: [...shadow.querySelectorAll(".pisario-sel-title")].map((el) => contrastRatio(el)),
            kbds: [...shadow.querySelectorAll(".pisario-sel-kbd")].map((el) => contrastRatio(el)),
            muteBtn: contrastRatio(shadow.querySelector(".pisario-sel-mute-btn"))
          };
        })()`);

        assert.ok(ratios.menu >= 4.5, `Nízký kontrast .pisario-sel-menu (${theme}): ${ratios.menu}`);
        for (const r of [...ratios.items, ...ratios.titles, ...ratios.kbds]) {
          assert.ok(r >= 4.5, `Nízký kontrast položky pilulky (${theme}): ${r}`);
        }
        assert.ok(ratios.muteBtn >= 4.5, `Nízký kontrast .pisario-sel-mute-btn (${theme}): ${ratios.muteBtn}`);
      }
      await pageSession.setColorScheme("light");

      // 2. Escape zavře pilulku bez vymazání výběru
      const escKey = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
      await pageSession.send("Input.dispatchKeyEvent", { type: "keyDown", ...escKey });
      await pageSession.send("Input.dispatchKeyEvent", { type: "keyUp", ...escKey });
      const afterEsc = await pageSession.evalJson(`(async () => {
        await new Promise((r) => setTimeout(r, 40));
        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        return {
          closed: !shadow?.querySelector(".pisario-sel-trigger") && !shadow?.querySelector(".pisario-sel-menu"),
          selection: window.getSelection()?.toString() || ""
        };
      })()`);
      assert.equal(afterEsc.closed, true);
      assert.equal(afterEsc.selection, selectedForEsc);

      // 3. .pisario-sel-settings-btn -> PISARIO_OPEN_OPTIONS
      await resetPageState(pageSession);
      await openMenu("demo-p2", 0, 15);
      await pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.clearSent()`);
      await clickShadowElement(pageSession, ".pisario-sel-settings-btn");
      const afterSettings = await pageSession.evalJson(`(async () => {
        await new Promise((r) => setTimeout(r, 40));
        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        return {
          sent: window.__PISARIO_TEST_BRIDGE__.sentMessages,
          closed: !shadow?.querySelector(".pisario-sel-menu") && !shadow?.querySelector(".pisario-sel-trigger")
        };
      })()`);
      assert.ok(afterSettings.sent.some((m) => m.type === "PISARIO_OPEN_OPTIONS"));
      assert.equal(afterSettings.closed, true);

      // 4. .pisario-sel-mute-btn -> PISARIO_MUTE_PILL_DOMAIN + skrytí + toast
      await resetPageState(pageSession);
      await openMenu("demo-p1", 0, 29);
      await pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.clearSent()`);
      await clickShadowElement(pageSession, ".pisario-sel-mute-btn");
      assert.equal((await waitForShadowElement(pageSession, ".pisario-toast", 1000)).found, true);

      const afterMute = await pageSession.evalJson(`(() => {
        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        return {
          sent: window.__PISARIO_TEST_BRIDGE__.sentMessages,
          closed: !shadow?.querySelector(".pisario-sel-menu") && !shadow?.querySelector(".pisario-sel-trigger"),
          toastText: shadow?.querySelector(".pisario-toast")?.textContent || ""
        };
      })()`);
      assert.ok(afterMute.sent.some((m) => m.type === "PISARIO_MUTE_PILL_DOMAIN"));
      assert.equal(afterMute.closed, true);
      assert.match(afterMute.toastText, /127\.0\.0\.1|skryta/i);

      await resetPageState(pageSession, DEFAULT_MOCK_PILL_INDEX);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
  }
);

describe(
  "PísařIO v1.7 • Živý E2E CDP test Nastavení, Soukromí a Průvodce (krok 4/5) v reálném MV3 rozšíření",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });

    after(async () => {
      if (extSession) await extSession.close();
    });

    it("propíše #global-selection-pill-mode a #pill-hidden-domains-textarea do sanitizovaného pisario_pill_index bez úniku apiKey a udrží nulový přetek (1280px i 390px, light + dark) včetně kroku 4/5 Průvodce", async () => {
      const optionsResult = await extSession.evalJson(`(async () => {
        const waitForPillIndex = async (predicate, timeoutMs = 4000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const bag = await chrome.storage.local.get(${JSON.stringify(SELECTION_PILL_INDEX_STORAGE_KEY)});
            const idx = bag[${JSON.stringify(SELECTION_PILL_INDEX_STORAGE_KEY)}];
            if (idx && predicate(idx)) return idx;
            await new Promise((r) => setTimeout(r, 35));
          }
          throw new Error("Timeout při čekání na aktualizaci pisario_pill_index.");
        };

        const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        const s = bag[${JSON.stringify(STORAGE_KEY)}];
        s.profiles[1].apiKey = "sk-or-v1-v17-options-secret-never-leak";
        await chrome.storage.local.set({ [${JSON.stringify(STORAGE_KEY)}]: s });

        const versionBadge = document.getElementById("app-version-badge")?.textContent?.trim();
        const aboutVersion = document.getElementById("about-version")?.textContent?.trim();

        document.querySelector('.tab-btn[data-tab="templates"]').click();
        await new Promise((r) => setTimeout(r, 40));
        const modeSelect = document.getElementById("global-selection-pill-mode");
        const initialMode = modeSelect?.value || "";
        modeSelect.value = "editable";
        modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
        const indexAfterMode = await waitForPillIndex((idx) => idx.mode === "editable");

        document.querySelector('.tab-btn[data-tab="privacy"]').click();
        await new Promise((r) => setTimeout(r, 40));
        const hiddenTextarea = document.getElementById("pill-hidden-domains-textarea");
        hiddenTextarea.value = "https://Notion.so/workspace\\n*.Medium.com\\nnotion.so";
        document.getElementById("pill-hidden-domains-form").requestSubmit();

        const indexAfterDomains = await waitForPillIndex(
          (idx) =>
            idx.mode === "editable" &&
            Array.isArray(idx.pillHiddenDomains) &&
            idx.pillHiddenDomains.includes("notion.so") &&
            idx.pillHiddenDomains.includes("*.medium.com")
        );
        const shortcutsBag = await chrome.storage.local.get(${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)});

        return {
          versionBadge,
          aboutVersion,
          initialMode,
          indexAfterMode,
          indexAfterDomains,
          indexRaw: JSON.stringify(indexAfterDomains),
          shortcutsKeys: Object.keys(shortcutsBag[${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)}] || {}).sort()
        };
      })()`);

      assert.equal(optionsResult.versionBadge, `v${MANIFEST_VERSION}`);
      assert.equal(optionsResult.aboutVersion, `v${MANIFEST_VERSION}`);
      assert.equal(optionsResult.initialMode, "all");
      assert.equal(optionsResult.indexAfterMode.mode, "editable");
      assert.deepEqual(optionsResult.indexAfterDomains.pillHiddenDomains, ["notion.so", "*.medium.com"]);
      assert.ok(optionsResult.indexAfterDomains.templates.some((t) => t.isDefault === true));
      assert.equal(optionsResult.indexRaw.includes("sk-or-v1-v17-options-secret-never-leak"), false);
      assert.equal(optionsResult.indexRaw.includes("apiKey"), false);
      assert.equal(optionsResult.indexRaw.includes("profiles"), false);
      assert.deepEqual(optionsResult.shortcutsKeys, ["domainBlacklist", "shortcuts"]);

      // Nulový vodorovný přetek v Nastavení (1280px i 390px, light + dark)
      const checkOverflowMatrix = async (label, probeExpr) => {
        for (const theme of ["light", "dark"]) {
          for (const width of [1280, 390]) {
            await extSession.setViewportAndTheme({ width, height: 900, colorScheme: theme });
            const res = await extSession.evalJson(probeExpr);
            for (const [key, val] of Object.entries(res)) {
              const limit = key === "dialog" || key === "body" ? 1 : 0;
              assert.ok(val <= limit, `Přetek ${label}/${key} (${theme}, ${width}px): +${val}px`);
            }
          }
        }
      };

      await checkOverflowMatrix(
        "Nastavení",
        `(async () => {
          const out = {};
          for (const tab of ["templates", "privacy"]) {
            document.querySelector(\`.tab-btn[data-tab="\${tab}"]\`).click();
            await new Promise((r) => setTimeout(r, 30));
            out[tab] = document.documentElement.scrollWidth - window.innerWidth;
          }
          return out;
        })()`
      );

      // Průvodce nastavením: krok 3 (Šablony), krok 4 (Souhrn), krok 5 (Sync & Záloha) + nulový přetek
      await extSession.setViewportAndTheme({ width: 1280, height: 900, colorScheme: "light" });
      const step3Initial = await extSession.evalJson(`(async () => {
        document.getElementById("btn-open-wizard").click();
        await new Promise((r) => setTimeout(r, 60));
        document.querySelector('.wizard-step-item[data-step="3"] .wizard-step-btn').click();
        await new Promise((r) => setTimeout(r, 50));
        const sel = document.getElementById("wizard-selection-pill-mode");
        const initial = sel?.value || "";
        sel.value = "readonly";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return initial;
      })()`);
      assert.equal(step3Initial, "editable");

      const wizProbe = `(() => {
        const dialog = document.querySelector(".wizard-dialog");
        const body = document.querySelector(".wizard-body");
        return { doc: document.documentElement.scrollWidth - window.innerWidth, dialog: dialog ? dialog.scrollWidth - dialog.clientWidth : -1, body: body ? body.scrollWidth - body.clientWidth : -1 };
      })()`;
      await checkOverflowMatrix("Průvodce krok 3", wizProbe);

      await extSession.setViewportAndTheme({ width: 1280, height: 900, colorScheme: "light" });
      const step4Text = await extSession.evalJson(`(async () => {
        document.getElementById("wizard-btn-next").click();
        await new Promise((r) => setTimeout(r, 120));
        return document.querySelector(".wizard-summary-grid")?.textContent || "";
      })()`);
      assert.match(step4Text, /Plovoucí ikona/);
      assert.match(step4Text, /statický text/i);
      await checkOverflowMatrix("Průvodce krok 4", wizProbe);

      await extSession.setViewportAndTheme({ width: 1280, height: 900, colorScheme: "light" });
      const step5Check = await extSession.evalJson(`(async () => {
        document.getElementById("wizard-btn-next").click();
        await new Promise((r) => setTimeout(r, 100));
        return {
          title: document.getElementById("wizard-title")?.textContent || "",
          hasSyncToggle: Boolean(document.getElementById("wizard-sync-toggle")),
          hasVaultPass: Boolean(document.getElementById("wizard-vault-pass")),
          hasExportPass: Boolean(document.getElementById("wizard-export-pass")),
          hasFinishBtn: Boolean(document.getElementById("wizard-btn-finish"))
        };
      })()`);
      assert.match(step5Check.title, /Krok 5 z 5.*Sync & Záloha/);
      assert.equal(step5Check.hasSyncToggle && step5Check.hasVaultPass && step5Check.hasExportPass && step5Check.hasFinishBtn, true);
      await checkOverflowMatrix("Průvodce krok 5", wizProbe);

      const finalPill = await extSession.evalJson(`(async () => {
        document.getElementById("wizard-btn-finish").click();
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const bag = await chrome.storage.local.get(${JSON.stringify(SELECTION_PILL_INDEX_STORAGE_KEY)});
          const idx = bag[${JSON.stringify(SELECTION_PILL_INDEX_STORAGE_KEY)}];
          if (idx?.mode === "readonly") return { mode: idx.mode, raw: JSON.stringify(idx) };
          await new Promise((r) => setTimeout(r, 35));
        }
        return { mode: "", raw: "" };
      })()`);

      assert.equal(finalPill.mode, "readonly");
      assert.equal(finalPill.raw.includes("sk-or-v1-v17-options-secret-never-leak"), false);
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);
