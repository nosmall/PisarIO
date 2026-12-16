/**
 * Privilegované handlery Service Workeru PísařIO povolené výhradně z interní stránky Nastavení:
 * - PISARIO_TEST_PROFILE (test spojení s dočasným DNR session pravidlem a úklidem ve finally)
 * - PISARIO_LIST_MODELS (výpis modelů s dočasným DNR session pravidlem a úklidem ve finally)
 * - PISARIO_WIZARD_SANDBOX_RUN (vyzkoušení šablony v průvodci Nastavení)
 */
import { LIMITS } from "./core/defaults.js";
import { isTranslateTemplate } from "./core/translator.js";
import { PisarClientError, fetchProfileModels, testProfileConnection } from "./ai-client.js";
import { executeTemplateAction } from "./translator-client.js";
import { getSettings } from "./storage.js";
import { recordCompletionUsage, recordFailureUsage, recordUsageEvent } from "./usage-storage.js";
import { ensureDnrSynced, syncDnrRules } from "./background-dnr.js";
import { errorMessage } from "./background-guards.js";

function logCompletionUsage(completion, template) {
  void recordCompletionUsage(completion, template).catch(() => {});
}

function logFailureUsage(err, template) {
  if (err instanceof PisarClientError) {
    void recordFailureUsage(err, template).catch(() => {});
  }
}

export async function handleTestProfile(profile) {
  let syncedExtra = false;
  try {
    await syncDnrRules(profile ? [profile] : []);
    syncedExtra = Boolean(profile);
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
  } finally {
    if (syncedExtra) {
      await syncDnrRules().catch(() => {});
    }
  }
}

export async function handleListModels(profile) {
  let syncedExtra = false;
  try {
    await syncDnrRules(profile ? [profile] : []);
    syncedExtra = Boolean(profile);
    return await fetchProfileModels(profile);
  } catch (err) {
    return {
      ok: false,
      models: [],
      error: errorMessage(err, "Nepodařilo se načíst seznam modelů.")
    };
  } finally {
    if (syncedExtra) {
      await syncDnrRules().catch(() => {});
    }
  }
}

export async function handleWizardSandboxRun(message) {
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

    if (!isTranslateTemplate(template)) await ensureDnrSynced();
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
