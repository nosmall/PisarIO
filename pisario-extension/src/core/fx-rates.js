/**
 * Čistá doménová logika (Pure Core) pro převod nákladů AI statistik
 * dle oficiálního denního kurzu České národní banky (ČNB).
 *
 * Bezpečnostní a architektonické invarianty:
 * - Nulová závislost na DOM, `chrome.*` i síti (`fetch`).
 * - Veškeré časové vyhodnocení obnovy probíhá v pásmu `Europe/Prague`
 *   (ČNB vyhlašuje kurzy v pracovní dny kolem 14:30, kontrolní hranice je 14:35).
 */
import { SUPPORTED_CURRENCIES } from "./defaults.js";

export const FX_CURRENCY_LIST = Object.freeze([
  SUPPORTED_CURRENCIES.USD,
  SUPPORTED_CURRENCIES.CZK,
  SUPPORTED_CURRENCIES.EUR
]);

const VALID_CURRENCIES = new Set(FX_CURRENCY_LIST);
const VALID_SOURCES = new Set(["cnb-json", "cnb-txt"]);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CNB_TXT_DATE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+#\d+)?$/;
const STRICT_POSITIVE_DECIMAL_RE = /^\d+(?:\.\d+)?$/;

// ČNB vyhlašuje denní kurzovní lístek v pracovní dny kolem 14:30 (14:35 = 875 min).
const CNB_PUBLISH_CUTOFF_MINUTES = 14 * 60 + 35;

const PRAGUE_CLOCK_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});

function parseIsoDateParts(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    year,
    month,
    day,
    dateKey: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
  };
}

function parsePositiveNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = value.trim().replace(/\s+/g, "").replace(",", ".");
  if (!STRICT_POSITIVE_DECIMAL_RE.test(cleaned)) {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function roundRate(value) {
  return Math.round(value * 1e8) / 1e8;
}

function parseIsoTimestamp(value) {
  if (typeof value !== "string" && !(value instanceof Date) && typeof value !== "number") {
    return null;
  }
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }
  const dt = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

function formatCzechDecimal(value, decimals) {
  const fixed = value.toFixed(decimals);
  const [intPart, fracPart] = fixed.split(".");
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return fracPart !== undefined ? `${groupedInt},${fracPart}` : groupedInt;
}

function shiftIsoDateKey(dateKey, deltaDays) {
  const parts = parseIsoDateParts(dateKey);
  if (!parts) {
    return dateKey;
  }
  const dt = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function getLastBusinessDateKeyOnOrBefore(dateKey, weekday) {
  if (weekday === 6) {
    return shiftIsoDateKey(dateKey, -1);
  }
  if (weekday === 0) {
    return shiftIsoDateKey(dateKey, -2);
  }
  return dateKey;
}

function getPreviousBusinessDateKey(dateKey, weekday) {
  if (weekday === 1) {
    return shiftIsoDateKey(dateKey, -3);
  }
  if (weekday === 0) {
    return shiftIsoDateKey(dateKey, -2);
  }
  if (weekday === 6) {
    return shiftIsoDateKey(dateKey, -1);
  }
  return shiftIsoDateKey(dateKey, -1);
}

/**
 * Normalizuje kód zobrazované měny na USD | CZK | EUR (výchozí je USD).
 */
export function normalizeCurrency(raw) {
  if (typeof raw !== "string") {
    return SUPPORTED_CURRENCIES.USD;
  }
  const upper = raw.trim().toUpperCase();
  return VALID_CURRENCIES.has(upper) ? upper : SUPPORTED_CURRENCIES.USD;
}

/**
 * Zvaliduje a normalizuje uložený kurzovní záznam ČNB.
 */
export function normalizeFxRates(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const dateParts = parseIsoDateParts(raw.validFor);
  if (!dateParts) {
    return null;
  }
  const fetchedAt = parseIsoTimestamp(raw.fetchedAt);
  if (!fetchedAt) {
    return null;
  }
  const czkPerUsd = parsePositiveNumber(raw.czkPerUsd);
  const czkPerEur = parsePositiveNumber(raw.czkPerEur);
  if (czkPerUsd === null || czkPerEur === null) {
    return null;
  }
  const source = VALID_SOURCES.has(raw.source) ? raw.source : "cnb-json";
  return {
    validFor: dateParts.dateKey,
    fetchedAt,
    source,
    czkPerUsd: roundRate(czkPerUsd),
    czkPerEur: roundRate(czkPerEur)
  };
}

/**
 * Zvaliduje a normalizuje kompletní FX stav z `chrome.storage.local`.
 */
export function normalizeFxState(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      currency: SUPPORTED_CURRENCIES.USD,
      rates: null
    };
  }
  return {
    currency: normalizeCurrency(raw.currency),
    rates: normalizeFxRates(raw.rates)
  };
}

/**
 * Zparsuje odpověď oficiálního JSON API ČNB (`api.cnb.cz/cnbapi/exrates/daily`).
 */
export function parseCnbDailyJson(payload, { fetchedAt = new Date().toISOString() } = {}) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.rates)) {
    return null;
  }

  let usdEntry = null;
  let eurEntry = null;

  for (const item of payload.rates) {
    if (!item || typeof item !== "object" || typeof item.currencyCode !== "string") {
      continue;
    }
    const code = item.currencyCode.trim().toUpperCase();
    if (code !== "USD" && code !== "EUR") {
      continue;
    }
    const dateParts = parseIsoDateParts(item.validFor);
    const amount = parsePositiveNumber(item.amount);
    const rate = parsePositiveNumber(item.rate);
    if (!dateParts || amount === null || rate === null) {
      return null;
    }
    const parsedItem = {
      validFor: dateParts.dateKey,
      unitRate: rate / amount
    };
    if (code === "USD") {
      usdEntry = parsedItem;
    } else {
      eurEntry = parsedItem;
    }
  }

  if (!usdEntry || !eurEntry) {
    return null;
  }
  if (usdEntry.validFor !== eurEntry.validFor) {
    return null;
  }

  return normalizeFxRates({
    validFor: usdEntry.validFor,
    fetchedAt,
    source: "cnb-json",
    czkPerUsd: usdEntry.unitRate,
    czkPerEur: eurEntry.unitRate
  });
}

/**
 * Zparsuje záložní textový kurzovní lístek ČNB (`denni_kurz.txt`).
 */
export function parseCnbDailyTxt(rawText, { fetchedAt = new Date().toISOString() } = {}) {
  if (typeof rawText !== "string") {
    return null;
  }
  const lines = rawText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 3) {
    return null;
  }

  const headerMatch = CNB_TXT_DATE_RE.exec(lines[0]);
  if (!headerMatch) {
    return null;
  }
  const candidateDate = `${headerMatch[3]}-${headerMatch[2].padStart(2, "0")}-${headerMatch[1].padStart(2, "0")}`;
  const dateParts = parseIsoDateParts(candidateDate);
  if (!dateParts) {
    return null;
  }

  let czkPerUsd = null;
  let czkPerEur = null;

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split("|");
    if (cols.length < 5) {
      continue;
    }
    const code = cols[3].trim().toUpperCase();
    if (code !== "USD" && code !== "EUR") {
      continue;
    }
    const amount = parsePositiveNumber(cols[2]);
    const rate = parsePositiveNumber(cols[4]);
    if (amount === null || rate === null) {
      return null;
    }
    const unitRate = rate / amount;
    if (code === "USD") {
      czkPerUsd = unitRate;
    } else {
      czkPerEur = unitRate;
    }
  }

  if (czkPerUsd === null || czkPerEur === null) {
    return null;
  }

  return normalizeFxRates({
    validFor: dateParts.dateKey,
    fetchedAt,
    source: "cnb-txt",
    czkPerUsd,
    czkPerEur
  });
}

/**
 * Vrátí kalendářní datum, počet minut od půlnoci a den v týdnu (0 = neděle .. 6 = sobota)
 * v časovém pásmu `Europe/Prague`.
 */
export function getPragueClock(dateLike = new Date()) {
  const dt = dateLike instanceof Date ? dateLike : new Date(dateLike);
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;

  const partMap = Object.create(null);
  for (const part of PRAGUE_CLOCK_FORMATTER.formatToParts(safe)) {
    if (part.type !== "literal") {
      partMap[part.type] = part.value;
    }
  }

  const year = Number(partMap.year);
  const month = Number(partMap.month);
  const day = Number(partMap.day);
  const hour = Number(partMap.hour) % 24;
  const minute = Number(partMap.minute);

  const dateKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(
    day
  ).padStart(2, "0")}`;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return {
    dateKey,
    minutesOfDay: hour * 60 + minute,
    weekday
  };
}

/**
 * Určí, zda je vhodné dotázat se na aktuální kurzovní lístek ČNB.
 * Respektuje vyhlašování ČNB v pracovní dny kolem 14:30 (cutoff 14:35 v `Europe/Prague`)
 * a brání opakovaným dotazům o víkendech i státních svátcích.
 */
export function shouldRefreshFxRates(rates, { now = new Date() } = {}) {
  const normalized = normalizeFxRates(rates);
  if (!normalized) {
    return true;
  }

  const nowClock = getPragueClock(now);
  if (normalized.validFor >= nowClock.dateKey) {
    return false;
  }

  const fetchedClock = getPragueClock(normalized.fetchedAt);
  const isWeekend = nowClock.weekday === 0 || nowClock.weekday === 6;

  if (isWeekend) {
    const fridayKey = getLastBusinessDateKeyOnOrBefore(nowClock.dateKey, nowClock.weekday);
    if (normalized.validFor >= fridayKey) {
      return false;
    }
    if (fetchedClock.dateKey >= nowClock.dateKey) {
      return false;
    }
    if (
      fetchedClock.dateKey === fridayKey &&
      fetchedClock.minutesOfDay >= CNB_PUBLISH_CUTOFF_MINUTES
    ) {
      return false;
    }
    return true;
  }

  // Pracovní den před 14:35 – dnešní kurz ještě nebyl vyhlášen.
  if (nowClock.minutesOfDay < CNB_PUBLISH_CUTOFF_MINUTES) {
    const prevBusinessKey = getPreviousBusinessDateKey(nowClock.dateKey, nowClock.weekday);
    if (normalized.validFor >= prevBusinessKey) {
      return false;
    }
    if (fetchedClock.dateKey >= nowClock.dateKey) {
      return false;
    }
    if (
      fetchedClock.dateKey >= prevBusinessKey &&
      fetchedClock.minutesOfDay >= CNB_PUBLISH_CUTOFF_MINUTES
    ) {
      return false;
    }
    return true;
  }

  // Pracovní den v 14:35 a později – kontrola maximálně jednou za odpoledne.
  if (fetchedClock.dateKey > nowClock.dateKey) {
    return false;
  }
  if (
    fetchedClock.dateKey === nowClock.dateKey &&
    fetchedClock.minutesOfDay >= CNB_PUBLISH_CUTOFF_MINUTES
  ) {
    return false;
  }
  return true;
}

/**
 * Vrátí jednotkový převodní kurz z 1 USD do zvolené měny.
 */
export function getUnitRateFromUsd(currency, rates) {
  const target = normalizeCurrency(currency);
  if (target === SUPPORTED_CURRENCIES.USD) {
    return 1;
  }
  const normalized = normalizeFxRates(rates);
  if (!normalized) {
    return null;
  }
  if (target === SUPPORTED_CURRENCIES.CZK) {
    return normalized.czkPerUsd;
  }
  return normalized.czkPerUsd / normalized.czkPerEur;
}

/**
 * Převede částku v USD do cílové měny (USD / CZK / EUR).
 */
export function convertUsdAmount(costUsd, currency, rates) {
  if (costUsd === null || costUsd === undefined || typeof costUsd === "boolean" || costUsd === "") {
    return null;
  }
  const num = Number(costUsd);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  const unitRate = getUnitRateFromUsd(currency, rates);
  if (unitRate === null) {
    return null;
  }
  return num === 0 ? 0 : num * unitRate;
}

/**
 * Zformátuje datum platnosti kurzu ČNB do krátké české podoby (např. "15. 12.").
 */
export function formatCnbDateShort(validFor) {
  const parts = parseIsoDateParts(validFor);
  if (!parts) {
    return "";
  }
  return `${parts.day}. ${parts.month}.`;
}

/**
 * Zformátuje datum platnosti kurzu ČNB do plné české podoby (např. "15. 12. 2026").
 */
export function formatCnbDateFull(validFor) {
  const parts = parseIsoDateParts(validFor);
  if (!parts) {
    return "";
  }
  return `${parts.day}. ${parts.month}. ${parts.year}`;
}

/**
 * Připraví kompaktní štítek a detailní tooltip kurzu ČNB pro UI kartu nákladů.
 */
export function formatFxRateBadge(currency, rates) {
  const target = normalizeCurrency(currency);
  if (target === SUPPORTED_CURRENCIES.USD) {
    return null;
  }
  const normalized = normalizeFxRates(rates);
  if (!normalized) {
    return null;
  }

  const dateShort = formatCnbDateShort(normalized.validFor);
  const dateFull = formatCnbDateFull(normalized.validFor);
  const sourceLabel = normalized.source === "cnb-txt" ? "ČNB denni_kurz.txt" : "ČNB API";

  if (target === SUPPORTED_CURRENCIES.CZK) {
    const rateShort = formatCzechDecimal(normalized.czkPerUsd, 2);
    const rateFull = formatCzechDecimal(normalized.czkPerUsd, 3);
    return {
      shortLabel: `ČNB ${dateShort} • ${rateShort} Kč/$`,
      tooltip: `Kurz ČNB platný pro ${dateFull}: 1 USD = ${rateFull} Kč (zdroj: ${sourceLabel})`
    };
  }

  const eurPerUsd = normalized.czkPerUsd / normalized.czkPerEur;
  const rateShort = formatCzechDecimal(eurPerUsd, 3);
  const rateFull = formatCzechDecimal(eurPerUsd, 4);
  const usdCzk = formatCzechDecimal(normalized.czkPerUsd, 3);
  const eurCzk = formatCzechDecimal(normalized.czkPerEur, 3);
  return {
    shortLabel: `ČNB ${dateShort} • ${rateShort} €/$`,
    tooltip: `Křížový kurz ČNB platný pro ${dateFull}: 1 USD = ${rateFull} € (USD ${usdCzk} Kč / EUR ${eurCzk} Kč, zdroj: ${sourceLabel})`
  };
}
