/**
 * Kontrola dostupných aktualizací z veřejného GitHub Releases API (nosmall/pisario).
 *
 * Kompatibilita s Chrome Web Store:
 * Pokud manifest obsahuje systémové pole `update_url` (doplněné automaticky prohlížečem
 * při instalaci z Chrome Web Store), kontrola GitHubu se zcela deaktivuje a aktualizace
 * řídí samotný prohlížeč v souladu s pravidly obchodu.
 */
import {
  PROJECT_REPO,
  UPDATE_CHECK_STORAGE_KEY,
  UPDATE_CONFIG
} from "./core/defaults.js";
import {
  isNewerVersion,
  parseGithubReleasePayload,
  parseSemver
} from "./core/version-utils.js";

const DEFAULT_ACTION_TITLE = "PísařIO — Nastavení";

function getSafeManifest(manifestOverride) {
  if (manifestOverride && typeof manifestOverride === "object") {
    return manifestOverride;
  }
  try {
    return chrome.runtime?.getManifest?.() ?? { version: "0.0.0" };
  } catch {
    return { version: "0.0.0" };
  }
}

export function isManagedByWebStore(manifestOverride) {
  const manifest = getSafeManifest(manifestOverride);
  return Boolean(
    typeof manifest.update_url === "string" && manifest.update_url.trim().length > 0
  );
}

export function getCurrentExtensionVersion(manifestOverride) {
  const manifest = getSafeManifest(manifestOverride);
  const parsed = parseSemver(manifest?.version);
  return parsed ? parsed.canonical : String(manifest?.version ?? "0.0.0");
}

function normalizeStoredUpdateState(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const autoCheckEnabled =
    typeof src.autoCheckEnabled === "boolean" ? src.autoCheckEnabled : true;
  const latestParsed = parseSemver(src.latestVersion);
  const dismissedParsed = parseSemver(src.dismissedVersion);

  return {
    autoCheckEnabled,
    lastCheckedAt:
      typeof src.lastCheckedAt === "string" && !Number.isNaN(Date.parse(src.lastCheckedAt))
        ? src.lastCheckedAt
        : null,
    etag: typeof src.etag === "string" && src.etag ? src.etag.slice(0, 200) : null,
    latestVersion: latestParsed ? latestParsed.canonical : null,
    releaseTitle:
      typeof src.releaseTitle === "string" ? src.releaseTitle.slice(0, 120) : "",
    releaseUrl:
      typeof src.releaseUrl === "string" && src.releaseUrl.startsWith("https://github.com/")
        ? src.releaseUrl
        : null,
    zipDownloadUrl:
      typeof src.zipDownloadUrl === "string" && src.zipDownloadUrl.startsWith("https://")
        ? src.zipDownloadUrl
        : null,
    zipAssetName:
      typeof src.zipAssetName === "string" ? src.zipAssetName.slice(0, 120) : null,
    checksumUrl:
      typeof src.checksumUrl === "string" && src.checksumUrl.startsWith("https://")
        ? src.checksumUrl
        : null,
    publishedAt:
      typeof src.publishedAt === "string" && !Number.isNaN(Date.parse(src.publishedAt))
        ? src.publishedAt
        : null,
    releaseNotes:
      typeof src.releaseNotes === "string"
        ? src.releaseNotes.slice(0, UPDATE_CONFIG.MAX_NOTES_CHARS)
        : "",
    dismissedVersion: dismissedParsed ? dismissedParsed.canonical : null,
    noReleasesPublished: Boolean(src.noReleasesPublished),
    lastError: typeof src.lastError === "string" && src.lastError ? src.lastError : null
  };
}

function decorateUpdateState(storedState, manifestOverride) {
  const currentVersion = getCurrentExtensionVersion(manifestOverride);
  const managedByStore = isManagedByWebStore(manifestOverride);
  const hasUpdate = Boolean(
    !managedByStore &&
      storedState.latestVersion &&
      isNewerVersion(storedState.latestVersion, currentVersion)
  );
  const isDismissed = Boolean(
    hasUpdate && storedState.dismissedVersion === storedState.latestVersion
  );
  const shouldNotify = Boolean(hasUpdate && !isDismissed);

  return {
    ...storedState,
    currentVersion,
    managedByStore,
    hasUpdate,
    isDismissed,
    shouldNotify,
    repoSlug: PROJECT_REPO.slug,
    repoUrl: PROJECT_REPO.url,
    releasesUrl: PROJECT_REPO.releasesUrl
  };
}

async function readRawUpdateState() {
  const stored = await chrome.storage.local.get(UPDATE_CHECK_STORAGE_KEY);
  return normalizeStoredUpdateState(stored?.[UPDATE_CHECK_STORAGE_KEY]);
}

async function writeRawUpdateState(nextRawState) {
  const normalized = normalizeStoredUpdateState(nextRawState);
  await chrome.storage.local.set({ [UPDATE_CHECK_STORAGE_KEY]: normalized });
  return normalized;
}

export async function getUpdateState({ manifest } = {}) {
  const raw = await readRawUpdateState();
  return decorateUpdateState(raw, manifest);
}

export async function syncUpdateActionBadge({ state, manifest } = {}) {
  const effective = state ?? (await getUpdateState({ manifest }));
  try {
    if (!chrome.action?.setBadgeText) {
      return effective;
    }
    if (effective.shouldNotify && effective.latestVersion) {
      await chrome.action.setBadgeBackgroundColor({
        color: UPDATE_CONFIG.BADGE_BG_COLOR
      });
      await chrome.action.setBadgeText({ text: UPDATE_CONFIG.BADGE_TEXT });
      await chrome.action.setTitle?.({
        title: `PísařIO — Dostupná nová verze v${effective.latestVersion} (klikni pro Nastavení)`
      });
    } else {
      await chrome.action.setBadgeText({ text: "" });
      await chrome.action.setTitle?.({ title: DEFAULT_ACTION_TITLE });
    }
  } catch {
    // V headless testech bez plného chrome.action nesmí selhat
  }
  return effective;
}

export async function ensureUpdateAlarm({ manifest } = {}) {
  const state = await getUpdateState({ manifest });
  try {
    if (!chrome.alarms?.create) {
      return;
    }
    if (state.managedByStore || !state.autoCheckEnabled) {
      await chrome.alarms.clear(UPDATE_CONFIG.ALARM_NAME);
      return;
    }
    const existing = await chrome.alarms.get(UPDATE_CONFIG.ALARM_NAME);
    if (!existing) {
      await chrome.alarms.create(UPDATE_CONFIG.ALARM_NAME, {
        delayInMinutes: 5,
        periodInMinutes: UPDATE_CONFIG.ALARM_PERIOD_MINUTES
      });
    }
  } catch {
    // Ignoruj, pokud prostředí alarmy nepodporuje
  }
}

export async function setAutoUpdateCheckEnabled(enabled, { manifest } = {}) {
  const raw = await readRawUpdateState();
  const saved = await writeRawUpdateState({
    ...raw,
    autoCheckEnabled: Boolean(enabled)
  });
  const decorated = decorateUpdateState(saved, manifest);
  await ensureUpdateAlarm({ manifest });
  await syncUpdateActionBadge({ state: decorated, manifest });
  return decorated;
}

export async function dismissUpdateVersion(version, { manifest } = {}) {
  const raw = await readRawUpdateState();
  const parsed = parseSemver(version);
  const saved = await writeRawUpdateState({
    ...raw,
    dismissedVersion: parsed ? parsed.canonical : raw.latestVersion
  });
  const decorated = decorateUpdateState(saved, manifest);
  await syncUpdateActionBadge({ state: decorated, manifest });
  return decorated;
}

export async function checkForUpdates({
  force = false,
  fetchImpl = globalThis.fetch,
  manifest
} = {}) {
  const raw = await readRawUpdateState();
  const initial = decorateUpdateState(raw, manifest);

  if (initial.managedByStore) {
    await syncUpdateActionBadge({ state: initial, manifest });
    return { ok: true, skipped: "webstore", state: initial };
  }

  if (!force) {
    if (!raw.autoCheckEnabled) {
      await syncUpdateActionBadge({ state: initial, manifest });
      return { ok: true, skipped: "disabled", state: initial };
    }
    const lastMs = raw.lastCheckedAt ? Date.parse(raw.lastCheckedAt) : 0;
    if (lastMs > 0 && Date.now() - lastMs < UPDATE_CONFIG.CHECK_INTERVAL_MS) {
      await syncUpdateActionBadge({ state: initial, manifest });
      return { ok: true, skipped: "fresh", state: initial };
    }
  }

  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (raw.etag && (raw.latestVersion || raw.noReleasesPublished)) {
    headers["If-None-Match"] = raw.etag;
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort("UPDATE_FETCH_TIMEOUT"), UPDATE_CONFIG.FETCH_TIMEOUT_MS);
  const nowIso = new Date().toISOString();

  try {
    const response = await fetchImpl(PROJECT_REPO.latestReleaseApiUrl, {
      method: "GET",
      headers,
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal
    });

    if (response.status === 304) {
      const saved = await writeRawUpdateState({
        ...raw,
        lastCheckedAt: nowIso,
        lastError: null
      });
      const state = decorateUpdateState(saved, manifest);
      await syncUpdateActionBadge({ state, manifest });
      return { ok: true, notModified: true, state };
    }

    if (response.status === 404) {
      const nextEtag = response.headers?.get?.("etag") || null;
      const saved = await writeRawUpdateState({
        ...raw,
        etag: nextEtag,
        lastCheckedAt: nowIso,
        latestVersion: null,
        releaseTitle: "",
        releaseUrl: null,
        zipDownloadUrl: null,
        zipAssetName: null,
        checksumUrl: null,
        publishedAt: null,
        releaseNotes: "",
        noReleasesPublished: true,
        lastError: null
      });
      const state = decorateUpdateState(saved, manifest);
      await syncUpdateActionBadge({ state, manifest });
      return { ok: true, noReleasesPublished: true, state };
    }

    if (response.status === 403 || response.status === 429) {
      const errMsg = "GitHub API dočasně omezilo počet dotazů. Zkus kontrolu za chvíli.";
      const saved = await writeRawUpdateState({ ...raw, lastError: errMsg });
      return { ok: false, error: errMsg, state: decorateUpdateState(saved, manifest) };
    }

    if (!response.ok) {
      const errMsg = `Kontrola aktualizací selhala (HTTP ${response.status}).`;
      const saved = await writeRawUpdateState({ ...raw, lastError: errMsg });
      return { ok: false, error: errMsg, state: decorateUpdateState(saved, manifest) };
    }

    const payload = await response.json();
    const parsed = parseGithubReleasePayload(payload, PROJECT_REPO.slug, {
      maxNotesChars: UPDATE_CONFIG.MAX_NOTES_CHARS
    });
    const nextEtag = response.headers?.get?.("etag") || null;

    if (!parsed.ok) {
      const saved = await writeRawUpdateState({
        ...raw,
        etag: nextEtag,
        lastCheckedAt: nowIso,
        lastError: null
      });
      const state = decorateUpdateState(saved, manifest);
      await syncUpdateActionBadge({ state, manifest });
      return { ok: true, ignoredReason: parsed.reason, state };
    }

    const saved = await writeRawUpdateState({
      ...raw,
      etag: nextEtag,
      lastCheckedAt: nowIso,
      latestVersion: parsed.version,
      releaseTitle: parsed.releaseTitle,
      releaseUrl: parsed.releaseUrl,
      zipDownloadUrl: parsed.zipDownloadUrl,
      zipAssetName: parsed.zipAssetName,
      checksumUrl: parsed.checksumUrl,
      publishedAt: parsed.publishedAt,
      releaseNotes: parsed.releaseNotes,
      noReleasesPublished: false,
      lastError: null
    });
    const state = decorateUpdateState(saved, manifest);
    await syncUpdateActionBadge({ state, manifest });
    return { ok: true, state };
  } catch (err) {
    const isTimeout = controller.signal.aborted;
    const errMsg = isTimeout
      ? "Vypršel časový limit spojení s GitHubem."
      : `Nepodařilo se spojit s GitHubem (${err instanceof Error ? err.message : "chyba sítě"}).`;
    const saved = await writeRawUpdateState({ ...raw, lastError: errMsg });
    return { ok: false, error: errMsg, state: decorateUpdateState(saved, manifest) };
  } finally {
    clearTimeout(timerId);
  }
}
