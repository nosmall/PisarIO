/**
 * Živé Chrome CDP regresní testy pro PísařIO v1.7.1:
 * - širší a kompaktnější rozbalené menu pilulky (.pisario-sel-menu)
 * - přesun nabídky pilulky tažením za hlavičku (.pisario-sel-header) vč. sevření do viewportu
 * - odolnost kliknutí na šablonu proti SPA stránce, která při pointerdown maže výběr / bere fokus
 * - plný E2E průchod reálným MV3 rozšířením (selection-pill -> background -> content -> AI přepis)
 *
 * Spuštění: node --test ./tests/v17-pill-interactions.test.mjs
 */
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { STORAGE_KEY } from "../pisario-extension/src/core/defaults.js";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";
import { OVERLAY_SHADOW_EXPR, cdpKey, cdpModifiers } from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const CHROME_BINARY = findChromiumBinary();

async function dispatchClick(session, x, y) {
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await session.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    clickCount: 1
  });
  await session.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1
  });
}

async function waitForShadow(session, selector, timeoutMs = 2000) {
  // Closed Shadow DOM: reference je jen v izolovaném světě content scriptu rozšíření
  return session.evalIsolatedJson(`(async () => {
    const deadline = Date.now() + ${timeoutMs};
    while (Date.now() < deadline) {
      const el = ${OVERLAY_SHADOW_EXPR}?.querySelector(${JSON.stringify(selector)});
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return { found: true, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        }
      }
      await new Promise((res) => setTimeout(res, 25));
    }
    return { found: false };
  })()`);
}

describe(
  "PísařIO v1.7.1 • Regresní CDP E2E testy šířky, kompaktnosti, drag & drop a reálného kliknutí v MV3",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let aiServer;
    let pageServer;
    let extSession;
    let aiRequests = [];

    before(async () => {
      aiServer = http.createServer((req, res) => {
        if (req.url?.includes("/chat/completions")) {
          let body = "";
          req.on("data", (chunk) => { body += chunk; });
          req.on("end", () => {
            aiRequests.push(body);
            res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: "Tohle obnovit nepůjde – soubory chybí." } }]
              })
            );
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise((resolve) => aiServer.listen(0, "127.0.0.1", resolve));

      pageServer = http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html lang="cs">
<head>
  <meta charset="UTF-8" />
  <title>PísařIO v1.7.1 • SPA Test</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 36px; margin: 0; background: #f1f5f9; }
    .card { max-width: 720px; background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 20px; }
    textarea, #ce { width: 100%; font: 15px/1.5 system-ui, sans-serif; padding: 10px; border: 1px solid #cbd5e1; border-radius: 8px; box-sizing: border-box; }
    #ce { min-height: 70px; margin-bottom: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <div id="ce" contenteditable="true">tohle obnovit nepujde .. ty soubory jsou pryc a doplnit popis</div>
    <textarea id="ta" rows="3">tohle obnovit nepujde .. ty soubory jsou pryc a doplnit popis</textarea>
  </div>
  <script>
    // Simulace agresivního SPA editoru, který při pointerdown mimo editor zruší výběr a fokus
    window.__hostClearOnPointerDown = false;
    document.addEventListener("pointerdown", (evt) => {
      if (!window.__hostClearOnPointerDown) return;
      const ce = document.getElementById("ce");
      const ta = document.getElementById("ta");
      if (!ce.contains(evt.target) && evt.target !== ta) {
        window.getSelection()?.removeAllRanges();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }
    }, true);
  </script>
</body>
</html>`);
      });
      await new Promise((resolve) => pageServer.listen(0, "127.0.0.1", resolve));

      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
      const aiPort = aiServer.address().port;
      await extSession.evalJson(`(async () => {
        const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
        const s = bag[${JSON.stringify(STORAGE_KEY)}];
        s.profiles[0].baseUrl = "http://127.0.0.1:${aiPort}/v1";
        s.profiles[0].model = "mock-model";
        s.profiles[0].enabled = true;
        s.templates[0].title = "Psaní – oprava gramatiky, stylistiky a překlepů";
        s.templates[0].shortcut = "Alt+T";
        await chrome.storage.local.set({ [${JSON.stringify(STORAGE_KEY)}]: s });
        await new Promise((r) => setTimeout(r, 200));
      })()`);
    });

    after(async () => {
      if (extSession) await extSession.close();
      pageServer?.closeAllConnections?.();
      aiServer?.closeAllConnections?.();
      if (pageServer) await new Promise((r) => pageServer.close(r));
      if (aiServer) await new Promise((r) => aiServer.close(r));
    });

    it("zobrazí širší kompaktní menu, umožní jeho přesun tažením a spustí AI přepis i při SPA zrušení výběru", async () => {
      aiRequests = [];
      const pagePort = pageServer.address().port;
      await extSession.send("Page.navigate", { url: `http://127.0.0.1:${pagePort}/` });
      await new Promise((r) => setTimeout(r, 900));

      // 1. Označení textu v contenteditable a otevření nabídky pilulky
      const selPos = await extSession.evalJson(`(() => {
        const ce = document.getElementById("ce");
        ce.focus();
        const r = document.createRange();
        r.setStart(ce.firstChild, 0);
        r.setEnd(ce.firstChild, 45);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        const rect = r.getBoundingClientRect();
        return { x: rect.right, y: rect.bottom - 2 };
      })()`);
      await extSession.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: selPos.x, y: selPos.y });
      await extSession.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: selPos.x,
        y: selPos.y,
        button: "left",
        clickCount: 1
      });

      const trigger = await waitForShadow(extSession, ".pisario-sel-trigger");
      assert.equal(trigger.found, true, "Plovoucí ikona se má zobrazit.");

      await dispatchClick(extSession, trigger.left + trigger.width / 2, trigger.top + trigger.height / 2);
      const menuBefore = await waitForShadow(extSession, ".pisario-sel-menu");
      assert.equal(menuBefore.found, true, "Menu pilulky se má otevřít.");

      // 2. Ověření větší šířky a kompaktní výšky hlavičky, položek i patičky
      const metrics = await extSession.evalIsolatedJson(`(() => {
        const shadow = ${OVERLAY_SHADOW_EXPR};
        const menu = shadow.querySelector(".pisario-sel-menu").getBoundingClientRect();
        const header = shadow.querySelector(".pisario-sel-header").getBoundingClientRect();
        const item = shadow.querySelector(".pisario-sel-item").getBoundingClientRect();
        const footer = shadow.querySelector(".pisario-sel-footer").getBoundingClientRect();
        const hasDragHandle = Boolean(shadow.querySelector(".pisario-sel-header .pisario-drag-handle"));
        return {
          menuWidth: menu.width,
          headerHeight: header.height,
          itemHeight: item.height,
          footerHeight: footer.height,
          hasDragHandle,
          headerCenter: { x: header.left + header.width / 2, y: header.top + header.height / 2 }
        };
      })()`);

      assert.ok(metrics.menuWidth >= 340, `Menu má být širší (>= 340 px), je ${metrics.menuWidth} px`);
      assert.ok(metrics.headerHeight <= 32, `Hlavička má být kompaktní (<= 32 px), je ${metrics.headerHeight} px`);
      assert.ok(metrics.itemHeight <= 30, `Položka šablony má být kompaktní (<= 30 px), je ${metrics.itemHeight} px`);
      assert.ok(metrics.footerHeight <= 32, `Patička má být kompaktní (<= 32 px), je ${metrics.footerHeight} px`);
      assert.equal(metrics.hasDragHandle, true);

      // 3. Přesun menu tažením za hlavičku
      const startX = metrics.headerCenter.x;
      const startY = metrics.headerCenter.y;
      await extSession.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: startX, y: startY });
      await extSession.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: startX,
        y: startY,
        button: "left",
        clickCount: 1
      });
      await extSession.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: startX + 110,
        y: startY + 65,
        buttons: 1
      });
      await extSession.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: startX + 110,
        y: startY + 65,
        button: "left",
        clickCount: 1
      });
      await new Promise((r) => setTimeout(r, 80));

      const menuAfterDrag = await waitForShadow(extSession, ".pisario-sel-menu", 800);
      assert.equal(menuAfterDrag.found, true, "Menu musí po přesunu zůstat otevřené.");
      assert.ok(menuAfterDrag.left - menuBefore.left >= 80, "Menu se mělo posunout doprava.");
      assert.ok(menuAfterDrag.top - menuBefore.top >= 45, "Menu se mělo posunout dolů.");

      // 4. Zapni agresivní SPA capture listener (ruší výběr a fokus při pointerdown) a klikni na 1. šablonu
      await extSession.evalJson(`window.__hostClearOnPointerDown = true;`);
      const firstItem = await waitForShadow(extSession, '.pisario-sel-item[data-template-id="writing-assistant"]');
      assert.equal(firstItem.found, true);

      await dispatchClick(extSession, firstItem.left + firstItem.width / 2, firstItem.top + firstItem.height / 2);

      const finalText = await extSession.evalJson(`(async () => {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const text = document.getElementById("ce").innerText;
          if (text.includes("Tohle obnovit nepůjde")) return text;
          await new Promise((r) => setTimeout(r, 40));
        }
        return document.getElementById("ce").innerText;
      })()`);

      assert.equal(aiRequests.length, 1, "Kliknutí na šablonu v pilulce musí spustit reálný AI požadavek.");
      assert.match(finalText, /Tohle obnovit nepůjde – soubory chybí\./);
      assert.match(finalText, /a doplnit popis/);

      // 5. Totéž v <textarea> s aktivním SPA blur/clear capture listenerem
      const taSel = await extSession.evalJson(`(() => {
        const ta = document.getElementById("ta");
        ta.focus();
        ta.setSelectionRange(0, 45);
        const r = ta.getBoundingClientRect();
        return { x: r.left + 220, y: r.top + 16 };
      })()`);
      await extSession.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: taSel.x, y: taSel.y });
      await extSession.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: taSel.x,
        y: taSel.y,
        button: "left",
        clickCount: 1
      });

      const taTrigger = await waitForShadow(extSession, ".pisario-sel-trigger");
      assert.equal(taTrigger.found, true);
      await dispatchClick(extSession, taTrigger.left + taTrigger.width / 2, taTrigger.top + taTrigger.height / 2);
      const taItem = await waitForShadow(extSession, '.pisario-sel-item[data-template-id="writing-assistant"]');
      assert.equal(taItem.found, true);
      await dispatchClick(extSession, taItem.left + taItem.width / 2, taItem.top + taItem.height / 2);

      const taFinal = await extSession.evalJson(`(async () => {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const val = document.getElementById("ta").value;
          if (val.includes("Tohle obnovit nepůjde")) return val;
          await new Promise((r) => setTimeout(r, 40));
        }
        return document.getElementById("ta").value;
      })()`);

      assert.equal(aiRequests.length, 2, "Kliknutí na šablonu musí spustit AI i pro <textarea>.");
      assert.match(taFinal, /^Tohle obnovit nepůjde – soubory chybí\. a doplnit popis$/);

      // 6. Ověření spotřebování snapshotu: následné spuštění zkratkou Alt+T bez označení zpracuje celé pole (ne starý výřez)
      await extSession.evalJson(`(() => {
        const ta = document.getElementById("ta");
        ta.focus();
        ta.setSelectionRange(0, 0);
      })()`);
      await cdpKey(extSession.send, { key: "t", code: "KeyT", keyCode: 84, modifiers: cdpModifiers({ alt: true }) });
      const taFullReplaced = await extSession.evalJson(`(async () => {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const val = document.getElementById("ta").value;
          if (val === "Tohle obnovit nepůjde – soubory chybí.") return val;
          await new Promise((r) => setTimeout(r, 40));
        }
        return document.getElementById("ta").value;
      })()`);
      assert.equal(aiRequests.length, 3);
      assert.equal(taFullReplaced, "Tohle obnovit nepůjde – soubory chybí.");
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);
