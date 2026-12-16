/**
 * 5-krokový Průvodce nastavením (Onboarding Wizard) pro PísařIO.
 * Čistý DOM bez externích závislostí – kdykoliv znovu spustitelný z hlavičky bez ničení dat.
 */
import { DEFAULT_PROFILE_IDS, DEFAULT_TEMPLATES, LIMITS, PROFILE_PRESETS, READONLY_MODES, SELECTION_PILL_MODES, TEMPLATE_KINDS, TRANSLATE_ENGINES } from "../core/defaults.js";
import { bindRecommendedTemplateProfiles, propagateOpenRouterCredentials } from "../core/config-schema.js";
import { isOpenRouterUrl, validateProfileBaseUrl } from "../core/domain-utils.js";
import { validatePassphrase } from "../core/backup-crypto.js";
import { addMissingDefaultTemplates, exportEncryptedBackupJson, importConfigWithReport, inspectImportJson, markOnboardingCompleted } from "../storage.js";
import { getSyncOverview, pullSettingsFromSync, setSyncEnabled, unlockEncryptedKeyVault, uploadEncryptedKeyVault } from "../sync-manager.js";
import { createShortcutRecorder, evaluateShortcutCandidate } from "./options-templates.js";
import { createModelPicker } from "./model-picker.js";

const STEPS = Object.freeze([
  { id: 1, short: "Start", title: "Krok 1 z 5 • Vítej v PísařIO" },
  { id: 2, short: "AI modely", title: "Krok 2 z 5 • AI připojení & Fallback" },
  { id: 3, short: "Šablony", title: "Krok 3 z 5 • Šablony, zkratky a čtení" },
  { id: 4, short: "Vyzkoušet", title: "Krok 4 z 5 • Souhrn & Živé pískoviště" },
  { id: 5, short: "Sync & Záloha", title: "Krok 5 z 5 • Hotovo – Sync & Záloha" }
]);

const SAMPLES = Object.freeze({
  cs: "Dobry den, posilam vam kratkou zpravu s par preklepy a bez hacku aby jsme otestovali ze PisarIO funguje spravne.",
  en: "Hello team, could you please review the attached draft before Friday? Let me know if anything needs clarification."
});

const PILL_MODE_OPTIONS = Object.freeze([
  [SELECTION_PILL_MODES.ALL, "Všude – stránky i textová pole (výchozí)", "Všude"],
  [SELECTION_PILL_MODES.EDITABLE, "Pouze v textových polích (input, editory)", "Jen textová pole"],
  [SELECTION_PILL_MODES.READONLY, "Pouze u statického textu na stránce", "Jen statický text"],
  [SELECTION_PILL_MODES.OFF, "Vypnuto (pouze menu a zkratky)", "Vypnuto"]
]);
const VALID_PILL_MODES = new Set(Object.values(SELECTION_PILL_MODES));

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "className") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k === "on") Object.entries(v).forEach(([ev, fn]) => node.addEventListener(ev, fn));
    else if (k in node && k !== "list") node[k] = v;
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children.flat()) {
    if (child !== undefined && child !== null && child !== false) {
      node.append(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

const errText = (err, fallback) => (err instanceof Error && err.message ? err.message : fallback);
const btn = (text, cls, onClick, extra = {}) =>
  el("button", { type: "button", className: cls, text, ...extra, on: { click: onClick } });
const row = (...children) => el("div", { className: "wizard-inline-row" }, ...children);
const section = (title, ...children) =>
  el("div", { className: "wizard-section" }, title ? el("h3", { text: title }) : null, ...children);
const field = (label, control) => el("label", { className: "field" }, el("span", { text: label }), control);
const inp = (type, id, value, placeholder, onInput, extra = {}) =>
  el("input", { type, id, value, placeholder, ...extra, on: onInput ? { input: (e) => onInput(e.target.value) } : undefined });
const selectTpl = (id, templates, selectedId, onChange) =>
  el("select", { id, on: { change: (e) => onChange(e.target.value) } }, templates.map((t) => el("option", { value: t.id, text: t.title, selected: t.id === selectedId })));

function setAlert(box, message, variant = "info") {
  if (!box) return;
  box.hidden = !message;
  box.className = message ? `inline-alert inline-alert-${variant}` : "inline-alert";
  box.textContent = message || "";
}

async function runBusy(button, alertEl, busyText, fallbackErr, task) {
  button.disabled = true;
  if (busyText) setAlert(alertEl, busyText, "info");
  try {
    await task();
  } catch (err) {
    setAlert(alertEl, errText(err, fallbackErr), "error");
  } finally {
    button.disabled = false;
  }
}

function downloadJson(jsonText, filename) {
  const url = URL.createObjectURL(new Blob([jsonText], { type: "application/json;charset=utf-8" }));
  const link = el("a", { href: url, download: filename });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatDate(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("cs-CZ", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function detectPreset(profile) {
  const url = String(profile?.baseUrl ?? "").toLowerCase();
  return isOpenRouterUrl(url) ? "openrouter" : url.includes(":1234") ? "lmstudio" : "ollama";
}

function stripWizardParam() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("wizard")) {
      url.searchParams.delete("wizard");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  } catch {
    // Mimo běžnou URL
  }
}

function createPassphraseSection({ title, desc, passId, confirmId, placeholder, btnId, btnText, disabled = false, onSubmit }) {
  const pass = inp("password", passId, "", placeholder, null, { autocomplete: "new-password" });
  const confirm = inp("password", confirmId, "", "Potvrzení hesla…", null, { autocomplete: "new-password" });
  const alertEl = el("div", { className: "inline-alert", hidden: true });
  const actionBtn = btn(btnText, "btn btn-secondary btn-sm", async () => {
    try {
      validatePassphrase(pass.value, { enforceMinLength: true });
    } catch (err) {
      return setAlert(alertEl, errText(err, "Heslo je příliš krátké."), "error");
    }
    if (pass.value !== confirm.value) return setAlert(alertEl, "Zadaná hesla se neshodují.", "error");
    await runBusy(actionBtn, alertEl, "Šifruji data (PBKDF2-SHA256 + AES-256-GCM)…", "Operace selhala.", async () => {
      const msg = await onSubmit(pass.value);
      pass.value = "";
      confirm.value = "";
      setAlert(alertEl, msg, "success");
    });
    actionBtn.disabled = disabled;
  }, { id: btnId, disabled });
  return section(title, desc ? el("p", { className: "muted", text: desc }) : null, el("div", { className: "grid-2" }, pass, confirm), row(actionBtn), alertEl);
}

export function createWizardController({ getState, onSave, onSettingsReplaced, notify }) {
  const rootEl = document.getElementById("wizard-root");
  let isOpen = false;
  let step = 1;
  let startChoice = "fresh";
  let syncOverview = null;
  let activeRecorder = null;
  let activeModelPicker = null;
  let stepNextValidator = null;
  let aiDraft = null;
  let step4Draft = null;
  let sandboxDraft = { templateId: "", text: SAMPLES.cs, result: null, userPicked: false };

  const stopRecorder = () => {
    activeRecorder?.stop({ restoreHint: true });
    activeRecorder = null;
    activeModelPicker?.destroy();
    activeModelPicker = null;
  };

  async function refreshSync() {
    try { syncOverview = await getSyncOverview(); } catch { syncOverview = null; }
  }

  function findTargetProfiles(s) {
    const map = new Map(s.profiles.map((p) => [p.id, p]));
    const all = s.fallbackChain.map((id) => map.get(id)).filter(Boolean);
    const list = all.length ? all : s.profiles;
    const openrouter = s.profiles.find((p) => p.id === DEFAULT_PROFILE_IDS.OPENROUTER_SMART) || list.find((p) => isOpenRouterUrl(p.baseUrl)) || null;
    const local = s.profiles.find((p) => p.id === DEFAULT_PROFILE_IDS.LOCAL_OLLAMA) || list.find((p) => !isOpenRouterUrl(p.baseUrl)) || null;
    return { openrouter, local, active: list.find((p) => p.enabled) || list[0] || openrouter || local };
  }

  function initAiDraft() {
    const { openrouter, local, active } = findTargetProfiles(getState());
    const preset = detectPreset(active || openrouter || local);
    const primary = preset === "openrouter" ? openrouter || active : local || active;
    const cfg = PROFILE_PRESETS[preset];
    aiDraft = {
      preset,
      primaryId: primary?.id || (preset === "openrouter" ? DEFAULT_PROFILE_IDS.OPENROUTER_SMART : DEFAULT_PROFILE_IDS.LOCAL_OLLAMA),
      primaryName: primary?.name || cfg.name,
      primaryUrl: primary?.baseUrl || cfg.baseUrl,
      primaryModel: primary?.model || cfg.model,
      primaryKey: primary?.apiKey || "",
      backupId: openrouter?.id || DEFAULT_PROFILE_IDS.OPENROUTER_SMART,
      backupModel: openrouter?.model || PROFILE_PRESETS.openrouter.model,
      backupKey: openrouter?.apiKey || ""
    };
  }

  function initStep4Draft() {
    const s = getState();
    const targetId = s.templates.find((t) => t.id === "translate-smart-cz-en")?.id || s.templates.find((t) => t.id === "quick-translate-cz-en")?.id || s.templates.find((t) => t.id !== s.defaultTemplateId)?.id || s.templates[0]?.id || "";
    step4Draft = {
      defaultTemplateId: s.defaultTemplateId,
      shortcutTemplateId: targetId,
      shortcutValue: s.templates.find((t) => t.id === targetId)?.shortcut || "",
      readonlyResultMode: s.readonlyResultMode === READONLY_MODES.INLINE ? READONLY_MODES.INLINE : READONLY_MODES.POPOVER,
      selectionPillMode: VALID_PILL_MODES.has(s.selectionPillMode) ? s.selectionPillMode : SELECTION_PILL_MODES.ALL
    };
  }

  async function close({ completed = false } = {}) {
    if (!isOpen) return;
    stopRecorder();
    isOpen = false;
    stepNextValidator = null;
    document.removeEventListener("keydown", onGlobalKeyDown);
    rootEl.hidden = true;
    rootEl.replaceChildren();
    stripWizardParam();
    try { await markOnboardingCompleted(); } catch { /* Neohrozí zavření */ }
    if (completed) notify("Průvodce nastavením dokončen – PísařIO je připraveno k použití.", "success");
  }

  function onGlobalKeyDown(evt) {
    if (!isOpen || evt.key !== "Escape" || activeRecorder?.isRecording()) return;
    evt.preventDefault();
    void close({ completed: false });
  }

  async function goToStep(nextStep, { skipSave = false } = {}) {
    if (!skipSave && stepNextValidator && nextStep > step && !(await stepNextValidator())) return;
    stopRecorder();
    stepNextValidator = null;
    step = Math.max(1, Math.min(5, nextStep));
    if (step === 2) initAiDraft();
    if (step === 3) initStep4Draft();
    if (step === 1 || step === 4 || step === 5) await refreshSync();
    render();
  }

  function renderStep1(body) {
    const hasCloud = Boolean(syncOverview?.available && syncOverview?.cloud?.hasConfig);
    const hasVault = Boolean(syncOverview?.available && syncOverview?.cloud?.hasKeyVault);
    const card = (id, key, badgeText, badgeCls, title, desc, onClick) =>
      el("button", { type: "button", id, className: `wizard-choice-card${startChoice === key ? " is-selected" : ""}`, on: { click: onClick } },
        el("span", { className: `badge${badgeCls}`, text: badgeText }),
        el("span", { className: "wizard-choice-title", text: title }),
        el("span", { className: "wizard-choice-desc", text: desc })
      );

    body.append(el("div", { className: "wizard-choice-grid" },
      card("wizard-choice-fresh", "fresh", "Nové nastavení", " badge-accent", "Nastavit PísařIO nově / aktualizovat", "Během 2 minut nastavíš lokální Ollamu, LM Studio nebo OpenRouter, šablony i zkratky (Alt+C+C), vyzkoušíš AI živě a nakonec uložíš zálohu.", () => { startChoice = "fresh"; void goToStep(2, { skipSave: true }); }),
      card("wizard-choice-transfer", "transfer", hasCloud ? "Cloudová kopie nalezena" : "Sync / Záloha", hasCloud ? " badge-success" : "", "Připojit existující Sync nebo nahrát zálohu z jiného PC", hasCloud ? "V účtu prohlížeče už máš uložené nastavení. Stáhneš jej jedním klikem, nebo nahraj soubor .json." : "Obnov nastavení z účtu prohlížeče (chrome.storage.sync) nebo ze souboru pisario-backup-encrypted.json.", () => { startChoice = "transfer"; render(); })
    ));
    if (startChoice !== "transfer" && !hasCloud) return;

    const feedback = el("div", { className: "inline-alert", hidden: true });
    const cloudInfo = !syncOverview?.available
      ? "Prohlížeč neposkytuje chrome.storage.sync – použij import ze souboru níže."
      : hasCloud
        ? `Nalezena cloudová kopie (${formatDate(syncOverview.cloud.updatedAt) || "uloženo v účtu prohlížeče"}).`
        : "V účtu prohlížeče zatím není uložena žádná cloudová kopie.";

    const pullBtn = hasCloud
      ? btn("Stáhnout z cloudu a zapnout Sync", "btn btn-primary btn-sm", () =>
          runBusy(pullBtn, feedback, "Stahuji konfiguraci z cloudu…", "Stažení z cloudu selhalo.", async () => {
            const res = await setSyncEnabled(true, { preferRemote: true });
            let next = res.settings;
            if (res.action !== "pulled") {
              const pulled = await pullSettingsFromSync({ force: true });
              if (pulled.status === "applied") next = pulled.settings;
            }
            if (next) await onSettingsReplaced(next, "Nastavení staženo z cloudu.", { triggerSyncPush: false });
            await refreshSync();
            setAlert(feedback, "Nastavení bylo úspěšně staženo z cloudu.", "success");
          }), { id: "wizard-btn-sync-pull" })
      : null;

    let vaultRow = null;
    if (hasVault) {
      const vaultPass = inp("password", "wizard-vault-unlock-pass", "", "Heslo Sync trezoru API klíčů…", null, { autocomplete: "off" });
      const unlockBtn = btn("Odemknout trezor klíčů", "btn btn-secondary btn-sm", () => {
        if (!vaultPass.value) {
          setAlert(feedback, "Zadej heslo pro odemčení trezoru API klíčů.", "error");
          return vaultPass.focus();
        }
        return runBusy(unlockBtn, feedback, "Dešifruji Sync trezor…", "Odemčení trezoru selhalo.", async () => {
          const res = await unlockEncryptedKeyVault(vaultPass.value);
          vaultPass.value = "";
          await onSettingsReplaced(res.settings, `API klíče odemčeny ze Sync trezoru (${res.appliedCount}).`, { triggerSyncPush: false });
          setAlert(feedback, `Odemčeno ${res.appliedCount} API klíčů ze Sync trezoru.`, "success");
        });
      }, { id: "wizard-btn-vault-unlock" });
      vaultRow = row(vaultPass, unlockBtn);
    }

    let pending = null;
    const fileInput = el("input", { type: "file", id: "wizard-import-file", accept: "application/json,.json" });
    const passInput = inp("password", "wizard-import-pass", "", "Heslo šifrované zálohy…", null, { autocomplete: "off" });
    const passWrap = el("div", { id: "wizard-import-pass-wrap", className: "field", hidden: true }, el("span", { text: "Heslo šifrované zálohy" }), passInput);
    const importBtn = btn("Importovat vybranou zálohu", "btn btn-secondary btn-sm", () => {
      if (!pending) return;
      if (pending.kind === "encrypted" && !passInput.value) {
        setAlert(feedback, "Zadej heslo pro dešifrování zálohy.", "error");
        return passInput.focus();
      }
      return runBusy(importBtn, feedback, "Importuji zálohu…", "Import zálohy selhal.", async () => {
        const res = await importConfigWithReport(pending.raw, { preserveExistingKeys: true, passphrase: pending.kind === "encrypted" ? passInput.value : "" });
        pending = null;
        passInput.value = "";
        passWrap.hidden = true;
        fileInput.value = "";
        await onSettingsReplaced(res.settings, "Záloha byla úspěšně importována.", { triggerSyncPush: true });
        setAlert(feedback, "Záloha importována! Můžeš pokračovat k ověření v dalších krocích.", "success");
      });
    }, { id: "wizard-btn-import-file", disabled: true });

    fileInput.addEventListener("change", async () => {
      pending = null;
      passWrap.hidden = true;
      passInput.value = "";
      importBtn.disabled = true;
      const file = fileInput.files?.[0];
      if (!file) return setAlert(feedback, "", "info");
      if (file.size > LIMITS.MAX_IMPORT_FILE_BYTES) return setAlert(feedback, `Soubor je příliš velký (max. ${(LIMITS.MAX_IMPORT_FILE_BYTES / (1024 * 1024)).toFixed(1).replace(/\.0$/, "").replace(".", ",")} MB).`, "error");
      try {
        const raw = await file.text();
        const info = inspectImportJson(raw);
        pending = { raw, kind: info.kind };
        importBtn.disabled = false;
        passWrap.hidden = info.kind !== "encrypted";
        setAlert(feedback, info.kind === "encrypted" ? "Rozpoznána šifrovaná záloha. Zadej heslo a klikni na Importovat." : `Rozpoznána konfigurace (${info.profileCount} profilů, ${info.templateCount} šablon).`, "info");
        if (info.kind === "encrypted") passInput.focus();
      } catch (err) {
        setAlert(feedback, errText(err, "Neplatný soubor zálohy."), "error");
      }
    });

    const transferPanel = section("Synchronizace prohlížeče (chrome.storage.sync)", el("p", { className: "muted", text: cloudInfo }), pullBtn ? row(pullBtn) : null, vaultRow, el("hr", { className: "section-divider" }), el("h3", { text: "Import ze souboru (.json)" }), fileInput, passWrap, row(importBtn), feedback);
    transferPanel.id = "wizard-transfer-panel";
    body.append(transferPanel);
  }

  function renderStep2(body) {
    if (!aiDraft) initAiDraft();
    const presetRow = el("div", { className: "wizard-preset-row" }, [["openrouter", "OpenRouter"], ["ollama", "Lokální Ollama"], ["lmstudio", "LM Studio"]].map(([key, label]) =>
      btn(label, `btn btn-sm wizard-preset-btn${aiDraft.preset === key ? " is-active" : ""}`, () => {
        const { openrouter, local } = findTargetProfiles(getState());
        const cfg = PROFILE_PRESETS[key];
        const target = key === "openrouter" ? openrouter : local;
        const useTarget = Boolean(target && (key === "openrouter" || detectPreset(target) === key));
        Object.assign(aiDraft, {
          preset: key,
          primaryId: target?.id || (key === "openrouter" ? DEFAULT_PROFILE_IDS.OPENROUTER_SMART : DEFAULT_PROFILE_IDS.LOCAL_OLLAMA),
          primaryName: useTarget ? target.name : cfg.name,
          primaryUrl: useTarget ? target.baseUrl : cfg.baseUrl,
          primaryModel: useTarget ? target.model : cfg.model
        });
        if (key === "openrouter") {
          aiDraft.primaryKey = aiDraft.backupKey || target?.apiKey || (aiDraft.primaryKey.startsWith("sk-or-") ? aiDraft.primaryKey : "");
        } else {
          if (aiDraft.primaryKey.startsWith("sk-or-") && !aiDraft.backupKey) aiDraft.backupKey = aiDraft.primaryKey;
          aiDraft.primaryKey = target?.apiKey || "";
        }
        render();
      }, { dataset: { wizardPreset: key } })
    ));

    const urlInput = inp("url", "wizard-primary-url", aiDraft.primaryUrl, "http://127.0.0.1:11434/v1", (v) => { aiDraft.primaryUrl = v; });
    const modelInput = inp("text", "wizard-primary-model", aiDraft.primaryModel, "google/gemini-3.8-flash nebo gemma3:12b", (v) => { aiDraft.primaryModel = v; }, { autocomplete: "off", spellcheck: false });
    const toggleModelsBtn = el("button", { type: "button", id: "wizard-btn-toggle-models", className: "btn btn-secondary btn-sm model-picker-toggle", text: "▾", title: "Otevřít seznam načtených modelů", "aria-label": "Otevřít seznam načtených modelů", hidden: true });
    const modelsPanel = el("div", { id: "wizard-primary-models-panel", className: "model-picker-panel", hidden: true });
    activeModelPicker = createModelPicker({ inputEl: modelInput, panelEl: modelsPanel, toggleBtn: toggleModelsBtn, onSelect: (modelId) => { aiDraft.primaryModel = modelId; } });
    const keyInput = inp("password", "wizard-primary-key", aiDraft.primaryKey, "sk-or-v1-…", (v) => { aiDraft.primaryKey = v; }, { autocomplete: "off", spellcheck: false });
    const primaryAlert = el("div", { id: "wizard-primary-alert", className: "inline-alert", hidden: true });

    const buildPrimary = () => {
      const cfg = PROFILE_PRESETS[aiDraft.preset] || PROFILE_PRESETS.ollama;
      const existing = getState().profiles.find((p) => p.id === aiDraft.primaryId);
      const fallbackEffort = aiDraft.preset === "openrouter" ? PROFILE_PRESETS.openrouter.reasoningEffort : PROFILE_PRESETS.ollama.reasoningEffort;
      return { id: aiDraft.primaryId, name: aiDraft.primaryName || cfg.name, baseUrl: aiDraft.primaryUrl.trim(), apiKey: aiDraft.primaryKey.trim(), model: aiDraft.primaryModel.trim(), connectTimeoutMs: cfg.connectTimeoutMs, firstByteTimeoutMs: cfg.firstByteTimeoutMs, reasoningEffort: existing?.reasoningEffort ?? fallbackEffort, denyDataCollection: true, enabled: true };
    };

    const testProfile = (button, alertEl, getProfile, label) =>
      runBusy(button, alertEl, `Testuji ${label}…`, "Nepodařilo se kontaktovat Service Worker PísařIO.", async () => {
        const profile = getProfile();
        const check = validateProfileBaseUrl(profile.baseUrl);
        if (!check.ok) return setAlert(alertEl, check.error, "error");
        if (!profile.model) return setAlert(alertEl, "Vyplň název modelu.", "error");
        const res = await chrome.runtime.sendMessage({ type: "PISARIO_TEST_PROFILE", profile });
        setAlert(alertEl, res?.ok ? `Spojení OK • ${res.latencyMs} ms` : res?.error || "Test spojení selhal.", res?.ok ? "success" : "error");
      });

    const loadModelsBtn = btn("Načíst modely", "btn btn-secondary btn-sm", () => {
      const profile = buildPrimary();
      const check = validateProfileBaseUrl(profile.baseUrl);
      if (!check.ok) return setAlert(primaryAlert, check.error, "error");
      return runBusy(loadModelsBtn, primaryAlert, "Načítám dostupné modely…", "Nepodařilo se kontaktovat Service Worker PísařIO.", async () => {
        const res = await chrome.runtime.sendMessage({ type: "PISARIO_LIST_MODELS", profile });
        if (res?.ok && Array.isArray(res.models)) {
          const items = Array.isArray(res.modelItems) && res.modelItems.length > 0 ? res.modelItems : res.models;
          activeModelPicker?.setModels(items, { sourceUrl: check.normalizedUrl, openPanel: items.length > 0 });
          setAlert(primaryAlert, items.length > 0 ? `Načteno ${items.length} modelů – vyber ze seznamu výše.` : "Server nevrátil žádné modely.", items.length > 0 ? "success" : "info");
        } else {
          setAlert(primaryAlert, res?.error || "Modely se nepodařilo načíst.", "error");
        }
      });
    }, { id: "wizard-btn-load-models" });
    const testPrimaryBtn = btn("Otestovat spojení", "btn btn-secondary btn-sm", () => testProfile(testPrimaryBtn, primaryAlert, buildPrimary, "spojení"), { id: "wizard-btn-test-primary" });

    body.append(section("Primární AI profil", presetRow, field("Base URL", urlInput), el("div", { className: "field" }, el("label", { htmlFor: "wizard-primary-model", text: "Název modelu" }), row(modelInput, toggleModelsBtn, loadModelsBtn), modelsPanel), aiDraft.preset === "openrouter" ? field("OpenRouter API klíč", keyInput) : null, row(testPrimaryBtn), primaryAlert));

    if (aiDraft.preset !== "openrouter") {
      const orKey = inp("password", "wizard-or-key", aiDraft.backupKey, "sk-or-v1-… (volitelné)", (v) => { aiDraft.backupKey = v; }, { autocomplete: "off", spellcheck: false });
      const orModel = inp("text", "wizard-or-model", aiDraft.backupModel, "google/gemini-3.8-flash", (v) => { aiDraft.backupModel = v; });
      const orAlert = el("div", { id: "wizard-or-alert", className: "inline-alert", hidden: true });
      const testOrBtn = btn("Otestovat OpenRouter", "btn btn-secondary btn-sm", () => {
        if (!aiDraft.backupKey.trim()) return setAlert(orAlert, "Vlož OpenRouter API klíč pro test.", "warning");
        return testProfile(testOrBtn, orAlert, () => {
          const prevOr = getState().profiles.find((p) => p.id === aiDraft.backupId);
          return { ...PROFILE_PRESETS.openrouter, id: aiDraft.backupId, name: "OpenRouter (Záložní)", apiKey: aiDraft.backupKey.trim(), model: aiDraft.backupModel.trim() || PROFILE_PRESETS.openrouter.model, reasoningEffort: prevOr?.reasoningEffort ?? PROFILE_PRESETS.openrouter.reasoningEffort, enabled: true };
        }, "záložní OpenRouter");
      }, { id: "wizard-btn-test-or" });
      const orSec = section("Záložní OpenRouter (Fallback při vypnuté lokální AI)", el("p", { className: "muted", text: "Při výpadku lokálního serveru PísařIO automaticky přepne na OpenRouter (data_collection: deny)." }), el("div", { className: "grid-2" }, field("OpenRouter API klíč (volitelné)", orKey), field("Záložní model", orModel)), row(testOrBtn), orAlert);
      orSec.id = "wizard-backup-or-section";
      body.append(orSec);
    }

    stepNextValidator = async () => {
      const check = validateProfileBaseUrl(aiDraft.primaryUrl);
      if (!check.ok) { setAlert(primaryAlert, check.error, "error"); urlInput.focus(); return false; }
      if (!aiDraft.primaryModel.trim()) { setAlert(primaryAlert, "Vyplň prosím název modelu primárního profilu.", "error"); modelInput.focus(); return false; }
      const s = getState();
      const cfg = PROFILE_PRESETS[aiDraft.preset] || PROFILE_PRESETS.ollama;
      let { profiles, templates } = s;
      let fallbackChain = [...s.fallbackChain];
      const upsert = (list, item, exists) => (exists ? list.map((p) => (p.id === item.id ? item : p)) : [...list, item]);
      const key = aiDraft.primaryKey.trim();
      if (aiDraft.preset === "openrouter") {
        const prev = profiles.find((p) => p.id === aiDraft.primaryId);
        const saved = { ...(prev || cfg), id: aiDraft.primaryId, name: aiDraft.primaryName || prev?.name || cfg.name, baseUrl: check.normalizedUrl, model: aiDraft.primaryModel.trim(), apiKey: key, connectTimeoutMs: prev?.connectTimeoutMs ?? cfg.connectTimeoutMs, firstByteTimeoutMs: prev?.firstByteTimeoutMs ?? cfg.firstByteTimeoutMs, reasoningEffort: prev?.reasoningEffort ?? PROFILE_PRESETS.openrouter.reasoningEffort, denyDataCollection: prev?.denyDataCollection ?? true, enabled: prev ? prev.enabled : false };
        if (key) {
          profiles = propagateOpenRouterCredentials(profiles, saved, { previousApiKey: prev?.apiKey ?? "" }).profiles;
          templates = bindRecommendedTemplateProfiles(templates, profiles).templates;
          if (!fallbackChain.includes(saved.id)) fallbackChain.unshift(saved.id);
        } else {
          profiles = upsert(profiles, saved, Boolean(prev));
          if (!fallbackChain.includes(saved.id)) fallbackChain.push(saved.id);
        }
      } else {
        const prevLocal = profiles.find((p) => p.id === aiDraft.primaryId);
        const savedLocal = { ...(prevLocal || cfg), id: aiDraft.primaryId, name: aiDraft.primaryName || prevLocal?.name || cfg.name, baseUrl: check.normalizedUrl, model: aiDraft.primaryModel.trim(), apiKey: key, connectTimeoutMs: prevLocal?.connectTimeoutMs ?? cfg.connectTimeoutMs, firstByteTimeoutMs: prevLocal?.firstByteTimeoutMs ?? cfg.firstByteTimeoutMs, reasoningEffort: prevLocal?.reasoningEffort ?? PROFILE_PRESETS.ollama.reasoningEffort, denyDataCollection: prevLocal?.denyDataCollection ?? true, enabled: true };
        profiles = upsert(profiles, savedLocal, Boolean(prevLocal));
        fallbackChain = [savedLocal.id, ...fallbackChain.filter((id) => id !== savedLocal.id)];
        const backupKey = aiDraft.backupKey.trim();
        const prevOr = profiles.find((p) => p.id === aiDraft.backupId && p.id !== savedLocal.id);
        if (backupKey) {
          const orCfg = PROFILE_PRESETS.openrouter;
          const savedOr = { ...(prevOr || orCfg), id: prevOr?.id || DEFAULT_PROFILE_IDS.OPENROUTER_SMART, name: prevOr?.name || "OpenRouter (Záložní)", baseUrl: prevOr?.baseUrl || orCfg.baseUrl, apiKey: backupKey, model: aiDraft.backupModel.trim() || prevOr?.model || orCfg.model, reasoningEffort: prevOr?.reasoningEffort ?? orCfg.reasoningEffort, denyDataCollection: prevOr?.denyDataCollection ?? true, enabled: prevOr ? prevOr.enabled : false };
          profiles = propagateOpenRouterCredentials(profiles, savedOr, { previousApiKey: prevOr?.apiKey ?? "" }).profiles;
          templates = bindRecommendedTemplateProfiles(templates, profiles).templates;
          if (!fallbackChain.includes(savedOr.id)) fallbackChain.push(savedOr.id);
        } else if (prevOr) {
          profiles = profiles.map((p) => (p.id === prevOr.id ? { ...p, apiKey: "", model: aiDraft.backupModel.trim() || p.model, reasoningEffort: p.reasoningEffort ?? PROFILE_PRESETS.openrouter.reasoningEffort } : p));
        }
      }
      await onSave({ ...s, profiles, fallbackChain, templates }, "");
      return true;
    };
  }

  function renderStep5Sync(body) {
    const keyCount = getState().profiles.filter((p) => p.apiKey?.trim()).length;
    const avail = Boolean(syncOverview?.available);
    const enabled = Boolean(syncOverview?.state?.enabled);
    const syncAlert = el("div", { className: "inline-alert", hidden: true });
    const badge = el("span", { className: `badge${enabled ? " badge-success" : ""}`, text: !avail ? "Nedostupné" : enabled ? "Aktivní" : "Vypnuto" });
    const toggle = el("input", {
      type: "checkbox",
      id: "wizard-sync-toggle",
      checked: enabled,
      disabled: !avail,
      on: {
        change: async () => {
          toggle.disabled = true;
          try {
            const res = await setSyncEnabled(toggle.checked, { preferRemote: true });
            if (res.action === "pulled" && res.settings) {
              await onSettingsReplaced(res.settings, "Synchronizace zapnuta a stažena z cloudu.", { triggerSyncPush: false });
            }
            await refreshSync();
            badge.className = `badge${toggle.checked ? " badge-success" : ""}`;
            badge.textContent = toggle.checked ? "Aktivní" : "Vypnuto";
            setAlert(syncAlert, toggle.checked ? "Automatická synchronizace zapnuta (čitelné API klíče zůstávají lokálně)." : "Automatická synchronizace vypnuta.", toggle.checked ? "success" : "info");
          } catch (err) {
            toggle.checked = !toggle.checked;
            setAlert(syncAlert, errText(err, "Změna synchronizace selhala."), "error");
          } finally {
            toggle.disabled = !avail;
          }
        }
      }
    });

    body.append(
      section("", el("div", { className: "wizard-section-head" }, el("h3", { text: "Automatická synchronizace (chrome.storage.sync)" }), badge), el("label", { className: "checkbox-row" }, toggle, el("span", { text: "Synchronizovat šablony, profily (bez čitelných klíčů), zkratky a blacklist přes účet prohlížeče" })), syncAlert),
      createPassphraseSection({
        title: "Volitelný E2E šifrovaný trezor API klíčů v Sync",
        desc: keyCount > 0 ? `Vyplněné API klíče (${keyCount}) můžeš volitelně zašifrovat (AES-256-GCM) do Sync trezoru.` : "Zatím nemáš uložený žádný API klíč – trezor můžeš doplnit kdykoliv později.",
        passId: "wizard-vault-pass",
        confirmId: "wizard-vault-pass-confirm",
        placeholder: "Heslo trezoru (min. 10 znaků)…",
        btnId: "wizard-btn-vault-upload",
        btnText: "Zašifrovat a nahrát klíče do Sync trezoru",
        disabled: !avail || keyCount === 0,
        onSubmit: async (pass) => {
          const res = await uploadEncryptedKeyVault(pass);
          await refreshSync();
          return `Zašifrováno a nahráno do Sync trezoru (API klíčů: ${res.count}).`;
        }
      }),
      createPassphraseSection({
        title: "Stáhnout kompletní šifrovanou zálohu do souboru (volitelné)",
        passId: "wizard-export-pass",
        confirmId: "wizard-export-pass-confirm",
        placeholder: "Heslo zálohy (min. 10 znaků)…",
        btnId: "wizard-btn-export-backup",
        btnText: "Stáhnout šifrovanou zálohu (pisario-backup-encrypted.json)",
        onSubmit: async (pass) => {
          downloadJson(await exportEncryptedBackupJson(pass), "pisario-backup-encrypted.json");
          return "Šifrovaná záloha pisario-backup-encrypted.json byla stažena.";
        }
      })
    );
  }

  function renderStep3Templates(body) {
    const s = getState();
    if (!step4Draft) initStep4Draft();
    const existingIds = new Set(s.templates.map((t) => t.id));
    const missing = DEFAULT_TEMPLATES.filter((t) => !existingIds.has(t.id));
    if (missing.length > 0) {
      const addBtn = btn(`+ Doplnit nové výchozí šablony (${missing.length})`, "btn btn-primary btn-sm", async () => {
        addBtn.disabled = true;
        try {
          const res = await addMissingDefaultTemplates();
          await onSettingsReplaced(res.settings, "Nové výchozí šablony byly doplněny.", { triggerSyncPush: true });
          initStep4Draft();
          render();
        } catch (err) {
          notify(errText(err, "Doplnění šablon selhalo."), "error");
          addBtn.disabled = false;
        }
      }, { id: "wizard-btn-add-missing" });
      body.append(section("Dostupné nové vestavěné šablony", el("p", { className: "muted", text: `Chybí ti nové výchozí šablony (${missing.map((t) => t.title).join(", ")}). Doplnění nic nepřepíše.` }), row(addBtn)));
    }

    const shortcutInput = inp("text", "wizard-shortcut-input", step4Draft.shortcutValue, "např. Alt+C+C", null, { autocomplete: "off", spellcheck: false });
    const shortcutTplSelect = selectTpl("wizard-shortcut-template", s.templates, step4Draft.shortcutTemplateId, (val) => {
      step4Draft.shortcutTemplateId = val;
      step4Draft.shortcutValue = getState().templates.find((t) => t.id === val)?.shortcut || "";
      shortcutInput.value = step4Draft.shortcutValue;
      activeRecorder?.validate();
    });
    const recordBtn = el("button", { type: "button", id: "wizard-btn-record-shortcut", className: "btn btn-secondary btn-sm", text: "Nahrát zkratku" });
    const clearBtn = el("button", { type: "button", id: "wizard-btn-clear-shortcut", className: "btn btn-ghost btn-sm", text: "Vymazat" });
    const hintEl = el("small", { className: "field-hint", text: "Doporučení: přiřaď Alt+C+C šabloně „Přeložit CZ ↔ EN (AI)“. Český AltGr zůstává chráněn." });
    const alertEl = el("div", { className: "inline-alert", hidden: true });

    activeRecorder = createShortcutRecorder({
      inputEl: shortcutInput,
      recordBtn,
      clearBtn,
      hintEl,
      alertEl,
      defaultHint: hintEl.textContent,
      getTemplates: () => getState().templates,
      getCandidateId: () => step4Draft.shortcutTemplateId,
      onChange: (val) => { step4Draft.shortcutValue = val; }
    });
    activeRecorder.validate();

    const radioCard = (value, title, desc) => {
      const checked = step4Draft.readonlyResultMode === value;
      return el(
        "label",
        { className: `wizard-radio-card${checked ? " is-selected" : ""}` },
        el("input", { type: "radio", name: "wizard-readonly-mode", value, checked, on: { change: () => { step4Draft.readonlyResultMode = value; render(); } } }),
        el("span", { className: "wizard-radio-content" }, el("span", { className: "wizard-radio-title", text: title }), el("span", { className: "muted", text: desc }))
      );
    };

    const pillSelect = el(
      "select",
      { id: "wizard-selection-pill-mode", on: { change: (e) => { step4Draft.selectionPillMode = e.target.value; } } },
      PILL_MODE_OPTIONS.map(([val, label]) => el("option", { value: val, text: label, selected: val === step4Draft.selectionPillMode }))
    );

    body.append(
      section("Výchozí šablona a vlastní rychlá zkratka",
        field("Výchozí šablona pro Alt+Q", selectTpl("wizard-default-template", s.templates, step4Draft.defaultTemplateId, (v) => { step4Draft.defaultTemplateId = v; })),
        el("div", { className: "field" }, el("span", { text: "Rychlá zkratka pro druhou oblíbenou šablonu (volitelné)" }), row(shortcutTplSelect, shortcutInput),
          row(btn("Nastavit Alt+C+C", "btn btn-secondary btn-sm", () => { activeRecorder?.stop({ restoreHint: true }); shortcutInput.value = "Alt+C+C"; step4Draft.shortcutValue = "Alt+C+C"; activeRecorder?.validate(); }, { id: "wizard-btn-preset-altcc" }), recordBtn, clearBtn),
          hintEl, alertEl)
      ),
      section("Výchozí zobrazení výsledku u statického textu na stránce",
        el("div", { className: "wizard-radio-grid" },
          radioCard(READONLY_MODES.POPOVER, "Plovoucí čtecí bublina (výchozí)", "Kompaktní tažitelné okno s připnutím 📌 a přepínačem šablon."),
          radioCard(READONLY_MODES.INLINE, "Přímý překlad přímo v textu stránky", "Přeloží označený odstavec přímo v DOMu, kliknutím vrátíš originál (↩).")
        ),
        field("Plovoucí ikona při označení textu", pillSelect)
      )
    );

    stepNextValidator = async () => {
      activeRecorder?.stop({ restoreHint: true });
      const cur = getState();
      const check = evaluateShortcutCandidate(shortcutInput.value, cur.templates, step4Draft.shortcutTemplateId);
      if (!check.ok) {
        setAlert(alertEl, check.error, "error");
        shortcutInput.focus();
        return false;
      }
      const templates = cur.templates.map((t) => (t.id === step4Draft.shortcutTemplateId ? { ...t, shortcut: check.normalized } : t));
      const selectionPillMode = VALID_PILL_MODES.has(pillSelect.value) ? pillSelect.value : step4Draft.selectionPillMode;
      await onSave({ ...cur, defaultTemplateId: step4Draft.defaultTemplateId, readonlyResultMode: step4Draft.readonlyResultMode, selectionPillMode, templates }, "");
      return true;
    };
  }

  function renderStep4Sandbox(body) {
    const s = getState();
    const pMap = new Map(s.profiles.map((p) => [p.id, p]));
    const chain = s.fallbackChain.map((id) => pMap.get(id)).filter((p) => p?.enabled).map((p) => p.name);
    if (!sandboxDraft.userPicked || !sandboxDraft.templateId || !s.templates.some((t) => t.id === sandboxDraft.templateId)) {
      const prefId = chain.length === 0 ? "quick-translate-cz-en" : s.defaultTemplateId;
      sandboxDraft.templateId = s.templates.find((t) => t.id === prefId)?.id || s.defaultTemplateId || s.templates[0]?.id || "";
    }
    const defTpl = s.templates.find((t) => t.id === s.defaultTemplateId);
    const shortcuts = [`Alt+Q (${defTpl?.title || "–"})`, ...s.templates.filter((t) => t.shortcut).map((t) => `${t.shortcut} (${t.title})`)];
    const sumItem = (label, val) =>
      el("div", { className: "wizard-summary-item" }, el("span", { className: "wizard-summary-label", text: label }), el("span", { className: "wizard-summary-value", text: val }));

    const tplSelect = selectTpl("wizard-sandbox-template", s.templates, sandboxDraft.templateId, (v) => { sandboxDraft.templateId = v; sandboxDraft.userPicked = true; });
    const textarea = el("textarea", { id: "wizard-sandbox-input", rows: 3, maxLength: LIMITS.MAX_WIZARD_SANDBOX_CHARS || 2000, value: sandboxDraft.text, on: { input: (e) => { sandboxDraft.text = e.target.value; } } });
    const metaEl = el("div", { id: "wizard-sandbox-meta", className: "wizard-sandbox-meta", text: sandboxDraft.result?.meta || "" });
    const outputEl = el("div", { id: "wizard-sandbox-result", className: "wizard-sandbox-output", text: sandboxDraft.result?.text || "Klikni na „Vyzkoušet teď“ pro okamžité ověření reálného AI výstupu." });
    const alertEl = el("div", { id: "wizard-sandbox-alert", className: "inline-alert", hidden: true });
    const runBtn = btn("Vyzkoušet teď", "btn btn-primary btn-sm", () => {
      const text = textarea.value.trim();
      if (!text) return setAlert(alertEl, "Napiš prosím krátký testovací text.", "error");
      const tpl = getState().templates.find((t) => t.id === tplSelect.value);
      const isTranslate = tpl?.kind === TEMPLATE_KINDS.TRANSLATE;
      metaEl.textContent = isTranslate ? "Překládám text…" : "Zpracovávám přes AI…";
      return runBusy(runBtn, alertEl, "", "Nepodařilo se kontaktovat Service Worker PísařIO.", async () => {
        const engine = tpl?.translateEngine || TRANSLATE_ENGINES.AUTO;
        const chromeLocalResult =
          isTranslate &&
          (engine === TRANSLATE_ENGINES.AUTO || engine === TRANSLATE_ENGINES.CHROME_LOCAL) &&
          typeof globalThis.PisarChromeLocalTranslator?.translateText === "function"
            ? await globalThis.PisarChromeLocalTranslator.translateText({
                text,
                sourceLang: tpl.translateSourceLang,
                targetLang: tpl.translateTargetLang
              }).catch(() => null)
            : null;
        const msg = { type: "PISARIO_WIZARD_SANDBOX_RUN", templateId: tplSelect.value, text };
        if (chromeLocalResult) msg.chromeLocalResult = chromeLocalResult;
        const res = await chrome.runtime.sendMessage(msg);
        if (res?.ok) {
          const fallbackLabel = isTranslate ? " • Záložní zdroj" : " • Záložní profil";
          const metaText = `${isTranslate ? "Překladač" : "Profil"}: ${res.profileName || "AI"}${res.usedFallback ? fallbackLabel : ""}${typeof res.latencyMs === "number" ? ` • ${res.latencyMs} ms` : ""}`;
          sandboxDraft.result = { text: res.result || "", meta: metaText };
          outputEl.textContent = res.result || "(prázdná odpověď)";
          metaEl.textContent = metaText;
        } else {
          metaEl.textContent = "";
          setAlert(alertEl, res?.error || "Požadavek selhal. Zkontroluj běžící server nebo API klíč.", "error");
        }
      });
    }, { id: "wizard-btn-sandbox-run" });

    const pillSummary = PILL_MODE_OPTIONS.find(([val]) => val === s.selectionPillMode)?.[2] || "Všude";

    body.append(
      el("div", { className: "wizard-summary-grid" },
        sumItem("Aktivní AI Fallback", chain.length > 0 ? chain.join(" → ") : "Žádný aktivní profil"),
        sumItem("Synchronizace", syncOverview?.state?.enabled ? `Aktivní${syncOverview.cloud?.hasKeyVault ? " • Trezor uložen" : ""}` : "Vypnuto (pouze lokálně)"),
        sumItem("Klávesové zkratky", shortcuts.join(" • ")),
        sumItem("Statický text na webu", s.readonlyResultMode === READONLY_MODES.INLINE ? "Přímý překlad přímo v textu (↩)" : "Kompaktní čtecí bublina (📌)"),
        sumItem("Plovoucí ikona", pillSummary)
      ),
      section("",
        el("div", { className: "wizard-section-head" }, el("h3", { text: "Živé pískoviště – vyzkoušej PísařIO hned teď" }),
          el("div", { className: "btn-group" },
            btn("Český vzor", "btn btn-ghost btn-sm", () => { sandboxDraft.text = SAMPLES.cs; textarea.value = SAMPLES.cs; }),
            btn("Anglický vzor", "btn btn-ghost btn-sm", () => { sandboxDraft.text = SAMPLES.en; textarea.value = SAMPLES.en; })
          )
        ),
        row(tplSelect, runBtn), textarea, metaEl, outputEl, alertEl
      )
    );
  }

  function render() {
    if (!isOpen) return;
    stopRecorder();
    stepNextValidator = null;
    const meta = STEPS[step - 1];
    const stepper = el("ol", { className: "wizard-stepper", "aria-label": "Kroky průvodce" }, STEPS.map((s) =>
      el("li", { className: `wizard-step-item${s.id === step ? " is-active" : s.id < step ? " is-done" : ""}`, dataset: { step: String(s.id) } },
        el("button", { type: "button", className: "wizard-step-btn", "aria-current": s.id === step ? "step" : undefined, on: { click: () => void goToStep(s.id) } }, el("span", { className: "wizard-step-num", text: s.id < step ? "✓" : String(s.id) }), el("span", { className: "wizard-step-label", text: s.short }))
      )
    ));
    const header = el("div", { className: "wizard-header" },
      el("div", { className: "wizard-header-top" }, el("div", { className: "wizard-title-wrap" }, el("h2", { id: "wizard-title", className: "wizard-title", text: meta.title }), el("p", { className: "wizard-subtitle", text: "Průvodce můžeš kdykoliv znovu spustit v hlavičce Nastavení bez ztráty dat." })), btn("×", "wizard-close-btn", () => void close({ completed: false }), { "aria-label": "Zavřít průvodce" })),
      stepper
    );
    const body = el("div", { className: "wizard-body", dataset: { wizardStep: String(step) } });
    [renderStep1, renderStep2, renderStep3Templates, renderStep4Sandbox, renderStep5Sync][step - 1](body);
    const footer = el("div", { className: "wizard-footer" },
      btn(step === 5 ? "Zavřít" : "Přeskočit / Zavřít", "btn btn-ghost", () => void close({ completed: false }), { id: "wizard-btn-close" }),
      el("div", { className: "btn-group" },
        step > 1 ? btn("← Zpět", "btn btn-secondary", () => void goToStep(step - 1, { skipSave: true }), { id: "wizard-btn-prev" }) : null,
        step < 5 ? btn("Další →", "btn btn-primary", () => void goToStep(step + 1), { id: "wizard-btn-next" }) : btn("Dokončit průvodce", "btn btn-primary", () => void close({ completed: true }), { id: "wizard-btn-finish" })
      )
    );
    rootEl.replaceChildren(el("div", { className: "wizard-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "wizard-title" }, header, body, footer));
  }

  async function open({ startStep = 1 } = {}) {
    if (!rootEl) return;
    isOpen = true;
    step = Math.max(1, Math.min(5, startStep));
    startChoice = "fresh";
    aiDraft = null;
    step4Draft = null;
    sandboxDraft = { templateId: "", text: SAMPLES.cs, result: null, userPicked: false };
    await refreshSync();
    rootEl.hidden = false;
    document.addEventListener("keydown", onGlobalKeyDown);
    render();
    rootEl.querySelector("button, input, select")?.focus();
  }

  return { open, close, isOpen: () => isOpen };
}
