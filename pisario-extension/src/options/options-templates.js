/**
 * Modul správy šablon akcí (AI prompty i rychlé překladové šablony bez AI),
 * řazení v kontextovém menu, výchozí šablony pro Alt+Q, klávesových zkratek,
 * přepínače režimu čtení ve stránce a doplnění nových výchozích šablon.
 */
import {
  DEFAULT_TEMPLATES,
  OUTPUT_FORMATS,
  READONLY_MODES,
  SELECTION_PILL_MODES,
  TEMPLATE_KINDS,
  TRANSLATE_ENGINES,
  TRANSLATE_LANGUAGES,
  TRANSLATE_SMART_CS_EN,
  TRANSLATE_SOURCE_AUTO
} from "../core/defaults.js";
import {
  formatTranslateDirectionLabel,
  getTranslateEngineLabel,
  isTranslateTemplate
} from "../core/translator.js";
import { addMissingDefaultTemplates, resetDefaultTemplates } from "../storage.js";
import {
  createShortcutRecorder,
  evaluateShortcutCandidate,
  toggleDoubleTapShortcut
} from "./shortcut-recorder.js";

export {
  createShortcutRecorder,
  evaluateShortcutCandidate,
  toggleDoubleTapShortcut
};

const VALID_SELECTION_PILL_MODES = new Set(Object.values(SELECTION_PILL_MODES));
const VALID_TRANSLATE_ENGINES = new Set(Object.values(TRANSLATE_ENGINES));
const VALID_TRANSLATE_LANG_CODES = new Set(TRANSLATE_LANGUAGES.map((entry) => entry.code));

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

function normalizeSelectionPillMode(value) {
  return VALID_SELECTION_PILL_MODES.has(value) ? value : SELECTION_PILL_MODES.ALL;
}

function normalizeTemplateOutputFormat(value) {
  if (value === OUTPUT_FORMATS.PLAIN || value === OUTPUT_FORMATS.RICH || value === OUTPUT_FORMATS.MARKDOWN) {
    return value;
  }
  return OUTPUT_FORMATS.INHERIT;
}

function normalizeTemplateKind(value) {
  return value === TEMPLATE_KINDS.TRANSLATE ? TEMPLATE_KINDS.TRANSLATE : TEMPLATE_KINDS.AI;
}

function normalizeTranslateEngine(value) {
  return VALID_TRANSLATE_ENGINES.has(value) ? value : TRANSLATE_ENGINES.AUTO;
}

function normalizeTranslateTarget(value) {
  if (value === TRANSLATE_SMART_CS_EN || VALID_TRANSLATE_LANG_CODES.has(value)) {
    return value;
  }
  return TRANSLATE_SMART_CS_EN;
}

function normalizeTranslateSource(value) {
  if (value === TRANSLATE_SOURCE_AUTO || VALID_TRANSLATE_LANG_CODES.has(value)) {
    return value;
  }
  return TRANSLATE_SOURCE_AUTO;
}

function formatMissingTemplatesTitle(count) {
  if (count === 1) return "K dispozici je 1 nová výchozí šablona";
  if (count >= 2 && count <= 4) return `K dispozici jsou ${count} nové výchozí šablony`;
  return `K dispozici je ${count} nových výchozích šablon`;
}

function createNewTemplateDraft() {
  return {
    title: "",
    kind: TEMPLATE_KINDS.AI,
    instruction: "",
    profileId: null,
    allowFallback: true,
    shortcut: "",
    readonlyMode: READONLY_MODES.INHERIT,
    outputFormat: OUTPUT_FORMATS.INHERIT,
    temperature: 0.2,
    translateEngine: TRANSLATE_ENGINES.AUTO,
    translateSourceLang: TRANSLATE_SOURCE_AUTO,
    translateTargetLang: TRANSLATE_SMART_CS_EN,
    enabled: true
  };
}

export function createTemplatesController({ getState, onSave, onReplaceState, notify }) {
  const byId = (id) => document.getElementById(id);
  const listEl = byId("templates-list");
  const headingEl = byId("template-editor-heading");
  const formEl = byId("template-form");
  const idInput = byId("template-id");
  const titleInput = byId("template-title");
  const kindSelect = byId("template-kind");
  const aiFieldsWrap = byId("template-ai-fields");
  const aiAdvancedWrap = byId("template-ai-advanced");
  const translateFieldsWrap = byId("template-translate-fields");
  const translateEngineSelect = byId("template-translate-engine");
  const translateTargetSelect = byId("template-translate-target");
  const translateSourceSelect = byId("template-translate-source");
  const chromeTranslatorStatusEl = byId("template-chrome-translator-status");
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
  const missingBanner = byId("missing-templates-banner");
  const missingTitleEl = byId("missing-templates-title");
  const missingDescEl = byId("missing-templates-desc");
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

  function populateTranslateLanguageSelects() {
    if (translateTargetSelect) {
      translateTargetSelect.replaceChildren();
      const smartOpt = createTag("option", "Chytrý obousměrný (CZ ↔ EN)");
      smartOpt.value = TRANSLATE_SMART_CS_EN;
      translateTargetSelect.appendChild(smartOpt);
      for (const lang of TRANSLATE_LANGUAGES) {
        const opt = createTag("option", lang.label);
        opt.value = lang.code;
        translateTargetSelect.appendChild(opt);
      }
    }

    if (translateSourceSelect) {
      translateSourceSelect.replaceChildren();
      const autoOpt = createTag("option", "Automaticky rozpoznat");
      autoOpt.value = TRANSLATE_SOURCE_AUTO;
      translateSourceSelect.appendChild(autoOpt);
      for (const lang of TRANSLATE_LANGUAGES) {
        const opt = createTag("option", lang.label);
        opt.value = lang.code;
        translateSourceSelect.appendChild(opt);
      }
    }
  }

  function updateChromeTranslatorStatus() {
    if (!chromeTranslatorStatusEl) return;
    const env = globalThis.PisarChromeLocalTranslator?.getEnvironmentStatus?.() ?? null;
    const engine = normalizeTranslateEngine(translateEngineSelect?.value);
    if (engine === TRANSLATE_ENGINES.GOOGLE_WEB) {
      chromeTranslatorStatusEl.textContent =
        "Google Translate Web překládá online bez AI profilu a bez spotřeby API tokenů.";
      return;
    }
    if (env?.supported) {
      const base = env.hasLanguageDetector
        ? "Chrome lokální offline překladač (včetně detekce jazyka) je v tomto prohlížeči dostupný."
        : "Chrome lokální offline překladač je v tomto prohlížeči dostupný.";
      chromeTranslatorStatusEl.textContent =
        engine === TRANSLATE_ENGINES.AUTO
          ? `${base} V režimu Automaticky slouží Google Translate Web jako automatická záloha.`
          : `${base} Text zůstává 100% lokálně v prohlížeči.`;
      return;
    }
    chromeTranslatorStatusEl.textContent =
      engine === TRANSLATE_ENGINES.CHROME_LOCAL
        ? "Chrome lokální překladač není v tomto prohlížeči dostupný (vyžaduje Chrome 138+). Přepni zdroj na Automaticky nebo Google Translate Web."
        : "Chrome lokální překladač není v tomto prohlížeči dostupný – v režimu Automaticky slouží Google Translate Web jako automatická záloha.";
  }

  function syncFallbackVisibility() {
    const isTranslate = normalizeTemplateKind(kindSelect?.value) === TEMPLATE_KINDS.TRANSLATE;
    fallbackWrap.hidden = isTranslate || !Boolean(profileSelect.value);
  }

  function syncTemplateKindVisibility() {
    const isTranslate = normalizeTemplateKind(kindSelect?.value) === TEMPLATE_KINDS.TRANSLATE;
    if (aiFieldsWrap) aiFieldsWrap.hidden = isTranslate;
    if (aiAdvancedWrap) aiAdvancedWrap.hidden = isTranslate;
    if (translateFieldsWrap) translateFieldsWrap.hidden = !isTranslate;

    if (isTranslate) {
      fallbackWrap.hidden = true;
      instructionInput.required = false;
      if (translateSourceSelect) {
        const isSmart = translateTargetSelect?.value === TRANSLATE_SMART_CS_EN;
        if (isSmart) {
          translateSourceSelect.value = TRANSLATE_SOURCE_AUTO;
          translateSourceSelect.disabled = true;
        } else {
          translateSourceSelect.disabled = false;
        }
      }
      updateChromeTranslatorStatus();
    } else {
      instructionInput.required = true;
      syncFallbackVisibility();
    }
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
    if (kindSelect) {
      kindSelect.value = normalizeTemplateKind(template.kind);
    }
    instructionInput.value = template.instruction ?? "";
    populateProfileSelect(template.profileId);
    allowFallbackInput.checked = template.allowFallback !== false;
    if (translateEngineSelect) {
      translateEngineSelect.value = normalizeTranslateEngine(template.translateEngine);
    }
    if (translateTargetSelect) {
      translateTargetSelect.value = normalizeTranslateTarget(template.translateTargetLang);
    }
    if (translateSourceSelect) {
      translateSourceSelect.value = normalizeTranslateSource(template.translateSourceLang);
    }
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
    syncTemplateKindVisibility();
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
    const existingIds = new Set(settings.templates.map((t) => t.id));
    const missingTemplates = DEFAULT_TEMPLATES.filter((t) => !existingIds.has(t.id));
    const count = missingTemplates.length;
    if (count === 0) {
      if (missingBanner) missingBanner.hidden = true;
      if (addMissingBtn) addMissingBtn.hidden = true;
      if (missingDescEl) missingDescEl.textContent = "";
    } else {
      if (missingBanner) missingBanner.hidden = false;
      if (addMissingBtn) {
        addMissingBtn.hidden = false;
        addMissingBtn.textContent = count === 1 ? "+ Doplnit šablonu" : `+ Doplnit (${count})`;
      }
      if (missingTitleEl) {
        missingTitleEl.textContent = formatMissingTemplatesTitle(count);
      }
      if (missingDescEl) {
        const titles = missingTemplates.map((t) => t.title).join(", ");
        missingDescEl.textContent = `${titles} (stávající šablony zůstanou zachovány)`;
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
      const isTranslate = isTranslateTemplate(tpl);
      const item = document.createElement("article");
      item.className = "list-item";
      if (tpl.id === selectedTemplateId) item.classList.add("is-selected");
      if (!tpl.enabled) item.classList.add("is-disabled");

      const top = createTag("div", "", "list-item-top");
      const title = createTag("div", "", "list-item-title");
      if (isDefault) title.appendChild(createTag("span", "★ Alt+Q", "badge badge-warning"));
      title.appendChild(createTag("span", tpl.title));
      if (isTranslate) {
        title.appendChild(createTag("span", "Překladač (bez AI)", "badge badge-translator"));
      }
      if (tpl.shortcut) title.appendChild(createTag("kbd", tpl.shortcut));
      if (tpl.readonlyMode === READONLY_MODES.INLINE) {
        title.appendChild(createTag("span", "Přímo ve stránce", "badge badge-accent"));
      }
      if (!isTranslate) {
        if (tpl.outputFormat === OUTPUT_FORMATS.RICH) {
          title.appendChild(createTag("span", "Rich Text", "badge badge-accent"));
        } else if (tpl.outputFormat === OUTPUT_FORMATS.MARKDOWN) {
          title.appendChild(createTag("span", "Markdown", "badge"));
        }
        if (tpl.profileId && tpl.allowFallback === false) {
          title.appendChild(createTag("span", "Bez fallbacku", "badge"));
        }
      }

      const activeLabel = createTag("label", "", "checkbox-row");
      const activeBox = document.createElement("input");
      activeBox.type = "checkbox";
      activeBox.checked = tpl.enabled;
      activeBox.addEventListener("change", () => void toggleTemplateEnabled(tpl.id, activeBox.checked));
      activeLabel.append(activeBox, createTag("span", "Aktivní"));
      top.append(title, activeLabel);

      const modeSuffix = tpl.readonlyMode === READONLY_MODES.POPOVER ? " • Čtecí bublina" : "";
      let metaText;
      if (isTranslate) {
        metaText = `Překladač: ${getTranslateEngineLabel(tpl.translateEngine)} • Směr: ${formatTranslateDirectionLabel(tpl)}${modeSuffix}`;
      } else {
        const assignedProfile = tpl.profileId
          ? profileMap.get(tpl.profileId)?.name ?? "Neznámý profil"
          : "Výchozí Fallback řetězec";
        const formatSuffix = tpl.outputFormat === OUTPUT_FORMATS.PLAIN ? " • Čistý text" : "";
        metaText = `Profil: ${assignedProfile} • Teplota: ${tpl.temperature.toFixed(2)}${modeSuffix}${formatSuffix}`;
      }
      const meta = createTag("div", metaText, "list-item-meta");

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

  populateTranslateLanguageSelects();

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
        const prefix =
          addedTemplates.length === 1 ? "Doplněna nová výchozí šablona" : "Doplněny nové výchozí šablony";
        await onReplaceState(settings, `${prefix}: ${titles}.`);
      } else {
        notify("Všechny výchozí šablony již máš k dispozici.", "info");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Nepodařilo se doplnit výchozí šablony.", "error");
    }
  });

  kindSelect?.addEventListener("change", syncTemplateKindVisibility);
  translateTargetSelect?.addEventListener("change", syncTemplateKindVisibility);
  translateEngineSelect?.addEventListener("change", updateChromeTranslatorStatus);
  profileSelect.addEventListener("change", syncFallbackVisibility);
  temperatureInput.addEventListener("input", () => {
    tempValueEl.textContent = Number(temperatureInput.value).toFixed(2);
  });
  formEl.addEventListener("input", () => { isDirty = true; });
  formEl.addEventListener("change", () => { isDirty = true; });

  addBtn.addEventListener("click", () => {
    populateEditor(createNewTemplateDraft(), true);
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
    const kind = normalizeTemplateKind(kindSelect?.value);
    const isTranslate = kind === TEMPLATE_KINDS.TRANSLATE;
    const instruction = isTranslate ? "" : instructionInput.value.trim();
    if (!title) {
      notify("Vyplň prosím název šablony.", "error");
      titleInput.focus();
      return;
    }
    if (!isTranslate && !instruction) {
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

    const translateTargetLang = normalizeTranslateTarget(translateTargetSelect?.value);
    const translateSourceLang =
      translateTargetLang === TRANSLATE_SMART_CS_EN
        ? TRANSLATE_SOURCE_AUTO
        : normalizeTranslateSource(translateSourceSelect?.value);

    const draft = {
      id,
      title,
      kind,
      instruction,
      profileId: isTranslate ? null : profileSelect.value || null,
      allowFallback: !isTranslate && profileSelect.value ? allowFallbackInput.checked : true,
      shortcut: shortcutCheck.normalized,
      readonlyMode: readonlyModeSelect.value || READONLY_MODES.INHERIT,
      outputFormat: isTranslate ? OUTPUT_FORMATS.INHERIT : normalizeTemplateOutputFormat(outputFormatSelect?.value),
      temperature: isTranslate ? 0.2 : Number(temperatureInput.value),
      translateEngine: normalizeTranslateEngine(translateEngineSelect?.value),
      translateSourceLang,
      translateTargetLang,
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
