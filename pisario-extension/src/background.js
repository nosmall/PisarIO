/**
 * Service Worker (Manifest V3) rozšíření PísařIO:
 * - dynamická DNR pravidla pro lokální/LAN Ollamu (vázaná na chrome.runtime.id, viz background-dnr.js)
 * - dynamické kontextové menu a klávesová zkratka Alt+Q
 * - izolovaná síťová komunikace s AI API a správa běžících AbortControllerů
 * - router zpráv s validací odesílatele (viz background-guards.js)
 */
import { LIMITS, READONLY_MODES, SHORTCUT_DOUBLE_TAP_MS, STORAGE_KEY } from "./core/defaults.js";
import { normalizeShortcut, parseShortcut } from "./core/shortcuts.js";
import { isRestrictedBrowserUrl, isUrlBlacklisted, normalizeDomainPattern } from "./core/domain-utils.js";
import { PisarClientError, fetchProfileModels, testProfileConnection } from "./ai-client.js";
import { isTranslateTemplate } from "./core/translator.js";
import { executeTemplateAction } from "./translator-client.js";
import { MENU_OPTIONS_ID, MENU_TPL_PREFIX, rebuildContextMenus } from "./context-menus.js";
import { ensureInitialized, getOnboardingState, getSettings, saveSettings } from "./storage.js";
import { recordCompletionUsage, recordFailureUsage, recordUsageEvent } from "./usage-storage.js";
import { buildOverlayUsageSummary } from "./overlay-usage.js";
import { handleSyncStorageChange, pullSettingsFromSync, pushSettingsToSync } from "./sync-manager.js";
import { resolveActiveFrameId, sendMessageToFrame, syncContentIndexes } from "./background-content-sync.js";
import { syncDynamicDnrRules } from "./background-dnr.js";
import {
  MSG_BLACKLISTED,
  MSG_UNAUTHORIZED,
  createRequestRegistry,
  errorMessage,
  getUrlRejection,
  isContentSender,
  isOptionsSender,
  isOptionsUrl,
  isTrustedExtensionSender,
  normalizeClientRequestId,
  requestKey,
  resolveRunnableTemplate,
  respondAsync,
  safeVoid
} from "./background-guards.js";

const MSG_NO_ACTIVE_TEMPLATE = "Není aktivní žádná šablona PísařIO. Otevři Nastavení.";

const activeRequests = createRequestRegistry();
let pendingNativeCommand = null;

function logCompletionUsage(completion, template) {
  void recordCompletionUsage(completion, template).catch(() => {});
}

function logFailureUsage(err, template) {
  if (err instanceof PisarClientError) {
    void recordFailureUsage(err, template).catch(() => {});
  }
}

async function showFrameToast(tabId, frameId, variant, message) {
  try {
    await sendMessageToFrame(tabId, frameId, { type: "PISARIO_SHOW_TOAST", variant, message });
  } catch {
    // Stránka nepřijímá content skripty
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

function getAvailableTemplatesSummary(settings) {
  return settings.templates
    .filter((tpl) => tpl.enabled)
    .map((tpl) => ({
      id: tpl.id,
      title: tpl.title,
      isDefault: tpl.id === settings.defaultTemplateId
    }));
}

/**
 * Spustí šablonu nad aktivním polem v tabu/framu.
 * @param {object} [opts.settings] už načtená nastavení (bez dvojího čtení storage)
 */
async function runTemplateOnTab(tab, templateId, { frameId = null, frameUrl = null, settings = null } = {}) {
  const effectiveUrl = tab?.url || frameUrl || "";
  if (!tab?.id || isRestrictedBrowserUrl(effectiveUrl)) {
    return;
  }

  const activeSettings = settings ?? (await getSettings());
  let targetFrameId =
    typeof frameId === "number" ? frameId : await resolveActiveFrameId(tab.id);

  // Defense-in-Depth: kontrola Blacklistu domén jak na top-level URL, tak na URL framu
  if (
    (tab.url && isUrlBlacklisted(tab.url, activeSettings.domainBlacklist)) ||
    (frameUrl && isUrlBlacklisted(frameUrl, activeSettings.domainBlacklist))
  ) {
    await showFrameToast(tab.id, targetFrameId, "warning", MSG_BLACKLISTED);
    return;
  }

  const template = resolveRunnableTemplate(activeSettings, templateId);
  if (!template) {
    await showFrameToast(tab.id, targetFrameId, "error", MSG_NO_ACTIVE_TEMPLATE);
    return;
  }

  const requestId = crypto.randomUUID();
  let extracted;
  const extractPayload = {
    type: "PISARIO_EXTRACT_CONTEXT",
    requestId,
    templateId: template.id,
    blacklist: activeSettings.domainBlacklist,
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
  const key = requestKey(tab.id, targetFrameId, requestId);
  activeRequests.register(key, controller);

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

    const completion = await executeTemplateAction(activeSettings, template, extracted.text, {
      signal: controller.signal,
      tryChromeLocal: createFrameChromeLocalRunner(tab.id, targetFrameId)
    });
    logCompletionUsage(completion, template);
    const usageSummary = await buildOverlayUsageSummary(activeSettings, completion);

    const effectiveReadonlyMode =
      !template.readonlyMode || template.readonlyMode === READONLY_MODES.INHERIT
        ? activeSettings.readonlyResultMode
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
        availableTemplates: getAvailableTemplatesSummary(activeSettings)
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
            : `Chyba PísařIO: ${errorMessage(err, "Neznámá chyba")}`
        },
        { allowInject: false }
      );
    } catch {
      // Panel mohl být mezitím zavřen
    }
  } finally {
    activeRequests.release(key, controller);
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
  // Každý krok je nezávislý: selhání jednoho nesmí zablokovat ostatní
  await syncDynamicDnrRules().catch(() => {});
  await syncContentIndexes(getSettings, getNativeDefaultShortcut).catch(() => {});
  await rebuildContextMenus().catch(() => {});
}

chrome.runtime.onInstalled.addListener((details) => {
  safeVoid(async () => {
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
  });
});

chrome.runtime.onStartup.addListener(() => {
  safeVoid(initializeExtensionState);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync") {
    // Chyba synchronizace je uložena v pisario_sync_state pro zobrazení v Nastavení
    safeVoid(() => handleSyncStorageChange(changes));
    return;
  }
  if (areaName !== "local" || !changes?.[STORAGE_KEY]) {
    return;
  }
  safeVoid(() => syncDynamicDnrRules());
  safeVoid(() => syncContentIndexes(getSettings, getNativeDefaultShortcut));
  safeVoid(rebuildContextMenus);
});

chrome.action.onClicked.addListener(() => {
  safeVoid(() => chrome.runtime.openOptionsPage());
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info?.menuItemId === MENU_OPTIONS_ID) {
    safeVoid(() => chrome.runtime.openOptionsPage());
    return;
  }

  const itemId = String(info?.menuItemId ?? "");
  if (!itemId.startsWith(MENU_TPL_PREFIX)) {
    return;
  }

  const templateId = itemId.slice(MENU_TPL_PREFIX.length);
  safeVoid(() =>
    runTemplateOnTab(tab, templateId, {
      frameId: typeof info.frameId === "number" ? info.frameId : null,
      frameUrl: info.frameUrl ?? null
    })
  );
});

async function handleNativeCommand(command) {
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
    safeVoid(runTemplateOnTab(activeTab, settings.defaultTemplateId, { settings }));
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
    safeVoid(runTemplateOnTab(activeTab, doubleTapTemplate.id, { settings }));
    return;
  }

  if (pendingNativeCommand?.timerId) {
    clearTimeout(pendingNativeCommand.timerId);
  }
  const timerId = setTimeout(() => {
    pendingNativeCommand = null;
    safeVoid(() => runTemplateOnTab(activeTab, settings.defaultTemplateId, { settings }));
  }, SHORTCUT_DOUBLE_TAP_MS);

  pendingNativeCommand = {
    tabId: activeTab.id,
    timestamp: now,
    timerId
  };
}

// Vrací promise (Chrome návratovou hodnotu ignoruje), výjimky jsou vždy zachyceny
chrome.commands.onCommand.addListener((command) => handleNativeCommand(command).catch(() => {}));

// --- Handlery zpráv z content scriptu (vyžadují isContentSender) ---

async function handleMutePillDomain(sender) {
  const sourceUrl = String(sender.url || sender.tab?.url || "").trim();
  if (!sourceUrl || isRestrictedBrowserUrl(sourceUrl)) {
    return { ok: false, error: "Na této stránce nelze doménu pro plovoucí ikonu skrýt." };
  }
  const domain = normalizeDomainPattern(sourceUrl);
  if (!domain) {
    return { ok: false, error: "Nepodařilo se určit platnou doménu aktuální stránky." };
  }

  const settings = await getSettings();
  const currentHidden = Array.isArray(settings.pillHiddenDomains) ? settings.pillHiddenDomains : [];
  const nextHidden = currentHidden.includes(domain) ? currentHidden : [...currentHidden, domain];
  const saved = await saveSettings({ ...settings, pillHiddenDomains: nextHidden });
  await syncContentIndexes(getSettings, getNativeDefaultShortcut);
  safeVoid(() => pushSettingsToSync(saved, { force: false }));
  return { ok: true, domain };
}

/**
 * Validuje spuštění šablony ze zkratky/pilulky (systémová stránka, Blacklist tabu i framu,
 * dostupná šablona) a teprve pak spustí akci s už načtenými nastaveními.
 */
async function handleTriggerShortcut(templateId, sender, fromContent) {
  let tab = fromContent ? sender.tab : null;
  if (!fromContent) {
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {
      return { ok: false, error: "Nepodařilo se zjistit aktivní panel prohlížeče." };
    }
  }
  if (!tab?.id) {
    return { ok: false, error: "Chybí platný kontext aktivního panelu." };
  }

  const frameId = fromContent && typeof sender.frameId === "number" ? sender.frameId : null;
  const frameUrl = fromContent ? sender.url ?? null : null;
  const settings = await getSettings();

  const rejection = getUrlRejection({ tabUrl: tab.url, frameUrl }, settings.domainBlacklist);
  if (rejection) {
    if (rejection === MSG_BLACKLISTED) {
      await showFrameToast(tab.id, frameId ?? 0, "warning", MSG_BLACKLISTED);
    }
    return { ok: false, error: rejection };
  }
  if (!resolveRunnableTemplate(settings, templateId)) {
    await showFrameToast(tab.id, frameId ?? 0, "error", MSG_NO_ACTIVE_TEMPLATE);
    return { ok: false, error: MSG_NO_ACTIVE_TEMPLATE };
  }

  safeVoid(runTemplateOnTab(tab, templateId, { frameId, frameUrl, settings }));
  return { ok: true };
}

async function handleRerunPopover(message, sender, requestId) {
  const settings = await getSettings();
  const rejection = getUrlRejection(
    { tabUrl: sender.tab?.url ?? "", frameUrl: sender.url ?? "" },
    settings.domainBlacklist
  );
  if (rejection) {
    return { ok: false, error: rejection };
  }

  const sourceText = String(message.text ?? "");
  if (!sourceText.trim()) {
    return { ok: false, error: "Chybí zdrojový text pro zpracování." };
  }
  if (sourceText.length > LIMITS.MAX_SELECTION_CHARS) {
    return { ok: false, error: `Text překračuje limit ${LIMITS.MAX_SELECTION_CHARS} znaků.` };
  }

  const template = settings.templates.find(
    (tpl) => tpl.id === message.templateId && tpl.enabled
  );
  if (!template) {
    return { ok: false, error: "Vybraná šablona není dostupná." };
  }

  const frameId = typeof sender.frameId === "number" ? sender.frameId : 0;
  const key = requestKey(sender.tab.id, frameId, requestId);
  const controller = new AbortController();
  activeRequests.register(key, controller);

  try {
    if (!isTranslateTemplate(template)) await syncDynamicDnrRules();
    const completion = await executeTemplateAction(settings, template, sourceText, {
      signal: controller.signal,
      tryChromeLocal: createFrameChromeLocalRunner(sender.tab.id, frameId)
    });
    logCompletionUsage(completion, template);
    const usageSummary = await buildOverlayUsageSummary(settings, completion);
    return {
      ok: true,
      result: completion.text,
      outputFormat: completion.outputFormat,
      templateId: template.id,
      templateTitle: template.title,
      profileName: completion.profileName,
      usedFallback: completion.usedFallback,
      googleTranslateUrl: completion.googleTranslateUrl || "",
      usageSummary
    };
  } catch (err) {
    const cancelled = err instanceof PisarClientError && err.code === "USER_CANCELLED";
    if (!cancelled) {
      logFailureUsage(err, template);
    }
    return { ok: false, cancelled, error: errorMessage(err, "Zpracování selhalo.") };
  } finally {
    activeRequests.release(key, controller);
  }
}

// --- Privilegované handlery VÝHRADNĚ pro interní stránku Nastavení (isOptionsSender) ---

async function handleTestProfile(profile) {
  await syncDynamicDnrRules(profile ? [profile] : []);
  const result = await testProfileConnection(profile);
  if (result?.ok) {
    void recordUsageEvent({
      profileId: profile?.id || "unsaved-profile",
      profileName: profile?.name || "Testovaný profil",
      model: result.model || profile?.model || "neznámý-model",
      providerKind: result.providerKind,
      templateId: "__connection_test__",
      templateTitle: "Test spojení",
      status: "ok",
      usedFallback: false,
      usage: result.usage ?? null,
      latencyMs: result.latencyMs ?? 0
    }).catch(() => {});
  }
  return result;
}

async function handleListModels(profile) {
  try {
    await syncDynamicDnrRules(profile ? [profile] : []);
    return await fetchProfileModels(profile);
  } catch (err) {
    return { ok: false, models: [], error: errorMessage(err, "Nepodařilo se načíst seznam modelů.") };
  }
}

async function handleWizardSandboxRun(message) {
  let template = null;
  try {
    const text = String(message.text ?? "");
    if (!text.trim()) {
      return { ok: false, error: "Zadej prosím ukázkový text k vyzkoušení." };
    }
    if (text.length > LIMITS.MAX_WIZARD_SANDBOX_CHARS) {
      return {
        ok: false,
        error: `Ukázkový text překračuje limit ${LIMITS.MAX_WIZARD_SANDBOX_CHARS} znaků.`
      };
    }

    const settings = await getSettings();
    const requestedId =
      typeof message.templateId === "string" ? message.templateId.trim() : "";
    template =
      (requestedId ? settings.templates.find((tpl) => tpl.id === requestedId) : null) ??
      settings.templates.find((tpl) => tpl.id === settings.defaultTemplateId) ??
      settings.templates[0];

    if (!template) {
      return { ok: false, error: "Není dostupná žádná šablona pro vyzkoušení." };
    }

    if (!isTranslateTemplate(template)) await syncDynamicDnrRules();
    const hasLocal =
      message.chromeLocalResult && typeof message.chromeLocalResult === "object";
    const completion = await executeTemplateAction(settings, template, text, {
      tryChromeLocal: hasLocal ? async () => message.chromeLocalResult : null
    });
    logCompletionUsage(completion, template);
    return {
      ok: true,
      result: completion.text,
      outputFormat: completion.outputFormat,
      profileName: completion.profileName,
      usedFallback: completion.usedFallback,
      googleTranslateUrl: completion.googleTranslateUrl || "",
      latencyMs: completion.latencyMs
    };
  } catch (err) {
    logFailureUsage(err, template);
    return { ok: false, error: errorMessage(err, "Testovací zpracování selhalo.") };
  }
}

// --- Router zpráv ---

const CONTENT_ONLY_TYPES = new Set([
  "PISARIO_CANCEL_REQUEST",
  "PISARIO_MUTE_PILL_DOMAIN",
  "PISARIO_RERUN_POPOVER"
]);
const OPTIONS_ONLY_TYPES = new Set([
  "PISARIO_TEST_PROFILE",
  "PISARIO_LIST_MODELS",
  "PISARIO_WIZARD_SANDBOX_RUN"
]);

function routeMessage(message, sender, sendResponse) {
  const type = message.type;

  if (CONTENT_ONLY_TYPES.has(type) && !isContentSender(sender)) {
    sendResponse({ ok: false, error: MSG_UNAUTHORIZED });
    return false;
  }
  if (OPTIONS_ONLY_TYPES.has(type) && !isOptionsSender(sender)) {
    sendResponse(
      type === "PISARIO_LIST_MODELS"
        ? { ok: false, models: [], error: MSG_UNAUTHORIZED }
        : { ok: false, error: MSG_UNAUTHORIZED }
    );
    return false;
  }

  switch (type) {
    case "PISARIO_CANCEL_REQUEST": {
      // Ruší výhradně požadavky stejného tabu/framu odesílatele
      const requestId = normalizeClientRequestId(message.requestId);
      if (requestId) {
        activeRequests.cancel(requestKey(sender.tab.id, sender.frameId, requestId));
      }
      sendResponse({ ok: true });
      return false;
    }

    case "PISARIO_OPEN_OPTIONS":
      safeVoid(() => chrome.runtime.openOptionsPage());
      sendResponse({ ok: true });
      return false;

    case "PISARIO_MUTE_PILL_DOMAIN":
      return respondAsync(
        sendResponse,
        () => handleMutePillDomain(sender),
        "Nepodařilo se uložit skrytou doménu."
      );

    case "PISARIO_TRIGGER_SHORTCUT": {
      const templateId =
        typeof message.templateId === "string" ? message.templateId.trim() : "";
      if (!templateId) {
        sendResponse({ ok: false, error: "Chybí platná šablona akce." });
        return false;
      }
      // Content script (vlastní tab) nebo Nastavení (fallback na aktivní tab)
      const fromContent = isContentSender(sender);
      if (!fromContent && !isOptionsSender(sender)) {
        sendResponse({ ok: false, error: MSG_UNAUTHORIZED });
        return false;
      }
      return respondAsync(
        sendResponse,
        () => handleTriggerShortcut(templateId, sender, fromContent),
        "Akci PísařIO se nepodařilo spustit."
      );
    }

    case "PISARIO_RERUN_POPOVER": {
      const clientId = normalizeClientRequestId(message.requestId);
      if (clientId === false) {
        sendResponse({ ok: false, error: "Neplatný identifikátor požadavku." });
        return false;
      }
      return respondAsync(sendResponse, () =>
        handleRerunPopover(message, sender, clientId || crypto.randomUUID())
      );
    }

    case "PISARIO_TEST_PROFILE":
      return respondAsync(
        sendResponse,
        () => handleTestProfile(message.profile),
        "Test spojení selhal."
      );

    case "PISARIO_LIST_MODELS":
      return respondAsync(sendResponse, () => handleListModels(message.profile));

    case "PISARIO_WIZARD_SANDBOX_RUN":
      return respondAsync(
        sendResponse,
        () => handleWizardSandboxRun(message),
        "Testovací zpracování selhalo."
      );

    default:
      return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedExtensionSender(sender) || !message?.type) {
    return false;
  }
  try {
    return routeMessage(message, sender, sendResponse);
  } catch (err) {
    sendResponse({ ok: false, error: errorMessage(err, "Zpracování selhalo.") });
    return false;
  }
});
