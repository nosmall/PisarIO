import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import {
  convertPngToRgb24,
  generateStoreAssets,
  readPngMetadata
} from "../scripts/generate-store-assets.mjs";
import {
  buildReleaseArchives,
  validateManifestForRelease
} from "../scripts/pack-release.mjs";
import {
  findChromiumBinary,
  launchUnpackedExtensionOptionsSession
} from "./helpers/cdp-options-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_DIR = path.join(ROOT_DIR, "pisario-extension");
const MANIFEST_VERSION = JSON.parse(
  fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8")
).version;
const EXPECTED_PERMISSIONS = [
  "activeTab",
  "contextMenus",
  "declarativeNetRequestWithHostAccess",
  "scripting",
  "storage"
];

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

/**
 * Dekóduje 8-bit RGBA PNG (filter None) pro ověření průhledného 16px okraje store ikony.
 */
function decodeSimpleRgbaPng(pngBuffer) {
  const meta = readPngMetadata(pngBuffer);
  assert.equal(meta.colorType, 6);
  assert.equal(meta.bitDepth, 8);

  const idatParts = [];
  let pos = 8;
  while (pos + 12 <= pngBuffer.length) {
    const len = pngBuffer.readUInt32BE(pos);
    const type = pngBuffer.subarray(pos + 4, pos + 8).toString("ascii");
    if (type === "IDAT") {
      idatParts.push(pngBuffer.subarray(pos + 8, pos + 8 + len));
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = meta.width * 4;
  const rgba = Buffer.alloc(meta.width * meta.height * 4);
  for (let y = 0; y < meta.height; y += 1) {
    assert.equal(raw[y * (stride + 1)], 0);
    raw.copy(rgba, y * stride, y * (stride + 1) + 1, (y + 1) * (stride + 1));
  }
  return { ...meta, rgba };
}

describe("v1.4+ manifest.json - Chrome Web Store compliance", () => {
  it("splňuje SemVer verzi, limit popisu <= 132, přesných 5 oprávnění a čistou typografii", () => {
    const manifestPath = path.join(EXT_DIR, "manifest.json");
    const rawText = fs.readFileSync(manifestPath, "utf8");
    assert.equal(rawText.includes("\u2014"), false, "manifest.json nesmí obsahovat em-dash (U+2014).");

    const manifest = JSON.parse(rawText);
    assert.equal(manifest.manifest_version, 3);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "manifest.version musí být platný SemVer (x.y.z).");
    assert.equal(typeof manifest.description, "string");
    assert.ok(manifest.description.trim().length > 0);
    assert.ok(
      manifest.description.length <= 132,
      `manifest.description má ${manifest.description.length} znaků (limit je 132).`
    );

    const perms = [...(manifest.permissions ?? [])].sort();
    assert.deepEqual(perms, EXPECTED_PERMISSIONS);
    assert.equal(perms.includes("alarms"), false);
    assert.equal(perms.includes("clipboardWrite"), false);
    assert.equal("declarative_net_request" in manifest, false);
    assert.equal(fs.existsSync(path.join(EXT_DIR, "rules_ollama.json")), false);
  });
});

describe("pack-release.mjs - GitHub & Chrome Web Store ZIP balíčky + pre-pack validace", () => {
  it("odmítne popis > 132 znaků, oprávnění alarms i neexistující statická DNR pravidla", () => {
    const baseManifest = JSON.parse(
      fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8")
    );

    assert.throws(
      () =>
        validateManifestForRelease(EXT_DIR, {
          ...baseManifest,
          description: "A".repeat(133)
        }),
      /132/
    );

    assert.throws(
      () =>
        validateManifestForRelease(EXT_DIR, {
          ...baseManifest,
          permissions: [...baseManifest.permissions, "alarms"]
        }),
      /alarms/
    );

    assert.throws(
      () =>
        validateManifestForRelease(EXT_DIR, {
          ...baseManifest,
          declarative_net_request: {
            rule_resources: [
              { id: "dead_rule", enabled: false, path: "rules_ollama.json" }
            ]
          }
        }),
      /declarative_net_request/
    );
  });

  it("vygeneruje oba ZIP archivy a SHA256SUMS.txt bez _metadata a bez key ve Web Store ZIPu", () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "pisario-v14-pack-"));
    try {
      const report = buildReleaseArchives({ rootDir: ROOT_DIR, outDir: tmpOut, target: "all" });
      assert.equal(report.version, MANIFEST_VERSION);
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
      assert.equal(ghArt.fileName, `pisario-github-v${MANIFEST_VERSION}.zip`);
      assert.equal(wsArt.fileName, `pisario-webstore-v${MANIFEST_VERSION}.zip`);

      const ghEntries = readZipEntries(fs.readFileSync(ghArt.filePath));
      const wsEntries = readZipEntries(fs.readFileSync(wsArt.filePath));

      for (const entryName of [...ghEntries.keys(), ...wsEntries.keys()]) {
        assert.equal(entryName.includes("_metadata"), false, `ZIP nesmí obsahovat _metadata: ${entryName}`);
        assert.equal(entryName.includes("rules_ollama.json"), false, `ZIP nesmí obsahovat rules_ollama.json: ${entryName}`);
      }

      const ghManifest = JSON.parse(ghEntries.get("pisario-extension/manifest.json").toString("utf8"));
      const wsManifest = JSON.parse(wsEntries.get("manifest.json").toString("utf8"));

      assert.equal(typeof ghManifest.key, "string");
      assert.ok(ghManifest.key.length > 100);
      assert.equal("key" in wsManifest, false, "Web Store manifest nesmí obsahovat pole `key`.");
      assert.equal("declarative_net_request" in wsManifest, false);
      assert.equal((wsManifest.permissions ?? []).includes("alarms"), false);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});

describe("generate-store-assets.mjs - Chrome Web Store grafika a 24-bit RGB PNG konverze", () => {
  it("vygeneruje všech 8 podkladů s přesnými rozměry a striktně 24-bit RGB (colorType === 2)", async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), "pisario-v14-assets-"));
    try {
      const report = await generateStoreAssets({ rootDir: ROOT_DIR, outDir: tmpOut });
      assert.equal(report.assets.length, 8);

      const expectedSpec = [
        { fileName: "store-icon-128x128.png", width: 128, height: 128, colorType: 6 },
        { fileName: "01-inline-and-bubble-1280x800.png", width: 1280, height: 800, colorType: 2 },
        { fileName: "02-profiles-fallback-1280x800.png", width: 1280, height: 800, colorType: 2 },
        { fileName: "03-templates-shortcuts-1280x800.png", width: 1280, height: 800, colorType: 2 },
        { fileName: "04-ai-stats-1280x800.png", width: 1280, height: 800, colorType: 2 },
        { fileName: "05-backup-sync-1280x800.png", width: 1280, height: 800, colorType: 2 },
        { fileName: "promo-small-440x280.png", width: 440, height: 280, colorType: 2 },
        { fileName: "promo-marquee-1400x560.png", width: 1400, height: 560, colorType: 2 }
      ];

      for (const spec of expectedSpec) {
        const filePath = path.join(tmpOut, spec.fileName);
        assert.equal(fs.existsSync(filePath), true, `Chybí vygenerovaný soubor: ${spec.fileName}`);
        const buf = fs.readFileSync(filePath);
        assert.ok(buf.length > 500, `Podezřele malý PNG soubor: ${spec.fileName}`);
        const meta = readPngMetadata(buf);
        assert.equal(meta.width, spec.width, `${spec.fileName} šířka`);
        assert.equal(meta.height, spec.height, `${spec.fileName} výška`);
        assert.equal(meta.bitDepth, 8, `${spec.fileName} bitDepth`);
        assert.equal(meta.colorType, spec.colorType, `${spec.fileName} colorType`);
      }

      // Ověř 16px průhledný okraj na store-icon-128x128.png (96x96 vycentrovaná ikona)
      const iconBuf = fs.readFileSync(path.join(tmpOut, "store-icon-128x128.png"));
      const decodedIcon = decodeSimpleRgbaPng(iconBuf);
      const alphaAt = (x, y) => decodedIcon.rgba[(y * 128 + x) * 4 + 3];
      for (const [x, y] of [
        [0, 0],
        [15, 64],
        [112, 64],
        [64, 15],
        [64, 112],
        [127, 127]
      ]) {
        assert.equal(alphaAt(x, y), 0, `Pixel (${x},${y}) musí být v 16px průhledném okraji.`);
      }
      assert.equal(alphaAt(64, 64), 255, "Střed store ikony musí být neprůhledný.");

      // Ověř čistý převod RGBA -> 24-bit RGB (colorType === 2)
      const rgbIcon = convertPngToRgb24(iconBuf);
      const rgbMeta = readPngMetadata(rgbIcon);
      assert.equal(rgbMeta.width, 128);
      assert.equal(rgbMeta.height, 128);
      assert.equal(rgbMeta.colorType, 2);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});

describe("CDP E2E (v1.4+) - Stabilní dev ID, aktuální badge verze, čistý tab a karta O aplikaci", () => {
  it("načte rozbalené rozšíření v reálném Chrome bez #update-banner a bez konzolových chyb", async () => {
    const chromePath = findChromiumBinary();
    assert.ok(chromePath, "Nenalezen lokální prohlížeč Chrome/Edge pro CDP test.");

    const session = await launchUnpackedExtensionOptionsSession(chromePath, EXT_DIR);
    try {
      assert.equal(session.extensionId, "pkmcinfjpapaeafblhjdomiacbljkdpi");

      const uiState = await session.evalJson(`(async () => {
        const versionTag = document.getElementById("app-version-badge")?.textContent?.trim();
        const hasUpdateBanner = document.getElementById("update-banner") !== null;
        const backupTabBtn = document.querySelector('.tab-btn[data-tab="backup"]');
        const backupTabLabel = backupTabBtn?.textContent?.replace(/\\s+/g, " ")?.trim();

        backupTabBtn?.click();
        await new Promise((r) => setTimeout(r, 80));

        const aboutCard = document.getElementById("about-card");
        const aboutVisible = Boolean(aboutCard && getComputedStyle(aboutCard).display !== "none");
        const aboutText = aboutCard?.textContent?.replace(/\\s+/g, " ")?.trim() || "";

        return {
          versionTag,
          hasUpdateBanner,
          backupTabLabel,
          hasAboutCard: aboutCard !== null,
          aboutVisible,
          aboutText
        };
      })()`);

      assert.equal(uiState.versionTag, `v${MANIFEST_VERSION}`);
      assert.equal(uiState.hasUpdateBanner, false, "Banner #update-banner musí být odstraněn.");
      assert.equal(uiState.backupTabLabel, "Záloha & Synchronizace");
      assert.equal(uiState.hasAboutCard, true, "Chybí karta #about-card.");
      assert.equal(uiState.aboutVisible, true, "Karta #about-card musí být viditelná v záložce Záloha & Synchronizace.");
      assert.ok(uiState.aboutText.includes(MANIFEST_VERSION), `Karta #about-card musí zobrazovat verzi ${MANIFEST_VERSION}.`);
      assert.deepEqual(session.getRuntimeErrors(), []);
    } finally {
      await session.close();
    }
  });
});
