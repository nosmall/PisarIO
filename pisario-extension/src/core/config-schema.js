/**
 * Validace, normalizace, sanitizovaný export a bezpečný import konfigurace PísařIO.
 */
import {
  LIMITS,
  OUTPUT_FORMATS,
  READONLY_MODES,
  SELECTION_PILL_MODES,
  SETTINGS_VERSION,
  cloneDefaultSettings,
  cloneDefaultTemplates
} from "./defaults.js";
import {
  isOpenRouterUrl,
  normalizeDomainPattern,
  validateProfileBaseUrl
} from "./domain-utils.js";
import { detectShortcutConflicts, validateShortcut } from "./shortcuts.js";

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
    typeof source.denyDataCollection === "boolean"
      ? source.denyDataCollection
      : isOpenRouterUrl(baseUrl);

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
    enabled
  };
}

export function normalizeTemplate(raw, index = 0, validProfileIds = new Set()) {
  const source = raw && typeof raw === "object" ? raw : {};
  const id = sanitizeId(source.id, "template", index);
  const title =
    String(source.title ?? "").trim().slice(0, 80) || `Šablona ${index + 1}`;
  const instruction = String(source.instruction ?? "").trim().slice(0, 4000);

  const rawProfileId =
    typeof source.profileId === "string" && source.profileId.trim()
      ? source.profileId.trim()
      : null;
  const profileId =
    rawProfileId && validProfileIds.has(rawProfileId) ? rawProfileId : null;

  const allowFallback =
    typeof source.allowFallback === "boolean" ? source.allowFallback : true;

  const temperature = Math.round(clampNumber(source.temperature, 0, 1, 0.2) * 100) / 100;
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
    instruction,
    profileId,
    allowFallback,
    temperature,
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
