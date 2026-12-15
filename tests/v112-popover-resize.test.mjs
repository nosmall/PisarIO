/**
 * Automatizované unit a živé Chrome CDP E2E testy pro PísařIO v1.12.0
 * (plynulá změna velikosti Čtecí bubliny tažením za pravý dolní roh,
 * klávesové ovládání, dvojklik pro reset, úzký režim a ořez k viewportu).
 *
 * Spuštění: node --test ./tests/v112-popover-resize.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { findChromiumBinary } from "./helpers/cdp-options-harness.mjs";
import {
  CONTRAST_HELPER_FN,
  launchTestPageSession,
  startPageTestServer
} from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const INTERACTIONS_PATH = path.join(EXT_ROOT, "src", "ui-overlay-interactions.js");
const CHROME_BINARY = findChromiumBinary();
const SCREENSHOT_DIR = process.env.PISARIO_V112_SCREENSHOT_DIR || "";

const VIEWPORT_W = 1280;
const VIEWPORT_H = 800;

const LONG_SAMPLE_TEXT = [
  "Nástroje umělé inteligence pomáhají vývojářským a produktovým týmům psát přesnější a srozumitelnější zprávy napříč jazyky každý den.",
  "Vydání PísařIO v1.12.0 přidává plynulou změnu velikosti Čtecí bubliny tažením za pravý dolní roh bez narušení výchozího kompaktního rozvržení.",
  "Při zvětšení bubliny nad výchozí rozměr 520×460 px se text pohodlně rozprostře do větší plochy, zatímco při zmenšení na minimální rozměr 320×160 px zůstává obsah čitelný s vlastním posuvníkem a akční tlačítka se bezpečně zalomí.",
  "Přepnutí šablony v horní liště zachová zvolenou velikost i pozici okna a dvojklik na rohový úchyt nebo klávesa Home vrátí bublinu zpět na výchozí automatické rozměry.",
  "Veškeré výpočty geometrie jsou oddělené do čistého jádra bez externích závislostí a respektují bezpečnostní okraj 12 px od hran viditelné plochy prohlížeče."
].join("\n\n");

const SWITCHED_SAMPLE_TEXT = [
  "Přepnutý výsledek z druhé šablony: delší víceodstavcový text ověřuje zachování vlastní velikosti a posouvání těla bubliny po zmenšení.",
  "Druhý odstavec potvrzuje, že změna šablony neresetuje šířku ani výšku zvolenou uživatelem tažením rohového úchytu.",
  "Třetí odstavec zajišťuje dostatečnou výšku obsahu pro ověření svislého posuvníku při minimálním rozměru 320×160 px.",
  "Čtvrtý odstavec doplňuje text pro čitelný vizuální test ve světlém i tmavém režimu rozhraní prohlížeče."
].join("\n\n");

const SAMPLE_USAGE = Object.freeze({
  label: "0,0027 Kč · 215 tok · 820 ms",
  tooltip: "Model: google/gemini-3.8-flash\nTokeny: 215 (vstup 150 • výstup 65)\nCena: 0,0027 Kč\nOdezva: 820 ms",
  costText: "0,0027 Kč",
  tokensText: "215 tok",
  latencyText: "820 ms"
});

const SAMPLE_TEMPLATES = Object.freeze([
  { id: "translate-smart-cz-en", title: "Přeložit CZ ↔ EN (AI)", isDefault: false },
  { id: "writing-assistant", title: "Psaní – úprava a doplnění", isDefault: true },
  { id: "quick-translate-cz-en", title: "Přeložit CZ ↔ EN (bez AI)", isDefault: false }
]);

const SAMPLE_GOOGLE_URL = "https://translate.google.com/?sl=en&tl=cs&text=Hello&op=translate";

function loadOverlayInteractionsPureCore() {
  const code = fs.readFileSync(INTERACTIONS_PATH, "utf8");
  const sandbox = {
    Math, Number, Object, Array, Boolean, String,
    Element: class MockElement {},
    window: { innerWidth: VIEWPORT_W, innerHeight: VIEWPORT_H },
    document: {}
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "ui-overlay-interactions.js" });
  return sandbox.PisarOverlayInteractions;
}

async function captureViewportScreenshot(session, fileName) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await new Promise((r) => setTimeout(r, 240));
  const { data } = await session.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false
  });
  fs.writeFileSync(path.join(SCREENSHOT_DIR, fileName), Buffer.from(data, "base64"));
}

async function dispatchMouseDrag(session, startX, startY, endX, endY, steps = 4) {
  await session.send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: startX, y: startY, button: "left", clickCount: 1
  });
  for (let i = 1; i <= steps; i += 1) {
    const ratio = i / steps;
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: Math.round(startX + (endX - startX) * ratio),
      y: Math.round(startY + (endY - startY) * ratio),
      button: "left",
      buttons: 1
    });
  }
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: endX, y: endY, button: "left", clickCount: 1
  });
  await new Promise((r) => setTimeout(r, 50));
}

async function dispatchMouseClick(session, x, y, clickCount = 1) {
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount });
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount });
}

async function dispatchDoubleClick(session, x, y) {
  await dispatchMouseClick(session, x, y, 1);
  await new Promise((r) => setTimeout(r, 30));
  await dispatchMouseClick(session, x, y, 2);
  await new Promise((r) => setTimeout(r, 60));
}

async function dispatchKey(session, key, code, keyCode) {
  const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await session.send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  await new Promise((r) => setTimeout(r, 35));
}

function rectsDisjoint(a, b, tolerance = 1) {
  return (
    a.right <= b.left + tolerance ||
    a.left >= b.right - tolerance ||
    a.bottom <= b.top + tolerance ||
    a.top >= b.bottom - tolerance
  );
}

describe("v1.12.0 Pure Core – PisarOverlayInteractions (computeResizedDimensions & clampCustomSizeToViewport)", () => {
  it("exportuje pojmenované konstanty a správně počítá zvětšení, zmenšení, okraje viewportu, úzký viewport i isNarrow", () => {
    const api = loadOverlayInteractionsPureCore();
    const plain = (obj) => ({ ...obj });
    assert.ok(api, "PisarOverlayInteractions musí být exportováno na globalThis");
    assert.equal(Object.isFrozen(api), true);
    assert.equal(api.VIEWPORT_MARGIN, 12);
    assert.equal(api.MIN_POPOVER_WIDTH, 320);
    assert.equal(api.MIN_POPOVER_HEIGHT, 160);
    assert.equal(api.NARROW_POPOVER_THRESHOLD, 440);
    assert.equal(api.KEYBOARD_RESIZE_STEP, 20);

    // 1. Zvětšení nad výchozí 520x460
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 520, originHeight: 340, originLeft: 120, originTop: 80,
        dx: 220, dy: 240, viewportWidth: 1280, viewportHeight: 800
      })),
      { width: 740, height: 580, isNarrow: false }
    );

    // 2. Zmenšení ořezané na MIN_POPOVER_WIDTH (320) a MIN_POPOVER_HEIGHT (160)
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 520, originHeight: 340, originLeft: 120, originTop: 80,
        dx: -400, dy: -300, viewportWidth: 1280, viewportHeight: 800
      })),
      { width: 320, height: 160, isNarrow: true }
    );

    // 3. Ořez pravé a dolní hrany viewportu s okrajem 12 px
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 520, originHeight: 340, originLeft: 420, originTop: 310,
        dx: 1200, dy: 900, viewportWidth: 1280, viewportHeight: 800
      })),
      { width: 1280 - 420 - 12, height: 800 - 310 - 12, isNarrow: false }
    );

    // 4. Úzký viewport (< 344 px) -> bezpečné snížení minima bez přetečení
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 260, originHeight: 130, originLeft: 12, originTop: 12,
        dx: -200, dy: -200, viewportWidth: 300, viewportHeight: 150
      })),
      { width: 276, height: 126, isNarrow: true }
    );
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 100, originHeight: 80, originLeft: 12, originTop: 12,
        dx: 50, dy: 50, viewportWidth: 20, viewportHeight: 20
      })),
      { width: 1, height: 1, isNarrow: true }
    );

    // 5. Hranice příznaku isNarrow (< 440 px)
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 440, originHeight: 300, originLeft: 100, originTop: 100,
        dx: -1, dy: 0, viewportWidth: 1280, viewportHeight: 800
      })),
      { width: 439, height: 300, isNarrow: true }
    );
    assert.deepEqual(
      plain(api.computeResizedDimensions({
        originWidth: 440, originHeight: 300, originLeft: 100, originTop: 100,
        dx: 0, dy: 0, viewportWidth: 1280, viewportHeight: 800
      })),
      { width: 440, height: 300, isNarrow: false }
    );
  });

  it("clampCustomSizeToViewport bezpečně přizpůsobí uložené rozměry aktuálnímu viewportu", () => {
    const api = loadOverlayInteractionsPureCore();
    const plain = (obj) => ({ ...obj });

    assert.deepEqual(
      plain(api.clampCustomSizeToViewport({ width: 700, height: 540, viewportWidth: 1280, viewportHeight: 800 })),
      { width: 700, height: 540, isNarrow: false }
    );
    assert.deepEqual(
      plain(api.clampCustomSizeToViewport({ width: 1400, height: 950, viewportWidth: 1024, viewportHeight: 680 })),
      { width: 1000, height: 656, isNarrow: false }
    );
    assert.deepEqual(
      plain(api.clampCustomSizeToViewport({ width: 200, height: 90, viewportWidth: 1280, viewportHeight: 800 })),
      { width: 320, height: 160, isNarrow: true }
    );
    assert.deepEqual(
      plain(api.clampCustomSizeToViewport({ width: 420, height: 220, viewportWidth: 300, viewportHeight: 140 })),
      { width: 276, height: 116, isNarrow: true }
    );
    assert.equal(
      api.clampCustomSizeToViewport({ width: 439, height: 240, viewportWidth: 1280, viewportHeight: 800 }).isNarrow,
      true
    );
    assert.equal(
      api.clampCustomSizeToViewport({ width: 440, height: 240, viewportWidth: 1280, viewportHeight: 800 }).isNarrow,
      false
    );
  });
});

describe(
  "v1.12.0 Živý Chrome CDP E2E • Změna velikosti Čtecí bubliny, klávesnice, reset, šablony a kontrast",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let server;
    let pageSession;

    async function setViewport(width = VIEWPORT_W, height = VIEWPORT_H) {
      await pageSession.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false
      });
    }

    async function openSamplePopover(reqId = "req-v112-default") {
      return pageSession.evalJson(`(async () => {
        const range = document.createRange();
        range.selectNodeContents(document.getElementById("demo-p1"));
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: ${JSON.stringify(reqId)},
          templateId: "translate-smart-cz-en",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT",
          requestId: ${JSON.stringify(reqId)},
          result: ${JSON.stringify(LONG_SAMPLE_TEXT)},
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit CZ ↔ EN (AI)",
          profileName: "Gemini 3.8 Flash",
          usedFallback: false,
          usageSummary: ${JSON.stringify(SAMPLE_USAGE)},
          googleTranslateUrl: ${JSON.stringify(SAMPLE_GOOGLE_URL)},
          readonlyMode: "popover",
          availableTemplates: ${JSON.stringify(SAMPLE_TEMPLATES)}
        });
        await new Promise((r) => setTimeout(r, 60));
        return true;
      })()`);
    }

    async function readPopoverMetrics() {
      return pageSession.evalJson(`(() => {
        const shadow = document.getElementById("pisario-root")?.shadowRoot;
        const card = shadow?.querySelector(".pisario-popover");
        if (!card) return null;
        const header = card.querySelector(".pisario-popover-header");
        const body = card.querySelector(".pisario-popover-body");
        const footer = card.querySelector(".pisario-popover-footer");
        const meta = card.querySelector(".pisario-footer-meta");
        const actions = card.querySelector(".pisario-footer-actions");
        const copyBtn = card.querySelector(".pisario-btn-primary");
        const handle = card.querySelector(".pisario-resize-handle");
        const pinBtn = card.querySelector(".pisario-pin-btn");
        const box = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return {
            left: Number(r.left.toFixed(1)),
            top: Number(r.top.toFixed(1)),
            right: Number(r.right.toFixed(1)),
            bottom: Number(r.bottom.toFixed(1)),
            width: Number(r.width.toFixed(1)),
            height: Number(r.height.toFixed(1))
          };
        };
        const hRect = box(handle);
        return {
          card: box(card),
          header: box(header),
          body: box(body),
          footer: box(footer),
          meta: box(meta),
          actions: box(actions),
          copy: box(copyBtn),
          handle: hRect,
          handleCenter: hRect
            ? { x: Math.round(hRect.left + hRect.width / 2), y: Math.round(hRect.top + hRect.height / 2) }
            : null,
          handleAttrs: handle
            ? {
                role: handle.getAttribute("role"),
                tabindex: handle.getAttribute("tabindex"),
                ariaLabel: handle.getAttribute("aria-label"),
                title: handle.title
              }
            : null,
          dataResized: card.dataset.resized ?? null,
          dataNarrow: card.dataset.narrow ?? null,
          dataResizing: card.dataset.resizing ?? null,
          inlineWidth: card.style.width,
          inlineHeight: card.style.height,
          pinAriaPressed: pinBtn?.getAttribute("aria-pressed") ?? null,
          bodyScrollHeight: body.scrollHeight,
          bodyClientHeight: body.clientHeight,
          bodyText: body.textContent || "",
          hasUsageBadge: Boolean(card.querySelector(".pisario-badge-usage")),
          hasReplaceBtn: Boolean(card.querySelector(".pisario-btn-secondary")),
          hasGoogleLink: Boolean(card.querySelector(".pisario-link-btn:not([hidden])"))
        };
      })()`);
    }

    before(async () => {
      server = await startPageTestServer(EXT_ROOT);
      pageSession = await launchTestPageSession(CHROME_BINARY, `${server.origin}/__test__/page.html`);
      await setViewport(VIEWPORT_W, VIEWPORT_H);
      await pageSession.setColorScheme("light");
    });

    after(async () => {
      if (pageSession) await pageSession.close();
      if (server) await server.close();
    });

    it("a–f) ověří výchozí stav bez překryvu, zvětšení tažením, zachování při přepnutí šablony, zmenšení s posuvníkem, ořez k viewportu a reset dvojklikem", async () => {
      await openSamplePopover("req-v112-flow");
      const initial = await readPopoverMetrics();
      assert.ok(initial, "Čtecí bublina se musí vykreslit");

      // a) Výchozí stav Čtecí bubliny
      assert.ok(Math.abs(initial.card.width - 520) <= 2, `Výchozí šířka má být ~520px, je ${initial.card.width}px`);
      assert.equal(initial.dataResized, null, "Výchozí bublina nesmí mít data-resized");
      assert.equal(initial.dataNarrow, null, "Výchozí bublina nesmí mít data-narrow");
      assert.ok(initial.card.height <= 461, `Výchozí výška přesáhla 460px: ${initial.card.height}px`);
      assert.equal(initial.hasUsageBadge, true);
      assert.equal(initial.hasReplaceBtn, true);
      assert.equal(initial.hasGoogleLink, true);
      assert.ok(initial.footer.height <= 48, `Patička se ve výchozím stavu zalomila: ${initial.footer.height}px`);
      assert.ok(initial.meta.right <= initial.actions.left + 1, "Meta štítky se překrývají s akcemi patičky");
      assert.ok(initial.handle, "Chybí rohový úchyt .pisario-resize-handle");
      assert.equal(initial.handleAttrs.role, "separator");
      assert.equal(initial.handleAttrs.tabindex, "0");
      assert.ok(
        rectsDisjoint(initial.copy, initial.handle, 1) && initial.copy.right <= initial.handle.left + 1,
        `Hitbox tlačítka Kopírovat (${JSON.stringify(initial.copy)}) se překrývá s úchytem (${JSON.stringify(initial.handle)})`
      );

      await captureViewportScreenshot(pageSession, "v112-popover-default-light.png");

      // Ne-připnutá bublina nesmí zmizet při prostém kliku na resize úchyt
      assert.equal(initial.pinAriaPressed, "false");
      await dispatchMouseClick(pageSession, initial.handleCenter.x, initial.handleCenter.y, 1);
      await new Promise((r) => setTimeout(r, 40));
      const afterHandleClick = await readPopoverMetrics();
      assert.ok(afterHandleClick, "Kliknutí na .pisario-resize-handle nesmí zavřít nepřipnutou bublinu");

      // b) Reálné tažení myší zvětší bublinu NAD výchozí limity (~700x540px) a zachová left/top
      const targetWidth = 700;
      const targetHeight = 540;
      const growDx = Math.round(targetWidth - initial.card.width);
      const growDy = Math.round(targetHeight - initial.card.height);
      await dispatchMouseDrag(
        pageSession,
        initial.handleCenter.x,
        initial.handleCenter.y,
        initial.handleCenter.x + growDx,
        initial.handleCenter.y + growDy
      );

      const expanded = await readPopoverMetrics();
      assert.ok(expanded, "Tažení úchytu nesmí zavřít nepřipnutou bublinu");
      assert.equal(expanded.dataResized, "true");
      assert.equal(expanded.dataNarrow, null);
      assert.equal(expanded.dataResizing, null);
      assert.ok(expanded.card.width > 520, `Rozšířená šířka musí překročit 520px, je ${expanded.card.width}px`);
      assert.ok(expanded.card.height > 460, `Rozšířená výška musí překročit 460px, je ${expanded.card.height}px`);
      assert.ok(Math.abs(expanded.card.width - targetWidth) <= 6, `Očekávána šířka ~${targetWidth}px, je ${expanded.card.width}px`);
      assert.ok(Math.abs(expanded.card.height - targetHeight) <= 6, `Očekávána výška ~${targetHeight}px, je ${expanded.card.height}px`);
      assert.ok(Math.abs(expanded.card.left - initial.card.left) <= 2, `left se nesmí posunout: ${initial.card.left} -> ${expanded.card.left}`);
      assert.ok(Math.abs(expanded.card.top - initial.card.top) <= 2, `top se nesmí posunout: ${initial.card.top} -> ${expanded.card.top}`);

      await captureViewportScreenshot(pageSession, "v112-popover-resized-large-light.png");

      // e) Přepnutí šablony přes .pisario-select zachová vlastní rozměry i pozici
      await pageSession.evalJson(`(async () => {
        const origSend = window.chrome.runtime.sendMessage.bind(window.chrome.runtime);
        window.chrome.runtime.sendMessage = async (msg) => {
          if (msg?.type === "PISARIO_RERUN_POPOVER") {
            return {
              ok: true,
              result: ${JSON.stringify(SWITCHED_SAMPLE_TEXT)},
              templateId: msg.templateId,
              profileName: "Lokální Ollama",
              usedFallback: false,
              usageSummary: ${JSON.stringify(SAMPLE_USAGE)},
              googleTranslateUrl: ${JSON.stringify(SAMPLE_GOOGLE_URL)}
            };
          }
          return origSend(msg);
        };
        try {
          const shadow = document.getElementById("pisario-root").shadowRoot;
          const select = shadow.querySelector(".pisario-select");
          select.value = "writing-assistant";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          await new Promise((r) => setTimeout(r, 90));
        } finally {
          window.chrome.runtime.sendMessage = origSend;
        }
      })()`);

      const afterSwitch = await readPopoverMetrics();
      assert.ok(afterSwitch);
      assert.ok(afterSwitch.bodyText.includes("Přepnutý výsledek z druhé šablony"));
      assert.equal(afterSwitch.dataResized, "true");
      assert.ok(
        Math.abs(afterSwitch.card.width - expanded.card.width) <= 2,
        `Přepnutí šablony změnilo šířku: ${expanded.card.width} -> ${afterSwitch.card.width}`
      );
      assert.ok(
        Math.abs(afterSwitch.card.height - expanded.card.height) <= 2,
        `Přepnutí šablony změnilo výšku: ${expanded.card.height} -> ${afterSwitch.card.height}`
      );
      assert.ok(
        Math.abs(afterSwitch.card.left - expanded.card.left) <= 2,
        `Přepnutí šablony změnilo left: ${expanded.card.left} -> ${afterSwitch.card.left}`
      );
      assert.ok(
        Math.abs(afterSwitch.card.top - expanded.card.top) <= 2,
        `Přepnutí šablony změnilo top: ${expanded.card.top} -> ${afterSwitch.card.top}`
      );

      // c) Zmenšení doleva a nahoru -> clamp na ~320x160px, data-narrow="true", posuvník těla, Kopírovat uvnitř a klikatelné
      await dispatchMouseDrag(
        pageSession,
        afterSwitch.handleCenter.x,
        afterSwitch.handleCenter.y,
        Math.max(12, afterSwitch.handleCenter.x - 520),
        Math.max(12, afterSwitch.handleCenter.y - 520)
      );

      const shrunk = await readPopoverMetrics();
      assert.ok(shrunk);
      assert.equal(shrunk.dataResized, "true");
      assert.equal(shrunk.dataNarrow, "true");
      assert.ok(Math.abs(shrunk.card.width - 320) <= 2, `Min. šířka má být ~320px, je ${shrunk.card.width}px`);
      assert.ok(Math.abs(shrunk.card.height - 160) <= 2, `Min. výška má být ~160px, je ${shrunk.card.height}px`);
      assert.ok(
        shrunk.bodyClientHeight > 0 && shrunk.bodyScrollHeight > shrunk.bodyClientHeight,
        `Tělo bubliny musí scrollovat: scrollHeight=${shrunk.bodyScrollHeight}, clientHeight=${shrunk.bodyClientHeight}`
      );
      assert.ok(
        shrunk.copy.left >= shrunk.card.left - 1 &&
          shrunk.copy.right <= shrunk.card.right + 1 &&
          shrunk.copy.top >= shrunk.card.top - 1 &&
          shrunk.copy.bottom <= shrunk.card.bottom + 1,
        `Tlačítko Kopírovat přetéká kartu: copy=${JSON.stringify(shrunk.copy)}, card=${JSON.stringify(shrunk.card)}`
      );
      assert.ok(
        rectsDisjoint(shrunk.copy, shrunk.handle, 1),
        `V úzkém režimu se Kopírovat překrývá s úchytem: copy=${JSON.stringify(shrunk.copy)}, handle=${JSON.stringify(shrunk.handle)}`
      );

      // Ověř reálnou klikatelnost tlačítka Kopírovat v úzkém režimu (bez ořezu)
      const copyHit = await pageSession.evalJson(`(() => {
        const shadow = document.getElementById("pisario-root").shadowRoot;
        const copyBtn = shadow.querySelector(".pisario-btn-primary");
        const r = copyBtn.getBoundingClientRect();
        const cx = Math.round(r.left + r.width / 2);
        const cy = Math.round(r.top + r.height / 2);
        const hit = shadow.elementFromPoint(cx, cy);
        window.__pisarioCopyClicked = 0;
        copyBtn.addEventListener("click", () => { window.__pisarioCopyClicked += 1; }, { once: true });
        return { cx, cy, hitsCopyBtn: hit === copyBtn || copyBtn.contains(hit) };
      })()`);
      assert.equal(copyHit.hitsCopyBtn, true, "Střed tlačítka Kopírovat musí být přímo klikatelný");
      await dispatchMouseClick(pageSession, copyHit.cx, copyHit.cy, 1);
      await new Promise((r) => setTimeout(r, 40));
      const copyClicks = await pageSession.evalJson(`window.__pisarioCopyClicked`);
      assert.equal(copyClicks, 1, "Kliknutí myší na Kopírovat v úzkém režimu musí spustit click handler");

      // Screenshot 3: zmenšená úzká Čtecí bublina v tmavém motivu (1280x800)
      await pageSession.setColorScheme("dark");
      await captureViewportScreenshot(pageSession, "v112-popover-resized-narrow-dark.png");
      await pageSession.setColorScheme("light");

      // d) Tažení za pravý a dolní okraj viewportu se ořeže na innerWidth - 12 a innerHeight - 12
      const beforeClampDrag = await readPopoverMetrics();
      await dispatchMouseDrag(
        pageSession,
        beforeClampDrag.handleCenter.x,
        beforeClampDrag.handleCenter.y,
        VIEWPORT_W + 240,
        VIEWPORT_H + 240
      );

      const edgeClamped = await readPopoverMetrics();
      assert.ok(edgeClamped);
      assert.ok(edgeClamped.card.right <= VIEWPORT_W - 12 + 1, `Pravý okraj překročil viewport-12: ${edgeClamped.card.right}`);
      assert.ok(edgeClamped.card.bottom <= VIEWPORT_H - 12 + 1, `Dolní okraj překročil viewport-12: ${edgeClamped.card.bottom}`);
      assert.ok(edgeClamped.card.right >= VIEWPORT_W - 12 - 3, `Bublina nedosáhla pravého limitu: ${edgeClamped.card.right}`);
      assert.ok(edgeClamped.card.bottom >= VIEWPORT_H - 12 - 3, `Bublina nedosáhla dolního limitu: ${edgeClamped.card.bottom}`);

      // Ořez při zmenšení okna prohlížeče (window resize -> keepInViewport)
      await setViewport(760, 500);
      await new Promise((r) => setTimeout(r, 80));
      const afterViewportShrink = await readPopoverMetrics();
      assert.ok(afterViewportShrink.card.right <= 760 - 12 + 1, `Po resize okna přetekla šířka: ${afterViewportShrink.card.right}`);
      assert.ok(afterViewportShrink.card.bottom <= 500 - 12 + 1, `Po resize okna přetekla výška: ${afterViewportShrink.card.bottom}`);
      await setViewport(VIEWPORT_W, VIEWPORT_H);
      await new Promise((r) => setTimeout(r, 60));

      // f) Dvojklik na .pisario-resize-handle obnoví výchozí automatické rozměry
      const beforeDblClick = await readPopoverMetrics();
      await dispatchDoubleClick(pageSession, beforeDblClick.handleCenter.x, beforeDblClick.handleCenter.y);

      const afterReset = await readPopoverMetrics();
      assert.ok(afterReset, "Dvojklik na úchyt nesmí bublinu zavřít");
      assert.equal(afterReset.dataResized, null, "Po dvojkliku musí zmizet data-resized");
      assert.equal(afterReset.dataNarrow, null, "Po dvojkliku musí zmizet data-narrow");
      assert.equal(afterReset.inlineWidth, "");
      assert.equal(afterReset.inlineHeight, "");
      assert.ok(Math.abs(afterReset.card.width - 520) <= 2, `Po resetu má být šířka ~520px, je ${afterReset.card.width}px`);
      assert.ok(afterReset.card.height <= 461, `Po resetu má být výška <= 460px, je ${afterReset.card.height}px`);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("g–h) ověří změnu velikosti klávesnicí (ArrowRight/ArrowDown/Home/Escape) a WCAG kontrast i viditelnost úchytu v light i dark režimu", async () => {
      await openSamplePopover("req-v112-kbd-contrast");

      // h) Kontrast a viditelnost úchytu ve světlém i tmavém režimu
      for (const scheme of ["light", "dark"]) {
        await pageSession.setColorScheme(scheme);
        await new Promise((r) => setTimeout(r, 40));
        const audit = await pageSession.evalJson(`(() => {
          ${CONTRAST_HELPER_FN}
          const shadow = document.getElementById("pisario-root").shadowRoot;
          const card = shadow.querySelector(".pisario-popover");
          const handle = card.querySelector(".pisario-resize-handle");
          const hs = getComputedStyle(handle);
          const ha = getComputedStyle(handle, "::after");
          const hr = handle.getBoundingClientRect();
          return {
            brand: contrastRatio(card.querySelector(".pisario-brand")),
            body: contrastRatio(card.querySelector(".pisario-popover-body")),
            usageBadge: contrastRatio(card.querySelector(".pisario-badge-usage")),
            replaceBtn: contrastRatio(card.querySelector(".pisario-btn-secondary")),
            googleLink: contrastRatio(card.querySelector(".pisario-link-btn")),
            copyBtn: contrastRatio(card.querySelector(".pisario-btn-primary")),
            handleWidth: Math.round(hr.width),
            handleHeight: Math.round(hr.height),
            handleCursor: hs.cursor,
            afterContent: ha.content,
            afterBgImage: ha.backgroundImage,
            afterOpacity: Number.parseFloat(ha.opacity)
          };
        })()`);

        assert.ok(audit.brand >= 4.5, `Kontrast .pisario-brand (${scheme}): ${audit.brand}`);
        assert.ok(audit.body >= 4.5, `Kontrast .pisario-popover-body (${scheme}): ${audit.body}`);
        assert.ok(audit.usageBadge >= 4.5, `Kontrast .pisario-badge-usage (${scheme}): ${audit.usageBadge}`);
        assert.ok(audit.replaceBtn >= 4.5, `Kontrast .pisario-btn-secondary (${scheme}): ${audit.replaceBtn}`);
        assert.ok(audit.googleLink >= 4.5, `Kontrast .pisario-link-btn (${scheme}): ${audit.googleLink}`);
        assert.ok(audit.copyBtn >= 4.5, `Kontrast .pisario-btn-primary (${scheme}): ${audit.copyBtn}`);
        assert.equal(audit.handleWidth, 18, `Šířka úchytu (${scheme})`);
        assert.equal(audit.handleHeight, 18, `Výška úchytu (${scheme})`);
        assert.equal(audit.handleCursor, "nwse-resize");
        assert.notEqual(audit.afterContent, "none");
        assert.match(audit.afterBgImage, /linear-gradient/i);
        assert.ok(audit.afterOpacity >= 0.5, `Viditelnost ::after úchytu (${scheme}): ${audit.afterOpacity}`);
      }
      await pageSession.setColorScheme("light");

      // g) Klávesová změna velikosti na zaměřeném .pisario-resize-handle
      const beforeKbd = await readPopoverMetrics();
      await pageSession.evalJson(`(() => {
        const shadow = document.getElementById("pisario-root").shadowRoot;
        shadow.querySelector(".pisario-resize-handle").focus();
      })()`);

      await dispatchKey(pageSession, "ArrowRight", "ArrowRight", 39);
      await dispatchKey(pageSession, "ArrowRight", "ArrowRight", 39);
      await dispatchKey(pageSession, "ArrowDown", "ArrowDown", 40);
      await dispatchKey(pageSession, "ArrowDown", "ArrowDown", 40);

      const afterGrow = await readPopoverMetrics();
      assert.equal(afterGrow.dataResized, "true");
      assert.ok(
        Math.abs(afterGrow.card.width - (beforeKbd.card.width + 40)) <= 2,
        `ArrowRight 2× měl zvětšit šířku o 40px: ${beforeKbd.card.width} -> ${afterGrow.card.width}`
      );
      assert.ok(
        Math.abs(afterGrow.card.height - (beforeKbd.card.height + 40)) <= 2,
        `ArrowDown 2× měl zvětšit výšku o 40px: ${beforeKbd.card.height} -> ${afterGrow.card.height}`
      );

      await dispatchKey(pageSession, "ArrowLeft", "ArrowLeft", 37);
      await dispatchKey(pageSession, "ArrowUp", "ArrowUp", 38);
      const afterStepBack = await readPopoverMetrics();
      assert.ok(Math.abs(afterStepBack.card.width - (afterGrow.card.width - 20)) <= 2);
      assert.ok(Math.abs(afterStepBack.card.height - (afterGrow.card.height - 20)) <= 2);

      // Home vrátí výchozí velikost
      await dispatchKey(pageSession, "Home", "Home", 36);
      const afterHome = await readPopoverMetrics();
      assert.ok(afterHome, "Klávesa Home nesmí bublinu zavřít");
      assert.equal(afterHome.dataResized, null);
      assert.equal(afterHome.dataNarrow, null);
      assert.ok(Math.abs(afterHome.card.width - 520) <= 2);

      // Escape nad zaměřeným úchytem stále zavře bublinu
      await dispatchKey(pageSession, "Escape", "Escape", 27);
      const afterEsc = await readPopoverMetrics();
      assert.equal(afterEsc, null, "Klávesa Escape musí zavřít čtecí bublinu i při zaměřeném resize úchytu");
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
  }
);
