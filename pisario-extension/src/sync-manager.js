/**
 * Správce synchronizace PísařIO nad chrome.storage.sync + chrome.storage.local.
 *
 * Bezpečnostní a spolehlivostní principy:
 * - Opt-in přepínač (`enabled: false` ve výchozím stavu), uložený lokálně pro každé zařízení.
 * - Čitelné API klíče se do chrome.storage.sync NIKDY neukládají (zůstávají v chrome.storage.local).
 * - Volitelný E2E šifrovaný trezor API klíčů (AES-256-GCM + PBKDF2-SHA256); heslo se nikam neukládá.
 * - Chunkování s GZIP kompresí, kontrolou kvót (8 KB/položka, 100 KB celkem) a SHA-256 integritou.
 * - Prevence echo smyček (deviceId + revision + payloadHash) a serializace přes Web Locks API.
 */
import {
  BACKUP_CRYPTO,
  STORAGE_KEY,
  SYNC_KEYS,
  SYNC_QUOTA,
  SYNC_STATE_STORAGE_KEY,
  cloneDefaultSettings
} from "./core/defaults.js";
import { normalizeSettings } from "./core/config-schema.js";
import {
  decryptKeyVault,
  encryptKeyVault,
  isEncryptedEnvelope
} from "./core/backup-crypto.js";
import {
  SyncCodecError,
  applyKeyVaultEntries,
  decodeSyncRecordsToSettings,
  encodeSettingsToSyncRecords,
  extractKeyVaultEntries,
  isSyncChunkKey,
  measureSyncItemBytes,
  measureSyncRecordsBytes,
  mergeSyncedSettingsWithLocalKeys
} from "./core/sync-codec.js";

const LOCK_NAME = "pisario_sync_io";

function generateDeviceId(cryptoImpl) {
  if (typeof cryptoImpl?.randomUUID === "function") {
    return `dev-${cryptoImpl.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  cryptoImpl.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `dev-${hex}`;
}

function normalizeSyncState(raw, fallbackDeviceId) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: Boolean(src.enabled),
    deviceId:
      typeof src.deviceId === "string" && src.deviceId.trim()
        ? src.deviceId.trim()
        : fallbackDeviceId,
    lastAppliedRevision:
      typeof src.lastAppliedRevision === "string" && src.lastAppliedRevision
        ? src.lastAppliedRevision
        : null,
    lastPayloadHash:
      typeof src.lastPayloadHash === "string" && src.lastPayloadHash
        ? src.lastPayloadHash
        : null,
    lastSyncedAt:
      typeof src.lastSyncedAt === "string" && src.lastSyncedAt ? src.lastSyncedAt : null,
    lastDirection:
      src.lastDirection === "push" || src.lastDirection === "pull" ? src.lastDirection : null,
    lastError: typeof src.lastError === "string" && src.lastError ? src.lastError : null
  };
}

/**
 * Tovární funkce umožňující plnou injektáž `storageLocal` / `storageSync` pro testy v Node.js
 * i přímé nasazení nad `chrome.storage` v rozšíření.
 */
export function createSyncManager({
  getStorageLocal = () => globalThis.chrome?.storage?.local ?? null,
  getStorageSync = () => globalThis.chrome?.storage?.sync ?? null,
  cryptoImpl = globalThis.crypto,
  useWebLocks = true
} = {}) {
  let localQueue = Promise.resolve();

  function withSyncLock(task) {
    const runTask = () => Promise.resolve().then(task);
    if (
      useWebLocks &&
      typeof globalThis.navigator !== "undefined" &&
      typeof globalThis.navigator?.locks?.request === "function"
    ) {
      return globalThis.navigator.locks.request(LOCK_NAME, runTask);
    }
    const next = localQueue.catch(() => {}).then(runTask);
    localQueue = next.catch(() => {});
    return next;
  }

  function requireLocal() {
    const local = getStorageLocal();
    if (!local) {
      throw new SyncCodecError("Úložiště chrome.storage.local není dostupné.", "STORAGE_UNAVAILABLE");
    }
    return local;
  }

  function requireSync() {
    const sync = getStorageSync();
    if (!sync) {
      throw new SyncCodecError(
        "Synchronizační úložiště prohlížeče (chrome.storage.sync) není dostupné.",
        "SYNC_UNAVAILABLE"
      );
    }
    return sync;
  }

  async function readLocalSettings() {
    const local = requireLocal();
    const stored = await local.get(STORAGE_KEY);
    if (!stored?.[STORAGE_KEY]) {
      const initial = cloneDefaultSettings();
      await local.set({ [STORAGE_KEY]: initial });
      return initial;
    }
    return normalizeSettings(stored[STORAGE_KEY]);
  }

  async function writeLocalSettings(settings) {
    const local = requireLocal();
    const normalized = normalizeSettings(settings);
    await local.set({ [STORAGE_KEY]: normalized });
    return normalized;
  }

  async function readSyncStateUnlocked() {
    const local = requireLocal();
    const stored = await local.get(SYNC_STATE_STORAGE_KEY);
    const existing = stored?.[SYNC_STATE_STORAGE_KEY];
    if (existing && typeof existing === "object" && typeof existing.deviceId === "string" && existing.deviceId) {
      return normalizeSyncState(existing, existing.deviceId);
    }
    const initial = normalizeSyncState(existing, generateDeviceId(cryptoImpl));
    await local.set({ [SYNC_STATE_STORAGE_KEY]: initial });
    return initial;
  }

  async function readSyncState() {
    const local = requireLocal();
    const stored = await local.get(SYNC_STATE_STORAGE_KEY);
    const existing = stored?.[SYNC_STATE_STORAGE_KEY];
    if (existing && typeof existing === "object" && typeof existing.deviceId === "string" && existing.deviceId) {
      return normalizeSyncState(existing, existing.deviceId);
    }
    return withSyncLock(() => readSyncStateUnlocked());
  }

  async function patchSyncState(patch) {
    const local = requireLocal();
    const current = await readSyncStateUnlocked();
    const next = normalizeSyncState({ ...current, ...patch }, current.deviceId);
    await local.set({ [SYNC_STATE_STORAGE_KEY]: next });
    return next;
  }

  async function applyDecodedSettingsUnlocked(baseState, decoded) {
    const localSettings = await readLocalSettings();
    const merged = mergeSyncedSettingsWithLocalKeys(decoded.settings, localSettings);
    const saved = normalizeSettings(merged);
    const nextState = normalizeSyncState(
      {
        ...baseState,
        lastAppliedRevision: decoded.manifest.revision,
        lastPayloadHash: decoded.payloadHash,
        lastSyncedAt: new Date().toISOString(),
        lastDirection: "pull",
        lastError: null
      },
      baseState.deviceId
    );
    // Atomický zápis nastavení i sync metadat v jediném volání chrome.storage.local.set
    await requireLocal().set({
      [STORAGE_KEY]: saved,
      [SYNC_STATE_STORAGE_KEY]: nextState
    });
    return {
      settings: saved,
      manifest: decoded.manifest,
      state: nextState
    };
  }

  async function measureTotalSyncBytes(sync, allItems) {
    if (typeof sync.getBytesInUse === "function") {
      try {
        const bytes = await sync.getBytesInUse(null);
        if (typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0) {
          return bytes;
        }
      } catch {
        // Fallback na lokální výpočet
      }
    }
    return measureSyncRecordsBytes(allItems);
  }

  async function getSyncOverview() {
    const state = await readSyncState();
    const sync = getStorageSync();
    if (!sync) {
      return {
        available: false,
        state,
        cloud: {
          hasConfig: false,
          hasAnyConfigKeys: false,
          hasCorruptedConfig: false,
          updatedAt: null,
          revision: null,
          chunkCount: 0,
          encoding: null,
          isFromThisDevice: false,
          hasKeyVault: false,
          keyVaultUpdatedAt: null
        },
        quota: {
          bytesUsed: 0,
          totalBytes: SYNC_QUOTA.TOTAL_BYTES,
          percentUsed: 0
        }
      };
    }

    const allItems = (await sync.get(null)) ?? {};
    const manifest = allItems[SYNC_KEYS.MANIFEST];
    const hasAnyConfigKeys = Object.keys(allItems).some(
      (key) => key === SYNC_KEYS.MANIFEST || isSyncChunkKey(key)
    );
    const hasValidManifest = Boolean(
      manifest &&
        typeof manifest === "object" &&
        !Array.isArray(manifest) &&
        manifest.format === SYNC_QUOTA.MANIFEST_FORMAT &&
        manifest.version === SYNC_QUOTA.MANIFEST_VERSION &&
        Number.isInteger(manifest.chunkCount) &&
        manifest.chunkCount >= 1 &&
        manifest.chunkCount <= SYNC_QUOTA.MAX_CHUNKS
    );
    const keyVault = allItems[SYNC_KEYS.KEY_VAULT];
    const hasKeyVault = isEncryptedEnvelope(keyVault, BACKUP_CRYPTO.KEYVAULT_FORMAT);
    const bytesUsed = await measureTotalSyncBytes(sync, allItems);

    return {
      available: true,
      state,
      cloud: {
        hasConfig: hasValidManifest,
        hasAnyConfigKeys,
        hasCorruptedConfig: hasAnyConfigKeys && !hasValidManifest,
        updatedAt: hasValidManifest && typeof manifest.updatedAt === "string" ? manifest.updatedAt : null,
        revision: hasValidManifest && typeof manifest.revision === "string" ? manifest.revision : null,
        chunkCount: hasValidManifest ? manifest.chunkCount : 0,
        encoding: hasValidManifest && typeof manifest.encoding === "string" ? manifest.encoding : null,
        isFromThisDevice: hasValidManifest && manifest.deviceId === state.deviceId,
        hasKeyVault,
        keyVaultUpdatedAt:
          hasKeyVault && typeof keyVault.createdAt === "string" ? keyVault.createdAt : null
      },
      quota: {
        bytesUsed,
        totalBytes: SYNC_QUOTA.TOTAL_BYTES,
        percentUsed: Math.min(100, Math.round((bytesUsed / SYNC_QUOTA.TOTAL_BYTES) * 100))
      }
    };
  }

  async function pushInternal(settings, { force = false } = {}) {
    const state = await readSyncStateUnlocked();
    if (!state.enabled && !force) {
      return { status: "disabled" };
    }

    const sync = requireSync();
    const currentSettings = settings ? normalizeSettings(settings) : await readLocalSettings();
    const allSync = (await sync.get(null)) ?? {};
    let otherNonConfigBytes = 0;
    for (const [key, value] of Object.entries(allSync)) {
      if (key !== SYNC_KEYS.MANIFEST && !isSyncChunkKey(key)) {
        otherNonConfigBytes += measureSyncItemBytes(key, value);
      }
    }

    let encoded;
    try {
      encoded = await encodeSettingsToSyncRecords(currentSettings, {
        deviceId: state.deviceId,
        reservedBytes: otherNonConfigBytes,
        cryptoImpl
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Nepodařilo se připravit data pro synchronizaci.";
      await patchSyncState({ lastError: msg });
      throw err;
    }

    // Deduplikace: pokud se změnil pouze lokální API klíč a cloud již má totožnou kompletní revizi → nulový zápis
    const cloudManifest = allSync[SYNC_KEYS.MANIFEST];
    const cloudMatchesPayload = Boolean(
      cloudManifest &&
        typeof cloudManifest === "object" &&
        cloudManifest.format === SYNC_QUOTA.MANIFEST_FORMAT &&
        cloudManifest.version === SYNC_QUOTA.MANIFEST_VERSION &&
        cloudManifest.sha256 === encoded.payloadHash &&
        cloudManifest.chunkCount === encoded.chunkKeys.length &&
        encoded.chunkKeys.every((key) => typeof allSync[key] === "string")
    );
    if (!force && cloudMatchesPayload && state.lastPayloadHash === encoded.payloadHash) {
      if (state.lastError) {
        await patchSyncState({ lastError: null });
      }
      return {
        status: "unchanged",
        payloadHash: encoded.payloadHash,
        totalBytes: encoded.totalBytes
      };
    }

    const activeChunkSet = new Set(encoded.chunkKeys);
    const staleKeys = Object.keys(allSync).filter(
      (key) => isSyncChunkKey(key) && !activeChunkSet.has(key)
    );
    const staleBytes = staleKeys.reduce(
      (sum, key) => sum + measureSyncItemBytes(key, allSync[key]),
      0
    );

    // Pokud by ponechání starých přebytečných chunků během sync.set překročilo 100 KB limit,
    // uvolni je ještě před zápisem nové revize; jinak maž až po úspěšném sync.set.
    let staleRemovedBeforeSet = false;
    if (
      staleKeys.length > 0 &&
      encoded.totalBytes + otherNonConfigBytes + staleBytes > SYNC_QUOTA.TOTAL_BYTES
    ) {
      await sync.remove(staleKeys);
      staleRemovedBeforeSet = true;
    }

    try {
      await sync.set(encoded.records);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? `Chyba zápisu do chrome.storage.sync: ${err.message}`
          : "Nepodařilo se zapsat konfiguraci do synchronizace prohlížeče.";
      await patchSyncState({ lastError: msg });
      throw new SyncCodecError(msg, "SYNC_WRITE_FAILED");
    }

    if (staleKeys.length > 0 && !staleRemovedBeforeSet) {
      try {
        await sync.remove(staleKeys);
      } catch {
        // Neúspěšný úklid starých chunků neblokuje úspěšný push
      }
    }

    await patchSyncState({
      lastAppliedRevision: encoded.manifest.revision,
      lastPayloadHash: encoded.payloadHash,
      lastSyncedAt: encoded.manifest.updatedAt,
      lastDirection: "push",
      lastError: null
    });

    return {
      status: "pushed",
      manifest: encoded.manifest,
      payloadHash: encoded.payloadHash,
      totalBytes: encoded.totalBytes
    };
  }

  async function pullInternal({ force = false } = {}) {
    const state = await readSyncStateUnlocked();
    if (!state.enabled && !force) {
      return { status: "disabled" };
    }

    const sync = requireSync();
    const allSync = (await sync.get(null)) ?? {};
    const decoded = await decodeSyncRecordsToSettings(allSync, { cryptoImpl });

    if (decoded.status === "empty") {
      if (state.lastError) {
        await patchSyncState({ lastError: null });
      }
      return { status: "empty" };
    }
    if (decoded.status === "incomplete") {
      return { status: "incomplete", reason: decoded.reason };
    }
    if (decoded.status === "invalid") {
      await patchSyncState({ lastError: decoded.reason });
      return { status: "invalid", reason: decoded.reason };
    }

    if (
      !force &&
      (decoded.manifest.deviceId === state.deviceId ||
        decoded.manifest.revision === state.lastAppliedRevision)
    ) {
      if (state.lastError) {
        await patchSyncState({ lastError: null });
      }
      return { status: "up-to-date", manifest: decoded.manifest };
    }

    const applied = await applyDecodedSettingsUnlocked(state, decoded);
    return {
      status: "applied",
      settings: applied.settings,
      manifest: applied.manifest
    };
  }

  function pushSettingsToSync(settings, opts = {}) {
    return withSyncLock(() => pushInternal(settings, opts));
  }

  function pullSettingsFromSync(opts = {}) {
    return withSyncLock(() => pullInternal(opts));
  }

  function setSyncEnabled(enabled, { preferRemote = true } = {}) {
    return withSyncLock(async () => {
      if (!enabled) {
        const nextState = await patchSyncState({ enabled: false, lastError: null });
        return { enabled: false, action: "disabled", state: nextState };
      }

      const currentState = await readSyncStateUnlocked();
      const sync = requireSync();
      const allSync = (await sync.get(null)) ?? {};
      const decoded = await decodeSyncRecordsToSettings(allSync, { cryptoImpl });

      // Fail-closed: nikdy tiše nepřepisuj poškozená nebo novější nekompatibilní data v cloudu
      if (preferRemote && decoded.status === "invalid") {
        const reason = `${decoded.reason} Pro přepsání použij „Odeslat místní nastavení do cloudu“ nebo „Vymazat cloudovou kopii“.`;
        await patchSyncState({ enabled: false, lastError: reason });
        throw new SyncCodecError(reason, "INVALID_CLOUD_DATA");
      }

      if (preferRemote && decoded.status === "incomplete") {
        await patchSyncState({ enabled: true, lastError: null });
        return {
          enabled: true,
          action: "pending",
          reason: decoded.reason
        };
      }

      if (preferRemote && decoded.status === "ok") {
        const applied = await applyDecodedSettingsUnlocked(
          { ...currentState, enabled: true },
          decoded
        );
        return {
          enabled: true,
          action: "pulled",
          settings: applied.settings,
          manifest: applied.manifest
        };
      }

      await patchSyncState({ enabled: true, lastError: null });
      try {
        const localSettings = await readLocalSettings();
        const pushRes = await pushInternal(localSettings, { force: true });
        return {
          enabled: true,
          action: "pushed",
          settings: localSettings,
          manifest: pushRes.manifest
        };
      } catch (err) {
        await patchSyncState({
          enabled: false,
          lastError: err instanceof Error ? err.message : "Zapnutí synchronizace selhalo."
        });
        throw err;
      }
    });
  }

  function handleSyncStorageChange(changes) {
    if (!changes || typeof changes !== "object") {
      return Promise.resolve({ status: "ignored" });
    }
    const touchesConfig = Object.keys(changes).some(
      (key) => key === SYNC_KEYS.MANIFEST || isSyncChunkKey(key)
    );
    if (!touchesConfig) {
      return Promise.resolve({ status: "ignored" });
    }
    return pullSettingsFromSync({ force: false });
  }

  function clearCloudSyncData({ includeKeyVault = false, disableLocalSync = true } = {}) {
    return withSyncLock(async () => {
      const sync = requireSync();
      const allSync = (await sync.get(null)) ?? {};
      const keysToRemove = Object.keys(allSync).filter(
        (key) =>
          key === SYNC_KEYS.MANIFEST ||
          isSyncChunkKey(key) ||
          (includeKeyVault && key === SYNC_KEYS.KEY_VAULT)
      );

      if (keysToRemove.length > 0) {
        await sync.remove(keysToRemove);
      }

      await patchSyncState({
        ...(disableLocalSync ? { enabled: false } : {}),
        lastAppliedRevision: null,
        lastPayloadHash: null,
        lastError: null
      });

      return { removedCount: keysToRemove.length };
    });
  }

  function uploadEncryptedKeyVault(passphrase, cryptoOpts = {}) {
    return withSyncLock(async () => {
      const sync = requireSync();
      const localSettings = await readLocalSettings();
      const entries = extractKeyVaultEntries(localSettings);
      const envelope = await encryptKeyVault(entries, passphrase, {
        ...cryptoOpts,
        cryptoImpl
      });

      const vaultBytes = measureSyncItemBytes(SYNC_KEYS.KEY_VAULT, envelope);
      if (vaultBytes > SYNC_QUOTA.ITEM_BYTES) {
        throw new SyncCodecError(
          `Šifrovaný trezor API klíčů přesahuje limit jedné položky synchronizace (${vaultBytes} / ${SYNC_QUOTA.ITEM_BYTES} B).`,
          "QUOTA_EXCEEDED"
        );
      }

      const allSync = (await sync.get(null)) ?? {};
      const existingVaultBytes = allSync[SYNC_KEYS.KEY_VAULT]
        ? measureSyncItemBytes(SYNC_KEYS.KEY_VAULT, allSync[SYNC_KEYS.KEY_VAULT])
        : 0;
      const otherBytes = Math.max(0, measureSyncRecordsBytes(allSync) - existingVaultBytes);
      if (otherBytes + vaultBytes > SYNC_QUOTA.TOTAL_BYTES) {
        throw new SyncCodecError(
          "V úložišti chrome.storage.sync není dostatek místa pro šifrovaný trezor API klíčů.",
          "QUOTA_EXCEEDED"
        );
      }

      await sync.set({ [SYNC_KEYS.KEY_VAULT]: envelope });
      return {
        count: entries.length,
        createdAt: envelope.createdAt,
        bytes: vaultBytes
      };
    });
  }

  function unlockEncryptedKeyVault(passphrase, cryptoOpts = {}) {
    return withSyncLock(async () => {
      const sync = requireSync();
      const stored = await sync.get(SYNC_KEYS.KEY_VAULT);
      const envelope = stored?.[SYNC_KEYS.KEY_VAULT];
      if (!envelope) {
        throw new SyncCodecError(
          "V synchronizaci prohlížeče není uložen žádný šifrovaný trezor API klíčů.",
          "VAULT_NOT_FOUND"
        );
      }

      const decrypted = await decryptKeyVault(envelope, passphrase, {
        ...cryptoOpts,
        cryptoImpl
      });

      const localSettings = await readLocalSettings();
      const applied = applyKeyVaultEntries(localSettings, decrypted.keys);
      const saved = await writeLocalSettings(applied.settings);

      return {
        settings: saved,
        appliedCount: applied.appliedCount,
        unmatchedCount: applied.unmatchedCount,
        updatedAt: decrypted.updatedAt
      };
    });
  }

  function deleteEncryptedKeyVault() {
    return withSyncLock(async () => {
      const sync = requireSync();
      await sync.remove(SYNC_KEYS.KEY_VAULT);
      return { deleted: true };
    });
  }

  return {
    getSyncState: readSyncState,
    getSyncOverview,
    pushSettingsToSync,
    pullSettingsFromSync,
    setSyncEnabled,
    handleSyncStorageChange,
    clearCloudSyncData,
    uploadEncryptedKeyVault,
    unlockEncryptedKeyVault,
    deleteEncryptedKeyVault
  };
}

const defaultManager = createSyncManager();

export const getSyncState = (...args) => defaultManager.getSyncState(...args);
export const getSyncOverview = (...args) => defaultManager.getSyncOverview(...args);
export const pushSettingsToSync = (...args) => defaultManager.pushSettingsToSync(...args);
export const pullSettingsFromSync = (...args) => defaultManager.pullSettingsFromSync(...args);
export const setSyncEnabled = (...args) => defaultManager.setSyncEnabled(...args);
export const handleSyncStorageChange = (...args) => defaultManager.handleSyncStorageChange(...args);
export const clearCloudSyncData = (...args) => defaultManager.clearCloudSyncData(...args);
export const uploadEncryptedKeyVault = (...args) => defaultManager.uploadEncryptedKeyVault(...args);
export const unlockEncryptedKeyVault = (...args) => defaultManager.unlockEncryptedKeyVault(...args);
export const deleteEncryptedKeyVault = (...args) => defaultManager.deleteEncryptedKeyVault(...args);
