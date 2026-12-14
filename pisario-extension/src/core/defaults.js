/**
 * Jediný zdroj pravdy (Single Source of Truth) pro výchozí nastavení,
 * předvolby profilů, limity a konstanty rozšíření PísařIO.
 */

export const STORAGE_KEY = "pisario_settings";
export const SYNC_STATE_STORAGE_KEY = "pisario_sync_state";
export const ONBOARDING_STATE_STORAGE_KEY = "pisario_onboarding_state";
export const SHORTCUT_INDEX_STORAGE_KEY = "pisario_shortcuts_index";
export const UPDATE_CHECK_STORAGE_KEY = "pisario_update_state";
export const SHORTCUT_DOUBLE_TAP_MS = 450;
export const SETTINGS_VERSION = 1;

export const READONLY_MODES = Object.freeze({
  POPOVER: "popover",
  INLINE: "inline",
  INHERIT: "inherit"
});

export const LIMITS = Object.freeze({
  MAX_FULL_FIELD_CHARS: 10000,
  MAX_SELECTION_CHARS: 40000,
  MIN_TIMEOUT_MS: 500,
  MAX_TIMEOUT_MS: 120000,
  STREAM_STALL_TIMEOUT_MS: 20000,
  MAX_TOTAL_REQUEST_MS: 90000,
  MODELS_FETCH_TIMEOUT_MS: 6000,
  TEST_CONNECT_TIMEOUT_MS: 5000,
  TEST_FIRST_BYTE_TIMEOUT_MS: 15000,
  MAX_PROFILES: 20,
  MAX_TEMPLATES: 40,
  MAX_BLACKLIST_ENTRIES: 500,
  MAX_IMPORT_FILE_BYTES: 1024 * 1024,
  MAX_WIZARD_SANDBOX_CHARS: 2000
});

export const BACKUP_CRYPTO = Object.freeze({
  BACKUP_FORMAT: "pisario-encrypted-backup",
  KEYVAULT_FORMAT: "pisario-sync-keyvault",
  ENVELOPE_VERSION: 1,
  BACKUP_AAD_DOMAIN: "pisario-encrypted-backup:v1",
  KEYVAULT_AAD_DOMAIN: "pisario-sync-keyvault:v1",
  KDF_NAME: "PBKDF2",
  KDF_HASH: "SHA-256",
  PBKDF2_ITERATIONS: 600000,
  MIN_PBKDF2_ITERATIONS: 100000,
  MAX_PBKDF2_ITERATIONS: 5000000,
  CIPHER_NAME: "AES-GCM",
  KEY_LENGTH_BITS: 256,
  TAG_LENGTH_BITS: 128,
  SALT_BYTES: 16,
  IV_BYTES: 12,
  MIN_PASSPHRASE_LENGTH: 10,
  MAX_PASSPHRASE_LENGTH: 1024,
  MAX_PLAINTEXT_BYTES: 2 * 1024 * 1024
});

export const SYNC_KEYS = Object.freeze({
  MANIFEST: "pisario_sync_manifest",
  CHUNK_PREFIX: "pisario_sync_c_",
  KEY_VAULT: "pisario_sync_keyvault"
});

export const SYNC_QUOTA = Object.freeze({
  MANIFEST_FORMAT: "pisario-sync-manifest",
  MANIFEST_VERSION: 1,
  TOTAL_BYTES: 102400,
  ITEM_BYTES: 8192,
  SAFE_CHUNK_DATA_BYTES: 7200,
  MAX_CONFIG_BYTES: 92000,
  MAX_CHUNKS: 16,
  MAX_DECOMPRESSED_BYTES: 512 * 1024
});

export const DNR_RULE_ID_BASE = 2000;
export const DNR_MAX_DYNAMIC_RULES = 50;

export const PROJECT_REPO = Object.freeze({
  slug: "nosmall/pisario",
  url: "https://github.com/nosmall/pisario",
  releasesUrl: "https://github.com/nosmall/pisario/releases",
  latestReleaseApiUrl: "https://api.github.com/repos/nosmall/pisario/releases/latest",
  privacyUrl: "https://github.com/nosmall/pisario/blob/main/PRIVACY.md"
});

export const UPDATE_CONFIG = Object.freeze({
  ALARM_NAME: "pisario-update-check",
  CHECK_INTERVAL_MS: 24 * 60 * 60 * 1000,
  ALARM_PERIOD_MINUTES: 24 * 60,
  FETCH_TIMEOUT_MS: 8000,
  MAX_NOTES_CHARS: 1200,
  BADGE_TEXT: "↑",
  BADGE_BG_COLOR: "#2563eb"
});

export const OPENROUTER_HEADERS = Object.freeze({
  "HTTP-Referer": PROJECT_REPO.url,
  "X-Title": "PisarIO"
});

export const PROFILE_PRESETS = Object.freeze({
  ollama: Object.freeze({
    name: "Lokální Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "gemma3:12b",
    connectTimeoutMs: 1500,
    firstByteTimeoutMs: 8000,
    denyDataCollection: false
  }),
  lmstudio: Object.freeze({
    name: "LM Studio (Lokální)",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    connectTimeoutMs: 1500,
    firstByteTimeoutMs: 8000,
    denyDataCollection: false
  }),
  openrouter: Object.freeze({
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "google/gemini-2.5-flash",
    connectTimeoutMs: 4000,
    firstByteTimeoutMs: 15000,
    denyDataCollection: true
  })
});

export const DEFAULT_TEMPLATES = Object.freeze([
  {
    id: "fix-grammar-cz",
    title: "Opravit češtinu a pravopis",
    instruction:
      "Oprav gramatické chyby, překlepy a interpunkci v českém textu. Zachovej původní tón, smysl i formátování odstavců. Neměň slova, pokud nejsou chybně.",
    profileId: null,
    allowFallback: true,
    temperature: 0.1,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT
  },
  {
    id: "improve-style-cz",
    title: "Vylepšit stylistiku",
    instruction:
      "Uprav text tak, aby zněl přirozeně, čtivě a profesionálně v češtině. Odstraň opakující se slova a kostrbaté formulace, ale zachovej původní sdělení.",
    profileId: null,
    allowFallback: true,
    temperature: 0.3,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT
  },
  {
    id: "translate-smart-cz-en",
    title: "Přeložit (CZ ↔ EN)",
    instruction:
      "Automaticky rozpoznej jazyk textu. Pokud je text česky nebo slovensky, přelož jej do přirozené, rodilé, stylisticky i gramaticky bezchybné angličtiny (natural idiomatic English). Pokud je text anglicky nebo v jiném cizím jazyce, přelož jej do přirozené, čtivé, stylisticky i gramaticky bezchybné češtiny bez otrockých kalků. Zachovej původní tón, smysl i formátování.",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT
  },
  {
    id: "translate-to-cz",
    title: "Přeložit do češtiny",
    instruction:
      "Přelož text z jakéhokoliv jazyka do přirozené, čtivé, stylisticky i gramaticky bezchybné češtiny bez otrockých kalků. Zachovej původní tón, smysl i formátování.",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT
  },
  {
    id: "translate-to-en",
    title: "Přeložit do angličtiny",
    instruction:
      "Přelož text do přirozené, rodilé, stylisticky i gramaticky bezchybné angličtiny (natural idiomatic English). Zachovej původní tón, smysl i formátování.",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT
  },
  {
    id: "shorten-clear",
    title: "Zkrátit a zpřehlednit",
    instruction:
      "Zkrať a zpřehledni text. Vynech vatu, zachovej všechna klíčová fakta a jazyk původního textu.",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT
  }
]);

export const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,
  defaultTemplateId: "fix-grammar-cz",
  readonlyResultMode: READONLY_MODES.POPOVER,
  fallbackChain: ["local-ollama", "cloud-openrouter"],
  profiles: [
    {
      id: "local-ollama",
      name: "Lokální Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "gemma3:12b",
      connectTimeoutMs: 1500,
      firstByteTimeoutMs: 8000,
      denyDataCollection: false,
      enabled: true
    },
    {
      id: "cloud-openrouter",
      name: "OpenRouter (Záložní)",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "",
      model: "google/gemini-2.5-flash",
      connectTimeoutMs: 4000,
      firstByteTimeoutMs: 15000,
      denyDataCollection: true,
      enabled: true
    }
  ],
  templates: DEFAULT_TEMPLATES.map((tpl) => ({ ...tpl })),
  domainBlacklist: ["vault.bitwarden.com", "1password.com"]
});

export function cloneDefaultSettings() {
  return structuredClone(DEFAULT_SETTINGS);
}

export function cloneDefaultTemplates() {
  return DEFAULT_TEMPLATES.map((tpl) => ({ ...tpl }));
}
