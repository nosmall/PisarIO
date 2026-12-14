/**
 * Hlavní řadič stránky Nastavení PísařIO (záložky, Blacklist domén, živá synchronizace UI).
 */
import {
  STORAGE_KEY,
  SYNC_STATE_STORAGE_KEY,
  UPDATE_CHECK_STORAGE_KEY
} from "../core/defaults.js";
import { normalizeBlacklist, normalizeSettings } from "../core/config-schema.js";
import { getSettings, saveSettings } from "../storage.js";
import { createProfilesController } from "./options-profiles.js";
import { createTemplatesController } from "./options-templates.js";
import { createSyncController } from "./options-sync.js";
import { createBackupController } from "./options-backup.js";
import { createUpdatesController } from "./options-updates.js";
import { createWizardController } from "./options-wizard.js";

const statusEl = document.getElementById("global-status");
const openWizardBtn = document.getElementById("btn-open-wizard");
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const tabPanels = {
  profiles: document.getElementById("panel-profiles"),
  templates: document.getElementById("panel-templates"),
  privacy: document.getElementById("panel-privacy"),
  backup: document.getElementById("panel-backup")
};

const blacklistForm = document.getElementById("blacklist-form");
const blacklistTextarea = document.getElementById("blacklist-textarea");

let currentSettings = null;
let statusTimer = null;
let localWriteDepth = 0;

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

  if (tabKey === "backup") {
    void syncCtrl.refreshOverview();
    void updatesCtrl.refresh();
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

const updatesCtrl = createUpdatesController({
  notify,
  onNavigateToUpdates: () => {
    switchTab("backup");
    document.getElementById("updates-card")?.scrollIntoView({ behavior: "smooth" });
  }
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

function renderBlacklist() {
  blacklistTextarea.value = (currentSettings.domainBlacklist ?? []).join("\n");
}

function renderAll({ syncEditor = false } = {}) {
  profilesCtrl.render({ syncEditor });
  templatesCtrl.render({ syncEditor });
  renderBlacklist();
}

async function replaceLocalState(
  nextSettings,
  message,
  { triggerSyncPush = false, reselectEditors = false, variant = "success" } = {}
) {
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
    await syncCtrl.pushAfterLocalSave(currentSettings);
  } else {
    await syncCtrl.refreshOverview();
  }
}

async function persistAndRender(nextSettings, successMessage) {
  localWriteDepth += 1;
  try {
    currentSettings = await saveSettings(nextSettings);
    renderAll();
    if (successMessage) {
      notify(successMessage, "success");
    }
    await syncCtrl.pushAfterLocalSave(currentSettings);
  } catch (err) {
    notify(
      err instanceof Error ? err.message : "Nepodařilo se uložit nastavení.",
      "error"
    );
  } finally {
    localWriteDepth = Math.max(0, localWriteDepth - 1);
  }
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

  if (changes[UPDATE_CHECK_STORAGE_KEY]) {
    void updatesCtrl.refresh();
  }

  if (changes[STORAGE_KEY]?.newValue && localWriteDepth === 0) {
    const nextNormalized = normalizeSettings(changes[STORAGE_KEY].newValue);
    if (JSON.stringify(nextNormalized) !== JSON.stringify(currentSettings)) {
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

async function init() {
  currentSettings = await getSettings();
  profilesCtrl.selectFirst();
  templatesCtrl.selectFirst();
  renderAll();
  await syncCtrl.refreshOverview();
  await updatesCtrl.refresh();
  // Tichá neblokující kontrola aktualizací (respektuje 24h interval i vypnutý přepínač)
  void chrome.runtime
    ?.sendMessage?.({ type: "PISARIO_CHECK_UPDATES", force: false })
    ?.catch?.(() => {});

  const params = new URLSearchParams(window.location.search);
  if (params.get("wizard") === "1") {
    await wizardCtrl.open();
  }
}

void init();
