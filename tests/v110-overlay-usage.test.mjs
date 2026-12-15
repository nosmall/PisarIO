/**
 * Automatizované unit, integrační a živé Chrome CDP E2E testy
 * pro PísařIO v1.10.0 („Nerd stats“ – kompaktní zobrazení ceny, tokenů a odezvy
 * v čtecí bublině, inline mini-liště, toastech a opt-in přepínač v AI Statistikách).
 *
 * Spuštění: node --test ./tests/v110-overlay-usage.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SETTINGS, FX_STATE_STORAGE_KEY, STORAGE_KEY,
  SUPPORTED_CURRENCIES, USAGE_STATS_STORAGE_KEY, cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  mergeImportedSettings, normalizeSettings, sanitizeSettingsForExport
} from "../pisario-extension/src/core/config-schema.js";
import { formatFxRateBadge, getPragueClock } from "../pisario-extension/src/core/fx-rates.js";
import {
  formatDisplayCost,
  formatOverlayUsageSummary as formatOverlayUsageSummaryDirect
} from "../pisario-extension/src/core/usage-format.js";
import {
  appendUsageEvents, createEmptyUsageStats, formatOverlayUsageSummary
} from "../pisario-extension/src/core/usage-stats.js";
import { buildOverlayUsageSummary } from "../pisario-extension/src/overlay-usage.js";
import {
  findChromiumBinary, launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";
import {
  CONTRAST_HELPER_FN, launchTestPageSession, startPageTestServer
} from "./helpers/cdp-page-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")
).version;
const CHROME_BINARY = findChromiumBinary();
const SCREENSHOT_DIR = process.env.PISARIO_V110_SCREENSHOT_DIR || "";

const SAMPLE_RATES = Object.freeze({
  validFor: "2026-12-15",
  fetchedAt: "2026-12-15T14:00:00.000Z",
  source: "cnb-json",
  czkPerUsd: 22.651,
  czkPerEur: 24.49
});

async function captureViewportScreenshot(session, fileName) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await new Promise((r) => setTimeout(r, 260));
  const { data } = await session.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false
  });
  fs.writeFileSync(path.join(SCREENSHOT_DIR, fileName), Buffer.from(data, "base64"));
}

describe("v1.10.0 Pure Core – formatOverlayUsageSummary (usage-format.js & usage-stats.js)", () => {
  it("re-exportuje stejnou funkci a formátuje OpenRouter (USD, CZK, EUR i fallback bez kurzu)", () => {
    assert.equal(formatOverlayUsageSummary, formatOverlayUsageSummaryDirect);

    const completion = {
      providerKind: "openrouter",
      model: "google/gemini-3.8-flash",
      usage: {
        promptTokens: 150, completionTokens: 65, totalTokens: 215,
        reasoningTokens: 18, cachedTokens: 40, costUsd: 0.00012
      },
      latencyMs: 820
    };

    const usd = formatOverlayUsageSummary(completion, { currency: "USD", rates: SAMPLE_RATES });
    assert.deepEqual(usd, {
      label: "$0.00012 · 215 tok · 820 ms",
      tooltip: [
        "Model: google/gemini-3.8-flash",
        "Tokeny: 215 (vstup 150 • výstup 65 • reasoning 18 • cache 40)",
        "Cena: $0.00012",
        "Odezva: 820 ms"
      ].join("\n"),
      costText: "$0.00012",
      tokensText: "215 tok",
      latencyText: "820 ms"
    });

    const czk = formatOverlayUsageSummary(completion, { currency: "CZK", rates: SAMPLE_RATES });
    const expectedCzk = formatDisplayCost(0.00012, { currency: "CZK", rates: SAMPLE_RATES });
    const czkBadge = formatFxRateBadge("CZK", SAMPLE_RATES);
    assert.equal(czk.costText, expectedCzk);
    assert.equal(czk.label, `${expectedCzk} · 215 tok · 820 ms`);
    assert.ok(czk.tooltip.includes(`Cena: ${expectedCzk} (API: $0.00012 • ${czkBadge.shortLabel})`));
    assert.ok(czk.tooltip.includes("reasoning 18 • cache 40"));

    const eur = formatOverlayUsageSummary(completion, { currency: "EUR", rates: SAMPLE_RATES });
    const expectedEur = formatDisplayCost(0.00012, { currency: "EUR", rates: SAMPLE_RATES });
    const eurBadge = formatFxRateBadge("EUR", SAMPLE_RATES);
    assert.equal(eur.costText, expectedEur);
    assert.equal(eur.label, `${expectedEur} · 215 tok · 820 ms`);
    assert.ok(eur.tooltip.includes(`Cena: ${expectedEur} (API: $0.00012 • ${eurBadge.shortLabel})`));

    // CZK bez kurzu ČNB -> bezpečný fallback na USD bez FX štítku
    const czkNoRates = formatOverlayUsageSummary(completion, { currency: "CZK", rates: null });
    assert.equal(czkNoRates.costText, "$0.00012");
    assert.equal(czkNoRates.label, "$0.00012 · 215 tok · 820 ms");
    assert.equal(czkNoRates.tooltip.includes("ČNB"), false);
  });

  it("formátuje lokální model, cloud bez usage.cost, ne-AI překladač i hraniční vstupy", () => {
    const localRes = formatOverlayUsageSummary(
      {
        providerKind: "local", model: "gemma3:12b",
        usage: { promptTokens: 160, completionTokens: 55, totalTokens: 215, costUsd: null },
        latencyMs: 1200
      },
      { currency: "CZK", rates: SAMPLE_RATES }
    );
    assert.equal(localRes.label, "Zdarma · 215 tok · 1,2 s");
    assert.equal(localRes.tooltip, [
      "Model: gemma3:12b",
      "Tokeny: 215 (vstup 160 • výstup 55)",
      "Cena: Zdarma (lokální / LAN)",
      "Odezva: 1,2 s"
    ].join("\n"));

    // Lokální proxy reportující kladnou cenu + dopočet totalTokens
    const localPriced = formatOverlayUsageSummary(
      {
        providerKind: "local", model: "lan-proxy/model",
        usage: { promptTokens: 100, completionTokens: 50, costUsd: 0.002 },
        latencyMs: 640
      },
      { currency: "USD" }
    );
    assert.equal(localPriced.label, "$0.00200 · 150 tok · 640 ms");
    assert.ok(localPriced.tooltip.includes("Cena: $0.00200"));

    // Cloud bez usage.cost -> cenu zcela vynechá (žádná pomlčka)
    const cloudUnpriced = formatOverlayUsageSummary(
      {
        providerKind: "cloud", model: "custom/gpt-enterprise",
        usage: { promptTokens: 140, completionTokens: 75, totalTokens: 215, costUsd: null },
        latencyMs: 800
      },
      { currency: "CZK", rates: SAMPLE_RATES }
    );
    assert.equal(cloudUnpriced.costText, "");
    assert.equal(cloudUnpriced.label, "215 tok · 800 ms");
    assert.equal(cloudUnpriced.label.includes("–"), false);
    assert.equal(cloudUnpriced.tooltip.includes("Cena:"), false);

    // Ne-AI překladač -> jen odezva + tooltip se zdarma
    const translatorRes = formatOverlayUsageSummary(
      { providerKind: "translator", model: "google-translate (en→cs)", usage: null, latencyMs: 180 },
      { currency: "CZK", rates: SAMPLE_RATES }
    );
    assert.equal(translatorRes.label, "180 ms");
    assert.equal(translatorRes.tooltip, [
      "Model: google-translate (en→cs)",
      "Cena: Zdarma (překladač bez AI)",
      "Odezva: 180 ms"
    ].join("\n"));

    // Prázdné / neplatné vstupy -> null
    assert.equal(formatOverlayUsageSummary(null), null);
    assert.equal(formatOverlayUsageSummary({ providerKind: "translator", latencyMs: 0 }), null);
    assert.equal(formatOverlayUsageSummary({ providerKind: "cloud", usage: null, latencyMs: 0 }), null);
  });
});

describe("v1.10.0 defaults.js & config-schema.js – showUsageInOverlay normalizace a import/export", () => {
  it("má výchozí showUsageInOverlay === false, validuje typy a zachovává stav při importu/exportu", () => {
    assert.equal(DEFAULT_SETTINGS.showUsageInOverlay, false);
    assert.equal(cloneDefaultSettings().showUsageInOverlay, false);

    assert.equal(normalizeSettings(null).showUsageInOverlay, false);
    assert.equal(normalizeSettings({ showUsageInOverlay: true }).showUsageInOverlay, true);
    assert.equal(normalizeSettings({ showUsageInOverlay: false }).showUsageInOverlay, false);
    assert.equal(normalizeSettings({ showUsageInOverlay: "true" }).showUsageInOverlay, false);
    assert.equal(normalizeSettings({ showUsageInOverlay: 1 }).showUsageInOverlay, false);

    const enabledSettings = { ...cloneDefaultSettings(), showUsageInOverlay: true };
    const exported = sanitizeSettingsForExport(enabledSettings);
    assert.equal(exported.showUsageInOverlay, true);

    assert.equal(mergeImportedSettings(exported, cloneDefaultSettings()).showUsageInOverlay, true);
    assert.equal(
      mergeImportedSettings({ ...exported, showUsageInOverlay: false }, enabledSettings).showUsageInOverlay,
      false
    );

    const legacyExport = { ...exported };
    delete legacyExport.showUsageInOverlay;
    assert.equal(mergeImportedSettings(legacyExport, enabledSettings).showUsageInOverlay, true);
  });
});

describe("v1.10.0 src/overlay-usage.js – buildOverlayUsageSummary a neblokující FX cache", () => {
  const sampleCompletion = {
    providerKind: "openrouter",
    model: "google/gemini-3.8-flash",
    usage: { promptTokens: 120, completionTokens: 95, totalTokens: 215, costUsd: 0.00012 },
    latencyMs: 800
  };

  it("při vypnutém přepínači nebo prázdném completion vrací null bez čtení FX úložiště", async () => {
    let fxReads = 0;
    let fxRefreshes = 0;
    const deps = {
      getFxStateFn: async () => {
        fxReads += 1;
        return { currency: SUPPORTED_CURRENCIES.CZK, rates: SAMPLE_RATES };
      },
      ensureFreshFxRatesFn: async () => { fxRefreshes += 1; }
    };

    assert.equal(await buildOverlayUsageSummary({ showUsageInOverlay: false }, sampleCompletion, deps), null);
    assert.equal(await buildOverlayUsageSummary(null, sampleCompletion, deps), null);
    assert.equal(await buildOverlayUsageSummary({ showUsageInOverlay: true }, null, deps), null);
    assert.equal(fxReads, 0, "Při vypnutém Nerd stats nesmí proběhnout čtení FX storage");
    assert.equal(fxRefreshes, 0);
  });

  it("při zapnutém přepínači čte cache bez síťového zdržení a při zastaralém kurzu spouští tichý refresh", async () => {
    const fixedNow = new Date("2026-12-15T15:00:00.000Z");

    let freshRefreshes = 0;
    const fresh = await buildOverlayUsageSummary({ showUsageInOverlay: true }, sampleCompletion, {
      getFxStateFn: async () => ({ currency: "CZK", rates: SAMPLE_RATES }),
      ensureFreshFxRatesFn: async () => { freshRefreshes += 1; },
      now: fixedNow
    });
    assert.ok(fresh.label.includes("Kč") && fresh.label.includes("215 tok"));
    assert.equal(freshRefreshes, 0);

    // Zastaralý kurz -> vrátí okamžitě ze staré cache, nečeká na pending promise refreshu
    const staleRates = { ...SAMPLE_RATES, validFor: "2026-12-10", fetchedAt: "2026-12-10T14:00:00.000Z" };
    let refreshArgs = null;
    let releaseRefresh;
    const pendingRefresh = new Promise((_res, rej) => {
      releaseRefresh = () => rej(new Error("Simulated offline refresh failure"));
    });

    const stale = await buildOverlayUsageSummary({ showUsageInOverlay: true }, sampleCompletion, {
      getFxStateFn: async () => ({ currency: "CZK", rates: staleRates }),
      ensureFreshFxRatesFn: (opts) => { refreshArgs = opts; return pendingRefresh; },
      now: fixedNow
    });
    assert.ok(stale.label.includes("Kč"), "Musí okamžitě použít uloženou cache bez čekání na síť");
    assert.deepEqual(refreshArgs, { force: false });

    releaseRefresh();
    await new Promise((r) => setTimeout(r, 15));

    // CZK bez jakékoli cache -> okamžitý fallback na USD + tichý refresh
    let missingRefreshes = 0;
    const noCache = await buildOverlayUsageSummary({ showUsageInOverlay: true }, sampleCompletion, {
      getFxStateFn: async () => ({ currency: "CZK", rates: null }),
      ensureFreshFxRatesFn: async () => { missingRefreshes += 1; },
      now: fixedNow
    });
    assert.equal(noCache.costText, "$0.00012");
    assert.equal(missingRefreshes, 1);
  });
});

describe(
  "v1.10.0 Živý Chrome CDP E2E • Options UI (záložka AI Statistiky – přepínač Nerd stats)",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });
    after(async () => {
      if (extSession) await extSession.close();
    });

    it("výchozí přepínač #stats-show-overlay-usage je OFF, přepnutí na ON se uloží a přežije reload, splňuje WCAG AA i 360px", async () => {
      const now = new Date();
      const nowIso = now.toISOString();
      const todayRates = { ...SAMPLE_RATES, validFor: getPragueClock(now).dateKey, fetchedAt: nowIso };
      const seedStats = appendUsageEvents(createEmptyUsageStats(now), [
        {
          timestamp: nowIso, profileId: "openrouter-gemini-3-8-flash", profileName: "Gemini 3.8 Flash (Chytrý)",
          model: "google/gemini-3.8-flash", providerKind: "openrouter",
          templateId: "writing-assistant", templateTitle: "Psaní – úprava a doplnění",
          status: "ok", usedFallback: false,
          usage: { promptTokens: 1240, completionTokens: 480, totalTokens: 1720, reasoningTokens: 0, cachedTokens: 200, costUsd: 0.00418 },
          latencyMs: 860
        },
        {
          timestamp: nowIso, profileId: "local-ollama", profileName: "Lokální Ollama",
          model: "gemma3:12b", providerKind: "local",
          templateId: "translate-smart-cz-en", templateTitle: "Přeložit CZ ↔ EN (AI)",
          status: "ok", usedFallback: false,
          usage: { promptTokens: 640, completionTokens: 310, totalTokens: 950, reasoningTokens: 0, cachedTokens: 0, costUsd: null },
          latencyMs: 1240
        }
      ]);

      await extSession.setViewportAndTheme({ width: 1280, height: 800, colorScheme: "light" });

      const toggleFlow = await extSession.evalJson(`(async () => {
        const waitFor = async (pred, ms = 6000) => {
          const end = Date.now() + ms;
          while (Date.now() < end) { if (await pred()) return; await new Promise((r) => setTimeout(r, 25)); }
          throw new Error("Timeout při čekání na aktualizaci záložky AI Statistiky.");
        };

        await chrome.storage.local.set({
          ${JSON.stringify(USAGE_STATS_STORAGE_KEY)}: ${JSON.stringify(seedStats)},
          ${JSON.stringify(FX_STATE_STORAGE_KEY)}: { currency: "CZK", rates: ${JSON.stringify(todayRates)} }
        });

        document.querySelector('.tab-btn[data-tab="stats"]').click();
        await waitFor(() => document.querySelectorAll("#stats-breakdown-body tbody tr").length === 2);

        const toggle = document.getElementById("stats-show-overlay-usage");
        const box = document.querySelector(".stats-overlay-pref");
        const initialChecked = Boolean(toggle?.checked);

        toggle.click();
        await waitFor(async () => {
          const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
          return bag[${JSON.stringify(STORAGE_KEY)}]?.showUsageInOverlay === true && !toggle.disabled;
        });

        const statusMsg = document.getElementById("global-status")?.textContent?.trim() || "";
        const storedAfterOn = (await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)}))[${JSON.stringify(STORAGE_KEY)}];
        const statusEl = document.getElementById("global-status");
        if (statusEl) statusEl.hidden = true;

        return {
          versionBadge: document.getElementById("app-version-badge")?.textContent?.trim(),
          aboutVersion: document.getElementById("about-version")?.textContent?.trim(),
          initialChecked,
          checkedAfterOn: Boolean(toggle.checked),
          storedFlagAfterOn: storedAfterOn?.showUsageInOverlay,
          labelText: box?.querySelector(".stats-overlay-pref-toggle")?.textContent?.trim() || "",
          hintText: box?.querySelector(".stats-pref-hint")?.textContent?.trim() || "",
          statusMsg
        };
      })()`);

      assert.equal(toggleFlow.versionBadge, `v${MANIFEST_VERSION}`);
      assert.equal(toggleFlow.aboutVersion, `v${MANIFEST_VERSION}`);
      assert.equal(toggleFlow.initialChecked, false);
      assert.equal(toggleFlow.checkedAfterOn, true);
      assert.equal(toggleFlow.storedFlagAfterOn, true);
      assert.match(toggleFlow.labelText, /Nerd stats/);
      assert.match(toggleFlow.hintText, /USD \/ CZK \/ EUR/);
      assert.match(toggleFlow.statusMsg, /zapnuto/i);

      await captureViewportScreenshot(extSession, "v110-options-stats-toggle.png");

      await extSession.send("Page.reload");
      const checkedAfterReload = await extSession.evalJson(`(async () => {
        const end = Date.now() + 8000;
        while (Date.now() < end) {
          if (document.querySelectorAll("#profiles-list .list-item").length > 0 && document.getElementById("stats-show-overlay-usage")) break;
          await new Promise((r) => setTimeout(r, 30));
        }
        document.querySelector('.tab-btn[data-tab="stats"]').click();
        await new Promise((r) => setTimeout(r, 80));
        return Boolean(document.getElementById("stats-show-overlay-usage")?.checked);
      })()`);
      assert.equal(checkedAfterReload, true, "Po reloadu musí přepínač zůstat zapnutý");

      for (const colorScheme of ["light", "dark"]) {
        for (const width of [1280, 360]) {
          await extSession.setViewportAndTheme({ width, height: 800, colorScheme });
          const audit = await extSession.evalJson(`(() => {
            ${CONTRAST_HELPER_FN}
            const label = document.querySelector(".stats-overlay-pref-toggle span");
            const hint = document.querySelector(".stats-pref-hint");
            return {
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              labelContrast: label ? contrastRatio(label) : 0,
              hintContrast: hint ? contrastRatio(hint) : 0
            };
          })()`);
          assert.ok(audit.overflow <= 0, `Overflow na ${width}px (${colorScheme}): +${audit.overflow}px`);
          assert.ok(audit.labelContrast >= 4.5, `Kontrast popisku (${colorScheme}): ${audit.labelContrast}`);
          assert.ok(audit.hintContrast >= 4.5, `Kontrast hintu (${colorScheme}): ${audit.hintContrast}`);
        }
      }

      await extSession.setViewportAndTheme({ width: 1280, height: 800, colorScheme: "light" });
      const backOff = await extSession.evalJson(`(async () => {
        const toggle = document.getElementById("stats-show-overlay-usage");
        toggle.click();
        const end = Date.now() + 6000;
        while (Date.now() < end) {
          const bag = await chrome.storage.local.get(${JSON.stringify(STORAGE_KEY)});
          if (bag[${JSON.stringify(STORAGE_KEY)}]?.showUsageInOverlay === false && !toggle.disabled) {
            return { checked: toggle.checked, stored: bag[${JSON.stringify(STORAGE_KEY)}].showUsageInOverlay };
          }
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error("Timeout při vypnutí přepínače Nerd stats.");
      })()`);
      assert.deepEqual(backOff, { checked: false, stored: false });
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);

describe(
  "v1.10.0 Živý Chrome CDP E2E • Čtecí bublina, inline mini-lišta a editovatelná pole",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let server;
    let pageSession;

    before(async () => {
      server = await startPageTestServer(EXT_ROOT);
      pageSession = await launchTestPageSession(CHROME_BINARY, `${server.origin}/__test__/page.html`);
      await pageSession.send("Emulation.setDeviceMetricsOverride", {
        width: 1280, height: 800, deviceScaleFactor: 1, mobile: false
      });
    });
    after(async () => {
      if (pageSession) await pageSession.close();
      if (server) await server.close();
    });

    it("čtecí bublina: OFF bez štítku, ON s badge + tooltipem v CZK, přepnutí šablony i varianty lokální/cloud/překladač", async () => {
      const mk = (c) => formatOverlayUsageSummary(c, { currency: "CZK", rates: SAMPLE_RATES });
      const openRouterCzk = mk({
        providerKind: "openrouter", model: "google/gemini-3.8-flash",
        usage: { promptTokens: 150, completionTokens: 65, totalTokens: 215, cachedTokens: 40, costUsd: 0.00012 },
        latencyMs: 820
      });
      const localSummary = mk({
        providerKind: "local", model: "gemma3:12b",
        usage: { promptTokens: 160, completionTokens: 55, totalTokens: 215, costUsd: null }, latencyMs: 1200
      });
      const cloudSummary = mk({
        providerKind: "cloud", model: "custom/gpt-x",
        usage: { promptTokens: 140, completionTokens: 75, totalTokens: 215, costUsd: null }, latencyMs: 800
      });
      const translatorSummary = mk({
        providerKind: "translator", model: "google-translate (en→cs)", usage: null, latencyMs: 180
      });
      const templates = [
        { id: "translate-smart-cz-en", title: "Přeložit CZ ↔ EN (AI)", isDefault: false },
        { id: "writing-assistant", title: "Psaní – úprava a doplnění", isDefault: true },
        { id: "quick-translate-cz-en", title: "Přeložit CZ ↔ EN (bez AI)", isDefault: false }
      ];

      // 1. Výchozí OFF vs. 2. Zapnuté ON (OpenRouter v CZK) + geometrie
      const popState = await pageSession.evalJson(`(async () => {
        const openPop = async (reqId, usageSummary, result) => {
          const range = document.createRange();
          range.selectNodeContents(document.getElementById("demo-p1"));
          const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
          await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
            type: "PISARIO_EXTRACT_CONTEXT", requestId: reqId, templateId: "translate-smart-cz-en",
            blacklist: [], limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
          });
          await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
            type: "PISARIO_APPLY_RESULT", requestId: reqId, result,
            templateId: "translate-smart-cz-en", templateTitle: "Přeložit CZ ↔ EN (AI)",
            profileName: "Gemini 3.8 Flash (Chytrý)", usedFallback: false, usageSummary,
            readonlyMode: "popover", availableTemplates: ${JSON.stringify(templates)}
          });
        };

        await openPop("req-pop-off", null, "Nástroje umělé inteligence pomáhají týmům každý den psát srozumitelnější zprávy.");
        const shadow = document.getElementById("pisario-root").shadowRoot;
        const off = {
          hasPopover: Boolean(shadow.querySelector(".pisario-popover")),
          hasUsageBadge: Boolean(shadow.querySelector(".pisario-badge-usage, [data-pisario-usage]"))
        };

        await openPop("req-pop-on", ${JSON.stringify(openRouterCzk)}, "Nástroje umělé inteligence pomáhají týmům každý den psát srozumitelnější zprávy napříč jazyky.");
        const footer = shadow.querySelector(".pisario-popover-footer");
        const meta = shadow.querySelector(".pisario-footer-meta");
        const actions = shadow.querySelector(".pisario-footer-actions");
        const badge = shadow.querySelector(".pisario-badge-usage");
        const fR = footer.getBoundingClientRect(), mR = meta.getBoundingClientRect();
        const aR = actions.getBoundingClientRect(), bR = badge.getBoundingClientRect();
        const mid = (r) => (r.top + r.bottom) / 2;
        return {
          off,
          on: {
            text: badge.textContent,
            title: badge.getAttribute("title"),
            dataAttr: badge.getAttribute("data-pisario-usage"),
            badgeClipped: badge.scrollWidth > badge.clientWidth + 1,
            badgeRightOutsideMeta: bR.right > mR.right + 1,
            metaOverlapsActions: mR.right > aR.left + 1,
            footerHeight: Math.round(fR.height),
            midDiff: Math.abs(mid(mR) - mid(aR))
          }
        };
      })()`);

      assert.deepEqual(popState.off, { hasPopover: true, hasUsageBadge: false });
      assert.equal(popState.on.text, openRouterCzk.label);
      assert.equal(popState.on.title, openRouterCzk.tooltip);
      assert.equal(popState.on.dataAttr, "true");
      assert.equal(popState.on.badgeClipped, false);
      assert.equal(popState.on.badgeRightOutsideMeta, false);
      assert.equal(popState.on.metaOverlapsActions, false);
      assert.ok(popState.on.footerHeight <= 48, `Patička se zalomila: ${popState.on.footerHeight}px`);
      assert.ok(popState.on.midDiff <= 6);

      await captureViewportScreenshot(pageSession, "v110-reading-popover-nerd-stats.png");

      for (const scheme of ["light", "dark"]) {
        await pageSession.setColorScheme(scheme);
        const ratio = await pageSession.evalJson(`(() => {
          ${CONTRAST_HELPER_FN}
          const b = document.getElementById("pisario-root").shadowRoot.querySelector(".pisario-badge-usage");
          return b ? contrastRatio(b) : 0;
        })()`);
        assert.ok(ratio >= 4.5, `Kontrast .pisario-badge-usage (${scheme}): ${ratio}`);
      }
      await pageSession.setColorScheme("light");

      // 3. Přepnutí šablony v bublině (lokální -> cloud -> překladač)
      const switchRes = await pageSession.evalJson(`(async () => {
        const origSend = window.chrome.runtime.sendMessage.bind(window.chrome.runtime);
        const queue = [
          { ok: true, result: "Lokální úprava textu z Ollamy.", templateId: "writing-assistant", profileName: "Lokální Ollama", usedFallback: false, usageSummary: ${JSON.stringify(localSummary)} },
          { ok: true, result: "Cloud výsledek bez ceny v API.", templateId: "translate-smart-cz-en", profileName: "Custom Cloud", usedFallback: false, usageSummary: ${JSON.stringify(cloudSummary)} },
          { ok: true, result: "Okamžitý překlad bez AI.", templateId: "quick-translate-cz-en", profileName: "Google Translate (Web)", usedFallback: false, googleTranslateUrl: "https://translate.google.com/?sl=en&tl=cs&text=Hello&op=translate", usageSummary: ${JSON.stringify(translatorSummary)} }
        ];
        window.chrome.runtime.sendMessage = async (msg) =>
          msg?.type === "PISARIO_RERUN_POPOVER" && queue.length > 0 ? queue.shift() : origSend(msg);

        try {
          const shadow = document.getElementById("pisario-root").shadowRoot;
          const select = shadow.querySelector(".pisario-select");
          const out = [];
          for (const tplId of ["writing-assistant", "translate-smart-cz-en", "quick-translate-cz-en"]) {
            select.value = tplId;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise((r) => setTimeout(r, 90));
            const b = shadow.querySelector(".pisario-badge-usage");
            out.push({
              label: b?.textContent || "",
              tooltip: b?.getAttribute("title") || "",
              footerHeight: Math.round(shadow.querySelector(".pisario-popover-footer").getBoundingClientRect().height)
            });
          }
          shadow.querySelector('.pisario-popover-header .pisario-icon-btn[aria-label="Zavřít čtecí bublinu"]').click();
          return out;
        } finally {
          window.chrome.runtime.sendMessage = origSend;
        }
      })()`);

      assert.equal(switchRes[0].label, "Zdarma · 215 tok · 1,2 s");
      assert.ok(switchRes[0].tooltip.includes("Zdarma (lokální / LAN)"));
      assert.equal(switchRes[1].label, "215 tok · 800 ms");
      assert.equal(switchRes[1].tooltip.includes("Cena:"), false);
      assert.equal(switchRes[2].label, "180 ms");
      assert.ok(switchRes[2].tooltip.includes("Zdarma (překladač bez AI)"));
      assert.ok(switchRes[2].footerHeight <= 48);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("inline mini-lišta: zobrazí usage badge na 1 řádku bez přetečení a zachová metriku při přechodu mini-lišta ↔ bublina", async () => {
      const mk = (c) => formatOverlayUsageSummary(c, { currency: "CZK", rates: SAMPLE_RATES });
      const initialCzk = mk({
        providerKind: "openrouter", model: "google/gemini-3.5-flash-lite",
        usage: { promptTokens: 150, completionTokens: 65, totalTokens: 215, costUsd: 0.00012 }, latencyMs: 820
      });
      const rerunLocal = mk({
        providerKind: "local", model: "gemma3:12b",
        usage: { promptTokens: 180, completionTokens: 60, totalTokens: 240, costUsd: null }, latencyMs: 1100
      });

      const inlineState = await pageSession.evalJson(`(async () => {
        const p2 = document.getElementById("demo-p2");
        const range = document.createRange(); range.selectNodeContents(p2);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT", requestId: "req-inline-nerd", templateId: "translate-smart-cz-en",
          blacklist: [], limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT", requestId: "req-inline-nerd",
          result: "Nové vydání přináší okamžitý přímý překlad a bezeztrátové vrácení originálu pro každý odstavec.",
          templateId: "translate-smart-cz-en", templateTitle: "Přeložit CZ ↔ EN (AI)",
          profileName: "Gemini 3.5 Flash Lite", usedFallback: false,
          usageSummary: ${JSON.stringify(initialCzk)}, readonlyMode: "inline",
          availableTemplates: [
            { id: "translate-smart-cz-en", title: "Přeložit CZ ↔ EN (AI)", isDefault: false },
            { id: "writing-assistant", title: "Psaní – úprava a doplnění", isDefault: true }
          ]
        });
        const shadow = document.getElementById("pisario-root").shadowRoot;
        const inlineToastText = shadow.querySelector(".pisario-toast")?.textContent || "";
        p2.querySelector("span.pisario-inline-replaced").click();
        await new Promise((r) => setTimeout(r, 40));
        const toolbar = shadow.querySelector(".pisario-inline-toolbar");
        const usageBadge = toolbar.querySelector(".pisario-badge-usage");
        const mids = [...toolbar.children].map((el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; });
        return {
          inlineToastText,
          badgeText: usageBadge?.textContent || "",
          badgeTitle: usageBadge?.getAttribute("title") || "",
          badgeClipped: usageBadge ? usageBadge.scrollWidth > usageBadge.clientWidth + 1 : true,
          toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
          toolbarHeight: Math.round(toolbar.getBoundingClientRect().height),
          childMidSpread: Math.max(...mids) - Math.min(...mids)
        };
      })()`);

      assert.ok(inlineState.inlineToastText.includes(`• ${initialCzk.label}`));
      assert.equal(inlineState.badgeText, initialCzk.label);
      assert.equal(inlineState.badgeTitle, initialCzk.tooltip);
      assert.equal(inlineState.badgeClipped, false);
      assert.ok(inlineState.toolbarOverflow <= 1);
      assert.ok(inlineState.toolbarHeight <= 44, `Mini-lišta se zalomila: ${inlineState.toolbarHeight}px`);
      assert.ok(inlineState.childMidSpread <= 4, `Prvky nejsou na 1 řádku: spread=${inlineState.childMidSpread}px`);

      await captureViewportScreenshot(pageSession, "v110-inline-toolbar-nerd-stats.png");

      const roundTrip = await pageSession.evalJson(`(async () => {
        const origSend = window.chrome.runtime.sendMessage.bind(window.chrome.runtime);
        window.chrome.runtime.sendMessage = async (msg) =>
          msg?.type === "PISARIO_RERUN_POPOVER"
            ? { ok: true, result: "Přeformulovaný odstavec z lokální Ollamy.", templateId: msg.templateId, profileName: "Lokální Ollama", usedFallback: false, usageSummary: ${JSON.stringify(rerunLocal)} }
            : origSend(msg);
        try {
          const shadow = document.getElementById("pisario-root").shadowRoot;
          [...shadow.querySelectorAll(".pisario-inline-toolbar button")].find((b) => b.textContent.includes("V bublině")).click();
          await new Promise((r) => setTimeout(r, 40));
          const popoverBadgeBefore = shadow.querySelector(".pisario-popover .pisario-badge-usage")?.textContent || "";

          const select = shadow.querySelector(".pisario-popover .pisario-select");
          select.value = "writing-assistant";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          await new Promise((r) => setTimeout(r, 90));
          const popoverBadgeAfterSwitch = shadow.querySelector(".pisario-popover .pisario-badge-usage")?.textContent || "";

          shadow.querySelector(".pisario-popover .pisario-btn-secondary").click();
          await new Promise((r) => setTimeout(r, 40));
          document.querySelector("#demo-p2 span.pisario-inline-replaced").click();
          await new Promise((r) => setTimeout(r, 40));
          const toolbarBadgeAfterReplace = shadow.querySelector(".pisario-inline-toolbar .pisario-badge-usage")?.textContent || "";

          [...shadow.querySelectorAll(".pisario-inline-toolbar button")].find((b) => b.textContent.includes("Vrátit originál")).click();
          await new Promise((r) => setTimeout(r, 30));
          return {
            popoverBadgeBefore, popoverBadgeAfterSwitch, toolbarBadgeAfterReplace,
            restored: !document.querySelector("#demo-p2 span.pisario-inline-replaced")
          };
        } finally {
          window.chrome.runtime.sendMessage = origSend;
        }
      })()`);

      assert.equal(roundTrip.popoverBadgeBefore, initialCzk.label);
      assert.equal(roundTrip.popoverBadgeAfterSwitch, rerunLocal.label);
      assert.equal(roundTrip.toolbarBadgeAfterReplace, rerunLocal.label);
      assert.equal(roundTrip.restored, true);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });

    it("editovatelná pole (textarea a contenteditable): při OFF bez toastu, při ON kompaktní info toast Upraveno • <profil> · <metrika>", async () => {
      const sampleUsage = formatOverlayUsageSummary(
        {
          providerKind: "openrouter", model: "google/gemini-3.8-flash",
          usage: { promptTokens: 90, completionTokens: 40, totalTokens: 130, costUsd: 0.00012 },
          latencyMs: 650
        },
        { currency: "CZK", rates: SAMPLE_RATES }
      );

      const editRes = await pageSession.evalJson(`(async () => {
        const ta = document.getElementById("demo-textarea");
        const ce = document.getElementById("demo-ce");
        const shadow = () => document.getElementById("pisario-root")?.shadowRoot;
        const runOnTextarea = async (reqId, initialVal, result, opts = {}) => {
          window.PisarContentBridge.overlay.hideToast();
          ta.value = initialVal;
          ta.focus();
          ta.setSelectionRange(0, 0);
          await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
            type: "PISARIO_EXTRACT_CONTEXT", requestId: reqId, templateId: "writing-assistant",
            blacklist: [], limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
          });
          await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
            type: "PISARIO_APPLY_RESULT", requestId: reqId, result,
            templateId: "writing-assistant", templateTitle: "Psaní – úprava a doplnění",
            profileName: opts.profileName || "Gemini 3.8 Flash",
            usedFallback: Boolean(opts.usedFallback),
            usageSummary: opts.usageSummary ?? null
          });
          const el = shadow()?.querySelector(".pisario-toast");
          return { value: ta.value, toast: el?.textContent || null, variant: el?.dataset?.variant || null };
        };

        const off = await runOnTextarea("req-ta-off", "Testovaci veta.", "Testovací věta.", { usageSummary: null });
        const on = await runOnTextarea("req-ta-on", "Druha veta.", "Druhá věta.", { usageSummary: ${JSON.stringify(sampleUsage)} });
        const unchanged = await runOnTextarea("req-ta-unch", "Druhá věta.", "Druhá věta.", { usageSummary: ${JSON.stringify(sampleUsage)} });
        const fallback = await runOnTextarea("req-ta-fb", "Treti veta.", "Třetí věta.", {
          profileName: "Lokální Ollama", usedFallback: true, usageSummary: ${JSON.stringify(sampleUsage)}
        });

        // Contenteditable při ON -> také zobrazí info toast
        window.PisarContentBridge.overlay.hideToast();
        ce.textContent = "Text v editoru bez hacku.";
        ce.focus();
        const r = document.createRange(); r.selectNodeContents(ce);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_EXTRACT_CONTEXT", requestId: "req-ce-on", templateId: "writing-assistant",
          blacklist: [], limits: { maxFullFieldChars: 10000, maxSelectionChars: 40000 }
        });
        await window.__PISARIO_TEST_BRIDGE__.dispatchRuntimeMessage({
          type: "PISARIO_APPLY_RESULT", requestId: "req-ce-on", result: "Text v editoru bez háčků.",
          templateId: "writing-assistant", templateTitle: "Psaní – úprava a doplnění",
          profileName: "Gemini 3.8 Flash", usedFallback: false,
          usageSummary: ${JSON.stringify(sampleUsage)}
        });
        await new Promise((res) => setTimeout(res, 60));
        const ceToast = shadow()?.querySelector(".pisario-toast")?.textContent || null;

        return { off, on, unchanged, fallback, ceToast };
      })()`);

      assert.equal(editRes.off.value, "Testovací věta.");
      assert.equal(editRes.off.toast, null);
      assert.equal(editRes.on.variant, "info");
      assert.equal(editRes.on.toast, `Upraveno • Gemini 3.8 Flash · ${sampleUsage.label}`);
      assert.equal(editRes.unchanged.toast, `Text je již v pořádku (beze změn) • Gemini 3.8 Flash · ${sampleUsage.label}`);
      assert.equal(editRes.fallback.toast, `Upraveno (záložní profil: Lokální Ollama) · ${sampleUsage.label}`);
      assert.equal(editRes.ceToast, `Upraveno • Gemini 3.8 Flash · ${sampleUsage.label}`);
      assert.deepEqual(pageSession.getRuntimeErrors(), []);
    });
  }
);
