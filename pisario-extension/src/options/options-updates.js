/**
 * Řadič upozornění na novou verzi (horní banner) a karty Aktualizace & O aplikaci
 * v Nastavení PísařIO. Komunikuje se Service Workerem přes runtime zprávy
 * a padá zpět na přímé čtení z chrome.storage.local v testovacím prostředí.
 */
import { PROJECT_REPO, UPDATE_CHECK_STORAGE_KEY } from "../core/defaults.js";
import { isNewerVersion } from "../core/version-utils.js";

const WIN_ONELINER =
  `irm https://raw.githubusercontent.com/${PROJECT_REPO.slug}/HEAD/scripts/install-or-update.ps1 | iex`;
const UNIX_ONELINER =
  `curl -fsSL https://raw.githubusercontent.com/${PROJECT_REPO.slug}/HEAD/scripts/install-or-update.sh | bash`;

function formatDateTime(iso) {
  if (!iso) return "Zatím nekontrolováno";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Zatím nekontrolováno";
  return d.toLocaleString("cs-CZ");
}

export function createUpdatesController({ notify, onNavigateToUpdates }) {
  const headerVersionEl = document.getElementById("app-version-badge");
  const bannerEl = document.getElementById("update-banner");
  const bannerVersionEl = document.getElementById("update-banner-version");
  const bannerCurrentEl = document.getElementById("update-banner-current");
  const bannerNotesEl = document.getElementById("update-banner-notes");
  const bannerDownloadLink = document.getElementById("btn-banner-download");
  const bannerGuideBtn = document.getElementById("btn-banner-guide");
  const bannerDismissBtn = document.getElementById("btn-banner-dismiss");

  const statusBadgeEl = document.getElementById("update-status-badge");
  const currentVersionEl = document.getElementById("update-current-version");
  const latestVersionEl = document.getElementById("update-latest-version");
  const lastCheckedEl = document.getElementById("update-last-checked");
  const storeInfoEl = document.getElementById("update-store-managed-info");
  const githubControlsEl = document.getElementById("update-github-controls");
  const autoCheckToggle = document.getElementById("update-autocheck-toggle");
  const checkNowBtn = document.getElementById("btn-check-updates-now");
  const downloadZipLink = document.getElementById("btn-update-download-zip");
  const openReleasesLink = document.getElementById("btn-update-open-releases");
  const errorAlertEl = document.getElementById("update-error-alert");

  const winCmdEl = document.getElementById("update-win-cmd");
  const copyWinBtn = document.getElementById("btn-copy-win-cmd");
  const unixCmdEl = document.getElementById("update-unix-cmd");
  const copyUnixBtn = document.getElementById("btn-copy-unix-cmd");

  let latestState = null;

  if (winCmdEl) winCmdEl.textContent = WIN_ONELINER;
  if (unixCmdEl) unixCmdEl.textContent = UNIX_ONELINER;

  function getLocalFallbackVersion() {
    try {
      return chrome.runtime?.getManifest?.()?.version || "1.3.0";
    } catch {
      return "1.3.0";
    }
  }

  async function fetchStateFromBackground() {
    try {
      const response = await chrome.runtime.sendMessage({
        type: "PISARIO_GET_UPDATE_STATE"
      });
      if (response?.ok && response.state) {
        return response.state;
      }
    } catch {
      // Fallback v mockovaném testovacím prostředí bez běžícího Service Workeru
    }

    const currentVersion = getLocalFallbackVersion();
    const stored = await chrome.storage.local.get(UPDATE_CHECK_STORAGE_KEY);
    const raw = stored?.[UPDATE_CHECK_STORAGE_KEY] ?? {};
    const latestVersion = typeof raw.latestVersion === "string" ? raw.latestVersion : null;
    const hasUpdate = Boolean(latestVersion && isNewerVersion(latestVersion, currentVersion));
    const isDismissed = Boolean(hasUpdate && raw.dismissedVersion === latestVersion);

    return {
      autoCheckEnabled: typeof raw.autoCheckEnabled === "boolean" ? raw.autoCheckEnabled : true,
      lastCheckedAt: raw.lastCheckedAt ?? null,
      latestVersion,
      releaseUrl: raw.releaseUrl ?? PROJECT_REPO.releasesUrl,
      zipDownloadUrl: raw.zipDownloadUrl ?? null,
      releaseNotes: raw.releaseNotes ?? "",
      dismissedVersion: raw.dismissedVersion ?? null,
      noReleasesPublished: Boolean(raw.noReleasesPublished),
      lastError: raw.lastError ?? null,
      currentVersion,
      managedByStore: false,
      hasUpdate,
      isDismissed,
      shouldNotify: Boolean(hasUpdate && !isDismissed),
      repoUrl: PROJECT_REPO.url,
      releasesUrl: PROJECT_REPO.releasesUrl
    };
  }

  function renderState(state) {
    latestState = state;
    const currentVer = `v${state.currentVersion}`;

    if (headerVersionEl) headerVersionEl.textContent = currentVer;
    if (currentVersionEl) currentVersionEl.textContent = currentVer;
    if (openReleasesLink) openReleasesLink.href = state.releaseUrl || PROJECT_REPO.releasesUrl;

    if (state.managedByStore) {
      if (bannerEl) bannerEl.hidden = true;
      if (storeInfoEl) storeInfoEl.hidden = false;
      if (githubControlsEl) githubControlsEl.hidden = true;
      if (statusBadgeEl) {
        statusBadgeEl.textContent = "Chrome Web Store";
        statusBadgeEl.className = "badge badge-success";
      }
      return;
    }

    if (storeInfoEl) storeInfoEl.hidden = true;
    if (githubControlsEl) githubControlsEl.hidden = false;
    if (autoCheckToggle) autoCheckToggle.checked = Boolean(state.autoCheckEnabled);
    if (lastCheckedEl) lastCheckedEl.textContent = formatDateTime(state.lastCheckedAt);

    if (latestVersionEl) {
      if (state.latestVersion) {
        latestVersionEl.textContent = `v${state.latestVersion}`;
      } else if (state.noReleasesPublished) {
        latestVersionEl.textContent = `${currentVer} (zatím bez novějšího vydání)`;
      } else {
        latestVersionEl.textContent = "Zatím nezjištěno";
      }
    }

    if (statusBadgeEl) {
      if (state.hasUpdate) {
        statusBadgeEl.textContent = `Dostupná v${state.latestVersion}`;
        statusBadgeEl.className = "badge badge-primary";
      } else {
        statusBadgeEl.textContent = "Aktuální";
        statusBadgeEl.className = "badge badge-success";
      }
    }

    if (downloadZipLink) {
      if (state.zipDownloadUrl) {
        downloadZipLink.href = state.zipDownloadUrl;
        downloadZipLink.hidden = false;
      } else {
        downloadZipLink.hidden = true;
      }
    }

    if (errorAlertEl) {
      if (state.lastError) {
        errorAlertEl.textContent = state.lastError;
        errorAlertEl.hidden = false;
      } else {
        errorAlertEl.hidden = true;
      }
    }

    if (bannerEl) {
      if (state.shouldNotify && state.latestVersion) {
        bannerEl.hidden = false;
        if (bannerVersionEl) bannerVersionEl.textContent = `v${state.latestVersion}`;
        if (bannerCurrentEl) bannerCurrentEl.textContent = currentVer;
        if (bannerDownloadLink) {
          bannerDownloadLink.href =
            state.zipDownloadUrl || state.releaseUrl || PROJECT_REPO.releasesUrl;
        }
        if (bannerNotesEl) {
          if (state.releaseNotes) {
            bannerNotesEl.textContent = state.releaseNotes;
            bannerNotesEl.hidden = false;
          } else {
            bannerNotesEl.hidden = true;
          }
        }
      } else {
        bannerEl.hidden = true;
      }
    }
  }

  async function refresh() {
    const state = await fetchStateFromBackground();
    renderState(state);
    return state;
  }

  checkNowBtn?.addEventListener("click", async () => {
    checkNowBtn.disabled = true;
    const origLabel = checkNowBtn.textContent;
    checkNowBtn.textContent = "Kontroluji GitHub…";
    try {
      const response = await chrome.runtime.sendMessage({
        type: "PISARIO_CHECK_UPDATES",
        force: true
      });
      if (response?.state) {
        renderState(response.state);
      } else {
        await refresh();
      }

      if (response?.ok === false) {
        notify(response.error || "Kontrola aktualizací selhala.", "error");
      } else if (latestState?.hasUpdate) {
        notify(`Nalezena nová verze PísařIO v${latestState.latestVersion}!`, "info");
      } else {
        notify(`Používáš nejnovější verzi PísařIO (v${latestState?.currentVersion}).`, "success");
      }
    } catch {
      notify("Nepodařilo se spustit kontrolu aktualizací.", "error");
    } finally {
      checkNowBtn.disabled = false;
      checkNowBtn.textContent = origLabel;
    }
  });

  autoCheckToggle?.addEventListener("change", async () => {
    const enabled = autoCheckToggle.checked;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "PISARIO_SET_AUTO_UPDATE_CHECK",
        enabled
      });
      if (response?.state) {
        renderState(response.state);
      }
      notify(
        enabled
          ? "Automatická kontrola aktualizací z GitHubu zapnuta (1× denně)."
          : "Automatická kontrola aktualizací vypnuta.",
        "info"
      );
    } catch {
      notify("Nepodařilo se změnit nastavení kontroly aktualizací.", "error");
    }
  });

  bannerDismissBtn?.addEventListener("click", async () => {
    if (!latestState?.latestVersion) return;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "PISARIO_DISMISS_UPDATE",
        version: latestState.latestVersion
      });
      if (response?.state) {
        renderState(response.state);
      }
      notify(`Upozornění na verzi v${latestState.latestVersion} bylo skryto.`, "info");
    } catch {
      if (bannerEl) bannerEl.hidden = true;
    }
  });

  bannerGuideBtn?.addEventListener("click", () => {
    onNavigateToUpdates?.();
  });

  async function copyCommand(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      notify(`${label} zkopírován do schránky.`, "success");
    } catch {
      notify("Nepodařilo se zkopírovat příkaz do schránky.", "error");
    }
  }

  copyWinBtn?.addEventListener("click", () => void copyCommand(WIN_ONELINER, "PowerShell příkaz"));
  copyUnixBtn?.addEventListener("click", () => void copyCommand(UNIX_ONELINER, "Bash příkaz"));

  return {
    refresh
  };
}
