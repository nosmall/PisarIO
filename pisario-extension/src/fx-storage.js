/**
 * Lokální FX úložiště a síťový klient ČNB nad `chrome.storage.local` (`pisario_fx_state`).
 *
 * Bezpečnostní a privacy invarianty:
 * - 100% lokální (nikdy se nesynchronizuje do `chrome.storage.sync`).
 * - Dokud je aktivní výchozí měna USD, automatická obnova nikdy neprovádí síťový dotaz.
 * - Všechny dotazy na ČNB používají `credentials: "omit"`, `cache: "no-store"`
 *   a timeout přes `AbortController` (`LIMITS.FX_FETCH_TIMEOUT_MS`).
 * - Primárně čte oficiální JSON API ČNB s automatickým fallbackem na `denni_kurz.txt`.
 */
import {
  CNB_EXRATES_ENDPOINTS,
  FX_STATE_STORAGE_KEY,
  LIMITS,
  SUPPORTED_CURRENCIES
} from "./core/defaults.js";
import {
  normalizeCurrency,
  normalizeFxState,
  parseCnbDailyJson,
  parseCnbDailyTxt,
  shouldRefreshFxRates
} from "./core/fx-rates.js";

function resolveNowDate(nowFn) {
  const candidate = typeof nowFn === "function" ? nowFn() : new Date();
  const dt = candidate instanceof Date ? candidate : new Date(candidate);
  return Number.isNaN(dt.getTime()) ? new Date() : dt;
}

function isAbortLikeError(err, aborted) {
  return Boolean(
    aborted ||
      err?.name === "AbortError" ||
      err?.code === "FX_FETCH_TIMEOUT" ||
      err?.message === "FX_FETCH_TIMEOUT"
  );
}

function buildFetchErrorMessage(jsonFailure, txtFailure) {
  if (jsonFailure?.timedOut || txtFailure?.timedOut) {
    return "Nepodařilo se načíst kurz ČNB (vypršel časový limit).";
  }
  return "Nepodařilo se načíst denní kurzovní lístek ČNB.";
}

export function createFxStorage({
  getStorageLocal = () => globalThis.chrome?.storage?.local ?? null,
  fetchImpl = null,
  nowFn = () => new Date(),
  timeoutMs = LIMITS.FX_FETCH_TIMEOUT_MS
} = {}) {
  const resolvedFetch =
    typeof fetchImpl === "function"
      ? fetchImpl
      : (...args) => {
          if (typeof globalThis.fetch !== "function") {
            return Promise.reject(new Error("Fetch API není dostupné."));
          }
          return globalThis.fetch(...args);
        };

  const effectiveTimeoutMs =
    typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : LIMITS.FX_FETCH_TIMEOUT_MS;

  let writeQueue = Promise.resolve();
  let activeRefreshPromise = null;
  let activeRefreshForced = false;

  function runSerialized(task) {
    const next = writeQueue.catch(() => {}).then(task);
    writeQueue = next.catch(() => {});
    return next;
  }

  async function readFxState() {
    const local = getStorageLocal();
    if (!local) {
      return normalizeFxState(null);
    }
    const stored = await local.get(FX_STATE_STORAGE_KEY);
    return normalizeFxState(stored?.[FX_STATE_STORAGE_KEY]);
  }

  async function getFxState() {
    await writeQueue.catch(() => {});
    return readFxState();
  }

  async function setDisplayCurrency(currency) {
    const normalizedCurrency = normalizeCurrency(currency);
    return runSerialized(async () => {
      const local = getStorageLocal();
      const current = await readFxState();
      const next = normalizeFxState({
        ...current,
        currency: normalizedCurrency
      });
      if (local) {
        await local.set({ [FX_STATE_STORAGE_KEY]: next });
      }
      return next;
    });
  }

  async function fetchWithTimeout(url, readResponseBody) {
    const controller = new AbortController();
    let timedOut = false;
    const timerId = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("FX_FETCH_TIMEOUT"));
    }, effectiveTimeoutMs);

    try {
      const response = await resolvedFetch(url, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal
      });
      if (!response || !response.ok) {
        throw new Error(`ČNB vrátilo HTTP ${response?.status ?? "chybu"}.`);
      }
      return await readResponseBody(response);
    } catch (err) {
      const wrapped = new Error(err?.message || "Síťová chyba při načítání kurzu ČNB.");
      wrapped.timedOut = isAbortLikeError(err, timedOut || controller.signal.aborted);
      throw wrapped;
    } finally {
      clearTimeout(timerId);
    }
  }

  async function fetchCnbJsonRates(fetchedAt) {
    const payload = await fetchWithTimeout(CNB_EXRATES_ENDPOINTS.JSON_DAILY, (response) =>
      response.json()
    );
    const parsed = parseCnbDailyJson(payload, { fetchedAt });
    if (!parsed) {
      throw new Error("Odpověď ČNB JSON API má neplatný formát.");
    }
    return parsed;
  }

  async function fetchCnbTxtRates(fetchedAt) {
    const rawText = await fetchWithTimeout(CNB_EXRATES_ENDPOINTS.TXT_DAILY, (response) =>
      response.text()
    );
    const parsed = parseCnbDailyTxt(rawText, { fetchedAt });
    if (!parsed) {
      throw new Error("Textový kurzovní lístek ČNB má neplatný formát.");
    }
    return parsed;
  }

  async function downloadLatestCnbRates(fetchedAt) {
    let jsonFailure = null;
    try {
      const rates = await fetchCnbJsonRates(fetchedAt);
      return { rates, error: null };
    } catch (err) {
      jsonFailure = err;
    }

    try {
      const rates = await fetchCnbTxtRates(fetchedAt);
      return { rates, error: null };
    } catch (txtFailure) {
      return {
        rates: null,
        error: buildFetchErrorMessage(jsonFailure, txtFailure)
      };
    }
  }

  function ensureFreshFxRates({ force = false } = {}) {
    const wantsForce = Boolean(force);
    if (activeRefreshPromise && (!wantsForce || activeRefreshForced)) {
      return activeRefreshPromise;
    }

    const priorPromise = activeRefreshPromise;
    const run = (async () => {
      if (priorPromise) {
        await priorPromise.catch(() => {});
      }

      await writeQueue.catch(() => {});
      const current = await readFxState();
      const now = resolveNowDate(nowFn);

      if (!wantsForce && current.currency === SUPPORTED_CURRENCIES.USD) {
        return {
          state: current,
          refreshed: false,
          usedCache: Boolean(current.rates),
          error: null
        };
      }

      if (!wantsForce && !shouldRefreshFxRates(current.rates, { now })) {
        return {
          state: current,
          refreshed: false,
          usedCache: true,
          error: null
        };
      }

      const fetchedAt = now.toISOString();
      const { rates, error } = await downloadLatestCnbRates(fetchedAt);

      if (!rates) {
        await writeQueue.catch(() => {});
        const latest = await readFxState();
        return {
          state: latest,
          refreshed: false,
          usedCache: Boolean(latest.rates),
          error
        };
      }

      const savedState = await runSerialized(async () => {
        const local = getStorageLocal();
        const latest = await readFxState();
        const next = normalizeFxState({
          currency: latest.currency,
          rates
        });
        if (local) {
          await local.set({ [FX_STATE_STORAGE_KEY]: next });
        }
        return next;
      });

      return {
        state: savedState,
        refreshed: true,
        usedCache: false,
        error: null
      };
    })();

    activeRefreshPromise = run;
    activeRefreshForced = wantsForce;
    run.finally(() => {
      if (activeRefreshPromise === run) {
        activeRefreshPromise = null;
        activeRefreshForced = false;
      }
    });

    return run;
  }

  return {
    getFxState,
    setDisplayCurrency,
    ensureFreshFxRates
  };
}

const defaultFxStorage = createFxStorage();

export const getFxState = defaultFxStorage.getFxState;
export const setDisplayCurrency = defaultFxStorage.setDisplayCurrency;
export const ensureFreshFxRates = defaultFxStorage.ensureFreshFxRates;
