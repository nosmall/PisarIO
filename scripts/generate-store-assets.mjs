/**
 * Zero-dependency generátor grafických podkladů pro Google Chrome Web Store (Node.js 20+).
 * Používá lokální headless Chrome/Edge přes CDP a čistý PNG převodník z `./png-store-codec.mjs`.
 *
 * Výstupy (výchozí složka dist/store-assets/):
 *   0. store-icon-128x128.png              (128x128 RGBA PNG: 96x96 ikona + 16px průhledný okraj)
 *   1. 01-inline-and-bubble-1280x800.png   (1280x800, 24-bit RGB PNG)
 *   2. 02-profiles-fallback-1280x800.png   (1280x800, 24-bit RGB PNG)
 *   3. 03-templates-shortcuts-1280x800.png (1280x800, 24-bit RGB PNG)
 *   4. 04-ai-stats-1280x800.png            (1280x800, 24-bit RGB PNG)
 *   5. 05-backup-sync-1280x800.png         (1280x800, 24-bit RGB PNG)
 *   6. promo-small-440x280.png             (440x280, 24-bit RGB PNG)
 *   7. promo-marquee-1400x560.png          (1400x560, 24-bit RGB PNG)
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "../tests/helpers/cdp-options-harness.mjs";
import { launchTestPageSession } from "../tests/helpers/cdp-page-harness.mjs";
import {
  convertPngToRgb24,
  readPngMetadata,
  renderStoreIcon128
} from "./png-store-codec.mjs";
import {
  buildArticleDemoHtml,
  buildDemoFxState,
  buildDemoOptionsSettings,
  buildDemoUsageStats,
  buildMarqueeTileHtml,
  buildPromoTileHtml
} from "./store-assets-fixtures.mjs";

export { convertPngToRgb24, readPngMetadata, renderStoreIcon128 };

const SCREENSHOT_W = 1280;
const SCREENSHOT_H = 800;
const PROMO_W = 440;
const PROMO_H = 280;
const MARQUEE_W = 1400;
const MARQUEE_H = 560;

const LEGACY_ASSET_FILES = ["04-backup-sync-1280x800.png"];

async function startAssetDemoServer(extDir, promoHtml, marqueeHtml) {
  const root = path.resolve(extDir);
  const articleHtml = buildArticleDemoHtml();

  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || "/").split("?")[0]);
    if (clean === "/demo-article.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(articleHtml);
      return;
    }
    if (clean === "/promo.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(promoHtml);
      return;
    }
    if (clean === "/promo-marquee.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(marqueeHtml);
      return;
    }
    const rel = clean.replace(/^\/+/, "");
    const full = path.resolve(root, rel);
    if (!full.startsWith(`${root}${path.sep}`) || !fs.existsSync(full)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
    fs.createReadStream(full).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

async function captureExactRgb24Png(session, width, height) {
  await session.send("Page.bringToFront");
  await new Promise((resolve) => setTimeout(resolve, 120));
  const { data } = await session.send(
    "Page.captureScreenshot",
    {
      format: "png",
      captureBeyondViewport: false
    },
    30000
  );
  const rgbBuf = convertPngToRgb24(Buffer.from(data, "base64"));
  const meta = readPngMetadata(rgbBuf);
  if (meta.width !== width || meta.height !== height) {
    throw new Error(
      `Neočekávané rozměry zachyceného screenshotu (${meta.width}x${meta.height} != ${width}x${height}).`
    );
  }
  return rgbBuf;
}

async function captureArticleAndPromo(chromePath, extDir, storeIconPng, outDir) {
  const iconDataUri = `data:image/png;base64,${storeIconPng.toString("base64")}`;
  const server = await startAssetDemoServer(
    extDir,
    buildPromoTileHtml(iconDataUri),
    buildMarqueeTileHtml(iconDataUri)
  );

  try {
    const articleSession = await launchTestPageSession(chromePath, `${server.origin}/demo-article.html`);
    try {
      await articleSession.setColorScheme("light");
      await articleSession.send("Emulation.setDeviceMetricsOverride", {
        width: SCREENSHOT_W,
        height: SCREENSHOT_H,
        deviceScaleFactor: 1,
        mobile: false
      });

      await articleSession.evalJson(`(async () => {
        const templates = [
          { id: "writing-assistant", title: "Psaní – úprava a doplnění", isDefault: true },
          { id: "quick-translate-cz-en", title: "Přeložit CZ ↔ EN (bez AI)", isDefault: false },
          { id: "translate-smart-cz-en", title: "Přeložit CZ ↔ EN (AI)", isDefault: false },
          { id: "format-structured", title: "Zpřehlednit a naformátovat", isDefault: false },
          { id: "shorten-clear", title: "Zkrátit a shrnout", isDefault: false }
        ];

        const p1 = document.getElementById("article-p1");
        const r1 = document.createRange();
        r1.selectNodeContents(p1);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r1);

        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: "shot-inline-1",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT",
          requestId: "shot-inline-1",
          readonlyMode: "inline",
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit CZ ↔ EN (AI)",
          availableTemplates: templates,
          profileName: "Gemini 3.5 Flash Lite",
          usedFallback: false,
          usageSummary: {
            label: "0,01 Kč • 218 tok • 0,5 s",
            tooltip: "Vstup 124 tok • Výstup 94 tok • Odezva 0,5 s"
          },
          result: "Moderní rozšíření prohlížeče zvládnou korektury i překlady přímo na vaší lokální instanci Ollamy nebo rychlých modelech OpenRouter se striktní ochranou soukromí a nízkou latencí."
        });

        await new Promise((r) => setTimeout(r, 100));

        const p2 = document.getElementById("article-p2");
        const r2 = document.createRange();
        r2.selectNodeContents(p2);
        sel.removeAllRanges();
        sel.addRange(r2);

        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT",
          requestId: "shot-bubble-2",
          blacklist: [],
          limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT",
          requestId: "shot-bubble-2",
          readonlyMode: "popover",
          templateId: "quick-translate-cz-en",
          templateTitle: "Přeložit CZ ↔ EN (bez AI)",
          availableTemplates: templates,
          profileName: "Chrome lokální (offline)",
          usedFallback: false,
          googleTranslateUrl: "https://translate.google.com/?sl=en&tl=cs&text=Quick+translation&op=translate",
          result: "Vestavěný rychlý překlad funguje offline hned po instalaci bez API klíče, zatímco roztahovatelná čtecí bublina drží překlad připnutý vedle původního odstavce."
        });

        sel.removeAllRanges();
        await new Promise((r) => setTimeout(r, 100));

        const shadow = globalThis.PisarContentBridge?.overlay?.shadow;
        shadow?.querySelector(".pisario-pin-btn")?.click();

        const popover = shadow?.querySelector(".pisario-popover");
        if (popover) {
          popover.style.width = "486px";
          popover.style.left = "684px";
          popover.style.top = "498px";
        }

        document.querySelector(".pisario-inline-replaced")?.click();
        shadow?.querySelector(".pisario-toast")?.remove();

        await new Promise((r) => setTimeout(r, 120));
        return true;
      })()`);

      const pngBuf = await captureExactRgb24Png(articleSession, SCREENSHOT_W, SCREENSHOT_H);
      fs.writeFileSync(path.join(outDir, "01-inline-and-bubble-1280x800.png"), pngBuf);
    } finally {
      await articleSession.close();
    }

    const promoSession = await launchTestPageSession(chromePath, `${server.origin}/promo.html`);
    try {
      await promoSession.send("Emulation.setDeviceMetricsOverride", {
        width: PROMO_W,
        height: PROMO_H,
        deviceScaleFactor: 1,
        mobile: false
      });
      const promoPng = await captureExactRgb24Png(promoSession, PROMO_W, PROMO_H);
      fs.writeFileSync(path.join(outDir, "promo-small-440x280.png"), promoPng);
    } finally {
      await promoSession.close();
    }

    const marqueeSession = await launchTestPageSession(chromePath, `${server.origin}/promo-marquee.html`);
    try {
      await marqueeSession.send("Emulation.setDeviceMetricsOverride", {
        width: MARQUEE_W,
        height: MARQUEE_H,
        deviceScaleFactor: 1,
        mobile: false
      });
      const marqueePng = await captureExactRgb24Png(marqueeSession, MARQUEE_W, MARQUEE_H);
      fs.writeFileSync(path.join(outDir, "promo-marquee-1400x560.png"), marqueePng);
    } finally {
      await marqueeSession.close();
    }
  } finally {
    await server.close();
  }
}

async function applyShotPageStyle(session, cssText) {
  await session.evalJson(`(() => {
    document.getElementById("pisario-shot-page")?.remove();
    const css = ${JSON.stringify(cssText || "")};
    if (!css) return true;
    const style = document.createElement("style");
    style.id = "pisario-shot-page";
    style.textContent = css;
    document.head.appendChild(style);
    return true;
  })()`);
}

async function captureOptionsScreenshots(chromePath, extDir, outDir) {
  const session = await launchUnpackedExtensionOptionsSession(chromePath, extDir);
  try {
    await session.send("Page.bringToFront");
    await session.setViewportAndTheme({
      width: SCREENSHOT_W,
      height: SCREENSHOT_H,
      colorScheme: "light"
    });

    const now = new Date();
    const demoSettings = buildDemoOptionsSettings();
    const demoUsageStats = buildDemoUsageStats(now);
    const demoFxState = buildDemoFxState(now);
    const nowIso = now.toISOString();

    await session.evalJson(`(async () => {
      await chrome.storage.local.set({
        pisario_settings: ${JSON.stringify(demoSettings)},
        pisario_usage_stats: ${JSON.stringify(demoUsageStats)},
        pisario_fx_state: ${JSON.stringify(demoFxState)},
        pisario_onboarding_state: { completed: true, completedAt: ${JSON.stringify(nowIso)}, version: 1 },
        pisario_sync_state: {
          enabled: true,
          lastSyncAt: ${JSON.stringify(nowIso)},
          lastDirection: "push",
          lastError: null
        }
      });
      return true;
    })()`);

    // Znovu načti options.html, aby všechny záložky (včetně AI Statistik a FX stavu) pracovaly s demo daty
    await session.evalJson(`(() => { window.location.reload(); return true; })()`);
    await new Promise((r) => setTimeout(r, 450));

    // Skryj posuvníky pro čistý vzhled všech options screenshotů
    await session.evalJson(`(() => {
      const style = document.createElement("style");
      style.id = "pisario-shot-clean";
      style.textContent = "::-webkit-scrollbar { width: 0 !important; height: 0 !important; }";
      document.head.appendChild(style);
      return true;
    })()`);

    // 2. AI Profily & Fallback (včetně Reasoning Effort a ZDR)
    await applyShotPageStyle(
      session,
      [
        ".app-shell { zoom: 0.90; max-width: 1280px !important; padding: 18px 28px 20px !important; }",
        ".app-header { margin-bottom: 14px !important; }",
        ".tabs { margin-bottom: 16px !important; }",
        "#panel-profiles .card { padding: 18px 20px !important; }",
        "#panel-profiles .form-stack { gap: 10px !important; }"
      ].join("\n")
    );
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="profiles"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      const firstProfile = document.querySelector("#profiles-list .list-item");
      const editBtn = Array.from(firstProfile?.querySelectorAll("button") || []).find(
        (b) => (b.textContent || "").trim() === "Upravit"
      );
      editBtn?.click();
      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 100));
      return true;
    })()`);
    const profilesPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "02-profiles-fallback-1280x800.png"), profilesPng);

    // 3. Šablony akcí, Rychlý překlad bez AI, Plovoucí pilulka & Multi-zkratky
    await applyShotPageStyle(
      session,
      [
        ".app-shell { zoom: 0.90; max-width: 1280px !important; padding: 18px 28px 20px !important; }",
        ".app-header { margin-bottom: 14px !important; }",
        ".tabs { margin-bottom: 16px !important; }",
        "#panel-templates .card { padding: 18px 20px !important; }",
        "#panel-templates .form-stack { gap: 11px !important; }"
      ].join("\n")
    );
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="templates"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      const items = Array.from(document.querySelectorAll("#templates-list .list-item"));
      const translateItem = items.find((el) =>
        (el.textContent || "").includes("Přeložit CZ ↔ EN (bez AI)")
      );
      const editBtn = Array.from(translateItem?.querySelectorAll("button") || []).find(
        (b) => (b.textContent || "").trim() === "Upravit"
      );
      editBtn?.click();
      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 100));
      return true;
    })()`);
    const templatesPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "03-templates-shortcuts-1280x800.png"), templatesPng);

    // 4. AI Statistiky & Náklady (CZK / ČNB kurz + Nerd stats + rozpad modelů)
    await applyShotPageStyle(
      session,
      [
        ".app-shell { zoom: 0.76; max-width: 1500px !important; padding: 14px 28px 16px !important; }",
        ".app-header { margin-bottom: 10px !important; }",
        ".tabs { margin-bottom: 12px !important; }",
        "#panel-stats .section-stack { gap: 10px !important; }",
        "#panel-stats .card { padding: 12px 18px !important; }",
        "#panel-stats .card-head { margin-bottom: 8px !important; }",
        "#panel-stats .stats-table td, #panel-stats .stats-table th { padding-top: 8px !important; padding-bottom: 8px !important; }",
        "#stats-root > .card:nth-child(3) { display: none !important; }"
      ].join("\n")
    );
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="stats"]')?.click();
      await new Promise((r) => setTimeout(r, 200));
      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 100));
      return true;
    })()`);
    const statsPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "04-ai-stats-1280x800.png"), statsPng);

    // 5. Záloha & Synchronizace (AES-256-GCM + Chrome Sync + čistá karta #about-card v1.12.0)
    await applyShotPageStyle(
      session,
      [
        ".app-shell { zoom: 0.70; max-width: 1580px !important; padding: 14px 28px 16px !important; }",
        ".app-header { margin-bottom: 10px !important; }",
        ".tabs { margin-bottom: 12px !important; }",
        "#panel-backup .section-stack { gap: 10px !important; }",
        "#panel-backup .card { padding: 12px 16px !important; }",
        "#panel-backup .card-head { margin-bottom: 6px !important; }",
        "#panel-backup .form-stack { gap: 7px !important; }",
        "#panel-backup .section-divider { margin: 4px 0 !important; }",
        "#panel-backup .field input { padding: 6px 10px !important; }",
        "#panel-backup .sub-box { padding: 8px 12px !important; }"
      ].join("\n")
    );
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="backup"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      document.getElementById("btn-sync-push")?.click();
      await new Promise((r) => setTimeout(r, 220));
      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 100));
      return true;
    })()`);
    const backupPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "05-backup-sync-1280x800.png"), backupPng);
  } finally {
    await session.close();
  }
}

export async function generateStoreAssets({
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  outDir = null
} = {}) {
  const extDir = path.join(rootDir, "pisario-extension");
  const targetOutDir = outDir ?? path.join(rootDir, "dist", "store-assets");
  const chromePath = findChromiumBinary();
  if (!chromePath) {
    throw new Error("Nenalezen lokální prohlížeč Chrome nebo Edge pro generování screenshotů.");
  }

  fs.mkdirSync(targetOutDir, { recursive: true });
  for (const legacyFile of LEGACY_ASSET_FILES) {
    const legacyPath = path.join(targetOutDir, legacyFile);
    if (fs.existsSync(legacyPath)) {
      fs.unlinkSync(legacyPath);
    }
  }

  const storeIconPng = renderStoreIcon128();
  fs.writeFileSync(path.join(targetOutDir, "store-icon-128x128.png"), storeIconPng);

  await captureArticleAndPromo(chromePath, extDir, storeIconPng, targetOutDir);
  await captureOptionsScreenshots(chromePath, extDir, targetOutDir);

  const fileNames = [
    "store-icon-128x128.png",
    "01-inline-and-bubble-1280x800.png",
    "02-profiles-fallback-1280x800.png",
    "03-templates-shortcuts-1280x800.png",
    "04-ai-stats-1280x800.png",
    "05-backup-sync-1280x800.png",
    "promo-small-440x280.png",
    "promo-marquee-1400x560.png"
  ];

  const assets = fileNames.map((fileName) => {
    const filePath = path.join(targetOutDir, fileName);
    const buf = fs.readFileSync(filePath);
    const meta = readPngMetadata(buf);
    return {
      fileName,
      filePath,
      bytes: buf.length,
      width: meta.width,
      height: meta.height,
      colorType: meta.colorType,
      bitDepth: meta.bitDepth
    };
  });

  return { outDir: targetOutDir, assets };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const report = await generateStoreAssets();
  console.log(`Chrome Web Store assets generated in ${report.outDir}:`);
  for (const item of report.assets) {
    const colorLabel =
      item.colorType === 2 ? "24-bit RGB" : item.colorType === 6 ? "32-bit RGBA" : `type=${item.colorType}`;
    console.log(
      `  - ${item.fileName} (${item.width}x${item.height}, ${colorLabel}, ${(item.bytes / 1024).toFixed(1)} KB)`
    );
  }
}
