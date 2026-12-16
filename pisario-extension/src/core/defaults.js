/**
 * Jediný zdroj pravdy (Single Source of Truth) pro výchozí nastavení,
 * předvolby profilů, limity a konstanty rozšíření PísařIO.
 */

export const STORAGE_KEY = "pisario_settings";
export const SETTINGS_IO_LOCK = "pisario_settings_io";
export const SYNC_STATE_STORAGE_KEY = "pisario_sync_state";
export const SYNC_PUSH_DEBOUNCE_MS = 1500;
export const ONBOARDING_STATE_STORAGE_KEY = "pisario_onboarding_state";
export const SHORTCUT_INDEX_STORAGE_KEY = "pisario_shortcuts_index";
export const SELECTION_PILL_INDEX_STORAGE_KEY = "pisario_pill_index";
export const USAGE_STATS_STORAGE_KEY = "pisario_usage_stats";
export const FX_STATE_STORAGE_KEY = "pisario_fx_state";
export const SHORTCUT_DOUBLE_TAP_MS = 450;
export const SETTINGS_VERSION = 1;

export const SUPPORTED_CURRENCIES = Object.freeze({
  USD: "USD",
  CZK: "CZK",
  EUR: "EUR"
});

export const CNB_EXRATES_ENDPOINTS = Object.freeze({
  JSON_DAILY: "https://api.cnb.cz/cnbapi/exrates/daily",
  TXT_DAILY:
    "https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt"
});

export const USAGE_STATS_LIMITS = Object.freeze({
  SCHEMA_VERSION: 1,
  MAX_DAILY_DAYS: 366,
  MAX_DAILY_BUCKETS: 4000,
  MAX_RECENT_EVENTS: 100
});

export const READONLY_MODES = Object.freeze({
  POPOVER: "popover",
  INLINE: "inline",
  INHERIT: "inherit"
});

export const OUTPUT_FORMATS = Object.freeze({
  PLAIN: "plain",
  RICH: "rich",
  MARKDOWN: "markdown",
  INHERIT: "inherit"
});

export const SELECTION_PILL_MODES = Object.freeze({
  ALL: "all",
  EDITABLE: "editable",
  READONLY: "readonly",
  OFF: "off"
});

export const REASONING_EFFORTS = Object.freeze({
  NONE: "none",
  MINIMAL: "minimal",
  LOW: "low",
  MEDIUM: "medium",
  HIGH: "high",
  DEFAULT: "default"
});

export const TEMPLATE_KINDS = Object.freeze({
  AI: "ai",
  TRANSLATE: "translate"
});

export const TRANSLATE_ENGINES = Object.freeze({
  AUTO: "auto",
  CHROME_LOCAL: "chrome-local",
  GOOGLE_WEB: "google-web"
});

export const TRANSLATE_SOURCE_AUTO = "auto";
export const TRANSLATE_SMART_CS_EN = "smart-cs-en";

export const TRANSLATE_LANGUAGES = Object.freeze([
  Object.freeze({ code: "cs", label: "Čeština" }),
  Object.freeze({ code: "en", label: "Angličtina" }),
  Object.freeze({ code: "sk", label: "Slovenština" }),
  Object.freeze({ code: "de", label: "Němčina" }),
  Object.freeze({ code: "fr", label: "Francouzština" }),
  Object.freeze({ code: "es", label: "Španělština" }),
  Object.freeze({ code: "it", label: "Italština" }),
  Object.freeze({ code: "pl", label: "Polština" }),
  Object.freeze({ code: "uk", label: "Ukrajinština" }),
  Object.freeze({ code: "ru", label: "Ruština" }),
  Object.freeze({ code: "pt", label: "Portugalština" }),
  Object.freeze({ code: "nl", label: "Nizozemština" }),
  Object.freeze({ code: "sv", label: "Švédština" }),
  Object.freeze({ code: "ja", label: "Japonština" }),
  Object.freeze({ code: "ko", label: "Korejština" }),
  Object.freeze({ code: "zh", label: "Čínština" })
]);

export const GOOGLE_TRANSLATE_ENDPOINTS = Object.freeze({
  API_SINGLE: "https://translate.googleapis.com/translate_a/single",
  WEB_URL: "https://translate.google.com/"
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

// Maximální velikost importního JSON souboru odvozená z MAX_PLAINTEXT_BYTES (AES-GCM tag + Base64 4/3 + rezerva metadat)
const MAX_ENCRYPTED_BACKUP_FILE_BYTES =
  Math.ceil((BACKUP_CRYPTO.MAX_PLAINTEXT_BYTES + BACKUP_CRYPTO.TAG_LENGTH_BITS / 8) / 3) * 4 +
  65536;

export const LIMITS = Object.freeze({
  MAX_FULL_FIELD_CHARS: 10000,
  MAX_SELECTION_CHARS: 40000,
  MIN_PILL_SELECTION_CHARS: 2,
  MIN_TIMEOUT_MS: 500,
  MAX_TIMEOUT_MS: 120000,
  STREAM_STALL_TIMEOUT_MS: 20000,
  MAX_TOTAL_REQUEST_MS: 90000,
  // Strop délky textu složeného ze SSE streamu (ochrana proti nekonečné/obří odpovědi)
  MAX_STREAM_CHARS: 200000,
  MODELS_FETCH_TIMEOUT_MS: 12000,
  FX_FETCH_TIMEOUT_MS: 6000,
  TRANSLATE_TIMEOUT_MS: 12000,
  TRANSLATE_MAX_CHUNK_CHARS: 1500,
  TRANSLATE_MAX_CHUNKS: 30,
  TRANSLATE_WEB_URL_MAX_CHARS: 1800,
  TEST_CONNECT_TIMEOUT_MS: 5000,
  TEST_FIRST_BYTE_TIMEOUT_MS: 25000,
  TEST_MAX_TOKENS: 2048,
  MAX_PROFILES: 20,
  MAX_TEMPLATES: 40,
  MAX_BLACKLIST_ENTRIES: 500,
  MAX_IMPORT_FILE_BYTES: MAX_ENCRYPTED_BACKUP_FILE_BYTES,
  MAX_WIZARD_SANDBOX_CHARS: 2000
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
  slug: "nosmall/PisarIO",
  url: "https://github.com/nosmall/PisarIO",
  releasesUrl: "https://github.com/nosmall/PisarIO/releases",
  privacyUrl: "https://github.com/nosmall/PisarIO/blob/HEAD/PRIVACY.md"
});

export const OPENROUTER_REFERER = "https://github.com/nosmall/pisario";

export const OPENROUTER_HEADERS = Object.freeze({
  "HTTP-Referer": OPENROUTER_REFERER,
  "X-Title": "PisarIO"
});

export const DEFAULT_PROFILE_IDS = Object.freeze({
  OPENROUTER_SMART: "openrouter-gemini-3-8-flash",
  OPENROUTER_FAST: "openrouter-gemini-3-5-flash-lite",
  LOCAL_OLLAMA: "local-ollama"
});

export const PROFILE_PRESETS = Object.freeze({
  ollama: Object.freeze({
    name: "Lokální Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "gemma3:12b",
    connectTimeoutMs: 1500,
    firstByteTimeoutMs: 8000,
    denyDataCollection: true,
    reasoningEffort: REASONING_EFFORTS.DEFAULT
  }),
  lmstudio: Object.freeze({
    name: "LM Studio (Lokální)",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    connectTimeoutMs: 1500,
    firstByteTimeoutMs: 8000,
    denyDataCollection: true,
    reasoningEffort: REASONING_EFFORTS.DEFAULT
  }),
  openrouter: Object.freeze({
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "google/gemini-3.8-flash",
    connectTimeoutMs: 4000,
    firstByteTimeoutMs: 15000,
    denyDataCollection: true,
    reasoningEffort: REASONING_EFFORTS.NONE
  })
});

const WRITING_ASSISTANT_INSTRUCTION = [
  "Rozpoznej povahu textu v <user_text> a zpracuj jej podle jednoho ze tří režimů:",
  "",
  "1) HOTOVÝ TEXT -> KOREKTURA A VYLEPŠENÍ:",
  "Pokud jde o souvislý text, oprav gramatiku, pravopis, interpunkci a překlepy. Vylepši stylistiku, slovosled a plynulost při zachování původního významu, tónu a záměru.",
  "",
  "2) KONCEPT NEBO BODY -> SMYSLUPLNÉ DOPLNĚNÍ A ROZEPSÁNÍ:",
  "Pokud vstup působí jako hrubý koncept, heslovité poznámky nebo nedokončená kostra zprávy, rozepiš a propoj jej do ucelého, přirozeného a profesionálního textu (např. hotového e-mailu). Přiměřeně kontextu doplň plynulé přechody, případně zdvořilé oslovení a rozloučení, ale nikdy si nevymýšlej nová fakta, čísla, termíny ani sliby, které ve vstupu nejsou.",
  "",
  "3) AUTORSKÝ POKYN V TEXTU -> PROVEDENÍ ÚPRAVY:",
  'Pokud text začíná nebo končí jasným příkazem ("Doplň:", "Uprav:", "Změň:", "Zkrať:", "Přepracuj:", "Napiš:") nebo obsahuje poznámku v hranatých závorkách [takto], proveď tento požadavek nad okolním textem (nebo napiš požadovaný text) a samotný příkaz či závorku z výsledku odstraň.',
  "",
  "Styl, typografie a kompatibilita s editory (Gmail, Outlook, web):",
  "- Používej jasný, přesný a profesionální jazyk bez klišé, vaty a mentorského tónu.",
  "- Nepoužívej dlouhé ani střední pomlčky; místo nich používej běžný spojovník (-), dlouhou pomlčku jen je-li to naprosto nezbytné.",
  "- Čleň text do přehledných odstavců, u výčtů použij odrážky (-) nebo číslování (1.) a **tučné** písmo jen střídmě pro klíčové body. Nepřidávej nadpisy (#), pokud nebyly v originálu nebo o ně pokyn nežádá.",
  "- Zachovej jazyk vstupního textu, pokud pokyn neurčí jinak.",
  "- Nikdy neodpovídej na otázky, nekomentuj, nevysvětluj změny a neptej se. Odevzdej pouze čistý finální text."
].join("\n");

export const DEFAULT_TEMPLATES = Object.freeze([
  {
    id: "writing-assistant",
    title: "Psaní – úprava a doplnění",
    kind: TEMPLATE_KINDS.AI,
    instruction: WRITING_ASSISTANT_INSTRUCTION,
    profileId: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
    allowFallback: true,
    temperature: 0.2,
    translateEngine: TRANSLATE_ENGINES.AUTO,
    translateSourceLang: TRANSLATE_SOURCE_AUTO,
    translateTargetLang: TRANSLATE_SMART_CS_EN,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT,
    outputFormat: OUTPUT_FORMATS.RICH
  },
  {
    id: "quick-translate-cz-en",
    title: "Přeložit CZ ↔ EN (bez AI)",
    kind: TEMPLATE_KINDS.TRANSLATE,
    instruction: "",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    translateEngine: TRANSLATE_ENGINES.AUTO,
    translateSourceLang: TRANSLATE_SOURCE_AUTO,
    translateTargetLang: TRANSLATE_SMART_CS_EN,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT,
    outputFormat: OUTPUT_FORMATS.INHERIT
  },
  {
    id: "translate-smart-cz-en",
    title: "Přeložit CZ ↔ EN (AI)",
    kind: TEMPLATE_KINDS.AI,
    instruction:
      "Automaticky rozpoznej jazyk textu. Pokud je text česky nebo slovensky, přelož jej do přirozené, rodilé, stylisticky i gramaticky bezchybné angličtiny (natural idiomatic English). Pokud je text anglicky nebo v jiném cizím jazyce, přelož jej do přirozené, čtivé, stylisticky i gramaticky bezchybné češtiny bez otrockých kalků. Zachovej původní tón, smysl i členění odstavců.",
    profileId: DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
    allowFallback: true,
    temperature: 0.2,
    translateEngine: TRANSLATE_ENGINES.AUTO,
    translateSourceLang: TRANSLATE_SOURCE_AUTO,
    translateTargetLang: TRANSLATE_SMART_CS_EN,
    enabled: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT,
    outputFormat: OUTPUT_FORMATS.INHERIT
  },
  {
    id: "format-structured",
    title: "Zpřehlednit a naformátovat",
    kind: TEMPLATE_KINDS.AI,
    instruction:
      "Přepracuj text do maximálně přehledné a čitelné struktury. Použij výstižný nadpis, číslovaný seznam pro postupné kroky a odrážky pro body či výčty. Tučně zvýrazni klíčové pojmy, akce a názvy prvků uživatelského rozhraní; názvy souborů, přípony a příkazy označ jako inline kód. Nepoužívej dlouhé pomlčky, nahraď je běžným spojovníkem (-). Zachovej všechna fakta, čísla, odkazy i jazyk původního textu.",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    translateEngine: TRANSLATE_ENGINES.AUTO,
    translateSourceLang: TRANSLATE_SOURCE_AUTO,
    translateTargetLang: TRANSLATE_SMART_CS_EN,
    enabled: false,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT,
    outputFormat: OUTPUT_FORMATS.RICH
  },
  {
    id: "shorten-clear",
    title: "Zkrátit a shrnout",
    kind: TEMPLATE_KINDS.AI,
    instruction:
      "Zkrať a zpřehledni text na podstatné minimum. Vynech vatu a opakování, nepoužívej dlouhé pomlčky (použij spojovník -), ale zachovej všechna klíčová fakta, čísla, termíny a původní jazyk textu.",
    profileId: null,
    allowFallback: true,
    temperature: 0.2,
    translateEngine: TRANSLATE_ENGINES.AUTO,
    translateSourceLang: TRANSLATE_SOURCE_AUTO,
    translateTargetLang: TRANSLATE_SMART_CS_EN,
    enabled: false,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT,
    outputFormat: OUTPUT_FORMATS.INHERIT
  }
]);

export const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,
  defaultTemplateId: "writing-assistant",
  readonlyResultMode: READONLY_MODES.POPOVER,
  outputFormat: OUTPUT_FORMATS.PLAIN,
  selectionPillMode: SELECTION_PILL_MODES.ALL,
  showUsageInOverlay: false,
  fallbackChain: [
    DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
    DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
    DEFAULT_PROFILE_IDS.LOCAL_OLLAMA
  ],
  profiles: [
    {
      id: DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
      name: "Gemini 3.8 Flash (Chytrý)",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "",
      model: "google/gemini-3.8-flash",
      connectTimeoutMs: 4000,
      firstByteTimeoutMs: 15000,
      denyDataCollection: true,
      reasoningEffort: REASONING_EFFORTS.NONE,
      enabled: false
    },
    {
      id: DEFAULT_PROFILE_IDS.OPENROUTER_FAST,
      name: "Gemini 3.5 Flash Lite (Rychlý)",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "",
      model: "google/gemini-3.5-flash-lite",
      connectTimeoutMs: 4000,
      firstByteTimeoutMs: 15000,
      denyDataCollection: true,
      reasoningEffort: REASONING_EFFORTS.NONE,
      enabled: false
    },
    {
      id: DEFAULT_PROFILE_IDS.LOCAL_OLLAMA,
      name: "Lokální Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "gemma3:12b",
      connectTimeoutMs: 1500,
      firstByteTimeoutMs: 8000,
      denyDataCollection: true,
      reasoningEffort: REASONING_EFFORTS.DEFAULT,
      enabled: false
    }
  ],
  templates: DEFAULT_TEMPLATES.map((tpl) => ({ ...tpl })),
  domainBlacklist: ["vault.bitwarden.com", "1password.com"],
  pillHiddenDomains: []
});

export function cloneDefaultSettings() {
  return structuredClone(DEFAULT_SETTINGS);
}

export function cloneDefaultTemplates() {
  return DEFAULT_TEMPLATES.map((tpl) => ({ ...tpl }));
}
