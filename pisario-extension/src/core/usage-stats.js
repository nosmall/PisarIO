/**
 * Čistá doménová logika (Pure Core) pro lokální AI statistiky tokenů, nákladů a latence.
 *
 * Bezpečnostní a privacy invarianty:
 * - Nikdy neukládá uživatelský text, prompt, výstup modelu, API klíče ani URL/domény webů.
 * - Hybridní model: denní agregace (po kombinaci den + profil + model + šablona) + kruhový
 *   buffer posledních akcí zaručují trvale malé nároky na `chrome.storage.local`.
 */
import { USAGE_STATS_LIMITS } from "./defaults.js";
import {
  buildUsageStatsJsonPayload,
  exportUsageStatsCsv,
  formatDisplayCost,
  formatLatencyMs,
  formatOverlayUsageSummary,
  formatTokenCount,
  formatUsdCost,
  getProviderKindLabel
} from "./usage-format.js";
import { runUsageStatsQuery } from "./usage-query.js";

export {
  exportUsageStatsCsv,
  formatDisplayCost,
  formatLatencyMs,
  formatOverlayUsageSummary,
  formatTokenCount,
  formatUsdCost,
  getProviderKindLabel
};

const VALID_PROVIDER_KINDS = new Set(["openrouter", "local", "cloud", "translator"]);

function cleanString(value, maxLen = 120, fallback = "") {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, maxLen) : fallback;
}

function toSafeInt(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.round(num);
}

function roundUsd(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.round(num * 1e10) / 1e10;
}

function normalizeProviderKind(kind) {
  return VALID_PROVIDER_KINDS.has(kind) ? kind : "cloud";
}

function isValidDateKey(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Vrátí lokální kalendářní den ve formátu YYYY-MM-DD.
 */
export function toLocalDateKey(dateLike = new Date()) {
  const dt = dateLike instanceof Date ? dateLike : new Date(dateLike);
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const year = safe.getFullYear();
  const month = String(safe.getMonth() + 1).padStart(2, "0");
  const day = String(safe.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftDateKey(baseDate, deltaDays) {
  const dt = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + deltaDays
  );
  return toLocalDateKey(dt);
}

export function createEmptyUsageStats(now = new Date()) {
  const dt = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  return {
    version: USAGE_STATS_LIMITS.SCHEMA_VERSION,
    updatedAt: dt.toISOString(),
    daily: [],
    recent: []
  };
}

function normalizeDailyBucket(raw) {
  if (!raw || typeof raw !== "object" || !isValidDateKey(raw.date)) {
    return null;
  }
  const requests = toSafeInt(raw.requests);
  const failedRequests = toSafeInt(raw.failedRequests);
  if (requests === 0 && failedRequests === 0) {
    return null;
  }
  const promptTokens = toSafeInt(raw.promptTokens);
  const completionTokens = toSafeInt(raw.completionTokens);
  const totalTokens = Math.max(toSafeInt(raw.totalTokens), promptTokens + completionTokens);

  return {
    date: raw.date,
    profileId: cleanString(raw.profileId, 80, "unknown"),
    profileName: cleanString(raw.profileName, 80, "Neznámý profil"),
    model: cleanString(raw.model, 160, "neznámý-model"),
    providerKind: normalizeProviderKind(raw.providerKind),
    templateId: cleanString(raw.templateId, 80, "unknown"),
    templateTitle: cleanString(raw.templateTitle, 80, "Neznámá šablona"),
    requests,
    fallbackRequests: Math.min(requests, toSafeInt(raw.fallbackRequests)),
    failedRequests,
    promptTokens,
    completionTokens,
    totalTokens,
    reasoningTokens: toSafeInt(raw.reasoningTokens),
    cachedTokens: toSafeInt(raw.cachedTokens),
    costUsd: roundUsd(raw.costUsd),
    costRequests: Math.min(requests, toSafeInt(raw.costRequests)),
    tokenRequests: Math.min(requests, toSafeInt(raw.tokenRequests)),
    totalLatencyMs: toSafeInt(raw.totalLatencyMs)
  };
}

function normalizeRecentEvent(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const parsedTime = new Date(raw.timestamp);
  if (Number.isNaN(parsedTime.getTime())) {
    return null;
  }
  const date = isValidDateKey(raw.date) ? raw.date : toLocalDateKey(parsedTime);
  const promptTokens = toSafeInt(raw.promptTokens);
  const completionTokens = toSafeInt(raw.completionTokens);
  const totalTokens = Math.max(toSafeInt(raw.totalTokens), promptTokens + completionTokens);
  const costUsd =
    typeof raw.costUsd === "number" && Number.isFinite(raw.costUsd) && raw.costUsd >= 0
      ? roundUsd(raw.costUsd)
      : null;

  return {
    id: cleanString(raw.id, 64, `${parsedTime.getTime()}`),
    timestamp: parsedTime.toISOString(),
    date,
    profileId: cleanString(raw.profileId, 80, "unknown"),
    profileName: cleanString(raw.profileName, 80, "Neznámý profil"),
    model: cleanString(raw.model, 160, "neznámý-model"),
    providerKind: normalizeProviderKind(raw.providerKind),
    templateId: cleanString(raw.templateId, 80, "unknown"),
    templateTitle: cleanString(raw.templateTitle, 80, "Neznámá šablona"),
    status: raw.status === "error" ? "error" : "ok",
    usedFallback: Boolean(raw.usedFallback),
    promptTokens,
    completionTokens,
    totalTokens,
    reasoningTokens: toSafeInt(raw.reasoningTokens),
    cachedTokens: toSafeInt(raw.cachedTokens),
    costUsd,
    hasUsage: Boolean(raw.hasUsage),
    latencyMs: toSafeInt(raw.latencyMs)
  };
}

/**
 * Zvaliduje a normalizuje strukturu uložených AI statistik.
 */
export function normalizeUsageStats(raw, { now = new Date() } = {}) {
  if (!raw || typeof raw !== "object") {
    return createEmptyUsageStats(now);
  }

  const daily = Array.isArray(raw.daily)
    ? raw.daily.map(normalizeDailyBucket).filter(Boolean)
    : [];
  const recent = Array.isArray(raw.recent)
    ? raw.recent
        .map(normalizeRecentEvent)
        .filter(Boolean)
        .slice(0, USAGE_STATS_LIMITS.MAX_RECENT_EVENTS)
    : [];

  const updatedDt = new Date(raw.updatedAt);
  const safeUpdatedAt = Number.isNaN(updatedDt.getTime())
    ? (now instanceof Date ? now : new Date()).toISOString()
    : updatedDt.toISOString();

  return {
    version: USAGE_STATS_LIMITS.SCHEMA_VERSION,
    updatedAt: safeUpdatedAt,
    daily,
    recent
  };
}

function buildBucketKey(entry) {
  return [
    entry.date,
    entry.profileId,
    entry.model,
    entry.templateId,
    entry.providerKind
  ].join("\u001f");
}

function pruneDailyBuckets(daily, referenceDate) {
  const cutoffDate = shiftDateKey(referenceDate, -(USAGE_STATS_LIMITS.MAX_DAILY_DAYS - 1));
  const kept = daily.filter((entry) => entry.date >= cutoffDate);
  if (kept.length <= USAGE_STATS_LIMITS.MAX_DAILY_BUCKETS) {
    return kept;
  }
  kept.sort((a, b) => b.date.localeCompare(a.date));
  return kept.slice(0, USAGE_STATS_LIMITS.MAX_DAILY_BUCKETS);
}

/**
 * Přidá dávku událostí (např. fallback chyby + úspěšné dokončení) do statistik a vrátí nový stav.
 */
export function appendUsageEvents(stats, events, { now = new Date() } = {}) {
  const refNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const base = normalizeUsageStats(stats, { now: refNow });
  const list = Array.isArray(events) ? events.filter(Boolean) : [];
  if (list.length === 0) {
    return base;
  }

  const bucketMap = new Map();
  for (const bucket of base.daily) {
    bucketMap.set(buildBucketKey(bucket), { ...bucket });
  }
  const nextRecent = [...base.recent];

  for (let idx = 0; idx < list.length; idx += 1) {
    const ev = list[idx];
    const eventTime = ev.timestamp ? new Date(ev.timestamp) : refNow;
    const safeTime = Number.isNaN(eventTime.getTime()) ? refNow : eventTime;
    const date = toLocalDateKey(safeTime);
    const providerKind = normalizeProviderKind(ev.providerKind);
    const status = ev.status === "error" ? "error" : "ok";
    const profileId = cleanString(ev.profileId, 80, "unknown");
    const profileName = cleanString(ev.profileName, 80, "Neznámý profil");
    const model = cleanString(ev.model, 160, "neznámý-model");
    const templateId = cleanString(ev.templateId, 80, "unknown");
    const templateTitle = cleanString(ev.templateTitle, 80, "Neznámá šablona");
    const latencyMs = toSafeInt(ev.latencyMs);

    const rawUsage = ev.usage && typeof ev.usage === "object" ? ev.usage : null;
    const hasUsage = Boolean(rawUsage);
    const promptTokens = rawUsage ? toSafeInt(rawUsage.promptTokens) : 0;
    const completionTokens = rawUsage ? toSafeInt(rawUsage.completionTokens) : 0;
    const totalTokens = rawUsage
      ? Math.max(toSafeInt(rawUsage.totalTokens), promptTokens + completionTokens)
      : 0;
    const reasoningTokens = rawUsage ? toSafeInt(rawUsage.reasoningTokens) : 0;
    const cachedTokens = rawUsage ? toSafeInt(rawUsage.cachedTokens) : 0;

    let costUsd = null;
    if (
      rawUsage &&
      typeof rawUsage.costUsd === "number" &&
      Number.isFinite(rawUsage.costUsd) &&
      rawUsage.costUsd >= 0
    ) {
      costUsd = roundUsd(rawUsage.costUsd);
    } else if (
      status === "ok" &&
      (providerKind === "local" || providerKind === "translator")
    ) {
      costUsd = 0;
    }

    const key = buildBucketKey({ date, profileId, model, templateId, providerKind });
    const existing = bucketMap.get(key) ?? {
      date,
      profileId,
      profileName,
      model,
      providerKind,
      templateId,
      templateTitle,
      requests: 0,
      fallbackRequests: 0,
      failedRequests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      reasoningTokens: 0,
      cachedTokens: 0,
      costUsd: 0,
      costRequests: 0,
      tokenRequests: 0,
      totalLatencyMs: 0
    };

    existing.profileName = profileName;
    existing.templateTitle = templateTitle;

    if (status === "ok") {
      existing.requests += 1;
      if (ev.usedFallback) {
        existing.fallbackRequests += 1;
      }
      existing.promptTokens += promptTokens;
      existing.completionTokens += completionTokens;
      existing.totalTokens += totalTokens;
      existing.reasoningTokens += reasoningTokens;
      existing.cachedTokens += cachedTokens;
      existing.totalLatencyMs += latencyMs;
      if (hasUsage) {
        existing.tokenRequests += 1;
      }
      if (costUsd !== null) {
        existing.costUsd = roundUsd(existing.costUsd + costUsd);
        existing.costRequests += 1;
      }
    } else {
      existing.failedRequests += 1;
    }

    bucketMap.set(key, existing);

    nextRecent.unshift({
      id: cleanString(ev.id, 64, `${safeTime.getTime()}-${idx}`),
      timestamp: safeTime.toISOString(),
      date,
      profileId,
      profileName,
      model,
      providerKind,
      templateId,
      templateTitle,
      status,
      usedFallback: Boolean(ev.usedFallback),
      promptTokens,
      completionTokens,
      totalTokens,
      reasoningTokens,
      cachedTokens,
      costUsd,
      hasUsage,
      latencyMs
    });
  }

  return {
    version: USAGE_STATS_LIMITS.SCHEMA_VERSION,
    updatedAt: refNow.toISOString(),
    daily: pruneDailyBuckets(Array.from(bucketMap.values()), refNow),
    recent: nextRecent.slice(0, USAGE_STATS_LIMITS.MAX_RECENT_EVENTS)
  };
}

export function appendUsageEvent(stats, event, options) {
  return appendUsageEvents(stats, [event], options);
}

export function queryUsageStats(stats, rawFilters = {}, options = {}) {
  const normalized = normalizeUsageStats(stats, options);
  return runUsageStatsQuery(normalized, rawFilters, options);
}

export function exportUsageStatsJson(stats, options = {}) {
  const normalized = normalizeUsageStats(stats, options);
  return buildUsageStatsJsonPayload(normalized, options);
}
