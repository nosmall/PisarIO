/**
 * Validace, normalizace, sanitizovaný export a bezpečný import konfigurace PísařIO.
 */
import {
  DEFAULT_PROFILE_IDS,
  LIMITS,
  OUTPUT_FORMATS,
  READONLY_MODES,
  REASONING_EFFORTS,
  SELECTION_PILL_MODES,
  SETTINGS_VERSION,
  TEMPLATE_KINDS,
  TRANSLATE_ENGINES,
  TRANSLATE_LANGUAGES,
  TRANSLATE_SMART_CS_EN,
  TRANSLATE_SOURCE_AUTO,
  cloneDefaultSettings,
  cloneDefaultTemplates
} from "./defaults.js";
import {
  isOpenRouterUrl,
  normalizeDomainPattern,
  validateProfileBaseUrl
} from "./domain-utils.js";
import { detectShortcutConflicts, validateShortcut } from "./shortcuts.js";
import { normalizeLanguageCode } from "./translator.js";

const VALID_TEMPLATE_READONLY_MODES = new Set([
  READONLY_MODES.INHERIT,
  READONLY_MODES.POPOVER,
  READONLY_MODES.INLINE
]);

const VALID_GLOBAL_READONLY_MODES = new Set([
  READONLY_MODES.POPOVER,
  READONLY_MODES.INLINE
]);

const VALID_TEMPLATE_OUTPUT_FORMATS = new Set([
  OUTPUT_FORMATS.INHERIT,
  OUTPUT_FORMATS.PLAIN,
  OUTPUT_FORMATS.RICH,
  OUTPUT_FORMATS.MARKDOWN
]);

const VALID_GLOBAL_OUTPUT_FORMATS = new Set([
  OUTPUT_FORMATS.PLAIN,
  OUTPUT_FORMATS.RICH,
  OUTPUT_FORMATS.MARKDOWN
]);

const VALID_SELECTION_PILL_MODES = new Set([
  SELECTION_PILL_MODES.ALL,
  SELECTION_PILL_MODES.EDITABLE,
  SELECTION_PILL_MODES.READONLY,
  SELECTION_PILL_MODES.OFF
]);

const VALID_TEMPLATE_KINDS = new Set([
  TEMPLATE_KINDS.AI,
  TEMPLATE_KINDS.TRANSLATE
]);

const VALID_TRANSLATE_ENGINES = new Set([
  TRANSLATE_ENGINES.AUTO,
  TRANSLATE_ENGINES.CHROME_LOCAL,
  TRANSLATE_ENGINES.GOOGLE_WEB
]);

const VALID_TRANSLATE_LANG_CODES = new Set(
  TRANSLATE_LANGUAGES.map((entry) => entry.code)
);

const VALID_REASONING_EFFORTS = new Set(Object.values(REASONING_EFFORTS));

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, num));
}

function sanitizeId(raw, fallbackPrefix, index) {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || `${fallbackPrefix}-${index + 1}`;
}

export function normalizeProfile(raw, index = 0) {
  const source = raw && typeof raw === "object" ? raw : {};
  const id = sanitizeId(source.id, "profile", index);
  const name = String(source.name ?? "").trim().slice(0, 80) || `Profil ${index + 1}`;
  const rawBaseUrl = String(source.baseUrl ?? "").trim();
  const urlCheck = validateProfileBaseUrl(rawBaseUrl);
  const baseUrl = urlCheck.ok ? urlCheck.normalizedUrl : rawBaseUrl;
  const apiKey = typeof source.apiKey === "string" ? source.apiKey.trim() : "";
  const model = String(source.model ?? "").trim().slice(0, 160);

  const connectTimeoutMs = Math.round(
    clampNumber(source.connectTimeoutMs, LIMITS.MIN_TIMEOUT_MS, LIMITS.MAX_TIMEOUT_MS, 2500)
  );
  const firstByteTimeoutMs = Math.round(
    clampNumber(
      source.firstByteTimeoutMs,
      Math.max(LIMITS.MIN_TIMEOUT_MS, connectTimeoutMs),
      LIMITS.MAX_TIMEOUT_MS,
      10000
    )
  );

  const denyDataCollection =
    typeof source.denyDataCollection === "boolean" ? source.denyDataCollection : true;

  const rawReasoningEffort =
    typeof source.reasoningEffort === "string"
      ? source.reasoningEffort.trim().toLowerCase()
      : "";
  const reasoningEffort = VALID_REASONING_EFFORTS.has(rawReasoningEffort)
    ? rawReasoningEffort
    : isOpenRouterUrl(baseUrl)
      ? REASONING_EFFORTS.NONE
      : REASONING_EFFORTS.DEFAULT;

  const enabled = typeof source.enabled === "boolean" ? source.enabled : true;

  return {
    id,
    name,
    baseUrl,
    apiKey,
    model,
    connectTimeoutMs,
    firstByteTimeoutMs,
    denyDataCollection,
    reasoningEffort,
    enabled
  };
}

export function normalizeTemplate(raw, index = 0, validProfileIds = new Set()) {
  const source = raw && typeof raw === "object" ? raw : {};
  const id = sanitizeId(source.id, "template", index);
  const title =
    String(source.title ?? "").trim().slice(0, 80) || `Šablona ${index + 1}`;
  const rawKind =
    typeof source.kind === "string" ? source.kind.trim().toLowerCase() : "";
  const kind = VALID_TEMPLATE_KINDS.has(rawKind) ? rawKind : TEMPLATE_KINDS.AI;
  const isTranslate = kind === TEMPLATE_KINDS.TRANSLATE;

  const instruction = String(source.instruction ?? "").trim().slice(0, 4000);

  const rawProfileId =
    typeof source.profileId === "string" && source.profileId.trim()
      ? source.profileId.trim()
      : null;
  const profileId =
    !isTranslate && rawProfileId && validProfileIds.has(rawProfileId)
      ? rawProfileId
      : null;

  const allowFallback =
    typeof source.allowFallback === "boolean" ? source.allowFallback : true;

  const temperature = Math.round(clampNumber(source.temperature, 0, 1, 0.2) * 100) / 100;

  const rawTranslateEngine =
    typeof source.translateEngine === "string"
      ? source.translateEngine.trim().toLowerCase()
      : "";
  const translateEngine = VALID_TRANSLATE_ENGINES.has(rawTranslateEngine)
    ? rawTranslateEngine
    : TRANSLATE_ENGINES.AUTO;

  const rawTargetLang =
    typeof source.translateTargetLang === "string"
      ? source.translateTargetLang.trim().toLowerCase()
      : "";
  const normalizedTargetCode =
    rawTargetLang === TRANSLATE_SMART_CS_EN
      ? TRANSLATE_SMART_CS_EN
      : normalizeLanguageCode(rawTargetLang);
  const translateTargetLang =
    normalizedTargetCode === TRANSLATE_SMART_CS_EN ||
    VALID_TRANSLATE_LANG_CODES.has(normalizedTargetCode)
      ? normalizedTargetCode
      : TRANSLATE_SMART_CS_EN;

  const rawSourceLang =
    typeof source.translateSourceLang === "string"
      ? source.translateSourceLang.trim().toLowerCase()
      : "";
  const normalizedSourceCode = normalizeLanguageCode(rawSourceLang);
  let translateSourceLang =
    normalizedSourceCode === TRANSLATE_SOURCE_AUTO ||
    VALID_TRANSLATE_LANG_CODES.has(normalizedSourceCode)
      ? normalizedSourceCode
      : TRANSLATE_SOURCE_AUTO;
  if (isTranslate && translateTargetLang === TRANSLATE_SMART_CS_EN) {
    translateSourceLang = TRANSLATE_SOURCE_AUTO;
  }

  const enabled = typeof source.enabled === "boolean" ? source.enabled : true;

  const shortcutCheck = validateShortcut(source.shortcut);
  const shortcut = shortcutCheck.ok ? shortcutCheck.canonical : "";

  const rawReadonlyMode =
    typeof source.readonlyMode === "string" ? source.readonlyMode.trim().toLowerCase() : "";
  const readonlyMode = VALID_TEMPLATE_READONLY_MODES.has(rawReadonlyMode)
    ? rawReadonlyMode
    : READONLY_MODES.INHERIT;

  const rawOutputFormat =
    typeof source.outputFormat === "string" ? source.outputFormat.trim().toLowerCase() : "";
  const outputFormat = VALID_TEMPLATE_OUTPUT_FORMATS.has(rawOutputFormat)
    ? rawOutputFormat
    : OUTPUT_FORMATS.INHERIT;

  return {
    id,
    title,
    kind,
    instruction,
    profileId,
    allowFallback,
    temperature,
    translateEngine,
    translateSourceLang,
    translateTargetLang,
    enabled,
    shortcut,
    readonlyMode,
    outputFormat
  };
}

export function normalizeBlacklist(rawList) {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const unique = new Set();
  for (const item of rawList) {
    if (unique.size >= LIMITS.MAX_BLACKLIST_ENTRIES) {
      break;
    }
    const normalized = normalizeDomainPattern(item);
    if (normalized) {
      unique.add(normalized);
    }
  }
  return Array.from(unique);
}

/**
 * Zvaliduje a normalizuje celý objekt nastavení vůči schématu PísařIO.
 */
export function normalizeSettings(raw) {
  const defaults = cloneDefaultSettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }

  const rawProfiles = Array.isArray(raw.profiles) && raw.profiles.length > 0
    ? raw.profiles.slice(0, LIMITS.MAX_PROFILES)
    : defaults.profiles;

  const seenProfileIds = new Set();
  const profiles = [];
  rawProfiles.forEach((p, idx) => {
    const normalized = normalizeProfile(p, idx);
    let candidateId = normalized.id;
    let suffix = 2;
    while (seenProfileIds.has(candidateId)) {
      candidateId = `${normalized.id}-${suffix}`;
      suffix += 1;
    }
    normalized.id = candidateId;
    seenProfileIds.add(candidateId);
    profiles.push(normalized);
  });

  // Fallback řetězec musí obsahovat jen existující ID profilů bez duplicit;
  // nově přidané profily neuvedené v řetězci se bezpečně doplní na konec.
  const rawChain = Array.isArray(raw.fallbackChain) ? raw.fallbackChain : [];
  const fallbackChain = [];
  for (const id of rawChain) {
    if (typeof id === "string" && seenProfileIds.has(id) && !fallbackChain.includes(id)) {
      fallbackChain.push(id);
    }
  }
  for (const profile of profiles) {
    if (!fallbackChain.includes(profile.id)) {
      fallbackChain.push(profile.id);
    }
  }

  const rawTemplates = Array.isArray(raw.templates) && raw.templates.length > 0
    ? raw.templates.slice(0, LIMITS.MAX_TEMPLATES)
    : cloneDefaultTemplates();

  const seenTemplateIds = new Set();
  const templates = [];
  rawTemplates.forEach((t, idx) => {
    const normalized = normalizeTemplate(t, idx, seenProfileIds);
    let candidateId = normalized.id;
    let suffix = 2;
    while (seenTemplateIds.has(candidateId)) {
      candidateId = `${normalized.id}-${suffix}`;
      suffix += 1;
    }
    normalized.id = candidateId;
    if (normalized.shortcut) {
      const conflictCheck = detectShortcutConflicts(
        templates,
        normalized.id,
        normalized.shortcut
      );
      if (!conflictCheck.ok) {
        normalized.shortcut = "";
      }
    }
    seenTemplateIds.add(candidateId);
    templates.push(normalized);
  });

  const enabledTemplate = templates.find((t) => t.enabled) ?? templates[0];
  const requestedDefault =
    typeof raw.defaultTemplateId === "string" ? raw.defaultTemplateId : "";
  const defaultTemplateId = seenTemplateIds.has(requestedDefault)
    ? requestedDefault
    : enabledTemplate.id;

  const rawGlobalReadonlyMode =
    typeof raw.readonlyResultMode === "string"
      ? raw.readonlyResultMode.trim().toLowerCase()
      : "";
  const readonlyResultMode = VALID_GLOBAL_READONLY_MODES.has(rawGlobalReadonlyMode)
    ? rawGlobalReadonlyMode
    : defaults.readonlyResultMode;

  const rawGlobalOutputFormat =
    typeof raw.outputFormat === "string"
      ? raw.outputFormat.trim().toLowerCase()
      : "";
  const outputFormat = VALID_GLOBAL_OUTPUT_FORMATS.has(rawGlobalOutputFormat)
    ? rawGlobalOutputFormat
    : defaults.outputFormat;

  const rawSelectionPillMode =
    typeof raw.selectionPillMode === "string"
      ? raw.selectionPillMode.trim().toLowerCase()
      : "";
  const selectionPillMode = VALID_SELECTION_PILL_MODES.has(rawSelectionPillMode)
    ? rawSelectionPillMode
    : defaults.selectionPillMode;

  const showUsageInOverlay =
    typeof raw.showUsageInOverlay === "boolean"
      ? raw.showUsageInOverlay
      : defaults.showUsageInOverlay;

  const domainBlacklist = Array.isArray(raw.domainBlacklist)
    ? normalizeBlacklist(raw.domainBlacklist)
    : defaults.domainBlacklist;

  const pillHiddenDomains = Array.isArray(raw.pillHiddenDomains)
    ? normalizeBlacklist(raw.pillHiddenDomains)
    : defaults.pillHiddenDomains;

  return {
    version: SETTINGS_VERSION,
    defaultTemplateId,
    readonlyResultMode,
    outputFormat,
    selectionPillMode,
    showUsageInOverlay,
    fallbackChain,
    profiles,
    templates,
    domainBlacklist,
    pillHiddenDomains
  };
}

/**
 * Určí efektivní formát výstupu (`plain` | `rich` | `markdown`) pro danou šablonu
 * a globální nastavení. Neplatné nebo zděděné hodnoty padají bezpečně na globální formát / `plain`.
 */
export function resolveEffectiveOutputFormat(settings, template) {
  if (template?.kind === TEMPLATE_KINDS.TRANSLATE) {
    return OUTPUT_FORMATS.PLAIN;
  }

  const rawTemplateFormat =
    typeof template?.outputFormat === "string"
      ? template.outputFormat.trim().toLowerCase()
      : "";
  if (
    rawTemplateFormat &&
    rawTemplateFormat !== OUTPUT_FORMATS.INHERIT &&
    VALID_GLOBAL_OUTPUT_FORMATS.has(rawTemplateFormat)
  ) {
    return rawTemplateFormat;
  }

  const rawGlobalFormat =
    typeof settings?.outputFormat === "string"
      ? settings.outputFormat.trim().toLowerCase()
      : "";
  if (VALID_GLOBAL_OUTPUT_FORMATS.has(rawGlobalFormat)) {
    return rawGlobalFormat;
  }

  return OUTPUT_FORMATS.PLAIN;
}

/**
 * Vytvoří sanitizovanou kopii konfigurace pro sdílení/export – VŽDY odstraní všechny API klíče.
 */
export function sanitizeSettingsForExport(settings) {
  const normalized = normalizeSettings(settings);
  return {
    ...normalized,
    profiles: normalized.profiles.map((profile) => ({
      ...profile,
      apiKey: ""
    }))
  };
}

/**
 * Zvaliduje importovaný JSON objekt a sloučí jej se stávajícím nastavením.
 * Při `preserveExistingKeys: true` zachová lokálně uložené API klíče
 * podle shody `profile.id` nebo normalizovaného `baseUrl`.
 */
export function mergeImportedSettings(
  importedRaw,
  existingSettings,
  { preserveExistingKeys = true } = {}
) {
  if (!importedRaw || typeof importedRaw !== "object" || Array.isArray(importedRaw)) {
    throw new Error("Importovaný soubor neobsahuje platný JSON objekt konfigurace PísařIO.");
  }

  const hasKnownSection =
    Array.isArray(importedRaw.profiles) ||
    Array.isArray(importedRaw.templates) ||
    Array.isArray(importedRaw.domainBlacklist) ||
    Array.isArray(importedRaw.pillHiddenDomains);

  if (!hasKnownSection) {
    throw new Error(
      "Importovaný JSON neobsahuje žádnou platnou sekci (profiles, templates nebo domainBlacklist)."
    );
  }

  const existing = normalizeSettings(existingSettings);
  const imported = normalizeSettings({
    ...existing,
    ...importedRaw,
    showUsageInOverlay:
      typeof importedRaw.showUsageInOverlay === "boolean"
        ? importedRaw.showUsageInOverlay
        : existing.showUsageInOverlay,
    profiles: Array.isArray(importedRaw.profiles)
      ? importedRaw.profiles
      : existing.profiles,
    templates: Array.isArray(importedRaw.templates)
      ? importedRaw.templates
      : existing.templates,
    domainBlacklist: Array.isArray(importedRaw.domainBlacklist)
      ? importedRaw.domainBlacklist
      : existing.domainBlacklist,
    pillHiddenDomains: Array.isArray(importedRaw.pillHiddenDomains)
      ? importedRaw.pillHiddenDomains
      : existing.pillHiddenDomains
  });

  if (!preserveExistingKeys) {
    return imported;
  }

  const keyById = new Map();
  const keyByBaseUrl = new Map();

  for (const existingProfile of existing.profiles) {
    if (!existingProfile.apiKey) {
      continue;
    }
    keyById.set(existingProfile.id, existingProfile.apiKey);
    const urlCheck = validateProfileBaseUrl(existingProfile.baseUrl);
    if (urlCheck.ok) {
      keyByBaseUrl.set(urlCheck.normalizedUrl.toLowerCase(), existingProfile.apiKey);
    }
  }

  return {
    ...imported,
    profiles: imported.profiles.map((profile) => {
      if (profile.apiKey) {
        return profile;
      }
      const fromId = keyById.get(profile.id);
      if (fromId) {
        return { ...profile, apiKey: fromId };
      }
      const urlCheck = validateProfileBaseUrl(profile.baseUrl);
      const fromUrl = urlCheck.ok
        ? keyByBaseUrl.get(urlCheck.normalizedUrl.toLowerCase())
        : "";
      return fromUrl ? { ...profile, apiKey: fromUrl } : profile;
    })
  };
}

/**
 * Nemutující propagace OpenRouter API klíče a automatická aktivace profilů
 * po uložení OpenRouter profilu.
 */
export function propagateOpenRouterCredentials(
  profiles,
  savedProfile,
  { previousApiKey = "" } = {}
) {
  const baseList = Array.isArray(profiles) ? profiles : [];
  if (!savedProfile || typeof savedProfile !== "object") {
    return {
      profiles: baseList.map((profile) => ({ ...profile })),
      propagatedCount: 0,
      autoActivatedIds: []
    };
  }

  const prevKey = String(previousApiKey ?? "").trim();
  const nextKey = typeof savedProfile.apiKey === "string" ? savedProfile.apiKey.trim() : "";
  const isSavedOpenRouter = isOpenRouterUrl(savedProfile.baseUrl);
  const shouldPropagate = isSavedOpenRouter && nextKey.length > 0;

  const autoActivatedIds = [];
  let propagatedCount = 0;

  const existingSaved = baseList.find((profile) => profile?.id === savedProfile.id);
  let nextSaved = { ...savedProfile };
  if (shouldPropagate) {
    nextSaved.apiKey = nextKey;
    if (!prevKey) {
      const wasInactive = existingSaved
        ? !existingSaved.enabled || !savedProfile.enabled
        : !savedProfile.enabled;
      if (wasInactive) {
        autoActivatedIds.push(savedProfile.id);
      }
      nextSaved.enabled = true;
    }
  }

  let replaced = false;
  const nextProfiles = baseList.map((profile) => {
    if (profile.id === nextSaved.id) {
      replaced = true;
      return nextSaved;
    }

    const copy = { ...profile };
    if (!shouldPropagate || !isOpenRouterUrl(copy.baseUrl)) {
      return copy;
    }

    const otherKey = typeof copy.apiKey === "string" ? copy.apiKey.trim() : "";
    if (!otherKey) {
      copy.apiKey = nextKey;
      if (!copy.enabled) {
        autoActivatedIds.push(copy.id);
      }
      copy.enabled = true;
      propagatedCount += 1;
      return copy;
    }

    if (prevKey && prevKey !== nextKey && otherKey === prevKey) {
      copy.apiKey = nextKey;
      propagatedCount += 1;
      return copy;
    }

    return copy;
  });

  if (!replaced) {
    nextProfiles.push(nextSaved);
  }

  return {
    profiles: nextProfiles,
    propagatedCount,
    autoActivatedIds
  };
}

/**
 * Nemutující navázání vestavěných šablon (`writing-assistant`, `translate-smart-cz-en`)
 * na doporučené OpenRouter profily (3.8 Flash / 3.5 Flash Lite), pokud nemají platně zvolený profil.
 */
export function bindRecommendedTemplateProfiles(templates, profiles) {
  const templateList = Array.isArray(templates) ? templates : [];
  const profileList = Array.isArray(profiles) ? profiles : [];

  const validProfileIds = new Set(
    profileList
      .map((profile) => (typeof profile?.id === "string" ? profile.id.trim() : ""))
      .filter(Boolean)
  );

  const smartProfile =
    profileList.find((profile) => profile?.id === DEFAULT_PROFILE_IDS.OPENROUTER_SMART) ??
    profileList.find(
      (profile) =>
        isOpenRouterUrl(profile?.baseUrl) &&
        /gemini-3\.8/i.test(String(profile?.model ?? ""))
    ) ??
    null;

  const fastProfile =
    profileList.find((profile) => profile?.id === DEFAULT_PROFILE_IDS.OPENROUTER_FAST) ??
    profileList.find(
      (profile) =>
        isOpenRouterUrl(profile?.baseUrl) &&
        /gemini-3\.5/i.test(String(profile?.model ?? ""))
    ) ??
    null;

  let boundCount = 0;
  const nextTemplates = templateList.map((template) => {
    const copy = { ...template };
    const recommendedProfile =
      copy.id === "writing-assistant"
        ? smartProfile
        : copy.id === "translate-smart-cz-en"
          ? fastProfile
          : null;

    if (!recommendedProfile) {
      return copy;
    }

    const currentProfileId =
      typeof copy.profileId === "string" ? copy.profileId.trim() : "";
    if (currentProfileId && validProfileIds.has(currentProfileId)) {
      return copy;
    }

    copy.profileId = recommendedProfile.id;
    copy.allowFallback = true;
    boundCount += 1;
    return copy;
  });

  return {
    templates: nextTemplates,
    boundCount
  };
}
