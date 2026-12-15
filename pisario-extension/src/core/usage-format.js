/**
 * Formátovací a exportní helpery (CSV / JSON) pro lokální AI statistiky PísařIO.
 * Odděleno od agregačního jádra pro čistou modularitu.
 */
import { SUPPORTED_CURRENCIES } from "./defaults.js";
import {
  convertUsdAmount,
  formatFxRateBadge,
  getUnitRateFromUsd,
  normalizeCurrency,
  normalizeFxRates
} from "./fx-rates.js";

function toSafeInt(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.round(num);
}

/**
 * Formátuje náklady v USD s přesností přizpůsobenou mikrotransakcím LLM API.
 */
export function formatUsdCost(costUsd, { hasKnownCost = true } = {}) {
  if (!hasKnownCost || costUsd === null || costUsd === undefined) {
    return "–";
  }
  const num = Number(costUsd);
  if (!Number.isFinite(num) || num < 0) {
    return "–";
  }
  if (num === 0) {
    return "$0.00";
  }
  if (num < 0.0001) {
    return `$${num.toFixed(6)}`;
  }
  if (num < 0.01) {
    return `$${num.toFixed(5)}`;
  }
  if (num < 1) {
    return `$${num.toFixed(4)}`;
  }
  return `$${num.toFixed(2)}`;
}

function formatGroupedCzechNumber(value, decimals) {
  const fixed = value.toFixed(decimals);
  const [intPart, fracPart] = fixed.split(".");
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return fracPart !== undefined ? `${groupedInt},${fracPart}` : groupedInt;
}

function roundCsvNumber(value, scale = 1e8) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "";
  }
  return Math.round(value * scale) / scale;
}

/**
 * Formátuje náklady v zvolené zobrazované měně (USD / CZK / EUR) s adaptivní přesností
 * pro mikrotransakce. Při USD nebo bez načteného kurzu ČNB bezpečně padá na USD.
 */
export function formatDisplayCost(
  costUsd,
  { currency = SUPPORTED_CURRENCIES.USD, rates = null, hasKnownCost = true } = {}
) {
  if (!hasKnownCost || costUsd === null || costUsd === undefined) {
    return "–";
  }
  const numUsd = Number(costUsd);
  if (!Number.isFinite(numUsd) || numUsd < 0) {
    return "–";
  }

  const target = normalizeCurrency(currency);
  if (target === SUPPORTED_CURRENCIES.USD) {
    return formatUsdCost(numUsd, { hasKnownCost: true });
  }

  const normalizedRates = normalizeFxRates(rates);
  if (!normalizedRates) {
    return formatUsdCost(numUsd, { hasKnownCost: true });
  }

  const converted = convertUsdAmount(numUsd, target, normalizedRates);
  if (converted === null) {
    return formatUsdCost(numUsd, { hasKnownCost: true });
  }

  if (target === SUPPORTED_CURRENCIES.CZK) {
    if (converted === 0) {
      return "0,00 Kč";
    }
    if (converted < 0.001) {
      return `${formatGroupedCzechNumber(converted, 5)} Kč`;
    }
    if (converted < 0.1) {
      return `${formatGroupedCzechNumber(converted, 4)} Kč`;
    }
    if (converted < 1) {
      return `${formatGroupedCzechNumber(converted, 3)} Kč`;
    }
    return `${formatGroupedCzechNumber(converted, 2)} Kč`;
  }

  if (converted === 0) {
    return "0,00 €";
  }
  if (converted < 0.0001) {
    return `${formatGroupedCzechNumber(converted, 6)} €`;
  }
  if (converted < 0.01) {
    return `${formatGroupedCzechNumber(converted, 5)} €`;
  }
  if (converted < 1) {
    return `${formatGroupedCzechNumber(converted, 4)} €`;
  }
  return `${formatGroupedCzechNumber(converted, 2)} €`;
}

export function formatTokenCount(count) {
  const safe = toSafeInt(count);
  return safe.toLocaleString("cs-CZ");
}

export function formatLatencyMs(ms) {
  const safe = toSafeInt(ms);
  if (safe <= 0) {
    return "–";
  }
  if (safe < 1000) {
    return `${safe} ms`;
  }
  const roundedTenths = Math.round(safe / 100) / 10;
  return `${roundedTenths.toFixed(1).replace(".", ",")} s`;
}

export function getProviderKindLabel(kind) {
  if (kind === "openrouter") {
    return "OpenRouter";
  }
  if (kind === "local") {
    return "Lokální / LAN";
  }
  if (kind === "translator") {
    return "Překladač (bez AI)";
  }
  if (kind === "mixed") {
    return "Více zdrojů";
  }
  return "Cloud API";
}

/**
 * Sestaví kompaktní shrnutí ceny, tokenů a odezvy ("Nerd stats") pro zobrazení
 * v čtecí bublině, inline mini-liště a krátkých toastech na stránce.
 */
export function formatOverlayUsageSummary(completion, options = {}) {
  if (!completion || typeof completion !== "object") {
    return null;
  }

  const opts = options && typeof options === "object" ? options : {};
  const target = normalizeCurrency(opts.currency ?? SUPPORTED_CURRENCIES.USD);
  const normalizedRates = normalizeFxRates(opts.rates ?? null);

  const providerKind =
    typeof completion.providerKind === "string"
      ? completion.providerKind.trim().toLowerCase()
      : "";
  const model = typeof completion.model === "string" ? completion.model.trim() : "";

  const safeLatencyMs = toSafeInt(completion.latencyMs);
  const latencyText = safeLatencyMs > 0 ? formatLatencyMs(safeLatencyMs) : "";

  const rawUsage =
    completion.usage &&
    typeof completion.usage === "object" &&
    !Array.isArray(completion.usage)
      ? completion.usage
      : null;

  let costText = "";
  let tokensText = "";
  let knownCostUsd = null;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let reasoningTokens = 0;
  let cachedTokens = 0;

  if (providerKind === "translator") {
    if (!latencyText) {
      return null;
    }
  } else {
    if (rawUsage) {
      promptTokens = toSafeInt(rawUsage.promptTokens);
      completionTokens = toSafeInt(rawUsage.completionTokens);
      totalTokens = Math.max(
        toSafeInt(rawUsage.totalTokens),
        promptTokens + completionTokens
      );
      reasoningTokens = toSafeInt(rawUsage.reasoningTokens);
      cachedTokens = toSafeInt(rawUsage.cachedTokens);
      if (totalTokens > 0) {
        tokensText = `${formatTokenCount(totalTokens)} tok`;
      }
    }

    const hasValidCost =
      rawUsage &&
      typeof rawUsage.costUsd === "number" &&
      Number.isFinite(rawUsage.costUsd) &&
      rawUsage.costUsd >= 0;

    if (providerKind === "local") {
      if (hasValidCost && rawUsage.costUsd > 0) {
        knownCostUsd = rawUsage.costUsd;
        costText = formatDisplayCost(knownCostUsd, {
          currency: target,
          rates: normalizedRates,
          hasKnownCost: true
        });
      } else {
        costText = "Zdarma";
      }
    } else if (hasValidCost) {
      knownCostUsd = rawUsage.costUsd;
      costText = formatDisplayCost(knownCostUsd, {
        currency: target,
        rates: normalizedRates,
        hasKnownCost: true
      });
    }
  }

  const label = [costText, tokensText, latencyText].filter(Boolean).join(" · ");
  if (!label) {
    return null;
  }

  const tooltipLines = [];
  if (model) {
    tooltipLines.push(`Model: ${model}`);
  }
  if (providerKind !== "translator" && rawUsage && totalTokens > 0) {
    const tokenParts = [
      `vstup ${formatTokenCount(promptTokens)}`,
      `výstup ${formatTokenCount(completionTokens)}`
    ];
    if (reasoningTokens > 0) {
      tokenParts.push(`reasoning ${formatTokenCount(reasoningTokens)}`);
    }
    if (cachedTokens > 0) {
      tokenParts.push(`cache ${formatTokenCount(cachedTokens)}`);
    }
    tooltipLines.push(`Tokeny: ${formatTokenCount(totalTokens)} (${tokenParts.join(" • ")})`);
  }

  if (knownCostUsd !== null) {
    const fxBadge =
      target !== SUPPORTED_CURRENCIES.USD && normalizedRates
        ? formatFxRateBadge(target, normalizedRates)
        : null;
    if (fxBadge) {
      tooltipLines.push(
        `Cena: ${costText} (API: ${formatUsdCost(knownCostUsd, { hasKnownCost: true })} • ${fxBadge.shortLabel})`
      );
    } else {
      tooltipLines.push(`Cena: ${costText}`);
    }
  } else if (providerKind === "local") {
    tooltipLines.push("Cena: Zdarma (lokální / LAN)");
  } else if (providerKind === "translator") {
    tooltipLines.push("Cena: Zdarma (překladač bez AI)");
  }

  if (latencyText) {
    tooltipLines.push(`Odezva: ${latencyText}`);
  }

  return {
    label,
    tooltip: tooltipLines.join("\n"),
    costText,
    tokensText,
    latencyText
  };
}

function escapeCsvCell(value) {
  let str = String(value ?? "");
  // Ochrana proti CSV / Excel Formula Injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exportuje filtrovanou tabulku statistik do bezpečného UTF-8 CSV (s BOM pro Excel).
 * Při zvolené měně CZK nebo EUR s dostupným kurzem ČNB přidá za `Naklady_USD`
 * přepočtenou částku a metadata použitého kurzu ČNB.
 */
export function exportUsageStatsCsv(
  queryResult,
  { currency = SUPPORTED_CURRENCIES.USD, rates = null } = {}
) {
  const target = normalizeCurrency(currency);
  const normalizedRates = normalizeFxRates(rates);
  const includeFx = target !== SUPPORTED_CURRENCIES.USD && Boolean(normalizedRates);
  const unitRate = includeFx ? getUnitRateFromUsd(target, normalizedRates) : null;
  const roundedUnitRate = includeFx ? roundCsvNumber(unitRate, 1e6) : "";

  const header = [
    "Skupina",
    "Detail",
    "Poskytovatel",
    "Akce",
    "Fallback",
    "Chyby",
    "Vstupni_tokeny",
    "Vystupni_tokeny",
    "Celkem_tokenu",
    "Reasoning_tokeny",
    "Cached_tokeny",
    "Naklady_USD",
    ...(includeFx ? [`Naklady_${target}`, `Kurz_CNB_USD_${target}`, "Kurz_CNB_datum"] : []),
    "Akce_s_cenou",
    "Prumerna_odezva_ms"
  ];
  const lines = [header.map(escapeCsvCell).join(",")];

  for (const row of queryResult?.rows ?? []) {
    const convertedRowCost =
      includeFx && row.costRequests > 0
        ? roundCsvNumber(convertUsdAmount(row.costUsd, target, normalizedRates))
        : "";
    lines.push(
      [
        row.label,
        row.sublabel,
        getProviderKindLabel(row.providerKind),
        row.requests,
        row.fallbackRequests,
        row.failedRequests,
        row.promptTokens,
        row.completionTokens,
        row.totalTokens,
        row.reasoningTokens,
        row.cachedTokens,
        row.costRequests > 0 ? row.costUsd : "",
        ...(includeFx ? [convertedRowCost, roundedUnitRate, normalizedRates.validFor] : []),
        row.costRequests,
        row.avgLatencyMs
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function buildUsageStatsJsonPayload(normalizedStats, { now = new Date() } = {}) {
  return `${JSON.stringify(
    {
      format: "pisario-usage-stats",
      exportedAt: (now instanceof Date ? now : new Date()).toISOString(),
      ...normalizedStats
    },
    null,
    2
  )}\n`;
}
