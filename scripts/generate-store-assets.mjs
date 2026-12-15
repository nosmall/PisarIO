/**
 * Zero-dependency generátor grafických podkladů pro Google Chrome Web Store (Node.js 20+).
 * Používá lokální headless Chrome/Edge přes CDP a čistý PNG převodník z `./png-store-codec.mjs`.
 *
 * Výstupy (výchozí složka dist/store-assets/):
 *   0. store-icon-128x128.png              (128x128 RGBA PNG: 96x96 ikona + 16px průhledný okraj)
 *   1. 01-inline-and-bubble-1280x800.png   (1280x800, 24-bit RGB PNG)
 *   2. 02-profiles-fallback-1280x800.png   (1280x800, 24-bit RGB PNG)
 *   3. 03-templates-shortcuts-1280x800.png (1280x800, 24-bit RGB PNG)
 *   4. 04-backup-sync-1280x800.png         (1280x800, 24-bit RGB PNG)
 *   5. promo-small-440x280.png             (440x280, 24-bit RGB PNG)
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

export { convertPngToRgb24, readPngMetadata, renderStoreIcon128 };

const SCREENSHOT_W = 1280;
const SCREENSHOT_H = 800;
const PROMO_W = 440;
const PROMO_H = 280;

const CONTENT_SCRIPT_FILES = [
  "src/ui-overlay-styles.js",
  "src/selection-pill-styles.js",
  "src/ui-overlay-interactions.js",
  "src/ui-overlay.js",
  "src/dom-helpers.js",
  "src/inline-replace.js",
  "src/shortcut-listener.js",
  "src/content.js"
];

function buildArticleDemoHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Engineering Notes • Local-First AI in the Browser</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: linear-gradient(180deg, #eff6ff 0%, #f8fafc 40%, #f1f5f9 100%); }
    .topbar { height: 54px; padding: 0 36px; display: flex; align-items: center; justify-content: space-between; background: #ffffff; border-bottom: 1px solid #e2e8f0; }
    .topbar-brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 15px; color: #1e293b; }
    .topbar-dot { width: 10px; height: 10px; border-radius: 999px; background: #2563eb; }
    .topbar-nav { display: flex; gap: 20px; font-size: 13px; color: #64748b; }
    .page-wrap { max-width: 1080px; margin: 30px auto 0; padding: 0 36px; }
    .article-card { background: #ffffff; border: 1px solid #dbe4f0; border-radius: 18px; padding: 32px 44px 38px; box-shadow: 0 12px 34px rgba(15, 23, 42, 0.06); }
    .kicker { display: inline-block; margin-bottom: 10px; padding: 4px 10px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; font-size: 12px; font-weight: 600; }
    h1 { margin: 0 0 8px; font-size: 29px; line-height: 1.24; letter-spacing: -0.02em; color: #0f172a; }
    .meta { margin: 0 0 54px; font-size: 13.5px; color: #64748b; }
    p.prose { margin: 26px 0; font-size: 16.5px; line-height: 1.72; color: #1e293b; max-width: 760px; }
    .callout { margin-top: 28px; padding: 15px 18px; border-radius: 12px; background: #f8fafc; border: 1px solid #e2e8f0; color: #475569; font-size: 14px; line-height: 1.6; max-width: 520px; }
    kbd { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 5px; padding: 1px 6px; font-size: 12.5px; font-weight: 600; color: #1e293b; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-brand"><span class="topbar-dot"></span>Web Engineering Handbook</div>
    <nav class="topbar-nav"><span>Articles</span><span>Guides</span><span>Privacy &amp; AI</span><span>Release Notes</span></nav>
  </header>
  <main class="page-wrap">
    <article class="article-card">
      <span class="kicker">Browser Productivity • Local AI</span>
      <h1>Why Local-First AI Assistants Are Changing Everyday Reading and Writing</h1>
      <p class="meta">Updated 2026 • 4 min read • Technical Documentation</p>
      <p id="article-p1" class="prose">Modern browser extensions can run grammar checks and translations directly on your local Ollama instance without sending private drafts to third-party servers. Whenever the local model is unavailable, a smart fallback chain seamlessly switches to a configured cloud provider.</p>
      <p id="article-p2" class="prose">Inline translation replaces the selected paragraph right inside the page while preserving instant one-click rollback. For technical articles, the compact reading bubble keeps the translated snippet pinned next to the original wording.</p>
      <div class="callout">
        <strong>Tip pro každodenní práci:</strong> Označ libovolný odstavec na webu a stiskni <kbd>Alt+Q</kbd> (nebo vlastní zkratku šablony <kbd>Alt+Q+Q</kbd>). PísařIO přeloží text přímo ve stránce nebo v kompaktní čtecí bublině.
      </div>
    </article>
  </main>
  ${CONTENT_SCRIPT_FILES.map((file) => `<script src="/${file}"></script>`).join("\n  ")}
</body>
</html>`;
}

function buildPromoTileHtml(iconDataUri) {
  return `<!doctype html>
<html lang="cs">
<head>
  <meta charset="UTF-8" />
  <title>PísařIO Promo Tile</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 440px; height: 280px; overflow: hidden; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .tile {
      position: relative; width: 440px; height: 280px; padding: 26px 28px;
      display: flex; flex-direction: column; justify-content: space-between; color: #ffffff;
      background:
        radial-gradient(circle at 86% 18%, rgba(96, 165, 250, 0.34), transparent 46%),
        radial-gradient(circle at 12% 92%, rgba(37, 99, 235, 0.36), transparent 52%),
        linear-gradient(135deg, #0f172a 0%, #172554 52%, #1d4ed8 100%);
    }
    .grid-bg {
      position: absolute; inset: 0; pointer-events: none;
      background-image: linear-gradient(rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.05) 1px, transparent 1px);
      background-size: 28px 28px;
    }
    .top-row { position: relative; z-index: 1; display: flex; align-items: center; gap: 16px; }
    .icon-frame {
      width: 72px; height: 72px; border-radius: 18px; flex-shrink: 0;
      background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.24);
      box-shadow: 0 10px 26px rgba(15, 23, 42, 0.35); display: flex; align-items: center; justify-content: center;
    }
    .icon-frame img { width: 66px; height: 66px; display: block; }
    .brand-col h1 { margin: 0; font-size: 34px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.08; }
    .version-pill {
      display: inline-block; margin-top: 6px; padding: 3px 9px; border-radius: 999px;
      background: rgba(96, 165, 250, 0.22); border: 1px solid rgba(147, 197, 253, 0.42);
      font-size: 11.5px; font-weight: 600; color: #dbeafe;
    }
    .tagline { position: relative; z-index: 1; margin: 0; font-size: 18.5px; font-weight: 600; line-height: 1.32; color: #f8fafc; }
    .badges {
      position: relative; z-index: 1; width: fit-content; padding: 8px 13px; border-radius: 10px;
      background: rgba(15, 23, 42, 0.42); border: 1px solid rgba(191, 219, 254, 0.26);
      font-size: 13px; font-weight: 600; color: #e0f2fe;
    }
  </style>
</head>
<body>
  <div class="tile">
    <div class="grid-bg"></div>
    <div class="top-row">
      <div class="icon-frame"><img src="${iconDataUri}" alt="PísařIO" /></div>
      <div class="brand-col">
        <h1>PísařIO</h1>
        <span class="version-pill">Chrome • MV3 • Open Source</span>
      </div>
    </div>
    <p class="tagline">AI korektura a překlad v prohlížeči</p>
    <div class="badges">Ollama • OpenRouter • Soukromí</div>
  </div>
</body>
</html>`;
}

async function startAssetDemoServer(extDir, promoHtml) {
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
  const server = await startAssetDemoServer(extDir, buildPromoTileHtml(iconDataUri));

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
          { id: "fix-grammar-cz", title: "Opravit češtinu a pravopis", isDefault: true },
          { id: "improve-style-cz", title: "Vylepšit stylistiku", isDefault: false },
          { id: "translate-smart-cz-en", title: "Přeložit (CZ ↔ EN)", isDefault: false },
          { id: "shorten-clear", title: "Zkrátit a zpřehlednit", isDefault: false }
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
          templateTitle: "Přeložit (CZ ↔ EN)",
          availableTemplates: templates,
          profileName: "Lokální Ollama",
          usedFallback: false,
          result: "Moderní rozšíření prohlížeče zvládnou korektury i překlady přímo na vaší lokální instanci Ollamy bez odesílání soukromých konceptů třetím stranám. Pokud lokální model není dostupný, chytrý fallback řetězec plynule přepne na zvolený cloudový profil."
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
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          availableTemplates: templates,
          profileName: "Lokální Ollama",
          usedFallback: false,
          result: "Přímý překlad nahradí označený odstavec přímo v textu stránky a zachová okamžité vrácení originálu jedním kliknutím. U technických článků udrží kompaktní čtecí bublina přeložený úryvek připnutý vedle původního znění."
        });

        sel.removeAllRanges();
        await new Promise((r) => setTimeout(r, 100));

        const shadow = document.getElementById("pisario-root")?.shadowRoot;
        shadow?.querySelector(".pisario-pin-btn")?.click();

        const popover = shadow?.querySelector(".pisario-popover");
        if (popover) {
          popover.style.left = "724px";
          popover.style.top = "512px";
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
  } finally {
    await server.close();
  }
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

    await session.evalJson(`(async () => {
      const current = (await chrome.storage.local.get("pisario_settings")).pisario_settings || {};
      const templates = (current.templates || []).map((tpl) => {
        if (tpl.id === "translate-smart-cz-en") return { ...tpl, shortcut: "Alt+Q+Q", readonlyMode: "inline" };
        if (tpl.id === "improve-style-cz") return { ...tpl, shortcut: "Alt+C+C" };
        return tpl;
      });

      await chrome.storage.local.set({
        pisario_settings: {
          ...current,
          version: 1,
          defaultTemplateId: "fix-grammar-cz",
          readonlyResultMode: "inline",
          fallbackChain: ["local-ollama", "local-lmstudio", "cloud-openrouter"],
          profiles: [
            {
              id: "local-ollama",
              name: "Lokální Ollama",
              baseUrl: "http://127.0.0.1:11434/v1",
              apiKey: "",
              model: "gemma3:12b",
              connectTimeoutMs: 1500,
              firstByteTimeoutMs: 8000,
              denyDataCollection: false,
              enabled: true
            },
            {
              id: "local-lmstudio",
              name: "LM Studio (Lokální)",
              baseUrl: "http://127.0.0.1:1234/v1",
              apiKey: "",
              model: "qwen2.5-14b-instruct",
              connectTimeoutMs: 1500,
              firstByteTimeoutMs: 8000,
              denyDataCollection: false,
              enabled: true
            },
            {
              id: "cloud-openrouter",
              name: "OpenRouter (Záložní)",
              baseUrl: "https://openrouter.ai/api/v1",
              apiKey: "",
              model: "google/gemini-2.5-flash",
              connectTimeoutMs: 4000,
              firstByteTimeoutMs: 15000,
              denyDataCollection: true,
              enabled: true
            }
          ],
          templates,
          domainBlacklist: ["vault.bitwarden.com", "1password.com"]
        },
        pisario_sync_state: {
          enabled: true,
          lastSyncAt: new Date().toISOString(),
          lastDirection: "push",
          lastError: null
        }
      });
      await new Promise((r) => setTimeout(r, 150));
      return true;
    })()`);

    // Skryj posuvníky pro čistý vzhled všech options screenshotů
    await session.evalJson(`(() => {
      const style = document.createElement("style");
      style.id = "pisario-shot-clean";
      style.textContent = "::-webkit-scrollbar { width: 0 !important; height: 0 !important; }";
      document.head.appendChild(style);
      return true;
    })()`);

    // 2. AI Profily & Fallback
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="profiles"]')?.click();
      await new Promise((r) => setTimeout(r, 80));
      const firstProfile = document.querySelector("#profiles-list .list-item");
      const editBtn = Array.from(firstProfile?.querySelectorAll("button") || []).find(
        (b) => (b.textContent || "").trim() === "Upravit"
      );
      editBtn?.click();
      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 80));
      return true;
    })()`);
    const profilesPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "02-profiles-fallback-1280x800.png"), profilesPng);

    // 3. Šablony akcí & klávesové zkratky
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="templates"]')?.click();
      await new Promise((r) => setTimeout(r, 80));
      const items = Array.from(document.querySelectorAll("#templates-list .list-item"));
      const translateItem = items.find((el) => (el.textContent || "").includes("Přeložit (CZ ↔ EN)"));
      const editBtn = Array.from(translateItem?.querySelectorAll("button") || []).find(
        (b) => (b.textContent || "").trim() === "Upravit"
      );
      editBtn?.click();
      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 80));
      return true;
    })()`);
    const templatesPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "03-templates-shortcuts-1280x800.png"), templatesPng);

    // 4. Záloha & Synchronizace (AES-256-GCM + Chrome Sync + čistá karta #about-card)
    await session.evalJson(`(async () => {
      document.querySelector('.tab-btn[data-tab="backup"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      document.getElementById("btn-sync-push")?.click();
      await new Promise((r) => setTimeout(r, 200));

      const style = document.createElement("style");
      style.id = "pisario-shot-compact";
      style.textContent = [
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
      ].join("\\n");
      document.head.appendChild(style);

      const statusPill = document.getElementById("global-status");
      if (statusPill) statusPill.hidden = true;
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 100));
      return true;
    })()`);
    const backupPng = await captureExactRgb24Png(session, SCREENSHOT_W, SCREENSHOT_H);
    fs.writeFileSync(path.join(outDir, "04-backup-sync-1280x800.png"), backupPng);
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

  const storeIconPng = renderStoreIcon128();
  fs.writeFileSync(path.join(targetOutDir, "store-icon-128x128.png"), storeIconPng);

  await captureArticleAndPromo(chromePath, extDir, storeIconPng, targetOutDir);
  await captureOptionsScreenshots(chromePath, extDir, targetOutDir);

  const fileNames = [
    "store-icon-128x128.png",
    "01-inline-and-bubble-1280x800.png",
    "02-profiles-fallback-1280x800.png",
    "03-templates-shortcuts-1280x800.png",
    "04-backup-sync-1280x800.png",
    "promo-small-440x280.png"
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
