/**
 * Živé CDP testy zabezpečení stránky Nastavení (options.html) v headless Chromiu/Edge:
 * - M7: API klíč se při změně originu Base URL (preset i ruční změna) vyčistí a zobrazí se
 *   inline upozornění; přepnutí v rámci stejného originu (OpenRouter -> OpenRouter) klíč zachová.
 * - H3: rekordér zkratek přijímá PISARIO_NATIVE_COMMAND_PRESSED jen od vlastního Service Workeru
 *   (sender.id === chrome.runtime.id a bez sender.tab).
 * - F2 (H4, L4): 3-way merge při souběhu SW + Nastavení, fronta dvou rychlých změn,
 *   debounce opakovaných sync pushů na 1 odeslání a okamžitý flush při pagehide.
 *
 * Spuštění: node --test ./tests/options-hardening.test.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  PROFILE_PRESETS,
  STORAGE_KEY,
  SYNC_KEYS,
  SYNC_PUSH_DEBOUNCE_MS
} from "../pisario-extension/src/core/defaults.js";
import {
  findChromiumBinary,
  launchOptionsBrowserSession,
  startStaticExtensionServer
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const CHROME_BINARY = findChromiumBinary();
const KEY_REMOVED_MSG = "Klíč byl odebrán, protože se změnil server. Vlož klíč pro nový server.";
const TEST_KEY = "sk-or-v1-test-hardening-0000";

describe(
  "options.html – hardening (M7 klíč, H3 rekordér, F2 3-way merge, fronta zápisů a sync debounce)",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge pro živý DOM test." },
  () => {
    let server;
    let session;

    before(async () => {
      server = await startStaticExtensionServer(EXT_ROOT);
      session = await launchOptionsBrowserSession(
        CHROME_BINARY,
        `${server.origin}/src/options/options.html`
      );
    });

    after(async () => {
      if (session) await session.close();
      if (server) await server.close();
    });

    // Otevře v editoru první profil seznamu a vloží API klíč jako uživatel (input event).
    const prepareEditorWithKeyExpr = (presetKey) => `(() => {
      document.querySelector('.tab-btn[data-tab="profiles"]').click();
      document.querySelector('#profiles-list .list-item .btn-secondary').click();
      const preset = document.querySelector('[data-preset="${presetKey}"]');
      preset.click();
      const key = document.getElementById("profile-api-key");
      key.value = ${JSON.stringify(TEST_KEY)};
      key.dispatchEvent(new Event("input", { bubbles: true }));
      return { baseUrl: document.getElementById("profile-base-url").value, key: key.value };
    })()`;

    const readStateExpr = `(() => {
      const alertEl = document.getElementById("profile-key-alert");
      return {
        baseUrl: document.getElementById("profile-base-url").value,
        key: document.getElementById("profile-api-key").value,
        alertHidden: alertEl ? alertEl.hidden : null,
        alertText: alertEl ? alertEl.textContent : null
      };
    })()`;

    it("preset OpenRouter -> OpenRouter klíč zachová, OpenRouter -> Ollama klíč vyčistí a zobrazí hlášku", async () => {
      const prepared = await session.evalJson(prepareEditorWithKeyExpr("openrouter"));
      assert.equal(prepared.baseUrl, PROFILE_PRESETS.openrouter.baseUrl);
      assert.equal(prepared.key, TEST_KEY);

      await session.evalJson(`document.querySelector('[data-preset="openrouter"]').click()`);
      const same = await session.evalJson(readStateExpr);
      assert.equal(same.key, TEST_KEY, "Stejný origin (OpenRouter -> OpenRouter) musí klíč zachovat");
      assert.equal(same.alertHidden, true, "Při stejném originu se upozornění nezobrazuje");

      await session.evalJson(`document.querySelector('[data-preset="ollama"]').click()`);
      const changed = await session.evalJson(readStateExpr);
      assert.equal(changed.baseUrl, PROFILE_PRESETS.ollama.baseUrl);
      assert.equal(changed.key, "", "Změna originu (OpenRouter -> Ollama) musí klíč vyčistit");
      assert.equal(changed.alertHidden, false, "Upozornění o odebrání klíče musí být viditelné");
      assert.equal(changed.alertText, KEY_REMOVED_MSG);

      // Nový klíč pro nový server upozornění skryje
      await session.evalJson(`(() => {
        const key = document.getElementById("profile-api-key");
        key.value = "local-key";
        key.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      const retyped = await session.evalJson(readStateExpr);
      assert.equal(retyped.alertHidden, true);
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("ruční změna Base URL (change) na jiný origin klíč vyčistí, změna cesty na stejném originu jej zachová", async () => {
      await session.evalJson(prepareEditorWithKeyExpr("openrouter"));
      const setUrlExpr = (url) => `(() => {
        const input = document.getElementById("profile-base-url");
        input.value = ${JSON.stringify(url)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      })()`;

      const sameOriginUrl = new URL("/api/v2", PROFILE_PRESETS.openrouter.baseUrl).href;
      await session.evalJson(setUrlExpr(sameOriginUrl));
      const same = await session.evalJson(readStateExpr);
      assert.equal(same.key, TEST_KEY, "Změna cesty na stejném originu nesmí klíč odebrat");
      assert.equal(same.alertHidden, true);

      await session.evalJson(setUrlExpr(PROFILE_PRESETS.lmstudio.baseUrl));
      const changed = await session.evalJson(readStateExpr);
      assert.equal(changed.key, "", "Ruční změna originu musí klíč vyčistit");
      assert.equal(changed.alertHidden, false);
      assert.equal(changed.alertText, KEY_REMOVED_MSG);

      // Otevření profilu v editoru upozornění resetuje
      await session.evalJson(`document.querySelector('#profiles-list .list-item .btn-secondary').click()`);
      const reopened = await session.evalJson(readStateExpr);
      assert.equal(reopened.alertHidden, true);
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("klíč zadaný při prázdné/neplatné Base URL převezme první platný origin bez mazání, další změna originu jej vyčistí", async () => {
      const setUrlExpr = (url) => `(() => {
        const input = document.getElementById("profile-base-url");
        input.value = ${JSON.stringify(url)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      })()`;
      const typeKeyExpr = `(() => {
        const key = document.getElementById("profile-api-key");
        key.value = ${JSON.stringify(TEST_KEY)};
        key.dispatchEvent(new Event("input", { bubbles: true }));
      })()`;

      for (const emptyOrInvalid of ["", "neplatna-adresa"]) {
        await session.evalJson(`(() => {
          document.querySelector('.tab-btn[data-tab="profiles"]').click();
          document.querySelector('#profiles-list .list-item .btn-secondary').click();
        })()`);
        await session.evalJson(setUrlExpr(emptyOrInvalid));
        await session.evalJson(typeKeyExpr);

        await session.evalJson(setUrlExpr(PROFILE_PRESETS.lmstudio.baseUrl));
        const adopted = await session.evalJson(readStateExpr);
        assert.equal(adopted.key, TEST_KEY, `Klíč zadaný při URL "${emptyOrInvalid}" se nesmí smazat při prvním platném originu`);
        assert.equal(adopted.alertHidden, true);

        await session.evalJson(`document.querySelector('[data-preset="openrouter"]').click()`);
        const changed = await session.evalJson(readStateExpr);
        assert.equal(changed.key, "", "Po převzetí originu musí další změna originu klíč vyčistit");
        assert.equal(changed.alertText, KEY_REMOVED_MSG);
      }
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("rekordér zkratek ignoruje PISARIO_NATIVE_COMMAND_PRESSED od cizího rozšíření a z tabu", async () => {
      const result = await session.evalJson(`(async () => {
        const { createShortcutRecorder } = await import("./shortcut-recorder.js");
        const runtime = window.chrome.runtime;
        const originalId = runtime.id;
        const originalOnMessage = runtime.onMessage;
        let listener = null;
        runtime.id = "pisario-test-id";
        runtime.onMessage = {
          addListener(fn) { listener = fn; },
          removeListener(fn) { if (listener === fn) listener = null; }
        };
        const inputEl = document.createElement("input");
        const recordBtn = document.createElement("button");
        document.body.append(inputEl, recordBtn);
        try {
          const recorder = createShortcutRecorder({
            inputEl, recordBtn, getTemplates: () => [], getCandidateId: () => ""
          });
          recorder.start();
          const msg = { type: "PISARIO_NATIVE_COMMAND_PRESSED", shortcut: "Alt+W" };
          listener(msg, { id: "foreign-extension-id" });
          const afterForeign = inputEl.value;
          listener(msg, { id: "pisario-test-id", tab: { id: 7 } });
          const afterTab = inputEl.value;
          listener(msg, { id: "pisario-test-id" });
          const afterTrusted = inputEl.value;
          recorder.stop();
          return { hadListener: true, afterForeign, afterTab, afterTrusted };
        } finally {
          runtime.id = originalId;
          runtime.onMessage = originalOnMessage;
          inputEl.remove();
          recordBtn.remove();
        }
      })()`);
      assert.equal(result.afterForeign, "", "Zpráva od cizího rozšíření musí být ignorována");
      assert.equal(result.afterTab, "", "Zpráva ze sender.tab (content script) musí být ignorována");
      assert.equal(result.afterTrusted, "Alt+W", "Zpráva od vlastního Service Workeru se zpracuje");
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("F2.2: souběžný zápis pillHiddenDomains (SW) + uložení šablony v Nastavení zachová obě změny", async () => {
      const result = await session.evalJson(`(async () => {
        const { updateSettings } = await import("../storage.js");
        const storageKey = ${JSON.stringify(STORAGE_KEY)};
        const waitFor = async (fn, timeoutMs = 4000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const val = await fn();
            if (val) return val;
            await new Promise((r) => setTimeout(r, 20));
          }
          throw new Error("Timeout při čekání na podmínku v testu F2.2 (souběh).");
        };

        document.querySelector('.tab-btn[data-tab="templates"]').click();
        document.querySelector('#templates-list .list-item .btn-secondary').click();
        const titleInput = document.getElementById("template-title");
        const renamed = "Šablona F2 souběh";
        titleInput.value = renamed;
        titleInput.dispatchEvent(new Event("input", { bubbles: true }));

        // Spustíme souběžně zápis SW pod SETTINGS_IO_LOCK a uložení formuláře v Nastavení
        const swDomain = "muted-by-sw.example";
        const swWrite = updateSettings((s) => ({
          ...s,
          pillHiddenDomains: [...(s.pillHiddenDomains || []), swDomain]
        }));
        document.getElementById("template-form").requestSubmit();
        await swWrite;

        const stored = await waitFor(async () => {
          const bag = await chrome.storage.local.get(storageKey);
          const cfg = bag[storageKey];
          return cfg?.templates?.some((t) => t.title === renamed) ? cfg : null;
        });

        await waitFor(() =>
          document.getElementById("pill-hidden-domains-textarea").value.includes(swDomain)
        );

        return {
          hasTemplate: stored.templates.some((t) => t.title === renamed),
          pillHiddenDomains: stored.pillHiddenDomains,
          textareaValue: document.getElementById("pill-hidden-domains-textarea").value
        };
      })()`);

      assert.equal(result.hasTemplate, true, "Uložená šablona z Nastavení musí přežít souběžný zápis");
      assert.ok(
        result.pillHiddenDomains.includes("muted-by-sw.example"),
        "Skrytá doména zapsaná SW musí přežít souběžné uložení šablony"
      );
      assert.ok(
        result.textareaValue.includes("muted-by-sw.example"),
        "UI v Nastavení se musí aktualizovat o skrytou doménu ze SW"
      );
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("F2.2: dvě rychlé změny v Nastavení bez čekání uloží obě změny bez ztráty", async () => {
      const result = await session.evalJson(`(async () => {
        const storageKey = ${JSON.stringify(STORAGE_KEY)};
        const waitFor = async (fn, timeoutMs = 4000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const val = await fn();
            if (val) return val;
            await new Promise((r) => setTimeout(r, 20));
          }
          throw new Error("Timeout při čekání na uložení rychlých změn.");
        };

        document.querySelector('.tab-btn[data-tab="profiles"]').click();
        const beforeBag = await chrome.storage.local.get(storageKey);
        const beforeProfiles = beforeBag[storageKey].profiles;
        const id0 = beforeProfiles[0].id;
        const id1 = beforeProfiles[1].id;
        const initial0 = beforeProfiles[0].enabled;
        const initial1 = beforeProfiles[1].enabled;

        const boxes = [...document.querySelectorAll('#profiles-list input[type="checkbox"]')];
        const blacklistArea = document.getElementById("blacklist-textarea");
        blacklistArea.value = "rapid-save.example";

        // Dvě okamžité změny stejného pole (profiles) + třetí změna jiného pole (domainBlacklist)
        boxes[0].click();
        boxes[1].click();
        document.getElementById("blacklist-form").requestSubmit();

        const stored = await waitFor(async () => {
          const bag = await chrome.storage.local.get(storageKey);
          const cfg = bag[storageKey];
          const p0 = cfg?.profiles?.find((p) => p.id === id0);
          const p1 = cfg?.profiles?.find((p) => p.id === id1);
          if (
            p0?.enabled === !initial0 &&
            p1?.enabled === !initial1 &&
            cfg?.domainBlacklist?.includes("rapid-save.example")
          ) {
            return { p0Enabled: p0.enabled, p1Enabled: p1.enabled, blacklist: cfg.domainBlacklist };
          }
          return null;
        });

        return { initial0, initial1, ...stored };
      })()`);

      assert.equal(result.p0Enabled, !result.initial0, "První rychlý klik na checkbox se nesmí ztratit");
      assert.equal(result.p1Enabled, !result.initial1, "Druhý rychlý klik na checkbox se nesmí ztratit");
      assert.ok(result.blacklist.includes("rapid-save.example"), "Souběžný zápis blacklistu musí přežít");
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("F2.4: opakovaná uložení se sloučí debounce do 1 sync pushe a pagehide odešle čekající push okamžitě", async () => {
      const result = await session.evalJson(`(async () => {
        const storageKey = ${JSON.stringify(STORAGE_KEY)};
        const manifestKey = ${JSON.stringify(SYNC_KEYS.MANIFEST)};
        const debounceMs = ${JSON.stringify(SYNC_PUSH_DEBOUNCE_MS)};
        const { pullSettingsFromSync } = await import("../sync-manager.js");
        const waitFor = async (fn, timeoutMs = 5000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            const val = await fn();
            if (val) return val;
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error("Timeout při čekání na podmínku v testu F2.4 (debounce).");
        };

        // Zapni synchronizaci a počkej na dokončení úvodního odeslání
        document.querySelector('.tab-btn[data-tab="backup"]').click();
        const toggle = document.getElementById("sync-enabled-toggle");
        if (!toggle.checked) {
          toggle.click();
        }
        await waitFor(() =>
          document.getElementById("sync-status-badge").textContent === "Aktivní" && !toggle.disabled
        );

        const origSyncSet = chrome.storage.sync.set.bind(chrome.storage.sync);
        let manifestWrites = 0;
        chrome.storage.sync.set = async (items) => {
          if (Object.prototype.hasOwnProperty.call(items, manifestKey)) {
            manifestWrites += 1;
          }
          return origSyncSet(items);
        };

        try {
          const area = document.getElementById("blacklist-textarea");
          const form = document.getElementById("blacklist-form");

          for (let i = 1; i <= 5; i += 1) {
            const domain = \`burst-\${i}.example\`;
            area.value = domain;
            form.requestSubmit();
            await waitFor(async () => {
              const bag = await chrome.storage.local.get(storageKey);
              return bag[storageKey]?.domainBlacklist?.includes(domain);
            });
          }

          const writesImmediatelyAfterBurst = manifestWrites;

          // Externí zápis během čekání na debouncovaný sync push se musí projevit v UI (bez localWriteDepth blokace)
          const curBag = await chrome.storage.local.get(storageKey);
          const extDomain = "external-during-debounce.example";
          await chrome.storage.local.set({
            [storageKey]: {
              ...curBag[storageKey],
              pillHiddenDomains: [...(curBag[storageKey].pillHiddenDomains || []), extDomain]
            }
          });
          await waitFor(() =>
            document.getElementById("pill-hidden-domains-textarea").value.includes(extDomain)
          );
          const externalAppliedDuringDebounce = true;

          // Po uplynutí debounce musí proběhnout právě 1 sync push s posledním stavem
          await waitFor(() => manifestWrites >= 1, debounceMs + 2500);
          await new Promise((r) => setTimeout(r, 300));
          const writesAfterDebounce = manifestWrites;
          const pulledAfterBurst = await pullSettingsFromSync({ force: true });

          // Ověření okamžitého flushe při pagehide (hluboko pod SYNC_PUSH_DEBOUNCE_MS)
          manifestWrites = 0;
          area.value = "flush-on-pagehide.example";
          form.requestSubmit();
          await waitFor(async () => {
            const bag = await chrome.storage.local.get(storageKey);
            return bag[storageKey]?.domainBlacklist?.includes("flush-on-pagehide.example");
          });
          const writesBeforePageHide = manifestWrites;
          const flushStart = Date.now();
          window.dispatchEvent(new Event("pagehide"));
          await waitFor(() => manifestWrites >= 1, Math.min(900, debounceMs - 200));
          const flushElapsedMs = Date.now() - flushStart;
          const writesAfterPageHide = manifestWrites;
          const pulledAfterFlush = await pullSettingsFromSync({ force: true });

          return {
            writesImmediatelyAfterBurst,
            externalAppliedDuringDebounce,
            writesAfterDebounce,
            burstDomainSynced: Boolean(
              pulledAfterBurst?.settings?.domainBlacklist?.includes("burst-5.example")
            ),
            externalDomainSyncedInCloud: Boolean(
              pulledAfterBurst?.settings?.pillHiddenDomains?.includes(extDomain)
            ),
            writesBeforePageHide,
            writesAfterPageHide,
            flushElapsedMs,
            flushDomainSynced: Boolean(
              pulledAfterFlush?.settings?.domainBlacklist?.includes("flush-on-pagehide.example")
            )
          };
        } finally {
          chrome.storage.sync.set = origSyncSet;
        }
      })()`);

      assert.equal(result.writesImmediatelyAfterBurst, 0, "Během rychlé série uložení se nemá posílat okamžitě");
      assert.equal(result.externalAppliedDuringDebounce, true, "Externí změna se musí projevit v UI i během čekání na sync push");
      assert.equal(result.writesAfterDebounce, 1, "5 rychlých uložení musí sloučit debounce do 1 sync pushe");
      assert.equal(result.burstDomainSynced, true, "Debouncovaný push musí odeslat nejnovější stav");
      assert.equal(
        result.externalDomainSyncedInCloud,
        true,
        "Externí zápis provedený během debounce musí přežít i v synchronizované cloudové kopii"
      );
      assert.equal(result.writesBeforePageHide, 0, "Před pagehide má push čekat na debounce");
      assert.equal(result.writesAfterPageHide, 1, "pagehide musí okamžitě odeslat čekající sync push");
      assert.ok(result.flushElapsedMs < SYNC_PUSH_DEBOUNCE_MS, "Flush při pagehide musí proběhnout před vypršením debounce");
      assert.equal(result.flushDomainSynced, true, "Flush při pagehide musí zapsat finální změnu do syncu");
      assert.deepEqual(session.getRuntimeErrors(), []);
    });
  }
);
