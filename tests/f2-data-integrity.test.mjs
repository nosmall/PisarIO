/**
 * Regresní testy datové integrity F2 (audit v1.12.0, nálezy H4, M9, M10, L1, L4):
 * - 3-way merge (`core/settings-merge.js`),
 * - sdílený zámek `SETTINGS_IO_LOCK` v `storage.js` i `sync-manager.js` a souběžné `updateSettings`,
 * - synchronizace `showUsageInOverlay` (round-trip bez ztráty lokálních API klíčů),
 * - sjednocení limitu záloh (~1.2 MB plaintext round-trip, kontrola délky před BOM, `pillHiddenDomains`),
 * - kanonická URL repozitáře `PROJECT_REPO` a zachování `OPENROUTER_REFERER`.
 *
 * Spuštění: node --test ./tests/f2-data-integrity.test.mjs
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BACKUP_CRYPTO,
  LIMITS,
  OPENROUTER_HEADERS,
  OPENROUTER_REFERER,
  PROJECT_REPO,
  SETTINGS_IO_LOCK,
  STORAGE_KEY,
  SYNC_PUSH_DEBOUNCE_MS,
  cloneDefaultSettings
} from "../pisario-extension/src/core/defaults.js";
import { mergeTopLevelChanges } from "../pisario-extension/src/core/settings-merge.js";
import {
  decryptSettingsBackup,
  encryptSettingsBackup,
  inspectBackupJsonText
} from "../pisario-extension/src/core/backup-crypto.js";
import {
  decodeSyncRecordsToSettings,
  encodeSettingsToSyncRecords,
  mergeSyncedSettingsWithLocalKeys,
  stripApiKeysForSync
} from "../pisario-extension/src/core/sync-codec.js";
import { fetchProfileModels } from "../pisario-extension/src/ai-client.js";
import {
  addMissingDefaultTemplates,
  ensureInitialized,
  getSettings,
  importConfigWithReport,
  resetDefaultTemplates,
  saveSettings,
  updateSettings
} from "../pisario-extension/src/storage.js";
import { createSyncManager } from "../pisario-extension/src/sync-manager.js";

function createMemoryArea(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  return {
    async get(keys) {
      if (keys === null || keys === undefined) {
        const all = {};
        for (const [k, v] of store.entries()) all[k] = structuredClone(v);
        return all;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
      }
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) store.set(k, structuredClone(v));
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    }
  };
}

function createTrackingWebLocks() {
  const queues = new Map();
  const active = new Map();
  const acquiredNames = [];
  let maxOverlap = 0;

  return {
    acquiredNames,
    get maxOverlap() {
      return maxOverlap;
    },
    request(name, cb) {
      acquiredNames.push(name);
      const prev = queues.get(name) ?? Promise.resolve();
      const run = prev.catch(() => {}).then(async () => {
        const depth = (active.get(name) ?? 0) + 1;
        active.set(name, depth);
        if (depth > maxOverlap) maxOverlap = depth;
        try {
          return await cb();
        } finally {
          active.set(name, (active.get(name) ?? 1) - 1);
        }
      });
      queues.set(name, run.catch(() => {}));
      return run;
    }
  };
}

async function withMockEnv({ localArea, syncArea = createMemoryArea(), locks = null }, fn) {
  const prevChrome = globalThis.chrome;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  globalThis.chrome = { storage: { local: localArea, sync: syncArea } };
  if (locks !== undefined) {
    Object.defineProperty(globalThis, "navigator", {
      value: locks ? { locks } : {},
      configurable: true,
      writable: true
    });
  }
  try {
    return await fn();
  } finally {
    globalThis.chrome = prevChrome;
    if (prevNavDesc) {
      Object.defineProperty(globalThis, "navigator", prevNavDesc);
    } else {
      delete globalThis.navigator;
    }
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("F2.2 • core/settings-merge: mergeTopLevelChanges", () => {
  it("aplikuje jen pole změněná mezi base a next a zachová souběžné úpravy ve fresh", () => {
    const base = cloneDefaultSettings();
    const next = {
      ...base,
      showUsageInOverlay: true,
      templates: [...base.templates, { ...base.templates[0], id: "custom-1", title: "Vlastní" }]
    };
    const fresh = {
      ...base,
      pillHiddenDomains: ["example.com", "news.example.org"]
    };

    const merged = mergeTopLevelChanges(base, next, fresh);
    assert.equal(merged.showUsageInOverlay, true);
    assert.equal(merged.templates.length, base.templates.length + 1);
    assert.deepEqual(merged.pillHiddenDomains, ["example.com", "news.example.org"]);
    // Vstupní objekty nesmí být mutovány
    assert.equal(fresh.showUsageInOverlay, false);
    assert.deepEqual(base.pillHiddenDomains, []);
  });

  it("zvládne přidání i odebrání klíče nejvyšší úrovně", () => {
    const base = { a: 1, b: 2, removed: "old" };
    const next = { a: 1, b: 3, added: "new" };
    const fresh = { a: 99, b: 2, removed: "old", untouched: true };
    assert.deepEqual(mergeTopLevelChanges(base, next, fresh), {
      a: 99,
      b: 3,
      added: "new",
      untouched: true
    });
  });
});

describe("F2.1 • storage.js + sync-manager.js: SETTINGS_IO_LOCK a updateSettings", () => {
  it("souběžné updateSettings se serializují a neztratí žádnou ze změn", async () => {
    const localArea = createMemoryArea({ [STORAGE_KEY]: cloneDefaultSettings() });
    const locks = createTrackingWebLocks();

    await withMockEnv({ localArea, locks }, async () => {
      const p1 = updateSettings(async (fresh) => {
        await delay(25);
        return { ...fresh, pillHiddenDomains: ["docs.example.com"] };
      });
      const p2 = updateSettings(async (fresh) => {
        await delay(5);
        return { ...fresh, showUsageInOverlay: true };
      });
      const p3 = updateSettings((fresh) => ({
        ...fresh,
        domainBlacklist: [...fresh.domainBlacklist, "secret.example.org"]
      }));

      await Promise.all([p1, p2, p3]);
      const finalSettings = await getSettings();
      assert.deepEqual(finalSettings.pillHiddenDomains, ["docs.example.com"]);
      assert.equal(finalSettings.showUsageInOverlay, true);
      assert.ok(finalSettings.domainBlacklist.includes("secret.example.org"));
      assert.equal(locks.maxOverlap, 1);
      assert.ok(locks.acquiredNames.every((n) => n === SETTINGS_IO_LOCK));
      assert.equal(locks.acquiredNames.length, 3);
    });
  });

  it("fallback fronta funguje bez navigator.locks a zamčené jsou i helpery storage.js", async () => {
    const localArea = createMemoryArea();
    await withMockEnv({ localArea, locks: null }, async () => {
      const init = await ensureInitialized();
      assert.ok(init.templates.length >= 3);

      const trimmed = await saveSettings({
        ...init,
        templates: init.templates.slice(0, 1)
      });
      assert.equal(trimmed.templates.length, 1);

      const { addedTemplates } = await addMissingDefaultTemplates();
      assert.ok(addedTemplates.length >= 2);

      const reset = await resetDefaultTemplates();
      assert.equal(reset.templates.length, cloneDefaultSettings().templates.length);
    });
  });

  it("sync-manager sdílí SETTINGS_IO_LOCK a i getSyncState jde přes zámek", async () => {
    const localArea = createMemoryArea({ [STORAGE_KEY]: cloneDefaultSettings() });
    const syncArea = createMemoryArea();
    const locks = createTrackingWebLocks();

    await withMockEnv({ localArea, syncArea, locks }, async () => {
      const manager = createSyncManager({
        getStorageLocal: () => localArea,
        getStorageSync: () => syncArea,
        useWebLocks: true
      });
      await manager.setSyncEnabled(true, { preferRemote: false });

      const prevCount = locks.acquiredNames.length;
      const state = await manager.getSyncState();
      assert.equal(state.enabled, true);
      assert.equal(locks.acquiredNames.length, prevCount + 1);
      assert.equal(locks.acquiredNames.at(-1), SETTINGS_IO_LOCK);

      // Souběžný updateSettings + pushSettingsToSync se nesmí překrývat
      await Promise.all([
        updateSettings(async (fresh) => {
          await delay(20);
          return { ...fresh, showUsageInOverlay: true };
        }),
        manager.pushSettingsToSync(null)
      ]);
      assert.equal(locks.maxOverlap, 1);
      assert.ok(locks.acquiredNames.every((n) => n === SETTINGS_IO_LOCK));
    });
  });
});

describe("F2.4 • sync-codec + sync-manager: round-trip showUsageInOverlay", () => {
  it("stripApiKeysForSync a sync round-trip zachovají showUsageInOverlay bez úniku API klíčů", async () => {
    const settings = cloneDefaultSettings();
    settings.showUsageInOverlay = true;
    settings.profiles[0].apiKey = "sk-test-local-only-secret";

    const stripped = stripApiKeysForSync(settings);
    assert.equal(stripped.showUsageInOverlay, true);
    assert.equal("apiKey" in stripped.profiles[0], false);

    const encoded = await encodeSettingsToSyncRecords(settings, { deviceId: "dev-a" });
    const decoded = await decodeSyncRecordsToSettings(encoded.records);
    assert.equal(decoded.status, "ok");
    assert.equal(decoded.settings.showUsageInOverlay, true);

    const targetLocal = cloneDefaultSettings();
    targetLocal.showUsageInOverlay = false;
    targetLocal.profiles[0].apiKey = "sk-target-device-key";
    const merged = mergeSyncedSettingsWithLocalKeys(decoded.settings, targetLocal);
    assert.equal(merged.showUsageInOverlay, true);
    assert.equal(merged.profiles[0].apiKey, "sk-target-device-key");

    // End-to-end přes dvě zařízení a sdílené syncArea
    const syncArea = createMemoryArea();
    const localA = createMemoryArea({ [STORAGE_KEY]: settings });
    const localB = createMemoryArea({ [STORAGE_KEY]: targetLocal });
    const managerA = createSyncManager({
      getStorageLocal: () => localA,
      getStorageSync: () => syncArea,
      useWebLocks: false
    });
    const managerB = createSyncManager({
      getStorageLocal: () => localB,
      getStorageSync: () => syncArea,
      useWebLocks: false
    });

    await managerA.setSyncEnabled(true, { preferRemote: false });
    const pulled = await managerB.setSyncEnabled(true, { preferRemote: true });
    assert.equal(pulled.action, "pulled");
    assert.equal(pulled.settings.showUsageInOverlay, true);
    assert.equal(pulled.settings.profiles[0].apiKey, "sk-target-device-key");
  });
});

describe("F2.5 • backup-crypto + defaults + storage: limity záloh a pillHiddenDomains", () => {
  it("LIMITS.MAX_IMPORT_FILE_BYTES je odvozen z MAX_PLAINTEXT_BYTES a povolí ~1.2 MB zálohu", async () => {
    const expectedLimit =
      Math.ceil((BACKUP_CRYPTO.MAX_PLAINTEXT_BYTES + BACKUP_CRYPTO.TAG_LENGTH_BITS / 8) / 3) * 4 +
      65536;
    assert.equal(LIMITS.MAX_IMPORT_FILE_BYTES, expectedLimit);
    assert.ok(LIMITS.MAX_IMPORT_FILE_BYTES > 2 * 1024 * 1024);

    // Sestav validní konfiguraci s plaintextem ~1.2 MB (mezi starým 1 MB a 2 MB stropem)
    const bigSettings = cloneDefaultSettings();
    const pad = "a".repeat(2400);
    bigSettings.domainBlacklist = Array.from(
      { length: 500 },
      (_, i) => `d${String(i).padStart(3, "0")}-${pad}.example.com`
    );
    const plaintextBytes = new TextEncoder().encode(JSON.stringify(bigSettings)).byteLength;
    assert.ok(plaintextBytes > 1.1 * 1024 * 1024 && plaintextBytes < 1.5 * 1024 * 1024);

    const passphrase = "test-silne-heslo-2026";
    const envelope = await encryptSettingsBackup(bigSettings, passphrase, {
      iterations: BACKUP_CRYPTO.MIN_PBKDF2_ITERATIONS
    });
    const envelopeJson = JSON.stringify(envelope);
    assert.ok(envelopeJson.length > 1.5 * 1024 * 1024);
    assert.ok(envelopeJson.length < LIMITS.MAX_IMPORT_FILE_BYTES);

    const inspected = inspectBackupJsonText(envelopeJson);
    assert.equal(inspected.kind, "encrypted");
    const decrypted = await decryptSettingsBackup(inspected.envelope, passphrase);
    assert.equal(decrypted.domainBlacklist.length, 500);

    const localArea = createMemoryArea({ [STORAGE_KEY]: cloneDefaultSettings() });
    await withMockEnv({ localArea, locks: null }, async () => {
      const report = await importConfigWithReport(envelopeJson, { passphrase });
      assert.equal(report.kind, "encrypted");
      assert.equal(report.settings.domainBlacklist.length, 500);
    });
  });

  it("inspectBackupJsonText odmítne přerostlý vstup před odstraněním BOM a přijme jen pillHiddenDomains", async () => {
    const oversized = `\uFEFF${" ".repeat(LIMITS.MAX_IMPORT_FILE_BYTES + 1)}`;
    assert.throws(
      () => inspectBackupJsonText(oversized),
      (err) => err.code === "INVALID_ENVELOPE"
    );

    const pillOnlyJson = JSON.stringify({ pillHiddenDomains: ["docs.example.com", "blog.example.org"] });
    const inspected = inspectBackupJsonText(pillOnlyJson);
    assert.equal(inspected.kind, "plain");
    assert.deepEqual(inspected.payload.pillHiddenDomains, ["docs.example.com", "blog.example.org"]);

    const initial = cloneDefaultSettings();
    initial.profiles[0].apiKey = "sk-keep-me";
    const localArea = createMemoryArea({ [STORAGE_KEY]: initial });
    await withMockEnv({ localArea, locks: null }, async () => {
      const report = await importConfigWithReport(pillOnlyJson);
      assert.equal(report.kind, "plain");
      assert.deepEqual(report.settings.pillHiddenDomains, ["docs.example.com", "blog.example.org"]);
      assert.equal(report.settings.profiles[0].apiKey, "sk-keep-me");
    });
  });
});

describe("F2.6 • defaults + ai-client: kanonická URL repozitáře a OpenRouter Referer", () => {
  it("PROJECT_REPO ukazuje na nosmall/PisarIO, ale OPENROUTER_REFERER zachovává původní hodnotu", async () => {
    assert.equal(PROJECT_REPO.url, "https://github.com/nosmall/PisarIO");
    assert.equal(PROJECT_REPO.slug, "nosmall/PisarIO");
    assert.equal(OPENROUTER_REFERER, "https://github.com/nosmall/pisario");
    assert.equal(OPENROUTER_HEADERS["HTTP-Referer"], OPENROUTER_REFERER);
    assert.equal(SYNC_PUSH_DEBOUNCE_MS, 1500);

    let capturedHeaders = null;
    const res = await fetchProfileModels(
      { baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test" },
      {
        fetchImpl: async (_url, init) => {
          capturedHeaders = init.headers;
          return new Response(JSON.stringify({ data: [{ id: "google/gemini-2.5-flash" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
      }
    );
    assert.equal(res.ok, true);
    assert.equal(capturedHeaders["HTTP-Referer"], "https://github.com/nosmall/pisario");
  });
});
