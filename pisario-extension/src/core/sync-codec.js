/**
 * Čistá logika (Pure Core) pro kódování, chunkování, kvóty, kompresi a kontrolu integrity
 * dat ukládaných do chrome.storage.sync.
 *
 * Bezpečnostní invariant: Čitelné API klíče se do sync payloadu NIKDY neukládají.
 */
import { SYNC_KEYS, SYNC_QUOTA } from "./defaults.js";
import { base64ToBytes, bytesToBase64 } from "./backup-crypto.js";
import { mergeImportedSettings, normalizeSettings } from "./config-schema.js";
import { validateProfileBaseUrl } from "./domain-utils.js";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const VALID_ENCODINGS = new Set(["utf8-base64", "gzip-base64"]);
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export class SyncCodecError extends Error {
  constructor(message, code = "SYNC_CODEC_ERROR") {
    super(message);
    this.name = "SyncCodecError";
    this.code = code;
  }
}

export function utf8ByteLength(str) {
  return TEXT_ENCODER.encode(String(str ?? "")).byteLength;
}

/**
 * Spočítá přesnou velikost jedné položky dle pravidel chrome.storage.sync:
 * UTF8(key) + UTF8(JSON.stringify(value)).
 */
export function measureSyncItemBytes(key, value) {
  if (value === undefined) {
    return 0;
  }
  return utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value));
}

export function measureSyncRecordsBytes(records) {
  if (!records || typeof records !== "object") {
    return 0;
  }
  let total = 0;
  for (const [key, value] of Object.entries(records)) {
    total += measureSyncItemBytes(key, value);
  }
  return total;
}

export function getSyncChunkKey(index) {
  return `${SYNC_KEYS.CHUNK_PREFIX}${index}`;
}

export function isSyncChunkKey(key) {
  if (typeof key !== "string" || !key.startsWith(SYNC_KEYS.CHUNK_PREFIX)) {
    return false;
  }
  const suffix = key.slice(SYNC_KEYS.CHUNK_PREFIX.length);
  return /^\d+$/.test(suffix);
}

/**
 * Vytvoří kopii konfigurace určenou pro chrome.storage.sync – kompletně odstraní
 * pole `apiKey` ze všech profilů, aby se klíče nikdy neuložily v čitelné podobě.
 */
export function stripApiKeysForSync(settings) {
  const normalized = normalizeSettings(settings);
  return {
    version: normalized.version,
    defaultTemplateId: normalized.defaultTemplateId,
    readonlyResultMode: normalized.readonlyResultMode,
    outputFormat: normalized.outputFormat,
    selectionPillMode: normalized.selectionPillMode,
    showUsageInOverlay: Boolean(normalized.showUsageInOverlay),
    fallbackChain: [...normalized.fallbackChain],
    profiles: normalized.profiles.map((profile) => {
      const { apiKey: _omitted, ...safeProfile } = profile;
      return safeProfile;
    }),
    templates: normalized.templates.map((tpl) => ({ ...tpl })),
    domainBlacklist: [...normalized.domainBlacklist],
    pillHiddenDomains: [...normalized.pillHiddenDomains]
  };
}

/**
 * Sloučí staženou konfiguraci z chrome.storage.sync se stávajícím lokálním nastavením.
 * Z bezpečnostních důvodů vždy ignoruje případné pole `apiKey` z nešifrovaného syncu
 * a zachovává lokálně uložené API klíče (podle ID profilu nebo normalizovaného Base URL).
 */
export function mergeSyncedSettingsWithLocalKeys(remoteRaw, localSettings) {
  if (!remoteRaw || typeof remoteRaw !== "object" || Array.isArray(remoteRaw)) {
    throw new SyncCodecError("Synchronizovaná data nemají platný formát konfigurace.", "INVALID_DATA");
  }

  const sanitizedRemote = {
    ...remoteRaw,
    profiles: Array.isArray(remoteRaw.profiles)
      ? remoteRaw.profiles.map((profile) => {
          if (!profile || typeof profile !== "object") {
            return profile;
          }
          const { apiKey: _ignored, ...rest } = profile;
          return { ...rest, apiKey: "" };
        })
      : remoteRaw.profiles
  };

  return mergeImportedSettings(sanitizedRemote, localSettings, {
    preserveExistingKeys: true
  });
}

/**
 * Vytáhne neprázdné API klíče z lokálního nastavení pro volitelný E2E šifrovaný Sync trezor.
 */
export function extractKeyVaultEntries(settings) {
  const normalized = normalizeSettings(settings);
  return normalized.profiles
    .filter((profile) => Boolean(profile.apiKey && profile.apiKey.trim()))
    .map((profile) => ({
      profileId: profile.id,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey.trim()
    }));
}

/**
 * Aplikuje dešifrované API klíče ze Sync trezoru do odpovídajících lokálních profilů
 * (nejprve podle ID profilu, jinak podle normalizovaného Base URL).
 */
export function applyKeyVaultEntries(localSettings, keyEntries) {
  const normalized = normalizeSettings(localSettings);
  const validEntries = [];
  const byId = new Map();
  const byBaseUrl = new Map();

  for (const entry of Array.isArray(keyEntries) ? keyEntries : []) {
    const key = typeof entry?.apiKey === "string" ? entry.apiKey.trim() : "";
    if (!key) continue;
    const entryIndex = validEntries.length;
    validEntries.push({ entryIndex, key });

    if (typeof entry.profileId === "string" && entry.profileId.trim()) {
      byId.set(entry.profileId.trim(), { entryIndex, key });
    }
    const urlCheck = validateProfileBaseUrl(entry?.baseUrl);
    if (urlCheck.ok) {
      byBaseUrl.set(urlCheck.normalizedUrl.toLowerCase(), { entryIndex, key });
    }
  }

  const usedEntryIndexes = new Set();
  let appliedCount = 0;

  const updatedProfiles = normalized.profiles.map((profile) => {
    const fromId = byId.get(profile.id);
    if (fromId) {
      usedEntryIndexes.add(fromId.entryIndex);
      appliedCount += 1;
      return { ...profile, apiKey: fromId.key };
    }
    const urlCheck = validateProfileBaseUrl(profile.baseUrl);
    const normalizedUrl = urlCheck.ok ? urlCheck.normalizedUrl.toLowerCase() : "";
    const fromUrl = normalizedUrl ? byBaseUrl.get(normalizedUrl) : null;
    if (fromUrl) {
      usedEntryIndexes.add(fromUrl.entryIndex);
      appliedCount += 1;
      return { ...profile, apiKey: fromUrl.key };
    }
    return profile;
  });

  return {
    settings: normalizeSettings({ ...normalized, profiles: updatedProfiles }),
    appliedCount,
    unmatchedCount: validEntries.length - usedEntryIndexes.size
  };
}

export async function sha256Hex(bytes, { cryptoImpl = globalThis.crypto } = {}) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await cryptoImpl.subtle.digest("SHA-256", view);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function compressGzipBytes(inputBytes) {
  if (typeof globalThis.CompressionStream !== "function") {
    return null;
  }
  const stream = new Blob([inputBytes]).stream().pipeThrough(new CompressionStream("gzip"));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Bezpečná dekomprese GZIP s pevným limitem výstupní velikosti (ochrana proti gzip bombě).
 */
async function decompressGzipBytes(compressedBytes, maxOutputBytes = SYNC_QUOTA.MAX_DECOMPRESSED_BYTES) {
  if (typeof globalThis.DecompressionStream !== "function") {
    throw new SyncCodecError("Dekomprese GZIP není v tomto prostředí podporována.", "NO_DECOMPRESSION");
  }
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const parts = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxOutputBytes) {
        await reader.cancel();
        throw new SyncCodecError("Dekomprimovaná synchronizační data překračují povolený limit.", "DECOMPRESS_LIMIT");
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

/**
 * Zabalí konfiguraci (bez API klíčů) do chunkovaných záznamů připravených pro `chrome.storage.sync.set()`.
 * Ověřuje limity na položku (8 KB) i celkovou kvótu (100 KB) ještě před samotným zápisem.
 */
export async function encodeSettingsToSyncRecords(
  settings,
  {
    deviceId,
    revision,
    updatedAt = new Date().toISOString(),
    compress = true,
    reservedBytes = 0,
    cryptoImpl = globalThis.crypto
  } = {}
) {
  const safePayload = stripApiKeysForSync(settings);
  const rawJson = JSON.stringify(safePayload);
  const rawBytes = TEXT_ENCODER.encode(rawJson);
  const payloadHash = await sha256Hex(rawBytes, { cryptoImpl });

  let chosenBytes = rawBytes;
  let encoding = "utf8-base64";

  if (compress) {
    try {
      const compressed = await compressGzipBytes(rawBytes);
      if (compressed && compressed.byteLength < rawBytes.byteLength) {
        chosenBytes = compressed;
        encoding = "gzip-base64";
      }
    } catch {
      // Fallback na nekomprimovaný UTF-8 Base64, pokud komprese selže
    }
  }

  const encoded = bytesToBase64(chosenBytes);
  const chunkSize = SYNC_QUOTA.SAFE_CHUNK_DATA_BYTES;
  const chunks = [];
  for (let offset = 0; offset < encoded.length; offset += chunkSize) {
    chunks.push(encoded.slice(offset, offset + chunkSize));
  }
  if (chunks.length === 0) {
    chunks.push("");
  }

  if (chunks.length > SYNC_QUOTA.MAX_CHUNKS) {
    throw new SyncCodecError(
      `Konfigurace přesahuje maximální kapacitu synchronizace (${chunks.length}/${SYNC_QUOTA.MAX_CHUNKS} bloků). Zkrať některé šablony nebo vypni synchronizaci.`,
      "QUOTA_EXCEEDED"
    );
  }

  const safeDeviceId = String(deviceId ?? "").trim() || "unknown-device";
  const safeRevision =
    String(revision ?? "").trim() || `rev-${Date.now().toString(36)}-${payloadHash.slice(0, 8)}`;

  const manifest = {
    format: SYNC_QUOTA.MANIFEST_FORMAT,
    version: SYNC_QUOTA.MANIFEST_VERSION,
    revision: safeRevision,
    updatedAt,
    deviceId: safeDeviceId,
    encoding,
    chunkCount: chunks.length,
    sha256: payloadHash
  };

  const records = {
    [SYNC_KEYS.MANIFEST]: manifest
  };
  const chunkKeys = [];
  chunks.forEach((chunkData, index) => {
    const key = getSyncChunkKey(index);
    records[key] = chunkData;
    chunkKeys.push(key);
  });

  for (const [key, value] of Object.entries(records)) {
    const itemBytes = measureSyncItemBytes(key, value);
    if (itemBytes > SYNC_QUOTA.ITEM_BYTES) {
      throw new SyncCodecError(
        `Položka synchronizace "${key}" překračuje limit prohlížeče (${itemBytes} / ${SYNC_QUOTA.ITEM_BYTES} B).`,
        "QUOTA_EXCEEDED"
      );
    }
  }

  const configBytes = measureSyncRecordsBytes(records);
  const maxAllowed = Math.min(
    SYNC_QUOTA.MAX_CONFIG_BYTES,
    Math.max(0, SYNC_QUOTA.TOTAL_BYTES - Math.max(0, reservedBytes) - 1024)
  );
  if (configBytes > maxAllowed) {
    const usedKb = (configBytes / 1024).toFixed(1);
    const maxKb = (maxAllowed / 1024).toFixed(1);
    throw new SyncCodecError(
      `Konfigurace je příliš velká pro chrome.storage.sync (${usedKb} KB z max. ${maxKb} KB). Zkrať dlouhé šablony nebo blacklist.`,
      "QUOTA_EXCEEDED"
    );
  }

  return {
    records,
    manifest,
    chunkKeys,
    totalBytes: configBytes,
    payloadHash
  };
}

function validateSyncManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return "Chybí platný manifest synchronizace.";
  }
  if (manifest.format !== SYNC_QUOTA.MANIFEST_FORMAT) {
    return "Neznámý formát synchronizačního manifestu.";
  }
  if (manifest.version !== SYNC_QUOTA.MANIFEST_VERSION) {
    return `Nepodporovaná verze synchronizačního formátu (${String(manifest.version)}).`;
  }
  if (!VALID_ENCODINGS.has(manifest.encoding)) {
    return "Nepodporované kódování synchronizačních dat.";
  }
  if (
    !Number.isInteger(manifest.chunkCount) ||
    manifest.chunkCount < 1 ||
    manifest.chunkCount > SYNC_QUOTA.MAX_CHUNKS
  ) {
    return "Neplatný počet synchronizačních bloků v manifestu.";
  }
  if (typeof manifest.sha256 !== "string" || !SHA256_HEX_PATTERN.test(manifest.sha256)) {
    return "Chybí platný kontrolní součet SHA-256 v manifestu.";
  }
  if (typeof manifest.revision !== "string" || !manifest.revision.trim()) {
    return "Chybí identifikátor revize v manifestu.";
  }
  return null;
}

/**
 * Rekonstruuje a ověří konfiguraci ze záznamů načtených z `chrome.storage.sync`.
 * Při postupném doručování bloků (neúplný stav nebo nesoulad SHA-256) vrací `status: "incomplete"`,
 * takže nikdy nepoškodí lokální data.
 */
export async function decodeSyncRecordsToSettings(
  syncItems,
  { cryptoImpl = globalThis.crypto } = {}
) {
  if (!syncItems || typeof syncItems !== "object" || !(SYNC_KEYS.MANIFEST in syncItems)) {
    return { status: "empty" };
  }

  const manifest = syncItems[SYNC_KEYS.MANIFEST];
  if (manifest === undefined || manifest === null) {
    return { status: "empty" };
  }

  const manifestError = validateSyncManifest(manifest);
  if (manifestError) {
    return { status: "invalid", reason: manifestError };
  }

  const chunkParts = [];
  for (let i = 0; i < manifest.chunkCount; i += 1) {
    const chunkKey = getSyncChunkKey(i);
    const chunkValue = syncItems[chunkKey];
    if (typeof chunkValue !== "string") {
      return {
        status: "incomplete",
        reason: `Chybí blok synchronizace #${i + 1} z ${manifest.chunkCount}.`,
        manifest
      };
    }
    chunkParts.push(chunkValue);
  }

  let binaryBytes;
  try {
    binaryBytes = base64ToBytes(chunkParts.join(""));
  } catch {
    return {
      status: "incomplete",
      reason: "Bloky synchronizace zatím netvoří kompletní Base64 sekvenci.",
      manifest
    };
  }

  let rawBytes;
  if (manifest.encoding === "gzip-base64") {
    try {
      rawBytes = await decompressGzipBytes(binaryBytes, SYNC_QUOTA.MAX_DECOMPRESSED_BYTES);
    } catch (err) {
      if (err instanceof SyncCodecError && err.code === "DECOMPRESS_LIMIT") {
        return { status: "invalid", reason: err.message, manifest };
      }
      return {
        status: "incomplete",
        reason: "Komprimovaná synchronizační data zatím nejsou kompletní.",
        manifest
      };
    }
  } else {
    rawBytes = binaryBytes;
  }

  const actualHash = await sha256Hex(rawBytes, { cryptoImpl });
  if (actualHash !== manifest.sha256) {
    return {
      status: "incomplete",
      reason: "Kontrolní součet bloků synchronizace zatím neodpovídá manifestu.",
      manifest
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(TEXT_DECODER.decode(rawBytes));
  } catch {
    return {
      status: "invalid",
      reason: "Synchronizovaný obsah neobsahuje platný JSON.",
      manifest
    };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (!Array.isArray(parsed.profiles) &&
      !Array.isArray(parsed.templates) &&
      !Array.isArray(parsed.domainBlacklist) &&
      !Array.isArray(parsed.pillHiddenDomains))
  ) {
    return {
      status: "invalid",
      reason: "Synchronizovaná data neobsahují platné sekce konfigurace PísařIO.",
      manifest
    };
  }

  return {
    status: "ok",
    settings: stripApiKeysForSync(parsed),
    manifest,
    payloadHash: actualHash
  };
}
