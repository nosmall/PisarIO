/**
 * Synchronizace session pravidel declarativeNetRequest Service Workeru PísařIO.
 * Odstraňuje hlavičku Origin výhradně pro požadavky iniciované tímto rozšířením
 * (initiatorDomains: [chrome.runtime.id]) směrem k lokálním/LAN AI serverům (Ollama).
 */
import { buildOriginStripDnrRules } from "./core/domain-utils.js";
import { getSettings } from "./storage.js";

let dnrQueue = Promise.resolve();
let syncedThisLifetime = false;
let inflightEnsure = null;

/**
 * Serializuje aktualizace session pravidel (fronta zabraňuje souběhu remove/add).
 * Uložené profily filtruje na povolené (p.enabled); výchozí loopback filtry zůstávají vždy.
 * Příznak syncedThisLifetime se nastaví výhradně při čisté synchronizaci bez extraProfiles.
 * @param {Array<object>} extraProfiles neuložené profily (např. test spojení / výpis modelů z Nastavení)
 */
export function syncDnrRules(extraProfiles = []) {
  const extras = Array.isArray(extraProfiles) ? extraProfiles.filter(Boolean) : [];
  const next = dnrQueue
    .catch(() => {})
    .then(async () => {
      try {
        const settings = await getSettings();
        const enabledProfiles = (settings.profiles || []).filter((profile) => profile?.enabled);
        const mergedProfiles = [...enabledProfiles, ...extras];
        const nextRules = buildOriginStripDnrRules(mergedProfiles, chrome.runtime.id);
        const existingRules = await chrome.declarativeNetRequest.getSessionRules();
        const removeRuleIds = existingRules.map((rule) => rule.id);

        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds,
          addRules: nextRules
        });
        if (extras.length === 0) {
          syncedThisLifetime = true;
        }
      } catch (err) {
        if (extras.length === 0) {
          syncedThisLifetime = false;
        }
        throw err;
      }
    });
  dnrQueue = next;
  return next;
}

/**
 * Zajistí synchronizaci session pravidel nejvýše jednou za životnost Service Workeru.
 * Souběžná volání před dokončením první synchronizace sdílejí stejný běh.
 */
export async function ensureDnrSynced() {
  if (syncedThisLifetime) {
    return;
  }
  if (!inflightEnsure) {
    inflightEnsure = syncDnrRules().finally(() => {
      inflightEnsure = null;
    });
  }
  await inflightEnsure;
}

/**
 * Jednorázově vyčistí stará dynamická DNR pravidla z verzí před v1.12.2 (přechod na session rules).
 */
export async function purgeLegacyDynamicRules() {
  if (
    typeof chrome.declarativeNetRequest?.getDynamicRules !== "function" ||
    typeof chrome.declarativeNetRequest?.updateDynamicRules !== "function"
  ) {
    return 0;
  }
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  if (!Array.isArray(existingRules) || existingRules.length === 0) {
    return 0;
  }
  const removeRuleIds = existingRules.map((rule) => rule.id);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
  return removeRuleIds.length;
}
