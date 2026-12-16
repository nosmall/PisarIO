/**
 * Čisté demo šablony (HTML) a testovací datové sady pro generátor grafických podkladů
 * Google Chrome Web Store (`scripts/generate-store-assets.mjs`).
 *
 * Bezpečnostní invariant:
 * - Obsahuje pouze veřejné/syntetické ukázkové texty a nulové API klíče (`""`).
 */
import {
  DEFAULT_PROFILE_IDS,
  OUTPUT_FORMATS,
  READONLY_MODES,
  REASONING_EFFORTS,
  SELECTION_PILL_MODES,
  SUPPORTED_CURRENCIES,
  cloneDefaultTemplates
} from "../pisario-extension/src/core/defaults.js";
import { getPragueClock } from "../pisario-extension/src/core/fx-rates.js";
import {
  appendUsageEvents,
  createEmptyUsageStats
} from "../pisario-extension/src/core/usage-stats.js";

export const DEMO_CONTENT_SCRIPT_FILES = Object.freeze([
  "src/ui-overlay-styles.js",
  "src/selection-pill-styles.js",
  "src/rich-format.js",
  "src/ui-overlay-interactions.js",
  "src/ui-overlay.js",
  "src/dom-helpers.js",
  "src/inline-replace.js",
  "src/shortcut-listener.js",
  "src/chrome-local-translator.js",
  "src/content.js",
  "src/selection-pill.js"
]);

export function buildArticleDemoHtml() {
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
    .page-wrap { max-width: 1080px; margin: 28px auto 0; padding: 0 36px; }
    .article-card { background: #ffffff; border: 1px solid #dbe4f0; border-radius: 18px; padding: 30px 44px 36px; box-shadow: 0 12px 34px rgba(15, 23, 42, 0.06); }
    .kicker { display: inline-block; margin-bottom: 10px; padding: 4px 10px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; font-size: 12px; font-weight: 600; }
    h1 { margin: 0 0 8px; font-size: 29px; line-height: 1.24; letter-spacing: -0.02em; color: #0f172a; }
    .meta { margin: 0 0 54px; font-size: 13.5px; color: #64748b; }
    p.prose { margin: 24px 0; font-size: 16.5px; line-height: 1.72; color: #1e293b; max-width: 760px; }
    .callout { margin-top: 26px; padding: 15px 18px; border-radius: 12px; background: #f8fafc; border: 1px solid #e2e8f0; color: #475569; font-size: 13.8px; line-height: 1.6; max-width: 495px; }
    kbd { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 5px; padding: 1px 6px; font-size: 12.2px; font-weight: 600; color: #1e293b; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-brand"><span class="topbar-dot"></span>Web Engineering Handbook</div>
    <nav class="topbar-nav"><span>Articles</span><span>Guides</span><span>Privacy &amp; AI</span><span>Release Notes</span></nav>
  </header>
  <main class="page-wrap">
    <article class="article-card">
      <span class="kicker">Browser Productivity • Local &amp; Cloud AI</span>
      <h1>Why Local-First AI Assistants Are Changing Everyday Reading and Writing</h1>
      <p class="meta">Updated 2026 • 4 min read • Technical Documentation</p>
      <p id="article-p1" class="prose">Modern browser extensions can run grammar checks and translations directly on your local Ollama instance or fast OpenRouter models with strict privacy controls and low latency.</p>
      <p id="article-p2" class="prose">Built-in quick translation works offline right after install without any API key, while the resizable reading bubble keeps translations pinned next to the original paragraph.</p>
      <div class="callout">
        <strong>Tip pro každodenní práci:</strong> Označ libovolný text a klikni na plovoucí ikonu PísařIO, nebo stiskni <kbd>Alt+Q</kbd> / <kbd>Alt+Q+Q</kbd>. Přeloží text přímo ve stránce i v roztahovatelné bublině.
      </div>
    </article>
  </main>
  ${DEMO_CONTENT_SCRIPT_FILES.map((file) => `<script src="/${file}"></script>`).join("\n  ")}
</body>
</html>`;
}

export function buildPromoTileHtml(iconDataUri) {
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
      font-size: 12.5px; font-weight: 600; color: #e0f2fe;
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
    <p class="tagline">AI korektura a rychlý překlad v prohlížeči</p>
    <div class="badges">Ollama • OpenRouter • Offline překlad</div>
  </div>
</body>
</html>`;
}

export function buildMarqueeTileHtml(iconDataUri) {
  return `<!doctype html>
<html lang="cs">
<head>
  <meta charset="UTF-8" />
  <title>PísařIO Marquee Promo Tile</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 1400px;
      height: 560px;
      overflow: hidden;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .marquee {
      position: relative;
      width: 1400px;
      height: 560px;
      padding: 64px 72px;
      display: grid;
      grid-template-columns: 1.15fr 0.85fr;
      gap: 56px;
      align-items: center;
      color: #ffffff;
      background:
        radial-gradient(circle at 86% 18%, rgba(96, 165, 250, 0.34), transparent 46%),
        radial-gradient(circle at 12% 92%, rgba(37, 99, 235, 0.36), transparent 52%),
        linear-gradient(135deg, #0f172a 0%, #172554 52%, #1d4ed8 100%);
    }
    .grid-bg {
      position: absolute;
      inset: 0;
      pointer-events: none;
      background-image:
        linear-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
      background-size: 32px 32px;
    }
    .left-col {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      gap: 22px;
    }
    .brand-row {
      display: flex;
      align-items: center;
      gap: 20px;
    }
    .icon-frame {
      width: 88px;
      height: 88px;
      border-radius: 22px;
      flex-shrink: 0;
      background: rgba(255, 255, 255, 0.12);
      border: 1px solid rgba(255, 255, 255, 0.24);
      box-shadow: 0 14px 32px rgba(15, 23, 42, 0.38);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .icon-frame img {
      width: 80px;
      height: 80px;
      display: block;
    }
    .brand-title-wrap h1 {
      margin: 0;
      font-size: 60px;
      font-weight: 800;
      letter-spacing: -0.03em;
      line-height: 1.02;
      color: #ffffff;
    }
    .version-pill {
      display: inline-block;
      margin-top: 10px;
      padding: 4px 12px;
      border-radius: 999px;
      background: rgba(96, 165, 250, 0.22);
      border: 1px solid rgba(147, 197, 253, 0.42);
      font-size: 13.5px;
      font-weight: 600;
      color: #dbeafe;
    }
    .headline {
      margin: 0;
      font-size: 32px;
      font-weight: 700;
      line-height: 1.24;
      letter-spacing: -0.015em;
      color: #f8fafc;
    }
    .subtitle {
      margin: 0;
      font-size: 18px;
      line-height: 1.5;
      color: #cbd5e1;
      max-width: 660px;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 4px;
    }
    .chip {
      padding: 8px 14px;
      border-radius: 10px;
      background: rgba(15, 23, 42, 0.45);
      border: 1px solid rgba(191, 219, 254, 0.28);
      font-size: 13.5px;
      font-weight: 600;
      color: #e0f2fe;
    }
    .right-col {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .source-card {
      padding: 18px 22px;
      border-radius: 16px;
      background: rgba(255, 255, 255, 0.96);
      color: #1e293b;
      box-shadow: 0 18px 40px rgba(15, 23, 42, 0.34);
      border: 1px solid rgba(255, 255, 255, 0.6);
    }
    .source-label {
      font-size: 11.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #64748b;
      margin-bottom: 8px;
    }
    .source-text {
      margin: 0;
      font-size: 15.5px;
      line-height: 1.52;
      color: #0f172a;
    }
    .selected-hl {
      background: rgba(37, 99, 235, 0.16);
      border-bottom: 2px solid #2563eb;
      padding: 1px 3px;
      border-radius: 4px;
    }
    .bubble-card {
      padding: 18px 22px;
      border-radius: 16px;
      background: #ffffff;
      color: #0f172a;
      box-shadow: 0 24px 52px rgba(15, 23, 42, 0.48);
      border: 1px solid #cbd5e1;
      margin-left: 22px;
    }
    .bubble-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-bottom: 12px;
      border-bottom: 1px solid #e2e8f0;
    }
    .bubble-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
    }
    .bubble-dot {
      width: 9px;
      height: 9px;
      border-radius: 999px;
      background: #2563eb;
    }
    .bubble-actions {
      display: flex;
      gap: 6px;
    }
    .bubble-btn {
      padding: 3px 9px;
      border-radius: 7px;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      font-size: 12px;
      font-weight: 600;
      color: #334155;
    }
    .bubble-body {
      margin: 14px 0;
      font-size: 15.5px;
      line-height: 1.55;
      color: #0f172a;
    }
    .bubble-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 10px;
      border-top: 1px solid #e2e8f0;
      font-size: 12px;
      color: #475569;
    }
    .foot-tag {
      padding: 3px 8px;
      border-radius: 6px;
      background: #eff6ff;
      color: #1d4ed8;
      font-weight: 600;
    }
    .foot-stats {
      color: #475569;
      font-weight: 500;
    }
    .foot-link {
      color: #2563eb;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="marquee">
    <div class="grid-bg"></div>
    <div class="left-col">
      <div class="brand-row">
        <div class="icon-frame"><img src="${iconDataUri}" alt="PísařIO" /></div>
        <div class="brand-title-wrap">
          <h1>PísařIO</h1>
          <span class="version-pill">Chrome • MV3 • Open Source</span>
        </div>
      </div>
      <h2 class="headline">AI korektura a rychlý překlad přímo na webu</h2>
      <p class="subtitle">Lokální Ollama / LM Studio, OpenRouter i 100% offline překlad jedním klikem.</p>
      <div class="chips">
        <span class="chip">Alt+Q &amp; Pilulka</span>
        <span class="chip">Čtecí bublina</span>
        <span class="chip">AES-256-GCM</span>
        <span class="chip">Zero Telemetry</span>
      </div>
    </div>
    <div class="right-col">
      <div class="source-card">
        <div class="source-label">Vybraný text na stránce</div>
        <p class="source-text"><span class="selected-hl">Local-first browser extensions can check grammar and translate text right on the page with full privacy.</span></p>
      </div>
      <div class="bubble-card">
        <div class="bubble-head">
          <div class="bubble-title"><span class="bubble-dot"></span>Přeložit CZ ↔ EN (bez AI)</div>
          <div class="bubble-actions">
            <span class="bubble-btn">📌</span>
            <span class="bubble-btn">↩ Nahradit</span>
          </div>
        </div>
        <p class="bubble-body">Lokální rozšíření prohlížeče dokážou zkontrolovat pravopis a přeložit text přímo na stránce s plným soukromím.</p>
        <div class="bubble-foot">
          <span class="foot-tag">Chrome lokální • offline</span>
          <span class="foot-stats">0,01 Kč • 218 tok • 0,5 s</span>
          <span class="foot-link">Google ↗</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function buildDemoOptionsSettings() {
  const templates = cloneDefaultTemplates().map((tpl) => {
    if (tpl.id === "quick-translate-cz-en") {
      return {
        ...tpl,
        shortcut: "Alt+Q+Q",
        readonlyMode: READONLY_MODES.INLINE
      };
    }
    if (tpl.id === "translate-smart-cz-en") {
      return {
        ...tpl,
        shortcut: "Alt+T"
      };
    }
    return tpl;
  });

  return {
    version: 1,
    defaultTemplateId: "writing-assistant",
    readonlyResultMode: READONLY_MODES.POPOVER,
    outputFormat: OUTPUT_FORMATS.PLAIN,
    selectionPillMode: SELECTION_PILL_MODES.ALL,
    showUsageInOverlay: true,
    fallbackChain: [
      DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
      DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
      DEFAULT_PROFILE_IDS.LOCAL_OLLAMA
    ],
    profiles: [
      {
        id: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
        name: "Gemini 3.8 Flash (Chytrý)",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "",
        model: "google/gemini-3.8-flash",
        connectTimeoutMs: 4000,
        firstByteTimeoutMs: 15000,
        denyDataCollection: true,
        reasoningEffort: REASONING_EFFORTS.NONE,
        enabled: true
      },
      {
        id: DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
        name: "Gemini 3.5 Flash Lite (Rychlý)",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "",
        model: "google/gemini-3.5-flash-lite",
        connectTimeoutMs: 4000,
        firstByteTimeoutMs: 15000,
        denyDataCollection: true,
        reasoningEffort: REASONING_EFFORTS.NONE,
        enabled: true
      },
      {
        id: DEFAULT_PROFILE_IDS.LOCAL_OLLAMA,
        name: "Lokální Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: "gemma3:12b",
        connectTimeoutMs: 1500,
        firstByteTimeoutMs: 8000,
        denyDataCollection: true,
        reasoningEffort: REASONING_EFFORTS.DEFAULT,
        enabled: true
      }
    ],
    templates,
    domainBlacklist: ["vault.bitwarden.com", "1password.com"],
    pillHiddenDomains: []
  };
}

export function buildDemoFxState(now = new Date()) {
  const prague = getPragueClock(now);
  return {
    currency: SUPPORTED_CURRENCIES.CZK,
    rates: {
      validFor: prague.dateKey,
      fetchedAt: now.toISOString(),
      source: "cnb-json",
      czkPerUsd: 23.42,
      czkPerEur: 25.18
    }
  };
}

export function buildDemoUsageStats(now = new Date()) {
  const baseMs = now.getTime();
  const hoursAgo = (h) => new Date(baseMs - h * 3600 * 1000).toISOString();

  const events = [
    {
      timestamp: hoursAgo(120),
      profileId: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
      profileName: "Gemini 3.8 Flash (Chytrý)",
      model: "google/gemini-3.8-flash",
      providerKind: "openrouter",
      templateId: "writing-assistant",
      templateTitle: "Psaní – úprava a doplnění",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 420, completionTokens: 280, totalTokens: 700, costUsd: 0.00084 },
      latencyMs: 920
    },
    {
      timestamp: hoursAgo(98),
      profileId: DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
      profileName: "Gemini 3.5 Flash Lite (Rychlý)",
      model: "google/gemini-3.5-flash-lite",
      providerKind: "openrouter",
      templateId: "translate-smart-cz-en",
      templateTitle: "Přeložit CZ ↔ EN (AI)",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 310, completionTokens: 215, totalTokens: 525, costUsd: 0.00021 },
      latencyMs: 540
    },
    {
      timestamp: hoursAgo(74),
      profileId: DEFAULT_PROFILE_IDS.LOCAL_OLLAMA,
      profileName: "Lokální Ollama",
      model: "gemma3:12b",
      providerKind: "local",
      templateId: "format-structured",
      templateTitle: "Zpřehlednit a naformátovat",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 510, completionTokens: 340, totalTokens: 850, costUsd: 0 },
      latencyMs: 1480
    },
    {
      timestamp: hoursAgo(52),
      profileId: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
      profileName: "Gemini 3.8 Flash (Chytrý)",
      model: "google/gemini-3.8-flash",
      providerKind: "openrouter",
      templateId: "writing-assistant",
      templateTitle: "Psaní – úprava a doplnění",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 640, completionTokens: 410, totalTokens: 1050, cachedTokens: 180, costUsd: 0.00118 },
      latencyMs: 870
    },
    {
      timestamp: hoursAgo(30),
      profileId: "translator-chrome-local",
      profileName: "Chrome lokální překladač",
      model: "chrome-local-translator",
      providerKind: "translator",
      templateId: "quick-translate-cz-en",
      templateTitle: "Přeložit CZ ↔ EN (bez AI)",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 },
      latencyMs: 120
    },
    {
      timestamp: hoursAgo(18),
      profileId: DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
      profileName: "Gemini 3.5 Flash Lite (Rychlý)",
      model: "google/gemini-3.5-flash-lite",
      providerKind: "openrouter",
      templateId: "translate-smart-cz-en",
      templateTitle: "Přeložit CZ ↔ EN (AI)",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 480, completionTokens: 310, totalTokens: 790, costUsd: 0.00032 },
      latencyMs: 490
    },
    {
      timestamp: hoursAgo(6),
      profileId: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
      profileName: "Gemini 3.8 Flash (Chytrý)",
      model: "google/gemini-3.8-flash",
      providerKind: "openrouter",
      templateId: "writing-assistant",
      templateTitle: "Psaní – úprava a doplnění",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 520, completionTokens: 360, totalTokens: 880, cachedTokens: 120, costUsd: 0.00102 },
      latencyMs: 790
    },
    {
      timestamp: hoursAgo(2),
      profileId: DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
      profileName: "Gemini 3.5 Flash Lite (Rychlý)",
      model: "google/gemini-3.5-flash-lite",
      providerKind: "openrouter",
      templateId: "translate-smart-cz-en",
      templateTitle: "Přeložit CZ ↔ EN (AI)",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 265, completionTokens: 195, totalTokens: 460, costUsd: 0.00019 },
      latencyMs: 460
    },
    {
      timestamp: hoursAgo(0.4),
      profileId: DEFAULT_PROFILE_IDS.LOCAL_OLLAMA,
      profileName: "Lokální Ollama",
      model: "gemma3:12b",
      providerKind: "local",
      templateId: "shorten-clear",
      templateTitle: "Zkrátit a shrnout",
      status: "ok",
      usedFallback: false,
      usage: { promptTokens: 390, completionTokens: 170, totalTokens: 560, costUsd: 0 },
      latencyMs: 1120
    }
  ];

  // Přidej více realistických běhů pro hezké souhrnné počty v 30denním přehledu
  const repeated = [];
  for (let i = 0; i < 6; i += 1) {
    for (const ev of events) {
      repeated.push({
        ...ev,
        id: `demo-${i}-${ev.templateId}-${ev.latencyMs}`,
        timestamp: new Date(new Date(ev.timestamp).getTime() - i * 24 * 3600 * 1000).toISOString()
      });
    }
  }

  return appendUsageEvents(createEmptyUsageStats(now), repeated, { now });
}
