/**
 * Regresní a hraniční testy pro šifrované zálohy a chrome.storage.sync:
 * - Ochrana proti heslům vycpaným okrajovými mezerami, UTF-8 BOM, DoS velikosti ciphertextu
 * - Fail-closed zapnutí synchronizace při nekompatibilní/poškozené cloudové verzi
 * - Detekce poškozených/osiřelých záznamů v getSyncOverview
 * - Bezpečná deduplikace, uvolnění přebytečných chunků u hranice 100 KB kvóty a čištění lastError
 * - Souběžná inicializace deviceId (getSyncOverview vs. setSyncEnabled)
 *
 * Spuštění: node --test ./tests/backup-sync-regression.test.mjs
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  STORAGE_KEY,
  SYNC_KEYS,
  SYNC_QUOTA,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  BackupCryptoError,
  decryptSettingsBackup,
  encryptJsonPayload,
  encryptSettingsBackup,
  inspectBackupJsonText
} from "../pisario-extension/src/core/backup-crypto.js";
import {
  SyncCodecError,
  getSyncChunkKey,
  measureSyncItemBytes,
  measureSyncRecordsBytes
} from "../pisario-extension/src/core/sync-codec.js";
import { createSyncManager } from "../pisario-extension/src/sync-manager.js";

function createStrictMockStorage({ enforceSyncQuotas = false } = {}) {
  const store = new Map();
  let writeCount = 0;

  return {
    store,
    getWriteCount: () => writeCount,
    async get(keys) {
      if (keys === null || keys === undefined) {
        const out = {};
        for (const [k, v] of store.entries()) {
          out[k] = structuredClone(v);
        }
        return out;
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of keyList) {
        if (store.has(k)) {
          out[k] = structuredClone(store.get(k));
        }
      }
      return out;
    },
    async set(items) {
      if (enforceSyncQuotas) {
        const snapshot = Object.fromEntries(store.entries());
        for (const [k, v] of Object.entries(items)) {
          const itemBytes = measureSyncItemBytes(k, v);
          if (itemBytes > SYNC_QUOTA.ITEM_BYTES) {
            throw new Error(`QUOTA_BYTES_PER_ITEM exceeded for ${k} (${itemBytes} B)`);
          }
          snapshot[k] = v;
        }
        const totalBytes = measureSyncRecordsBytes(snapshot);
        if (totalBytes > SYNC_QUOTA.TOTAL_BYTES) {
          throw new Error(`QUOTA_BYTES exceeded (${totalBytes} B)`);
        }
      }
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
      writeCount += 1;
    },
    async remove(keys) {
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const k of keyList) {
        store.delete(k);
      }
    },
    async getBytesInUse(keys) {
      if (keys === null || keys === undefined) {
        return measureSyncRecordsBytes(Object.fromEntries(store.entries()));
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const subset = {};
      for (const k of keyList) {
        if (store.has(k)) subset[k] = store.get(k);
      }
      return measureSyncRecordsBytes(subset);
    }
  };
}

function makeIncompressibleText(length) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536) {
    crypto.getRandomValues(bytes.subarray(offset, Math.min(length, offset + 65536)));
  }
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] & 63];
  }
  return out;
}

describe("Regresní testy – backup-crypto.js", () => {
  it("odmítne slabá hesla vycpaná okrajovými mezerami, ale zachová diceware fráze s mezerami uvnitř", async () => {
    const settings = cloneDefaultSettings();
    await assert.rejects(
      () => encryptSettingsBackup(settings, "a         ", { iterations: 100000 }),
      (err) => err instanceof BackupCryptoError && err.code === "WEAK_PASSPHRASE"
    );
    await assert.rejects(
      () => encryptSettingsBackup(settings, "   abc12   ", { iterations: 100000 }),
      (err) => err instanceof BackupCryptoError && err.code === "WEAK_PASSPHRASE"
    );

    const diceware = "modra kava slunce";
    const env = await encryptSettingsBackup(settings, diceware, { iterations: 100000 });
    const dec = await decryptSettingsBackup(env, diceware);
    assert.equal(dec.version, 1);
  });

  it("zpracuje UTF-8 BOM v importovaném JSONu, odmítne undefined payload i nadměrný ciphertext", async () => {
    const settings = cloneDefaultSettings();
    const withBomPlain = `\uFEFF${JSON.stringify(settings)}`;
    const inspectedPlain = inspectBackupJsonText(withBomPlain);
    assert.equal(inspectedPlain.kind, "plain");

    const env = await encryptSettingsBackup(settings, "SilneHesloProBom2026!", {
      iterations: 100000
    });
    const inspectedEnc = inspectBackupJsonText(`\uFEFF${JSON.stringify(env)}`);
    assert.equal(inspectedEnc.kind, "encrypted");

    await assert.rejects(
      () => encryptJsonPayload(undefined, "SilneHesloProBom2026!", { iterations: 100000 }),
      (err) => err instanceof BackupCryptoError && err.code === "INVALID_ENVELOPE"
    );

    // Nadměrný ciphertext musí být odmítnut ještě před Base64 dekódováním
    const hugeEnvelope = { ...env, ciphertext: "A".repeat(3 * 1024 * 1024) };
    await assert.rejects(
      () => decryptSettingsBackup(hugeEnvelope, "SilneHesloProBom2026!"),
      (err) => err instanceof BackupCryptoError && err.code === "INVALID_ENVELOPE"
    );
  });
});

describe("Regresní testy – sync-manager.js (fail-closed, kvóty, deduplikace, souběžnost)", () => {
  it("fail-closed: setSyncEnabled(true) nepřepíše novější nekompatibilní verzi v cloudu", async () => {
    const sharedSync = createStrictMockStorage({ enforceSyncQuotas: true });
    const local = createStrictMockStorage();
    await local.set({ [STORAGE_KEY]: cloneDefaultSettings() });

    const futureManifest = {
      format: SYNC_QUOTA.MANIFEST_FORMAT,
      version: 2,
      revision: "rev-v2-future",
      updatedAt: new Date().toISOString(),
      deviceId: "dev-future-pc",
      encoding: "gzip-base64",
      chunkCount: 1,
      sha256: "a".repeat(64)
    };
    await sharedSync.set({
      [SYNC_KEYS.MANIFEST]: futureManifest,
      [getSyncChunkKey(0)]: "AAAA"
    });

    const mgr = createSyncManager({
      getStorageLocal: () => local,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    await assert.rejects(
      () => mgr.setSyncEnabled(true, { preferRemote: true }),
      (err) => err instanceof SyncCodecError && err.code === "INVALID_CLOUD_DATA"
    );

    // Cloud manifest v2 zůstal nedotčen, lokální sync zůstal vypnutý a chyba uložena
    assert.equal(sharedSync.store.get(SYNC_KEYS.MANIFEST).version, 2);
    const state = await mgr.getSyncState();
    assert.equal(state.enabled, false);
    assert.ok(state.lastError);

    // Overview označí poškozený/nekompatibilní záznam a ponechá povolenou možnost smazání
    const overview = await mgr.getSyncOverview();
    assert.equal(overview.cloud.hasConfig, false);
    assert.equal(overview.cloud.hasAnyConfigKeys, true);
    assert.equal(overview.cloud.hasCorruptedConfig, true);
  });

  it("detekuje osiřelé chunky bez manifestu v getSyncOverview a vyčistí starou lastError po vymazání cloudu", async () => {
    const sharedSync = createStrictMockStorage({ enforceSyncQuotas: true });
    const local = createStrictMockStorage();
    await local.set({ [STORAGE_KEY]: cloneDefaultSettings() });
    await sharedSync.set({ [getSyncChunkKey(0)]: "orphaned-chunk-data" });

    const mgr = createSyncManager({
      getStorageLocal: () => local,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    const overview = await mgr.getSyncOverview();
    assert.equal(overview.cloud.hasConfig, false);
    assert.equal(overview.cloud.hasAnyConfigKeys, true);
    assert.equal(overview.cloud.hasCorruptedConfig, true);

    // Po vymazání cloudu i neplatného manifestu pull čistí starou chybu
    await sharedSync.set({ [SYNC_KEYS.MANIFEST]: { format: "broken" } });
    await mgr.pullSettingsFromSync({ force: true });
    assert.ok((await mgr.getSyncState()).lastError);

    await sharedSync.remove([SYNC_KEYS.MANIFEST, getSyncChunkKey(0)]);
    const emptyPull = await mgr.pullSettingsFromSync({ force: true });
    assert.equal(emptyPull.status, "empty");
    assert.equal((await mgr.getSyncState()).lastError, null);
  });

  it("deduplikace nepřeskočí push, pokud v cloudu mezitím došlo k rozchodu hashe nebo chybí chunk", async () => {
    const sharedSync = createStrictMockStorage({ enforceSyncQuotas: true });
    const local = createStrictMockStorage();
    const settings = cloneDefaultSettings();
    await local.set({ [STORAGE_KEY]: settings });

    const mgr = createSyncManager({
      getStorageLocal: () => local,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    await mgr.setSyncEnabled(true);
    const writesAfterEnable = sharedSync.getWriteCount();

    // Cloud má stejný hash i všechny chunky => push přeskočen
    const unchanged = await mgr.pushSettingsToSync(settings);
    assert.equal(unchanged.status, "unchanged");
    assert.equal(sharedSync.getWriteCount(), writesAfterEnable);

    // Simulace: v cloudu je jiný hash manifestu (např. jiný stav před pull) => nesmí přeskočit
    const tamperedManifest = {
      ...sharedSync.store.get(SYNC_KEYS.MANIFEST),
      sha256: "f".repeat(64)
    };
    await sharedSync.set({ [SYNC_KEYS.MANIFEST]: tamperedManifest });
    const writesBeforeRepush = sharedSync.getWriteCount();
    const repushed = await mgr.pushSettingsToSync(settings);
    assert.equal(repushed.status, "pushed");
    assert.ok(sharedSync.getWriteCount() > writesBeforeRepush);
  });

  it("při zmenšení konfigurace u hranice 100 KB kvóty uvolní staré chunky před zápisem, aby sync.set neselhal", async () => {
    const sharedSync = createStrictMockStorage({ enforceSyncQuotas: true });
    const local = createStrictMockStorage();

    // Připrav ~86 KB konfiguraci (12 chunků) + ~7.5 KB Key Vault => těsně pod 100 KB
    const bigSettings = cloneDefaultSettings();
    bigSettings.profiles[1].apiKey = "sk-or-v1-quota-boundary-key";
    bigSettings.templates = Array.from({ length: 24 }, (_, idx) => ({
      id: `tpl-q-${idx}`,
      title: `Šablona ${idx}`,
      instruction: makeIncompressibleText(2400),
      profileId: null,
      allowFallback: true,
      temperature: 0.2,
      enabled: true
    }));
    bigSettings.defaultTemplateId = "tpl-q-0";
    await local.set({ [STORAGE_KEY]: bigSettings });

    const mgr = createSyncManager({
      getStorageLocal: () => local,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    const firstPush = await mgr.setSyncEnabled(true);
    assert.equal(firstPush.action, "pushed");
    const initialChunks = firstPush.manifest.chunkCount;
    assert.ok(initialChunks >= 8);

    // Přidáme další ne-konfigurační klíč simulující obsazení zbytku kvóty (např. Key Vault)
    const currentBytes = await sharedSync.getBytesInUse(null);
    const fillerSize = Math.max(0, Math.min(7500, SYNC_QUOTA.TOTAL_BYTES - currentBytes - 1500));
    if (fillerSize > 100) {
      await sharedSync.set({ extra_reserved_item: "x".repeat(fillerSize) });
    }

    // Zmenšíme konfiguraci o 2 šablony (~5 KB méně, méně chunků), ale starý přebytečný chunk by
    // v případě ponechání během sync.set způsobil překročení 102 400 B!
    const shrunk = structuredClone(bigSettings);
    shrunk.templates = shrunk.templates.slice(0, -2);
    await local.set({ [STORAGE_KEY]: shrunk });

    const secondPush = await mgr.pushSettingsToSync(shrunk);
    assert.equal(secondPush.status, "pushed");
    assert.ok(secondPush.manifest.chunkCount < initialChunks);
    const totalAfter = await sharedSync.getBytesInUse(null);
    assert.ok(totalAfter <= SYNC_QUOTA.TOTAL_BYTES);
  });

  it("souběžné volání getSyncOverview a setSyncEnabled na čistém úložišti neztratí enabled: true ani deviceId", async () => {
    const sharedSync = createStrictMockStorage({ enforceSyncQuotas: true });
    const local = createStrictMockStorage();
    await local.set({ [STORAGE_KEY]: cloneDefaultSettings() });

    const mgr = createSyncManager({
      getStorageLocal: () => local,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    const [overview, enabledRes] = await Promise.all([
      mgr.getSyncOverview(),
      mgr.setSyncEnabled(true)
    ]);

    assert.equal(enabledRes.enabled, true);
    const finalState = await mgr.getSyncState();
    assert.equal(finalState.enabled, true);
    assert.equal(finalState.deviceId, overview.state.deviceId);
    assert.equal(sharedSync.store.get(SYNC_KEYS.MANIFEST).deviceId, finalState.deviceId);
  });
});
