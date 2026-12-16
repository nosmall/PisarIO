/**
 * Synchronizace pravidel declarativeNetRequest Service Workeru PísařIO.
 * Odstraňuje hlavičku Origin výhradně pro požadavky iniciované tímto rozšířením
 * (initiatorDomains: [chrome.runtime.id]) směrem k lokálním/LAN AI serverům (Ollama).
 */
import { buildOriginStripDnrRules } from "./core/domain-utils.js";
import { getSettings } from "./storage.js";

let dnrQueue = Promise.resolve();

/**
 * Serializuje aktualizace dynamických pravidel (fronta zabraňuje souběhu remove/add).
 * @param {Array<object>} extraProfiles neuložené profily (např. test spojení z Nastavení)
 */
export function syncDynamicDnrRules(extraProfiles = []) {
  dnrQueue = dnrQueue
    .catch(() => {})
    .then(async () => {
      const settings = await getSettings();
      const mergedProfiles = [...settings.profiles, ...extraProfiles];
      const nextRules = buildOriginStripDnrRules(mergedProfiles, chrome.runtime.id);
      const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
      const removeRuleIds = existingRules.map((rule) => rule.id);

      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds,
        addRules: nextRules
      });
    });
  return dnrQueue;
}
