/**
 * Automatizované unit, bezpečnostní a vícezařízenové integrační testy pro:
 * - Šifrované zálohy včetně API klíčů (Web Crypto API: PBKDF2-SHA256 + AES-256-GCM + AAD)
 * - Automatické rozpoznání šifrovaného i prostého formátu při importu
 * - Synchronizaci přes chrome.storage.sync (chunkování, GZIP, kvóty 8 KB / 100 KB, SHA-256,
 *   ochrana proti úniku API klíčů, echo-loop prevence a volitelný E2E trezor klíčů)
 *
 * Spuštění: node --test ./tests/backup-and-sync.test.mjs
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BACKUP_CRYPTO,
  DEFAULT_TEMPLATES,
  STORAGE_KEY,
  SYNC_KEYS,
  SYNC_QUOTA,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import {
  BackupCryptoError,
  decryptKeyVault,
  decryptSettingsBackup,
  encryptKeyVault,
  encryptSettingsBackup,
  inspectBackupJsonText
} from "../pisario-extension/src/core/backup-crypto.js";
import {
  SyncCodecError,
  applyKeyVaultEntries,
  decodeSyncRecordsToSettings,
  encodeSettingsToSyncRecords,
  extractKeyVaultEntries,
  getSyncChunkKey,
  measureSyncItemBytes,
  measureSyncRecordsBytes,
  mergeSyncedSettingsWithLocalKeys,
  stripApiKeysForSync
} from "../pisario-extension/src/core/sync-codec.js";
import { createSyncManager } from "../pisario-extension/src/sync-manager.js";
import {
  exportConfigJson,
  exportEncryptedBackupJson,
  importConfigWithReport
} from "../pisario-extension/src/storage.js";

/**
 * In-memory simulace chrome.storage.local / chrome.storage.sync včetně reálných kvót prohlížeče.
 */
function createMockStorageArea({ enforceSyncQuotas = false } = {}) {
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
      for (const key of keyList) {
        if (store.has(key)) {
          out[key] = structuredClone(store.get(key));
        }
      }
      return out;
    },
    async set(items) {
      if (enforceSyncQuotas) {
        const nextSnapshot = Object.fromEntries(store.entries());
        for (const [k, v] of Object.entries(items)) {
          const itemBytes = measureSyncItemBytes(k, v);
          if (itemBytes > SYNC_QUOTA.ITEM_BYTES) {
            throw new Error(`QUOTA_BYTES_PER_ITEM quota exceeded for key ${k} (${itemBytes} B)`);
          }
          nextSnapshot[k] = v;
        }
        const totalBytes = measureSyncRecordsBytes(nextSnapshot);
        if (totalBytes > SYNC_QUOTA.TOTAL_BYTES) {
          throw new Error(`QUOTA_BYTES quota exceeded (${totalBytes} B)`);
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

/**
 * Vysoce entropický (nekomprimovatelný) řetězec přes CSPRNG pro realistické testy chunkování a kvót.
 */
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

describe("backup-crypto.js – Šifrované zálohy (PBKDF2-SHA256 + AES-256-GCM + AAD)", () => {
  it("zašifruje a dešifruje konfiguraci včetně API klíčů s výchozími 600 000 iteracemi i českým heslem", async () => {
    const settings = cloneDefaultSettings();
    settings.profiles[1].apiKey = "sk-or-v1-super-tajny-klic-987654321";
    settings.templates[0].title = "Moje česká šablona ✍️";
    const passphrase = "Příliš žluťoučký kůň 🔒 2026!";

    const envelope = await encryptSettingsBackup(settings, passphrase);
    assert.equal(envelope.format, BACKUP_CRYPTO.BACKUP_FORMAT);
    assert.equal(envelope.version, 1);
    assert.equal(envelope.kdf.name, "PBKDF2");
    assert.equal(envelope.kdf.hash, "SHA-256");
    assert.equal(envelope.kdf.iterations, BACKUP_CRYPTO.PBKDF2_ITERATIONS);
    assert.equal(envelope.cipher.name, "AES-GCM");
    assert.equal(envelope.cipher.keyLength, 256);
    assert.equal(envelope.cipher.tagLength, 128);

    // Ciphertext ani metadata nesmí obsahovat API klíč ani text šablon v čitelné podobě
    const serialized = JSON.stringify(envelope);
    assert.equal(serialized.includes("sk-or-v1-super-tajny-klic-987654321"), false);
    assert.equal(serialized.includes("Moje česká šablona"), false);

    const decrypted = await decryptSettingsBackup(envelope, passphrase);
    assert.equal(decrypted.profiles[1].apiKey, "sk-or-v1-super-tajny-klic-987654321");
    assert.equal(decrypted.templates[0].title, "Moje česká šablona ✍️");
  });

  it("používá pokaždé unikátní náhodný salt a IV (nedeterministický výstup)", async () => {
    const settings = cloneDefaultSettings();
    const pass = "SilneHesloProTesty123!";
    const first = await encryptSettingsBackup(settings, pass, { iterations: 100000 });
    const second = await encryptSettingsBackup(settings, pass, { iterations: 100000 });

    assert.notEqual(first.kdf.salt, second.kdf.salt);
    assert.notEqual(first.cipher.iv, second.cipher.iv);
    assert.notEqual(first.ciphertext, second.ciphertext);
  });

  it("odmítne nesprávné heslo, pozměněný ciphertext, pozměněné AAD i křížové přehrání obálky", async () => {
    const settings = cloneDefaultSettings();
    settings.profiles[1].apiKey = "sk-or-v1-secret";
    const pass = "BezpecneHeslo12345";
    const envelope = await encryptSettingsBackup(settings, pass, { iterations: 100000 });

    // 1. Špatné heslo
    await assert.rejects(
      () => decryptSettingsBackup(envelope, "SpatneHeslo12345"),
      (err) => err instanceof BackupCryptoError && err.code === "DECRYPT_FAILED"
    );

    // 2. Změna 1 znaku v ciphertextu
    const tamperedCipher = structuredClone(envelope);
    const firstChar = tamperedCipher.ciphertext[0] === "A" ? "B" : "A";
    tamperedCipher.ciphertext = `${firstChar}${tamperedCipher.ciphertext.slice(1)}`;
    await assert.rejects(
      () => decryptSettingsBackup(tamperedCipher, pass),
      (err) => err instanceof BackupCryptoError && err.code === "DECRYPT_FAILED"
    );

    // 3. Změna metadat (kdf.iterations) v hlavičce musí selhat díky AAD autentizaci
    const tamperedAad = structuredClone(envelope);
    tamperedAad.kdf.iterations = 100001;
    await assert.rejects(
      () => decryptSettingsBackup(tamperedAad, pass),
      (err) => err instanceof BackupCryptoError && err.code === "DECRYPT_FAILED"
    );

    // 4. Křížové přehrání: trezor API klíčů nesmí jít dešifrovat jako souborová záloha ani po změně `format`
    const vaultEnvelope = await encryptKeyVault(
      [{ profileId: "cloud-openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-1" }],
      pass,
      { iterations: 100000 }
    );
    await assert.rejects(
      () => decryptSettingsBackup(vaultEnvelope, pass),
      (err) => err instanceof BackupCryptoError && err.code === "INVALID_ENVELOPE"
    );
    const forgedVaultAsBackup = { ...vaultEnvelope, format: BACKUP_CRYPTO.BACKUP_FORMAT };
    await assert.rejects(
      () => decryptSettingsBackup(forgedVaultAsBackup, pass),
      (err) => err instanceof BackupCryptoError && err.code === "DECRYPT_FAILED"
    );
  });

  it("vynucuje politiku hesel a odmítá nebezpečné či DoS parametry obálky", async () => {
    const settings = cloneDefaultSettings();
    await assert.rejects(
      () => encryptSettingsBackup(settings, ""),
      (err) => err.code === "INVALID_PASSPHRASE"
    );
    await assert.rejects(
      () => encryptSettingsBackup(settings, "          "),
      (err) => err.code === "INVALID_PASSPHRASE"
    );
    await assert.rejects(
      () => encryptSettingsBackup(settings, "kratke123"),
      (err) => err.code === "WEAK_PASSPHRASE"
    );
    await assert.rejects(
      () => encryptSettingsBackup(settings, "a".repeat(1025)),
      (err) => err.code === "INVALID_PASSPHRASE"
    );

    // Diceware fráze s mezerami uvnitř funguje bez ořezu
    const spacedPass = "modra kava slunce";
    const env = await encryptSettingsBackup(settings, spacedPass, { iterations: 100000 });
    const dec = await decryptSettingsBackup(env, spacedPass);
    assert.equal(dec.version, 1);

    // DoS iterace nad stropem / downgrade pod minimem / nepodporovaný algoritmus
    await assert.rejects(
      () => decryptSettingsBackup({ ...env, kdf: { ...env.kdf, iterations: 99999999 } }, spacedPass),
      (err) => err.code === "INVALID_ENVELOPE"
    );
    await assert.rejects(
      () => decryptSettingsBackup({ ...env, kdf: { ...env.kdf, iterations: 50000 } }, spacedPass),
      (err) => err.code === "INVALID_ENVELOPE"
    );
    await assert.rejects(
      () => decryptSettingsBackup({ ...env, kdf: { ...env.kdf, hash: "SHA-1" } }, spacedPass),
      (err) => err.code === "INVALID_ENVELOPE"
    );
    await assert.rejects(
      () => decryptSettingsBackup({ ...env, version: 99 }, spacedPass),
      (err) => err.code === "UNSUPPORTED_VERSION"
    );
  });

  it("automaticky rozpozná šifrovaný i nešifrovaný formát JSON a odmítne neplatné soubory", async () => {
    const settings = cloneDefaultSettings();
    const plainRes = inspectBackupJsonText(JSON.stringify(settings));
    assert.equal(plainRes.kind, "plain");
    assert.equal(plainRes.profileCount, 3);
    assert.equal(plainRes.templateCount, DEFAULT_TEMPLATES.length);
    assert.equal(plainRes.hasApiKeys, false);

    const encEnv = await encryptSettingsBackup(settings, "DlouheHeslo2026!", {
      iterations: 100000
    });
    const encRes = inspectBackupJsonText(JSON.stringify(encEnv));
    assert.equal(encRes.kind, "encrypted");
    assert.equal(encRes.iterations, 100000);
    assert.ok(encRes.createdAt);

    assert.throws(() => inspectBackupJsonText("{neplatny json"), (err) => err.code === "INVALID_JSON");
    assert.throws(() => inspectBackupJsonText("[]"), (err) => err.code === "UNKNOWN_FORMAT");
    assert.throws(() => inspectBackupJsonText('{"foo":"bar"}'), (err) => err.code === "UNKNOWN_FORMAT");
  });

  it("storage.js – exportConfigJson bez klíčů, exportEncryptedBackupJson s klíči a auto-detekce v importConfigWithReport", async () => {
    const mockLocal = createMockStorageArea();
    const prevChrome = globalThis.chrome;
    globalThis.chrome = { storage: { local: mockLocal } };

    try {
      const initial = cloneDefaultSettings();
      initial.profiles[1].apiKey = "sk-or-v1-storage-roundtrip-secret";
      initial.domainBlacklist.push("interni.example.test");
      await mockLocal.set({ [STORAGE_KEY]: initial });

      // 1. Prostý export nikdy neobsahuje API klíč
      const plainExport = await exportConfigJson();
      assert.equal(plainExport.includes("sk-or-v1-storage-roundtrip-secret"), false);

      // 2. Šifrovaný export neobsahuje čitelný klíč, ale po importu s heslem jej obnoví
      const backupPass = "ZalohaStorageTest2026!";
      const encryptedExport = await exportEncryptedBackupJson(backupPass);
      assert.equal(encryptedExport.includes("sk-or-v1-storage-roundtrip-secret"), false);

      // Resetujeme lokální úložiště na čisté výchozí hodnoty (simulace nového PC)
      await mockLocal.set({ [STORAGE_KEY]: cloneDefaultSettings() });

      // Import šifrované zálohy bez hesla selže s jasnou hláškou
      await assert.rejects(
        () => importConfigWithReport(encryptedExport, { preserveExistingKeys: true }),
        /heslo/i
      );

      // Import se správným heslem automaticky rozpozná šifrovaný formát a obnoví klíč i blacklist
      const encImport = await importConfigWithReport(encryptedExport, {
        preserveExistingKeys: true,
        passphrase: backupPass
      });
      assert.equal(encImport.kind, "encrypted");
      assert.equal(encImport.importedApiKeyCount, 1);
      assert.equal(encImport.settings.profiles[1].apiKey, "sk-or-v1-storage-roundtrip-secret");
      assert.ok(encImport.settings.domainBlacklist.includes("interni.example.test"));

      // Import prostého exportu zachová lokální API klíč při preserveExistingKeys: true
      const plainImport = await importConfigWithReport(plainExport, {
        preserveExistingKeys: true
      });
      assert.equal(plainImport.kind, "plain");
      assert.equal(plainImport.importedApiKeyCount, 0);
      assert.equal(plainImport.settings.profiles[1].apiKey, "sk-or-v1-storage-roundtrip-secret");
    } finally {
      globalThis.chrome = prevChrome;
    }
  });
});

describe("sync-codec.js – Sanitizace, chunkování, GZIP, kvóty a SHA-256 integrita", () => {
  it("NIKDY neuloží čitelný API klíč do sync záznamů a při merge ignoruje podvržený vzdálený apiKey", async () => {
    const canaryKey = "sk-or-v1-CANARY-NEVER-SYNC-999888";
    const settings = cloneDefaultSettings();
    settings.profiles[1].apiKey = canaryKey;

    const stripped = stripApiKeysForSync(settings);
    for (const profile of stripped.profiles) {
      assert.equal("apiKey" in profile, false);
    }

    const encoded = await encodeSettingsToSyncRecords(settings, {
      deviceId: "dev-test",
      compress: false
    });
    const rawSerialized = JSON.stringify(encoded.records);
    assert.equal(rawSerialized.includes(canaryKey), false);
    assert.equal(rawSerialized.includes("apiKey"), false);

    // Defense-in-depth: i podvržený apiKey ve vzdálených sync datech je zahozen, lokální klíč přežije
    const maliciousRemote = {
      ...stripped,
      profiles: stripped.profiles.map((p) => ({ ...p, apiKey: "sk-evil-injected-key" }))
    };
    const merged = mergeSyncedSettingsWithLocalKeys(maliciousRemote, settings);
    assert.equal(merged.profiles.find((p) => p.id === "local-ollama")?.apiKey, "");
    assert.equal(merged.profiles.find((p) => p.id === "openrouter-gemini-3-5-flash-lite")?.apiKey, canaryKey);
    assert.equal(merged.profiles.find((p) => p.id === "openrouter-gemini-3-8-flash")?.apiKey, canaryKey);
    assert.equal(JSON.stringify(merged).includes("sk-evil-injected-key"), false);
  });

  it("rozdělí velkou konfiguraci do více bloků <= 8 KB, dodrží celkovou kvótu a ověří SHA-256", async () => {
    const settings = cloneDefaultSettings();
    settings.templates = Array.from({ length: 12 }, (_, idx) => ({
      id: `tpl-big-${idx + 1}`,
      title: `Velká šablona #${idx + 1}`,
      instruction: makeIncompressibleText(2200, idx + 101),
      profileId: null,
      allowFallback: true,
      temperature: 0.2,
      enabled: true
    }));
    settings.defaultTemplateId = "tpl-big-1";

    const encoded = await encodeSettingsToSyncRecords(settings, {
      deviceId: "dev-chunk-test",
      compress: true
    });

    // Musí být rozděleno do více než 1 chunku
    assert.ok(encoded.manifest.chunkCount >= 3, `Očekávány >= 3 chunky, získáno ${encoded.manifest.chunkCount}`);
    for (const [key, value] of Object.entries(encoded.records)) {
      const bytes = measureSyncItemBytes(key, value);
      assert.ok(bytes <= SYNC_QUOTA.ITEM_BYTES, `Položka ${key} překročila 8192 B (${bytes} B)`);
    }
    assert.ok(encoded.totalBytes <= SYNC_QUOTA.MAX_CONFIG_BYTES);

    // Kompletní dekódování
    const decoded = await decodeSyncRecordsToSettings(encoded.records);
    assert.equal(decoded.status, "ok");
    assert.equal(decoded.settings.templates.length, 12);
    assert.equal(decoded.settings.templates[5].instruction, settings.templates[5].instruction);

    // Chybějící chunk => "incomplete" (bezpečné vyčkání během propagace Chrome Sync)
    const missingChunkRecords = { ...encoded.records };
    delete missingChunkRecords[getSyncChunkKey(1)];
    const incompleteMissing = await decodeSyncRecordsToSettings(missingChunkRecords);
    assert.equal(incompleteMissing.status, "incomplete");

    // Smíchaný / porušený chunk (nesouhlasí SHA-256) => "incomplete"
    const mismatchedChunkRecords = { ...encoded.records };
    const origChunk0 = mismatchedChunkRecords[getSyncChunkKey(0)];
    mismatchedChunkRecords[getSyncChunkKey(0)] =
      `${origChunk0[0] === "A" ? "B" : "A"}${origChunk0.slice(1)}`;
    const incompleteHash = await decodeSyncRecordsToSettings(mismatchedChunkRecords);
    assert.equal(incompleteHash.status, "incomplete");
  });

  it("odmítne konfiguraci překračující kvótu chrome.storage.sync ještě před zápisem", async () => {
    const oversized = cloneDefaultSettings();
    oversized.templates = Array.from({ length: 35 }, (_, idx) => ({
      id: `tpl-huge-${idx + 1}`,
      title: `Obří šablona #${idx + 1}`,
      instruction: makeIncompressibleText(3500, idx + 500),
      profileId: null,
      allowFallback: true,
      temperature: 0.2,
      enabled: true
    }));
    oversized.defaultTemplateId = "tpl-huge-1";

    await assert.rejects(
      () => encodeSettingsToSyncRecords(oversized, { deviceId: "dev-huge" }),
      (err) => err instanceof SyncCodecError && err.code === "QUOTA_EXCEEDED"
    );
  });

  it("chrání před gzip bombou (dekomprese nad MAX_DECOMPRESSED_BYTES je zamítnuta jako invalid)", async () => {
    // 600 KB opakujících se znaků se zkomprimuje na ~700 B, ale dekomprese přesáhne 512 KB limit
    const hugeRepetitive = new TextEncoder().encode("A".repeat(600 * 1024));
    const compressedBuf = await new Response(
      new Blob([hugeRepetitive]).stream().pipeThrough(new CompressionStream("gzip"))
    ).arrayBuffer();
    const compressedBytes = new Uint8Array(compressedBuf);
    let bin = "";
    for (const b of compressedBytes) bin += String.fromCharCode(b);
    const bombB64 = btoa(bin);

    const decoded = await decodeSyncRecordsToSettings({
      [SYNC_KEYS.MANIFEST]: {
        format: SYNC_QUOTA.MANIFEST_FORMAT,
        version: SYNC_QUOTA.MANIFEST_VERSION,
        revision: "rev-bomb",
        updatedAt: new Date().toISOString(),
        deviceId: "dev-attacker",
        encoding: "gzip-base64",
        chunkCount: 1,
        sha256: "0".repeat(64)
      },
      [getSyncChunkKey(0)]: bombB64
    });

    assert.equal(decoded.status, "invalid");
    assert.match(decoded.reason, /limit/i);
  });

  it("vyhodnotí prázdný stav i poškozený manifest a přesně spočítá applied/unmatched klíče trezoru", async () => {
    assert.equal((await decodeSyncRecordsToSettings({})).status, "empty");
    assert.equal(
      (await decodeSyncRecordsToSettings({ [SYNC_KEYS.MANIFEST]: { format: "bad" } })).status,
      "invalid"
    );

    const local = cloneDefaultSettings();
    const extracted = extractKeyVaultEntries({
      ...local,
      profiles: [
        local.profiles[0],
        { ...local.profiles[1], apiKey: "sk-or-v1-key-1" }
      ]
    });
    assert.equal(extracted.length, 1);

    const applied = applyKeyVaultEntries(local, [
      { profileId: "renamed-id", baseUrl: "https://openrouter.ai/api/v1/", apiKey: "sk-or-v1-by-url" },
      { profileId: "non-existent", baseUrl: "https://unknown.example.test/v1", apiKey: "sk-unmatched" }
    ]);
    assert.equal(applied.appliedCount, 2);
    assert.equal(applied.unmatchedCount, 1);
    assert.equal(applied.settings.profiles[0].apiKey, "sk-or-v1-by-url");
    assert.equal(applied.settings.profiles[1].apiKey, "sk-or-v1-by-url");
    assert.equal(applied.settings.profiles[2].apiKey, "");
  });
});

describe("sync-manager.js – Vícezařízenová integrace (PC ↔ Notebook) + E2E trezor klíčů", () => {
  it("synchronizuje šablony/profily/blacklist mezi PC a Notebookem, zachová lokální API klíče, brání echo smyčkám a uklízí staré chunky", async () => {
    const sharedSync = createMockStorageArea({ enforceSyncQuotas: true });
    const pcLocal = createMockStorageArea();
    const laptopLocal = createMockStorageArea();

    const pcSettings = cloneDefaultSettings();
    pcSettings.profiles[1].apiKey = "sk-or-v1-PC-ONLY-SECRET";
    pcSettings.templates[0].title = "PC Upravená čeština";
    pcSettings.domainBlacklist.push("moje-banka.example.test");
    await pcLocal.set({ [STORAGE_KEY]: pcSettings });

    const laptopSettings = cloneDefaultSettings();
    laptopSettings.profiles[1].apiKey = "sk-or-v1-LAPTOP-ONLY-SECRET";
    await laptopLocal.set({ [STORAGE_KEY]: laptopSettings });

    const pcSync = createSyncManager({
      getStorageLocal: () => pcLocal,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });
    const laptopSync = createSyncManager({
      getStorageLocal: () => laptopLocal,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    // 1. PC zapne synchronizaci (cloud je prázdný => push z PC)
    const pcEnable = await pcSync.setSyncEnabled(true);
    assert.equal(pcEnable.action, "pushed");

    // V cloudu nesmí být žádný API klíč!
    const cloudDump = JSON.stringify(Object.fromEntries(sharedSync.store.entries()));
    assert.equal(cloudDump.includes("sk-or-v1-PC-ONLY-SECRET"), false);

    // 2. Zařízení s vypnutou synchronizací zcela ignoruje příchozí změny
    const ignoredChange = await laptopSync.handleSyncStorageChange({
      [SYNC_KEYS.MANIFEST]: { newValue: sharedSync.store.get(SYNC_KEYS.MANIFEST) }
    });
    assert.equal(ignoredChange.status, "disabled");

    // 3. Notebook zapne synchronizaci => cloud už data má, takže je STÁHNE a zachová vlastní lokální API klíč!
    const laptopEnable = await laptopSync.setSyncEnabled(true);
    assert.equal(laptopEnable.action, "pulled");
    assert.equal(laptopEnable.settings.templates[0].title, "PC Upravená čeština");
    assert.ok(laptopEnable.settings.domainBlacklist.includes("moje-banka.example.test"));
    assert.equal(laptopEnable.settings.profiles[1].apiKey, "sk-or-v1-LAPTOP-ONLY-SECRET");

    // 4. Změna POUZE API klíče na PC negeneruje žádný zápis do chrome.storage.sync (deduplikace podle payloadHash)
    const writesBeforeKeyOnlyEdit = sharedSync.getWriteCount();
    const pcKeyChanged = structuredClone(pcSettings);
    pcKeyChanged.profiles[1].apiKey = "sk-or-v1-PC-ROTATED-KEY";
    await pcLocal.set({ [STORAGE_KEY]: pcKeyChanged });
    const dedupPush = await pcSync.pushSettingsToSync(pcKeyChanged);
    assert.equal(dedupPush.status, "unchanged");
    assert.equal(sharedSync.getWriteCount(), writesBeforeKeyOnlyEdit);

    // 5. PC vytvoří velkou konfiguraci (více chunků) a pushne; vlastní onChanged nevyvolá echo smyčku
    const pcLarge = structuredClone(pcKeyChanged);
    for (let i = 0; i < 8; i += 1) {
      pcLarge.templates.push({
        id: `tpl-extra-${i}`,
        title: `Extra šablona ${i}`,
        instruction: makeIncompressibleText(2200, i + 77),
        profileId: null,
        allowFallback: true,
        temperature: 0.2,
        enabled: true
      });
    }
    await pcLocal.set({ [STORAGE_KEY]: pcLarge });
    const largePush = await pcSync.pushSettingsToSync(pcLarge);
    assert.equal(largePush.status, "pushed");
    assert.ok(largePush.manifest.chunkCount >= 2);

    const pcEcho = await pcSync.handleSyncStorageChange({
      [SYNC_KEYS.MANIFEST]: { newValue: largePush.manifest }
    });
    assert.equal(pcEcho.status, "up-to-date");

    // Notebook přijme živou aktualizaci přes handleSyncStorageChange a opět zachová vlastní API klíč
    const laptopPull = await laptopSync.handleSyncStorageChange({
      [SYNC_KEYS.MANIFEST]: { newValue: largePush.manifest }
    });
    assert.equal(laptopPull.status, "applied");
    assert.equal(laptopPull.settings.templates.length, pcLarge.templates.length);
    assert.equal(laptopPull.settings.profiles[1].apiKey, "sk-or-v1-LAPTOP-ONLY-SECRET");

    // 6. Postupné doručování chunků: dokud nedorazí všechny bloky nové revize, Notebook nepoškodí lokální data
    const partialSync = createMockStorageArea({ enforceSyncQuotas: true });
    const partialLocal = createMockStorageArea();
    await partialLocal.set({ [STORAGE_KEY]: laptopSettings });
    const partialMgr = createSyncManager({
      getStorageLocal: () => partialLocal,
      getStorageSync: () => partialSync,
      useWebLocks: false
    });
    await partialMgr.setSyncEnabled(true);
    // Simulace: dorazil nový manifest s chunkCount >= 2 a jen chunk 0, chunk 1 ještě nedorazil
    await partialSync.set({
      [SYNC_KEYS.MANIFEST]: largePush.manifest,
      [getSyncChunkKey(0)]: sharedSync.store.get(getSyncChunkKey(0))
    });
    const partialRes = await partialMgr.handleSyncStorageChange({
      [SYNC_KEYS.MANIFEST]: { newValue: largePush.manifest }
    });
    assert.equal(partialRes.status, "incomplete");
    // Lokální nastavení zůstalo nedotčeno
    const stillIntact = (await partialLocal.get(STORAGE_KEY))[STORAGE_KEY];
    assert.equal(stillIntact.profiles[1].apiKey, "sk-or-v1-LAPTOP-ONLY-SECRET");

    // 7. PC zkrátí konfiguraci zpět na 1 chunk => staré nadbytečné chunky se z cloudu automaticky uklidí
    const oldChunkCount = largePush.manifest.chunkCount;
    await pcLocal.set({ [STORAGE_KEY]: pcKeyChanged });
    const shrinkPush = await pcSync.pushSettingsToSync(pcKeyChanged);
    assert.equal(shrinkPush.manifest.chunkCount, 1);
    for (let i = 1; i < oldChunkCount; i += 1) {
      assert.equal(sharedSync.store.has(getSyncChunkKey(i)), false);
    }

    // 7. Přehled stavu synchronizace vrátí přesná metadata i kvótu
    const overview = await laptopSync.getSyncOverview();
    assert.equal(overview.available, true);
    assert.equal(overview.state.enabled, true);
    assert.equal(overview.cloud.hasConfig, true);
    assert.ok(overview.quota.bytesUsed > 0);
  });

  it("umožňuje bezpečný E2E šifrovaný přenos API klíčů přes Sync trezor a bezpečné mazání", async () => {
    const sharedSync = createMockStorageArea({ enforceSyncQuotas: true });
    const pcLocal = createMockStorageArea();
    const laptopLocal = createMockStorageArea();

    const pcSettings = cloneDefaultSettings();
    pcSettings.profiles[1].apiKey = "sk-or-v1-VAULT-TRANSFERRED-KEY";
    await pcLocal.set({ [STORAGE_KEY]: pcSettings });
    await laptopLocal.set({ [STORAGE_KEY]: cloneDefaultSettings() });

    const pcSync = createSyncManager({
      getStorageLocal: () => pcLocal,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });
    const laptopSync = createSyncManager({
      getStorageLocal: () => laptopLocal,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    const vaultPass = "TajnyTrezorHeslo2026!";
    const uploaded = await pcSync.uploadEncryptedKeyVault(vaultPass, { iterations: 100000 });
    assert.equal(uploaded.count, 1);
    assert.ok(uploaded.bytes <= SYNC_QUOTA.ITEM_BYTES);

    // Ověř, že v chrome.storage.sync není klíč v čitelné podobě
    const rawSync = JSON.stringify(Object.fromEntries(sharedSync.store.entries()));
    assert.equal(rawSync.includes("sk-or-v1-VAULT-TRANSFERRED-KEY"), false);

    // Změna jen KEY_VAULT nesmí vyvolat zbytečný pull konfigurace
    const vaultChangeRes = await laptopSync.handleSyncStorageChange({
      [SYNC_KEYS.KEY_VAULT]: { newValue: sharedSync.store.get(SYNC_KEYS.KEY_VAULT) }
    });
    assert.equal(vaultChangeRes.status, "ignored");

    // Špatné heslo na notebooku selže a lokální nastavení zůstane bez klíče
    await assert.rejects(
      () => laptopSync.unlockEncryptedKeyVault("SpatneHesloTrezoru!"),
      (err) => err instanceof BackupCryptoError && err.code === "DECRYPT_FAILED"
    );

    // Správné heslo odemkne a doplní API klíč do obou lokálních OpenRouter profilů na notebooku
    const unlocked = await laptopSync.unlockEncryptedKeyVault(vaultPass);
    assert.equal(unlocked.appliedCount, 2);
    assert.equal(unlocked.unmatchedCount, 0);
    assert.equal(unlocked.settings.profiles[0].apiKey, "sk-or-v1-VAULT-TRANSFERRED-KEY");
    assert.equal(unlocked.settings.profiles[1].apiKey, "sk-or-v1-VAULT-TRANSFERRED-KEY");
    assert.equal(unlocked.settings.profiles[2].apiKey, "");

    // Smazání trezoru odstraní položku ze Sync, ale lokální klíč zůstane zachován
    await laptopSync.deleteEncryptedKeyVault();
    assert.equal(sharedSync.store.has(SYNC_KEYS.KEY_VAULT), false);
    const laptopStored = (await laptopLocal.get(STORAGE_KEY))[STORAGE_KEY];
    assert.equal(laptopStored.profiles[1].apiKey, "sk-or-v1-VAULT-TRANSFERRED-KEY");
  });

  it("fail-closed: při překročení kvóty během zapnutí syncu zůstane enabled: false a uloží se lastError", async () => {
    const sharedSync = createMockStorageArea({ enforceSyncQuotas: true });
    const pcLocal = createMockStorageArea();

    const oversized = cloneDefaultSettings();
    oversized.templates = Array.from({ length: 35 }, (_, idx) => ({
      id: `tpl-over-${idx}`,
      title: `Over ${idx}`,
      instruction: makeIncompressibleText(3500, idx + 900),
      profileId: null,
      allowFallback: true,
      temperature: 0.2,
      enabled: true
    }));
    oversized.defaultTemplateId = "tpl-over-0";
    await pcLocal.set({ [STORAGE_KEY]: oversized });

    const pcSync = createSyncManager({
      getStorageLocal: () => pcLocal,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    await assert.rejects(
      () => pcSync.setSyncEnabled(true),
      (err) => err instanceof SyncCodecError && err.code === "QUOTA_EXCEEDED"
    );

    const state = await pcSync.getSyncState();
    assert.equal(state.enabled, false);
    assert.ok(state.lastError);
    assert.equal(sharedSync.store.size, 0);
  });

  it("clearCloudSyncData odstraní manifest i všechny chunky a vypne sync na daném zařízení", async () => {
    const sharedSync = createMockStorageArea({ enforceSyncQuotas: true });
    const pcLocal = createMockStorageArea();
    await pcLocal.set({ [STORAGE_KEY]: cloneDefaultSettings() });

    const pcSync = createSyncManager({
      getStorageLocal: () => pcLocal,
      getStorageSync: () => sharedSync,
      useWebLocks: false
    });

    await pcSync.setSyncEnabled(true);
    assert.ok(sharedSync.store.has(SYNC_KEYS.MANIFEST));

    const cleared = await pcSync.clearCloudSyncData({ includeKeyVault: false, disableLocalSync: true });
    assert.ok(cleared.removedCount >= 2);
    assert.equal(sharedSync.store.has(SYNC_KEYS.MANIFEST), false);
    const state = await pcSync.getSyncState();
    assert.equal(state.enabled, false);
  });
});
