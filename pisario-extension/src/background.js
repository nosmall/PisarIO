/**
 * Service Worker (Manifest V3) rozšíření PísařIO:
 * - dynamická DNR pravidla pro lokální/LAN Ollamu (vázaná na chrome.runtime.id)
 * - dynamické kontextové menu a klávesová zkratka Alt+Q
 * - izolovaná síťová komunikace s AI API a správa běžících AbortControllerů
 */
import {
  LIMITS,
  READONLY_MODES,
  SHORTCUT_DOUBLE_TAP_MS,
  SHORTCUT_INDEX_STORAGE_KEY,
  STORAGE_KEY,
  UPDATE_CHECK_STORAGE_KEY,
  UPDATE_CONFIG
} from "./core/defaults.js";
import { normalizeShortcut, parseShortcut } from "./core/shortcuts.js";
import {
  buildOriginStripDnrRules,
  isRestrictedBrowserUrl,
  isUrlBlacklisted
} from "./core/domain-utils.js";
import {
  PisarClientError,
  executeWithFallback,
  fetchProfileModels,
  testProfileConnection
} from "./ai-client.js";
import {
  MENU_OPTIONS_ID,
  MENU_TPL_PREFIX,
  rebuildContextMenus
} from "./context-menus.js";
import { ensureInitialized, getOnboardingState, getSettings } from "./storage.js";
import {
  handleSyncStorageChange,
  pullSettingsFromSync
} from "./sync-manager.js";
import {
  checkForUpdates,
  dismissUpdateVersion,
  ensureUpdateAlarm,
  getUpdateState,
  setAutoUpdateCheckEnabled,
  syncUpdateActionBadge
} from "./update-checker.js";

const activeRequests = new Map();
let dnrQueue = Promise.resolve();
let shortcutIndexQueue = Promise.resolve();
let pendingNativeCommand = null;

function isOptionsUrl(url) {
  if (!url) return false;
  const optionsBase = chrome.runtime.getURL("src/options/options.html");
  return String(url).split(/[?#]/)[0] === optionsBase;
}

function isOptionsSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.url) {
    return false;
  }
  return isOptionsUrl(sender.url);
}

async function getNativeDefaultShortcut() {
  try {
    if (typeof chrome.commands?.getAll === "function") {
      const commands = await chrome.commands.getAll();
      const cmd = commands.find((entry) => entry.name === "run-default-action");
      const normalized = normalizeShortcut(cmd?.shortcut || "");
      if (normalized) return normalized;
    }
  } catch {
    // Fallback na výchozí Alt+Q
  }
  return "Alt+Q";
}

/**
 * Synchronizuje dynamická pravidla declarativeNetRequest pro odstranění hlavičky Origin
 * výhradně pro požadavky iniciované tímto rozšířením (initiatorDomains: [chrome.runtime.id]).
 */
function syncDynamicDnrRules(extraProfiles = []) {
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

function buildSanitizedShortcutIndex(settings) {
  const shortcuts = (settings.templates ?? [])
    .filter((tpl) => tpl.enabled && typeof tpl.shortcut === "string" && tpl.shortcut.trim())
    .map((tpl) => ({
      templateId: tpl.id,
      shortcut: tpl.shortcut.trim()
    }));
  return {
    shortcuts,
    domainBlacklist: Array.isArray(settings.domainBlacklist)
      ? [...settings.domainBlacklist]
      : []
  };
}

/**
 * Zapisuje sanitizovaný index klávesových zkratek a blacklistu pro content skripty.
 * Bezpečnostní invariant: NIKDY neobsahuje profily ani API klíče.
 */
function syncShortcutIndex() {
  shortcutIndexQueue = shortcutIndexQueue
    .catch(() => {})
    .then(async () => {
      const settings = await getSettings();
      const index = buildSanitizedShortcutIndex(settings);
      await chrome.storage.local.set({ [SHORTCUT_INDEX_STORAGE_KEY]: index });
    });
  return shortcutIndexQueue;
}

/**
 * Zjistí aktivní frame v panelu pro Alt+Q (podpora all_frames: true).
 */
async function resolveActiveFrameId(tabId) {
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

async function injectContentScripts(tabId, frameId) {
  const target =
    typeof frameId === "number" ? { tabId, frameIds: [frameId] } : { tabId };
  await chrome.scripting.executeScript({
    target,
    files: [
      "src/ui-overlay-styles.js",
      "src/ui-overlay.js",
      "src/dom-helpers.js",
      "src/inline-replace.js",
      "src/shortcut-listener.js",
      "src/content.js"
    ]
  });
}

async function sendMessageToFrame(tabId, frameId, message, { allowInject = true } = {}) {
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

function getAvailableTemplatesSummary(settings) {
  return settings.templates
    .filter((tpl) => tpl.enabled)
    .map((tpl) => ({
      id: tpl.id,
      title: tpl.title,
      isDefault: tpl.id === settings.defaultTemplateId
    }));
}

async function runTemplateOnTab(tab, templateId, { frameId = null, frameUrl = null } = {}) {
  if (!tab?.id || isRestrictedBrowserUrl(tab.url)) {
    return;
  }

  const settings = await getSettings();
  const targetFrameId =
    typeof frameId === "number" ? frameId : await resolveActiveFrameId(tab.id);

  // Defense-in-Depth: kontrola Blacklistu domén jak na top-level URL, tak na URL framu
  if (
    isUrlBlacklisted(tab.url, settings.domainBlacklist) ||
    (frameUrl && isUrlBlacklisted(frameUrl, settings.domainBlacklist))
  ) {
    try {
      await sendMessageToFrame(tab.id, targetFrameId, {
        type: "PISARIO_SHOW_TOAST",
        variant: "warning",
        message: "PísařIO je na této doméně zakázán (Blacklist)."
      });
    } catch {
      // Stránka nepřijímá content skripty
    }
    return;
  }

  const template =
    settings.templates.find((tpl) => tpl.id === templateId && tpl.enabled) ??
    settings.templates.find(
      (tpl) => tpl.id === settings.defaultTemplateId && tpl.enabled
    ) ??
    settings.templates.find((tpl) => tpl.enabled);

  if (!template) {
    await sendMessageToFrame(tab.id, targetFrameId, {
      type: "PISARIO_SHOW_TOAST",
      variant: "error",
      message: "Není aktivní žádná šablona PísařIO. Otevři Nastavení."
    });
    return;
  }

  const requestId = crypto.randomUUID();
  let extracted;
  try {
    extracted = await sendMessageToFrame(tab.id, targetFrameId, {
      type: "PISARIO_EXTRACT_CONTEXT",
      requestId,
      templateId: template.id,
      blacklist: settings.domainBlacklist,
      limits: {
        maxFullFieldChars: LIMITS.MAX_FULL_FIELD_CHARS,
        maxSelectionChars: LIMITS.MAX_SELECTION_CHARS
      }
    });
  } catch {
    return;
  }

  if (!extracted?.ok || !extracted.text) {
    return;
  }

  const controller = new AbortController();
  activeRequests.set(requestId, controller);

  try {
    await syncDynamicDnrRules();
    await sendMessageToFrame(
      tab.id,
      targetFrameId,
      {
        type: "PISARIO_SET_LOADING",
        requestId,
        label: `PísařIO: ${template.title}…`
      },
      { allowInject: false }
    );

    const completion = await executeWithFallback(settings, template, extracted.text, {
      signal: controller.signal
    });

    const effectiveReadonlyMode =
      !template.readonlyMode || template.readonlyMode === READONLY_MODES.INHERIT
        ? settings.readonlyResultMode
        : template.readonlyMode;

    await sendMessageToFrame(
      tab.id,
      targetFrameId,
      {
        type: "PISARIO_APPLY_RESULT",
        requestId,
        result: completion.text,
        templateId: template.id,
        templateTitle: template.title,
        profileName: completion.profileName,
        usedFallback: completion.usedFallback,
        readonlyMode: effectiveReadonlyMode,
        availableTemplates: getAvailableTemplatesSummary(settings)
      },
      { allowInject: false }
    );
  } catch (err) {
    const isCancelled =
      err instanceof PisarClientError && err.code === "USER_CANCELLED";

    try {
      await sendMessageToFrame(
        tab.id,
        targetFrameId,
        {
          type: "PISARIO_SHOW_ERROR",
          requestId,
          cancelled: isCancelled,
          message: isCancelled
            ? "Akce PísařIO byla zrušena."
            : `Chyba PísařIO: ${err instanceof Error ? err.message : "Neznámá chyba"}`
        },
        { allowInject: false }
      );
    } catch {
      // Panel mohl být mezitím zavřen
    }
  } finally {
    activeRequests.delete(requestId);
  }
}

// --- Události životního cyklu a vstupní body ---

async function initializeExtensionState() {
  await ensureInitialized();
  try {
    await pullSettingsFromSync({ force: false });
  } catch {
    // Synchronizace je volitelná; případná chyba nesmí zablokovat start rozšíření
  }
  await syncDynamicDnrRules();
  await syncShortcutIndex();
  await rebuildContextMenus();
  await ensureUpdateAlarm();
  await syncUpdateActionBadge();
}

chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    await initializeExtensionState();
    if (details?.reason === "install") {
      try {
        const onboarding = await getOnboardingState();
        if (!onboarding.completed) {
          const wizardUrl = chrome.runtime.getURL("src/options/options.html?wizard=1");
          await chrome.tabs.create({ url: wizardUrl });
        }
      } catch {
        // Otevření průvodce nesmí přerušit inicializaci Service Workeru
      }
    }
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await initializeExtensionState();
    await checkForUpdates({ force: false });
  })();
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name === UPDATE_CONFIG.ALARM_NAME) {
    void checkForUpdates({ force: false });
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync") {
    void handleSyncStorageChange(changes).catch(() => {
      // Chyba synchronizace je uložena v pisario_sync_state pro zobrazení v Nastavení
    });
    return;
  }
  if (areaName !== "local") {
    return;
  }
  if (changes[UPDATE_CHECK_STORAGE_KEY]) {
    void syncUpdateActionBadge();
  }
  if (!changes[STORAGE_KEY]) {
    return;
  }
  void syncDynamicDnrRules();
  void syncShortcutIndex();
  void rebuildContextMenus();
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_OPTIONS_ID) {
    void chrome.runtime.openOptionsPage();
    return;
  }

  const itemId = String(info.menuItemId ?? "");
  if (!itemId.startsWith(MENU_TPL_PREFIX)) {
    return;
  }

  const templateId = itemId.slice(MENU_TPL_PREFIX.length);
  void runTemplateOnTab(tab, templateId, {
    frameId: typeof info.frameId === "number" ? info.frameId : null,
    frameUrl: info.frameUrl ?? null
  });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "run-default-action") {
    return;
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab) {
    return;
  }

  const nativeShortcut = await getNativeDefaultShortcut();

  // Pokud je aktivní stránka Nastavení (options.html), přepošli stisk rekordéru zkratek (pro nahrání Alt+Q+Q)
  if (isOptionsUrl(activeTab.url)) {
    try {
      await chrome.runtime.sendMessage({
        type: "PISARIO_NATIVE_COMMAND_PRESSED",
        shortcut: nativeShortcut
      });
    } catch {
      // Stránka Nastavení nemusí mít aktivní posluchač
    }
    return;
  }

  const settings = await getSettings();
  const parsedNative = parseShortcut(nativeShortcut);
  const doubleTapCanonical = parsedNative
    ? `${parsedNative.baseCanonical}+${parsedNative.key}`
    : "Alt+Q+Q";
  const doubleTapTemplate = settings.templates.find(
    (tpl) => tpl.enabled && tpl.shortcut === doubleTapCanonical
  );

  // Žádná šablona nemá přiřazený double-tap (např. Alt+Q+Q) -> spusť výchozí okamžitě bez zpoždění
  if (!doubleTapTemplate) {
    void runTemplateOnTab(activeTab, settings.defaultTemplateId);
    return;
  }

  const now = Date.now();
  if (
    pendingNativeCommand &&
    pendingNativeCommand.tabId === activeTab.id &&
    now - pendingNativeCommand.timestamp <= SHORTCUT_DOUBLE_TAP_MS
  ) {
    clearTimeout(pendingNativeCommand.timerId);
    pendingNativeCommand = null;
    void runTemplateOnTab(activeTab, doubleTapTemplate.id);
    return;
  }

  if (pendingNativeCommand?.timerId) {
    clearTimeout(pendingNativeCommand.timerId);
  }
  const timerId = setTimeout(() => {
    pendingNativeCommand = null;
    void runTemplateOnTab(activeTab, settings.defaultTemplateId);
  }, SHORTCUT_DOUBLE_TAP_MS);

  pendingNativeCommand = {
    tabId: activeTab.id,
    timestamp: now,
    timerId
  };
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id || !message?.type) {
    return false;
  }

  if (message.type === "PISARIO_CANCEL_REQUEST") {
    const controller = activeRequests.get(message.requestId);
    if (controller) {
      controller.abort("USER_CANCELLED");
      activeRequests.delete(message.requestId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "PISARIO_TRIGGER_SHORTCUT") {
    const templateId =
      typeof message.templateId === "string" ? message.templateId.trim() : "";
    if (!templateId || !sender.tab?.id) {
      sendResponse({ ok: false, error: "Chybí platný kontext panelu nebo šablony." });
      return false;
    }
    void runTemplateOnTab(sender.tab, templateId, {
      frameId: typeof sender.frameId === "number" ? sender.frameId : null,
      frameUrl: sender.url ?? null
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "PISARIO_RERUN_POPOVER") {
    (async () => {
      const settings = await getSettings();
      const tabUrl = sender.tab?.url ?? sender.url ?? "";
      if (isUrlBlacklisted(tabUrl, settings.domainBlacklist)) {
        sendResponse({
          ok: false,
          error: "PísařIO je na této doméně zakázán (Blacklist)."
        });
        return;
      }

      const sourceText = String(message.text ?? "");
      if (!sourceText.trim()) {
        sendResponse({ ok: false, error: "Chybí zdrojový text pro zpracování." });
        return;
      }
      if (sourceText.length > LIMITS.MAX_SELECTION_CHARS) {
        sendResponse({
          ok: false,
          error: `Text překračuje limit ${LIMITS.MAX_SELECTION_CHARS} znaků.`
        });
        return;
      }

      const template = settings.templates.find(
        (tpl) => tpl.id === message.templateId && tpl.enabled
      );
      if (!template) {
        sendResponse({ ok: false, error: "Vybraná šablona není dostupná." });
        return;
      }

      const requestId =
        typeof message.requestId === "string" && message.requestId
          ? message.requestId
          : crypto.randomUUID();

      const controller = new AbortController();
      activeRequests.set(requestId, controller);

      try {
        await syncDynamicDnrRules();
        const completion = await executeWithFallback(settings, template, sourceText, {
          signal: controller.signal
        });
        sendResponse({
          ok: true,
          result: completion.text,
          templateId: template.id,
          templateTitle: template.title,
          profileName: completion.profileName,
          usedFallback: completion.usedFallback
        });
      } catch (err) {
        const cancelled =
          err instanceof PisarClientError && err.code === "USER_CANCELLED";
        sendResponse({
          ok: false,
          cancelled,
          error: err instanceof Error ? err.message : "Zpracování selhalo."
        });
      } finally {
        activeRequests.delete(requestId);
      }
    })();
    return true;
  }

  // Privilegované akce povolené VÝHRADNĚ z interní stránky Nastavení (options.html)
  if (message.type === "PISARIO_TEST_PROFILE") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      await syncDynamicDnrRules(message.profile ? [message.profile] : []);
      const result = await testProfileConnection(message.profile);
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === "PISARIO_LIST_MODELS") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, models: [], error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      await syncDynamicDnrRules(message.profile ? [message.profile] : []);
      const result = await fetchProfileModels(message.profile);
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === "PISARIO_WIZARD_SANDBOX_RUN") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      try {
        const text = String(message.text ?? "");
        if (!text.trim()) {
          sendResponse({ ok: false, error: "Zadej prosím ukázkový text k vyzkoušení." });
          return;
        }
        if (text.length > LIMITS.MAX_WIZARD_SANDBOX_CHARS) {
          sendResponse({
            ok: false,
            error: `Ukázkový text překračuje limit ${LIMITS.MAX_WIZARD_SANDBOX_CHARS} znaků.`
          });
          return;
        }

        const settings = await getSettings();
        const requestedId =
          typeof message.templateId === "string" ? message.templateId.trim() : "";
        const template =
          (requestedId ? settings.templates.find((tpl) => tpl.id === requestedId) : null) ??
          settings.templates.find((tpl) => tpl.id === settings.defaultTemplateId) ??
          settings.templates[0];

        if (!template) {
          sendResponse({ ok: false, error: "Není dostupná žádná šablona pro vyzkoušení." });
          return;
        }

        await syncDynamicDnrRules();
        const completion = await executeWithFallback(settings, template, text);
        sendResponse({
          ok: true,
          result: completion.text,
          profileName: completion.profileName,
          usedFallback: completion.usedFallback,
          latencyMs: completion.latencyMs
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Testovací zpracování selhalo."
        });
      }
    })();
    return true;
  }

  if (message.type === "PISARIO_GET_UPDATE_STATE") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      const state = await getUpdateState();
      sendResponse({ ok: true, state });
    })();
    return true;
  }

  if (message.type === "PISARIO_CHECK_UPDATES") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      const result = await checkForUpdates({ force: Boolean(message.force) });
      sendResponse(result);
    })();
    return true;
  }

  if (message.type === "PISARIO_SET_AUTO_UPDATE_CHECK") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      const state = await setAutoUpdateCheckEnabled(Boolean(message.enabled));
      sendResponse({ ok: true, state });
    })();
    return true;
  }

  if (message.type === "PISARIO_DISMISS_UPDATE") {
    if (!isOptionsSender(sender)) {
      sendResponse({ ok: false, error: "Neoprávněný původ požadavku." });
      return false;
    }
    (async () => {
      const state = await dismissUpdateVersion(message.version);
      sendResponse({ ok: true, state });
    })();
    return true;
  }

  return false;
});
