/**
 * Modul správy šablon akcí (Promptů), řazení v kontextovém menu,
 * výchozí šablony pro Alt+Q, rekordéru více klávesových zkratek (včetně Alt+C+C),
 * přepínače režimu čtení ve stránce a doplnění nových výchozích šablon.
 */
import {
  DEFAULT_TEMPLATES,
  OUTPUT_FORMATS,
  READONLY_MODES,
  SELECTION_PILL_MODES,
  SHORTCUT_DOUBLE_TAP_MS
} from "../core/defaults.js";
import {
  detectShortcutConflicts,
  eventToKeyToken,
  normalizeShortcut,
  parseShortcut,
  validateShortcut
} from "../core/shortcuts.js";
import { addMissingDefaultTemplates, resetDefaultTemplates } from "../storage.js";

const DEFAULT_SHORTCUT_HINT =
  "Vyžaduje min. 1 modifikátor (Alt, Ctrl, Meta). Český AltGr je chráněn. Dvojitý stisk (např. Alt+Q+Q, Alt+C+C) nahraješ 2× do 450 ms nebo napíšeš ručně.";

function createButton(label, className, onClick, { disabled = false } = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener("click", onClick);
  return btn;
}

function createTag(tag, text, className = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function setInlineAlert(el, message, variant = "error") {
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.className = `inline-alert inline-alert-${variant}`;
  el.textContent = message;
}

function normalizeGlobalOutputFormat(value) {
  if (value === OUTPUT_FORMATS.RICH || value === OUTPUT_FORMATS.MARKDOWN) return value;
  return OUTPUT_FORMATS.PLAIN;
}

const VALID_SELECTION_PILL_MODES = new Set(Object.values(SELECTION_PILL_MODES));

function normalizeSelectionPillMode(value) {
  return VALID_SELECTION_PILL_MODES.has(value) ? value : SELECTION_PILL_MODES.ALL;
}

function normalizeTemplateOutputFormat(value) {
  if (value === OUTPUT_FORMATS.PLAIN || value === OUTPUT_FORMATS.RICH || value === OUTPUT_FORMATS.MARKDOWN) {
    return value;
  }
  return OUTPUT_FORMATS.INHERIT;
}

/**
 * Přepne zadanou zkratku mezi jednokrokovým a dvojitým stiskem (např. Alt+C <-> Alt+C+C).
 */
export function toggleDoubleTapShortcut(rawValue) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed) return "Alt+C+C";
  const canonical = normalizeShortcut(trimmed) || trimmed;
  const parts = canonical.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3 && parts[parts.length - 1] === parts[parts.length - 2]) {
    const single = parts.slice(0, -1).join("+");
    return normalizeShortcut(single) || single;
  }
  if (parts.length >= 2) {
    const doubled = [...parts, parts[parts.length - 1]].join("+");
    return normalizeShortcut(doubled) || doubled;
  }
  return /^[A-Za-z0-9]$/.test(parts[0] ?? "") ? `Alt+${parts[0].toUpperCase()}+${parts[0].toUpperCase()}` : "Alt+C+C";
}

/**
 * Zvaliduje kandidátní klávesovou zkratku a zkontroluje kolize s ostatními šablonami i Alt+Q.
 */
export function evaluateShortcutCandidate(rawValue, templates, candidateId) {
  const raw = String(rawValue ?? "").trim();
  if (!raw) return { ok: true, normalized: "", error: "" };

  const validation = validateShortcut(raw);
  if (!validation?.ok) {
    return { ok: false, normalized: "", error: validation?.error || "Neplatný formát klávesové zkratky." };
  }

  const normalized = validation.shortcut || validation.normalized || normalizeShortcut(raw) || raw;
  const conflict = detectShortcutConflicts(templates ?? [], candidateId ?? "", normalized);
  if (conflict && (conflict.ok === false || conflict.hasConflict)) {
    return {
      ok: false,
      normalized,
      error: conflict.error || conflict.reason || "Zkratka koliduje s jinou existující zkratkou."
    };
  }
  return { ok: true, normalized, error: "" };
}

/**
 * Znovupoužitelný rekordér klávesových zkratek (podporuje jednokrokové kombinace i double-tap Alt+C+C).
 */
export function createShortcutRecorder({
  inputEl,
  recordBtn,
  clearBtn = null,
  hintEl = null,
  alertEl = null,
  defaultHint = DEFAULT_SHORTCUT_HINT,
  getTemplates,
  getCandidateId,
  onChange = null
}) {
  let recording = false;
  let pendingTap = null;

  function clearPendingTap() {
    if (pendingTap?.timerId) clearTimeout(pendingTap.timerId);
    pendingTap = null;
  }

  function validate() {
    const check = evaluateShortcutCandidate(inputEl.value, getTemplates?.() ?? [], getCandidateId?.() ?? "");
    setInlineAlert(alertEl, check.ok ? "" : check.error, "error");
    return check;
  }

  function processRecordedCombo(mods, token) {
    const now = Date.now();
    const modsKey = mods.join("+");
    if (
      pendingTap &&
      now - pendingTap.timestamp <= SHORTCUT_DOUBLE_TAP_MS &&
      token === pendingTap.token &&
      (mods.length === 0 || modsKey === pendingTap.modsKey)
    ) {
      const doubled = [...pendingTap.mods, token, token].join("+");
      const normalized = normalizeShortcut(doubled) || doubled;
      clearPendingTap();
      inputEl.value = normalized;
      stop({ restoreHint: true });
      validate();
      onChange?.(normalized);
      return;
    }

    if (mods.length === 0) {
      setInlineAlert(alertEl, "Zkratka musí obsahovat alespoň jeden modifikátor (Alt, Ctrl nebo Meta).", "error");
      return;
    }

    clearPendingTap();
    const single = [...mods, token].join("+");
    const normalized = normalizeShortcut(single) || single;
    inputEl.value = normalized;
    onChange?.(normalized);
    // Během 450ms okna pro možný dvojitý stisk (např. Alt+Q -> Alt+Q+Q) nezobrazuj předčasně chybu
    setInlineAlert(alertEl, "", "info");

    if (hintEl) {
      hintEl.textContent = `Zaznamenáno ${normalized}. Do ${SHORTCUT_DOUBLE_TAP_MS} ms stiskni ${token} podruhé pro ${normalized}+${token}…`;
    }
    const timerId = setTimeout(() => {
      pendingTap = null;
      stop({ restoreHint: true });
      validate();
    }, SHORTCUT_DOUBLE_TAP_MS + 40);
    pendingTap = { mods, modsKey, token, timestamp: now, timerId };
  }

  function onNativeCommandMessage(message) {
    if (!recording || message?.type !== "PISARIO_NATIVE_COMMAND_PRESSED") return;
    const parsed = parseShortcut(message.shortcut || "Alt+Q");
    if (!parsed) return;
    processRecordedCombo(parsed.modifiers, parsed.key);
  }

  function stop({ restoreHint = true } = {}) {
    clearPendingTap();
    if (recording) {
      window.removeEventListener("keydown", onRecordKeyDown, true);
      if (typeof chrome?.runtime?.onMessage?.removeListener === "function") {
        chrome.runtime.onMessage.removeListener(onNativeCommandMessage);
      }
    }
    recording = false;
    inputEl.readOnly = false;
    inputEl.classList.remove("is-recording");
    if (recordBtn) {
      recordBtn.classList.remove("is-recording");
      recordBtn.textContent = "Nahrát zkratku";
    }
    if (restoreHint && hintEl) hintEl.textContent = defaultHint;
  }

  function onRecordKeyDown(evt) {
    if (!recording) return;
    evt.preventDefault();
    evt.stopPropagation();

    if (evt.key === "Escape") {
      stop({ restoreHint: true });
      validate();
      return;
    }
    if (evt.repeat) return;

    if (evt.getModifierState?.("AltGraph") === true || (evt.ctrlKey && evt.altKey)) {
      setInlineAlert(
        alertEl,
        "AltGr (pravý Alt / Ctrl+Alt) je vyhrazen pro české znaky – použij levý Alt, Ctrl+Shift nebo Meta.",
        "warning"
      );
      return;
    }

    const token = eventToKeyToken(evt);
    if (!token) return;

    const mods = [];
    if (evt.ctrlKey) mods.push("Ctrl");
    if (evt.altKey) mods.push("Alt");
    if (evt.shiftKey) mods.push("Shift");
    if (evt.metaKey) mods.push("Meta");

    processRecordedCombo(mods, token);
  }

  function start() {
    clearPendingTap();
    recording = true;
    inputEl.readOnly = true;
    inputEl.classList.add("is-recording");
    if (recordBtn) {
      recordBtn.classList.add("is-recording");
      recordBtn.textContent = "Stiskni zkratku…";
    }
    if (hintEl) {
      hintEl.textContent = `Stiskni kombinaci s Alt/Ctrl/Meta (např. Alt+Q nebo Alt+C). Pro dvojitý stisk stiskni klávesu podruhé do ${SHORTCUT_DOUBLE_TAP_MS} ms. Esc zruší.`;
    }
    setInlineAlert(alertEl, "", "info");
    window.addEventListener("keydown", onRecordKeyDown, true);
    if (typeof chrome?.runtime?.onMessage?.addListener === "function") {
      chrome.runtime.onMessage.addListener(onNativeCommandMessage);
    }
    inputEl.focus();
  }

  recordBtn?.addEventListener("click", () => (recording ? (stop({ restoreHint: true }), validate()) : start()));
  clearBtn?.addEventListener("click", () => {
    stop({ restoreHint: true });
    inputEl.value = "";
    setInlineAlert(alertEl, "", "info");
    onChange?.("");
  });
  inputEl.addEventListener("input", () => {
    if (!recording) {
      validate();
      onChange?.(inputEl.value);
    }
  });
  inputEl.addEventListener("blur", () => {
    if (recording) return;
    const trimmed = inputEl.value.trim();
    if (trimmed) {
      const normalized = normalizeShortcut(trimmed);
      if (normalized) inputEl.value = normalized;
    }
    validate();
  });

  return { start, stop, validate, isRecording: () => recording };
}

export function createTemplatesController({ getState, onSave, onReplaceState, notify }) {
  const byId = (id) => document.getElementById(id);
  const listEl = byId("templates-list");
  const headingEl = byId("template-editor-heading");
  const formEl = byId("template-form");
  const idInput = byId("template-id");
  const titleInput = byId("template-title");
  const instructionInput = byId("template-instruction");
  const profileSelect = byId("template-profile-id");
  const fallbackWrap = byId("template-fallback-wrap");
  const allowFallbackInput = byId("template-allow-fallback");
  const shortcutInput = byId("template-shortcut");
  const shortcutAlertEl = byId("template-shortcut-alert");
  const readonlyModeSelect = byId("template-readonly-mode");
  const outputFormatSelect = byId("template-output-format");
  const temperatureInput = byId("template-temperature");
  const tempValueEl = byId("template-temp-value");
  const enabledInput = byId("template-enabled");
  const addBtn = byId("btn-add-template");
  const resetBtn = byId("btn-reset-templates");
  const globalReadonlySelect = byId("global-readonly-mode");
  const globalOutputFormatSelect = byId("global-output-format");
  const globalSelectionPillSelect = byId("global-selection-pill-mode");
  const addMissingBtn = byId("btn-add-missing-templates");

  let selectedTemplateId = null;
  let isCreatingNew = false;
  let isDirty = false;

  const shortcutRecorder = createShortcutRecorder({
    inputEl: shortcutInput,
    recordBtn: byId("btn-record-shortcut"),
    clearBtn: byId("btn-clear-shortcut"),
    hintEl: byId("template-shortcut-hint"),
    alertEl: shortcutAlertEl,
    getTemplates: () => getState()?.templates ?? [],
    getCandidateId: () => idInput.value.trim(),
    onChange: () => {
      isDirty = true;
    }
  });

  function syncFallbackVisibility() {
    fallbackWrap.hidden = !Boolean(profileSelect.value);
  }

  function populateProfileSelect(selectedProfileId) {
    const settings = getState();
    profileSelect.replaceChildren();
    const defaultOpt = createTag("option", "Výchozí Fallback řetězec (doporučeno)");
    defaultOpt.value = "";
    profileSelect.appendChild(defaultOpt);

    for (const profile of settings.profiles) {
      const opt = createTag("option", profile.enabled ? profile.name : `${profile.name} (vypnutý)`);
      opt.value = profile.id;
      profileSelect.appendChild(opt);
    }

    const hasProfile = Boolean(selectedProfileId) && settings.profiles.some((p) => p.id === selectedProfileId);
    profileSelect.value = hasProfile ? selectedProfileId : "";
    syncFallbackVisibility();
  }

  function populateEditor(template, isNew = false) {
    shortcutRecorder.stop({ restoreHint: true });
    isCreatingNew = isNew;
    isDirty = false;
    selectedTemplateId = isNew ? null : template.id;
    headingEl.textContent = isNew ? "Nová šablona" : `Upravit šablonu: ${template.title}`;
    idInput.value = isNew ? "" : template.id;
    titleInput.value = template.title ?? "";
    instructionInput.value = template.instruction ?? "";
    populateProfileSelect(template.profileId);
    allowFallbackInput.checked = template.allowFallback !== false;
    shortcutInput.value = template.shortcut ?? "";
    readonlyModeSelect.value =
      template.readonlyMode === READONLY_MODES.POPOVER || template.readonlyMode === READONLY_MODES.INLINE
        ? template.readonlyMode
        : READONLY_MODES.INHERIT;
    if (outputFormatSelect) {
      outputFormatSelect.value = normalizeTemplateOutputFormat(template.outputFormat);
    }
    const temp = typeof template.temperature === "number" ? template.temperature : 0.2;
    temperatureInput.value = String(temp);
    tempValueEl.textContent = temp.toFixed(2);
    enabledInput.checked = template.enabled !== false;
    syncFallbackVisibility();
    shortcutRecorder.validate();
  }

  function updateToolbarControls(settings) {
    if (globalReadonlySelect) {
      globalReadonlySelect.value =
        settings.readonlyResultMode === READONLY_MODES.INLINE ? READONLY_MODES.INLINE : READONLY_MODES.POPOVER;
    }
    if (globalOutputFormatSelect) {
      globalOutputFormatSelect.value = normalizeGlobalOutputFormat(settings.outputFormat);
    }
    if (globalSelectionPillSelect) {
      globalSelectionPillSelect.value = normalizeSelectionPillMode(settings.selectionPillMode);
    }
    if (addMissingBtn) {
      const existingIds = new Set(settings.templates.map((t) => t.id));
      const missingCount = DEFAULT_TEMPLATES.filter((t) => !existingIds.has(t.id)).length;
      addMissingBtn.hidden = missingCount === 0;
      if (missingCount > 0) {
        addMissingBtn.textContent = `+ Doplnit nové výchozí šablony (${missingCount})`;
      }
    }
  }

  async function moveTemplate(templateId, delta) {
    const settings = getState();
    const templates = [...settings.templates];
    const index = templates.findIndex((t) => t.id === templateId);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= templates.length) return;
    [templates[index], templates[nextIndex]] = [templates[nextIndex], templates[index]];
    await onSave({ ...settings, templates }, "Pořadí šablon uloženo.");
  }

  async function setDefaultTemplate(templateId) {
    await onSave({ ...getState(), defaultTemplateId: templateId }, "Výchozí šablona pro Alt+Q změněna.");
  }

  async function toggleTemplateEnabled(templateId, nextEnabled) {
    const settings = getState();
    const templates = settings.templates.map((t) => (t.id === templateId ? { ...t, enabled: nextEnabled } : t));
    await onSave({ ...settings, templates }, "Viditelnost šablony uložena.");
  }

  async function deleteTemplate(templateId) {
    const settings = getState();
    if (settings.templates.length <= 1) {
      notify("Nelze smazat poslední zbývající šablonu.", "error");
      return;
    }
    const target = settings.templates.find((t) => t.id === templateId);
    if (!window.confirm(`Opravdu smazat šablonu „${target?.title ?? templateId}“?`)) return;
    const templates = settings.templates.filter((t) => t.id !== templateId);
    const deletedSelected = selectedTemplateId === templateId;
    if (deletedSelected) selectedTemplateId = templates[0]?.id ?? null;
    await onSave({ ...settings, templates }, "Šablona smazána.");
    if (deletedSelected && getState().templates[0]) populateEditor(getState().templates[0], false);
  }

  function render({ syncEditor = false } = {}) {
    const settings = getState();
    const profileMap = new Map(settings.profiles.map((p) => [p.id, p]));
    listEl.replaceChildren();
    updateToolbarControls(settings);
    populateProfileSelect(profileSelect.value || null);

    if (!isCreatingNew && !selectedTemplateId && settings.templates[0]) {
      populateEditor(settings.templates[0], false);
    } else if (!isCreatingNew && selectedTemplateId) {
      const current = settings.templates.find((t) => t.id === selectedTemplateId);
      if (current) {
        if (syncEditor && !isDirty) populateEditor(current, false);
        else {
          headingEl.textContent = `Upravit šablonu: ${current.title}`;
          if (!isDirty) enabledInput.checked = current.enabled !== false;
        }
      } else if (settings.templates[0]) {
        populateEditor(settings.templates[0], false);
      }
    }

    settings.templates.forEach((tpl, index) => {
      const isDefault = tpl.id === settings.defaultTemplateId;
      const item = document.createElement("article");
      item.className = "list-item";
      if (tpl.id === selectedTemplateId) item.classList.add("is-selected");
      if (!tpl.enabled) item.classList.add("is-disabled");

      const top = createTag("div", "", "list-item-top");
      const title = createTag("div", "", "list-item-title");
      if (isDefault) title.appendChild(createTag("span", "★ Alt+Q", "badge badge-warning"));
      title.appendChild(createTag("span", tpl.title));
      if (tpl.shortcut) title.appendChild(createTag("kbd", tpl.shortcut));
      if (tpl.readonlyMode === READONLY_MODES.INLINE) {
        title.appendChild(createTag("span", "Přímo ve stránce", "badge badge-accent"));
      }
      if (tpl.outputFormat === OUTPUT_FORMATS.RICH) {
        title.appendChild(createTag("span", "Rich Text", "badge badge-accent"));
      } else if (tpl.outputFormat === OUTPUT_FORMATS.MARKDOWN) {
        title.appendChild(createTag("span", "Markdown", "badge"));
      }
      if (tpl.profileId && tpl.allowFallback === false) {
        title.appendChild(createTag("span", "Bez fallbacku", "badge"));
      }

      const activeLabel = createTag("label", "", "checkbox-row");
      const activeBox = document.createElement("input");
      activeBox.type = "checkbox";
      activeBox.checked = tpl.enabled;
      activeBox.addEventListener("change", () => void toggleTemplateEnabled(tpl.id, activeBox.checked));
      activeLabel.append(activeBox, createTag("span", "Aktivní"));
      top.append(title, activeLabel);

      const assignedProfile = tpl.profileId
        ? profileMap.get(tpl.profileId)?.name ?? "Neznámý profil"
        : "Výchozí Fallback řetězec";
      const modeSuffix = tpl.readonlyMode === READONLY_MODES.POPOVER ? " • Čtecí bublina" : "";
      const formatSuffix = tpl.outputFormat === OUTPUT_FORMATS.PLAIN ? " • Čistý text" : "";
      const meta = createTag(
        "div",
        `Profil: ${assignedProfile} • Teplota: ${tpl.temperature.toFixed(2)}${modeSuffix}${formatSuffix}`,
        "list-item-meta"
      );

      const actions = createTag("div", "", "list-item-actions");
      const leftGroup = createTag("div", "", "btn-group");
      leftGroup.append(
        createButton("↑", "btn btn-ghost btn-sm", () => void moveTemplate(tpl.id, -1), { disabled: index === 0 }),
        createButton("↓", "btn btn-ghost btn-sm", () => void moveTemplate(tpl.id, 1), {
          disabled: index === settings.templates.length - 1
        }),
        createButton(
          isDefault ? "Výchozí ★" : "Nastavit jako ★",
          "btn btn-ghost btn-sm",
          () => void setDefaultTemplate(tpl.id),
          { disabled: isDefault }
        )
      );
      const rightGroup = createTag("div", "", "btn-group");
      rightGroup.append(
        createButton("Upravit", "btn btn-secondary btn-sm", () => {
          populateEditor(tpl, false);
          render();
        }),
        createButton("Smazat", "btn btn-danger btn-sm", () => void deleteTemplate(tpl.id), {
          disabled: settings.templates.length <= 1
        })
      );
      actions.append(leftGroup, rightGroup);
      item.append(top, meta, actions);
      listEl.appendChild(item);
    });
  }

  globalReadonlySelect?.addEventListener("change", async () => {
    const nextMode =
      globalReadonlySelect.value === READONLY_MODES.INLINE ? READONLY_MODES.INLINE : READONLY_MODES.POPOVER;
    await onSave({ ...getState(), readonlyResultMode: nextMode }, "Výchozí chování u statického textu uloženo.");
  });

  globalOutputFormatSelect?.addEventListener("change", async () => {
    const nextFormat = normalizeGlobalOutputFormat(globalOutputFormatSelect.value);
    await onSave({ ...getState(), outputFormat: nextFormat }, "Výchozí formát výstupu uložen.");
  });

  globalSelectionPillSelect?.addEventListener("change", async () => {
    const nextMode = normalizeSelectionPillMode(globalSelectionPillSelect.value);
    await onSave(
      { ...getState(), selectionPillMode: nextMode },
      "Nastavení plovoucí ikony uloženo."
    );
  });

  addMissingBtn?.addEventListener("click", async () => {
    try {
      const { settings, addedTemplates } = await addMissingDefaultTemplates();
      if (addedTemplates.length > 0) {
        const titles = addedTemplates.map((t) => t.title).join(", ");
        await onReplaceState(settings, `Doplněny nové výchozí šablony: ${titles}.`);
      } else {
        notify("Všechny výchozí šablony již máš k dispozici.", "info");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Nepodařilo se doplnit výchozí šablony.", "error");
    }
  });

  profileSelect.addEventListener("change", syncFallbackVisibility);
  temperatureInput.addEventListener("input", () => {
    tempValueEl.textContent = Number(temperatureInput.value).toFixed(2);
  });
  formEl.addEventListener("input", () => { isDirty = true; });
  formEl.addEventListener("change", () => { isDirty = true; });

  addBtn.addEventListener("click", () => {
    populateEditor(
      {
        title: "",
        instruction: "",
        profileId: null,
        allowFallback: true,
        shortcut: "",
        readonlyMode: READONLY_MODES.INHERIT,
        outputFormat: OUTPUT_FORMATS.INHERIT,
        temperature: 0.2,
        enabled: true
      },
      true
    );
    render();
    titleInput.focus();
  });

  resetBtn.addEventListener("click", async () => {
    if (
      !window.confirm(
        "Obnovit výchozí české šablony? Vlastní úpravy šablon budou nahrazeny, ale AI profily, API klíče a Blacklist zůstanou zachovány."
      )
    ) {
      return;
    }
    const nextSettings = await resetDefaultTemplates();
    selectedTemplateId = nextSettings.templates[0]?.id ?? null;
    await onReplaceState(nextSettings, "Výchozí šablony obnoveny.");
    if (nextSettings.templates[0]) populateEditor(nextSettings.templates[0], false);
  });

  formEl.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    shortcutRecorder.stop({ restoreHint: true });

    const title = titleInput.value.trim();
    const instruction = instructionInput.value.trim();
    if (!title) {
      notify("Vyplň prosím název šablony.", "error");
      titleInput.focus();
      return;
    }
    if (!instruction) {
      notify("Vyplň prosím instrukci (System prompt) pro AI.", "error");
      instructionInput.focus();
      return;
    }

    const id = idInput.value.trim() || `tpl-${Date.now().toString(36)}`;
    const settings = getState();
    const shortcutCheck = evaluateShortcutCandidate(shortcutInput.value, settings.templates, id);
    if (!shortcutCheck.ok) {
      setInlineAlert(shortcutAlertEl, shortcutCheck.error, "error");
      notify(shortcutCheck.error, "error");
      shortcutInput.focus();
      return;
    }

    const draft = {
      id,
      title,
      instruction,
      profileId: profileSelect.value || null,
      allowFallback: profileSelect.value ? allowFallbackInput.checked : true,
      shortcut: shortcutCheck.normalized,
      readonlyMode: readonlyModeSelect.value || READONLY_MODES.INHERIT,
      outputFormat: normalizeTemplateOutputFormat(outputFormatSelect?.value),
      temperature: Number(temperatureInput.value),
      enabled: enabledInput.checked
    };

    const isExisting = settings.templates.some((t) => t.id === draft.id);
    const templates = isExisting
      ? settings.templates.map((t) => (t.id === draft.id ? draft : t))
      : [...settings.templates, draft];

    selectedTemplateId = draft.id;
    await onSave({ ...settings, templates }, "Šablona uložena.");
    populateEditor(getState().templates.find((t) => t.id === selectedTemplateId) ?? draft, false);
  });

  return {
    render,
    selectFirst() {
      const first = getState().templates[0];
      if (first) populateEditor(first, false);
    }
  };
}
