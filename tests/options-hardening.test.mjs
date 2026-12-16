/**
 * Živé CDP testy zabezpečení stránky Nastavení (options.html) v headless Chromiu/Edge:
 * - M7: API klíč se při změně originu Base URL (preset i ruční změna) vyčistí a zobrazí se
 *   inline upozornění; přepnutí v rámci stejného originu (OpenRouter -> OpenRouter) klíč zachová.
 * - H3: rekordér zkratek přijímá PISARIO_NATIVE_COMMAND_PRESSED jen od vlastního Service Workeru
 *   (sender.id === chrome.runtime.id a bez sender.tab).
 *
 * Spuštění: node --test ./tests/options-hardening.test.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { PROFILE_PRESETS } from "../pisario-extension/src/core/defaults.js";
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
  "options.html – hardening (M7 klíč při změně serveru, H3 odesílatel zpráv rekordéru)",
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
  }
);
