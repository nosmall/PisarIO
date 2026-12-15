/**
 * Automatizované deterministické unit a integrační testy pro PísařIO v1.7.3:
 * Pure Core kurzů ČNB (`core/fx-rates.js`), adaptivní formátování měn a CSV export
 * (`core/usage-format.js`, `core/usage-stats.js`) a lokální FX úložiště (`fx-storage.js`).
 *
 * Všechny testy běží 100% offline s mockovaným `fetchImpl`, úložištěm a hodinami.
 * Spuštění: node --test ./tests/v173-fx-rates.test.mjs
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CNB_EXRATES_ENDPOINTS,
  FX_STATE_STORAGE_KEY,
  LIMITS,
  SUPPORTED_CURRENCIES
} from "../pisario-extension/src/core/defaults.js";
import {
  FX_CURRENCY_LIST,
  convertUsdAmount,
  formatCnbDateFull,
  formatCnbDateShort,
  formatFxRateBadge,
  getPragueClock,
  getUnitRateFromUsd,
  normalizeCurrency,
  normalizeFxRates,
  normalizeFxState,
  parseCnbDailyJson,
  parseCnbDailyTxt,
  shouldRefreshFxRates
} from "../pisario-extension/src/core/fx-rates.js";
import {
  formatDisplayCost as formatDisplayCostDirect
} from "../pisario-extension/src/core/usage-format.js";
import {
  appendUsageEvents,
  createEmptyUsageStats,
  exportUsageStatsCsv,
  formatDisplayCost,
  formatUsdCost,
  queryUsageStats
} from "../pisario-extension/src/core/usage-stats.js";
import { createFxStorage } from "../pisario-extension/src/fx-storage.js";

const SAMPLE_CNB_JSON = {
  rates: [
    {
      validFor: "2026-12-15",
      order: 241,
      country: "Australia",
      currency: "dollar",
      amount: 1,
      currencyCode: "AUD",
      rate: 14.352
    },
    {
      validFor: "2026-12-15",
      order: 241,
      country: "EMU",
      currency: "euro",
      amount: 1,
      currencyCode: "EUR",
      rate: 24.49
    },
    {
      validFor: "2026-12-15",
      order: 241,
      country: "Japan",
      currency: "yen",
      amount: 100,
      currencyCode: "JPY",
      rate: 14.821
    },
    {
      validFor: "2026-12-15",
      order: 241,
      country: "USA",
      currency: "dollar",
      amount: 1,
      currencyCode: "USD",
      rate: 22.651
    }
  ]
};

const SAMPLE_CNB_TXT = [
  "15.12.2026 #241",
  "země|měna|množství|kód|kurz",
  "Austrálie|dolar|1|AUD|14,352",
  "EMU|euro|1|EUR|24,490",
  "Japonsko|jen|100|JPY|14,821",
  "USA|dolar|1|USD|22,651"
].join("\r\n");

const SAMPLE_RATES = Object.freeze({
  validFor: "2026-12-15",
  fetchedAt: "2026-12-15T14:00:00.000Z",
  source: "cnb-json",
  czkPerUsd: 22.651,
  czkPerEur: 24.49
});

function createMemoryStorageLocal(initial = {}) {
  const store = new Map(Object.entries(initial));
  const writtenKeys = [];
  return {
    store,
    writtenKeys,
    local: {
      async get(key) {
        if (typeof key === "string") {
          return store.has(key) ? { [key]: structuredClone(store.get(key)) } : {};
        }
        const out = {};
        for (const [k, v] of store.entries()) {
          out[k] = structuredClone(v);
        }
        return out;
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) {
          writtenKeys.push(k);
          store.set(k, structuredClone(v));
        }
      }
    }
  };
}

describe("core/defaults.js – FX konstanty a limity", () => {
  it("definuje zmrazené FX konstanty, endpointy ČNB a timeout 6000 ms", () => {
    assert.equal(FX_STATE_STORAGE_KEY, "pisario_fx_state");
    assert.deepEqual(SUPPORTED_CURRENCIES, { USD: "USD", CZK: "CZK", EUR: "EUR" });
    assert.equal(Object.isFrozen(SUPPORTED_CURRENCIES), true);
    assert.equal(CNB_EXRATES_ENDPOINTS.JSON_DAILY, "https://api.cnb.cz/cnbapi/exrates/daily");
    assert.equal(
      CNB_EXRATES_ENDPOINTS.TXT_DAILY,
      "https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt"
    );
    assert.equal(Object.isFrozen(CNB_EXRATES_ENDPOINTS), true);
    assert.equal(LIMITS.FX_FETCH_TIMEOUT_MS, 6000);
  });
});

describe("core/fx-rates.js – normalizace a parsování kurzovních lístků ČNB", () => {
  it("normalizuje podporované měny a bezpečně vrací USD jako výchozí", () => {
    assert.deepEqual(FX_CURRENCY_LIST, ["USD", "CZK", "EUR"]);
    assert.equal(Object.isFrozen(FX_CURRENCY_LIST), true);
    assert.equal(normalizeCurrency("czk"), "CZK");
    assert.equal(normalizeCurrency(" eur "), "EUR");
    assert.equal(normalizeCurrency("USD"), "USD");
    assert.equal(normalizeCurrency("GBP"), "USD");
    assert.equal(normalizeCurrency(null), "USD");
    assert.equal(normalizeCurrency(42), "USD");
  });

  it("parsuje oficiální JSON API ČNB včetně dělení rate / amount pro amount > 1", () => {
    const parsed = parseCnbDailyJson(SAMPLE_CNB_JSON, {
      fetchedAt: "2026-12-15T14:00:00.000Z"
    });
    assert.deepEqual(parsed, SAMPLE_RATES);

    const scaled = parseCnbDailyJson(
      {
        rates: [
          { validFor: "2026-12-15", currencyCode: "USD", amount: 100, rate: 2265.1 },
          { validFor: "2026-12-15", currencyCode: "EUR", amount: 10, rate: 244.9 }
        ]
      },
      { fetchedAt: "2026-12-15T14:00:00.000Z" }
    );
    assert.equal(scaled.czkPerUsd, 22.651);
    assert.equal(scaled.czkPerEur, 24.49);
    assert.equal(scaled.source, "cnb-json");
  });

  it("odmítá poškozené a neplatné JSON payloady ČNB", () => {
    assert.equal(parseCnbDailyJson(null), null);
    assert.equal(parseCnbDailyJson({}), null);
    assert.equal(
      parseCnbDailyJson({
        rates: [{ validFor: "2026-12-15", currencyCode: "USD", amount: 1, rate: 22.65 }]
      }),
      null,
      "Chybějící EUR musí vrátit null"
    );
    assert.equal(
      parseCnbDailyJson({
        rates: [
          { validFor: "2026-02-30", currencyCode: "USD", amount: 1, rate: 22.65 },
          { validFor: "2026-02-30", currencyCode: "EUR", amount: 1, rate: 24.49 }
        ]
      }),
      null,
      "Neexistující kalendářní datum musí vrátit null"
    );
    assert.equal(
      parseCnbDailyJson({
        rates: [
          { validFor: "2026-12-15", currencyCode: "USD", amount: 0, rate: 22.65 },
          { validFor: "2026-12-15", currencyCode: "EUR", amount: 1, rate: 24.49 }
        ]
      }),
      null,
      "Nulový amount musí vrátit null"
    );
    assert.equal(
      parseCnbDailyJson({
        rates: [
          { validFor: "2026-12-15", currencyCode: "USD", amount: 1, rate: -5 },
          { validFor: "2026-12-15", currencyCode: "EUR", amount: 1, rate: 24.49 }
        ]
      }),
      null,
      "Záporný kurz musí vrátit null"
    );
    assert.equal(
      parseCnbDailyJson({
        rates: [
          { validFor: "2026-12-15", currencyCode: "USD", amount: 1, rate: 22.65 },
          { validFor: "2026-12-14", currencyCode: "EUR", amount: 1, rate: 24.49 }
        ]
      }),
      null,
      "Nekonzistentní validFor mezi měnami musí vrátit null"
    );
  });

  it("parsuje záložní denni_kurz.txt (BOM, CRLF, čárky, jednociferná data i amount > 1)", () => {
    const parsed = parseCnbDailyTxt(`\uFEFF${SAMPLE_CNB_TXT}`, {
      fetchedAt: "2026-12-15T14:05:00.000Z"
    });
    assert.deepEqual(parsed, {
      validFor: "2026-12-15",
      fetchedAt: "2026-12-15T14:05:00.000Z",
      source: "cnb-txt",
      czkPerUsd: 22.651,
      czkPerEur: 24.49
    });

    const scaledTxt = [
      "5.1.2026 #2",
      "země|měna|množství|kód|kurz",
      "EMU|euro|10|EUR|244,900",
      "USA|dolar|100|USD|2265,100"
    ].join("\n");
    const parsedScaled = parseCnbDailyTxt(scaledTxt, {
      fetchedAt: "2026-01-05T14:00:00.000Z"
    });
    assert.equal(parsedScaled.validFor, "2026-01-05");
    assert.equal(parsedScaled.czkPerUsd, 22.651);
    assert.equal(parsedScaled.czkPerEur, 24.49);
  });

  it("odmítá poškozený TXT kurzovní lístek ČNB", () => {
    assert.equal(parseCnbDailyTxt(""), null);
    assert.equal(parseCnbDailyTxt("<html>503 Service Unavailable</html>"), null);
    assert.equal(
      parseCnbDailyTxt("31.02.2026 #1\nzemě|měna|množství|kód|kurz\nEMU|euro|1|EUR|24,49\nUSA|dolar|1|USD|22,65"),
      null
    );
    assert.equal(
      parseCnbDailyTxt("15.12.2026 #241\nzemě|měna|množství|kód|kurz\nEMU|euro|1|EUR|24,49\nUSA|dolar|1|USD|22,65abc"),
      null
    );
  });

  it("normalizuje uložený FX stav a při poškozených kurzech zachová zvolenou měnu", () => {
    assert.deepEqual(normalizeFxState(null), { currency: "USD", rates: null });
    assert.deepEqual(
      normalizeFxState({
        currency: "czk",
        rates: { validFor: "invalid", czkPerUsd: -1, czkPerEur: 24.5 }
      }),
      { currency: "CZK", rates: null }
    );
    assert.equal(normalizeFxRates({ validFor: "2026-12-15", fetchedAt: "bad", czkPerUsd: 22, czkPerEur: 24 }), null);
  });
});

describe("core/fx-rates.js – okno vyhlašování ČNB v Europe/Prague (14:35)", () => {
  it("správně převádí CET (zima) i CEST (léto) v getPragueClock", () => {
    // 15. 12. 2026 je úterý, zimní čas CET = UTC+1
    const cetBefore = getPragueClock("2026-12-15T13:34:00.000Z");
    assert.deepEqual(cetBefore, { dateKey: "2026-12-15", minutesOfDay: 874, weekday: 2 });

    const cetAtCutoff = getPragueClock("2026-12-15T13:35:00.000Z");
    assert.deepEqual(cetAtCutoff, { dateKey: "2026-12-15", minutesOfDay: 875, weekday: 2 });

    // 15. 7. 2026 je středa, letní čas CEST = UTC+2
    const cestBefore = getPragueClock("2026-07-15T12:34:00.000Z");
    assert.deepEqual(cestBefore, { dateKey: "2026-07-15", minutesOfDay: 874, weekday: 3 });

    const cestAtCutoff = getPragueClock("2026-07-15T12:35:00.000Z");
    assert.deepEqual(cestAtCutoff, { dateKey: "2026-07-15", minutesOfDay: 875, weekday: 3 });
  });

  it("vyžaduje refresh při chybějících kurzech a nevolá při dnešním platném kurzu", () => {
    assert.equal(
      shouldRefreshFxRates(null, { now: new Date("2026-12-15T15:00:00.000Z") }),
      true
    );
    assert.equal(
      shouldRefreshFxRates(SAMPLE_RATES, { now: new Date("2026-12-15T16:00:00.000Z") }),
      false
    );
  });

  it("respektuje cutoff 14:35 v pracovní dny, víkendy i státní svátky bez opakovaných dotazů", () => {
    // Páteční kurz 11. 12. 2026 stažený v pátek 15:00 CET (14:00 UTC)
    const fridayRates = {
      ...SAMPLE_RATES,
      validFor: "2026-12-11",
      fetchedAt: "2026-12-11T14:00:00.000Z"
    };

    // Sobota 12. 12. a neděle 13. 12. – páteční kurz je aktuální, žádný dotaz
    assert.equal(
      shouldRefreshFxRates(fridayRates, { now: new Date("2026-12-12T15:00:00.000Z") }),
      false
    );
    assert.equal(
      shouldRefreshFxRates(fridayRates, { now: new Date("2026-12-13T18:00:00.000Z") }),
      false
    );

    // Pondělí 14. 12. v 14:34 CET (13:34 UTC) – před 14:35 stále stačí páteční kurz
    assert.equal(
      shouldRefreshFxRates(fridayRates, { now: new Date("2026-12-14T13:34:00.000Z") }),
      false
    );

    // Pondělí 14. 12. v 14:35 CET (13:35 UTC) – čas stáhnout pondělní kurz
    assert.equal(
      shouldRefreshFxRates(fridayRates, { now: new Date("2026-12-14T13:35:00.000Z") }),
      true
    );

    // Státní svátek (např. úterý 17. 11. 2026): odpoledne v 14:40 CET se dotázalo, ČNB vrátila pondělní 16. 11.
    const holidayCheckedRates = {
      ...SAMPLE_RATES,
      validFor: "2026-11-16",
      fetchedAt: "2026-11-17T13:40:00.000Z" // 14:40 CET v úterý
    };
    // Ve stejné sváteční odpoledne 16:30 CET už znovu nevolá
    assert.equal(
      shouldRefreshFxRates(holidayCheckedRates, { now: new Date("2026-11-17T15:30:00.000Z") }),
      false
    );
    // Ve středu 18. 11. dopoledne 10:00 CET ještě před 14:35 nevolá
    assert.equal(
      shouldRefreshFxRates(holidayCheckedRates, { now: new Date("2026-11-18T09:00:00.000Z") }),
      false
    );
    // Ve středu 18. 11. v 14:35 CET už znovu stáhne čerstvý středeční kurz
    assert.equal(
      shouldRefreshFxRates(holidayCheckedRates, { now: new Date("2026-11-18T13:35:00.000Z") }),
      true
    );

    // Starý kurz z minulého týdne (středa 9. 12.) otevřený v pondělí dopoledne -> dotáhne aspoň páteční
    const staleRates = {
      ...SAMPLE_RATES,
      validFor: "2026-12-09",
      fetchedAt: "2026-12-09T14:00:00.000Z"
    };
    assert.equal(
      shouldRefreshFxRates(staleRates, { now: new Date("2026-12-14T09:00:00.000Z") }),
      true
    );
  });
});

describe("core/fx-rates.js – přepočty měn a štítky kurzu ČNB", () => {
  it("počítá přímý kurz USD -> CZK i křížový kurz USD -> EUR", () => {
    assert.equal(getUnitRateFromUsd("USD", null), 1);
    assert.equal(getUnitRateFromUsd("CZK", null), null);
    assert.equal(getUnitRateFromUsd("CZK", SAMPLE_RATES), 22.651);
    assert.ok(Math.abs(getUnitRateFromUsd("EUR", SAMPLE_RATES) - 22.651 / 24.49) < 1e-12);

    assert.equal(convertUsdAmount(0, "CZK", SAMPLE_RATES), 0);
    assert.ok(Math.abs(convertUsdAmount(2, "CZK", SAMPLE_RATES) - 45.302) < 1e-12);
    assert.equal(convertUsdAmount(-1, "CZK", SAMPLE_RATES), null);
    assert.equal(convertUsdAmount(1, "EUR", null), null);
  });

  it("formátuje data ČNB a štítek + tooltip pro CZK a EUR (pro USD vrací null)", () => {
    assert.equal(formatCnbDateShort("2026-12-15"), "15. 12.");
    assert.equal(formatCnbDateShort("2026-01-05"), "5. 1.");
    assert.equal(formatCnbDateFull("2026-12-15"), "15. 12. 2026");
    assert.equal(formatCnbDateShort("neplatne"), "");

    assert.equal(formatFxRateBadge("USD", SAMPLE_RATES), null);
    assert.equal(formatFxRateBadge("CZK", null), null);

    const czkBadge = formatFxRateBadge("CZK", SAMPLE_RATES);
    assert.equal(czkBadge.shortLabel, "ČNB 15. 12. • 22,65 Kč/$");
    assert.ok(czkBadge.tooltip.includes("15. 12. 2026"));
    assert.ok(czkBadge.tooltip.includes("22,651 Kč"));

    const eurBadge = formatFxRateBadge("EUR", SAMPLE_RATES);
    assert.equal(eurBadge.shortLabel, "ČNB 15. 12. • 0,925 €/$");
    assert.ok(eurBadge.tooltip.includes("15. 12. 2026"));
    assert.ok(eurBadge.tooltip.includes("0,9249 €"));
  });
});

describe("core/usage-format.js & core/usage-stats.js – formatDisplayCost a CSV export", () => {
  it("zachovává formatUsdCost a adaptivně formátuje CZK a EUR s fallbackem na USD bez kurzů", () => {
    assert.equal(formatDisplayCost, formatDisplayCostDirect);
    assert.equal(formatUsdCost(0.00753), "$0.00753");

    // USD a chybějící rates
    assert.equal(formatDisplayCost(0.00753, { currency: "USD", rates: SAMPLE_RATES }), "$0.00753");
    assert.equal(formatDisplayCost(0.00753, { currency: "CZK", rates: null }), "$0.00753");
    assert.equal(formatDisplayCost(0, { currency: "CZK", rates: null }), "$0.00");
    assert.equal(formatDisplayCost(null, { currency: "CZK", rates: SAMPLE_RATES, hasKnownCost: false }), "–");
    assert.equal(formatDisplayCost(-0.5, { currency: "EUR", rates: SAMPLE_RATES }), "–");

    // CZK: 0 -> 2 místa, <0.001 -> 5, <0.1 -> 4, <1 -> 3, >=1 -> 2 + oddělovač tisíců
    assert.equal(formatDisplayCost(0, { currency: "CZK", rates: SAMPLE_RATES }), "0,00 Kč");
    assert.equal(formatDisplayCost(0.00001, { currency: "CZK", rates: SAMPLE_RATES }), "0,00023 Kč");
    assert.equal(formatDisplayCost(0.001, { currency: "CZK", rates: SAMPLE_RATES }), "0,0227 Kč");
    assert.equal(formatDisplayCost(0.01, { currency: "CZK", rates: SAMPLE_RATES }), "0,227 Kč");
    assert.equal(formatDisplayCost(1, { currency: "CZK", rates: SAMPLE_RATES }), "22,65 Kč");
    assert.equal(formatDisplayCost(100, { currency: "CZK", rates: SAMPLE_RATES }), "2\u00a0265,10 Kč");

    // EUR: 0 -> 2 místa, <0.0001 -> 6, <0.01 -> 5, <1 -> 4, >=1 -> 2 + oddělovač tisíců
    const roundRates = { ...SAMPLE_RATES, czkPerUsd: 20, czkPerEur: 20 }; // přesně 1:1 USD/EUR
    assert.equal(formatDisplayCost(0, { currency: "EUR", rates: roundRates }), "0,00 €");
    assert.equal(formatDisplayCost(0.000075, { currency: "EUR", rates: roundRates }), "0,000075 €");
    assert.equal(formatDisplayCost(0.00707, { currency: "EUR", rates: roundRates }), "0,00707 €");
    assert.equal(formatDisplayCost(0.1152, { currency: "EUR", rates: roundRates }), "0,1152 €");
    assert.equal(formatDisplayCost(11.52, { currency: "EUR", rates: roundRates }), "11,52 €");
    assert.equal(formatDisplayCost(1250, { currency: "EUR", rates: roundRates }), "1\u00a0250,00 €");
  });

  it("rozšiřuje exportUsageStatsCsv o sloupce kurzu ČNB jen při CZK/EUR s platným kurzem", () => {
    const fixedNow = new Date("2026-12-15T12:00:00.000Z");
    const stats = appendUsageEvents(
      createEmptyUsageStats(fixedNow),
      [
        {
          timestamp: "2026-12-15T10:00:00.000Z",
          profileId: "or-1",
          profileName: "=FormulaProfile",
          model: "google/gemini-2.5-flash",
          providerKind: "openrouter",
          templateId: "fix",
          templateTitle: "Opravit",
          status: "ok",
          usage: { promptTokens: 200, completionTokens: 100, totalTokens: 300, costUsd: 0.01 },
          latencyMs: 600
        },
        {
          timestamp: "2026-12-15T11:00:00.000Z",
          profileId: "cloud-1",
          profileName: "Custom Cloud",
          model: "custom-no-price",
          providerKind: "cloud",
          templateId: "fix",
          templateTitle: "Opravit",
          status: "ok",
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150, costUsd: null },
          latencyMs: 500
        }
      ],
      { now: fixedNow }
    );
    const query = queryUsageStats(stats, { range: "all", groupBy: "model" }, { now: fixedNow });

    // Výchozí USD i CZK bez kurzu musí být identické jako dříve
    const csvDefault = exportUsageStatsCsv(query);
    const csvUsd = exportUsageStatsCsv(query, { currency: "USD", rates: SAMPLE_RATES });
    const csvCzkNoRates = exportUsageStatsCsv(query, { currency: "CZK", rates: null });
    assert.equal(csvDefault, csvUsd);
    assert.equal(csvDefault, csvCzkNoRates);
    const defaultHeader = csvDefault.replace(/^\uFEFF/, "").split("\r\n")[0].split(",");
    assert.equal(defaultHeader.length, 14);
    assert.equal(defaultHeader.includes("Kurz_CNB_datum"), false);

    // CZK s kurzem přidá 3 sloupce hned za Naklady_USD
    const csvCzk = exportUsageStatsCsv(query, { currency: "CZK", rates: SAMPLE_RATES });
    const czkLines = csvCzk.replace(/^\uFEFF/, "").trim().split("\r\n");
    const czkHeader = czkLines[0].split(",");
    assert.equal(czkHeader.length, 17);
    const usdIdx = czkHeader.indexOf("Naklady_USD");
    assert.deepEqual(czkHeader.slice(usdIdx, usdIdx + 4), [
      "Naklady_USD",
      "Naklady_CZK",
      "Kurz_CNB_USD_CZK",
      "Kurz_CNB_datum"
    ]);
    // První řádek (s cenou 0.01 USD -> 0.22651 CZK)
    const pricedCols = czkLines[1].split(",");
    assert.equal(pricedCols[usdIdx], "0.01");
    assert.equal(pricedCols[usdIdx + 1], "0.22651");
    assert.equal(pricedCols[usdIdx + 2], "22.651");
    assert.equal(pricedCols[usdIdx + 3], "2026-12-15");
    assert.ok(csvCzk.includes("'=FormulaProfile"), "Ochrana proti Formula Injection zůstává aktivní");

    // Druhý řádek (bez známé ceny) má prázdnou buňku Naklady_USD i Naklady_CZK
    const unpricedCols = czkLines[2].split(",");
    assert.equal(unpricedCols[usdIdx], "");
    assert.equal(unpricedCols[usdIdx + 1], "");
    assert.equal(unpricedCols[usdIdx + 2], "22.651");
    assert.equal(unpricedCols[usdIdx + 3], "2026-12-15");

    // EUR s kurzem
    const csvEur = exportUsageStatsCsv(query, { currency: "EUR", rates: SAMPLE_RATES });
    const eurHeader = csvEur.replace(/^\uFEFF/, "").split("\r\n")[0].split(",");
    assert.deepEqual(eurHeader.slice(usdIdx, usdIdx + 4), [
      "Naklady_USD",
      "Naklady_EUR",
      "Kurz_CNB_USD_EUR",
      "Kurz_CNB_datum"
    ]);
  });
});

describe("src/fx-storage.js – lokální cache, síťové dotazy ČNB, fallback a souběh", () => {
  it("při výchozím USD nikdy neprovádí síťový fetch", async () => {
    const { local } = createMemoryStorageLocal();
    let fetchCalls = 0;
    const fx = createFxStorage({
      getStorageLocal: () => local,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("Nesmí být voláno pro USD");
      },
      nowFn: () => new Date("2026-12-15T14:00:00.000Z")
    });

    const initial = await fx.getFxState();
    assert.deepEqual(initial, { currency: "USD", rates: null });

    const res = await fx.ensureFreshFxRates();
    assert.equal(fetchCalls, 0);
    assert.equal(res.refreshed, false);
    assert.equal(res.usedCache, false);
    assert.equal(res.error, null);
    assert.deepEqual(res.state, { currency: "USD", rates: null });
  });

  it("stáhne JSON ČNB s credentials: omit a cache: no-store, uloží lokálně a podruhé použije cache", async () => {
    const { local, writtenKeys } = createMemoryStorageLocal();
    const calls = [];
    const fx = createFxStorage({
      getStorageLocal: () => local,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(SAMPLE_CNB_JSON), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      },
      nowFn: () => new Date("2026-12-15T14:00:00.000Z")
    });

    await fx.setDisplayCurrency("CZK");
    const first = await fx.ensureFreshFxRates();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, CNB_EXRATES_ENDPOINTS.JSON_DAILY);
    assert.equal(calls[0].init.credentials, "omit");
    assert.equal(calls[0].init.cache, "no-store");
    assert.ok(calls[0].init.signal instanceof AbortSignal);

    assert.equal(first.refreshed, true);
    assert.equal(first.usedCache, false);
    assert.equal(first.error, null);
    assert.equal(first.state.currency, "CZK");
    assert.equal(first.state.rates.czkPerUsd, 22.651);
    assert.equal(first.state.rates.source, "cnb-json");
    assert.ok(writtenKeys.every((k) => k === FX_STATE_STORAGE_KEY));

    // Druhé volání v témže dni musí použít cache bez nového fetchu
    const second = await fx.ensureFreshFxRates();
    assert.equal(calls.length, 1);
    assert.equal(second.refreshed, false);
    assert.equal(second.usedCache, true);
    assert.equal(second.error, null);

    // Ruční vynucení { force: true } stáhne znovu
    const forced = await fx.ensureFreshFxRates({ force: true });
    assert.equal(calls.length, 2);
    assert.equal(forced.refreshed, true);
    assert.equal(forced.error, null);
  });

  it("automaticky přepne na TXT fallback při selhání JSON API ČNB", async () => {
    const { local } = createMemoryStorageLocal({
      [FX_STATE_STORAGE_KEY]: { currency: "EUR", rates: null }
    });
    const urls = [];
    const fx = createFxStorage({
      getStorageLocal: () => local,
      fetchImpl: async (url) => {
        urls.push(url);
        if (url === CNB_EXRATES_ENDPOINTS.JSON_DAILY) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(SAMPLE_CNB_TXT, {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      },
      nowFn: () => new Date("2026-12-15T14:05:00.000Z")
    });

    const res = await fx.ensureFreshFxRates();
    assert.deepEqual(urls, [CNB_EXRATES_ENDPOINTS.JSON_DAILY, CNB_EXRATES_ENDPOINTS.TXT_DAILY]);
    assert.equal(res.refreshed, true);
    assert.equal(res.error, null);
    assert.equal(res.state.rates.source, "cnb-txt");
    assert.equal(res.state.rates.czkPerUsd, 22.651);
    assert.equal(res.state.rates.czkPerEur, 24.49);
  });

  it("ošetří timeout přes AbortController a při offline výpadku zachová předchozí cache", async () => {
    const olderRates = {
      validFor: "2026-12-10",
      fetchedAt: "2026-12-10T14:00:00.000Z",
      source: "cnb-json",
      czkPerUsd: 22.4,
      czkPerEur: 24.3
    };
    const { local } = createMemoryStorageLocal({
      [FX_STATE_STORAGE_KEY]: { currency: "CZK", rates: olderRates }
    });

    let abortedSignals = 0;
    const fx = createFxStorage({
      getStorageLocal: () => local,
      timeoutMs: 25,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            abortedSignals += 1;
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
      nowFn: () => new Date("2026-12-15T15:00:00.000Z")
    });

    const res = await fx.ensureFreshFxRates();
    assert.equal(abortedSignals, 2, "Timeout musí ukončit JSON i fallback TXT požadavek");
    assert.equal(res.refreshed, false);
    assert.equal(res.usedCache, true);
    assert.ok(typeof res.error === "string" && res.error.includes("časový limit"));
    assert.deepEqual(res.state.rates, olderRates, "Předchozí cache musí zůstat zachována");
  });

  it("při prvním offline spuštění bez cache vrátí čitelnou chybu a rates: null", async () => {
    const { local } = createMemoryStorageLocal({
      [FX_STATE_STORAGE_KEY]: { currency: "CZK", rates: null }
    });
    const fx = createFxStorage({
      getStorageLocal: () => local,
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
      nowFn: () => new Date("2026-12-15T15:00:00.000Z")
    });

    const res = await fx.ensureFreshFxRates();
    assert.equal(res.refreshed, false);
    assert.equal(res.usedCache, false);
    assert.equal(res.state.rates, null);
    assert.equal(res.state.currency, "CZK");
    assert.ok(typeof res.error === "string" && res.error.length > 0);
  });

  it("deduplikuje souběžné fetch požadavky a nepřepíše mezitím změněnou měnu", async () => {
    const { local } = createMemoryStorageLocal({
      [FX_STATE_STORAGE_KEY]: { currency: "CZK", rates: null }
    });

    let fetchCount = 0;
    let releaseFetch;
    const fetchGate = new Promise((resolve) => {
      releaseFetch = resolve;
    });

    const fx = createFxStorage({
      getStorageLocal: () => local,
      fetchImpl: async () => {
        fetchCount += 1;
        await fetchGate;
        return new Response(JSON.stringify(SAMPLE_CNB_JSON), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      },
      nowFn: () => new Date("2026-12-15T14:00:00.000Z")
    });

    // 5 souběžných volání ensureFreshFxRates nesmí spustit víc než 1 HTTP požadavek
    const pendingAll = Promise.all([
      fx.ensureFreshFxRates(),
      fx.ensureFreshFxRates(),
      fx.ensureFreshFxRates(),
      fx.ensureFreshFxRates(),
      fx.ensureFreshFxRates()
    ]);

    // Zatímco fetch běží, uživatel přepne zobrazovanou měnu na EUR
    const updatedCurrency = await fx.setDisplayCurrency("EUR");
    assert.equal(updatedCurrency.currency, "EUR");

    releaseFetch();
    const results = await pendingAll;

    assert.equal(fetchCount, 1, "Souběžná volání musí být deduplikována do 1 dotazu");
    for (const item of results) {
      assert.equal(item.refreshed, true);
      assert.equal(item.error, null);
      assert.equal(item.state.currency, "EUR", "Zápis kurzu nesmí přepsat nově zvolenou měnu EUR");
      assert.equal(item.state.rates.czkPerUsd, 22.651);
    }

    const storedFinal = await fx.getFxState();
    assert.equal(storedFinal.currency, "EUR");
    assert.equal(storedFinal.rates.validFor, "2026-12-15");
  });
});
