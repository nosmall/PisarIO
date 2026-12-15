/**
 * Lokální úložiště AI statistik nad `chrome.storage.local` (`pisario_usage_stats`).
 *
 * - 100% lokální (nikdy se nesynchronizuje do `chrome.storage.sync` ani do `pisario_shortcuts_index`).
 * - Serializované zápisy zabraňují ztrátě dat při souběžných AI požadavcích z více panelů.
 */
import { USAGE_STATS_STORAGE_KEY } from "./core/defaults.js";
import {
  appendUsageEvents,
  createEmptyUsageStats,
  normalizeUsageStats
} from "./core/usage-stats.js";

export function mapFailuresToUsageEvents(failures, template) {
  if (!Array.isArray(failures) || failures.length === 0) {
    return [];
  }
  return failures.map((failure) => ({
    profileId: failure.profileId,
    profileName: failure.profileName,
    model: failure.model,
    providerKind: failure.providerKind,
    templateId: template?.id ?? "unknown",
    templateTitle: template?.title ?? "Neznámá šablona",
    status: "error",
    usedFallback: false,
    usage: null,
    latencyMs: 0
  }));
}

export function createUsageStorage({
  getStorageLocal = () => globalThis.chrome?.storage?.local ?? null
} = {}) {
  let writeQueue = Promise.resolve();

  function runSerialized(task) {
    const next = writeQueue.catch(() => {}).then(task);
    writeQueue = next.catch(() => {});
    return next;
  }

  async function readStats() {
    const local = getStorageLocal();
    if (!local) {
      return createEmptyUsageStats();
    }
    const stored = await local.get(USAGE_STATS_STORAGE_KEY);
    return normalizeUsageStats(stored?.[USAGE_STATS_STORAGE_KEY]);
  }

  async function recordEvents(events, options = {}) {
    const list = Array.isArray(events) ? events.filter(Boolean) : [];
    if (list.length === 0) {
      return readStats();
    }
    return runSerialized(async () => {
      const local = getStorageLocal();
      if (!local) {
        return createEmptyUsageStats();
      }
      const current = await readStats();
      const next = appendUsageEvents(current, list, options);
      await local.set({ [USAGE_STATS_STORAGE_KEY]: next });
      return next;
    });
  }

  async function recordEvent(event, options = {}) {
    return recordEvents([event], options);
  }

  async function recordCompletionUsage(completion, template, options = {}) {
    if (!completion) {
      return readStats();
    }
    const events = [
      ...mapFailuresToUsageEvents(completion.failures, template),
      {
        profileId: completion.profileId,
        profileName: completion.profileName,
        model: completion.model,
        providerKind: completion.providerKind,
        templateId: template?.id ?? "unknown",
        templateTitle: template?.title ?? "Neznámá šablona",
        status: "ok",
        usedFallback: Boolean(completion.usedFallback),
        usage: completion.usage ?? null,
        latencyMs: completion.latencyMs ?? 0
      }
    ];
    return recordEvents(events, options);
  }

  async function recordFailureUsage(err, template, options = {}) {
    if (!Array.isArray(err?.failures) || err.failures.length === 0) {
      return readStats();
    }
    return recordEvents(mapFailuresToUsageEvents(err.failures, template), options);
  }

  async function clearStats() {
    return runSerialized(async () => {
      const empty = createEmptyUsageStats();
      const local = getStorageLocal();
      if (local) {
        await local.set({ [USAGE_STATS_STORAGE_KEY]: empty });
      }
      return empty;
    });
  }

  return {
    getUsageStats: readStats,
    recordUsageEvent: recordEvent,
    recordUsageEvents: recordEvents,
    recordCompletionUsage,
    recordFailureUsage,
    clearUsageStats: clearStats
  };
}

const defaultUsageStorage = createUsageStorage();

export const getUsageStats = defaultUsageStorage.getUsageStats;
export const recordUsageEvent = defaultUsageStorage.recordUsageEvent;
export const recordUsageEvents = defaultUsageStorage.recordUsageEvents;
export const recordCompletionUsage = defaultUsageStorage.recordCompletionUsage;
export const recordFailureUsage = defaultUsageStorage.recordFailureUsage;
export const clearUsageStats = defaultUsageStorage.clearUsageStats;
