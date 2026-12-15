/**
 * Synchronizace sanitizovaných indexů (klávesové zkratky + výběrová pilulka)
 * a pomocné funkce pro komunikaci Service Workeru s content skripty ve framech.
 *
 * Bezpečnostní invariant: Do pisario_shortcuts_index ani pisario_pill_index
 * se NIKDY nezapisují profily ani API klíče.
 */
import {
  SELECTION_PILL_INDEX_STORAGE_KEY,
  SELECTION_PILL_MODES,
  SHORTCUT_INDEX_STORAGE_KEY
} from "./core/defaults.js";

const VALID_PILL_MODES = new Set(Object.values(SELECTION_PILL_MODES));

export const CONTENT_SCRIPT_FILES = Object.freeze([
  "src/ui-overlay-styles.js",
  "src/selection-pill-styles.js",
  "src/rich-format.js",
  "src/ui-overlay-interactions.js",
  "src/ui-overlay.js",
  "src/dom-helpers.js",
  "src/inline-replace.js",
  "src/shortcut-listener.js",
  "src/chrome-local-translator.js",
  "src/content.js",
  "src/selection-pill.js"
]);

let contentIndexQueue = Promise.resolve();

/**
 * Sestaví sanitizovaný index klávesových zkratek a blacklistu pro content skripty.
 * Zachovává přesnou sadu klíčů ["domainBlacklist", "shortcuts"].
 */
export function buildSanitizedShortcutIndex(settings) {
  const shortcuts = (settings?.templates ?? [])
    .filter((tpl) => tpl?.enabled && typeof tpl.shortcut === "string" && tpl.shortcut.trim())
    .map((tpl) => ({
      templateId: tpl.id,
      shortcut: tpl.shortcut.trim()
    }));
  return {
    shortcuts,
    domainBlacklist: Array.isArray(settings?.domainBlacklist)
      ? [...settings.domainBlacklist]
      : []
  };
}

/**
 * Sestaví sanitizovaný index pro plovoucí výběrovou pilulku.
 * Bezpečnostní invariant: NIKDY neobsahuje profiles ani apiKey.
 */
export function buildSanitizedPillIndex(settings, nativeDefaultShortcut = "Alt+Q") {
  const rawMode =
    typeof settings?.selectionPillMode === "string"
      ? settings.selectionPillMode.trim().toLowerCase()
      : "";
  const mode = VALID_PILL_MODES.has(rawMode) ? rawMode : SELECTION_PILL_MODES.ALL;
  const defaultTemplateId =
    typeof settings?.defaultTemplateId === "string" ? settings.defaultTemplateId : "";
  const fallbackShortcut =
    typeof nativeDefaultShortcut === "string" ? nativeDefaultShortcut.trim() : "Alt+Q";

  const activeTemplates = Array.isArray(settings?.templates)
    ? settings.templates.filter((tpl) => Boolean(tpl && tpl.enabled))
    : [];

  const templates = activeTemplates.map((tpl) => {
    const isDefault = tpl.id === defaultTemplateId;
    const ownShortcut = typeof tpl.shortcut === "string" ? tpl.shortcut.trim() : "";
    return {
      id: tpl.id,
      title: tpl.title,
      shortcut: ownShortcut || (isDefault ? fallbackShortcut : ""),
      isDefault
    };
  });

  return {
    mode,
    templates,
    domainBlacklist: Array.isArray(settings?.domainBlacklist)
      ? [...settings.domainBlacklist]
      : [],
    pillHiddenDomains: Array.isArray(settings?.pillHiddenDomains)
      ? [...settings.pillHiddenDomains]
      : []
  };
}

/**
 * Serializovaně zapisuje oba sanitizované indexy (zkratky i výběrová pilulka)
 * do chrome.storage.local pro content skripty.
 */
export function syncContentIndexes(getSettings, getNativeDefaultShortcut) {
  contentIndexQueue = contentIndexQueue
    .catch(() => {})
    .then(async () => {
      const settings = await getSettings();
      let nativeDefaultShortcut = "Alt+Q";
      if (typeof getNativeDefaultShortcut === "function") {
        try {
          const resolved = await getNativeDefaultShortcut();
          if (typeof resolved === "string" && resolved.trim()) {
            nativeDefaultShortcut = resolved.trim();
          }
        } catch {
          nativeDefaultShortcut = "Alt+Q";
        }
      }

      const shortcutIndex = buildSanitizedShortcutIndex(settings);
      const pillIndex = buildSanitizedPillIndex(settings, nativeDefaultShortcut);
      await chrome.storage.local.set({
        [SHORTCUT_INDEX_STORAGE_KEY]: shortcutIndex,
        [SELECTION_PILL_INDEX_STORAGE_KEY]: pillIndex
      });
    });
  return contentIndexQueue;
}

/**
 * Zjistí aktivní frame v panelu pro Alt+Q (podpora all_frames: true).
 */
export async function resolveActiveFrameId(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const active = document.activeElement;
        const isEditable = Boolean(
          active &&
            (active.tagName === "TEXTAREA" ||
              active.tagName === "INPUT" ||
              active.isContentEditable)
        );
        const selectionText = String(window.getSelection?.()?.toString() ?? "").trim();
        return {
          hasFocus: document.hasFocus(),
          isEditable,
          hasSelection: selectionText.length > 0
        };
      }
    });

    if (!Array.isArray(results) || results.length === 0) {
      return 0;
    }

    const focusedWithContent = results.find(
      (entry) =>
        entry.result?.hasFocus &&
        (entry.result.hasSelection || entry.result.isEditable)
    );
    if (focusedWithContent) {
      return focusedWithContent.frameId;
    }

    const focused = results.find((entry) => entry.result?.hasFocus);
    if (focused) {
      return focused.frameId;
    }

    const withSelection = results.find((entry) => entry.result?.hasSelection);
    if (withSelection) {
      return withSelection.frameId;
    }

    return 0;
  } catch {
    return 0;
  }
}

/**
 * Programově vloží content skripty do cílového panelu nebo framu při opožděném načtení.
 */
export async function injectContentScripts(tabId, frameId) {
  const target =
    typeof frameId === "number" ? { tabId, frameIds: [frameId] } : { tabId };
  await chrome.scripting.executeScript({
    target,
    files: [...CONTENT_SCRIPT_FILES]
  });
}

/**
 * Odešle zprávu cílovému framu; pokud content skript ještě neběží, zkusí jej doinjikovat.
 */
export async function sendMessageToFrame(tabId, frameId, message, { allowInject = true } = {}) {
  const options = typeof frameId === "number" ? { frameId } : undefined;
  try {
    return await chrome.tabs.sendMessage(tabId, message, options);
  } catch (err) {
    const errMsg = String(err?.message ?? "");
    if (allowInject && errMsg.includes("Receiving end does not exist")) {
      await injectContentScripts(tabId, frameId);
      return chrome.tabs.sendMessage(tabId, message, options);
    }
    throw err;
  }
}
