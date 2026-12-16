/**
 * Datová vrstva PísařIO nad chrome.storage.local.
 * Poskytuje inicializaci výchozí konfigurace, CRUD operace, sanitizovaný JSON export
 * i šifrovaný export/import zálohy včetně API klíčů (AES-256-GCM + PBKDF2-SHA256).
 */
import {
  LIMITS,
  ONBOARDING_STATE_STORAGE_KEY,
  SETTINGS_IO_LOCK,
  STORAGE_KEY,
  cloneDefaultSettings,
  cloneDefaultTemplates
} from "./core/defaults.js";
import {
  bindRecommendedTemplateProfiles,
  mergeImportedSettings,
  normalizeSettings,
  sanitizeSettingsForExport
} from "./core/config-schema.js";
import {
  decryptSettingsBackup,
  encryptSettingsBackup,
  inspectBackupJsonText
} from "./core/backup-crypto.js";

const LEGACY_UPDATE_STATE_KEY = "pisario_update_state";
let fallbackLockQueue = Promise.resolve();

/**
 * Serializuje read-modify-write operace nad nastavením přes sdílený Web Lock
 * (`SETTINGS_IO_LOCK`), sdílený napříč kontexty (SW + Nastavení) i se sync-managerem.
 * Uvnitř zámku nikdy nevolej `pushSettingsToSync` ani jinou zamčenou operaci
 * (Web Locks nejsou reentrantní).
 */
export function withSettingsLock(task) {
  const runTask = () => Promise.resolve().then(task);
  if (
    typeof globalThis.navigator !== "undefined" &&
    typeof globalThis.navigator?.locks?.request === "function"
  ) {
    return globalThis.navigator.locks.request(SETTINGS_IO_LOCK, runTask);
  }
  const next = fallbackLockQueue.catch(() => {}).then(runTask);
  fallbackLockQueue = next.catch(() => {});
  return next;
}

async function readSettingsUnlocked() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const existing = stored?.[STORAGE_KEY];
  if (!existing || typeof existing !== "object") {
    const initial = cloneDefaultSettings();
    await chrome.storage.local.set({ [STORAGE_KEY]: initial });
    return initial;
  }
  return normalizeSettings(existing);
}

async function cleanupLegacyUpdateState() {
  try {
    if (typeof chrome?.storage?.local?.remove === "function") {
      await chrome.storage.local.remove(LEGACY_UPDATE_STATE_KEY);
    }
  } catch {
    // Tiché odstranění osiřelého klíče z v1.3.x nesmí ovlivnit inicializaci
  }
}

/**
 * Zajistí, že v chrome.storage.local existuje platná konfigurace.
 */
export function ensureInitialized() {
  return withSettingsLock(async () => {
    await cleanupLegacyUpdateState();

    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const existing = stored?.[STORAGE_KEY];

    if (!existing || typeof existing !== "object") {
      const initial = cloneDefaultSettings();
      await chrome.storage.local.set({ [STORAGE_KEY]: initial });
      return initial;
    }

    const normalized = normalizeSettings(existing);
    // Ulož případnou migraci chybějících polí (např. allowFallback u starších šablon)
    if (JSON.stringify(existing) !== JSON.stringify(normalized)) {
      await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
    }
    return normalized;
  });
}

/**
 * Načte a zvaliduje aktuální nastavení z chrome.storage.local.
 */
export async function getSettings() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  if (!stored?.[STORAGE_KEY]) {
    return ensureInitialized();
  }
  return normalizeSettings(stored[STORAGE_KEY]);
}

/**
 * Atomicky načte čerstvé nastavení pod `SETTINGS_IO_LOCK`, aplikuje `mutator(fresh)`,
 * znormalizuje výsledek a uloží jej do `chrome.storage.local`.
 */
export function updateSettings(mutator) {
  return withSettingsLock(async () => {
    const fresh = await readSettingsUnlocked();
    const next = await mutator(fresh);
    const normalized = normalizeSettings(next);
    await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
    return normalized;
  });
}

/**
 * Normalizuje a uloží kompletní nastavení do chrome.storage.local.
 */
export function saveSettings(nextSettings) {
  return updateSettings(() => nextSettings);
}

/**
 * Obnoví výchozí české šablony a zachová stávající AI profily, API klíče i Blacklist domén.
 */
export function resetDefaultTemplates() {
  return updateSettings((current) => {
    const { templates: boundDefaults } = bindRecommendedTemplateProfiles(
      cloneDefaultTemplates(),
      current.profiles
    );
    return {
      ...current,
      defaultTemplateId: boundDefaults[0].id,
      templates: boundDefaults
    };
  });
}

/**
 * Nedestruktivně doplní chybějící vestavěné šablony podle jejich ID,
 * aniž by změnil nebo přepsal existující uživatelské šablony.
 */
export function addMissingDefaultTemplates() {
  return withSettingsLock(async () => {
    const current = await readSettingsUnlocked();
    const existingIds = new Set(current.templates.map((tpl) => tpl.id));
    const missing = cloneDefaultTemplates().filter((tpl) => !existingIds.has(tpl.id));
    const availableSlots = Math.max(0, LIMITS.MAX_TEMPLATES - current.templates.length);
    const toAdd = missing.slice(0, availableSlots);

    if (toAdd.length === 0) {
      return { settings: current, addedTemplates: [] };
    }

    const { templates: boundToAdd } = bindRecommendedTemplateProfiles(
      toAdd,
      current.profiles
    );
    const addedIds = new Set(boundToAdd.map((tpl) => tpl.id));
    const saved = normalizeSettings({
      ...current,
      templates: [...current.templates, ...boundToAdd]
    });
    await chrome.storage.local.set({ [STORAGE_KEY]: saved });
    const addedTemplates = saved.templates.filter((tpl) => addedIds.has(tpl.id));
    return { settings: saved, addedTemplates };
  });
}

/**
 * Načte stav průvodce nastavením (onboarding) z chrome.storage.local.
 */
export async function getOnboardingState() {
  const stored = await chrome.storage.local.get(ONBOARDING_STATE_STORAGE_KEY);
  const raw = stored?.[ONBOARDING_STATE_STORAGE_KEY];
  return {
    completed: Boolean(raw?.completed),
    completedAt:
      typeof raw?.completedAt === "string" && raw.completedAt ? raw.completedAt : null,
    version: Number.isInteger(raw?.version) ? raw.version : 1
  };
}

/**
 * Označí průvodce nastavením jako dokončeného v chrome.storage.local.
 */
export async function markOnboardingCompleted() {
  const nextState = {
    completed: true,
    completedAt: new Date().toISOString(),
    version: 1
  };
  await chrome.storage.local.set({ [ONBOARDING_STATE_STORAGE_KEY]: nextState });
  return nextState;
}

/**
 * Exportuje aktuální konfiguraci jako formátovaný JSON řetězec BEZ API klíčů (pro sdílení).
 */
export async function exportConfigJson() {
  const current = await getSettings();
  const sanitized = sanitizeSettingsForExport(current);
  return `${JSON.stringify(sanitized, null, 2)}\n`;
}

/**
 * Exportuje kompletní konfiguraci VČETNĚ API klíčů jako šifrovanou JSON obálku (AES-256-GCM).
 */
export async function exportEncryptedBackupJson(passphrase) {
  const current = await getSettings();
  const envelope = await encryptSettingsBackup(current, passphrase);
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/**
 * Automaticky rozpozná formát JSON zálohy (šifrovaná vs. prostá konfigurace).
 */
export function inspectImportJson(jsonText) {
  return inspectBackupJsonText(jsonText);
}

/**
 * Načte, rozpozná (šifrovaný i prostý JSON), zvaliduje a uloží importovanou konfiguraci.
 * Vrací uložené nastavení i metadata o typu importu.
 */
export async function importConfigWithReport(
  jsonText,
  { preserveExistingKeys = true, passphrase = "" } = {}
) {
  const inspected = inspectBackupJsonText(jsonText);
  let payload;

  if (inspected.kind === "encrypted") {
    if (!passphrase) {
      throw new Error("Toto je šifrovaná záloha. Zadej prosím heslo pro dešifrování.");
    }
    payload = await decryptSettingsBackup(inspected.envelope, passphrase);
  } else {
    payload = inspected.payload;
  }

  const importedApiKeyCount = Array.isArray(payload.profiles)
    ? payload.profiles.filter(
        (profile) => typeof profile?.apiKey === "string" && profile.apiKey.trim().length > 0
      ).length
    : 0;

  const saved = await updateSettings((current) =>
    mergeImportedSettings(payload, current, { preserveExistingKeys })
  );

  return {
    settings: saved,
    kind: inspected.kind,
    importedApiKeyCount
  };
}

/**
 * Zpětně kompatibilní import konfigurace vracející přímo uložený objekt nastavení.
 */
export async function importConfigJson(
  jsonText,
  { preserveExistingKeys = true, passphrase = "" } = {}
) {
  const { settings } = await importConfigWithReport(jsonText, {
    preserveExistingKeys,
    passphrase
  });
  return settings;
}
