/**
 * Guardy a pomocné funkce routeru zpráv Service Workeru PísařIO:
 * - validace odesílatele (content script vs. interní stránka Nastavení)
 * - garantovaná odpověď u async handlerů (respondAsync) a fire-and-forget bez unhandled rejection
 * - registr běžících požadavků klíčovaný přes tab/frame odesílatele (nelze rušit cizí požadavky)
 */
import { isRestrictedBrowserUrl, isUrlBlacklisted } from "./core/domain-utils.js";

/** Maximální délka klientského requestId (Čtecí bublina generuje vlastní ID pro re-run). */
export const MAX_REQUEST_ID_CHARS = 128;

export const MSG_RESTRICTED_PAGE = "Na této systémové stránce PísařIO nemůže pracovat.";
export const MSG_BLACKLISTED = "PísařIO je na této doméně zakázán (Blacklist).";
export const MSG_UNAUTHORIZED = "Neoprávněný původ požadavku.";

/** Rámy bez vlastního originu (dědí kontext rodiče), nejsou samy o sobě systémovou stránkou. */
const INHERITING_FRAME_URL_RE = /^about:(blank|srcdoc)(?:[?#]|$)/i;

export function isTrustedExtensionSender(sender) {
  return Boolean(sender) && sender.id === chrome.runtime.id;
}

/** Zpráva z content scriptu: vlastní rozšíření a platný tab odesílatele. */
export function isContentSender(sender) {
  return isTrustedExtensionSender(sender) && Number.isInteger(sender.tab?.id);
}

export function isOptionsUrl(url) {
  if (!url) return false;
  const optionsBase = chrome.runtime.getURL("src/options/options.html");
  return String(url).split(/[?#]/)[0] === optionsBase;
}

export function isOptionsSender(sender) {
  if (!isTrustedExtensionSender(sender) || !sender.url) {
    return false;
  }
  return isOptionsUrl(sender.url);
}

export function errorMessage(err, fallback) {
  return err instanceof Error && err.message ? err.message : fallback;
}

function safeSend(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch {
    // Kanál zprávy mohl být mezitím uzavřen (zavřený tab / rám)
  }
}

/**
 * Garantuje odpověď i při výjimce (synchronní i asynchronní) a vrací true pro async kanál.
 * Task vrací objekt odpovědi; výjimka se převede na { ok: false, error }.
 */
export function respondAsync(sendResponse, task, fallbackError = "Zpracování selhalo.") {
  Promise.resolve()
    .then(task)
    .then(
      (res) => safeSend(sendResponse, res),
      (err) => safeSend(sendResponse, { ok: false, error: errorMessage(err, fallbackError) })
    );
  return true;
}

/** Fire-and-forget bez unhandled rejection (přijímá promise i funkci vracející promise). */
export function safeVoid(promiseOrFn) {
  try {
    const value = typeof promiseOrFn === "function" ? promiseOrFn() : promiseOrFn;
    void Promise.resolve(value).catch(() => {});
  } catch {
    // Synchronní výjimka listeneru nesmí shodit Service Worker
  }
}

/** Klíč požadavku vázaný na tab/frame odesílatele. */
export const requestKey = (tabId, frameId, requestId) => `${tabId}:${frameId ?? 0}:${requestId}`;

/**
 * Validuje klientské requestId. Vrací string, null (chybí => vygenerovat v SW) nebo false (neplatné).
 */
export function normalizeClientRequestId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !value || value.length > MAX_REQUEST_ID_CHARS) return false;
  return value;
}

/**
 * Registr běžících AbortControllerů. Kolize klíče nejprve abortne starý požadavek;
 * release odstraní záznam jen tehdy, pokud stále patří danému controlleru.
 */
export function createRequestRegistry() {
  const active = new Map();
  return {
    register(key, controller) {
      const previous = active.get(key);
      if (previous && previous !== controller) previous.abort("USER_CANCELLED");
      active.set(key, controller);
    },
    release(key, controller) {
      if (active.get(key) === controller) active.delete(key);
    },
    cancel(key) {
      const controller = active.get(key);
      if (!controller) return false;
      controller.abort("USER_CANCELLED");
      active.delete(key);
      return true;
    },
    get size() {
      return active.size;
    }
  };
}

/**
 * Kontrola URL tabu i rámu: systémové stránky a Blacklist domén.
 * Vrací chybovou hlášku nebo null, pokud je akce povolena.
 */
export function getUrlRejection({ tabUrl = "", frameUrl = "" } = {}, blacklist = []) {
  const top = String(tabUrl || frameUrl || "");
  const frame = String(frameUrl || "");
  if (isRestrictedBrowserUrl(top)) return MSG_RESTRICTED_PAGE;
  if (frame && !INHERITING_FRAME_URL_RE.test(frame) && isRestrictedBrowserUrl(frame)) {
    return MSG_RESTRICTED_PAGE;
  }
  if (
    (tabUrl && isUrlBlacklisted(tabUrl, blacklist)) ||
    (frame && isUrlBlacklisted(frame, blacklist))
  ) {
    return MSG_BLACKLISTED;
  }
  return null;
}

/** Požadovaná šablona, jinak výchozí, jinak první aktivní (shodně s během ze zkratky/menu). */
export function resolveRunnableTemplate(settings, templateId) {
  const templates = Array.isArray(settings?.templates) ? settings.templates : [];
  return (
    templates.find((tpl) => tpl.id === templateId && tpl.enabled) ??
    templates.find((tpl) => tpl.id === settings.defaultTemplateId && tpl.enabled) ??
    templates.find((tpl) => tpl.enabled) ??
    null
  );
}
