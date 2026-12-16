/**
 * Čistý kryptografický modul (Pure Core) pro šifrované zálohy a volitelný E2E trezor API klíčů.
 * Využívá výhradně nativní Web Crypto API: PBKDF2-HMAC-SHA256 + AES-256-GCM (128bit tag, AAD).
 * Bez externích závislostí – funguje totožně v prohlížeči (MV3) i v Node.js 20+.
 */
import { BACKUP_CRYPTO, LIMITS } from "./defaults.js";
import { normalizeSettings } from "./config-schema.js";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const BASE64_CHUNK_SIZE = 0x8000;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_CIPHERTEXT_BYTES =
  BACKUP_CRYPTO.MAX_PLAINTEXT_BYTES + BACKUP_CRYPTO.TAG_LENGTH_BITS / 8;
const MAX_CIPHERTEXT_B64_LENGTH = Math.ceil(MAX_CIPHERTEXT_BYTES / 3) * 4;
const MAX_INSPECT_JSON_CHARS = LIMITS.MAX_IMPORT_FILE_BYTES;

export class BackupCryptoError extends Error {
  constructor(message, code = "CRYPTO_ERROR") {
    super(message);
    this.name = "BackupCryptoError";
    this.code = code;
  }
}

function resolveCrypto(cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle || typeof cryptoImpl.getRandomValues !== "function") {
    throw new BackupCryptoError(
      "Web Crypto API není v tomto prostředí dostupné.",
      "WEBCRYPTO_UNAVAILABLE"
    );
  }
  return cryptoImpl;
}

/**
 * Zakóduje Uint8Array do Base64 po bezpečných blocích (bez přetečení zásobníku u velkých polí).
 */
export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let offset = 0; offset < view.length; offset += BASE64_CHUNK_SIZE) {
    const slice = view.subarray(offset, offset + BASE64_CHUNK_SIZE);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Přísně zvaliduje a dekóduje Base64 řetězec na Uint8Array.
 */
export function base64ToBytes(encoded) {
  if (typeof encoded !== "string" || encoded.length === 0) {
    throw new BackupCryptoError("Chybějící nebo neplatná zakódovaná data.", "INVALID_ENVELOPE");
  }
  if (encoded.length % 4 !== 0 || !BASE64_PATTERN.test(encoded)) {
    throw new BackupCryptoError("Poškozené Base64 kódování v šifrovaném souboru.", "INVALID_ENVELOPE");
  }
  let binary;
  try {
    binary = atob(encoded);
  } catch {
    throw new BackupCryptoError("Poškozené Base64 kódování v šifrovaném souboru.", "INVALID_ENVELOPE");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Zvaliduje heslo pro šifrování nebo dešifrování.
 * Mezery uvnitř hesla (např. diceware fráze) se zachovávají beze změny.
 */
export function validatePassphrase(passphrase, { enforceMinLength = true } = {}) {
  if (typeof passphrase !== "string" || passphrase.length === 0 || passphrase.trim().length === 0) {
    throw new BackupCryptoError("Zadej prosím heslo.", "INVALID_PASSPHRASE");
  }
  if (passphrase.length > BACKUP_CRYPTO.MAX_PASSPHRASE_LENGTH) {
    throw new BackupCryptoError(
      `Heslo nesmí přesáhnout ${BACKUP_CRYPTO.MAX_PASSPHRASE_LENGTH} znaků.`,
      "INVALID_PASSPHRASE"
    );
  }
  if (enforceMinLength && passphrase.trim().length < BACKUP_CRYPTO.MIN_PASSPHRASE_LENGTH) {
    throw new BackupCryptoError(
      `Heslo musí mít alespoň ${BACKUP_CRYPTO.MIN_PASSPHRASE_LENGTH} znaků (bez okrajových mezer).`,
      "WEAK_PASSPHRASE"
    );
  }
}

function buildAadBytes({ aadDomain, version, iterations, saltB64 }) {
  const canonical = [
    aadDomain,
    `v${version}`,
    `${BACKUP_CRYPTO.KDF_NAME}-${BACKUP_CRYPTO.KDF_HASH}`,
    String(iterations),
    `${BACKUP_CRYPTO.CIPHER_NAME}-${BACKUP_CRYPTO.KEY_LENGTH_BITS}-${BACKUP_CRYPTO.TAG_LENGTH_BITS}`,
    saltB64
  ].join("|");
  return TEXT_ENCODER.encode(canonical);
}

async function deriveAesGcmKey(cryptoImpl, passphrase, saltBytes, iterations, usages) {
  const baseKey = await cryptoImpl.subtle.importKey(
    "raw",
    TEXT_ENCODER.encode(passphrase),
    BACKUP_CRYPTO.KDF_NAME,
    false,
    ["deriveKey"]
  );

  return cryptoImpl.subtle.deriveKey(
    {
      name: BACKUP_CRYPTO.KDF_NAME,
      hash: BACKUP_CRYPTO.KDF_HASH,
      salt: saltBytes,
      iterations
    },
    baseKey,
    {
      name: BACKUP_CRYPTO.CIPHER_NAME,
      length: BACKUP_CRYPTO.KEY_LENGTH_BITS
    },
    false,
    usages
  );
}

export function isEncryptedEnvelope(value, expectedFormat = BACKUP_CRYPTO.BACKUP_FORMAT) {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      value.format === expectedFormat
  );
}

function assertValidEnvelope(envelope, expectedFormat) {
  if (!isEncryptedEnvelope(envelope, expectedFormat)) {
    throw new BackupCryptoError(
      "Soubor neodpovídá očekávanému formátu šifrované obálky PísařIO.",
      "INVALID_ENVELOPE"
    );
  }

  if (envelope.version !== BACKUP_CRYPTO.ENVELOPE_VERSION) {
    throw new BackupCryptoError(
      `Nepodporovaná verze šifrované zálohy (${String(envelope.version)}).`,
      "UNSUPPORTED_VERSION"
    );
  }

  const kdf = envelope.kdf;
  const cipher = envelope.cipher;
  if (!kdf || typeof kdf !== "object" || !cipher || typeof cipher !== "object") {
    throw new BackupCryptoError("Chybí kryptografická metadata obálky.", "INVALID_ENVELOPE");
  }

  if (kdf.name !== BACKUP_CRYPTO.KDF_NAME || kdf.hash !== BACKUP_CRYPTO.KDF_HASH) {
    throw new BackupCryptoError("Nepodporovaný KDF algoritmus v záloze.", "INVALID_ENVELOPE");
  }

  if (
    !Number.isInteger(kdf.iterations) ||
    kdf.iterations < BACKUP_CRYPTO.MIN_PBKDF2_ITERATIONS ||
    kdf.iterations > BACKUP_CRYPTO.MAX_PBKDF2_ITERATIONS
  ) {
    throw new BackupCryptoError(
      "Počet iterací PBKDF2 v záloze je mimo bezpečný rozsah.",
      "INVALID_ENVELOPE"
    );
  }

  if (
    cipher.name !== BACKUP_CRYPTO.CIPHER_NAME ||
    cipher.keyLength !== BACKUP_CRYPTO.KEY_LENGTH_BITS ||
    cipher.tagLength !== BACKUP_CRYPTO.TAG_LENGTH_BITS
  ) {
    throw new BackupCryptoError("Nepodporovaná šifra v záloze.", "INVALID_ENVELOPE");
  }

  const saltBytes = base64ToBytes(kdf.salt);
  if (saltBytes.byteLength < BACKUP_CRYPTO.SALT_BYTES || saltBytes.byteLength > 64) {
    throw new BackupCryptoError("Neplatná délka soli (salt) v záloze.", "INVALID_ENVELOPE");
  }

  const ivBytes = base64ToBytes(cipher.iv);
  if (ivBytes.byteLength !== BACKUP_CRYPTO.IV_BYTES) {
    throw new BackupCryptoError("Neplatná délka inicializačního vektoru (IV).", "INVALID_ENVELOPE");
  }

  if (
    typeof envelope.ciphertext !== "string" ||
    envelope.ciphertext.length > MAX_CIPHERTEXT_B64_LENGTH
  ) {
    throw new BackupCryptoError(
      "Zašifrovaná data chybí nebo překračují povolenou velikost.",
      "INVALID_ENVELOPE"
    );
  }

  const ciphertextBytes = base64ToBytes(envelope.ciphertext);
  const minCipherBytes = BACKUP_CRYPTO.TAG_LENGTH_BITS / 8;
  if (
    ciphertextBytes.byteLength < minCipherBytes ||
    ciphertextBytes.byteLength > MAX_CIPHERTEXT_BYTES
  ) {
    throw new BackupCryptoError("Zašifrovaná data jsou neúplná nebo poškozená.", "INVALID_ENVELOPE");
  }

  return { saltBytes, ivBytes, ciphertextBytes, iterations: kdf.iterations, saltB64: kdf.salt };
}

/**
 * Zašifruje libovolný JSON-serializovatelný objekt pomocí PBKDF2-SHA256 + AES-256-GCM s AAD.
 */
export async function encryptJsonPayload(
  payload,
  passphrase,
  {
    format = BACKUP_CRYPTO.BACKUP_FORMAT,
    aadDomain = BACKUP_CRYPTO.BACKUP_AAD_DOMAIN,
    iterations = BACKUP_CRYPTO.PBKDF2_ITERATIONS,
    cryptoImpl = globalThis.crypto
  } = {}
) {
  validatePassphrase(passphrase, { enforceMinLength: true });

  if (
    !Number.isInteger(iterations) ||
    iterations < BACKUP_CRYPTO.MIN_PBKDF2_ITERATIONS ||
    iterations > BACKUP_CRYPTO.MAX_PBKDF2_ITERATIONS
  ) {
    throw new BackupCryptoError("Neplatný počet iterací PBKDF2.", "INVALID_ENVELOPE");
  }

  const cryptoApi = resolveCrypto(cryptoImpl);
  const serialized = JSON.stringify(payload);
  if (typeof serialized !== "string") {
    throw new BackupCryptoError("Data nelze serializovat do formátu JSON.", "INVALID_ENVELOPE");
  }
  const plaintextBytes = TEXT_ENCODER.encode(serialized);
  if (plaintextBytes.byteLength > BACKUP_CRYPTO.MAX_PLAINTEXT_BYTES) {
    throw new BackupCryptoError("Data pro zašifrování překračují povolený limit.", "INVALID_ENVELOPE");
  }

  const saltBytes = cryptoApi.getRandomValues(new Uint8Array(BACKUP_CRYPTO.SALT_BYTES));
  const ivBytes = cryptoApi.getRandomValues(new Uint8Array(BACKUP_CRYPTO.IV_BYTES));
  const saltB64 = bytesToBase64(saltBytes);
  const ivB64 = bytesToBase64(ivBytes);
  const additionalData = buildAadBytes({
    aadDomain,
    version: BACKUP_CRYPTO.ENVELOPE_VERSION,
    iterations,
    saltB64
  });

  const aesKey = await deriveAesGcmKey(cryptoApi, passphrase, saltBytes, iterations, ["encrypt"]);
  const encryptedBuffer = await cryptoApi.subtle.encrypt(
    {
      name: BACKUP_CRYPTO.CIPHER_NAME,
      iv: ivBytes,
      tagLength: BACKUP_CRYPTO.TAG_LENGTH_BITS,
      additionalData
    },
    aesKey,
    plaintextBytes
  );

  return {
    format,
    version: BACKUP_CRYPTO.ENVELOPE_VERSION,
    createdAt: new Date().toISOString(),
    kdf: {
      name: BACKUP_CRYPTO.KDF_NAME,
      hash: BACKUP_CRYPTO.KDF_HASH,
      iterations,
      salt: saltB64
    },
    cipher: {
      name: BACKUP_CRYPTO.CIPHER_NAME,
      keyLength: BACKUP_CRYPTO.KEY_LENGTH_BITS,
      iv: ivB64,
      tagLength: BACKUP_CRYPTO.TAG_LENGTH_BITS
    },
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer))
  };
}

/**
 * Dešifruje a autentizuje obálku vytvořenou funkcí `encryptJsonPayload`.
 */
export async function decryptJsonPayload(
  envelope,
  passphrase,
  {
    expectedFormat = BACKUP_CRYPTO.BACKUP_FORMAT,
    aadDomain = BACKUP_CRYPTO.BACKUP_AAD_DOMAIN,
    cryptoImpl = globalThis.crypto
  } = {}
) {
  validatePassphrase(passphrase, { enforceMinLength: false });
  const cryptoApi = resolveCrypto(cryptoImpl);
  const { saltBytes, ivBytes, ciphertextBytes, iterations, saltB64 } = assertValidEnvelope(
    envelope,
    expectedFormat
  );

  const additionalData = buildAadBytes({
    aadDomain,
    version: envelope.version,
    iterations,
    saltB64
  });

  const aesKey = await deriveAesGcmKey(cryptoApi, passphrase, saltBytes, iterations, ["decrypt"]);
  let decryptedBuffer;
  try {
    decryptedBuffer = await cryptoApi.subtle.decrypt(
      {
        name: BACKUP_CRYPTO.CIPHER_NAME,
        iv: ivBytes,
        tagLength: BACKUP_CRYPTO.TAG_LENGTH_BITS,
        additionalData
      },
      aesKey,
      ciphertextBytes
    );
  } catch {
    throw new BackupCryptoError(
      "Nepodařilo se dešifrovat zálohu. Zkontroluj zadané heslo nebo integritu souboru.",
      "DECRYPT_FAILED"
    );
  }

  let jsonText;
  try {
    jsonText = TEXT_DECODER.decode(new Uint8Array(decryptedBuffer));
  } catch {
    throw new BackupCryptoError("Dešifrovaný obsah není platný UTF-8 text.", "DECRYPT_FAILED");
  }

  try {
    return JSON.parse(jsonText);
  } catch {
    throw new BackupCryptoError("Dešifrovaný obsah neobsahuje platný JSON.", "DECRYPT_FAILED");
  }
}

/**
 * Zašifruje kompletní konfiguraci PísařIO včetně API klíčů do obálky pro zálohu do souboru.
 */
export async function encryptSettingsBackup(settings, passphrase, opts = {}) {
  const normalized = normalizeSettings(settings);
  return encryptJsonPayload(normalized, passphrase, {
    ...opts,
    format: BACKUP_CRYPTO.BACKUP_FORMAT,
    aadDomain: BACKUP_CRYPTO.BACKUP_AAD_DOMAIN
  });
}

/**
 * Dešifruje obálku zálohy PísařIO a ověří, že obsahuje objekt konfigurace.
 */
export async function decryptSettingsBackup(envelope, passphrase, opts = {}) {
  const decrypted = await decryptJsonPayload(envelope, passphrase, {
    ...opts,
    expectedFormat: BACKUP_CRYPTO.BACKUP_FORMAT,
    aadDomain: BACKUP_CRYPTO.BACKUP_AAD_DOMAIN
  });
  if (!decrypted || typeof decrypted !== "object" || Array.isArray(decrypted)) {
    throw new BackupCryptoError(
      "Dešifrovaná záloha neobsahuje platný objekt konfigurace PísařIO.",
      "INVALID_ENVELOPE"
    );
  }
  return decrypted;
}

/**
 * Zašifruje seznam API klíčů pro volitelný E2E trezor v chrome.storage.sync.
 * Používá oddělený formát i AAD doménu (ochrana proti křížovému použití se souborovou zálohou).
 */
export async function encryptKeyVault(keyEntries, passphrase, opts = {}) {
  if (!Array.isArray(keyEntries) || keyEntries.length === 0) {
    throw new BackupCryptoError("Žádný profil nemá vyplněný API klíč k zašifrování.", "EMPTY_VAULT");
  }

  const sanitizedEntries = keyEntries
    .filter((entry) => entry && typeof entry.apiKey === "string" && entry.apiKey.trim())
    .map((entry) => ({
      profileId: String(entry.profileId ?? "").trim(),
      baseUrl: String(entry.baseUrl ?? "").trim(),
      apiKey: entry.apiKey.trim()
    }));

  if (sanitizedEntries.length === 0) {
    throw new BackupCryptoError("Žádný profil nemá vyplněný API klíč k zašifrování.", "EMPTY_VAULT");
  }

  return encryptJsonPayload(
    {
      type: "pisario-keyvault-payload",
      version: BACKUP_CRYPTO.ENVELOPE_VERSION,
      updatedAt: new Date().toISOString(),
      keys: sanitizedEntries
    },
    passphrase,
    {
      ...opts,
      format: BACKUP_CRYPTO.KEYVAULT_FORMAT,
      aadDomain: BACKUP_CRYPTO.KEYVAULT_AAD_DOMAIN
    }
  );
}

/**
 * Dešifruje volitelný E2E trezor API klíčů z chrome.storage.sync.
 */
export async function decryptKeyVault(envelope, passphrase, opts = {}) {
  const payload = await decryptJsonPayload(envelope, passphrase, {
    ...opts,
    expectedFormat: BACKUP_CRYPTO.KEYVAULT_FORMAT,
    aadDomain: BACKUP_CRYPTO.KEYVAULT_AAD_DOMAIN
  });

  if (
    !payload ||
    typeof payload !== "object" ||
    payload.type !== "pisario-keyvault-payload" ||
    !Array.isArray(payload.keys)
  ) {
    throw new BackupCryptoError(
      "Dešifrovaný Sync trezor neobsahuje platnou strukturu API klíčů.",
      "INVALID_ENVELOPE"
    );
  }

  const keys = payload.keys
    .filter((entry) => entry && typeof entry.apiKey === "string" && entry.apiKey.trim())
    .map((entry) => ({
      profileId: String(entry.profileId ?? "").trim(),
      baseUrl: String(entry.baseUrl ?? "").trim(),
      apiKey: entry.apiKey.trim()
    }));

  return {
    updatedAt: typeof payload.updatedAt === "string" ? payload.updatedAt : null,
    keys
  };
}

/**
 * Automaticky rozpozná formát importovaného JSON souboru (šifrovaná záloha vs. prostá konfigurace).
 */
export function inspectBackupJsonText(jsonText) {
  const rawText = String(jsonText ?? "");
  // Kontrola velikosti před úpravami řetězce (zamezí alokaci kopie obřího vstupu)
  if (rawText.length > MAX_INSPECT_JSON_CHARS) {
    throw new BackupCryptoError(
      "Importovaný soubor překračuje maximální povolenou velikost.",
      "INVALID_ENVELOPE"
    );
  }
  const normalizedText = rawText.replace(/^\uFEFF/, "");

  let parsed;
  try {
    parsed = JSON.parse(normalizedText);
  } catch {
    throw new BackupCryptoError("Soubor neobsahuje platný formát JSON.", "INVALID_JSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BackupCryptoError(
      "Importovaný soubor neobsahuje platný JSON objekt konfigurace PísařIO.",
      "UNKNOWN_FORMAT"
    );
  }

  if (isEncryptedEnvelope(parsed, BACKUP_CRYPTO.BACKUP_FORMAT)) {
    assertValidEnvelope(parsed, BACKUP_CRYPTO.BACKUP_FORMAT);
    return {
      kind: "encrypted",
      envelope: parsed,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
      iterations: parsed.kdf.iterations
    };
  }

  const hasKnownSection =
    Array.isArray(parsed.profiles) ||
    Array.isArray(parsed.templates) ||
    Array.isArray(parsed.domainBlacklist) ||
    Array.isArray(parsed.pillHiddenDomains);

  if (!hasKnownSection) {
    throw new BackupCryptoError(
      "Importovaný JSON není šifrovaná záloha ani platná konfigurace PísařIO (chybí sekce profiles, templates, domainBlacklist nebo pillHiddenDomains).",
      "UNKNOWN_FORMAT"
    );
  }

  const profileCount = Array.isArray(parsed.profiles) ? parsed.profiles.length : 0;
  const templateCount = Array.isArray(parsed.templates) ? parsed.templates.length : 0;
  const hasApiKeys = Array.isArray(parsed.profiles)
    ? parsed.profiles.some((p) => typeof p?.apiKey === "string" && p.apiKey.trim().length > 0)
    : false;

  return {
    kind: "plain",
    payload: parsed,
    profileCount,
    templateCount,
    hasApiKeys
  };
}
