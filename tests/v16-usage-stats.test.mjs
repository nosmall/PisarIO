/**
 * Automatizované unit, integrační a živé Chrome CDP E2E testy
 * pro PísařIO v1.6.0 (AI Statistiky & Náklady, SSE usage/cost, filtry, export, soukromí).
 *
 * Spuštění: node --test ./tests/v16-usage-stats.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  SHORTCUT_INDEX_STORAGE_KEY,
  USAGE_STATS_LIMITS,
  USAGE_STATS_STORAGE_KEY,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  extractModelFromPayload,
  extractUsageFromPayload
} from "../pisario-extension/src/core/sse-parser.js";
import {
  appendUsageEvent,
  appendUsageEvents,
  createEmptyUsageStats,
  exportUsageStatsCsv,
  exportUsageStatsJson,
  formatLatencyMs,
  formatUsdCost,
  queryUsageStats
} from "../pisario-extension/src/core/usage-stats.js";
import {
  callProfileCompletion,
  executeWithFallback,
  testProfileConnection
} from "../pisario-extension/src/ai-client.js";
import { createUsageStorage } from "../pisario-extension/src/usage-storage.js";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, "..", "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_ROOT, "manifest.json"), "utf8")
).version;

function makeSseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" }
  });
}

describe("sse-parser.js & ai-client.js – extrakce usage, cost, modelu a stream_options", () => {
  it("extrahuje tokeny, reasoning/cached detaily, cost a skutečný model z OpenRouter SSE chunku", async () => {
    const profile = {
      ...cloneDefaultSettings().profiles[1],
      apiKey: "sk-or-v1-test-key",
      model: "openrouter/auto"
    };

    let sentBody = null;
    const res = await callProfileCompletion(
      profile,
      [{ role: "user", content: "Oprav větu." }],
      {
        fetchImpl: async (_url, init) => {
          sentBody = JSON.parse(init.body);
          return makeSseResponse([
            'data: {"id":"gen-1","model":"google/gemini-3.5-flash-lite","choices":[{"delta":{"content":"Opravená věta."}}]}\n\n',
            'data: {"id":"gen-1","model":"google/gemini-3.5-flash-lite","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45,"total_tokens":165,"cost":0.000142,"prompt_tokens_details":{"cached_tokens":40},"completion_tokens_details":{"reasoning_tokens":12}}}\n\n',
            "data: [DONE]\n\n"
          ]);
        }
      }
    );

    assert.equal("stream_options" in sentBody, false, "OpenRouter vrací usage automaticky bez stream_options");
    assert.equal(res.rawContent, "Opravená věta.");
    assert.equal(res.model, "google/gemini-3.5-flash-lite");
    assert.equal(res.providerKind, "openrouter");
    assert.deepEqual(res.usage, {
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
      reasoningTokens: 12,
      cachedTokens: 40,
      costUsd: 0.000142
    });
  });

  it("u lokální Ollamy posílá stream_options.include_usage a zvládne automatický retry při HTTP 400", async () => {
    const profile = cloneDefaultSettings().profiles.find((p) => p.id === "local-ollama");
    const bodies = [];

    const res = await callProfileCompletion(
      profile,
      [{ role: "user", content: "Ahoj" }],
      {
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(init.body);
          bodies.push(parsed);
          if (bodies.length === 1) {
            return new Response(
              JSON.stringify({ error: { message: "Unknown field: stream_options" } }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }
          return new Response(
            JSON.stringify({
              model: "gemma3:12b",
              choices: [{ message: { content: "Ahoj!" } }],
              usage: { prompt_tokens: 18, completion_tokens: 4, total_tokens: 22 }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
      }
    );

    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0].stream_options, { include_usage: true });
    assert.equal("stream_options" in bodies[1], false);
    assert.equal(res.providerKind, "local");
    assert.equal(res.usage.totalTokens, 22);
    assert.equal(res.usage.costUsd, null);
  });

  it("executeWithFallback a testProfileConnection propagují usage, model, providerKind i failures", async () => {
    const settings = cloneDefaultSettings();
    const ollama = settings.profiles.find((p) => p.id === "local-ollama");
    const openrouter = settings.profiles.find((p) => p.id === "openrouter-gemini-3-8-flash");
    ollama.enabled = true;
    ollama.baseUrl = "http://127.0.0.1:11498/v1";
    openrouter.enabled = true;
    openrouter.apiKey = "sk-or-v1-test-key";
    settings.fallbackChain = [ollama.id, openrouter.id];

    const fallbackTemplate = { ...settings.templates[0], profileId: null, allowFallback: true };
    const completion = await executeWithFallback(settings, fallbackTemplate, "Ahoj svete", {
      fetchImpl: async (url) => {
        if (url.includes("11498")) {
          throw new TypeError("ECONNREFUSED");
        }
        return makeSseResponse([
          'data: {"model":"google/gemini-2.5-flash","choices":[{"delta":{"content":"Ahoj světe"}}]}\n\n',
          'data: {"model":"google/gemini-2.5-flash","choices":[],"usage":{"prompt_tokens":80,"completion_tokens":20,"total_tokens":100,"cost":0.00008}}\n\n',
          "data: [DONE]\n\n"
        ]);
      }
    });

    assert.equal(completion.usedFallback, true);
    assert.equal(completion.providerKind, "openrouter");
    assert.equal(completion.model, "google/gemini-2.5-flash");
    assert.equal(completion.usage.costUsd, 0.00008);
    assert.equal(completion.failures.length, 1);
    assert.equal(completion.failures[0].providerKind, "local");
    assert.equal(completion.failures[0].model, "gemma3:12b");

    const testRes = await testProfileConnection(openrouter, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: "google/gemini-2.5-flash",
            choices: [{ message: { content: "OK" } }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0 }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
    });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.usage.costUsd, 0);
    assert.equal(testRes.providerKind, "openrouter");
  });

  it("extractUsageFromPayload a extractModelFromPayload bezpečně ignorují neplatné vstupy", () => {
    assert.equal(extractUsageFromPayload(null), null);
    assert.equal(extractUsageFromPayload({ usage: {} }), null);
    assert.equal(extractModelFromPayload({ model: 123 }), "");
    assert.equal(extractModelFromPayload({ model: "  qwen2.5:14b  " }), "qwen2.5:14b");
  });
});

describe("core/usage-stats.js & usage-storage.js – agregace, filtry, retence, export a serializace", () => {
  const fixedNow = new Date("2026-12-15T12:00:00.000Z");

  it("agreguje denní buckety, odlišuje OpenRouter/Lokální/Cloud bez ceny a přesně filtruje", () => {
    let stats = createEmptyUsageStats(fixedNow);
    stats = appendUsageEvents(
      stats,
      [
        {
          timestamp: "2026-12-15T09:00:00.000Z",
          profileId: "or-fast",
          profileName: "OpenRouter Lite",
          model: "google/gemini-3.5-flash-lite",
          providerKind: "openrouter",
          templateId: "fix-grammar-cz",
          templateTitle: "Opravit češtinu",
          status: "ok",
          usedFallback: false,
          usage: {
            promptTokens: 400,
            completionTokens: 200,
            totalTokens: 600,
            reasoningTokens: 0,
            cachedTokens: 100,
            costUsd: 0.0001
          },
          latencyMs: 800
        },
        {
          timestamp: "2026-12-15T10:00:00.000Z",
          profileId: "or-fast",
          profileName: "OpenRouter Lite",
          model: "google/gemini-3.5-flash-lite",
          providerKind: "openrouter",
          templateId: "fix-grammar-cz",
          templateTitle: "Opravit češtinu",
          status: "ok",
          usedFallback: true,
          usage: {
            promptTokens: 500,
            completionTokens: 300,
            totalTokens: 800,
            reasoningTokens: 50,
            cachedTokens: 0,
            costUsd: 0.0002
          },
          latencyMs: 1200
        },
        {
          timestamp: "2026-12-10T10:00:00.000Z",
          profileId: "local-ollama",
          profileName: "Lokální Ollama",
          model: "gemma3:12b",
          providerKind: "local",
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          status: "ok",
          usedFallback: false,
          usage: {
            promptTokens: 1000,
            completionTokens: 500,
            totalTokens: 1500,
            reasoningTokens: 0,
            cachedTokens: 0,
            costUsd: null
          },
          latencyMs: 2400
        },
        {
          timestamp: "2026-11-01T10:00:00.000Z",
          profileId: "custom-cloud",
          profileName: "Custom Cloud",
          model: "gpt-custom",
          providerKind: "cloud",
          templateId: "translate-smart-cz-en",
          templateTitle: "Přeložit (CZ ↔ EN)",
          status: "ok",
          usedFallback: false,
          usage: {
            promptTokens: 300,
            completionTokens: 150,
            totalTokens: 450,
            reasoningTokens: 0,
            cachedTokens: 0,
            costUsd: null
          },
          latencyMs: 900
        }
      ],
      { now: fixedNow }
    );

    // 30d zahrnuje 15.12. a 10.12., nezahrnuje 1.11.
    const q30 = queryUsageStats(stats, { range: "30d", groupBy: "model" }, { now: fixedNow });
    assert.equal(q30.summary.requests, 3);
    assert.equal(q30.summary.fallbackRequests, 1);
    assert.equal(q30.summary.totalTokens, 2900);
    assert.equal(q30.summary.costUsd, 0.0003); // bez floating-point driftu 0.00030000000000000003
    assert.equal(q30.summary.costRequests, 3); // 2x OpenRouter + 1x local ($0.00)
    assert.equal(q30.summary.unpricedRequests, 0);
    assert.equal(q30.rows.length, 2);
    assert.equal(q30.rows[0].key, "google/gemini-3.5-flash-lite");
    assert.equal(q30.rows[0].sharePct, 100);
    assert.equal(q30.rows[1].key, "gemma3:12b");
    assert.equal(q30.rows[1].costUsd, 0);

    // All zahrnuje i Custom Cloud bez usage.cost => unpricedRequests = 1
    const qAll = queryUsageStats(stats, { range: "all", groupBy: "profile" }, { now: fixedNow });
    assert.equal(qAll.summary.requests, 4);
    assert.equal(qAll.summary.unpricedRequests, 1);
    assert.equal(qAll.rows.length, 3);

    // Filtr podle poskytovatele = local
    const qLocal = queryUsageStats(
      stats,
      { range: "all", providerKind: "local" },
      { now: fixedNow }
    );
    assert.equal(qLocal.summary.requests, 1);
    assert.equal(qLocal.summary.costUsd, 0);
    assert.equal(qLocal.rows[0].key, "gemma3:12b");
  });

  it("dodržuje retenci MAX_RECENT_EVENTS a ořezává starší než MAX_DAILY_DAYS", () => {
    let stats = createEmptyUsageStats(fixedNow);
    stats = appendUsageEvent(
      stats,
      {
        timestamp: "2025-01-01T10:00:00.000Z",
        profileId: "old",
        profileName: "Starý",
        model: "old-model",
        providerKind: "openrouter",
        templateId: "t1",
        templateTitle: "T1",
        status: "ok",
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, costUsd: 0.01 },
        latencyMs: 500
      },
      { now: fixedNow }
    );
    assert.equal(stats.daily.length, 0, "Záznam starší než 366 dní musí být oříznut");

    const burst = Array.from({ length: USAGE_STATS_LIMITS.MAX_RECENT_EVENTS + 25 }, (_, idx) => ({
      timestamp: "2026-12-15T11:00:00.000Z",
      profileId: "p1",
      profileName: "P1",
      model: "m1",
      providerKind: "local",
      templateId: "t1",
      templateTitle: "T1",
      status: "ok",
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: null },
      latencyMs: 100 + idx
    }));
    stats = appendUsageEvents(stats, burst, { now: fixedNow });
    assert.equal(stats.recent.length, USAGE_STATS_LIMITS.MAX_RECENT_EVENTS);
    assert.equal(stats.daily[0].requests, USAGE_STATS_LIMITS.MAX_RECENT_EVENTS + 25);
  });

  it("formátuje mikročástky USD, latenci a chrání CSV export proti Formula Injection", () => {
    assert.equal(formatUsdCost(0), "$0.00");
    assert.equal(formatUsdCost(0.000012), "$0.000012");
    assert.equal(formatUsdCost(0.00142), "$0.00142");
    assert.equal(formatUsdCost(0.1234), "$0.1234");
    assert.equal(formatUsdCost(12.456), "$12.46");
    assert.equal(formatUsdCost(null, { hasKnownCost: false }), "–");
    assert.equal(formatLatencyMs(840), "840 ms");
    assert.equal(formatLatencyMs(1450), "1,5 s");

    const maliciousStats = appendUsageEvent(
      createEmptyUsageStats(fixedNow),
      {
        timestamp: fixedNow.toISOString(),
        profileId: "p1",
        profileName: "=HYPERLINK(\"http://evil\")",
        model: "+SUM(A1:A2)",
        providerKind: "openrouter",
        templateId: "t1",
        templateTitle: "T1",
        status: "ok",
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, costUsd: 0.0005 },
        latencyMs: 500
      },
      { now: fixedNow }
    );
    const query = queryUsageStats(maliciousStats, { range: "all" }, { now: fixedNow });
    const csv = exportUsageStatsCsv(query);
    assert.ok(csv.startsWith("\uFEFF"), "CSV musí mít UTF-8 BOM");
    assert.ok(csv.includes("'+SUM(A1:A2)"), "CSV musí neutralizovat vzorce začínající +");
    assert.ok(csv.includes("'=HYPERLINK"), "CSV musí neutralizovat vzorce začínající =");

    const exportedJson = JSON.parse(exportUsageStatsJson(maliciousStats, { now: fixedNow }));
    assert.equal(exportedJson.format, "pisario-usage-stats");
    assert.equal(exportedJson.daily.length, 1);
  });

  it("createUsageStorage serializuje souběžné zápisy bez ztráty dat a umí clearUsageStats", async () => {
    const store = new Map();
    const fakeLocal = {
      async get(key) {
        await new Promise((r) => setTimeout(r, 5));
        return store.has(key) ? { [key]: structuredClone(store.get(key)) } : {};
      },
      async set(obj) {
        await new Promise((r) => setTimeout(r, 5));
        for (const [k, v] of Object.entries(obj)) {
          store.set(k, structuredClone(v));
        }
      }
    };

    const usageStorage = createUsageStorage({ getStorageLocal: () => fakeLocal });
    await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        usageStorage.recordUsageEvent(
          {
            timestamp: fixedNow.toISOString(),
            profileId: "p1",
            profileName: "OpenRouter",
            model: "google/gemini-3.5-flash-lite",
            providerKind: "openrouter",
            templateId: "fix-grammar-cz",
            templateTitle: "Opravit češtinu",
            status: "ok",
            usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150, costUsd: 0.0001 },
            latencyMs: 500 + idx
          },
          { now: fixedNow }
        )
      )
    );

    const saved = await usageStorage.getUsageStats();
    assert.equal(saved.daily[0].requests, 8);
    assert.equal(saved.daily[0].totalTokens, 1200);
    assert.equal(saved.daily[0].costUsd, 0.0008);

    await usageStorage.clearUsageStats();
    const wiped = await usageStorage.getUsageStats();
    assert.equal(wiped.daily.length, 0);
    assert.equal(wiped.recent.length, 0);
  });
});

const CHROME_BINARY = findChromiumBinary();

describe(
  "v1.6 Živý Chrome CDP E2E • Záložka AI Statistiky v rozbaleném MV3 rozšíření",
  { skip: !CHROME_BINARY && "Nenalezen prohlížeč Chromium/Chrome/Edge." },
  () => {
    let extSession;

    before(async () => {
      extSession = await launchUnpackedExtensionOptionsSession(CHROME_BINARY, EXT_ROOT);
    });

    after(async () => {
      if (extSession) await extSession.close();
    });

    it("vykreslí záložku AI Statistiky, živě reaguje na zápis do storage, filtruje, nuluje a neuniká do Sync", async () => {
      const todayKey = new Date().toISOString();
      const seedStats = appendUsageEvents(
        createEmptyUsageStats(),
        [
          {
            timestamp: todayKey,
            profileId: "cloud-openrouter",
            profileName: "OpenRouter Fast",
            model: "google/gemini-3.5-flash-lite",
            providerKind: "openrouter",
            templateId: "fix-grammar-cz",
            templateTitle: "Opravit češtinu a pravopis",
            status: "ok",
            usedFallback: false,
            usage: {
              promptTokens: 1200,
              completionTokens: 600,
              totalTokens: 1800,
              reasoningTokens: 0,
              cachedTokens: 200,
              costUsd: 0.00125
            },
            latencyMs: 950
          },
          {
            timestamp: todayKey,
            profileId: "local-ollama",
            profileName: "Lokální Ollama",
            model: "gemma3:12b",
            providerKind: "local",
            templateId: "translate-smart-cz-en",
            templateTitle: "Přeložit (CZ ↔ EN)",
            status: "ok",
            usedFallback: false,
            usage: {
              promptTokens: 800,
              completionTokens: 400,
              totalTokens: 1200,
              reasoningTokens: 0,
              cachedTokens: 0,
              costUsd: null
            },
            latencyMs: 2100
          },
          {
            timestamp: todayKey,
            profileId: "custom-api",
            profileName: "Custom Cloud",
            model: "custom/model-x",
            providerKind: "cloud",
            templateId: "fix-grammar-cz",
            templateTitle: "Opravit češtinu a pravopis",
            status: "ok",
            usedFallback: true,
            usage: {
              promptTokens: 500,
              completionTokens: 250,
              totalTokens: 750,
              reasoningTokens: 0,
              cachedTokens: 0,
              costUsd: null
            },
            latencyMs: 1100
          }
        ]
      );

      const state = await extSession.evalJson(`(async () => {
        const waitFor = async (predicate, timeoutMs = 6000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error("Timeout při čekání na aktualizaci záložky AI Statistiky.");
        };

        const versionBadge = document.getElementById("app-version-badge")?.textContent?.trim();
        const statsTabBtn = document.querySelector('.tab-btn[data-tab="stats"]');
        statsTabBtn.click();
        await new Promise((r) => setTimeout(r, 50));

        const emptyTextBefore = document.getElementById("stats-breakdown-body")?.textContent || "";

        // Simuluj živý zápis ze Service Workeru do chrome.storage.local
        await chrome.storage.local.set({
          ${JSON.stringify(USAGE_STATS_STORAGE_KEY)}: ${JSON.stringify(seedStats)}
        });
        await waitFor(() =>
          document.querySelectorAll("#stats-breakdown-body tbody tr").length === 3
        );

        const kpiCostAll = document.querySelector("#stats-kpi-cost .stats-kpi-value")?.textContent;
        const kpiTokensAll = document.querySelector("#stats-kpi-tokens .stats-kpi-value")?.textContent;
        const kpiReqAll = document.querySelector("#stats-kpi-requests .stats-kpi-value")?.textContent;
        const unpricedVisible = !document.getElementById("stats-unpriced-notice").hidden;
        const recentRowsAll = document.querySelectorAll("#stats-recent-body tbody tr").length;

        // Filtr: pouze OpenRouter
        const providerSelect = document.getElementById("stats-filter-provider");
        providerSelect.value = "openrouter";
        providerSelect.dispatchEvent(new Event("change", { bubbles: true }));
        const rowsAfterOpenRouter = document.querySelectorAll("#stats-breakdown-body tbody tr").length;
        const resetVisible = !document.getElementById("btn-stats-reset-filters").hidden;
        const unpricedAfterOpenRouter = !document.getElementById("stats-unpriced-notice").hidden;

        // Zrušit filtry
        document.getElementById("btn-stats-reset-filters").click();
        const rowsAfterReset = document.querySelectorAll("#stats-breakdown-body tbody tr").length;

        // Seskupit podle šablony (máme 2 šablony)
        const groupSelect = document.getElementById("stats-group-by");
        groupSelect.value = "template";
        groupSelect.dispatchEvent(new Event("change", { bubbles: true }));
        const rowsByTemplate = document.querySelectorAll("#stats-breakdown-body tbody tr").length;

        // Ověř, že statistiky nejsou v sync ani v shortcuts indexu
        const rawSync = JSON.stringify(await chrome.storage.sync.get(null));
        const rawShortcuts = JSON.stringify(
          await chrome.storage.local.get(${JSON.stringify(SHORTCUT_INDEX_STORAGE_KEY)})
        );

        // Vynuluj statistiky
        const origConfirm = window.confirm;
        window.confirm = () => true;
        try {
          document.getElementById("btn-stats-clear").click();
          await waitFor(() =>
            document.querySelectorAll("#stats-breakdown-body tbody tr").length === 0
          );
        } finally {
          window.confirm = origConfirm;
        }
        const rowsAfterClear = document.querySelectorAll("#stats-breakdown-body tbody tr").length;

        return {
          versionBadge,
          emptyTextBefore,
          kpiCostAll,
          kpiTokensAll,
          kpiReqAll,
          unpricedVisible,
          recentRowsAll,
          rowsAfterOpenRouter,
          resetVisible,
          unpricedAfterOpenRouter,
          rowsAfterReset,
          rowsByTemplate,
          leakedToSync: rawSync.includes("pisario_usage_stats") || rawSync.includes("gemini-3.5-flash-lite"),
          leakedToShortcuts: rawShortcuts.includes("pisario_usage_stats"),
          rowsAfterClear
        };
      })()`);

      assert.equal(state.versionBadge, `v${MANIFEST_VERSION}`);
      assert.match(state.emptyTextBefore, /Zatím nejsou zaznamenány/);
      assert.equal(state.kpiCostAll, "$0.00125");
      assert.equal(state.kpiTokensAll.replace(/\s/g, ""), "3750");
      assert.equal(state.kpiReqAll, "3");
      assert.equal(state.unpricedVisible, true);
      assert.equal(state.recentRowsAll, 3);
      assert.equal(state.rowsAfterOpenRouter, 1);
      assert.equal(state.resetVisible, true);
      assert.equal(state.unpricedAfterOpenRouter, false);
      assert.equal(state.rowsAfterReset, 3);
      assert.equal(state.rowsByTemplate, 2);
      assert.equal(state.leakedToSync, false);
      assert.equal(state.leakedToShortcuts, false);
      assert.equal(state.rowsAfterClear, 0);

      // Responzivní kontrola na 360px v dark mode bez přetoku
      await extSession.setViewportAndTheme({ width: 360, height: 900, colorScheme: "dark" });
      const overflow = await extSession.evalJson(
        `document.documentElement.scrollWidth - window.innerWidth`
      );
      assert.ok(overflow <= 0, `Na 360px nesmí vznikat vodorovný přetek (zjištěno +${overflow}px)`);
      assert.deepEqual(extSession.getRuntimeErrors(), []);
    });
  }
);
