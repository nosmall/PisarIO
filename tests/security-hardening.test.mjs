/**
 * Bezpečnostní regresní CDP testy pro PísařIO F1 (H1, H3 – content skripty):
 * - H1: ignorování syntetických (isTrusted === false) událostí v shortcut-listener,
 *       selection-pill, content.js (contextmenu) a ui-overlay (Escape / outside pointerdown)
 * - H1: closed Shadow DOM (host.shadowRoot === null) a odmítnutí podvrženého #pisario-root
 * - H3: content.js onMessage přijímá výhradně zprávy se sender.id === chrome.runtime.id
 *
 * Spuštění: node --test ./tests/security-hardening.test.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { findChromiumBinary } from "./helpers/cdp-options-harness.mjs";
import {
  OVERLAY_SHADOW_EXPR,
  cdpKey,
  cdpModifiers,
  cdpPointerUp,
  launchTestPageSession,
  startPageTestServer
} from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const CHROME_BINARY = findChromiumBinary();

describe(
  "PísařIO F1 • Bezpečnostní CDP testy content skriptů (isTrusted, closed Shadow DOM, sender.id)",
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

    it("H1: syntetický Alt+T / Alt+Shift+E nespustí PISARIO_TRIGGER_SHORTCUT, důvěryhodný CDP stisk ano", async () => {
      await pageSession.evalJson(`(() => {
        window.__PISARIO_TEST_BRIDGE__.setShortcutIndex({
          shortcuts: [
            { templateId: "polish-cz", shortcut: "Alt+T" },
            { templateId: "translate-smart-cz-en", shortcut: "Alt+C+C" }
          ],
          domainBlacklist: []
        });
        window.__PISARIO_TEST_BRIDGE__.clearSent();

        // Syntetická jednoklávesová zkratka Alt+T
        window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "t", code: "KeyT", altKey: true, bubbles: true, cancelable: true
        }));
        // Syntetický double-tap Alt+C+C
        window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "c", code: "KeyC", altKey: true, bubbles: true, cancelable: true
        }));
        window.dispatchEvent(new KeyboardEvent("keydown", {
          key: "c", code: "KeyC", altKey: true, bubbles: true, cancelable: true
        }));
      })()`);

      const afterSynthetic = await pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.sentMessages`);
      assert.equal(
        afterSynthetic.length,
        0,
        "Syntetické KeyboardEvent události nesmí nikdy spustit PISARIO_TRIGGER_SHORTCUT"
      );

      // Reálný důvěryhodný stisk Alt+T přes CDP musí šablonu spustit
      await cdpKey(pageSession.send, {
        key: "t",
        code: "KeyT",
        keyCode: 84,
        modifiers: cdpModifiers({ alt: true })
      });
      const afterTrusted = await pageSession.evalJson(`window.__PISARIO_TEST_BRIDGE__.sentMessages`);
      assert.equal(afterTrusted.length, 1);
      assert.equal(afterTrusted[0].type, "PISARIO_TRIGGER_SHORTCUT");
      assert.equal(afterTrusted[0].templateId, "polish-cz");
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("H1: syntetické události pilulky (pointerup/mouseup/keyup/Enter) a contextmenu jsou ignorovány", async () => {
      // 1. Syntetický contextmenu nesmí uložit snapshot pro PISARIO_EXTRACT_CONTEXT
      const ctxCheck = await pageSession.evalJson(`(async () => {
        const p1 = document.getElementById("demo-p1");
        const range = document.createRange();
        range.setStart(p1.firstChild, 0);
        range.setEnd(p1.firstChild, 20);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        p1.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        sel.removeAllRanges();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        return window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: "req-synth-ctx",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
      })()`);
      assert.equal(
        ctxCheck?.ok,
        false,
        "Syntetický contextmenu nesmí zapsat snapshot do lastRightClickSnapshot"
      );

      // 2. Syntetický pointerup/mouseup/keyup nesmí ukončit držený ukazatel ani otevřít pilulku
      const taPt = await pageSession.evalJson(`(() => {
        window.__PISARIO_TEST_BRIDGE__.clearSent();
        const ta = document.getElementById("demo-textarea");
        const r = ta.getBoundingClientRect();
        return { x: Math.round(r.left + 80), y: Math.round(r.top + 16) };
      })()`);
      // Reálný pointerdown (isPointerDown = true) + výběr v textarea
      await pageSession.send("Input.dispatchMouseEvent", {
        type: "mousePressed", x: taPt.x, y: taPt.y, button: "left", clickCount: 1
      });
      const synthResult = await pageSession.evalJson(`(async () => {
        const ta = document.getElementById("demo-textarea");
        ta.focus();
        ta.setSelectionRange(8, 22);
        ta.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: ${taPt.x}, clientY: ${taPt.y} }));
        ta.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: ${taPt.x}, clientY: ${taPt.y} }));
        ta.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
        await new Promise((r) => setTimeout(r, 240));
        return {
          triggerAfterSynthetic: Boolean(${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-sel-trigger"))
        };
      })()`);
      assert.equal(
        synthResult.triggerAfterSynthetic,
        false,
        "Syntetický pointerup/mouseup/keyup nesmí přepsat stav ukazatele ani otevřít pilulku"
      );

      // 3. Důvěryhodný CDP pointerup pilulku otevře; syntetický pointerdown/Enter/Escape v menu je ignorován
      await cdpPointerUp(pageSession.send, taPt.x, taPt.y);
      const pillCheck = await pageSession.evalJson(`(async () => {
        const deadline = Date.now() + 1500;
        let trigger = null;
        while (Date.now() < deadline) {
          trigger = ${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-sel-trigger");
          if (trigger) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        if (!trigger) return { triggerFound: false };
        trigger.click();
        await new Promise((r) => setTimeout(r, 40));
        const menuOpen = Boolean(${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-sel-menu"));
        window.__PISARIO_TEST_BRIDGE__.clearSent();
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5 }));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 40));
        return {
          triggerFound: true,
          menuOpen,
          stillOpenAfterSyntheticEvents: Boolean(${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-sel-menu")),
          sentAfterSyntheticEnter: window.__PISARIO_TEST_BRIDGE__.sentMessages.length
        };
      })()`);
      assert.equal(pillCheck.triggerFound, true, "Důvěryhodný pointerup musí pilulku otevřít");
      assert.equal(pillCheck.menuOpen, true);
      assert.equal(pillCheck.sentAfterSyntheticEnter, 0, "Syntetický Enter v menu nesmí spustit AI šablonu");
      assert.equal(
        pillCheck.stillOpenAfterSyntheticEvents,
        true,
        "Syntetický pointerdown ani Escape nesmí zavřít menu pilulky"
      );

      // Úklid pilulky důvěryhodným Escape
      await cdpKey(pageSession.send, { key: "Escape", code: "Escape", keyCode: 27 });

      // 4. Syntetický Escape a pointerdown mimo nesmí zavřít otevřenou Čtecí bublinu
      const popoverGuard = await pageSession.evalJson(`(async () => {
        const overlay = globalThis.PisarContentBridge.overlay;
        overlay.showReadingPopover({
          templateId: "fix-grammar-cz",
          templateTitle: "Test",
          availableTemplates: [{ id: "fix-grammar-cz", title: "Test" }],
          profileName: "Ollama",
          resultText: "Výsledek"
        });
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5 }));
        const stillOpen = Boolean(${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-popover"));
        overlay.hideReadingPopover();
        return { stillOpen };
      })()`);
      assert.equal(popoverGuard.stillOpen, true, "Syntetický Escape/pointerdown nesmí zavřít Čtecí bublinu");
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("H1: předem vytvořený #pisario-root se shadowRootem stránky se nepřevezme a vlastní host má closed shadow (shadowRoot === null)", async () => {
      // Čerstvá stránka, kde stránka vytvoří podvržený #pisario-root PŘED prvním zobrazením overlaye
      const freshSession = await launchTestPageSession(CHROME_BINARY, `${server.origin}/__test__/page.html`);
      try {
        const audit = await freshSession.evalJson(`(async () => {
          // Stránka nastraží podvržený #pisario-root s otevřeným shadow rootem
          const fakeHost = document.createElement("div");
          fakeHost.id = "pisario-root";
          const fakeShadow = fakeHost.attachShadow({ mode: "open" });
          const sentinel = document.createElement("span");
          sentinel.id = "attacker-sentinel";
          sentinel.textContent = "spoofed";
          fakeShadow.appendChild(sentinel);
          document.body.appendChild(fakeHost);

          // Vyvoláme reálné zobrazení overlaye (toast)
          const res = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
            type: "PISARIO_SHOW_TOAST",
            message: "Bezpečný uzavřený toast",
            variant: "info"
          });

          const realHost = globalThis.PisarContentBridge?.overlay?.host || null;
          const realShadow = ${OVERLAY_SHADOW_EXPR} || null;

          return {
            responseOk: Boolean(res?.ok),
            adoptedFakeHost: realHost === fakeHost,
            realHostConnected: Boolean(realHost?.isConnected),
            realHostShadowRootProp: realHost ? realHost.shadowRoot : "MISSING",
            fakeShadowHasToast: Boolean(fakeShadow.querySelector(".pisario-toast")),
            fakeShadowStillHasSentinel: Boolean(fakeShadow.querySelector("#attacker-sentinel")),
            realShadowHasToast: Boolean(realShadow?.querySelector(".pisario-toast")),
            realShadowToastText: realShadow?.querySelector(".pisario-toast")?.textContent || ""
          };
        })()`);

        assert.equal(audit.responseOk, true);
        assert.equal(audit.adoptedFakeHost, false, "Overlay nesmí převzít předem existující #pisario-root stránky");
        assert.equal(audit.realHostConnected, true);
        assert.equal(audit.realHostShadowRootProp, null, "Vlastní host musí mít closed Shadow DOM (host.shadowRoot === null)");
        assert.equal(audit.fakeShadowHasToast, false, "UI PísařIO se nesmí vykreslit do podvrženého shadow rootu");
        assert.equal(audit.fakeShadowStillHasSentinel, true);
        assert.equal(audit.realShadowHasToast, true);
        assert.equal(audit.realShadowToastText, "Bezpečný uzavřený toast");
        assert.deepEqual(freshSession.getRuntimeErrors(), []);
      } finally {
        await freshSession.close();
      }
    });

    it("H3: content.js onMessage ignoruje zprávy s cizím nebo chybějícím sender.id a přijme jen vlastní runtime.id", async () => {
      const check = await pageSession.evalJson(`(async () => {
        globalThis.PisarContentBridge?.overlay?.hideToast();

        const foreignToast = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage(
          { type: "PISARIO_SHOW_TOAST", message: "Cizí toast", variant: "error" },
          { id: "foreign-extension-id" }
        );
        const toastAfterForeign = Boolean(${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-toast"));

        const missingSenderToast = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage(
          { type: "PISARIO_SHOW_TOAST", message: "Bez odesílatele", variant: "error" },
          {}
        );
        const toastAfterMissing = Boolean(${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-toast"));

        const foreignExtract = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage(
          { type: "PISARIO_EXTRACT_CONTEXT", requestId: "req-foreign", blacklist: [], limits: {} },
          { id: "other-ext" }
        );

        const ownToast = await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage(
          { type: "PISARIO_SHOW_TOAST", message: "Vlastní toast", variant: "info" },
          { id: chrome.runtime.id }
        );
        const toastTextAfterOwn = ${OVERLAY_SHADOW_EXPR}?.querySelector(".pisario-toast")?.textContent || "";

        return {
          foreignToast,
          toastAfterForeign,
          missingSenderToast,
          toastAfterMissing,
          foreignExtract,
          ownToastOk: Boolean(ownToast?.ok),
          toastTextAfterOwn
        };
      })()`);

      assert.equal(check.foreignToast, undefined, "Zpráva od cizího sender.id nesmí dostat odpověď");
      assert.equal(check.toastAfterForeign, false, "Zpráva od cizího sender.id nesmí vykreslit toast");
      assert.equal(check.missingSenderToast, undefined);
      assert.equal(check.toastAfterMissing, false);
      assert.equal(check.foreignExtract, undefined, "Cizí sender.id nesmí extrahovat text ze stránky");
      assert.equal(check.ownToastOk, true);
      assert.equal(check.toastTextAfterOwn, "Vlastní toast");
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
  }
);
