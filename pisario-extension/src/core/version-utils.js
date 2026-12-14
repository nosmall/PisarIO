/**
 * Čisté (Pure Core) utility pro parsování SemVer verzí, validaci GitHub repozitáře
 * a bezpečné zpracování odpovědi GitHub Releases API bez I/O závislostí.
 */

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/;

/**
 * Zvaliduje formát GitHub repozitáře `owner/repo` (ochrana proti path traversal a SSRF).
 */
export function isValidGithubRepoSlug(slug) {
  const clean = String(slug ?? "").trim();
  if (!REPO_SLUG_RE.test(clean)) {
    return false;
  }
  const [owner, repo] = clean.split("/");
  if (
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".." ||
    owner.startsWith("-") ||
    clean.includes("..")
  ) {
    return false;
  }
  return true;
}

/**
 * Normalizuje řetězec verze (např. "v1.3.0" nebo "refs/tags/v1.3.0") na strukturovaný objekt.
 */
export function parseSemver(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^refs\/tags\//i, "");
  const match = cleaned.match(SEMVER_RE);
  if (!match) {
    return null;
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ? match[4] : "";

  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const canonical = prerelease
    ? `${major}.${minor}.${patch}-${prerelease}`
    : `${major}.${minor}.${patch}`;

  return {
    major,
    minor,
    patch,
    prerelease,
    canonical
  };
}

function comparePrerelease(preA, preB) {
  if (!preA && !preB) return 0;
  // Stabilní verze má vždy vyšší prioritu než prerelease stejného čísla (1.3.0 > 1.3.0-rc.1)
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;

  const partsA = preA.split(".");
  const partsB = preB.split(".");
  const len = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < len; i += 1) {
    if (i >= partsA.length) return -1;
    if (i >= partsB.length) return 1;

    const a = partsA[i];
    const b = partsB[i];
    if (a === b) continue;

    const isNumA = /^\d+$/.test(a);
    const isNumB = /^\d+$/.test(b);
    if (isNumA && isNumB) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (isNumA !== isNumB) {
      return isNumA ? -1 : 1;
    } else {
      return a > b ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Porovná dvě SemVer verze. Vrací 1 (a > b), -1 (a < b), 0 (a === b) nebo null při neplatném formátu.
 */
export function compareSemver(versionA, versionB) {
  const a = parseSemver(versionA);
  const b = parseSemver(versionB);
  if (!a || !b) {
    return null;
  }

  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  return comparePrerelease(a.prerelease, b.prerelease);
}

/**
 * Vrátí true, pokud je `candidateVersion` striktně novější než `currentVersion`.
 */
export function isNewerVersion(candidateVersion, currentVersion) {
  return compareSemver(candidateVersion, currentVersion) === 1;
}

function isAllowedGithubReleasePageUrl(rawUrl, repoSlug) {
  try {
    const parsed = new URL(String(rawUrl ?? ""));
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") {
      return false;
    }
    const expectedPrefix = `/${repoSlug.toLowerCase()}/releases/`;
    return parsed.pathname.toLowerCase().startsWith(expectedPrefix);
  } catch {
    return false;
  }
}

function isAllowedGithubAssetUrl(rawUrl, repoSlug) {
  try {
    const parsed = new URL(String(rawUrl ?? ""));
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.hostname === "github.com") {
      const expectedPrefix = `/${repoSlug.toLowerCase()}/releases/download/`;
      return parsed.pathname.toLowerCase().startsWith(expectedPrefix);
    }
    return parsed.hostname === "objects.githubusercontent.com";
  } catch {
    return false;
  }
}

/**
 * Očistí text poznámek k vydání (Release Notes) pro bezpečné zobrazení přes textContent.
 */
export function sanitizeReleaseNotes(rawBody, maxChars = 1200) {
  const clean = String(rawBody ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\u0000/g, "")
    .trim();
  if (clean.length <= maxChars) {
    return clean;
  }
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Zvaliduje a normalizuje JSON odpověď z `GET /repos/{owner}/{repo}/releases/latest`.
 */
export function parseGithubReleasePayload(payload, repoSlug, { maxNotesChars = 1200 } = {}) {
  if (!isValidGithubRepoSlug(repoSlug)) {
    return { ok: false, reason: "INVALID_REPO_SLUG" };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, reason: "INVALID_PAYLOAD" };
  }
  if (payload.draft === true || payload.prerelease === true) {
    return { ok: false, reason: "IGNORED_UNSTABLE_RELEASE" };
  }

  const parsedVersion = parseSemver(payload.tag_name);
  if (!parsedVersion || parsedVersion.prerelease) {
    return { ok: false, reason: "INVALID_TAG_VERSION" };
  }

  const fallbackHtmlUrl = `https://github.com/${repoSlug}/releases/tag/v${parsedVersion.canonical}`;
  const releaseUrl = isAllowedGithubReleasePageUrl(payload.html_url, repoSlug)
    ? String(payload.html_url)
    : fallbackHtmlUrl;

  const assets = Array.isArray(payload.assets) ? payload.assets : [];
  let zipAsset = null;
  let checksumAsset = null;

  for (const asset of assets) {
    const name = String(asset?.name ?? "").trim();
    const url = String(asset?.browser_download_url ?? "").trim();
    if (!name || !isAllowedGithubAssetUrl(url, repoSlug)) {
      continue;
    }
    const lower = name.toLowerCase();
    if (
      !zipAsset &&
      lower.endsWith(".zip") &&
      !lower.includes("webstore") &&
      (lower.includes("pisario") || lower.includes("github") || lower.includes("extension"))
    ) {
      zipAsset = { name, url };
    }
    if (!checksumAsset && lower === "sha256sums.txt") {
      checksumAsset = { name, url };
    }
  }

  // Fallback na jakýkoliv ne-webstore .zip asset, pokud nebyl pojmenován podle konvence
  if (!zipAsset) {
    for (const asset of assets) {
      const name = String(asset?.name ?? "").trim();
      const url = String(asset?.browser_download_url ?? "").trim();
      if (
        name.toLowerCase().endsWith(".zip") &&
        !name.toLowerCase().includes("webstore") &&
        isAllowedGithubAssetUrl(url, repoSlug)
      ) {
        zipAsset = { name, url };
        break;
      }
    }
  }

  const publishedAt =
    typeof payload.published_at === "string" && !Number.isNaN(Date.parse(payload.published_at))
      ? new Date(payload.published_at).toISOString()
      : null;

  const releaseTitle = String(payload.name ?? "").trim().slice(0, 120) || `v${parsedVersion.canonical}`;

  return {
    ok: true,
    version: parsedVersion.canonical,
    tagName: String(payload.tag_name).trim(),
    releaseTitle,
    releaseUrl,
    zipDownloadUrl: zipAsset ? zipAsset.url : null,
    zipAssetName: zipAsset ? zipAsset.name : null,
    checksumUrl: checksumAsset ? checksumAsset.url : null,
    publishedAt,
    releaseNotes: sanitizeReleaseNotes(payload.body, maxNotesChars)
  };
}
