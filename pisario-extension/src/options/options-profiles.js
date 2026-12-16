/**
 * Modul správy AI profilů, řazení Fallback řetězce, načítání modelů a testu spojení.
 */
import { PROFILE_PRESETS, REASONING_EFFORTS } from "../core/defaults.js";
import {
  bindRecommendedTemplateProfiles,
  propagateOpenRouterCredentials
} from "../core/config-schema.js";
import { validateProfileBaseUrl } from "../core/domain-utils.js";
import { createModelPicker } from "./model-picker.js";

const VALID_REASONING_EFFORTS = new Set(Object.values(REASONING_EFFORTS));
const KEY_REMOVED_ON_ORIGIN_CHANGE_MSG =
  "Klíč byl odebrán, protože se změnil server. Vlož klíč pro nový server.";

/** Vrátí origin (schéma + host + port) z Base URL, nebo "" pro neplatnou adresu. */
function safeOrigin(rawUrl) {
  const check = validateProfileBaseUrl(rawUrl);
  if (!check.ok || !check.normalizedUrl) return "";
  try {
    return new URL(check.normalizedUrl).origin;
  } catch {
    return "";
  }
}

/** Element pro inline upozornění u API klíče (vytvořen dynamicky, bez zásahu do options.html). */
function ensureKeyAlertEl(apiKeyInput) {
  const existing = document.getElementById("profile-key-alert");
  if (existing) return existing;
  const alertEl = document.createElement("div");
  alertEl.id = "profile-key-alert";
  alertEl.className = "inline-alert inline-alert-warning";
  alertEl.setAttribute("role", "status");
  alertEl.hidden = true;
  (apiKeyInput.closest(".field") ?? apiKeyInput).after(alertEl);
  return alertEl;
}

function createButton(label, className, onClick, { disabled = false, title = "" } = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = label;
  btn.disabled = disabled;
  if (title) btn.title = title;
  btn.addEventListener("click", onClick);
  return btn;
}

export function createProfilesController({ getState, onSave, notify }) {
  const listEl = document.getElementById("profiles-list");
  const headingEl = document.getElementById("profile-editor-heading");
  const formEl = document.getElementById("profile-form");
  const idInput = document.getElementById("profile-id");
  const nameInput = document.getElementById("profile-name");
  const baseUrlInput = document.getElementById("profile-base-url");
  const urlWarningEl = document.getElementById("profile-url-warning");
  const apiKeyInput = document.getElementById("profile-api-key");
  const toggleKeyBtn = document.getElementById("btn-toggle-key");
  const modelInput = document.getElementById("profile-model");
  const modelsPanelEl = document.getElementById("profile-models-panel");
  const toggleModelsBtn = document.getElementById("btn-toggle-models");
  const loadModelsBtn = document.getElementById("btn-load-models");
  const modelsStatusEl = document.getElementById("models-status");
  const connectSecInput = document.getElementById("profile-connect-sec");
  const ttfbSecInput = document.getElementById("profile-ttfb-sec");
  const reasoningEffortSelect = document.getElementById("profile-reasoning-effort");
  const denyDataInput = document.getElementById("profile-deny-data");
  const enabledInput = document.getElementById("profile-enabled");
  const testBtn = document.getElementById("btn-test-profile");
  const testResultEl = document.getElementById("profile-test-result");
  const addBtn = document.getElementById("btn-add-profile");
  const keyAlertEl = ensureKeyAlertEl(apiKeyInput);

  let selectedProfileId = null;
  // Origin serveru, pro který byl API klíč v editoru zadán (naplnění editoru / ruční zápis klíče).
  let keyOrigin = "";
  let isCreatingNew = false;
  let isDirty = false;
  let autoEnableOnKeyPending = false;

  const modelPicker = createModelPicker({
    inputEl: modelInput,
    panelEl: modelsPanelEl,
    toggleBtn: toggleModelsBtn,
    onSelect: () => {
      isDirty = true;
    }
  });

  function setAlert(el, message, variant) {
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.className = `inline-alert inline-alert-${variant}`;
    el.textContent = message;
  }

  /**
   * Ochrana proti úniku API klíče na jiný server (M7): při změně originu Base URL
   * (preset nebo ruční změna) se vyplněný klíč vyčistí a zobrazí se upozornění.
   */
  function guardKeyOnOriginChange(nextUrl) {
    const next = safeOrigin(nextUrl);
    if (!next) return;
    if (keyOrigin && keyOrigin !== next && apiKeyInput.value) {
      apiKeyInput.value = "";
      setAlert(keyAlertEl, KEY_REMOVED_ON_ORIGIN_CHANGE_MSG, "warning");
    }
    keyOrigin = next;
  }

  function updateSecurityWarning() {
    const check = validateProfileBaseUrl(baseUrlInput.value);
    if (!baseUrlInput.value.trim()) {
      setAlert(urlWarningEl, "", "warning");
      return;
    }
    if (!check.ok) {
      setAlert(urlWarningEl, check.error, "error");
      return;
    }
    if (check.isInsecureRemoteHttp && apiKeyInput.value.trim()) {
      setAlert(
        urlWarningEl,
        "Varování: API klíč bude odesílán nešifrovaně přes HTTP mimo lokální síť. Pro vzdálené servery doporučujeme https://.",
        "warning"
      );
      return;
    }
    setAlert(urlWarningEl, "", "warning");
  }

  function readDraftProfile() {
    // Pojistka pro případ, že se "change" Base URL nestihl vyvolat (např. odeslání Enterem)
    guardKeyOnOriginChange(baseUrlInput.value);
    const connectSec = Number(connectSecInput.value) || 2;
    const ttfbSec = Math.max(connectSec, Number(ttfbSecInput.value) || 8);
    return {
      id: idInput.value.trim() || `profile-${Date.now().toString(36)}`,
      name: nameInput.value.trim(),
      baseUrl: baseUrlInput.value.trim(),
      apiKey: apiKeyInput.value.trim(),
      model: modelInput.value.trim(),
      connectTimeoutMs: Math.round(connectSec * 1000),
      firstByteTimeoutMs: Math.round(ttfbSec * 1000),
      reasoningEffort: reasoningEffortSelect?.value || REASONING_EFFORTS.DEFAULT,
      denyDataCollection: denyDataInput.checked,
      enabled: enabledInput.checked
    };
  }

  function populateEditor(profile, isNew = false) {
    isCreatingNew = isNew;
    isDirty = false;
    autoEnableOnKeyPending =
      !isNew && !String(profile.apiKey ?? "").trim() && profile.enabled === false;
    selectedProfileId = isNew ? null : profile.id;
    headingEl.textContent = isNew ? "Nový AI profil" : `Upravit profil: ${profile.name}`;
    idInput.value = isNew ? "" : profile.id;
    nameInput.value = profile.name ?? "";
    baseUrlInput.value = profile.baseUrl ?? "";
    apiKeyInput.value = profile.apiKey ?? "";
    keyOrigin = safeOrigin(profile.baseUrl);
    setAlert(keyAlertEl, "", "warning");
    apiKeyInput.type = "password";
    toggleKeyBtn.textContent = "Zobrazit";
    modelInput.value = profile.model ?? "";
    connectSecInput.value = String(
      (profile.connectTimeoutMs ?? PROFILE_PRESETS.ollama.connectTimeoutMs) / 1000
    );
    ttfbSecInput.value = String(
      (profile.firstByteTimeoutMs ?? PROFILE_PRESETS.ollama.firstByteTimeoutMs) / 1000
    );
    const urlCheck = validateProfileBaseUrl(profile.baseUrl);
    if (reasoningEffortSelect) {
      const rawEffort =
        typeof profile.reasoningEffort === "string"
          ? profile.reasoningEffort.trim().toLowerCase()
          : "";
      const fallbackEffort = urlCheck.isOpenRouter
        ? REASONING_EFFORTS.NONE
        : REASONING_EFFORTS.DEFAULT;
      reasoningEffortSelect.value = VALID_REASONING_EFFORTS.has(rawEffort)
        ? rawEffort
        : fallbackEffort;
    }
    denyDataInput.checked = profile.denyDataCollection !== false;
    enabledInput.checked = profile.enabled !== false;
    const normalizedUrl = urlCheck.normalizedUrl || "";
    if (!normalizedUrl || modelPicker.getSourceUrl() !== normalizedUrl) {
      modelsStatusEl.textContent = "";
      modelPicker.clear();
    } else {
      modelPicker.close();
    }
    setAlert(testResultEl, "", "info");
    updateSecurityWarning();
  }

  function getOrderedProfiles(settings) {
    const map = new Map(settings.profiles.map((p) => [p.id, p]));
    return settings.fallbackChain.map((id) => map.get(id)).filter(Boolean);
  }

  async function moveProfile(profileId, delta) {
    const settings = getState();
    const chain = [...settings.fallbackChain];
    const index = chain.indexOf(profileId);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= chain.length) {
      return;
    }
    [chain[index], chain[nextIndex]] = [chain[nextIndex], chain[index]];
    await onSave({ ...settings, fallbackChain: chain }, "Pořadí Fallbacku uloženo.");
  }

  async function toggleProfileEnabled(profileId, nextEnabled) {
    const settings = getState();
    const profiles = settings.profiles.map((p) =>
      p.id === profileId ? { ...p, enabled: nextEnabled } : p
    );
    await onSave({ ...settings, profiles }, "Stav profilu aktualizován.");
  }

  async function deleteProfile(profileId) {
    const settings = getState();
    if (settings.profiles.length <= 1) {
      notify("Nelze smazat poslední zbývající AI profil.", "error");
      return;
    }
    const target = settings.profiles.find((p) => p.id === profileId);
    if (!window.confirm(`Opravdu smazat AI profil „${target?.name ?? profileId}“?`)) {
      return;
    }
    const profiles = settings.profiles.filter((p) => p.id !== profileId);
    const fallbackChain = settings.fallbackChain.filter((id) => id !== profileId);
    const deletedSelected = selectedProfileId === profileId;
    if (deletedSelected) {
      selectedProfileId = profiles[0]?.id ?? null;
    }
    await onSave({ ...settings, profiles, fallbackChain }, "AI profil smazán.");
    if (deletedSelected) {
      const nextFirst = getOrderedProfiles(getState())[0];
      if (nextFirst) {
        populateEditor(nextFirst, false);
      }
    }
  }

  function render({ syncEditor = false } = {}) {
    const settings = getState();
    const ordered = getOrderedProfiles(settings);
    listEl.replaceChildren();

    if (!isCreatingNew && !selectedProfileId && ordered[0]) {
      populateEditor(ordered[0], false);
    } else if (!isCreatingNew && selectedProfileId) {
      const current = ordered.find((p) => p.id === selectedProfileId);
      if (current) {
        if (syncEditor && !isDirty) {
          populateEditor(current, false);
        } else {
          headingEl.textContent = `Upravit profil: ${current.name}`;
          if (!isDirty) {
            enabledInput.checked = current.enabled !== false;
          }
        }
      } else if (ordered[0]) {
        populateEditor(ordered[0], false);
      }
    }

    ordered.forEach((profile, index) => {
      const item = document.createElement("article");
      item.className = "list-item";
      if (profile.id === selectedProfileId) item.classList.add("is-selected");
      if (!profile.enabled) item.classList.add("is-disabled");

      const top = document.createElement("div");
      top.className = "list-item-top";

      const title = document.createElement("div");
      title.className = "list-item-title";

      const rank = document.createElement("span");
      rank.className = index === 0 ? "badge badge-accent" : "badge";
      rank.textContent = index === 0 ? "#1 Primární" : `#${index + 1} Záložní`;

      const nameSpan = document.createElement("span");
      nameSpan.className = "profile-item-name";
      nameSpan.textContent = profile.name;
      nameSpan.title = profile.name;
      title.append(rank, nameSpan);

      const activeLabel = document.createElement("label");
      activeLabel.className = "checkbox-row";
      const activeBox = document.createElement("input");
      activeBox.type = "checkbox";
      activeBox.checked = profile.enabled;
      activeBox.addEventListener("change", () =>
        void toggleProfileEnabled(profile.id, activeBox.checked)
      );
      const activeText = document.createElement("span");
      activeText.textContent = "Aktivní";
      activeLabel.append(activeBox, activeText);

      top.append(title, activeLabel);

      const metaRow = document.createElement("div");
      metaRow.className = "profile-meta-row";

      const urlInfo = validateProfileBaseUrl(profile.baseUrl);
      if (urlInfo.ok && urlInfo.isLocalOrLan) {
        const localBadge = document.createElement("span");
        localBadge.className = "badge";
        localBadge.textContent = "Lokální / LAN";
        metaRow.appendChild(localBadge);
      } else if (urlInfo.ok && urlInfo.isOpenRouter) {
        const orBadge = document.createElement("span");
        orBadge.className = "badge";
        const rawEffort =
          typeof profile.reasoningEffort === "string"
            ? profile.reasoningEffort.trim().toLowerCase()
            : "";
        const effort = VALID_REASONING_EFFORTS.has(rawEffort)
          ? rawEffort
          : REASONING_EFFORTS.NONE;
        const orParts = ["OpenRouter"];
        if (profile.denyDataCollection) orParts.push("ZDR");
        if (effort !== REASONING_EFFORTS.NONE) {
          orParts.push("Thinking");
          orBadge.title = `Skryté uvažování: ${effort}`;
        }
        orBadge.textContent = orParts.join(" • ");
        metaRow.appendChild(orBadge);
      }

      const meta = document.createElement("div");
      meta.className = "list-item-meta";
      const metaText = `${profile.model || "(model nevyplněn)"} • ${profile.baseUrl || "(URL nevyplněno)"}`;
      meta.textContent = metaText;
      meta.title = metaText;
      metaRow.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "list-item-actions";

      const moveGroup = document.createElement("div");
      moveGroup.className = "btn-group";
      moveGroup.append(
        createButton("↑ Nahoru", "btn btn-ghost btn-sm", () => void moveProfile(profile.id, -1), {
          disabled: index === 0
        }),
        createButton("↓ Dolů", "btn btn-ghost btn-sm", () => void moveProfile(profile.id, 1), {
          disabled: index === ordered.length - 1
        })
      );

      const editGroup = document.createElement("div");
      editGroup.className = "btn-group";
      editGroup.append(
        createButton("Upravit", "btn btn-secondary btn-sm", () => {
          populateEditor(profile, false);
          render();
        }),
        createButton("Smazat", "btn btn-danger btn-sm", () => void deleteProfile(profile.id), {
          disabled: ordered.length <= 1
        })
      );

      actions.append(moveGroup, editGroup);
      item.append(top, metaRow, actions);
      listEl.appendChild(item);
    });
  }

  // Události editoru
  addBtn.addEventListener("click", () => {
    populateEditor(
      {
        ...PROFILE_PRESETS.ollama,
        name: "Nový AI profil",
        apiKey: "",
        reasoningEffort: PROFILE_PRESETS.ollama.reasoningEffort ?? REASONING_EFFORTS.DEFAULT,
        denyDataCollection: true,
        enabled: true
      },
      true
    );
    render();
    nameInput.focus();
  });

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = PROFILE_PRESETS[btn.dataset.preset];
      if (!preset) return;
      if (!nameInput.value.trim() || nameInput.value.trim() === "Nový AI profil") {
        nameInput.value = preset.name;
      }
      guardKeyOnOriginChange(preset.baseUrl);
      baseUrlInput.value = preset.baseUrl;
      modelInput.value = preset.model;
      connectSecInput.value = String(preset.connectTimeoutMs / 1000);
      ttfbSecInput.value = String(preset.firstByteTimeoutMs / 1000);
      if (reasoningEffortSelect) {
        reasoningEffortSelect.value = preset.reasoningEffort ?? REASONING_EFFORTS.DEFAULT;
      }
      denyDataInput.checked = preset.denyDataCollection;
      isDirty = true;
      modelsStatusEl.textContent = "";
      modelPicker.clear();
      updateSecurityWarning();
    });
  });

  toggleKeyBtn.addEventListener("click", () => {
    const isHidden = apiKeyInput.type === "password";
    apiKeyInput.type = isHidden ? "text" : "password";
    toggleKeyBtn.textContent = isHidden ? "Skrýt" : "Zobrazit";
  });

  baseUrlInput.addEventListener("input", () => {
    const normalizedUrl = validateProfileBaseUrl(baseUrlInput.value).normalizedUrl || "";
    if (modelPicker.getSourceUrl() && modelPicker.getSourceUrl() !== normalizedUrl) {
      modelPicker.clear();
      modelsStatusEl.textContent = "";
    }
    updateSecurityWarning();
  });
  baseUrlInput.addEventListener("change", () => {
    guardKeyOnOriginChange(baseUrlInput.value);
    updateSecurityWarning();
  });
  apiKeyInput.addEventListener("input", () => {
    // Klíč zapsaný uživatelem patří k aktuálně vyplněnému serveru. Při prázdné/neplatné URL
    // zůstane vlastník neurčen ("") a první platný origin se převezme bez mazání klíče.
    keyOrigin = safeOrigin(baseUrlInput.value);
    if (apiKeyInput.value) setAlert(keyAlertEl, "", "warning");
    if (autoEnableOnKeyPending && apiKeyInput.value.trim()) {
      enabledInput.checked = true;
      autoEnableOnKeyPending = false;
    }
    updateSecurityWarning();
  });
  formEl.addEventListener("input", () => {
    isDirty = true;
  });
  formEl.addEventListener("change", () => {
    isDirty = true;
  });

  loadModelsBtn.addEventListener("click", async () => {
    const draft = readDraftProfile();
    const urlCheck = validateProfileBaseUrl(draft.baseUrl);
    if (!urlCheck.ok) {
      modelsStatusEl.textContent = urlCheck.error;
      return;
    }

    loadModelsBtn.disabled = true;
    modelsStatusEl.textContent = "Načítám dostupné modely…";
    try {
      const response = await chrome.runtime.sendMessage({
        type: "PISARIO_LIST_MODELS",
        profile: draft
      });

      if (response?.ok && Array.isArray(response.models)) {
        const items =
          Array.isArray(response.modelItems) && response.modelItems.length > 0
            ? response.modelItems
            : response.models;
        modelPicker.setModels(items, {
          sourceUrl: urlCheck.normalizedUrl,
          openPanel: items.length > 0
        });
        modelsStatusEl.textContent =
          items.length > 0
            ? `Načteno ${items.length} modelů – vyber ze seznamu výše (nebo kdykoliv otevři tlačítkem ▾).`
            : "Server odpověděl, ale nevrátil žádné modely.";
      } else {
        modelsStatusEl.textContent = response?.error || "Modely se nepodařilo načíst.";
      }
    } catch {
      modelsStatusEl.textContent = "Chyba při komunikaci se službou rozšíření.";
    } finally {
      loadModelsBtn.disabled = false;
    }
  });

  testBtn.addEventListener("click", async () => {
    const draft = readDraftProfile();
    const urlCheck = validateProfileBaseUrl(draft.baseUrl);
    if (!urlCheck.ok) {
      setAlert(testResultEl, urlCheck.error, "error");
      return;
    }
    if (!draft.model) {
      setAlert(testResultEl, "Zadej nejprve název modelu.", "error");
      return;
    }

    testBtn.disabled = true;
    setAlert(testResultEl, "Testuji spojení s AI serverem…", "info");

    try {
      const response = await chrome.runtime.sendMessage({
        type: "PISARIO_TEST_PROFILE",
        profile: draft
      });
      if (response?.ok) {
        const replyPart = response.reply ? ` (odpověď: „${response.reply}“)` : "";
        setAlert(testResultEl, `Spojení OK • ${response.latencyMs} ms${replyPart}`, "success");
      } else {
        setAlert(testResultEl, response?.error || "Test spojení selhal.", "error");
      }
    } catch {
      setAlert(testResultEl, "Nepodařilo se kontaktovat Service Worker PísařIO.", "error");
    } finally {
      testBtn.disabled = false;
    }
  });

  formEl.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const draft = readDraftProfile();

    if (!draft.name) {
      notify("Vyplň prosím název profilu.", "error");
      nameInput.focus();
      return;
    }
    const urlCheck = validateProfileBaseUrl(draft.baseUrl);
    if (!urlCheck.ok) {
      notify(urlCheck.error, "error");
      baseUrlInput.focus();
      return;
    }
    if (!draft.model) {
      notify("Vyplň prosím název modelu.", "error");
      modelInput.focus();
      return;
    }

    const settings = getState();
    const previousProfile = settings.profiles.find((p) => p.id === draft.id);
    const savedDraft = { ...draft, baseUrl: urlCheck.normalizedUrl };
    const propRes = propagateOpenRouterCredentials(settings.profiles, savedDraft, {
      previousApiKey: previousProfile?.apiKey ?? ""
    });
    const templates =
      propRes.propagatedCount > 0 || propRes.autoActivatedIds.length > 0
        ? bindRecommendedTemplateProfiles(settings.templates, propRes.profiles).templates
        : settings.templates;
    const fallbackChain = previousProfile
      ? settings.fallbackChain
      : [...settings.fallbackChain, draft.id];
    const message =
      propRes.propagatedCount > 0 && propRes.autoActivatedIds.length >= 2
        ? "OpenRouter API klíč uložen a oba OpenRouter profily (Chytrý + Rychlý) byly aktivovány."
        : propRes.propagatedCount > 0
          ? "OpenRouter API klíč uložen a propsán do propojených OpenRouter profilů."
          : "AI profil uložen.";

    selectedProfileId = draft.id;
    await onSave(
      { ...settings, profiles: propRes.profiles, fallbackChain, templates },
      message
    );
    populateEditor(
      getState().profiles.find((p) => p.id === selectedProfileId) ?? savedDraft,
      false
    );
  });

  return {
    render,
    selectFirst() {
      const first = getOrderedProfiles(getState())[0];
      if (first) {
        populateEditor(first, false);
      }
    }
  };
}
