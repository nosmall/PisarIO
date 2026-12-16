/**
 * Hlavní řadič stránky Nastavení PísařIO (záložky, Blacklist domén, živá synchronizace UI).
 */
import {
  FX_STATE_STORAGE_KEY,
  STORAGE_KEY,
  SYNC_STATE_STORAGE_KEY,
  USAGE_STATS_STORAGE_KEY
} from "../core/defaults.js";
import { normalizeBlacklist, normalizeSettings } from "../core/config-schema.js";
import { mergeTopLevelChanges } from "../core/settings-merge.js";
import { getSettings, updateSettings } from "../storage.js";
import { createProfilesController } from "./options-profiles.js";
import { createTemplatesController } from "./options-templates.js";
import { createStatsController } from "./options-stats.js";
import { createSyncController } from "./options-sync.js";
import { createBackupController } from "./options-backup.js";
import { createWizardController } from "./options-wizard.js";

const statusEl = document.getElementById("global-status");
const openWizardBtn = document.getElementById("btn-open-wizard");
const appVersionBadgeEl = document.getElementById("app-version-badge");
const aboutVersionEl = document.getElementById("about-version");
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const tabPanels = {
  profiles: document.getElementById("panel-profiles"),
  templates: document.getElementById("panel-templates"),
  stats: document.getElementById("panel-stats"),
  privacy: document.getElementById("panel-privacy"),
  backup: document.getElementById("panel-backup")
};

const blacklistForm = document.getElementById("blacklist-form");
const blacklistTextarea = document.getElementById("blacklist-textarea");
const pillHiddenForm = document.getElementById("pill-hidden-domains-form");
const pillHiddenTextarea = document.getElementById("pill-hidden-domains-textarea");

const OWN_WRITE_TTL_MS = 5000;

let currentSettings = null;
let statusTimer = null;
let writeQueue = Promise.resolve();
let pendingWriteCount = 0;
let resyncAfterWrites = false;
// Otisky vlastních zápisů (JSON -> { count, timer }), aby storage.onChanged ignorovalo jen vlastní echo
const ownWrites = new Map();

function trackOwnWrite(normalizedSettings) {
  const fingerprint = JSON.stringify(normalizedSettings);
  const entry = ownWrites.get(fingerprint);
  if (entry) {
    entry.count += 1;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => ownWrites.delete(fingerprint), OWN_WRITE_TTL_MS);
  } else {
    const timer = setTimeout(() => ownWrites.delete(fingerprint), OWN_WRITE_TTL_MS);
    ownWrites.set(fingerprint, { count: 1, timer });
  }
  return fingerprint;
}

function untrackOwnWrite(fingerprint) {
  const entry = ownWrites.get(fingerprint);
  if (!entry) return false;
  entry.count -= 1;
  if (entry.count <= 0) {
    clearTimeout(entry.timer);
    ownWrites.delete(fingerprint);
  }
  return true;
}

function notify(message, variant = "success") {
  clearTimeout(statusTimer);
  statusEl.hidden = false;
  statusEl.dataset.variant = variant;
  statusEl.textContent = message;
  statusTimer = setTimeout(() => {
    statusEl.hidden = true;
  }, 4200);
}

function switchTab(tabKey) {
  tabButtons.forEach((btn) => {
    const active = btn.dataset.tab === tabKey;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  Object.entries(tabPanels).forEach(([key, panel]) => {
    const active = key === tabKey;
    panel.hidden = !active;
    panel.classList.toggle("is-active", active);
  });

  if (tabKey === "stats") {
    void statsCtrl.refresh();
  } else if (tabKey === "backup") {
    void syncCtrl.refreshOverview();
  }
}

tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

const profilesCtrl = createProfilesController({
  getState: () => currentSettings,
  onSave: persistAndRender,
  notify
});

const templatesCtrl = createTemplatesController({
  getState: () => currentSettings,
  onSave: persistAndRender,
  onReplaceState: (nextSettings, message) =>
    replaceLocalState(nextSettings, message, { triggerSyncPush: true }),
  notify
});

const statsCtrl = createStatsController({
  getState: () => currentSettings,
  notify,
  onToggleOverlayUsage: async (enabled) => {
    if (!currentSettings) {
      return false;
    }
    const nextEnabled = Boolean(enabled);
    return persistAndRender(
      { ...currentSettings, showUsageInOverlay: nextEnabled },
      nextEnabled
        ? "Zobrazení ceny, tokenů a odezvy přímo na stránce zapnuto."
        : "Zobrazení ceny, tokenů a odezvy přímo na stránce vypnuto."
    );
  }
});

const syncCtrl = createSyncController({
  getState: () => currentSettings,
  onSettingsReplaced: (
    nextSettings,
    message,
    { triggerSyncPush = false, variant = "success" } = {}
  ) =>
    replaceLocalState(nextSettings, message, {
      triggerSyncPush,
      reselectEditors: true,
      variant
    }),
  notify
});

createBackupController({
  onSettingsReplaced: (
    nextSettings,
    message,
    { triggerSyncPush = false, variant = "success" } = {}
  ) =>
    replaceLocalState(nextSettings, message, {
      triggerSyncPush,
      reselectEditors: true,
      variant
    }),
  notify
});

const wizardCtrl = createWizardController({
  getState: () => currentSettings,
  onSave: persistAndRender,
  onSettingsReplaced: (
    nextSettings,
    message,
    { triggerSyncPush = false, variant = "success" } = {}
  ) =>
    replaceLocalState(nextSettings, message, {
      triggerSyncPush,
      reselectEditors: true,
      variant
    }),
  notify
});

openWizardBtn?.addEventListener("click", () => {
  void wizardCtrl.open();
});

function renderPrivacyLists() {
  blacklistTextarea.value = (currentSettings.domainBlacklist ?? []).join("\n");
  if (pillHiddenTextarea) {
    pillHiddenTextarea.value = (currentSettings.pillHiddenDomains ?? []).join("\n");
  }
}

function renderAll({ syncEditor = false } = {}) {
  profilesCtrl.render({ syncEditor });
  templatesCtrl.render({ syncEditor });
  statsCtrl.render();
  renderPrivacyLists();
}

async function replaceLocalState(
  nextSettings,
  message,
  { triggerSyncPush = false, reselectEditors = false, variant = "success" } = {}
) {
  await writeQueue;
  currentSettings = normalizeSettings(nextSettings);
  if (reselectEditors) {
    profilesCtrl.selectFirst();
    templatesCtrl.selectFirst();
  }
  renderAll();
  if (message) {
    notify(message, variant);
  }
  if (triggerSyncPush) {
    syncCtrl.pushAfterLocalSave(currentSettings);
  } else {
    await syncCtrl.refreshOverview();
  }
}

function persistAndRender(nextSettings, successMessage) {
  // Synchronní zachycení výchozího stavu před zařazením do fronty (3-way merge F2.2)
  const base = currentSettings;
  const target = normalizeSettings(nextSettings);
  pendingWriteCount += 1;
  currentSettings = target;

  const task = writeQueue.then(async () => {
    let trackedFingerprint = null;
    try {
      const saved = await updateSettings((fresh) => {
        const merged = normalizeSettings(mergeTopLevelChanges(base, target, fresh));
        trackedFingerprint = trackOwnWrite(merged);
        return merged;
      });
      pendingWriteCount = Math.max(0, pendingWriteCount - 1);
      if (pendingWriteCount === 0) {
        if (resyncAfterWrites) {
          resyncAfterWrites = false;
          const latest = await getSettings();
          currentSettings = latest;
          renderAll({ syncEditor: true });
        } else {
          currentSettings = saved;
          renderAll();
        }
      }
      if (successMessage) {
        notify(successMessage, "success");
      }
      syncCtrl.pushAfterLocalSave(saved);
      return true;
    } catch (err) {
      if (trackedFingerprint) {
        untrackOwnWrite(trackedFingerprint);
      }
      pendingWriteCount = Math.max(0, pendingWriteCount - 1);
      if (pendingWriteCount === 0) {
        resyncAfterWrites = false;
        try {
          currentSettings = await getSettings();
          renderAll({ syncEditor: true });
        } catch {
          // Při selhání obnovy ponech původní chybové hlášení
        }
      }
      notify(
        err instanceof Error ? err.message : "Nepodařilo se uložit nastavení.",
        "error"
      );
      return false;
    }
  });

  writeQueue = task.then(() => {}, () => {});
  return task;
}

blacklistForm.addEventListener("submit", async (evt) => {
  evt.preventDefault();
  const lines = blacklistTextarea.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const normalized = normalizeBlacklist(lines);
  await persistAndRender(
    { ...currentSettings, domainBlacklist: normalized },
    `Blacklist uložen (${normalized.length} domén).`
  );
});

pillHiddenForm?.addEventListener("submit", async (evt) => {
  evt.preventDefault();
  const lines = (pillHiddenTextarea?.value ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const normalized = normalizeBlacklist(lines);
  await persistAndRender(
    { ...currentSettings, pillHiddenDomains: normalized },
    `Skryté domény plovoucí ikony uloženy (${normalized.length}).`
  );
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync") {
    void syncCtrl.refreshOverview();
    return;
  }
  if (areaName !== "local") {
    return;
  }

  if (changes[SYNC_STATE_STORAGE_KEY]) {
    void syncCtrl.refreshOverview();
  }

  if (changes[USAGE_STATS_STORAGE_KEY] || changes[FX_STATE_STORAGE_KEY]) {
    void statsCtrl.refresh();
  }

  if (changes[STORAGE_KEY]?.newValue) {
    const nextNormalized = normalizeSettings(changes[STORAGE_KEY].newValue);
    const fingerprint = JSON.stringify(nextNormalized);
    if (untrackOwnWrite(fingerprint)) {
      return;
    }
    if (pendingWriteCount > 0) {
      resyncAfterWrites = true;
      return;
    }
    if (fingerprint !== JSON.stringify(currentSettings)) {
      currentSettings = nextNormalized;
      renderAll({ syncEditor: true });
      if (
        !syncCtrl.isSyncActionBusy() &&
        changes[SYNC_STATE_STORAGE_KEY]?.newValue?.lastDirection === "pull"
      ) {
        notify("Nastavení aktualizováno ze synchronizace prohlížeče.", "info");
      }
    }
  }
});

function renderAppVersion() {
  const rawVersion = chrome.runtime?.getManifest?.()?.version;
  const version =
    typeof rawVersion === "string" && rawVersion.trim() ? rawVersion.trim() : "1.12.2";
  const label = `v${version}`;
  if (appVersionBadgeEl) {
    appVersionBadgeEl.textContent = label;
  }
  if (aboutVersionEl) {
    aboutVersionEl.textContent = label;
  }
}

async function init() {
  renderAppVersion();
  currentSettings = await getSettings();
  profilesCtrl.selectFirst();
  templatesCtrl.selectFirst();
  renderAll();
  await Promise.all([syncCtrl.refreshOverview(), statsCtrl.refresh()]);

  const params = new URLSearchParams(window.location.search);
  if (params.get("wizard") === "1") {
    await wizardCtrl.open();
  }
}

void init();
