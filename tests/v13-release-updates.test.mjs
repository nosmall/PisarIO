import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import {
  PROJECT_REPO,
  UPDATE_CHECK_STORAGE_KEY,
  UPDATE_CONFIG
} from "../pisario-extension/src/core/defaults.js";
import {
  compareSemver,
  isNewerVersion,
  isValidGithubRepoSlug,
  parseGithubReleasePayload,
  parseSemver
} from "../pisario-extension/src/core/version-utils.js";
import {
  checkForUpdates,
  dismissUpdateVersion,
  ensureUpdateAlarm,
  getUpdateState,
  isManagedByWebStore,
  setAutoUpdateCheckEnabled
} from "../pisario-extension/src/update-checker.js";
import { buildReleaseArchives } from "../scripts/pack-release.mjs";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_DIR = path.join(ROOT_DIR, "pisario-extension");

/**
 * Minimální PKZIP čtečka pro ověření vygenerovaných ZIP archivů v testech.
 */
function readZipEntries(zipBuffer) {
  const entries = new Map();
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= 0; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "Nenalezen EOCD záznam v ZIP archivu.");

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  let cdPos = zipBuffer.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx += 1) {
    assert.equal(zipBuffer.readUInt32LE(cdPos), 0x02014b50);
    const method = zipBuffer.readUInt16LE(cdPos + 10);
    const compSize = zipBuffer.readUInt32LE(cdPos + 20);
    const uncompSize = zipBuffer.readUInt32LE(cdPos + 24);
    const nameLen = zipBuffer.readUInt16LE(cdPos + 28);
    const extraLen = zipBuffer.readUInt16LE(cdPos + 30);
    const commentLen = zipBuffer.readUInt16LE(cdPos + 32);
    const localOffset = zipBuffer.readUInt32LE(cdPos + 42);

    const name = zipBuffer.subarray(cdPos + 46, cdPos + 46 + nameLen).toString("utf8");
    assert.equal(zipBuffer.readUInt32LE(localOffset), 0x04034b50);
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSlice = zipBuffer.subarray(dataStart, dataStart + compSize);

    const raw = method === 8 ? zlib.inflateRawSync(compSlice) : Buffer.from(compSlice);
    assert.equal(raw.length, uncompSize);
    entries.set(name, raw);

    cdPos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function createChromeUpdateMock() {
  const localMap = new Map();
  const alarmsMap = new Map();
  let badgeText = "";
  let badgeColor = "";
  let actionTitle = "";

  const chromeMock = {
    runtime: {
      getManifest: () => ({ version: "1.3.0" })
    },
    storage: {
      local: {
        async get(key) {
          if (typeof key === "string") {
            return localMap.has(key) ? { [key]: structuredClone(localMap.get(key)) } : {};
          }
          return Object.fromEntries(localMap.entries());
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) {
            localMap.set(k, structuredClone(v));
          }
        }
      }
    },
    action: {
      async setBadgeText({ text }) {
        badgeText = text;
      },
      async setBadgeBackgroundColor({ color }) {
        badgeColor = color;
      },
      async setTitle({ title }) {
        actionTitle = title;
      }
    },
    alarms: {
      async get(name) {
        return alarmsMap.get(name) ?? null;
      },
      async create(name, info) {
        alarmsMap.set(name, info);
      },
      async clear(name) {
        alarmsMap.delete(name);
      }
    }
  };

  return {
    chromeMock,
    alarmsMap,
    getBadge: () => ({ badgeText, badgeColor, actionTitle })
  };
}

describe("version-utils.js — SemVer porovnávání a bezpečnost GitHub Releases parseru", () => {
  it("parsuje a porovnává SemVer verze včetně v-prefixu a prerelease tagů", () => {
    assert.equal(parseSemver("v1.3.0")?.canonical, "1.3.0");
    assert.equal(parseSemver("refs/tags/v2.0.1")?.canonical, "2.0.1");
    assert.equal(parseSemver("neplatna"), null);

    assert.equal(compareSemver("1.3.1", "1.3.0"), 1);
    assert.equal(compareSemver("1.3.0", "1.3.0"), 0);
    assert.equal(compareSemver("1.2.9", "1.3.0"), -1);
    assert.equal(compareSemver("1.3.0", "1.3.0-rc.1"), 1);
    assert.equal(isNewerVersion("v1.4.0", "1.3.0"), true);
    assert.equal(isNewerVersion("v1.3.0", "1.3.0"), false);
  });

  it("validuje GitHub repo slug a odmítá path traversal či nebezpečné URL", () => {
    assert.equal(isValidGithubRepoSlug("nosmall/pisario"), true);
    assert.equal(isValidGithubRepoSlug("../evil/repo"), false);
    assert.equal(isValidGithubRepoSlug("nosmall/.."), false);
    assert.equal(isValidGithubRepoSlug("https://github.com/nosmall/pisario"), false);

    const parsed = parseGithubReleasePayload(
      {
        tag_name: "v1.4.0",
        name: "PísařIO v1.4.0",
        draft: false,
        prerelease: false,
        html_url: "https://evil.example/phishing",
        published_at: "2026-12-14T00:00:00Z",
        body: "Novinky:\r\n- Rychlejší překlad",
        assets: [
          {
            name: "pisario-webstore-v1.4.0.zip",
            browser_download_url:
              "https://github.com/nosmall/pisario/releases/download/v1.4.0/pisario-webstore-v1.4.0.zip"
          },
          {
            name: "pisario-github-v1.4.0.zip",
            browser_download_url:
              "https://github.com/nosmall/pisario/releases/download/v1.4.0/pisario-github-v1.4.0.zip"
          },
          {
            name: "evil.zip",
            browser_download_url: "https://evil.example/malware.zip"
          }
        ]
      },
      PROJECT_REPO.slug
    );

    assert.equal(parsed.ok, true);
    assert.equal(parsed.version, "1.4.0");
    // Podvržená html_url musí spadnout na bezpečnou oficiální GitHub URL
    assert.equal(parsed.releaseUrl, "https://github.com/nosmall/pisario/releases/tag/v1.4.0");
    // Musí vybrat GitHub ZIP a ignorovat webstore ZIP i cizí doménu
    assert.equal(parsed.zipAssetName, "pisario-github-v1.4.0.zip");
    assert.equal(parsed.releaseNotes, "Novinky:\n- Rychlejší překlad");

    assert.equal(
      parseGithubReleasePayload({ tag_name: "v1.5.0", draft: true }, PROJECT_REPO.slug).ok,
      false
    );
    assert.equal(
      parseGithubReleasePayload({ tag_name: "v1.5.0-beta.1", prerelease: false }, PROJECT_REPO.slug).ok,
      false
    );
  });
});

describe("update-checker.js — GitHub kontrola, ETag cache, odznak a kompatibilita s Web Store", () => {
  it("automaticky deaktivuje kontrolu GitHubu při instalaci z Chrome Web Store (update_url)", async () => {
    const prevChrome = globalThis.chrome;
    const { chromeMock } = createChromeUpdateMock();
    globalThis.chrome = chromeMock;

    try {
      const storeManifest = {
        version: "1.3.0",
        update_url: "https://clients2.google.com/service/update2/crx"
      };
      assert.equal(isManagedByWebStore(storeManifest), true);
      assert.equal(isManagedByWebStore({ version: "1.3.0" }), false);

      let networkCalled = false;
      const res = await checkForUpdates({
        force: true,
        manifest: storeManifest,
        fetchImpl: async () => {
          networkCalled = true;
          throw new Error("Nesmí volat síť pro Chrome Web Store instalaci!");
        }
      });

      assert.equal(res.ok, true);
      assert.equal(res.skipped, "webstore");
      assert.equal(res.state.managedByStore, true);
      assert.equal(networkCalled, false);
    } finally {
      globalThis.chrome = prevChrome;
    }
  });

  it("rozsvítí odznak ↑ při nové verzi, využívá ETag 304, podporuje skrytí verze a zvládá 404", async () => {
    const prevChrome = globalThis.chrome;
    const { chromeMock, alarmsMap, getBadge } = createChromeUpdateMock();
    globalThis.chrome = chromeMock;

    try {
      await ensureUpdateAlarm();
      assert.equal(alarmsMap.has(UPDATE_CONFIG.ALARM_NAME), true);

      // 1. Před prvním vydáním na GitHubu (HTTP 404) nehlásí chybu a nechá prázdný odznak
      const first404 = await checkForUpdates({
        force: true,
        fetchImpl: async () => new Response("Not Found", { status: 404 })
      });
      assert.equal(first404.ok, true);
      assert.equal(first404.noReleasesPublished, true);
      assert.equal(first404.state.lastError, null);
      assert.equal(getBadge().badgeText, "");

      // 2. Vydání nové verze v1.4.0 -> odznak ↑ a uložení ETagu
      const seenHeaders = [];
      const foundUpdate = await checkForUpdates({
        force: true,
        fetchImpl: async (_url, init) => {
          seenHeaders.push(init.headers);
          return new Response(
            JSON.stringify({
              tag_name: "v1.4.0",
              name: "PísařIO v1.4.0",
              draft: false,
              prerelease: false,
              html_url: "https://github.com/nosmall/pisario/releases/tag/v1.4.0",
              body: "Vylepšená synchronizace",
              assets: [
                {
                  name: "pisario-github-v1.4.0.zip",
                  browser_download_url:
                    "https://github.com/nosmall/pisario/releases/download/v1.4.0/pisario-github-v1.4.0.zip"
                }
              ]
            }),
            { status: 200, headers: { etag: 'W/"rel-140"' } }
          );
        }
      });

      assert.equal(foundUpdate.ok, true);
      assert.equal(foundUpdate.state.hasUpdate, true);
      assert.equal(foundUpdate.state.shouldNotify, true);
      assert.equal(getBadge().badgeText, UPDATE_CONFIG.BADGE_TEXT);

      // 3. Opakovaná kontrola pošle If-None-Match a zpracuje 304 Not Modified
      const cached304 = await checkForUpdates({
        force: true,
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers["If-None-Match"], 'W/"rel-140"');
          return new Response(null, { status: 304 });
        }
      });
      assert.equal(cached304.ok, true);
      assert.equal(cached304.notModified, true);
      assert.equal(cached304.state.latestVersion, "1.4.0");

      // 4. Skrytí upozornění pro v1.4.0 zhasne odznak ↑
      const dismissed = await dismissUpdateVersion("1.4.0");
      assert.equal(dismissed.isDismissed, true);
      assert.equal(dismissed.shouldNotify, false);
      assert.equal(getBadge().badgeText, "");

      // 5. Vypnutí automatické kontroly zruší periodický alarm
      await setAutoUpdateCheckEnabled(false);
      assert.equal(alarmsMap.has(UPDATE_CONFIG.ALARM_NAME), false);
      const current = await getUpdateState();
      assert.equal(current.autoCheckEnabled, false);
    } finally {
      globalThis.chrome = prevChrome;
    }
  });
});

describe("pack-release.mjs — Tvorba GitHub a Chrome Web Store ZIP balíčků + SHA256SUMS.txt", () => {
  it("vygeneruje deterministické ZIP archivy bez _metadata a odstraní `key` z Web Store manifestu", () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "pisario-pack-test-"));
    try {
      const report = buildReleaseArchives({ rootDir: ROOT_DIR, outDir: tmpOut, target: "all" });
      assert.equal(report.version, "1.3.0");
      assert.equal(report.artifacts.length, 2);

      const sumsText = fs.readFileSync(report.checksumPath, "utf8");
      for (const art of report.artifacts) {
        const buf = fs.readFileSync(art.filePath);
        const realSha = crypto.createHash("sha256").update(buf).digest("hex");
        assert.equal(realSha, art.sha256);
        assert.ok(sumsText.includes(`${realSha}  ${art.fileName}`));
      }

      const ghArt = report.artifacts.find((a) => a.kind === "github");
      const wsArt = report.artifacts.find((a) => a.kind === "webstore");

      const ghEntries = readZipEntries(fs.readFileSync(ghArt.filePath));
      const wsEntries = readZipEntries(fs.readFileSync(wsArt.filePath));

      for (const key of [...ghEntries.keys(), ...wsEntries.keys()]) {
        assert.equal(key.includes("_metadata"), false, `ZIP nesmí obsahovat _metadata: ${key}`);
      }

      const ghManifest = JSON.parse(ghEntries.get("pisario-extension/manifest.json").toString("utf8"));
      const wsManifest = JSON.parse(wsEntries.get("manifest.json").toString("utf8"));

      assert.equal(typeof ghManifest.key, "string");
      assert.ok(ghManifest.key.length > 100);
      assert.equal("key" in wsManifest, false, "Web Store manifest nesmí obsahovat vývojářské pole `key`");
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});

describe("CDP E2E (v1.3) — Stabilní Extension ID a aktualizační banner v reálném Chrome", () => {
  it("načte rozbalené rozšíření se stabilním ID z manifest.key a zobrazí i skryje banner nové verze", async () => {
    const chromePath = findChromiumBinary();
    assert.ok(chromePath, "Nenalezen lokální prohlížeč Chrome/Edge pro CDP test.");

    const session = await launchUnpackedExtensionOptionsSession(chromePath, EXT_DIR);
    try {
      // Ověření deterministického Extension ID odvozeného z veřejného RSA klíče v manifest.json
      assert.equal(session.extensionId, "pkmcinfjpapaeafblhjdomiacbljkdpi");

      const uiState = await session.evalJson(`(async () => {
        const versionTag = document.getElementById("app-version-badge")?.textContent?.trim();
        const bannerHiddenInitially = document.getElementById("update-banner")?.hidden;

        // Simuluj novou verzi v1.4.0 v úložišti a ověř okamžité zobrazení banneru
        await chrome.storage.local.set({
          "${UPDATE_CHECK_STORAGE_KEY}": {
            autoCheckEnabled: true,
            lastCheckedAt: new Date().toISOString(),
            latestVersion: "1.4.0",
            releaseTitle: "PísařIO v1.4.0",
            releaseUrl: "https://github.com/nosmall/pisario/releases/tag/v1.4.0",
            zipDownloadUrl: "https://github.com/nosmall/pisario/releases/download/v1.4.0/pisario-github-v1.4.0.zip",
            releaseNotes: "• Nová funkce A\\n• Oprava B",
            dismissedVersion: null
          }
        });
        await new Promise((r) => setTimeout(r, 80));

        const banner = document.getElementById("update-banner");
        const bannerVisible = !banner.hidden && getComputedStyle(banner).display !== "none";
        const bannerVer = document.getElementById("update-banner-version")?.textContent?.trim();
        const notesText = document.getElementById("update-banner-notes")?.textContent;

        // Klikni na "Skrýt pro tuto verzi"
        document.getElementById("btn-banner-dismiss").click();
        await new Promise((r) => setTimeout(r, 80));
        const bannerHiddenAfterDismiss = banner.hidden;

        // Otevři kartu Záloha, Sync & Aktualizace a zkontroluj 1-klikové příkazy
        document.querySelector('.tab-btn[data-tab="backup"]').click();
        await new Promise((r) => setTimeout(r, 50));
        const winCmd = document.getElementById("update-win-cmd")?.textContent;

        return {
          versionTag,
          bannerHiddenInitially,
          bannerVisible,
          bannerVer,
          notesText,
          bannerHiddenAfterDismiss,
          winCmd
        };
      })()`);

      assert.equal(uiState.versionTag, "v1.3.0");
      assert.equal(uiState.bannerHiddenInitially, true);
      assert.equal(uiState.bannerVisible, true);
      assert.equal(uiState.bannerVer, "v1.4.0");
      assert.ok(uiState.notesText.includes("Nová funkce A"));
      assert.equal(uiState.bannerHiddenAfterDismiss, true);
      assert.ok(uiState.winCmd.includes("nosmall/pisario"));
      assert.deepEqual(session.getRuntimeErrors(), []);
    } finally {
      await session.close();
    }
  });
});
