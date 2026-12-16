/**
 * Živé prohlížečové E2E CDP testy pro PísařIO v1.2 v reálném Chromiu / Edge:
 * 1. Reálné MV3 rozšíření (chrome-extension://):
 *    - Průvodce nastavením (?wizard=1 i #btn-open-wizard), kroky 1–5, světlý i tmavý motiv,
 *      kontrast, nulový vodorovný přetek, čištění URL a uložení pisario_onboarding_state
 *    - Více zkratek (Alt+C+C), rekordér double-tap a sanitizovaný pisario_shortcuts_index bez apiKey
 * 2. Testovací HTML stránka s reálnými content skripty (ui-overlay*, dom-helpers, inline-replace,
 *    shortcut-listener, content):
 *    - Posluchač Alt+C+C oběma způsoby stisku + ochrana českého AltGr a ignorování repeat
 *    - Kompaktní tažitelná Čtecí bublina (hlavička <= 44 px, drag & drop myší, připnutí 📌,
 *      odznak profilu v patičce, nulový .pisario-meta řádek)
 *    - Přímý překlad statického textu v DOMu (textContent bez innerHTML, Shadow DOM mini-lišta,
 *      bezeztrátové ↩ Vrátit originál včetně vnořených HTML uzlů a blokace zakázaných tagů)
 *
 * Spuštění: node --test ./tests/v12-cdp-e2e.test.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ONBOARDING_STATE_STORAGE_KEY,
  SHORTCUT_INDEX_STORAGE_KEY,
  STORAGE_KEY
} from "../pisario-extension/src/core/defaults.js";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";
import {
  CONTRAST_HELPER_FN,
  cdpKey,
  cdpModifiers,
  launchTestPageSession,
  startPageTestServer
} from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const CHROME_BINARY = findChromiumBinary();

describe(
  "PísařIO v1.2 • Živé E2E CDP testy Průvodce (?wizard=1 i #btn-open-wizard) a více zkratek pod chrome-extension://",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });

    after(async () => {
      if (extSession) await extSession.close();
    });

    it("otevře Průvodce při ?wizard=1, projde kroky 1–5 ve světlém i tmavém režimu bez přeteku a se zachovaným kontrastem, uloží Alt+C+C bez úniku apiKey a znovuotevře přes #btn-open-wizard", async () => {
      await extSession.evalJson(`(async () => {
        const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        const s = bag[${JSON.stringify(STORAGE_KEY)}];
        s.profiles[1].apiKey = "sk-or-v1-wizard-secret-must-never-leak";
        await chrome.storage.local.set({ [${JSON.stringify(STORAGE_KEY)}]: s });
      })()`);

      await extSession.send("Page.navigate", {
        url: `chrome-extension://${extSession.extensionId}/src/options/options.html?wizard=1`
      });

      await extSession.evalJson(`(async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const root = document.getElementById("wizard-root");
          if (root && !root.hidden && document.getElementById("wizard-title")) return true;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error("Průvodce se neotevřel automaticky při ?wizard=1.");
      })()`);

      for (const theme of ["light", "dark"]) {
        for (const width of [1280, 390]) {
          await extSession.setViewportAndTheme({ width, height: 900, colorScheme: theme });
          const stepAudit = await extSession.evalJson(`(async () => {
            ${CONTRAST_HELPER_FN}
            const results = [];
            for (let s = 1; s <= 5; s++) {
              document.querySelector(\`.wizard-step-item[data-step="\${s}"] .wizard-step-btn\`).click();
              await new Promise((r) => setTimeout(r, 40));
              const dialog = document.querySelector(".wizard-dialog");
              const body = document.querySelector(".wizard-body");
              const titleEl = document.getElementById("wizard-title");
              const primaryBtn = document.getElementById("wizard-btn-next") || document.getElementById("wizard-btn-finish");
              const activeStepItem = document.querySelector(".wizard-step-item.is-active");
              const doneStepNum = document.querySelector(".wizard-step-item.is-done .wizard-step-num");
              const selectedRadioMuted = document.querySelector(".wizard-radio-card.is-selected .muted");
              results.push({
                step: s,
                titleText: titleEl?.textContent || "",
                docOverflow: document.documentElement.scrollWidth - window.innerWidth,
                dialogOverflow: dialog ? dialog.scrollWidth - dialog.clientWidth : -1,
                bodyOverflow: body ? body.scrollWidth - body.clientWidth : -1,
                titleContrast: titleEl ? contrastRatio(titleEl) : 0,
                primaryBtnContrast: primaryBtn ? contrastRatio(primaryBtn) : 0,
                activeStepContrast: activeStepItem ? contrastRatio(activeStepItem) : 0,
                doneStepNumContrast: doneStepNum ? contrastRatio(doneStepNum) : 21,
                selectedRadioMutedContrast: selectedRadioMuted ? contrastRatio(selectedRadioMuted) : 21
              });
            }
            return results;
          })()`);

          assert.equal(stepAudit.length, 5);
          for (const row of stepAudit) {
            assert.match(row.titleText, new RegExp(`Krok ${row.step} z 5`));
            assert.ok(row.docOverflow <= 0, `Vodorovný přetek dokumentu (${theme}, ${width}px, krok ${row.step}): ${row.docOverflow}px`);
            assert.ok(row.dialogOverflow <= 1, `Vodorovný přetek dialogu (${theme}, ${width}px, krok ${row.step}): ${row.dialogOverflow}px`);
            assert.ok(row.bodyOverflow <= 1, `Vodorovný přetek těla průvodce (${theme}, ${width}px, krok ${row.step}): ${row.bodyOverflow}px`);
            assert.ok(row.titleContrast >= 4.5, `Nízký kontrast nadpisu (${theme}, krok ${row.step}): ${row.titleContrast}`);
            assert.ok(row.primaryBtnContrast >= 3.0, `Nízký kontrast primárního tlačítka (${theme}, krok ${row.step}): ${row.primaryBtnContrast}`);
            assert.ok(row.activeStepContrast >= 4.5, `Nízký kontrast aktivního kroku (${theme}, krok ${row.step}): ${row.activeStepContrast}`);
            assert.ok(row.doneStepNumContrast >= 4.5, `Nízký kontrast dokončeného kroku ✓ (${theme}, krok ${row.step}): ${row.doneStepNumContrast}`);
            assert.ok(row.selectedRadioMutedContrast >= 4.5, `Nízký kontrast popisu vybrané radio karty (${theme}, krok ${row.step}): ${row.selectedRadioMutedContrast}`);
          }
        }
      }

      await extSession.setViewportAndTheme({ width: 1280, height: 900, colorScheme: "light" });

      const wizardFlow = await extSession.evalJson(`(async () => {
        document.querySelector('.wizard-step-item[data-step="3"] .wizard-step-btn').click();
        await new Promise((r) => setTimeout(r, 40));
        document.getElementById("wizard-btn-preset-altcc").click();
        const inputVal = document.getElementById("wizard-shortcut-input").value;
        document.getElementById("wizard-btn-next").click();
        await new Promise((r) => setTimeout(r, 120));
        const step4Summary = document.querySelector(".wizard-summary-grid")?.textContent || "";
        document.getElementById("wizard-btn-next").click();
        await new Promise((r) => setTimeout(r, 80));
        const hasStep5Sync = Boolean(document.getElementById("wizard-sync-toggle") && document.getElementById("wizard-export-pass"));
        document.getElementById("wizard-btn-finish").click();
        await new Promise((r) => setTimeout(r, 120));

        const root = document.getElementById("wizard-root");
        const closedHidden = root.hidden;
        const closedDisplay = getComputedStyle(root).display;
        const searchAfterClose = location.search;
        const onboarding = (await chrome.storage.local.get(${JSON.stringify(ONBOARDING_STATE_STORAGE_KEY)}))[${JSON.stringify(ONBOARDING_STATE_STORAGE_KEY)}];

        let shortcutIndex = null;
        for (let i = 0; i < 40; i++) {
          const bag = await chrome.storage.local.get(${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)});
          if (bag[${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)}]?.shortcuts?.some((x) => x.shortcut === "Alt+C+C")) {
            shortcutIndex = bag[${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)}];
            break;
          }
          await new Promise((r) => setTimeout(r, 40));
        }

        document.getElementById("btn-open-wizard").click();
        await new Promise((r) => setTimeout(r, 50));
        const reopenedVisible = !root.hidden && getComputedStyle(root).display === "flex";

        return {
          inputVal,
          step4Summary,
          hasStep5Sync,
          closedHidden,
          closedDisplay,
          searchAfterClose,
          onboardingCompleted: Boolean(onboarding?.completed),
          shortcutIndex,
          indexRaw: JSON.stringify(shortcutIndex),
          reopenedVisible
        };
      })()`);

      // Důvěryhodný Escape přes CDP (místo syntetického dispatchEvent)
      await cdpKey(extSession.send, { key: "Escape", code: "Escape", keyCode: 27 });
      Object.assign(wizardFlow, await extSession.evalJson(`(async () => {
        await new Promise((r) => setTimeout(r, 50));
        const root = document.getElementById("wizard-root");
        const closedByEsc = root.hidden && getComputedStyle(root).display === "none";

        document.querySelector('.tab-btn[data-tab="templates"]').click();
        const kbdBadges = [...document.querySelectorAll("#templates-list kbd")].map((k) => k.textContent);
        return { closedByEsc, kbdBadges };
      })()`));

      assert.equal(wizardFlow.inputVal, "Alt+C+C");
      assert.match(wizardFlow.step4Summary, /Alt\+C\+C/);
      assert.equal(wizardFlow.hasStep5Sync, true);
      assert.equal(wizardFlow.closedHidden, true);
      assert.equal(wizardFlow.closedDisplay, "none");
      assert.equal(wizardFlow.searchAfterClose, "");
      assert.equal(wizardFlow.onboardingCompleted, true);
      assert.ok(
        wizardFlow.shortcutIndex?.shortcuts?.some(
          (x) => x.templateId === "translate-smart-cz-en" && x.shortcut === "Alt+C+C"
        ),
        "pisario_shortcuts_index musí obsahovat Alt+C+C"
      );
      assert.equal(wizardFlow.indexRaw.includes("sk-or-v1-wizard-secret-must-never-leak"), false);
      assert.equal(wizardFlow.indexRaw.includes("apiKey"), false);
      assert.equal(wizardFlow.indexRaw.includes("profiles"), false);
      assert.equal(wizardFlow.reopenedVisible, true);
      assert.equal(wizardFlow.closedByEsc, true);
      assert.ok(wizardFlow.kbdBadges.includes("Alt+C+C"));
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);

describe(
  "PísařIO v1.2 • Živé E2E CDP testy content skriptů na testovací HTML stránce (Alt+C+C/AltGr, tažitelná bublina 📌, přímý překlad + ↩)",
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

    it("spouští Alt+C+C oběma způsoby stisku a blokuje falešné spuštění z českého AltGr i repeat", async () => {
      // Důvěryhodné (isTrusted) stisky přes CDP Input.dispatchKeyEvent; syntetické dispatchEvent listener ignoruje
      const send = pageSession.send;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const sentTemplates = () => pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.sentMessages.map((m) => m.templateId)`);
      const ALT = cdpModifiers({ alt: true });
      const CTRL_ALT = cdpModifiers({ ctrl: true, alt: true });
      const altC = (extra = {}) => cdpKey(send, { key: "c", code: "KeyC", keyCode: 67, modifiers: ALT, ...extra });
      await pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.clearSent()`);

      // 1. Český AltGr (klávesa AltGraph i emulovaný Ctrl+Alt na Windows) -> NESMÍ spustit nic
      await cdpKey(send, { key: "AltGraph", code: "AltRight", keyCode: 18, modifiers: CTRL_ALT, keyUp: false });
      await cdpKey(send, { key: "&", code: "KeyC", keyCode: 67, modifiers: CTRL_ALT });
      await cdpKey(send, { key: "&", code: "KeyC", keyCode: 67, modifiers: CTRL_ALT });
      await cdpKey(send, { key: "AltGraph", code: "AltRight", keyCode: 18, modifiers: 0 });
      const afterAltGr = (await sentTemplates()).length;

      // 2. Držená klávesa (autoRepeat -> event.repeat) -> NESMÍ spustit double-tap
      await altC();
      await altC({ autoRepeat: true });
      const afterRepeat = (await sentTemplates()).length;

      // 3. Reálný double-tap Alt+C+C (držený Alt) -> MUSÍ spustit translate-smart-cz-en
      await sleep(480);
      await altC();
      await sleep(80);
      await altC();
      const afterHeldAlt = await sentTemplates();

      // 4. Reálný double-tap Alt+C+C (2× celá kombinace s mezistiskem AltLeft) -> MUSÍ spustit znovu
      await altC();
      await sleep(40);
      await cdpKey(send, { key: "Alt", code: "AltLeft", keyCode: 18, modifiers: ALT });
      await sleep(40);
      await altC();
      const afterTwoCombos = await sentTemplates();

      const res = { afterAltGr, afterRepeat, afterHeldAlt, afterTwoCombos };

      assert.equal(res.afterAltGr, 0, "Český AltGr nesmí způsobit falešné spuštění zkratky");
      assert.equal(res.afterRepeat, 0, "event.repeat nesmí vyvolat double-tap");
      assert.deepEqual(res.afterHeldAlt, ["translate-smart-cz-en"]);
      assert.deepEqual(res.afterTwoCombos, ["translate-smart-cz-en", "translate-smart-cz-en"]);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("vykreslí kompaktní tažitelnou Čtecí bublinu (hlavička <= 44 px, tažení myší mění left/top, 📌 drží okno při kliku mimo, odznak profilu v patičce)", async () => {
      const beforeDrag = await pageSession.evalJson(`(async () => {
        const p1 = document.getElementById("demo-p1");
        const range = document.createRange();
        range.selectNodeContents(p1);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        const reqId = "req-popover-1";
        const extracted = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: reqId,
          templateId: "translate-smart-cz-en",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT",
          requestId: reqId,
          result: "Nástroje umělé inteligence pomáhají týmům každý den psát srozumitelnější zprávy napříč jazyky.",
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          profileName: "OpenRouter",
          usedFallback: true,
          readonlyMode: "popover",
          availableTemplates: [
            { id: "translate-smart-cz-en", title: "Přeložit (CZ ↔ EN)", isDefault: false },
            { id: "fix-cz", title: "Opravit češtinu", isDefault: true }
          ]
        });

        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        const card = shadow?.querySelector(".pisario-popover");
        const header = shadow?.querySelector(".pisario-popover-header");
        const brand = shadow?.querySelector(".pisario-brand");
        const footerMeta = shadow?.querySelector(".pisario-popover-footer .pisario-footer-meta");
        const replaceBtn = shadow?.querySelector(".pisario-popover-footer .pisario-btn-secondary");
        const pinBtn = shadow?.querySelector(".pisario-pin-btn");
        const cardRect = card.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();
        const dragPt = brand.getBoundingClientRect();

        return {
          extractedOk: extracted?.ok,
          headerHeight: Math.round(headerRect.height),
          hasLegacyMetaRow: Boolean(shadow?.querySelector(".pisario-meta")),
          footerBadges: [...footerMeta.querySelectorAll(".pisario-badge")].map((b) => b.textContent),
          hasReplaceInlineBtn: Boolean(replaceBtn && replaceBtn.textContent.trim() === "Nahradit" && replaceBtn.title.includes("Nahradit")),
          pinAriaPressed: pinBtn?.getAttribute("aria-pressed"),
          startLeft: Math.round(cardRect.left),
          startTop: Math.round(cardRect.top),
          dragX: Math.round(dragPt.left + dragPt.width / 2),
          dragY: Math.round(dragPt.top + dragPt.height / 2)
        };
      })()`);

      assert.equal(beforeDrag.extractedOk, true);
      assert.ok(
        beforeDrag.headerHeight <= 44,
        `Hlavička Čtecí bubliny je příliš vysoká: ${beforeDrag.headerHeight}px (limit <= 44px)`
      );
      assert.equal(beforeDrag.hasLegacyMetaRow, false, "Starý řádek .pisario-meta musí být odstraněn");
      assert.deepEqual(beforeDrag.footerBadges, ["OpenRouter", "Záložní"]);
      assert.equal(beforeDrag.hasReplaceInlineBtn, true);
      assert.equal(beforeDrag.pinAriaPressed, "false");

      const dx = 140;
      const dy = 95;
      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: beforeDrag.dragX,
        y: beforeDrag.dragY,
        button: "left",
        clickCount: 1
      });
      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: beforeDrag.dragX + dx,
        y: beforeDrag.dragY + dy,
        button: "left",
        buttons: 1
      });
      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: beforeDrag.dragX + dx,
        y: beforeDrag.dragY + dy,
        button: "left",
        clickCount: 1
      });

      const afterDrag = await pageSession.evalJson(`(() => {
        const shadow = globalThis.PisarContentBridge.overlay.shadow;
        const card = shadow.querySelector(".pisario-popover");
        const pinBtn = shadow.querySelector(".pisario-pin-btn");
        const rect = card.getBoundingClientRect();
        pinBtn.click();
        return {
          endLeft: Math.round(rect.left),
          endTop: Math.round(rect.top),
          pinnedAfterClick: pinBtn.getAttribute("aria-pressed")
        };
      })()`);

      assert.ok(
        Math.abs(afterDrag.endLeft - (beforeDrag.startLeft + dx)) <= 4,
        `Tažení nezměnilo left: start=${beforeDrag.startLeft}, end=${afterDrag.endLeft}`
      );
      assert.ok(
        Math.abs(afterDrag.endTop - (beforeDrag.startTop + dy)) <= 4,
        `Tažení nezměnilo top: start=${beforeDrag.startTop}, end=${afterDrag.endTop}`
      );
      assert.equal(afterDrag.pinnedAfterClick, "true");

      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 10,
        y: 10,
        button: "left",
        clickCount: 1
      });
      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 10,
        y: 10,
        button: "left",
        clickCount: 1
      });

      const stillOpenWhenPinned = await pageSession.evalJson(`(() => {
        const shadow = globalThis.PisarContentBridge.overlay.shadow;
        const open = Boolean(shadow.querySelector(".pisario-popover"));
        shadow.querySelector(".pisario-pin-btn")?.click();
        return open;
      })()`);
      assert.equal(stillOpenWhenPinned, true, "Připnutá bublina (📌) se nesmí zavřít kliknutím mimo");

      // Ověř WCAG AA kontrast odznaku Záložní a značky PísařIO ve světlém i tmavém motivu
      for (const theme of ["light", "dark"]) {
        await pageSession.setColorScheme(theme);
        const overlayContrast = await pageSession.evalJson(`(() => {
          ${CONTRAST_HELPER_FN}
          const shadow = globalThis.PisarContentBridge.overlay.shadow;
          return {
            fallbackBadge: contrastRatio(shadow.querySelector(".pisario-badge-fallback")),
            brand: contrastRatio(shadow.querySelector(".pisario-brand")),
            body: contrastRatio(shadow.querySelector(".pisario-popover-body"))
          };
        })()`);
        assert.ok(overlayContrast.fallbackBadge >= 4.5, `Nízký kontrast štítku Záložní (${theme}): ${overlayContrast.fallbackBadge}`);
        assert.ok(overlayContrast.brand >= 4.5, `Nízký kontrast značky PísařIO (${theme}): ${overlayContrast.brand}`);
        assert.ok(overlayContrast.body >= 4.5, `Nízký kontrast textu bubliny (${theme}): ${overlayContrast.body}`);
      }
      await pageSession.setColorScheme("light");

      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 10,
        y: 10,
        button: "left",
        clickCount: 1
      });
      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 10,
        y: 10,
        button: "left",
        clickCount: 1
      });

      const closedAfterUnpin = await pageSession.evalJson(`(() => {
        const shadow = globalThis.PisarContentBridge.overlay.shadow;
        return !shadow.querySelector(".pisario-popover");
      })()`);
      assert.equal(closedAfterUnpin, true, "Odepnutá bublina se má zavřít kliknutím mimo");
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("nahradí statický text přímo v DOMu bezpečným <span> (0 innerHTML), zobrazí Shadow DOM mini-lištu a bezeztrátově obnoví původní DOM uzly", async () => {
      const inlineCheck = await pageSession.evalJson(`(async () => {
        const p2 = document.getElementById("demo-p2");
        const originalText = p2.textContent;
        const originalStrong = p2.querySelector("strong")?.textContent;
        const originalEm = p2.querySelector("em")?.textContent;

        const rCode = document.createRange();
        rCode.selectNodeContents(document.getElementById("demo-code"));
        const codeRejected = window.PisarInlineReplace.canReplaceRangeInline(rCode);

        const rBtn = document.createRange();
        rBtn.selectNodeContents(document.getElementById("demo-btn"));
        const btnRejected = window.PisarInlineReplace.canReplaceRangeInline(rBtn);

        const rCross = document.createRange();
        rCross.setStart(document.getElementById("demo-p1").firstChild, 0);
        rCross.setEnd(p2.firstChild, 10);
        const multiBlockAllowed = window.PisarInlineReplace.canReplaceRangeInline(rCross);

        const p1Original = document.getElementById("demo-p1").textContent;
        const multiReqId = "req-inline-multi";
        const selMulti = window.getSelection();
        selMulti.removeAllRanges();
        selMulti.addRange(rCross);
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: multiReqId,
          templateId: "translate-smart-cz-en",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT",
          requestId: multiReqId,
          result: "Přeložený první odstavec.\\n\\nZačátek druhého.",
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          profileName: "Lokální Ollama",
          usedFallback: false,
          readonlyMode: "inline",
          availableTemplates: [{ id: "translate-smart-cz-en", title: "Přeložit (CZ ↔ EN)", isDefault: false }]
        });
        const multiSpan = document.querySelector("span.pisario-inline-replaced[data-pisario-inline-id]");
        const multiBubbleOpened = Boolean(globalThis.PisarContentBridge?.overlay?.shadow?.querySelector(".pisario-popover"));
        const multiReplacedText = multiSpan ? multiSpan.textContent : "";
        if (multiSpan) {
          window.PisarInlineReplace.restoreInlineReplacement(multiSpan);
        }
        const multiRestoredP1 = document.getElementById("demo-p1").textContent === p1Original;
        const multiRestoredP2 = p2.textContent === originalText;

        const range = document.createRange();
        range.selectNodeContents(p2);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        const xssPayload = "Nové vydání přináší <b>přímý překlad</b> <img src=x onerror=alert(1)> s vrácením.";
        const reqId = "req-inline-1";
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: reqId,
          templateId: "translate-smart-cz-en",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT",
          requestId: reqId,
          result: xssPayload,
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          profileName: "Lokální Ollama",
          usedFallback: false,
          readonlyMode: "inline",
          availableTemplates: [{ id: "translate-smart-cz-en", title: "Přeložit (CZ ↔ EN)", isDefault: false }]
        });

        const span = p2.querySelector("span.pisario-inline-replaced[data-pisario-inline-id]");
        const injectedTagCount = span ? span.querySelectorAll("*").length : -1;
        const spanText = span ? span.textContent : "";

        span.click();
        await new Promise((r) => setTimeout(r, 30));
        const shadow = globalThis.PisarContentBridge.overlay.shadow;
        const toolbar = shadow.querySelector(".pisario-inline-toolbar");
        const toolbarButtons = toolbar
          ? [...toolbar.querySelectorAll("button")].map((b) => b.textContent)
          : [];

        const restoreBtn = [...toolbar.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Vrátit originál")
        );
        restoreBtn.click();
        await new Promise((r) => setTimeout(r, 30));

        return {
          codeRejected: codeRejected.ok,
          btnRejected: btnRejected.ok,
          multiBlockAllowed: multiBlockAllowed.ok,
          multiBubbleOpened,
          multiReplacedText,
          multiRestoredP1,
          multiRestoredP2,
          spanCreated: Boolean(span),
          injectedTagCount,
          spanTextMatchesLiteral: spanText === xssPayload,
          toolbarVisible: Boolean(toolbar),
          toolbarButtons,
          spanRemovedAfterRestore: !p2.querySelector("span.pisario-inline-replaced"),
          toolbarClosedAfterRestore: !shadow.querySelector(".pisario-inline-toolbar"),
          restoredTextMatches: p2.textContent === originalText,
          restoredStrong: p2.querySelector("strong")?.textContent,
          restoredEm: p2.querySelector("em")?.textContent,
          originalStrong,
          originalEm
        };
      })()`);

      assert.equal(inlineCheck.codeRejected, false, "<code> musí být odmítnut pro přímou náhradu");
      assert.equal(inlineCheck.btnRejected, false, "<button> musí být odmítnut pro přímou náhradu");
      assert.equal(inlineCheck.multiBlockAllowed, true, "Víceodstavcový výběr (<p> -> <p>) musí být povolen pro přímou náhradu");
      assert.equal(inlineCheck.multiBubbleOpened, false, "Víceodstavcový inline překlad nesmí otevírat bublinu");
      assert.equal(inlineCheck.multiReplacedText, "Přeložený první odstavec.\n\nZačátek druhého.");
      assert.equal(inlineCheck.multiRestoredP1, true, "První odstavec musí být bezeztrátově obnoven");
      assert.equal(inlineCheck.multiRestoredP2, true, "Druhý odstavec musí být bezeztrátově obnoven");
      assert.equal(inlineCheck.spanCreated, true);
      assert.equal(inlineCheck.injectedTagCount, 0, "Přímá náhrada nesmí parsovat HTML (0 innerHTML)");
      assert.equal(inlineCheck.spanTextMatchesLiteral, true);
      assert.equal(inlineCheck.toolbarVisible, true);
      assert.ok(inlineCheck.toolbarButtons.some((t) => t.includes("Vrátit originál")));
      assert.ok(inlineCheck.toolbarButtons.some((t) => t.includes("Kopírovat")));
      assert.ok(inlineCheck.toolbarButtons.some((t) => t.includes("V bublině")));
      assert.equal(inlineCheck.spanRemovedAfterRestore, true);
      assert.equal(inlineCheck.toolbarClosedAfterRestore, true);
      assert.equal(inlineCheck.restoredTextMatches, true);
      assert.equal(inlineCheck.restoredStrong, inlineCheck.originalStrong);
      assert.equal(inlineCheck.restoredEm, inlineCheck.originalEm);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
  }
);
