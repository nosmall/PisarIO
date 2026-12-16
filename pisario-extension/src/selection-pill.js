/**
 * Plovoucí výběrová pilulka PísařIO v Shadow DOM:
 * - zobrazuje kompaktní SVG ikonu PísařIO pod koncem označeného textu
 * - chrání výběr i fokus editoru přes preventDefault() a ukládá snapshot do content.js
 * - čte výhradně sanitizovaný klíč "pisario_pill_index" z chrome.storage.local
 */
(() => {
  if (globalThis.__PISARIO_SELECTION_PILL_LOADED__) return;
  globalThis.__PISARIO_SELECTION_PILL_LOADED__ = true;

  const PILL_INDEX_KEY = "pisario_pill_index";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const CANVAS_ONLY_HOSTS = new Set(["docs.google.com"]);
  const ALLOWED_MODES = new Set(["all", "editable", "readonly", "off"]);

  const DEBOUNCE_MS = 140;
  const MIN_SELECTION_CHARS = 2;
  const MAX_SELECTION_CHARS = 40000;
  const TRIGGER_SIZE = 30;
  const TRIGGER_GAP = 8;
  const TRIGGER_FLIP_THRESHOLD = 46;
  const VIEWPORT_MARGIN = 12;
  const POINTER_FRESH_MS = 1500;
  const POINTER_CONTROL_PADDING = 48;

  const SELECTION_KEYS = new Set([
    "Shift", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"
  ]);
  const NON_TYPING_KEYS = new Set([
    ...SELECTION_KEYS, "Control", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "ScrollLock", "Escape"
  ]);

  const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
  const getBridge = () => globalThis.PisarContentBridge || null;
  const getDom = () => globalThis.PisarDomHelpers || null;
  // Host overlaye jen z vlastního bridge (cizí #pisario-root stránky se ignoruje)
  const getOverlayHost = () => getBridge()?.overlay?.host || null;
  const trusted = (fn) => (evt) => { if (evt.isTrusted) fn(evt); };

  let pillIndex = { mode: "off", templates: [], domainBlacklist: [], pillHiddenDomains: [] };
  let debounceTimer = null;
  let isPointerDown = false;
  let lastPointer = { x: 0, y: 0, timestamp: 0 };
  let dismissedSignature = null;
  let svgGradSeq = 0;

  const nodeIds = new WeakMap();
  let nextNodeId = 1;
  let uiState = {
    mode: "hidden", selection: null, activeIndex: 0, itemButtons: [],
    menuEl: null, headerEl: null, listEl: null
  };

  const resetUiState = () => {
    uiState = {
      mode: "hidden", selection: null, activeIndex: 0, itemButtons: [],
      menuEl: null, headerEl: null, listEl: null
    };
  };

  function getNodeId(node) {
    if (!node || (typeof node !== "object" && typeof node !== "function")) return 0;
    let id = nodeIds.get(node);
    if (!id) nodeIds.set(node, (id = nextNodeId++));
    return id;
  }

  function applyAttrs(node, attrs) {
    if (!attrs) return node;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  }

  function createEl(tag, className = "", text = null, attrs = null) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null) node.textContent = text;
    return applyAttrs(node, attrs);
  }

  const createSvgEl = (tag, attrs = null) => applyAttrs(document.createElementNS(SVG_NS, tag), attrs);

  /** Vektorové logo PísařIO shodné se scripts/generate-icons.mjs (čistě přes createElementNS). */
  function createLogoSvg(size) {
    const gradId = `pisario-pill-grad-${++svgGradSeq}`;
    const svg = createSvgEl("svg", {
      viewBox: "0 0 100 100", width: size, height: size, "aria-hidden": "true", focusable: "false"
    });
    const defs = createSvgEl("defs");
    const grad = createSvgEl("linearGradient", { id: gradId, x1: "0%", y1: "0%", x2: "82%", y2: "100%" });
    grad.append(
      createSvgEl("stop", { offset: "0%", "stop-color": "#2563eb" }),
      createSvgEl("stop", { offset: "100%", "stop-color": "#172554" })
    );
    defs.appendChild(grad);
    svg.append(
      defs,
      createSvgEl("rect", { x: 4, y: 4, width: 92, height: 92, rx: 14, ry: 14, fill: `url(#${gradId})` }),
      createSvgEl("rect", {
        x: 5.5, y: 5.5, width: 89, height: 89, rx: 12.5, ry: 12.5,
        fill: "none", stroke: "rgba(255, 255, 255, 0.22)", "stroke-width": 2
      }),
      createSvgEl("path", {
        d: "M 34 76 L 34 25 L 53 25 A 14 14 0 0 1 53 53 L 34 53",
        fill: "none", stroke: "#ffffff", "stroke-width": 11.2,
        "stroke-linecap": "round", "stroke-linejoin": "round"
      }),
      createSvgEl("circle", { cx: 67, cy: 71, r: 6.2, fill: "#60a5fa" })
    );
    return svg;
  }

  function isNodeInsideOverlayRoot(node) {
    const rootHost = getOverlayHost();
    for (let cur = node; cur; cur = cur.parentNode || (cur instanceof ShadowRoot ? cur.host : null)) {
      if (cur === rootHost) return true;
    }
    return false;
  }

  function isEventInsideOverlayRoot(evt) {
    if (!evt) return false;
    const rootHost = getOverlayHost();
    if (typeof evt.composedPath === "function") {
      for (const node of evt.composedPath()) {
        if (node === rootHost) return true;
      }
    }
    return Boolean(rootHost) && evt.target === rootHost;
  }

  function normalizePillIndex(raw) {
    const mode = ALLOWED_MODES.has(raw?.mode) ? raw.mode : "off";
    const templates = [];
    for (const item of Array.isArray(raw?.templates) ? raw.templates : []) {
      const id = typeof item?.id === "string" ? item.id.trim() : "";
      const title = typeof item?.title === "string" ? item.title.trim() : "";
      if (!id || !title) continue;
      templates.push({
        id, title,
        shortcut: typeof item?.shortcut === "string" ? item.shortcut.trim() : "",
        isDefault: Boolean(item?.isDefault)
      });
    }
    return {
      mode, templates,
      domainBlacklist: Array.isArray(raw?.domainBlacklist) ? [...raw.domainBlacklist] : [],
      pillHiddenDomains: Array.isArray(raw?.pillHiddenDomains) ? [...raw.pillHiddenDomains] : []
    };
  }

  function isHostAllowed() {
    const dom = getDom();
    const host = String(window.location.hostname || "").toLowerCase();
    return Boolean(
      dom && !CANVAS_ONLY_HOSTS.has(host) &&
      !dom.isHostnameBlacklisted(host, pillIndex.domainBlacklist) &&
      !dom.isHostnameBlacklisted(host, pillIndex.pillHiddenDomains)
    );
  }

  const isModeAllowedForContext = (kind) =>
    pillIndex.mode === "all" || pillIndex.mode === kind;

  function applyPillIndex(raw) {
    pillIndex = normalizePillIndex(raw);
    if (pillIndex.mode === "off" || pillIndex.templates.length === 0 || !isHostAllowed()) {
      cancelPendingEvaluation();
      hidePill();
      return;
    }
    if (uiState.mode === "trigger" && !inspectSelection()) hidePill();
  }

  function loadPillIndex() {
    if (!chrome?.storage?.local) return;
    let handled = false;
    const onLoaded = (result) => {
      if (handled) return;
      handled = true;
      if (result && Object.prototype.hasOwnProperty.call(result, PILL_INDEX_KEY)) {
        applyPillIndex(result[PILL_INDEX_KEY]);
      }
    };
    try {
      const maybePromise = chrome.storage.local.get(PILL_INDEX_KEY, (result) => {
        void chrome.runtime?.lastError;
        onLoaded(result);
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(onLoaded).catch(() => {});
      }
    } catch {
      // Kontext rozšíření mohl být mezitím uvolněn
    }
  }

  function toPlainRect(rect) {
    if (!rect) return null;
    const width = Number(rect.width) || 0;
    const height = Number(rect.height) || 0;
    if (width <= 0 && height <= 0) return null;
    return {
      left: Number(rect.left) || 0, top: Number(rect.top) || 0,
      right: Number(rect.right) || 0, bottom: Number(rect.bottom) || 0,
      width, height
    };
  }

  function getTextControlAnchorRect(control) {
    const box = control.getBoundingClientRect();
    if (!box || (box.width <= 0 && box.height <= 0)) return null;

    const isFreshPointer =
      lastPointer.timestamp > 0 &&
      Date.now() - lastPointer.timestamp <= POINTER_FRESH_MS &&
      lastPointer.x >= box.left - POINTER_CONTROL_PADDING &&
      lastPointer.x <= box.right + POINTER_CONTROL_PADDING &&
      lastPointer.y >= box.top - POINTER_CONTROL_PADDING &&
      lastPointer.y <= box.bottom + POINTER_CONTROL_PADDING;

    if (isFreshPointer) {
      const px = clamp(lastPointer.x, box.left + 6, Math.max(box.left + 6, box.right - 6));
      const py = clamp(lastPointer.y, box.top + 9, Math.max(box.top + 9, box.bottom - 9));
      return { left: px - 1, right: px + 1, top: py - 9, bottom: py + 9, width: 2, height: 18 };
    }

    const w = Math.min(24, Math.max(2, box.width));
    const h = Math.min(18, Math.max(2, box.height));
    return { left: box.right - w, right: box.right, top: box.bottom - h, bottom: box.bottom, width: w, height: h };
  }

  function getRangeEndRect(range) {
    try {
      const rects = range.getClientRects();
      for (let i = rects.length - 1; i >= 0; i -= 1) {
        const plain = toPlainRect(rects[i]);
        if (plain) return plain;
      }
      return toPlainRect(range.getBoundingClientRect());
    } catch {
      return null;
    }
  }

  function hasExternalRangeOutsideControl(selection, control) {
    if (!selection || selection.rangeCount === 0) return false;
    try {
      const range = selection.getRangeAt(0);
      return Boolean(
        range && !range.collapsed && !range.intersectsNode(control) &&
        range.toString().trim().length >= MIN_SELECTION_CHARS
      );
    } catch {
      return false;
    }
  }

  function inspectSelection() {
    if (pillIndex.mode === "off" || pillIndex.templates.length === 0) return null;
    const bridge = getBridge();
    const dom = getDom();
    if (!bridge || !dom || bridge.overlay.hasBlockingOverlay() || !isHostAllowed()) return null;

    const active = dom.getDeepActiveElement
      ? dom.getDeepActiveElement()
      : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (dom.isSensitiveField(active)) return null;

    const selection = window.getSelection();

    // 1. Textová pole (<input> / <textarea>)
    if (dom.isTextControl(active) && !hasExternalRangeOutsideControl(selection, active)) {
      const start = typeof active.selectionStart === "number" ? active.selectionStart : 0;
      const end = typeof active.selectionEnd === "number" ? active.selectionEnd : start;
      if (end <= start) return null;

      const selected = String(active.value || "").slice(start, end);
      if (selected.trim().length < MIN_SELECTION_CHARS || selected.length > MAX_SELECTION_CHARS) return null;

      const contextKind = dom.isWritableTextControl(active) ? "editable" : "readonly";
      if (!isModeAllowedForContext(contextKind)) return null;

      const anchorRect = getTextControlAnchorRect(active);
      if (!anchorRect) return null;

      return {
        signature: `ctrl:${getNodeId(active)}:${start}:${end}:${selected.length}`,
        contextKind, anchorRect,
        snapshot: {
          target: active, activeElement: active, selectionText: selected,
          range: null, inputStart: start, inputEnd: end, anchorRect
        }
      };
    }

    // 2. DOM výběr (statický text nebo contenteditable)
    if (!selection || selection.rangeCount === 0) return null;
    let range;
    try {
      range = selection.getRangeAt(0);
    } catch {
      return null;
    }
    if (!range || range.collapsed) return null;
    if (
      isNodeInsideOverlayRoot(range.commonAncestorContainer) ||
      isNodeInsideOverlayRoot(range.startContainer) ||
      isNodeInsideOverlayRoot(range.endContainer)
    ) return null;

    const ancestorEl =
      range.commonAncestorContainer instanceof HTMLElement
        ? range.commonAncestorContainer
        : range.commonAncestorContainer?.parentElement ?? null;
    if (dom.isSensitiveField(ancestorEl)) return null;

    const selected = selection.toString();
    if (selected.trim().length < MIN_SELECTION_CHARS || selected.length > MAX_SELECTION_CHARS) return null;

    const ceStart = dom.findContentEditableRoot(range.startContainer);
    const ceFromRange =
      dom.findContentEditableRoot(range.commonAncestorContainer) ||
      (ceStart && ceStart === dom.findContentEditableRoot(range.endContainer) ? ceStart : null);
    const ceHost =
      ceFromRange ||
      (active && active.contains(range.commonAncestorContainer) ? dom.findContentEditableRoot(active) : null);

    const contextKind = ceHost ? "editable" : "readonly";
    if (!isModeAllowedForContext(contextKind)) return null;

    const anchorRect = getRangeEndRect(range);
    if (!anchorRect) return null;

    let clonedRange = null;
    try { clonedRange = range.cloneRange(); } catch { clonedRange = null; }

    return {
      signature: `range:${getNodeId(range.startContainer)}:${range.startOffset}:${getNodeId(range.endContainer)}:${range.endOffset}:${selected.length}`,
      contextKind, anchorRect,
      snapshot: {
        target: ceHost || ancestorEl || active || null, activeElement: active,
        selectionText: selected, range: clonedRange, inputStart: null, inputEnd: null, anchorRect
      }
    };
  }

  function hasAnyLiveSelection() {
    const dom = getDom();
    const active = dom?.getDeepActiveElement
      ? dom.getDeepActiveElement()
      : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (dom?.isTextControl(active) && Number(active.selectionEnd) > Number(active.selectionStart)) {
      return true;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    try {
      const range = selection.getRangeAt(0);
      return Boolean(range && !range.collapsed && selection.toString().trim().length > 0);
    } catch {
      return false;
    }
  }

  function cloneSnapshot(snapshot) {
    if (!snapshot) return null;
    let rangeCopy = null;
    if (snapshot.range) {
      try { rangeCopy = snapshot.range.cloneRange(); } catch { rangeCopy = snapshot.range; }
    }
    return { ...snapshot, range: rangeCopy };
  }

  function protectSelection(el) {
    el.addEventListener("mousedown", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
    });
    el.addEventListener("pointerdown", (evt) => evt.stopPropagation());
    el.addEventListener("mouseup", (evt) => evt.stopPropagation());
    el.addEventListener("pointerup", (evt) => evt.stopPropagation());
  }

  function positionTrigger(trigger, anchorRect) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxLeft = Math.max(VIEWPORT_MARGIN, vw - TRIGGER_SIZE - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, vh - TRIGGER_SIZE - VIEWPORT_MARGIN);
    const left = clamp(anchorRect.right - 14, VIEWPORT_MARGIN, maxLeft);
    const aboveTop = anchorRect.top - TRIGGER_SIZE - TRIGGER_GAP;
    const top =
      vh - anchorRect.bottom < TRIGGER_FLIP_THRESHOLD && aboveTop >= VIEWPORT_MARGIN
        ? aboveTop
        : clamp(anchorRect.bottom + TRIGGER_GAP, VIEWPORT_MARGIN, maxTop);

    trigger.style.left = `${Math.round(left)}px`;
    trigger.style.top = `${Math.round(top)}px`;
  }

  function hidePill() {
    getBridge()?.overlay?.hideSelectionPill();
    resetUiState();
  }

  function sendRuntimeMessageSafe(payload) {
    if (!chrome?.runtime?.sendMessage) return Promise.resolve(null);
    try {
      const res = chrome.runtime.sendMessage(payload);
      return res && typeof res.then === "function" ? res.catch(() => null) : Promise.resolve(res ?? null);
    } catch {
      return Promise.resolve(null);
    }
  }

  async function triggerTemplateAction(templateId, capturedSelection) {
    const bridge = getBridge();
    if (!bridge || !templateId) return;
    bridge.rememberSelectionSnapshot(cloneSnapshot(capturedSelection?.snapshot));
    hidePill();
    const res = await sendRuntimeMessageSafe({ type: "PISARIO_TRIGGER_SHORTCUT", templateId });
    if (!res || res.ok === false) {
      bridge.overlay.showToast({
        variant: "warning",
        message:
          res?.error ||
          "Akci PísařIO se nepodařilo spustit – obnov stránku (F5) a zkus to znovu."
      });
    }
  }

  async function muteCurrentDomain() {
    const bridge = getBridge();
    const fallbackHost = String(window.location.hostname || "").toLowerCase();
    if (fallbackHost && !pillIndex.pillHiddenDomains.includes(fallbackHost)) {
      pillIndex.pillHiddenDomains.push(fallbackHost);
    }
    hidePill();

    const response = await sendRuntimeMessageSafe({ type: "PISARIO_MUTE_PILL_DOMAIN" });
    if (response && response.ok === false && response.error) {
      pillIndex.pillHiddenDomains = pillIndex.pillHiddenDomains.filter((d) => d !== fallbackHost);
      bridge?.overlay?.showToast({ variant: "warning", message: String(response.error) });
      return;
    }

    const domain =
      typeof response?.domain === "string" && response.domain.trim()
        ? response.domain.trim()
        : fallbackHost || "tomto webu";
    if (domain && !pillIndex.pillHiddenDomains.includes(domain)) {
      pillIndex.pillHiddenDomains.push(domain);
    }
    bridge?.overlay?.showToast({
      variant: "info",
      message: `Plovoucí ikona skryta na ${domain} – znovu ji povolíš v Nastavení (Soukromí).`
    });
  }

  function keepItemVisibleInList(listEl, itemEl) {
    if (!listEl || !itemEl) return;
    const itemTop = itemEl.offsetTop;
    const itemBottom = itemTop + itemEl.offsetHeight;
    if (itemTop < listEl.scrollTop) {
      listEl.scrollTop = itemTop;
    } else if (itemBottom > listEl.scrollTop + listEl.clientHeight) {
      listEl.scrollTop = itemBottom - listEl.clientHeight;
    }
  }

  function setActiveMenuItem(nextIndex, { scroll = false } = {}) {
    const buttons = uiState.itemButtons;
    if (!buttons.length) return;
    const normalized = ((nextIndex % buttons.length) + buttons.length) % buttons.length;
    uiState.activeIndex = normalized;
    buttons.forEach((btn, idx) => btn.classList.toggle("is-active", idx === normalized));
    if (scroll) keepItemVisibleInList(uiState.listEl, buttons[normalized]);
  }

  function openMenu(captured) {
    const bridge = getBridge();
    if (!bridge || pillIndex.templates.length === 0) return;

    bridge.overlay.hideSelectionPill();
    const shadow = bridge.overlay.ensureRoot();

    const menu = createEl("div", "pisario-sel-menu", null, {
      role: "menu", "aria-label": "PísařIO • šablony akcí", "data-pisario-pill": "menu"
    });
    protectSelection(menu);
    menu.addEventListener("click", (evt) => evt.stopPropagation());

    const header = createEl("div", "pisario-sel-header");
    const headerBrand = createEl("span", "pisario-sel-header-brand");
    const dragHandle = createEl("span", "pisario-drag-handle", "⋮⋮", { "aria-hidden": "true" });
    dragHandle.title = "Přetáhni pro přesunutí nabídky";
    headerBrand.append(dragHandle, createLogoSvg(14), createEl("span", "pisario-brand", "PísařIO"));
    const closeBtn = createEl("button", "pisario-icon-btn", "×", {
      type: "button", title: "Zavřít (Esc)", "aria-label": "Zavřít nabídku PísařIO"
    });
    closeBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      dismissedSignature = captured.signature;
      hidePill();
    });
    header.append(headerBrand, closeBtn);

    const list = createEl("div", "pisario-sel-list");
    const itemButtons = [];
    let defaultIndex = 0;

    pillIndex.templates.forEach((tpl, idx) => {
      if (tpl.isDefault) defaultIndex = idx;
      const btn = createEl("button", "pisario-sel-item", null, {
        type: "button", role: "menuitem",
        "data-template-id": tpl.id, "data-default": tpl.isDefault ? "true" : "false"
      });
      const main = createEl("span", "pisario-sel-item-main");
      if (tpl.isDefault) main.appendChild(createEl("span", "pisario-sel-star", "★", { "aria-hidden": "true" }));
      main.appendChild(createEl("span", "pisario-sel-title", tpl.title));
      btn.appendChild(main);
      if (tpl.shortcut) btn.appendChild(createEl("kbd", "pisario-sel-kbd", tpl.shortcut));

      btn.addEventListener("pointerenter", () => setActiveMenuItem(idx));
      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        void triggerTemplateAction(tpl.id, uiState.selection || captured);
      });
      itemButtons.push(btn);
      list.appendChild(btn);
    });

    const footer = createEl("div", "pisario-sel-footer");
    const muteBtn = createEl("button", "pisario-sel-mute-btn", "Skrýt na tomto webu", { type: "button" });
    muteBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      void muteCurrentDomain();
    });
    const settingsBtn = createEl("button", "pisario-sel-settings-btn", "⚙", {
      type: "button", title: "Nastavení PísařIO", "aria-label": "Otevřít nastavení PísařIO"
    });
    settingsBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      hidePill();
      void sendRuntimeMessageSafe({ type: "PISARIO_OPEN_OPTIONS" });
    });

    footer.append(muteBtn, settingsBtn);
    menu.append(header, list, footer);
    shadow.appendChild(menu);
    bridge.overlay.positionElement(menu, captured.anchorRect, { preferAbove: false });

    const stopDragging = typeof bridge.overlay.bindDrag === "function"
      ? bridge.overlay.bindDrag(header, menu)
      : () => {};

    uiState = {
      mode: "menu", selection: captured, activeIndex: defaultIndex, itemButtons,
      menuEl: menu, headerEl: header, listEl: list
    };
    setActiveMenuItem(defaultIndex);
    bridge.overlay.slots.selectionPill = {
      el: menu,
      cleanup: () => {
        stopDragging();
        resetUiState();
      }
    };
  }

  function showTrigger(captured) {
    const bridge = getBridge();
    if (!bridge) return;

    bridge.overlay.hideSelectionPill();
    const shadow = bridge.overlay.ensureRoot();

    const trigger = createEl("button", "pisario-sel-trigger", null, {
      type: "button", "data-pisario-pill": "trigger", "aria-expanded": "false",
      "aria-label": "PísařIO • vybrat akci", title: "PísařIO • vybrat akci"
    });
    trigger.appendChild(createLogoSvg(24));
    protectSelection(trigger);
    trigger.addEventListener("click", (evt) => {
      evt.stopPropagation();
      trigger.setAttribute("aria-expanded", "true");
      const fresh = inspectSelection();
      const targetSelection =
        fresh && fresh.signature === captured.signature
          ? { ...fresh, anchorRect: captured.anchorRect }
          : fresh || captured;
      openMenu(targetSelection);
    });

    shadow.appendChild(trigger);
    positionTrigger(trigger, captured.anchorRect);

    uiState = {
      mode: "trigger", selection: captured, activeIndex: 0, itemButtons: [],
      menuEl: null, headerEl: null, listEl: null
    };
    bridge.overlay.slots.selectionPill = { el: trigger, cleanup: resetUiState };
  }

  function cancelPendingEvaluation() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function evaluateSelection() {
    debounceTimer = null;
    if (isPointerDown || uiState.mode === "menu") return;

    const candidate = inspectSelection();
    if (!candidate) {
      if (!hasAnyLiveSelection()) dismissedSignature = null;
      if (uiState.mode !== "hidden") hidePill();
      return;
    }
    if (dismissedSignature && candidate.signature === dismissedSignature) return;
    if (uiState.mode === "trigger" && uiState.selection?.signature === candidate.signature) {
      uiState.selection = candidate;
      return;
    }
    showTrigger(candidate);
  }

  function scheduleEvaluation() {
    cancelPendingEvaluation();
    debounceTimer = setTimeout(evaluateSelection, DEBOUNCE_MS);
  }

  const isSelectionKeyUp = (evt) =>
    SELECTION_KEYS.has(evt.key) ||
    evt.shiftKey ||
    Boolean((evt.ctrlKey || evt.metaKey) && (String(evt.key || "").toLowerCase() === "a" || evt.code === "KeyA"));

  function recordPointerAndEvaluate(evt, skipIfFresh) {
    isPointerDown = false;
    if (isEventInsideOverlayRoot(evt)) return;
    if (skipIfFresh && Date.now() - lastPointer.timestamp <= 50) return;
    if (typeof evt.clientX === "number" && typeof evt.clientY === "number") {
      lastPointer = { x: evt.clientX, y: evt.clientY, timestamp: Date.now() };
    }
    scheduleEvaluation();
  }

  function onDocPointerDown(evt) {
    if (isEventInsideOverlayRoot(evt)) return;
    isPointerDown = true;
    cancelPendingEvaluation();
    if (uiState.mode !== "hidden") hidePill();
  }

  function onDocKeyDown(evt) {
    if (uiState.mode === "hidden") return;

    if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopPropagation();
      dismissedSignature = uiState.selection?.signature || null;
      cancelPendingEvaluation();
      hidePill();
      return;
    }

    if (uiState.mode === "menu") {
      if (evt.key === "ArrowDown" || evt.key === "ArrowUp") {
        evt.preventDefault();
        evt.stopPropagation();
        setActiveMenuItem(uiState.activeIndex + (evt.key === "ArrowDown" ? 1 : -1), { scroll: true });
        return;
      }
      if (evt.key === "Enter") {
        evt.preventDefault();
        evt.stopPropagation();
        const tpl = pillIndex.templates[uiState.activeIndex];
        if (tpl) void triggerTemplateAction(tpl.id, uiState.selection);
        return;
      }
    }

    if (!NON_TYPING_KEYS.has(evt.key) && !evt.ctrlKey && !evt.metaKey && !evt.altKey) {
      cancelPendingEvaluation();
      hidePill();
    }
  }

  function onSelectionChange() {
    // Otevřené rozbalené menu má snapshot uzamčený – nenič jej při ztrátě výběru vyvolané stránkou
    if (uiState.mode === "menu") return;
    if (!hasAnyLiveSelection()) {
      dismissedSignature = null;
      cancelPendingEvaluation();
      if (uiState.mode !== "hidden") hidePill();
      return;
    }
    if (!isPointerDown && uiState.mode === "hidden") scheduleEvaluation();
  }

  function onWindowScroll(evt) {
    if (uiState.mode === "menu") return;
    if (uiState.mode === "hidden" && debounceTimer === null) return;
    if (isEventInsideOverlayRoot(evt)) return;
    if (evt.target instanceof Element && evt.target.classList?.contains("pisario-sel-list")) return;
    cancelPendingEvaluation();
    hidePill();
  }

  function onWindowResize() {
    if (uiState.mode === "menu" && uiState.menuEl) {
      getBridge()?.overlay?.keepInViewport(uiState.menuEl, uiState.headerEl);
      return;
    }
    if (uiState.mode === "hidden" && debounceTimer === null) return;
    cancelPendingEvaluation();
    hidePill();
  }

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (!Object.prototype.hasOwnProperty.call(changes, PILL_INDEX_KEY)) return;
      applyPillIndex(changes[PILL_INDEX_KEY]?.newValue);
    });
  }

  // Syntetické události stránky (dispatchEvent) nesmí řídit pilulku ani spouštět AI (Enter v menu)
  document.addEventListener("pointerdown", trusted(onDocPointerDown), true);
  document.addEventListener("pointerup", trusted((evt) => recordPointerAndEvaluate(evt, false)), true);
  document.addEventListener("mouseup", trusted((evt) => recordPointerAndEvaluate(evt, true)), true);
  document.addEventListener("pointercancel", () => { isPointerDown = false; }, true);
  document.addEventListener("keydown", trusted(onDocKeyDown), true);
  document.addEventListener("keyup", trusted((evt) => {
    if (!isEventInsideOverlayRoot(evt) && isSelectionKeyUp(evt)) scheduleEvaluation();
  }), true);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("scroll", onWindowScroll, true);
  window.addEventListener("resize", onWindowResize);
  window.addEventListener("blur", () => { isPointerDown = false; });

  loadPillIndex();
})();
