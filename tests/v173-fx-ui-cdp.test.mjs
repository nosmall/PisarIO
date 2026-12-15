/**
 * Živý Chrome CDP E2E test pro PísařIO v1.7.3 – přepínač měny nákladů USD / CZK / EUR
 * podle denního kurzu ČNB v záložce AI Statistiky.
 *
 * Spuštění: node --test ./tests/v173-fx-ui-cdp.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  FX_STATE_STORAGE_KEY,
  SHORTCUT_INDEX_STORAGE_KEY,
  USAGE_STATS_STORAGE_KEY
} from "../pisario-extension/src/core/defaults.js";
import { formatFxRateBadge, getPragueClock } from "../pisario-extension/src/core/fx-rates.js";
import {
  appendUsageEvents,
  createEmptyUsageStats,
  formatDisplayCost
} from "../pisario-extension/src/core/usage-stats.js";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")
).version;

const CHROME_BINARY = findChromiumBinary();
const SCREENSHOT_DIR = process.env.PISARIO_FX_SCREENSHOT_DIR || "";

describe(
  "v1.7.3 Živý Chrome CDP E2E • Přepínač měn USD / CZK / EUR v AI Statistikách",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });

    after(async () => {
      if (extSession) await extSession.close();
    });

    it("přepíná USD -> CZK -> EUR -> USD, drží sekundární USD, exportuje CSV, neuniká do Sync a nemá overflow na 360px", async () => {
      const now = new Date();
      const nowIso = now.toISOString();
      const pragueToday = getPragueClock(now).dateKey;

      const sampleRates = {
        validFor: pragueToday,
        fetchedAt: nowIso,
        source: "cnb-json",
        czkPerUsd: 22.65,
        czkPerEur: 24.5
      };

      const seedStats = appendUsageEvents(createEmptyUsageStats(now), [
        {
          timestamp: nowIso,
          profileId: "cloud-openrouter",
          profileName: "OpenRouter Fast",
          model: "google/gemini-2.5-flash",
          providerKind: "openrouter",
          templateId: "fix-grammar-cz",
          templateTitle: "Opravit češtinu a pravopis",
          status: "ok",
          usedFallback: false,
          usage: {
            promptTokens: 1450,
            completionTokens: 620,
            totalTokens: 2070,
            reasoningTokens: 0,
            cachedTokens: 300,
            costUsd: 0.00528
          },
          latencyMs: 920
        },
        {
          timestamp: nowIso,
          profileId: "cloud-openrouter",
          profileName: "OpenRouter Fast",
          model: "openai/gpt-4.1-mini",
          providerKind: "openrouter",
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          status: "ok",
          usedFallback: false,
          usage: {
            promptTokens: 980,
            completionTokens: 410,
            totalTokens: 1390,
            reasoningTokens: 0,
            cachedTokens: 0,
            costUsd: 0.00225
          },
          latencyMs: 1180
        },
        {
          timestamp: nowIso,
          profileId: "local-ollama",
          profileName: "Lokální Ollama",
          model: "gemma3:12b",
          providerKind: "local",
          templateId: "fix-grammar-cz",
          templateTitle: "Opravit češtinu a pravopis",
          status: "ok",
          usedFallback: false,
          usage: {
            promptTokens: 840,
            completionTokens: 380,
            totalTokens: 1220,
            reasoningTokens: 0,
            cachedTokens: 0,
            costUsd: null
          },
          latencyMs: 2150
        },
        {
          timestamp: nowIso,
          profileId: "custom-api",
          profileName: "Custom Cloud",
          model: "custom/model-x",
          providerKind: "cloud",
          templateId: "shorten-text",
          templateTitle: "Zkrátit a zpřehlednit",
          status: "ok",
          usedFallback: true,
          usage: {
            promptTokens: 520,
            completionTokens: 210,
            totalTokens: 730,
            reasoningTokens: 0,
            cachedTokens: 0,
            costUsd: null
          },
          latencyMs: 1040
        }
      ]);

      await extSession.setViewportAndTheme({ width: 1280, height: 800, colorScheme: "light" });

      // 1. Příprava zachytávače fetch a CSV downloadu + seed statistik (výchozí USD bez kurzů)
      const usdView = await extSession.evalJson(`(async () => {
        const waitFor = async (predicate, timeoutMs = 6000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error("Timeout při čekání na aktualizaci DOM AI Statistik.");
        };

        window.__pisarioTest = {
          cnbFetchCount: 0,
          failCnbFetch: false,
          lastCsv: ""
        };

        const origFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const url = typeof input === "string" ? input : input?.url || "";
          if (url.includes("cnb.cz")) {
            window.__pisarioTest.cnbFetchCount += 1;
            if (window.__pisarioTest.failCnbFetch) {
              throw new TypeError("Simulated offline network error");
            }
          }
          return origFetch(input, init);
        };

        const origCreateObjectURL = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          if (blob instanceof Blob && String(blob.type).includes("text/csv")) {
            blob.text().then((txt) => {
              window.__pisarioTest.lastCsv = txt;
            });
          }
          return origCreateObjectURL(blob);
        };

        const origAnchorClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          if (this.download && this.download.endsWith(".csv")) {
            return;
          }
          return origAnchorClick.apply(this, arguments);
        };

        const captureCsv = async () => {
          window.__pisarioTest.lastCsv = "";
          document.getElementById("btn-stats-export-csv").click();
          await waitFor(() => window.__pisarioTest.lastCsv.length > 0);
          return window.__pisarioTest.lastCsv;
        };
        window.__pisarioCaptureCsv = captureCsv;

        await chrome.storage.local.set({
          ${JSON.stringify(USAGE_STATS_STORAGE_KEY)}: ${JSON.stringify(seedStats)}
        });

        document.querySelector('.tab-btn[data-tab="stats"]').click();
        await waitFor(() =>
          document.querySelectorAll("#stats-breakdown-body tbody tr").length === 4
        );

        const group = document.querySelector("#stats-kpi-cost .stats-currency-group");
        const buttons = Array.from(document.querySelectorAll("#stats-kpi-cost .stats-currency-btn"));
        await new Promise((r) => setTimeout(r, 60));

        return {
          versionBadge: document.getElementById("app-version-badge")?.textContent?.trim(),
          aboutVersion: document.getElementById("about-version")?.textContent?.trim(),
          hasHead: Boolean(document.querySelector("#stats-kpi-cost .stats-kpi-head")),
          labelText: document.querySelector("#stats-kpi-cost .stats-kpi-label")?.textContent?.trim(),
          groupRole: group?.getAttribute("role"),
          groupAriaLabel: group?.getAttribute("aria-label"),
          buttons: buttons.map((b) => ({
            currency: b.dataset.currency,
            text: b.textContent.trim(),
            pressed: b.getAttribute("aria-pressed"),
            active: b.classList.contains("is-active")
          })),
          kpiValue: document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.trim(),
          kpiSub: document.querySelector("#stats-kpi-cost .stats-kpi-sub")?.textContent?.trim(),
          hasFxMeta: Boolean(document.getElementById("stats-kpi-fx-meta")),
          unpricedText: document.getElementById("stats-unpriced-notice")?.textContent?.trim(),
          cnbFetchCount: window.__pisarioTest.cnbFetchCount
        };
      })()`);

      assert.equal(usdView.versionBadge, `v${MANIFEST_VERSION}`);
      assert.equal(usdView.aboutVersion, `v${MANIFEST_VERSION}`);
      assert.equal(usdView.hasHead, true);
      assert.equal(usdView.labelText, "Celkové náklady (API)");
      assert.equal(usdView.groupRole, "group");
      assert.equal(usdView.groupAriaLabel, "Měna zobrazení nákladů");
      assert.deepEqual(usdView.buttons, [
        { currency: "USD", text: "USD", pressed: "true", active: true },
        { currency: "CZK", text: "CZK", pressed: "false", active: false },
        { currency: "EUR", text: "EUR", pressed: "false", active: false }
      ]);
      assert.equal(usdView.kpiValue, "$0.00753");
      assert.match(usdView.kpiSub, /\$/);
      assert.equal(usdView.hasFxMeta, false, "V režimu USD se meta řádek kurzu ČNB nesmí zobrazit");
      assert.match(usdView.unpricedText, /\(\$0\.00\)/);
      assert.equal(usdView.cnbFetchCount, 0, "Při výchozím USD nesmí proběhnout žádný dotaz na ČNB");

      if (SCREENSHOT_DIR) {
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
        await extSession.setViewportAndTheme({ width: 1280, height: 800, colorScheme: "light" });
        await extSession.captureScreenshot(path.join(SCREENSHOT_DIR, "stats-usd-1280x800.png"));
      }

      const csvUsd = await extSession.evalJson(`window.__pisarioCaptureCsv()`);
      assert.equal(csvUsd.includes("Kurz_CNB_datum"), false);

      // 2. Přednačti dnešní platný kurz ČNB do chrome.storage.local a přepni na CZK (offline-safe, 0 fetch)
      const czkView = await extSession.evalJson(`(async () => {
        const waitFor = async (predicate, timeoutMs = 6000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (await predicate()) return;
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error("Timeout při čekání na přepnutí do CZK.");
        };

        await chrome.storage.local.set({
          ${JSON.stringify(FX_STATE_STORAGE_KEY)}: {
            currency: "USD",
            rates: ${JSON.stringify(sampleRates)}
          }
        });
        await new Promise((r) => setTimeout(r, 60));

        document.querySelector('#stats-kpi-cost .stats-currency-btn[data-currency="CZK"]').click();
        await waitFor(() =>
          document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.includes("Kč")
        );
        let storedFx = null;
        await waitFor(async () => {
          const btn = document.getElementById("btn-stats-refresh-fx");
          if (!btn || btn.disabled) return false;
          storedFx = (
            await chrome.storage.local.get(${JSON.stringify(FX_STATE_STORAGE_KEY)})
          )[${JSON.stringify(FX_STATE_STORAGE_KEY)}];
          return storedFx?.currency === "CZK";
        });

        const breakdownRows = Array.from(
          document.querySelectorAll("#stats-breakdown-body tbody tr")
        ).map((tr) => {
          const costCell = tr.children[3];
          return {
            title: tr.querySelector(".stats-entity-title")?.textContent?.trim(),
            main: costCell.querySelector(".stats-cell-main")?.textContent?.trim(),
            mainTitle: costCell.querySelector(".stats-cell-main")?.getAttribute("title") || "",
            sub: costCell.querySelector(".stats-cell-sub")?.textContent?.trim()
          };
        });

        const recentRows = Array.from(
          document.querySelectorAll("#stats-recent-body tbody tr")
        ).map((tr) => {
          const costCell = tr.children[4];
          return {
            model: tr.children[1].querySelector(".stats-cell-main")?.textContent?.trim(),
            main: costCell.querySelector(".stats-cell-main")?.textContent?.trim() || null,
            sub: costCell.querySelector(".stats-cell-sub")?.textContent?.trim() || null,
            text: costCell.textContent.trim()
          };
        });

        const globalStatus = document.getElementById("global-status");
        if (globalStatus) {
          globalStatus.hidden = true;
        }
        await new Promise((r) => setTimeout(r, 60));

        return {
          czkPressed: document
            .querySelector('#stats-kpi-cost .stats-currency-btn[data-currency="CZK"]')
            ?.getAttribute("aria-pressed"),
          kpiValue: document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.trim(),
          kpiSub: document.querySelector("#stats-kpi-cost .stats-kpi-sub")?.textContent?.trim(),
          fxMetaText: document.getElementById("stats-kpi-fx-meta")?.textContent?.trim(),
          badgeTitle: document.querySelector("#stats-kpi-fx-meta .stats-fx-badge")?.getAttribute("title") || "",
          refreshAria: document.getElementById("btn-stats-refresh-fx")?.getAttribute("aria-label"),
          unpricedText: document.getElementById("stats-unpriced-notice")?.textContent?.trim(),
          breakdownRows,
          recentRows,
          storedCurrency: storedFx?.currency,
          cnbFetchCount: window.__pisarioTest.cnbFetchCount
        };
      })()`);

      const expectedCzkTotal = formatDisplayCost(0.00753, { currency: "CZK", rates: sampleRates });
      const expectedCzkBadge = formatFxRateBadge("CZK", sampleRates);

      assert.equal(czkView.czkPressed, "true");
      assert.equal(czkView.kpiValue, expectedCzkTotal);
      assert.match(czkView.kpiSub, /Kč/);
      assert.equal(czkView.kpiSub.includes("$"), false);
      assert.ok(czkView.fxMetaText.includes("USD: $0.00753"), `Meta musí obsahovat původní USD: ${czkView.fxMetaText}`);
      assert.ok(
        czkView.fxMetaText.includes(expectedCzkBadge.shortLabel),
        `Meta musí obsahovat štítek ČNB (${expectedCzkBadge.shortLabel}): ${czkView.fxMetaText}`
      );
      assert.equal(czkView.badgeTitle, expectedCzkBadge.tooltip);
      assert.equal(czkView.refreshAria, "Obnovit kurz ČNB");
      assert.match(czkView.unpricedText, /\(0,00 Kč\)/);
      assert.equal(czkView.storedCurrency, "CZK");
      assert.equal(czkView.cnbFetchCount, 0, "Platný dnešní kurz z cache nesmí vyvolat fetch na ČNB");

      const geminiBreakdown = czkView.breakdownRows.find((r) => r.title === "google/gemini-2.5-flash");
      assert.equal(
        geminiBreakdown.main,
        formatDisplayCost(0.00528, { currency: "CZK", rates: sampleRates })
      );
      assert.ok(geminiBreakdown.mainTitle.includes("$0.00528"));
      assert.ok(geminiBreakdown.sub.startsWith("$0.00528 • "), `Podřádek musí předřadit USD: ${geminiBreakdown.sub}`);

      const ollamaBreakdown = czkView.breakdownRows.find((r) => r.title === "gemma3:12b");
      assert.equal(ollamaBreakdown.main, "0,00 Kč");
      assert.equal(ollamaBreakdown.sub.includes("$"), false);

      const unpricedBreakdown = czkView.breakdownRows.find((r) => r.title === "custom/model-x");
      assert.equal(unpricedBreakdown.main, "–");
      assert.equal(unpricedBreakdown.sub, "bez ceny v API");

      const geminiRecent = czkView.recentRows.find((r) => r.model === "google/gemini-2.5-flash");
      assert.equal(
        geminiRecent.main,
        formatDisplayCost(0.00528, { currency: "CZK", rates: sampleRates })
      );
      assert.equal(geminiRecent.sub, "$0.00528");

      const ollamaRecent = czkView.recentRows.find((r) => r.model === "gemma3:12b");
      assert.equal(ollamaRecent.main, null);
      assert.equal(ollamaRecent.sub, null);
      assert.equal(ollamaRecent.text, "0,00 Kč");

      const unpricedRecent = czkView.recentRows.find((r) => r.model === "custom/model-x");
      assert.equal(unpricedRecent.text, "–");

      if (SCREENSHOT_DIR) {
        await extSession.captureScreenshot(path.join(SCREENSHOT_DIR, "stats-czk-1280x800.png"));
      }

      const csvCzk = await extSession.evalJson(`window.__pisarioCaptureCsv()`);
      assert.ok(csvCzk.includes("Naklady_USD"));
      assert.ok(csvCzk.includes("Naklady_CZK"));
      assert.ok(csvCzk.includes("Kurz_CNB_USD_CZK"));
      assert.ok(csvCzk.includes("Kurz_CNB_datum"));
      assert.ok(csvCzk.includes(pragueToday));

      // 3. Přepnutí na EUR + offline fallbacky + návrat na USD + kontrola neunikání do Sync
      const transitions = await extSession.evalJson(`(async () => {
        const waitFor = async (predicate, timeoutMs = 6000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (await predicate()) return;
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error("Timeout při přechodech měn EUR / offline / USD.");
        };

        // Přepnutí CZK -> EUR
        document.querySelector('#stats-kpi-cost .stats-currency-btn[data-currency="EUR"]').click();
        await waitFor(() =>
          document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.includes("€")
        );
        await waitFor(async () => {
          const btn = document.getElementById("btn-stats-refresh-fx");
          if (!btn || btn.disabled) return false;
          const stored = (
            await chrome.storage.local.get(${JSON.stringify(FX_STATE_STORAGE_KEY)})
          )[${JSON.stringify(FX_STATE_STORAGE_KEY)}];
          return stored?.currency === "EUR";
        });

        const eurValue = document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.trim();
        const eurMeta = document.getElementById("stats-kpi-fx-meta")?.textContent?.trim();
        const eurUnpriced = document.getElementById("stats-unpriced-notice")?.textContent?.trim();
        const csvEur = await window.__pisarioCaptureCsv();

        // Ruční obnova ↻ v offline režimu s existující cache -> zobrazí "(offline cache)"
        window.__pisarioTest.failCnbFetch = true;
        document.getElementById("btn-stats-refresh-fx").click();
        await waitFor(() =>
          document.getElementById("stats-kpi-fx-meta")?.textContent?.includes("(offline cache)")
        );
        const offlineCachedMeta = document.getElementById("stats-kpi-fx-meta")?.textContent?.trim();
        const offlineCachedValue = document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.trim();

        // První přepnutí offline bez cache -> bezpečný fallback na USD + varovný meta řádek
        await chrome.storage.local.set({
          ${JSON.stringify(FX_STATE_STORAGE_KEY)}: { currency: "USD", rates: null }
        });
        await waitFor(() => !document.getElementById("stats-kpi-fx-meta"));

        document.querySelector('#stats-kpi-cost .stats-currency-btn[data-currency="CZK"]').click();
        await waitFor(() =>
          document
            .getElementById("stats-kpi-fx-meta")
            ?.textContent?.includes("Kurz ČNB nedostupný – zobrazeno v USD")
        );
        const offlineNoCacheValue = document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.trim();
        const offlineNoCacheMeta = document.getElementById("stats-kpi-fx-meta")?.textContent?.trim();
        const offlineRefreshEnabled = !document.getElementById("btn-stats-refresh-fx")?.disabled;

        // Návrat zpět na USD
        window.__pisarioTest.failCnbFetch = false;
        document.querySelector('#stats-kpi-cost .stats-currency-btn[data-currency="USD"]').click();
        await waitFor(() => !document.getElementById("stats-kpi-fx-meta"));

        const backToUsdValue = document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.trim();
        const backToUsdUnpriced = document.getElementById("stats-unpriced-notice")?.textContent?.trim();
        const csvBackUsd = await window.__pisarioCaptureCsv();

        // Kontrola neunikání pisario_fx_state do Sync ani shortcuts indexu
        const rawSync = JSON.stringify(await chrome.storage.sync.get(null));
        const rawShortcuts = JSON.stringify(
          await chrome.storage.local.get(${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)})
        );

        // Obnov CZK s platným kurzem pro responzivní kontrolu na 360px
        await chrome.storage.local.set({
          ${JSON.stringify(FX_STATE_STORAGE_KEY)}: {
            currency: "CZK",
            rates: ${JSON.stringify(sampleRates)}
          }
        });
        await waitFor(() =>
          document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent?.includes("Kč")
        );

        return {
          eurValue,
          eurMeta,
          eurUnpriced,
          csvEur,
          offlineCachedMeta,
          offlineCachedValue,
          offlineNoCacheValue,
          offlineNoCacheMeta,
          offlineRefreshEnabled,
          backToUsdValue,
          backToUsdUnpriced,
          csvBackUsd,
          leakedToSync:
            rawSync.includes("pisario_fx_state") ||
            rawSync.includes("czkPerUsd") ||
            rawSync.includes("pisario_usage_stats"),
          leakedToShortcuts: rawShortcuts.includes("pisario_fx_state")
        };
      })()`);

      const expectedEurTotal = formatDisplayCost(0.00753, { currency: "EUR", rates: sampleRates });
      const expectedEurBadge = formatFxRateBadge("EUR", sampleRates);

      assert.equal(transitions.eurValue, expectedEurTotal);
      assert.ok(transitions.eurMeta.includes("USD: $0.00753"));
      assert.ok(transitions.eurMeta.includes(expectedEurBadge.shortLabel));
      assert.match(transitions.eurUnpriced, /\(0,00 €\)/);
      assert.ok(transitions.csvEur.includes("Naklady_EUR"));
      assert.ok(transitions.csvEur.includes("Kurz_CNB_USD_EUR"));

      assert.equal(transitions.offlineCachedValue, expectedEurTotal);
      assert.ok(transitions.offlineCachedMeta.includes("(offline cache)"));

      assert.equal(transitions.offlineNoCacheValue, "$0.00753");
      assert.ok(transitions.offlineNoCacheMeta.includes("Kurz ČNB nedostupný – zobrazeno v USD"));
      assert.equal(transitions.offlineRefreshEnabled, true);

      assert.equal(transitions.backToUsdValue, "$0.00753");
      assert.match(transitions.backToUsdUnpriced, /\(\$0\.00\)/);
      assert.equal(transitions.csvBackUsd.includes("Kurz_CNB_datum"), false);

      assert.equal(transitions.leakedToSync, false, "pisario_fx_state nesmí unikat do chrome.storage.sync");
      assert.equal(transitions.leakedToShortcuts, false, "pisario_fx_state nesmí unikat do shortcuts indexu");

      // 4. Responzivní kontrola na 360px ve světlém i tmavém motivu bez vodorovného přetoku
      await extSession.setViewportAndTheme({ width: 360, height: 900, colorScheme: "light" });
      const lightOverflow = await extSession.evalJson(
        `document.documentElement.scrollWidth - window.innerWidth`
      );
      assert.ok(
        lightOverflow <= 0,
        `Na 360px (light) nesmí vznikat vodorovný přetek (zjištěno +${lightOverflow}px)`
      );

      await extSession.setViewportAndTheme({ width: 360, height: 900, colorScheme: "dark" });
      const darkOverflow = await extSession.evalJson(
        `document.documentElement.scrollWidth - window.innerWidth`
      );
      assert.ok(
        darkOverflow <= 0,
        `Na 360px (dark) nesmí vznikat vodorovný přetek (zjištěno +${darkOverflow}px)`
      );

      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);
