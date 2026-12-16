/**
 * Řadič souborového exportu a importu konfigurace PísařIO:
 * - Výchozí sanitizovaný export bez API klíčů (pisario-config.json)
 * - Šifrovaný export zálohy včetně API klíčů přes Web Crypto API (PBKDF2-SHA256 + AES-256-GCM)
 * - Import s automatickým rozpoznáním šifrovaného i prostého formátu JSON
 */
import { LIMITS } from "../core/defaults.js";
import { validatePassphrase } from "../core/backup-crypto.js";
import {
  exportConfigJson,
  exportEncryptedBackupJson,
  importConfigWithReport,
  inspectImportJson
} from "../storage.js";

function formatMegabytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "").replace(".", ",")} MB`;
}

const MAX_IMPORT_FILE_MB_LABEL = formatMegabytes(LIMITS.MAX_IMPORT_FILE_BYTES);

function pluralCs(count, one, few, many) {
  if (count === 1) return one;
  if (count >= 2 && count <= 4) return few;
  return many;
}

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

function triggerJsonDownload(jsonString, filename) {
  const blob = new Blob([jsonString], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindPasswordToggle(inputEl, buttonEl) {
  buttonEl.addEventListener("click", () => {
    const isHidden = inputEl.type === "password";
    inputEl.type = isHidden ? "text" : "password";
    buttonEl.textContent = isHidden ? "Skrýt" : "Zobrazit";
  });
}

function resetPasswordInput(inputEl, toggleBtn = null) {
  inputEl.value = "";
  inputEl.type = "password";
  if (toggleBtn) {
    toggleBtn.textContent = "Zobrazit";
  }
}

export function createBackupController({ onSettingsReplaced, notify }) {
  const exportPlainBtn = document.getElementById("btn-export-config");
  const encryptedExportForm = document.getElementById("encrypted-export-form");
  const exportPassInput = document.getElementById("export-passphrase");
  const exportPassConfirmInput = document.getElementById("export-passphrase-confirm");
  const exportPassToggleBtn = document.getElementById("btn-toggle-export-pass");
  const exportEncryptedAlert = document.getElementById("export-encrypted-alert");
  const exportEncryptedBtn = document.getElementById("btn-export-encrypted");

  const importForm = document.getElementById("import-config-form");
  const importFileInput = document.getElementById("import-file-input");
  const importFileStatusEl = document.getElementById("import-file-status");
  const importPassWrap = document.getElementById("import-passphrase-wrap");
  const importPassInput = document.getElementById("import-passphrase");
  const importPassToggleBtn = document.getElementById("btn-toggle-import-pass");
  const importPreserveKeysInput = document.getElementById("import-preserve-keys");
  const importBtn = document.getElementById("btn-import-config");

  let pendingImport = null;
  let inspectSeq = 0;

  bindPasswordToggle(exportPassInput, exportPassToggleBtn);
  bindPasswordToggle(importPassInput, importPassToggleBtn);

  exportPlainBtn.addEventListener("click", async () => {
    try {
      const json = await exportConfigJson();
      triggerJsonDownload(json, "pisario-config.json");
      notify("Konfigurace exportována pro sdílení (API klíče byly odstraněny).", "success");
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Export konfigurace selhal.",
        "error"
      );
    }
  });

  encryptedExportForm.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const pass = exportPassInput.value;
    const confirmPass = exportPassConfirmInput.value;

    try {
      validatePassphrase(pass, { enforceMinLength: true });
    } catch (err) {
      setInlineAlert(
        exportEncryptedAlert,
        err instanceof Error ? err.message : "Zadej prosím dostatečně silné heslo zálohy.",
        "error"
      );
      exportPassInput.focus();
      return;
    }
    if (pass !== confirmPass) {
      setInlineAlert(exportEncryptedAlert, "Zadaná hesla zálohy se neshodují.", "error");
      exportPassConfirmInput.focus();
      return;
    }

    exportEncryptedBtn.disabled = true;
    setInlineAlert(
      exportEncryptedAlert,
      "Šifruji zálohu (PBKDF2-SHA256 + AES-256-GCM)…",
      "info"
    );

    try {
      const encryptedJson = await exportEncryptedBackupJson(pass);
      triggerJsonDownload(encryptedJson, "pisario-backup-encrypted.json");
      resetPasswordInput(exportPassInput, exportPassToggleBtn);
      resetPasswordInput(exportPassConfirmInput);
      setInlineAlert(
        exportEncryptedAlert,
        "Šifrovaná záloha včetně API klíčů byla úspěšně exportována.",
        "success"
      );
      notify("Šifrovaná záloha (včetně API klíčů) byla stažena.", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Šifrovaný export selhal.";
      setInlineAlert(exportEncryptedAlert, msg, "error");
      notify(msg, "error");
    } finally {
      exportEncryptedBtn.disabled = false;
    }
  });

  function resetImportUi() {
    inspectSeq += 1;
    pendingImport = null;
    importFileInput.value = "";
    importPassWrap.hidden = true;
    resetPasswordInput(importPassInput, importPassToggleBtn);
    setInlineAlert(importFileStatusEl, "", "info");
  }

  importFileInput.addEventListener("change", async () => {
    const seq = ++inspectSeq;
    pendingImport = null;
    importPassWrap.hidden = true;
    resetPasswordInput(importPassInput, importPassToggleBtn);

    const file = importFileInput.files?.[0];
    if (!file) {
      setInlineAlert(importFileStatusEl, "", "info");
      return;
    }

    if (file.size > LIMITS.MAX_IMPORT_FILE_BYTES) {
      setInlineAlert(
        importFileStatusEl,
        `Soubor je příliš velký (maximum je ${MAX_IMPORT_FILE_MB_LABEL}).`,
        "error"
      );
      return;
    }

    try {
      const rawText = await file.text();
      if (seq !== inspectSeq) {
        return;
      }
      const inspected = inspectImportJson(rawText);
      pendingImport = { rawText, inspected };

      if (inspected.kind === "encrypted") {
        const createdText = inspected.createdAt
          ? ` (vytvořena ${formatDateTime(inspected.createdAt)})`
          : "";
        setInlineAlert(
          importFileStatusEl,
          `Rozpoznána šifrovaná záloha PísařIO${createdText}. Zadej heslo pro dešifrování včetně API klíčů.`,
          "info"
        );
        importPassWrap.hidden = false;
        importPassInput.focus();
      } else {
        const profileLabel = pluralCs(inspected.profileCount, "profil", "profily", "profilů");
        const templateLabel = pluralCs(inspected.templateCount, "šablona", "šablony", "šablon");
        const summary = `Rozpoznána nešifrovaná konfigurace PísařIO (${inspected.profileCount} ${profileLabel}, ${inspected.templateCount} ${templateLabel}).`;
        if (inspected.hasApiKeys) {
          setInlineAlert(
            importFileStatusEl,
            `${summary} Upozornění: tento nešifrovaný soubor obsahuje čitelné API klíče – pro budoucí zálohy doporučujeme šifrovaný export.`,
            "warning"
          );
        } else {
          setInlineAlert(importFileStatusEl, summary, "info");
        }
      }
    } catch (err) {
      if (seq !== inspectSeq) {
        return;
      }
      setInlineAlert(
        importFileStatusEl,
        err instanceof Error ? err.message : "Soubor nemá platný formát PísařIO.",
        "error"
      );
    }
  });

  importForm.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const file = importFileInput.files?.[0];
    if (!file) {
      notify("Vyber nejprve soubor .json k importu.", "error");
      return;
    }
    if (file.size > LIMITS.MAX_IMPORT_FILE_BYTES) {
      notify(`Soubor je příliš velký (maximum je ${MAX_IMPORT_FILE_MB_LABEL}).`, "error");
      return;
    }

    let rawText = pendingImport?.rawText;
    let inspected = pendingImport?.inspected;

    if (!rawText || !inspected) {
      try {
        rawText = await file.text();
        inspected = inspectImportJson(rawText);
      } catch (err) {
        importPassWrap.hidden = true;
        const msg = err instanceof Error ? err.message : "Soubor nemá platný formát PísařIO.";
        setInlineAlert(importFileStatusEl, msg, "error");
        notify(msg, "error");
        return;
      }
    }

    if (inspected.kind !== "encrypted") {
      importPassWrap.hidden = true;
    }

    const passphrase = inspected.kind === "encrypted" ? importPassInput.value : "";
    if (inspected.kind === "encrypted" && !passphrase) {
      setInlineAlert(
        importFileStatusEl,
        "Zadej prosím heslo pro dešifrování zálohy.",
        "error"
      );
      importPassWrap.hidden = false;
      importPassInput.focus();
      return;
    }

    importBtn.disabled = true;
    importFileInput.disabled = true;
    if (inspected.kind === "encrypted") {
      setInlineAlert(importFileStatusEl, "Dešifruji a ověřuji zálohu…", "info");
    }

    try {
      const result = await importConfigWithReport(rawText, {
        preserveExistingKeys: importPreserveKeysInput.checked,
        passphrase
      });
      resetImportUi();
      const successMsg =
        result.kind === "encrypted"
          ? `Šifrovaná záloha úspěšně importována (obnoveno API klíčů: ${result.importedApiKeyCount}).`
          : "Konfigurace byla úspěšně importována.";
      await onSettingsReplaced(result.settings, successMsg, { triggerSyncPush: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Import konfigurace selhal.";
      setInlineAlert(importFileStatusEl, msg, "error");
      notify(msg, "error");
    } finally {
      importBtn.disabled = false;
      importFileInput.disabled = false;
    }
  });
}
