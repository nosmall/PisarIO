/**
 * Dotazovací, filtrační a seskupovací vrstva (Pure Core) pro AI statistiky PísařIO.
 */

const VALID_PROVIDER_KINDS = new Set(["openrouter", "local", "cloud", "translator"]);
const VALID_RANGES = new Set(["today", "7d", "30d", "90d", "all"]);
const VALID_GROUP_BY = new Set(["model", "profile", "template", "date"]);
const VALID_SORT_BY = new Set(["cost", "tokens", "requests", "latency", "date"]);

function cleanString(value, maxLen = 120) {
  return String(value ?? "").trim().slice(0, maxLen);
}

function roundUsd(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.round(num * 1e10) / 1e10;
}

function toLocalDateKeyInternal(dateLike) {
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
  return toLocalDateKeyInternal(dt);
}

function getRangeCutoffDate(range, now) {
  if (range === "today") return toLocalDateKeyInternal(now);
  if (range === "7d") return shiftDateKey(now, -6);
  if (range === "30d") return shiftDateKey(now, -29);
  if (range === "90d") return shiftDateKey(now, -89);
  return null;
}

function matchesFilter(item, filter, cutoffDate) {
  if (cutoffDate && item.date < cutoffDate) return false;
  if (filter.profileId && item.profileId !== filter.profileId) return false;
  if (filter.model && item.model !== filter.model) return false;
  if (filter.templateId && item.templateId !== filter.templateId) return false;
  if (filter.providerKind && item.providerKind !== filter.providerKind) return false;
  return true;
}

function collectAvailableFilters(daily) {
  const profiles = new Map();
  const models = new Set();
  const templates = new Map();

  for (const item of daily) {
    if (!profiles.has(item.profileId)) {
      profiles.set(item.profileId, {
        id: item.profileId,
        label: item.profileName,
        providerKind: item.providerKind
      });
    } else {
      profiles.get(item.profileId).label = item.profileName;
    }
    models.add(item.model);
    if (!templates.has(item.templateId)) {
      templates.set(item.templateId, {
        id: item.templateId,
        label: item.templateTitle
      });
    } else {
      templates.get(item.templateId).label = item.templateTitle;
    }
  }

  return {
    profiles: Array.from(profiles.values()).sort((a, b) => a.label.localeCompare(b.label, "cs")),
    models: Array.from(models).sort((a, b) => a.localeCompare(b)),
    templates: Array.from(templates.values()).sort((a, b) => a.label.localeCompare(b.label, "cs"))
  };
}

function resolveGroupMeta(item, groupBy) {
  if (groupBy === "profile") return { key: item.profileId, label: item.profileName };
  if (groupBy === "template") return { key: item.templateId, label: item.templateTitle };
  if (groupBy === "date") return { key: item.date, label: item.date };
  return { key: item.model, label: item.model };
}

function buildRowSublabel(groupBy, modelsList, profilesList) {
  if (groupBy === "model") {
    return profilesList.length === 1 ? profilesList[0] : `${profilesList.length} profilů`;
  }
  return modelsList.length === 1 ? modelsList[0] : `${modelsList.length} modelů`;
}

/**
 * Vyfiltruje a seskupí již normalizované statistiky pro UI dashboard i export.
 */
export function runUsageStatsQuery(normalized, rawFilters = {}, { now = new Date() } = {}) {
  const refNow = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const range = VALID_RANGES.has(rawFilters.range) ? rawFilters.range : "30d";
  const groupBy = VALID_GROUP_BY.has(rawFilters.groupBy) ? rawFilters.groupBy : "model";
  const defaultSort = groupBy === "date" ? "date" : "cost";
  const sortBy = VALID_SORT_BY.has(rawFilters.sortBy) ? rawFilters.sortBy : defaultSort;

  const filters = {
    range,
    profileId: cleanString(rawFilters.profileId, 80),
    model: cleanString(rawFilters.model, 160),
    templateId: cleanString(rawFilters.templateId, 80),
    providerKind: VALID_PROVIDER_KINDS.has(rawFilters.providerKind)
      ? rawFilters.providerKind
      : "",
    groupBy,
    sortBy
  };

  const cutoffDate = getRangeCutoffDate(range, refNow);
  const availableFilters = collectAvailableFilters(normalized.daily);
  const matchedDaily = normalized.daily.filter((item) =>
    matchesFilter(item, filters, cutoffDate)
  );
  const matchedRecent = normalized.recent.filter((item) =>
    matchesFilter(item, filters, cutoffDate)
  );

  const summary = {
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
    unpricedRequests: 0,
    tokenRequests: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    avgCostPerRequest: null,
    costPer1kRequests: null
  };

  const grouped = new Map();

  for (const item of matchedDaily) {
    summary.requests += item.requests;
    summary.fallbackRequests += item.fallbackRequests;
    summary.failedRequests += item.failedRequests;
    summary.promptTokens += item.promptTokens;
    summary.completionTokens += item.completionTokens;
    summary.totalTokens += item.totalTokens;
    summary.reasoningTokens += item.reasoningTokens;
    summary.cachedTokens += item.cachedTokens;
    summary.costUsd = roundUsd(summary.costUsd + item.costUsd);
    summary.costRequests += item.costRequests;
    summary.tokenRequests += item.tokenRequests;
    summary.totalLatencyMs += item.totalLatencyMs;

    const meta = resolveGroupMeta(item, groupBy);
    let row = grouped.get(meta.key);
    if (!row) {
      row = {
        key: meta.key,
        label: meta.label,
        providerKind: item.providerKind,
        _models: new Set(),
        _profiles: new Set(),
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
      grouped.set(meta.key, row);
    }

    if (row.providerKind !== item.providerKind) {
      row.providerKind = "mixed";
    }
    row._models.add(item.model);
    row._profiles.add(item.profileName);
    row.requests += item.requests;
    row.fallbackRequests += item.fallbackRequests;
    row.failedRequests += item.failedRequests;
    row.promptTokens += item.promptTokens;
    row.completionTokens += item.completionTokens;
    row.totalTokens += item.totalTokens;
    row.reasoningTokens += item.reasoningTokens;
    row.cachedTokens += item.cachedTokens;
    row.costUsd = roundUsd(row.costUsd + item.costUsd);
    row.costRequests += item.costRequests;
    row.tokenRequests += item.tokenRequests;
    row.totalLatencyMs += item.totalLatencyMs;
  }

  summary.unpricedRequests = Math.max(0, summary.requests - summary.costRequests);
  summary.avgLatencyMs =
    summary.requests > 0 ? Math.round(summary.totalLatencyMs / summary.requests) : 0;
  if (summary.costRequests > 0) {
    summary.avgCostPerRequest = roundUsd(summary.costUsd / summary.costRequests);
    summary.costPer1kRequests = roundUsd((summary.costUsd / summary.costRequests) * 1000);
  }

  const shareMode =
    summary.costUsd > 0 ? "cost" : summary.totalTokens > 0 ? "tokens" : "requests";
  const shareDenominator =
    shareMode === "cost"
      ? summary.costUsd
      : shareMode === "tokens"
        ? summary.totalTokens
        : summary.requests;

  const rows = Array.from(grouped.values()).map((row) => {
    const numerator =
      shareMode === "cost"
        ? row.costUsd
        : shareMode === "tokens"
          ? row.totalTokens
          : row.requests;
    const sharePct =
      shareDenominator > 0
        ? Math.min(100, Math.round((numerator / shareDenominator) * 1000) / 10)
        : 0;

    return {
      key: row.key,
      label: row.label,
      sublabel: buildRowSublabel(groupBy, Array.from(row._models), Array.from(row._profiles)),
      providerKind: row.providerKind,
      requests: row.requests,
      fallbackRequests: row.fallbackRequests,
      failedRequests: row.failedRequests,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
      reasoningTokens: row.reasoningTokens,
      cachedTokens: row.cachedTokens,
      costUsd: row.costUsd,
      costRequests: row.costRequests,
      unpricedRequests: Math.max(0, row.requests - row.costRequests),
      tokenRequests: row.tokenRequests,
      avgLatencyMs: row.requests > 0 ? Math.round(row.totalLatencyMs / row.requests) : 0,
      sharePct
    };
  });

  rows.sort((a, b) => {
    if (sortBy === "date") return b.key.localeCompare(a.key);
    if (sortBy === "tokens") return b.totalTokens - a.totalTokens || b.requests - a.requests;
    if (sortBy === "requests") return b.requests - a.requests || b.totalTokens - a.totalTokens;
    if (sortBy === "latency") return b.avgLatencyMs - a.avgLatencyMs || b.requests - a.requests;
    return b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || b.requests - a.requests;
  });

  return {
    filters,
    shareMode,
    hasAnyData: normalized.daily.length > 0,
    updatedAt: normalized.updatedAt,
    availableFilters,
    summary,
    rows,
    recent: matchedRecent
  };
}
