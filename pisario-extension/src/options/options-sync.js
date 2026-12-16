/**
 * Řadič sekce automatické synchronizace (chrome.storage.sync)
 * a volitelného E2E šifrovaného trezoru API klíčů na stránce Nastavení PísařIO.
 */
import { SYNC_PUSH_DEBOUNCE_MS } from "../core/defaults.js";
import { validatePassphrase } from "../core/backup-crypto.js";
import {
  clearCloudSyncData,
  deleteEncryptedKeyVault,
  getSyncOverview,
  pullSettingsFromSync,
  pushSettingsToSync,
  setSyncEnabled,
  unlockEncryptedKeyVault,
  uploadEncryptedKeyVault
} from "../sync-manager.js";

function setInlineAlert(el, message, variant = "info") {
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.className = `inline-alert inline-alert-${variant}`;
  el.textContent = message;
}

function pluralCs(count, one, few, many) {
  if (count === 1) return one;
  if (count >= 2 && count <= 4) return few;
  return many;
}

function formatDateTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("cs-CZ", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function clearPasswordField(inputEl) {
  inputEl.value = "";
  inputEl.type = "password";
}

export function createSyncController({ getState, onSettingsReplaced, notify }) {
  const syncStatusBadge = document.getElementById("sync-status-badge");
  const syncEnabledToggle = document.getElementById("sync-enabled-toggle");
  const syncCloudStatusEl = document.getElementById("sync-cloud-status");
  const syncLastTimeEl = document.getElementById("sync-last-time");
  const syncQuotaTextEl = document.getElementById("sync-quota-text");
  const syncQuotaFillEl = document.getElementById("sync-quota-fill");
  const syncErrorAlert = document.getElementById("sync-error-alert");
  const syncPullBtn = document.getElementById("btn-sync-pull");
  const syncPushBtn = document.getElementById("btn-sync-push");
  const syncClearBtn = document.getElementById("btn-sync-clear");

  const vaultStatusBadge = document.getElementById("vault-status-badge");
  const vaultCloudMetaEl = document.getElementById("vault-cloud-meta");
  const vaultUploadForm = document.getElementById("vault-upload-form");
  const vaultUploadPassInput = document.getElementById("vault-upload-pass");
  const vaultUploadConfirmInput = document.getElementById("vault-upload-pass-confirm");
  const vaultUploadBtn = document.getElementById("btn-vault-upload");
  const vaultUnlockForm = document.getElementById("vault-unlock-form");
  const vaultUnlockPassInput = document.getElementById("vault-unlock-pass");
  const vaultUnlockBtn = document.getElementById("btn-vault-unlock");
  const vaultDeleteBtn = document.getElementById("btn-vault-delete");
  const vaultFeedbackEl = document.getElementById("vault-feedback");

  let syncBusy = false;
  let pendingPushTimer = null;
  let pendingPush = false;
  let activePushPromise = null;

  function cancelPendingSyncPush() {
    if (pendingPushTimer !== null) {
      clearTimeout(pendingPushTimer);
      pendingPushTimer = null;
    }
    pendingPush = false;
  }

  async function executeSyncPush() {
    try {
      // Předání null zajistí, že sync-manager načte nejčerstvější lokální stav pod SETTINGS_IO_LOCK
      // a nepřepíše mezitím uložené změny z jiného kontextu (SW / druhá karta).
      await pushSettingsToSync(null, { force: false });
      await refreshOverview();
    } catch (err) {
      await refreshOverview();
      notify(
        `Lokálně uloženo, ale synchronizace selhala: ${err instanceof Error ? err.message : "Neznámá chyba"}`,
        "error"
      );
    }
  }

  async function flushPendingSyncPush() {
    if (pendingPushTimer !== null) {
      clearTimeout(pendingPushTimer);
      pendingPushTimer = null;
    }
    if (activePushPromise) {
      await activePushPromise;
    }
    while (pendingPush) {
      if (pendingPushTimer !== null) {
        clearTimeout(pendingPushTimer);
        pendingPushTimer = null;
      }
      pendingPush = false;
      const run = executeSyncPush();
      activePushPromise = run;
      try {
        await run;
      } finally {
        if (activePushPromise === run) {
          activePushPromise = null;
        }
      }
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void flushPendingSyncPush();
    }
  });
  window.addEventListener("pagehide", () => {
    void flushPendingSyncPush();
  });

  function renderOverview(overview) {
    if (!overview.available) {
      syncStatusBadge.className = "badge";
      syncStatusBadge.textContent = "Nedostupné";
      syncEnabledToggle.checked = false;
      syncEnabledToggle.disabled = true;
      syncCloudStatusEl.textContent = "Prohlížeč neposkytuje chrome.storage.sync";
      syncLastTimeEl.textContent = "–";
      syncPullBtn.disabled = true;
      syncPushBtn.disabled = true;
      syncClearBtn.disabled = true;
      vaultUploadBtn.disabled = true;
      vaultUnlockBtn.disabled = true;
      vaultDeleteBtn.disabled = true;
      return;
    }

    const { state, cloud, quota } = overview;
    syncEnabledToggle.disabled = syncBusy;
    if (!syncBusy) {
      syncEnabledToggle.checked = state.enabled;
    }

    syncStatusBadge.className = state.enabled ? "badge badge-success" : "badge";
    syncStatusBadge.textContent = state.enabled ? "Aktivní" : "Vypnuto";

    if (cloud.hasConfig) {
      const when = formatDateTime(cloud.updatedAt);
      const compLabel = cloud.encoding === "gzip-base64" ? "komprimováno" : "standardní";
      const sourceLabel = cloud.isFromThisDevice ? "z tohoto zařízení" : "z jiného zařízení";
      const blockLabel = pluralCs(cloud.chunkCount, "blok", "bloky", "bloků");
      syncCloudStatusEl.textContent = `Uloženo (${cloud.chunkCount} ${blockLabel}, ${compLabel}, ${sourceLabel}${when ? ` • ${when}` : ""})`;
    } else if (cloud.hasCorruptedConfig) {
      syncCloudStatusEl.textContent = "Poškozený nebo nekompatibilní záznam v cloudu";
    } else {
      syncCloudStatusEl.textContent = "V cloudu zatím není žádná kopie";
    }

    if (state.lastSyncedAt) {
      const dirLabel = state.lastDirection === "pull" ? "Staženo" : "Odesláno";
      syncLastTimeEl.textContent = `${dirLabel} • ${formatDateTime(state.lastSyncedAt)}`;
    } else {
      syncLastTimeEl.textContent = "Zatím neproběhla";
    }

    const usedKb = (quota.bytesUsed / 1024).toFixed(1).replace(".", ",");
    const totalKb = Math.round(quota.totalBytes / 1024);
    syncQuotaTextEl.textContent = `${usedKb} KB / ${totalKb} KB (${quota.percentUsed} %)`;
    syncQuotaFillEl.style.width = `${quota.percentUsed}%`;
    syncQuotaFillEl.classList.toggle("is-warning", quota.percentUsed >= 75 && quota.percentUsed < 90);
    syncQuotaFillEl.classList.toggle("is-danger", quota.percentUsed >= 90);

    setInlineAlert(syncErrorAlert, state.lastError || "", "error");

    syncPullBtn.disabled = syncBusy || !cloud.hasConfig;
    syncPushBtn.disabled = syncBusy;
    syncClearBtn.disabled = syncBusy || !(cloud.hasConfig || cloud.hasAnyConfigKeys);

    vaultStatusBadge.className = cloud.hasKeyVault ? "badge badge-accent" : "badge";
    vaultStatusBadge.textContent = cloud.hasKeyVault ? "Uloženo v cloudu" : "Neuloženo";
    vaultCloudMetaEl.textContent = cloud.hasKeyVault
      ? `V cloudu je uložen zašifrovaný trezor API klíčů${cloud.keyVaultUpdatedAt ? ` (${formatDateTime(cloud.keyVaultUpdatedAt)})` : ""}.`
      : "V cloudu zatím není uložen žádný šifrovaný trezor API klíčů.";
    vaultUploadBtn.disabled = syncBusy;
    vaultUnlockBtn.disabled = syncBusy || !cloud.hasKeyVault;
    vaultDeleteBtn.disabled = syncBusy || !cloud.hasKeyVault;
  }

  async function refreshOverview() {
    try {
      const overview = await getSyncOverview();
      renderOverview(overview);
    } catch (err) {
      setInlineAlert(
        syncErrorAlert,
        err instanceof Error ? err.message : "Nepodařilo se načíst stav synchronizace.",
        "error"
      );
    }
  }

  async function runSyncAction(fn, { flushPending = true } = {}) {
    syncBusy = true;
    await refreshOverview();
    try {
      if (flushPending) {
        await flushPendingSyncPush();
      } else {
        cancelPendingSyncPush();
        if (activePushPromise) {
          await activePushPromise;
        }
      }
      return await fn();
    } finally {
      syncBusy = false;
      await refreshOverview();
    }
  }

  syncEnabledToggle.addEventListener("change", async () => {
    const wantEnabled = syncEnabledToggle.checked;
    try {
      await runSyncAction(async () => {
        const result = await setSyncEnabled(wantEnabled, { preferRemote: true });
        if (result.action === "pulled") {
          await onSettingsReplaced(
            result.settings,
            "Synchronizace zapnuta – staženo nastavení z účtu prohlížeče (místní API klíče zachovány).",
            { triggerSyncPush: false }
          );
        } else if (result.action === "pushed") {
          notify(
            "Synchronizace zapnuta – konfigurace odeslána do účtu prohlížeče (bez API klíčů).",
            "success"
          );
        } else if (result.action === "pending") {
          notify("Synchronizace zapnuta – čekám na dokončení přenosu z cloudu.", "info");
        } else {
          notify("Automatická synchronizace na tomto zařízení byla vypnuta.", "info");
        }
      });
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Změna stavu synchronizace selhala.",
        "error"
      );
    }
  });

  syncPullBtn.addEventListener("click", async () => {
    try {
      await runSyncAction(async () => {
        const result = await pullSettingsFromSync({ force: true });
        if (result.status === "applied") {
          await onSettingsReplaced(
            result.settings,
            "Konfigurace stažena z cloudu (místní API klíče zachovány).",
            { triggerSyncPush: false }
          );
        } else if (result.status === "empty") {
          notify("V synchronizaci prohlížeče zatím nejsou žádná data.", "info");
        } else {
          notify(result.reason || "Synchronizační data zatím nejsou kompletní.", "error");
        }
      });
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Stažení z cloudu selhalo.",
        "error"
      );
    }
  });

  syncPushBtn.addEventListener("click", async () => {
    try {
      await runSyncAction(() => pushSettingsToSync(getState(), { force: true }), {
        flushPending: false
      });
      notify(
        "Místní konfigurace odeslána do synchronizace prohlížeče (bez API klíčů).",
        "success"
      );
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Odeslání do cloudu selhalo.",
        "error"
      );
    }
  });

  syncClearBtn.addEventListener("click", async () => {
    const confirmed = window.confirm(
      "Smazat synchronizovanou konfiguraci z účtu prohlížeče a vypnout automatickou synchronizaci na tomto zařízení? Místní nastavení i API klíče zůstanou nedotčeny."
    );
    if (!confirmed) return;

    try {
      await runSyncAction(() =>
        clearCloudSyncData({ includeKeyVault: false, disableLocalSync: true })
      );
      notify("Cloudová kopie konfigurace byla smazána.", "success");
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Smazání cloudové kopie selhalo.",
        "error"
      );
    }
  });

  vaultUploadForm.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const pass = vaultUploadPassInput.value;
    const confirmPass = vaultUploadConfirmInput.value;

    try {
      validatePassphrase(pass, { enforceMinLength: true });
    } catch (err) {
      setInlineAlert(
        vaultFeedbackEl,
        err instanceof Error ? err.message : "Zadej prosím dostatečně silné heslo trezoru.",
        "error"
      );
      vaultUploadPassInput.focus();
      return;
    }
    if (pass !== confirmPass) {
      setInlineAlert(vaultFeedbackEl, "Zadaná hesla trezoru se neshodují.", "error");
      vaultUploadConfirmInput.focus();
      return;
    }

    setInlineAlert(vaultFeedbackEl, "Šifruji API klíče (PBKDF2-SHA256 + AES-256-GCM)…", "info");
    try {
      const result = await runSyncAction(() => uploadEncryptedKeyVault(pass));
      clearPasswordField(vaultUploadPassInput);
      clearPasswordField(vaultUploadConfirmInput);
      const keyLabel = pluralCs(result.count, "API klíč", "API klíče", "API klíčů");
      const msg = `Zašifrováno a nahráno do Sync trezoru (${result.count} ${keyLabel}).`;
      setInlineAlert(vaultFeedbackEl, msg, "success");
      notify(msg, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Nahrání trezoru API klíčů selhalo.";
      setInlineAlert(vaultFeedbackEl, msg, "error");
      notify(msg, "error");
    }
  });

  vaultUnlockForm.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const pass = vaultUnlockPassInput.value;
    if (!pass) {
      setInlineAlert(vaultFeedbackEl, "Zadej prosím heslo pro odemčení trezoru.", "error");
      vaultUnlockPassInput.focus();
      return;
    }

    setInlineAlert(vaultFeedbackEl, "Dešifruji trezor API klíčů…", "info");
    try {
      await runSyncAction(async () => {
        const result = await unlockEncryptedKeyVault(pass);
        clearPasswordField(vaultUnlockPassInput);
        const unmatchedLabel = pluralCs(result.unmatchedCount, "klíč", "klíče", "klíčů");
        if (result.appliedCount === 0) {
          const msg =
            result.unmatchedCount > 0
              ? `Trezor byl odemčen, ale žádný klíč neodpovídá místním profilům (nespárováno: ${result.unmatchedCount} ${unmatchedLabel}). Nejprve zapni synchronizaci nebo stáhni profily z cloudu.`
              : "Trezor neobsahoval žádné klíče k doplnění.";
          setInlineAlert(vaultFeedbackEl, msg, "warning");
          await onSettingsReplaced(result.settings, msg, {
            triggerSyncPush: false,
            variant: "info"
          });
          return;
        }
        const unmatchedNote =
          result.unmatchedCount > 0
            ? ` (${result.unmatchedCount} ${unmatchedLabel} v trezoru neodpovídá žádnému místnímu profilu)`
            : "";
        const msg = `API klíče odemčeny ze Sync trezoru (doplněno profilů: ${result.appliedCount})${unmatchedNote}.`;
        setInlineAlert(vaultFeedbackEl, msg, "success");
        await onSettingsReplaced(result.settings, msg, { triggerSyncPush: false });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Odemčení trezoru API klíčů selhalo.";
      setInlineAlert(vaultFeedbackEl, msg, "error");
      notify(msg, "error");
    }
  });

  vaultDeleteBtn.addEventListener("click", async () => {
    if (
      !window.confirm(
        "Smazat zašifrovaný trezor API klíčů ze synchronizace prohlížeče? Místní API klíče v tomto prohlížeči zůstanou zachovány."
      )
    ) {
      return;
    }
    try {
      await runSyncAction(() => deleteEncryptedKeyVault());
      setInlineAlert(vaultFeedbackEl, "Šifrovaný trezor API klíčů byl ze Sync odstraněn.", "info");
      notify("Šifrovaný trezor API klíčů byl smazán ze Sync.", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Smazání trezoru selhalo.";
      setInlineAlert(vaultFeedbackEl, msg, "error");
      notify(msg, "error");
    }
  });

  function pushAfterLocalSave() {
    pendingPush = true;
    if (pendingPushTimer !== null) {
      clearTimeout(pendingPushTimer);
    }
    pendingPushTimer = setTimeout(() => {
      pendingPushTimer = null;
      void flushPendingSyncPush();
    }, SYNC_PUSH_DEBOUNCE_MS);
  }

  return {
    refreshOverview,
    pushAfterLocalSave,
    flushPendingSyncPush,
    isSyncActionBusy: () => syncBusy
  };
}
