/**
 * Sestavení kompaktního přehledu ceny, tokenů a odezvy ("Nerd stats")
 * pro overlay UI bez jakéhokoli síťového zdržení při zobrazení výsledku.
 */
import { SUPPORTED_CURRENCIES } from "./core/defaults.js";
import { normalizeFxState, shouldRefreshFxRates } from "./core/fx-rates.js";
import { formatOverlayUsageSummary } from "./core/usage-format.js";
import { ensureFreshFxRates, getFxState } from "./fx-storage.js";

/**
 * Vrátí zformátované shrnutí metrik pro overlay (čtecí bublina, mini-lišta, toast),
 * nebo `null`, pokud je funkce `showUsageInOverlay` vypnutá či metrika chybí.
 * Při zastaralém kurzu ČNB spustí tichou obnovu na pozadí bez čekání (`await`).
 */
export async function buildOverlayUsageSummary(
  settings,
  completion,
  {
    getFxStateFn = getFxState,
    ensureFreshFxRatesFn = ensureFreshFxRates,
    now
  } = {}
) {
  if (!settings?.showUsageInOverlay || !completion) {
    return null;
  }

  let rawFxState = null;
  try {
    rawFxState = typeof getFxStateFn === "function" ? await getFxStateFn() : null;
  } catch {
    rawFxState = null;
  }

  const fxState = normalizeFxState(rawFxState);
  const refreshOpts = now !== undefined ? { now } : undefined;
  if (
    fxState.currency !== SUPPORTED_CURRENCIES.USD &&
    shouldRefreshFxRates(fxState.rates, refreshOpts) &&
    typeof ensureFreshFxRatesFn === "function"
  ) {
    try {
      void Promise.resolve(ensureFreshFxRatesFn({ force: false })).catch(() => {});
    } catch {
      // Tichý refresh kurzu ČNB na pozadí nesmí ovlivnit doručení výsledku
    }
  }

  return formatOverlayUsageSummary(completion, {
    currency: fxState.currency,
    rates: fxState.rates
  });
}
