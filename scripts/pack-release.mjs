/**
 * Zero-dependency balicí skript pro vydání PísařIO (Node.js 20+).
 * Vytváří v adresáři `dist/` deterministické ZIP archivy a `SHA256SUMS.txt`:
 *  1. `pisario-github-v<verze>.zip`   - pro GitHub Releases a lokální Load unpacked (se stabilním `key`)
 *  2. `pisario-webstore-v<verze>.zip` - pro Chrome Web Store (kořenový manifest BEZ pole `key`)
 *
 * Použití:
 *   node ./scripts/pack-release.mjs             # sestaví oba balíčky + SHA256SUMS.txt
 *   node ./scripts/pack-release.mjs --github    # pouze GitHub Release balíček
 *   node ./scripts/pack-release.mjs --webstore  # pouze Chrome Web Store balíček
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const EXCLUDED_NAMES = new Set([
  "_metadata",
  ".git",
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini"
]);

const EXCLUDED_EXTENSIONS = new Set([".zip", ".crx", ".pem", ".key", ".log"]);
const CHROME_WEB_STORE_MAX_DESCRIPTION = 132;
const FORBIDDEN_PERMISSIONS = new Set(["alarms", "clipboardWrite"]);

// Deterministické MS-DOS razítko (2026-01-01 00:00:00) pro reprodukovatelné SHA-256 buildy
const DETERMINISTIC_DOS_TIME = 0x0000;
const DETERMINISTIC_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const UTF8_FILENAME_FLAG = 0x0800;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Sestaví standardní PKZIP (ZIP 2.0 DEFLATE) archiv v paměti z pole `{ zipPath, data }`.
 */
export function encodeZipArchive(entries) {
  const sorted = [...entries].sort((a, b) => a.zipPath.localeCompare(b.zipPath));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const posixName = entry.zipPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const nameBuf = Buffer.from(posixName, "utf8");
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = computeCrc32(rawData);

    const deflated =
      rawData.length > 0 ? zlib.deflateRawSync(rawData, { level: 9 }) : rawData;
    const useDeflate = rawData.length > 0 && deflated.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawData;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(UTF8_FILENAME_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DETERMINISTIC_DOS_TIME, 10);
    localHeader.writeUInt16LE(DETERMINISTIC_DOS_DATE, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(UTF8_FILENAME_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DETERMINISTIC_DOS_TIME, 12);
    centralHeader.writeUInt16LE(DETERMINISTIC_DOS_DATE, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, payload);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

function collectExtensionFiles(extDir, relDir = "") {
  const currentDir = relDir ? path.join(extDir, relDir) : extDir;
  const items = fs.readdirSync(currentDir, { withFileTypes: true });
  const files = [];

  for (const item of items) {
    if (EXCLUDED_NAMES.has(item.name) || item.name.startsWith("_")) {
      continue;
    }
    const relPath = relDir ? `${relDir}/${item.name}` : item.name;
    if (item.isDirectory()) {
      files.push(...collectExtensionFiles(extDir, relPath));
    } else if (item.isFile()) {
      const ext = path.extname(item.name).toLowerCase();
      if (EXCLUDED_EXTENSIONS.has(ext)) {
        continue;
      }
      files.push({
        relPath,
        data: fs.readFileSync(path.join(extDir, relPath))
      });
    }
  }
  return files;
}

export function validateManifestForRelease(extDir, manifest) {
  if (!manifest || manifest.manifest_version !== 3) {
    throw new Error("manifest.json musí mít manifest_version: 3.");
  }
  if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version ?? ""))) {
    throw new Error(`Neplatná verze v manifest.json: ${manifest.version}`);
  }

  const description = typeof manifest.description === "string" ? manifest.description.trim() : "";
  if (!description) {
    throw new Error("manifest.json musí obsahovat neprázdný popis (description).");
  }
  if (manifest.description.length > CHROME_WEB_STORE_MAX_DESCRIPTION) {
    throw new Error(
      `manifest.description překračuje limit Chrome Web Store (${manifest.description.length} > ${CHROME_WEB_STORE_MAX_DESCRIPTION} znaků).`
    );
  }

  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  for (const perm of permissions) {
    if (FORBIDDEN_PERMISSIONS.has(perm)) {
      throw new Error(
        `manifest.json nesmí obsahovat zakázané oprávnění "${perm}" pro Chrome Web Store vydání.`
      );
    }
  }

  if (manifest.declarative_net_request) {
    const resources = Array.isArray(manifest.declarative_net_request.rule_resources)
      ? manifest.declarative_net_request.rule_resources
      : [];
    if (resources.length === 0) {
      throw new Error(
        "manifest.json obsahuje prázdný blok declarative_net_request bez platných rule_resources."
      );
    }
    for (const resource of resources) {
      const relPath = typeof resource?.path === "string" ? resource.path.trim() : "";
      if (!relPath || !fs.existsSync(path.join(extDir, relPath))) {
        throw new Error(
          `declarative_net_request odkazuje na neexistující soubor statických pravidel: ${relPath || "(prázdná cesta)"}`
        );
      }
    }
  }

  const requiredFiles = [
    manifest.background?.service_worker,
    manifest.options_ui?.page,
    ...Object.values(manifest.icons ?? {}),
    ...(manifest.content_scripts ?? []).flatMap((cs) => cs.js ?? []),
    ...(manifest.declarative_net_request?.rule_resources ?? []).map((r) => r.path)
  ].filter(Boolean);

  for (const rel of requiredFiles) {
    const abs = path.join(extDir, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Chybí soubor odkazovaný v manifest.json: ${rel}`);
    }
  }
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function buildReleaseArchives({
  rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  outDir = null,
  target = "all"
} = {}) {
  const extDir = path.join(rootDir, "pisario-extension");
  const targetOutDir = outDir ?? path.join(rootDir, "dist");
  const manifestPath = path.join(extDir, "manifest.json");

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Nenalezen manifest.json na cestě: ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  validateManifestForRelease(extDir, manifest);

  const version = manifest.version;
  const rawFiles = collectExtensionFiles(extDir);
  fs.mkdirSync(targetOutDir, { recursive: true });

  const artifacts = [];

  if (target === "all" || target === "github") {
    const githubEntries = rawFiles.map((f) => ({
      zipPath: `pisario-extension/${f.relPath}`,
      data: f.data
    }));
    const zipBuffer = encodeZipArchive(githubEntries);
    const fileName = `pisario-github-v${version}.zip`;
    const filePath = path.join(targetOutDir, fileName);
    fs.writeFileSync(filePath, zipBuffer);
    artifacts.push({
      kind: "github",
      fileName,
      filePath,
      bytes: zipBuffer.length,
      sha256: sha256Hex(zipBuffer),
      fileCount: githubEntries.length
    });
  }

  if (target === "all" || target === "webstore") {
    const storeManifest = { ...manifest };
    delete storeManifest.key;
    const storeManifestBuf = Buffer.from(`${JSON.stringify(storeManifest, null, 2)}\n`, "utf8");

    const storeEntries = rawFiles.map((f) => ({
      zipPath: f.relPath,
      data: f.relPath === "manifest.json" ? storeManifestBuf : f.data
    }));
    const zipBuffer = encodeZipArchive(storeEntries);
    const fileName = `pisario-webstore-v${version}.zip`;
    const filePath = path.join(targetOutDir, fileName);
    fs.writeFileSync(filePath, zipBuffer);
    artifacts.push({
      kind: "webstore",
      fileName,
      filePath,
      bytes: zipBuffer.length,
      sha256: sha256Hex(zipBuffer),
      fileCount: storeEntries.length
    });
  }

  const checksumLines = artifacts.map((a) => `${a.sha256}  ${a.fileName}`).join("\n") + "\n";
  const checksumPath = path.join(targetOutDir, "SHA256SUMS.txt");
  fs.writeFileSync(checksumPath, checksumLines, "utf8");

  return {
    version,
    outDir: targetOutDir,
    checksumPath,
    artifacts
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = new Set(process.argv.slice(2));
  let target = "all";
  if (args.has("--github") && !args.has("--webstore")) target = "github";
  if (args.has("--webstore") && !args.has("--github")) target = "webstore";

  const report = buildReleaseArchives({ target });
  console.log(`PisarIO v${report.version} release packages created in ${report.outDir}:`);
  for (const item of report.artifacts) {
    console.log(
      `  - ${item.fileName} (${(item.bytes / 1024).toFixed(1)} KB, ${item.fileCount} files, sha256=${item.sha256})`
    );
  }
  console.log(`  - SHA256SUMS.txt`);
}
