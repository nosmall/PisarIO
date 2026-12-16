/**
 * Regresní a živé prohlížečové testy viditelnosti prvků s atributem [hidden], layoutu
 * a E2E chování stránky options.html v reálném Chromiu / Microsoft Edge přes CDP:
 * - Statická kontrola `[hidden] { display: none !important; }`, `color-scheme` a výchozího HTML
 * - Reálný běh v headless Chromiu/Edge (HTTP + mock `chrome.storage`):
 *   - Audit všech `[hidden]` prvků napříč záložkami (`getComputedStyle(...).display === "none"`)
 *   - `#template-fallback-wrap` včetně přepnutí a regresního scénáře smazání přiřazeného profilu
 *   - `#import-passphrase-wrap` včetně souboru nad limitem po šifrované záloze i AES-256-GCM importu
 *   - `<details id="sync-vault-details">` ve sbaleném i rozbaleném stavu včetně mezer u `#vault-feedback`
 *   - Tmavý motiv (`prefers-color-scheme: dark`) a responzivní viewporty (`720px`, `360px`)
 * - Reálné načtení rozbaleného MV3 rozšíření (`chrome-extension://` + běžící Service Worker
 *   + nativní `chrome.storage.local` / `chrome.storage.sync` + E2E trezor API klíčů)
 *
 * Spuštění: node --test ./tests/options-ui-visibility.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  LIMITS,
  SHORTCUT_INDEX_STORAGE_KEY,
  STORAGE_KEY,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import { encryptSettingsBackup } from "../pisario-extension/src/core/backup-crypto.js";
import {
  findChromiumBinary,
  launchOptionsBrowserSession,
  launchUnpackedExtensionOptionsSession,
  startStaticExtensionServer
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const OPTIONS_CSS_PATH = path.join(EXT_ROOT, "src", "options", "options.css");
const OPTIONS_HTML_PATH = path.join(EXT_ROOT, "src", "options", "options.html");

describe("options.css / options.html – statická kontrola pravidla [hidden] a layoutu", () => {
  it("definuje [hidden] { display: none !important; }, color-scheme a výchozí hidden atributy", () => {
    const css = fs.readFileSync(OPTIONS_CSS_PATH, "utf8");
    const html = fs.readFileSync(OPTIONS_HTML_PATH, "utf8");

    assert.match(
      css,
      /\[hidden\]\s*\{[^}]*display\s*:\s*none\s*!important\s*;/s,
      "options.css musí obsahovat pravidlo [hidden] { display: none !important; }"
    );
    assert.match(
      css,
      /color-scheme\s*:\s*light\s+dark\s*;/,
      "options.css musí nastavit color-scheme: light dark pro nativní prvky v tmavém motivu"
    );
    assert.match(
      html,
      /<div\b(?=[^>]*\bid="import-passphrase-wrap")(?=[^>]*\bhidden\b)[^>]*>/,
      "#import-passphrase-wrap musí mít ve výchozím HTML atribut hidden"
    );
    assert.match(
      html,
      /<div\b(?=[^>]*\bid="template-fallback-wrap")(?=[^>]*\bhidden\b)[^>]*>/,
      "#template-fallback-wrap musí mít ve výchozím HTML atribut hidden"
    );
    assert.match(
      html,
      /<details\b[^>]*\bid="sync-vault-details"[^>]*>[\s\S]*?<div\s+class="vault-body">/,
      "<details id=\"sync-vault-details\"> musí obalit tělo do .vault-body pro konzistentní mezery"
    );
    assert.match(
      html,
      /<div\b(?=[^>]*\bid="wizard-root")(?=[^>]*\bhidden\b)[^>]*>/,
      "#wizard-root musí mít ve výchozím HTML atribut hidden"
    );
    assert.match(html, /id="btn-open-wizard"/, "options.html musí obsahovat tlačítko #btn-open-wizard");
    assert.match(html, /id="global-readonly-mode"/, "options.html musí obsahovat přepínač #global-readonly-mode");
    assert.match(html, /id="template-shortcut"/, "options.html musí obsahovat pole #template-shortcut");
  });
});

const CHROME_BINARY = findChromiumBinary();

describe(
  "options.html – živé ověření getComputedStyle, layoutu a regresí v headless Chromiu/Edge",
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

    it("všechny prvky s atributem [hidden] mají skutečný vypočtený styl display: none napříč všemi záložkami", async () => {
      const audit = await session.evalJson(`(() => {
        const tabs = ["profiles", "templates", "stats", "privacy", "backup"];
        const perTab = {};
        for (const tab of tabs) {
          document.querySelector(\`.tab-btn[data-tab="\${tab}"]\`).click();
          const hiddenEls = [...document.querySelectorAll("[hidden]")].map((el) => ({
            id: el.id,
            className: el.className,
            display: getComputedStyle(el).display,
            height: Math.round(el.getBoundingClientRect().height)
          }));
          const activePanel = document.getElementById(\`panel-\${tab}\`);
          perTab[tab] = {
            activePanelHidden: activePanel.hidden,
            activePanelDisplay: getComputedStyle(activePanel).display,
            hiddenEls
          };
        }
        return perTab;
      })()`);

      for (const [tab, info] of Object.entries(audit)) {
        assert.equal(info.activePanelHidden, false, `Panel ${tab} má být viditelný`);
        assert.notEqual(info.activePanelDisplay, "none", `Panel ${tab} nesmí mít display: none`);
        assert.ok(info.hiddenEls.length > 0, `Na záložce ${tab} se očekávají prvky s [hidden]`);
        for (const el of info.hiddenEls) {
          assert.equal(
            el.display,
            "none",
            `Prvek #${el.id} (.${el.className}) s atributem [hidden] má na záložce ${tab} display="${el.display}" místo "none"`
          );
          assert.equal(el.height, 0, `Skrytý prvek #${el.id} má nenulovou výšku (${el.height}px)`);
        }
      }
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("#template-fallback-wrap je skrytý při výchozím Fallbacku a po smazání přiřazeného profilu nezůstane prázdný select", async () => {
      const state = await session.evalJson(`(async () => {
        const origConfirm = window.confirm;
        window.confirm = () => true;
        try {
          document.querySelector('.tab-btn[data-tab="templates"]').click();
          const select = document.getElementById("template-profile-id");
          const wrap = document.getElementById("template-fallback-wrap");
          const snap = () => ({
            selectValue: select.value,
            selectedIndex: select.selectedIndex,
            hidden: wrap.hidden,
            display: getComputedStyle(wrap).display,
            height: Math.round(wrap.getBoundingClientRect().height)
          });

          const initial = snap();

          const defaultFallbackCard = [...document.querySelectorAll("#templates-list .list-item")]
            .find((el) => el.textContent.includes("Zpřehlednit a naformátovat"));
          defaultFallbackCard?.querySelector(".btn-secondary")?.click();
          const defaultFallbackTpl = snap();

          select.value = "local-ollama";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          const pinned = snap();

          select.value = "";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          const backToDefault = snap();

          select.value = "openrouter-gemini-3-8-flash";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          const pinnedBeforeNew = snap();
          document.getElementById("btn-add-template").click();
          const afterNewTemplate = snap();

          // Regrese: přiřadit první šabloně local-ollama, uložit, pak smazat local-ollama v AI Profilech
          document.querySelector("#templates-list .btn-secondary").click();
          select.value = "local-ollama";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          document.querySelector('#template-form button[type="submit"]').click();
          await new Promise((r) => setTimeout(r, 80));

          document.querySelector('.tab-btn[data-tab="profiles"]').click();
          const ollamaCard = [...document.querySelectorAll("#profiles-list .list-item")]
            .find((el) => el.textContent.includes("Lokální Ollama"));
          ollamaCard?.querySelector(".btn-danger")?.click();
          await new Promise((r) => setTimeout(r, 100));

          document.querySelector('.tab-btn[data-tab="templates"]').click();
          const afterPinnedProfileDeleted = snap();

          return {
            initial,
            defaultFallbackTpl,
            pinned,
            backToDefault,
            pinnedBeforeNew,
            afterNewTemplate,
            afterPinnedProfileDeleted
          };
        } finally {
          window.confirm = origConfirm;
        }
      })()`);

      assert.equal(state.initial.selectValue, "openrouter-gemini-3-8-flash");
      assert.equal(state.initial.hidden, false);
      assert.equal(state.initial.display, "flex");
      assert.ok(state.initial.height > 0);

      assert.equal(state.defaultFallbackTpl.selectValue, "");
      assert.equal(state.defaultFallbackTpl.selectedIndex, 0);
      assert.equal(state.defaultFallbackTpl.hidden, true);
      assert.equal(state.defaultFallbackTpl.display, "none");
      assert.equal(state.defaultFallbackTpl.height, 0);

      assert.equal(state.pinned.selectValue, "local-ollama");
      assert.equal(state.pinned.hidden, false);
      assert.equal(state.pinned.display, "flex");
      assert.ok(state.pinned.height > 0);

      assert.equal(state.backToDefault.selectValue, "");
      assert.equal(state.backToDefault.selectedIndex, 0);
      assert.equal(state.backToDefault.hidden, true);
      assert.equal(state.backToDefault.display, "none");
      assert.equal(state.backToDefault.height, 0);

      assert.equal(state.pinnedBeforeNew.display, "flex");
      assert.equal(state.afterNewTemplate.selectValue, "");
      assert.equal(state.afterNewTemplate.selectedIndex, 0);
      assert.equal(state.afterNewTemplate.hidden, true);
      assert.equal(state.afterNewTemplate.display, "none");
      assert.equal(state.afterNewTemplate.height, 0);

      assert.equal(state.afterPinnedProfileDeleted.selectValue, "");
      assert.equal(
        state.afterPinnedProfileDeleted.selectedIndex,
        0,
        "Po smazání přiřazeného profilu musí být vybrána výchozí volba (index 0), nikoli -1"
      );
      assert.equal(state.afterPinnedProfileDeleted.hidden, true);
      assert.equal(state.afterPinnedProfileDeleted.display, "none");
      assert.equal(state.afterPinnedProfileDeleted.height, 0);
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("#import-passphrase-wrap je skrytý při prázdném výběru, nešifrovaném JSONu, souboru nad limitem, chybě i po importu", async () => {
      const expectedMaxMbLabel = `${(LIMITS.MAX_IMPORT_FILE_BYTES / (1024 * 1024))
        .toFixed(1)
        .replace(/\.0$/, "")
        .replace(".", ",")} MB`;
      const plainSettings = cloneDefaultSettings();
      plainSettings.profiles[1].apiKey = "";
      plainSettings.templates[0].title = "Plain importovaná šablona";
      const plainJson = JSON.stringify(plainSettings);

      const encSettings = cloneDefaultSettings();
      encSettings.profiles[1].apiKey = "sk-or-v1-browser-e2e-restored-secret";
      encSettings.templates[0].title = "Šifrovaná importovaná šablona";
      const passphrase = "BrowserE2EPassphrase2026!";
      const encryptedEnvelope = await encryptSettingsBackup(encSettings, passphrase, {
        iterations: 100000
      });
      const encryptedJson = JSON.stringify(encryptedEnvelope);

      const result = await session.evalJson(`(async () => {
        document.querySelector('.tab-btn[data-tab="backup"]').click();
        const fileInput = document.getElementById("import-file-input");
        const statusEl = document.getElementById("import-file-status");
        const passWrap = document.getElementById("import-passphrase-wrap");
        const passInput = document.getElementById("import-passphrase");
        const form = document.getElementById("import-config-form");
        const importBtn = document.getElementById("btn-import-config");

        const snap = () => ({
          hidden: passWrap.hidden,
          display: getComputedStyle(passWrap).display,
          height: Math.round(passWrap.getBoundingClientRect().height),
          passValue: passInput.value,
          statusHidden: statusEl.hidden,
          statusDisplay: getComputedStyle(statusEl).display,
          statusText: statusEl.textContent
        });

        const waitFor = async (predicate, timeoutMs = 6000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise((r) => setTimeout(r, 20));
          }
          throw new Error("Timeout při čekání na aktualizaci importního UI.");
        };

        const setSelectedFile = (name, content) => {
          const dt = new DataTransfer();
          if (name !== null) {
            dt.items.add(new File([content], name, { type: "application/json" }));
          }
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        };

        // 1. Prázdný výchozí výběr
        const initialEmpty = snap();

        // 2. Nešifrovaný JSON soubor
        setSelectedFile("pisario-config.json", ${JSON.stringify(plainJson)});
        await waitFor(() => !statusEl.hidden && statusEl.textContent.includes("nešifrovaná"));
        const plainSelected = snap();

        // 3. Šifrovaná záloha => pole hesla se musí zobrazit (display: flex)
        setSelectedFile("pisario-backup-encrypted.json", ${JSON.stringify(encryptedJson)});
        await waitFor(() => !statusEl.hidden && statusEl.textContent.includes("šifrovaná záloha"));
        const encryptedSelected = snap();

        // 4. Přepnutí zpět ze šifrované zálohy na nešifrovaný soubor => skryté a vymazané
        passInput.value = "docasny-vstup";
        setSelectedFile("pisario-config.json", ${JSON.stringify(plainJson)});
        await waitFor(() => !statusEl.hidden && statusEl.textContent.includes("nešifrovaná"));
        const switchedBackToPlain = snap();

        // 5. Znovu šifrovaná záloha, pak vyčištění výběru (prázdný FileList) => skryté
        setSelectedFile("pisario-backup-encrypted.json", ${JSON.stringify(encryptedJson)});
        await waitFor(() => !passWrap.hidden);
        setSelectedFile(null, "");
        await waitFor(() => statusEl.hidden);
        const clearedSelection = snap();

        // 6. Šifrovaná záloha, pak soubor nad limitem => pole hesla musí zmizet, zobrazí se chyba limitu
        setSelectedFile("pisario-backup-encrypted.json", ${JSON.stringify(encryptedJson)});
        await waitFor(() => !passWrap.hidden);
        passInput.value = "tajne-pred-oversize";
        setSelectedFile("oversize.json", new Uint8Array(${LIMITS.MAX_IMPORT_FILE_BYTES + 128}));
        await waitFor(() => !statusEl.hidden && statusEl.textContent.includes(${JSON.stringify(expectedMaxMbLabel)}));
        const oversizedAfterEncrypted = snap();

        // 7. Šifrovaná záloha, pak neplatný JSON => skryté, zobrazí se chyba
        setSelectedFile("pisario-backup-encrypted.json", ${JSON.stringify(encryptedJson)});
        await waitFor(() => !passWrap.hidden);
        setSelectedFile("broken.json", "{neplatny json");
        await waitFor(() => !statusEl.hidden && statusEl.classList.contains("inline-alert-error"));
        const invalidJsonSelected = snap();

        // 8. Šifrovaná záloha + špatné heslo => pole zůstává viditelné pro opravu
        setSelectedFile("pisario-backup-encrypted.json", ${JSON.stringify(encryptedJson)});
        await waitFor(() => !passWrap.hidden);
        passInput.value = "SpatneHeslo12345!";
        form.requestSubmit();
        await waitFor(() => !importBtn.disabled && statusEl.classList.contains("inline-alert-error"));
        const wrongPasswordSubmit = snap();

        // 9. Správné heslo => dokončení šifrovaného importu => skryté a vyčištěné
        passInput.value = ${JSON.stringify(passphrase)};
        form.requestSubmit();
        await waitFor(() => !importBtn.disabled && passWrap.hidden && fileInput.value === "");
        const afterEncryptedImport = snap();
        const storedAfterEnc = (await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)}))[${JSON.stringify(STORAGE_KEY)}];

        // 10. Dokončení importu nešifrovaného souboru => skryté
        setSelectedFile("pisario-config.json", ${JSON.stringify(plainJson)});
        await waitFor(() => !statusEl.hidden && statusEl.textContent.includes("nešifrovaná"));
        form.requestSubmit();
        await waitFor(() => !importBtn.disabled && statusEl.hidden && fileInput.value === "");
        const afterPlainImport = snap();

        return {
          initialEmpty,
          plainSelected,
          encryptedSelected,
          switchedBackToPlain,
          clearedSelection,
          oversizedAfterEncrypted,
          invalidJsonSelected,
          wrongPasswordSubmit,
          afterEncryptedImport,
          restoredApiKey: storedAfterEnc?.profiles?.[1]?.apiKey ?? "",
          afterPlainImport
        };
      })()`);

      assert.equal(result.initialEmpty.hidden, true);
      assert.equal(result.initialEmpty.display, "none");
      assert.equal(result.initialEmpty.height, 0);

      assert.equal(result.plainSelected.hidden, true);
      assert.equal(result.plainSelected.display, "none");
      assert.equal(result.plainSelected.height, 0);

      assert.equal(result.encryptedSelected.hidden, false);
      assert.equal(result.encryptedSelected.display, "flex");
      assert.ok(result.encryptedSelected.height > 0);

      assert.equal(result.switchedBackToPlain.hidden, true);
      assert.equal(result.switchedBackToPlain.display, "none");
      assert.equal(result.switchedBackToPlain.passValue, "");

      assert.equal(result.clearedSelection.hidden, true);
      assert.equal(result.clearedSelection.display, "none");
      assert.equal(result.clearedSelection.statusDisplay, "none");

      assert.equal(result.oversizedAfterEncrypted.hidden, true);
      assert.equal(result.oversizedAfterEncrypted.display, "none");
      assert.equal(result.oversizedAfterEncrypted.height, 0);
      assert.equal(result.oversizedAfterEncrypted.passValue, "");
      assert.notEqual(result.oversizedAfterEncrypted.statusDisplay, "none");

      assert.equal(result.invalidJsonSelected.hidden, true);
      assert.equal(result.invalidJsonSelected.display, "none");
      assert.notEqual(result.invalidJsonSelected.statusDisplay, "none");

      assert.equal(result.wrongPasswordSubmit.hidden, false);
      assert.equal(result.wrongPasswordSubmit.display, "flex");

      assert.equal(result.afterEncryptedImport.hidden, true);
      assert.equal(result.afterEncryptedImport.display, "none");
      assert.equal(result.afterEncryptedImport.height, 0);
      assert.equal(result.afterEncryptedImport.passValue, "");
      assert.equal(result.afterEncryptedImport.statusHidden, true);
      assert.equal(result.afterEncryptedImport.statusDisplay, "none");
      assert.equal(result.restoredApiKey, "sk-or-v1-browser-e2e-restored-secret");

      assert.equal(result.afterPlainImport.hidden, true);
      assert.equal(result.afterPlainImport.display, "none");
      assert.equal(result.afterPlainImport.height, 0);
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("<details id='sync-vault-details'> má symetrický sbalený stav i skutečné svislé mezery v rozbaleném stavu", async () => {
      const detailsState = await session.evalJson(`(() => {
        document.querySelector('.tab-btn[data-tab="backup"]').click();
        const details = document.getElementById("sync-vault-details");
        const summary = details.querySelector("summary");
        const desc = details.querySelector(".vault-body > p.muted");
        const grid = details.querySelector(".vault-grid");
        const feedback = document.getElementById("vault-feedback");

        details.open = false;
        feedback.hidden = true;
        const closedRect = details.getBoundingClientRect();
        const summaryRect = summary.getBoundingClientRect();
        const closed = {
          display: getComputedStyle(details).display,
          topSpace: Math.round(summaryRect.top - closedRect.top),
          bottomSpace: Math.round(closedRect.bottom - summaryRect.bottom),
          feedbackDisplay: getComputedStyle(feedback).display
        };

        details.open = true;
        const openHiddenFb = getComputedStyle(feedback).display;
        feedback.hidden = false;
        feedback.className = "inline-alert inline-alert-success";
        feedback.textContent = "Testovací zpětná vazba trezoru";

        const rSum = summary.getBoundingClientRect();
        const rDesc = desc.getBoundingClientRect();
        const rGrid = grid.getBoundingClientRect();
        const rFb = feedback.getBoundingClientRect();
        const opened = {
          summaryToDescGap: Math.round(rDesc.top - rSum.bottom),
          descToGridGap: Math.round(rGrid.top - rDesc.bottom),
          gridToFeedbackGap: Math.round(rFb.top - rGrid.bottom),
          openHiddenFeedbackDisplay: openHiddenFb,
          openVisibleFeedbackDisplay: getComputedStyle(feedback).display
        };

        feedback.hidden = true;
        feedback.textContent = "";
        details.open = false;
        return { closed, opened };
      })()`);

      assert.equal(detailsState.closed.display, "block");
      assert.ok(
        Math.abs(detailsState.closed.topSpace - detailsState.closed.bottomSpace) <= 2,
        `Nesymetrické odsazení sbaleného <details>: top=${detailsState.closed.topSpace}px, bottom=${detailsState.closed.bottomSpace}px`
      );
      assert.equal(detailsState.closed.feedbackDisplay, "none");

      assert.equal(detailsState.opened.openHiddenFeedbackDisplay, "none");
      assert.notEqual(detailsState.opened.openVisibleFeedbackDisplay, "none");
      assert.ok(
        detailsState.opened.summaryToDescGap >= 10,
        `Mezera mezi <summary> a popisem je příliš malá (${detailsState.opened.summaryToDescGap}px)`
      );
      assert.ok(
        detailsState.opened.descToGridGap >= 10,
        `Mezera mezi popisem a .vault-grid je příliš malá (${detailsState.opened.descToGridGap}px)`
      );
      assert.ok(
        detailsState.opened.gridToFeedbackGap >= 10,
        `Mezera mezi .vault-grid a #vault-feedback je příliš malá (${detailsState.opened.gridToFeedbackGap}px)`
      );
      assert.deepEqual(session.getRuntimeErrors(), []);
    });

    it("tmavý motiv (prefers-color-scheme: dark) a úzké viewporty (720px, 360px) nemají vodorovný přetek ani únik [hidden]", async () => {
      try {
        for (const width of [720, 360]) {
          await session.setViewportAndTheme({ width, height: 900, colorScheme: "dark" });
          const audit = await session.evalJson(`(() => {
            const rootColorScheme = getComputedStyle(document.documentElement).colorScheme;
            const bodyBg = getComputedStyle(document.body).backgroundColor;
            const perTab = {};
            for (const tab of ["profiles", "templates", "stats", "privacy", "backup"]) {
              document.querySelector(\`.tab-btn[data-tab="\${tab}"]\`).click();
              if (tab === "backup") {
                document.getElementById("sync-vault-details").open = true;
              }
              const visibleHidden = [...document.querySelectorAll("[hidden]")]
                .filter((el) => getComputedStyle(el).display !== "none" || Math.round(el.getBoundingClientRect().height) !== 0)
                .map((el) => el.id);
              perTab[tab] = {
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                visibleHidden
              };
            }
            document.getElementById("sync-vault-details").open = false;
            return { rootColorScheme, bodyBg, perTab };
          })()`);

          assert.match(audit.rootColorScheme, /dark/);
          assert.equal(audit.bodyBg, "rgb(11, 17, 32)");
          for (const [tab, info] of Object.entries(audit.perTab)) {
            assert.deepEqual(
              info.visibleHidden,
              [],
              `Na šířce ${width}px (záložka ${tab}) zůstaly viditelné [hidden] prvky`
            );
            assert.ok(
              info.scrollWidth <= info.innerWidth,
              `Vodorovný přetek na šířce ${width}px (záložka ${tab}): scrollWidth=${info.scrollWidth} > innerWidth=${info.innerWidth}`
            );
          }
        }
      } finally {
        await session.setViewportAndTheme({ width: 1280, height: 900, colorScheme: "light" });
      }
      assert.deepEqual(session.getRuntimeErrors(), []);
    });
  }
);

describe(
  "options.html – reálné unpacked MV3 rozšíření (chrome-extension:// + Service Worker + chrome.storage.sync)",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge pro test rozbaleného rozšíření." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });

    after(async () => {
      if (extSession) await extSession.close();
    });

    it("načte options.html pod skutečným chrome-extension:// originem, ověří [hidden], Service Worker, DNR pravidla a E2E Sync trezor", async () => {
      assert.ok(extSession.extensionId, "Rozšíření musí mít přidělené ID");
      assert.ok(
        extSession.serviceWorkerUrl?.endsWith("/src/background.js"),
        "MV3 Service Worker src/background.js musí běžet"
      );

      const e2e = await extSession.evalJson(`(async () => {
        const waitFor = async (predicate, timeoutMs = 10000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise((r) => setTimeout(r, 30));
          }
          throw new Error("Timeout při čekání na dokončení E2E operace v rozšíření.");
        };

        // 1. Ověř viditelnost [hidden] prvků pod reálným chrome-extension://
        const hiddenLeaks = [];
        for (const tab of ["profiles", "templates", "stats", "privacy", "backup"]) {
          document.querySelector(\`.tab-btn[data-tab="\${tab}"]\`).click();
          for (const el of document.querySelectorAll("[hidden]")) {
            if (getComputedStyle(el).display !== "none" || Math.round(el.getBoundingClientRect().height) !== 0) {
              hiddenLeaks.push({ tab, id: el.id, display: getComputedStyle(el).display });
            }
          }
        }
        const importPassDisplay = getComputedStyle(document.getElementById("import-passphrase-wrap")).display;
        document.querySelector('.tab-btn[data-tab="templates"]').click();
        const fallbackTplCard = [...document.querySelectorAll("#templates-list .list-item")].find((el) =>
          el.textContent.includes("Zpřehlednit a naformátovat")
        );
        fallbackTplCard?.querySelector(".btn-secondary")?.click();
        const templateFallbackDisplay = getComputedStyle(document.getElementById("template-fallback-wrap")).display;

        // 2. Ulož lokální API klíč přes UI na OpenRouter profilu
        document.querySelector('.tab-btn[data-tab="profiles"]').click();
        document.querySelectorAll("#profiles-list .btn-secondary")[1].click();
        document.getElementById("profile-api-key").value = "sk-or-v1-unpacked-mv3-secret";
        document.querySelector('#profile-form button[type="submit"]').click();
        await waitFor(() => document.getElementById("global-status").textContent.includes("uložen"));

        // 3. Zapni reálnou chrome.storage.sync synchronizaci a ověř nulový únik čitelného API klíče
        document.querySelector('.tab-btn[data-tab="backup"]').click();
        const toggle = document.getElementById("sync-enabled-toggle");
        toggle.checked = true;
        toggle.dispatchEvent(new Event("change", { bubbles: true }));
        await waitFor(() => document.getElementById("sync-status-badge").textContent === "Aktivní");

        const rawSyncDump = JSON.stringify(await chrome.storage.sync.get(null));
        const keyLeakedInSync = rawSyncDump.includes("sk-or-v1-unpacked-mv3-secret");

        // 4. Nahraj E2E šifrovaný trezor do reálného chrome.storage.sync, smaž místní klíč a odemkni jej zpět
        const details = document.getElementById("sync-vault-details");
        details.open = true;
        document.getElementById("vault-upload-pass").value = "UnpackedVaultPass2026!";
        document.getElementById("vault-upload-pass-confirm").value = "UnpackedVaultPass2026!";
        document.getElementById("vault-upload-form").requestSubmit();
        const vaultFeedback = document.getElementById("vault-feedback");
        await waitFor(() => !vaultFeedback.hidden && vaultFeedback.classList.contains("inline-alert-success"));

        const storedBeforeWipe = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        storedBeforeWipe[${JSON.stringify(STORAGE_KEY)}].profiles.forEach((p) => { p.apiKey = ""; });
        await chrome.storage.local.set({ [${JSON.stringify(STORAGE_KEY)}]: storedBeforeWipe[${JSON.stringify(STORAGE_KEY)}] });

        document.getElementById("vault-unlock-pass").value = "UnpackedVaultPass2026!";
        document.getElementById("vault-unlock-form").requestSubmit();
        await waitFor(() => vaultFeedback.textContent.includes("odemčeny"));

        const storedAfterUnlock = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        const dnrRules = await chrome.declarativeNetRequest.getSessionRules();

        // 5. v1.2: nastav Alt+C+C u šablony Přeložit CZ ↔ EN (AI) a ověř sanitizovaný pisario_shortcuts_index bez apiKey
        document.querySelector('.tab-btn[data-tab="templates"]').click();
        const smartCard = [...document.querySelectorAll("#templates-list .list-item")].find((el) =>
          el.textContent.includes("Přeložit CZ ↔ EN (AI)")
        );
        smartCard?.querySelector(".btn-secondary")?.click();
        const scInput = document.getElementById("template-shortcut");
        scInput.value = "Alt+C+C";
        scInput.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector('#template-form button[type="submit"]').click();
        await waitFor(() =>
          [...document.querySelectorAll("#templates-list kbd")].some((el) => el.textContent === "Alt+C+C")
        );
        await waitFor(async () => false, 1).catch(() => {});
        let shortcutIndex = null;
        for (let i = 0; i < 40; i++) {
          const bag = await chrome.storage.local.get(${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)});
          if (bag[${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)}]?.shortcuts?.some((s) => s.shortcut === "Alt+C+C")) {
            shortcutIndex = bag[${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)}];
            break;
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        const indexRaw = JSON.stringify(shortcutIndex);

        return {
          protocol: location.protocol,
          hiddenLeaks,
          importPassDisplay,
          templateFallbackDisplay,
          keyLeakedInSync,
          vaultBadge: document.getElementById("vault-status-badge").textContent,
          restoredApiKey: storedAfterUnlock[${JSON.stringify(STORAGE_KEY)}]?.profiles?.[1]?.apiKey ?? "",
          dnrRuleCount: dnrRules.length,
          shortcutIndex,
          indexLeakedSecret:
            indexRaw.includes("sk-or-v1-unpacked-mv3-secret") ||
            indexRaw.includes("apiKey") ||
            indexRaw.includes("profiles")
        };
      })()`);

      assert.equal(e2e.protocol, "chrome-extension:");
      assert.deepEqual(e2e.hiddenLeaks, []);
      assert.equal(e2e.importPassDisplay, "none");
      assert.equal(e2e.templateFallbackDisplay, "none");
      assert.equal(e2e.keyLeakedInSync, false);
      assert.equal(e2e.vaultBadge, "Uloženo v cloudu");
      assert.equal(e2e.restoredApiKey, "sk-or-v1-unpacked-mv3-secret");
      assert.ok(e2e.dnrRuleCount > 0, "Service Worker musí zaregistrovat session DNR pravidla");
      assert.ok(
        e2e.shortcutIndex?.shortcuts?.some(
          (s) => s.templateId === "translate-smart-cz-en" && s.shortcut === "Alt+C+C"
        ),
        "pisario_shortcuts_index musí obsahovat Alt+C+C pro translate-smart-cz-en"
      );
      assert.equal(e2e.indexLeakedSecret, false, "pisario_shortcuts_index nesmí obsahovat apiKey ani profily");
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);
