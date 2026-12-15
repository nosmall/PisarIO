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
  STORAGE_KEY
} from "./core/defaults.js";
import { normalizeShortcut, parseShortcut } from "./core/shortcuts.js";
import {
  buildOriginStripDnrRules,
  isRestrictedBrowserUrl,
  isUrlBlacklisted,
  normalizeDomainPattern
} from "./core/domain-utils.js";
import { PisarClientError, fetchProfileModels, testProfileConnection } from "./ai-client.js";
import { isTranslateTemplate } from "./core/translator.js";
import { executeTemplateAction } from "./translator-client.js";
import { MENU_OPTIONS_ID, MENU_TPL_PREFIX, rebuildContextMenus } from "./context-menus.js";
import { ensureInitialized, getOnboardingState, getSettings, saveSettings } from "./storage.js";
import { recordCompletionUsage, recordFailureUsage, recordUsageEvent } from "./usage-storage.js";
import { buildOverlayUsageSummary } from "./overlay-usage.js";
import { handleSyncStorageChange, pullSettingsFromSync, pushSettingsToSync } from "./sync-manager.js";
import { resolveActiveFrameId, sendMessageToFrame, syncContentIndexes } from "./background-content-sync.js";

const activeRequests = new Map();
let dnrQueue = Promise.resolve();
let pendingNativeCommand = null;

function logCompletionUsage(completion, template) {
  void recordCompletionUsage(completion, template).catch(() => {});
}

function logFailureUsage(err, template) {
  if (err instanceof PisarClientError) {
    void recordFailureUsage(err, template).catch(() => {});
  }
}

function createFrameChromeLocalRunner(tabId, frameId) {
  return async ({ text, sourceLang, targetLang, timeoutMs, signal } = {}) => {
    if (signal?.aborted) return { ok: false, unavailable: false, code: "USER_CANCELLED" };
    let onAbort = null;
    try {
      const msgPromise = sendMessageToFrame(
        tabId,
        frameId,
        { type: "PISARIO_CHROME_LOCAL_TRANSLATE", text, sourceLang, targetLang, timeoutMs },
        { allowInject: false }
      ).catch(() => null);
      const res = signal
        ? await Promise.race([
            msgPromise,
            new Promise((resolve) => {
              onAbort = () => resolve({ ok: false, unavailable: false, code: "USER_CANCELLED" });
              signal.addEventListener("abort", onAbort, { once: true });
            })
          ])
        : await msgPromise;
      if (res && typeof res === "object" && (res.ok === false || typeof res.text === "string")) {
        return res;
      }
    } catch {
      // Rám neodpovídá nebo nepodporuje lokální překladač Chromu
    } finally {
      if (onAbort && signal) signal.removeEventListener("abort", onAbort);
    }
    return {
      ok: false,
      unavailable: true,
      code: "CHROME_TRANSLATOR_UNAVAILABLE",
      error: "Lokální překladač Chromu není v tomto rámu dostupný."
    };
  };
}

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
  const effectiveUrl = tab?.url || frameUrl || "";
  if (!tab?.id || isRestrictedBrowserUrl(effectiveUrl)) {
    return;
  }

  const settings = await getSettings();
  let targetFrameId =
    typeof frameId === "number" ? frameId : await resolveActiveFrameId(tab.id);

  // Defense-in-Depth: kontrola Blacklistu domén jak na top-level URL, tak na URL framu
  if (
    (tab.url && isUrlBlacklisted(tab.url, settings.domainBlacklist)) ||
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
  const extractPayload = {
    type: "PISARIO_EXTRACT_CONTEXT",
    requestId,
    templateId: template.id,
    blacklist: settings.domainBlacklist,
    limits: {
      maxFullFieldChars: LIMITS.MAX_FULL_FIELD_CHARS,
      maxSelectionChars: LIMITS.MAX_SELECTION_CHARS
    }
  };
  try {
    extracted = await sendMessageToFrame(tab.id, targetFrameId, extractPayload);
  } catch {
    if (targetFrameId !== 0) {
      try {
        targetFrameId = 0;
        extracted = await sendMessageToFrame(tab.id, 0, extractPayload);
      } catch {
        return;
      }
    } else {
      return;
    }
  }

  if (!extracted?.ok || !extracted.text) {
    return;
  }

  const controller = new AbortController();
  activeRequests.set(requestId, controller);

  try {
    if (!isTranslateTemplate(template)) await syncDynamicDnrRules();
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

    const completion = await executeTemplateAction(settings, template, extracted.text, {
      signal: controller.signal,
      tryChromeLocal: createFrameChromeLocalRunner(tab.id, targetFrameId)
    });
    logCompletionUsage(completion, template);
    const usageSummary = await buildOverlayUsageSummary(settings, completion);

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
        outputFormat: completion.outputFormat,
        templateId: template.id,
        templateTitle: template.title,
        profileName: completion.profileName,
        usedFallback: completion.usedFallback,
        googleTranslateUrl: completion.googleTranslateUrl || "",
        usageSummary,
        readonlyMode: effectiveReadonlyMode,
        availableTemplates: getAvailableTemplatesSummary(settings)
      },
      { allowInject: false }
    );
  } catch (err) {
    const isCancelled =
      err instanceof PisarClientError && err.code === "USER_CANCELLED";
    if (!isCancelled) {
      logFailureUsage(err, template);
    }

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
  await syncContentIndexes(getSettings, getNativeDefaultShortcut);
  await rebuildContextMenus();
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
  void initializeExtensionState();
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
  if (!changes[STORAGE_KEY]) {
    return;
  }
  void syncDynamicDnrRules();
  void syncContentIndexes(getSettings, getNativeDefaultShortcut);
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

  if (message.type === "PISARIO_OPEN_OPTIONS") {
    void chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "PISARIO_MUTE_PILL_DOMAIN") {
    const sourceUrl = String(sender.url || sender.tab?.url || "").trim();
    if (!sourceUrl || isRestrictedBrowserUrl(sourceUrl)) {
      sendResponse({
        ok: false,
        error: "Na této stránce nelze doménu pro plovoucí ikonu skrýt."
      });
      return false;
    }

    const domain = normalizeDomainPattern(sourceUrl);
    if (!domain) {
      sendResponse({
        ok: false,
        error: "Nepodařilo se určit platnou doménu aktuální stránky."
      });
      return false;
    }

    (async () => {
      try {
        const settings = await getSettings();
        const currentHidden = Array.isArray(settings.pillHiddenDomains)
          ? settings.pillHiddenDomains
          : [];
        const nextHidden = currentHidden.includes(domain)
          ? currentHidden
          : [...currentHidden, domain];
        const saved = await saveSettings({
          ...settings,
          pillHiddenDomains: nextHidden
        });
        await syncContentIndexes(getSettings, getNativeDefaultShortcut);
        void pushSettingsToSync(saved, { force: false }).catch(() => {});
        sendResponse({ ok: true, domain });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Nepodařilo se uložit skrytou doménu."
        });
      }
    })();
    return true;
  }

  if (message.type === "PISARIO_TRIGGER_SHORTCUT") {
    const templateId =
      typeof message.templateId === "string" ? message.templateId.trim() : "";
    if (!templateId) {
      sendResponse({ ok: false, error: "Chybí platná šablona akce." });
      return false;
    }

    const handleTrigger = (tab) => {
      if (!tab?.id) {
        sendResponse({ ok: false, error: "Chybí platný kontext aktivního panelu." });
        return;
      }
      const effectiveUrl = tab.url || sender.url || "";
      if (isRestrictedBrowserUrl(effectiveUrl)) {
        sendResponse({ ok: false, error: "Na této systémové stránce PísařIO nemůže pracovat." });
        return;
      }
      void runTemplateOnTab(tab, templateId, {
        frameId: typeof sender.frameId === "number" ? sender.frameId : null,
        frameUrl: sender.url ?? null
      });
      sendResponse({ ok: true });
    };

    if (sender.tab?.id) {
      handleTrigger(sender.tab);
      return false;
    }

    (async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        handleTrigger(activeTab ?? null);
      } catch {
        sendResponse({ ok: false, error: "Nepodařilo se zjistit aktivní panel prohlížeče." });
      }
    })();
    return true;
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
        if (!isTranslateTemplate(template)) await syncDynamicDnrRules();
        const frameId = typeof sender.frameId === "number" ? sender.frameId : 0;
        const completion = await executeTemplateAction(settings, template, sourceText, {
          signal: controller.signal,
          tryChromeLocal: sender.tab?.id
            ? createFrameChromeLocalRunner(sender.tab.id, frameId)
            : null
        });
        logCompletionUsage(completion, template);
        const usageSummary = await buildOverlayUsageSummary(settings, completion);
        sendResponse({
          ok: true,
          result: completion.text,
          outputFormat: completion.outputFormat,
          templateId: template.id,
          templateTitle: template.title,
          profileName: completion.profileName,
          usedFallback: completion.usedFallback,
          googleTranslateUrl: completion.googleTranslateUrl || "",
          usageSummary
        });
      } catch (err) {
        const cancelled =
          err instanceof PisarClientError && err.code === "USER_CANCELLED";
        if (!cancelled) {
          logFailureUsage(err, template);
        }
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
      if (result.ok) {
        void recordUsageEvent({
          profileId: message.profile?.id || "unsaved-profile",
          profileName: message.profile?.name || "Testovaný profil",
          model: result.model || message.profile?.model || "neznámý-model",
          providerKind: result.providerKind,
          templateId: "__connection_test__",
          templateTitle: "Test spojení",
          status: "ok",
          usedFallback: false,
          usage: result.usage ?? null,
          latencyMs: result.latencyMs ?? 0
        }).catch(() => {});
      }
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
      let template = null;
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
        template =
          (requestedId ? settings.templates.find((tpl) => tpl.id === requestedId) : null) ??
          settings.templates.find((tpl) => tpl.id === settings.defaultTemplateId) ??
          settings.templates[0];

        if (!template) {
          sendResponse({ ok: false, error: "Není dostupná žádná šablona pro vyzkoušení." });
          return;
        }

        if (!isTranslateTemplate(template)) await syncDynamicDnrRules();
        const hasLocal =
          message.chromeLocalResult && typeof message.chromeLocalResult === "object";
        const completion = await executeTemplateAction(settings, template, text, {
          tryChromeLocal: hasLocal ? async () => message.chromeLocalResult : null
        });
        logCompletionUsage(completion, template);
        sendResponse({
          ok: true,
          result: completion.text,
          outputFormat: completion.outputFormat,
          profileName: completion.profileName,
          usedFallback: completion.usedFallback,
          googleTranslateUrl: completion.googleTranslateUrl || "",
          latencyMs: completion.latencyMs
        });
      } catch (err) {
        logFailureUsage(err, template);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Testovací zpracování selhalo."
        });
      }
    })();
    return true;
  }

  return false;
});
