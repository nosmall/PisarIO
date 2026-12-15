/**
 * Bezpečný přímý překlad/přepis statického textu v DOMu s bezeztrátovým vrácením originálu.
 * Podporuje jak jednověté/jednoodstavcové výběry, tak víceodstavcové výběry napříč
 * běžnými textovými bloky (<p>, <div>, <li>, <blockquote>, <h1>..<h6>) bez destrukce DOMu.
 *
 * Bezpečnostní záruky:
 * - výhradně DOM API a textContent bez parsování HTML řetězců
 * - přísná kontrola bezpečnosti DOM rozsahu (ochrana skriptů, formulářů, tabulek, tlačítek, pre/code)
 * - bezeztrátové obnovení původních DOM uzlů jedním kliknutím na ↩ Vrátit originál
 */
(() => {
  if (globalThis.__PISARIO_INLINE_REPLACE_LOADED__) {
    return;
  }
  globalThis.__PISARIO_INLINE_REPLACE_LOADED__ = true;

  const FORBIDDEN_ANCESTOR_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "CODE", "PRE", "SVG", "MATH",
    "BUTTON", "SELECT", "OPTION", "OPTGROUP", "INPUT", "TEXTAREA",
    "IFRAME", "OBJECT", "EMBED", "CANVAS", "VIDEO", "AUDIO", "HEAD"
  ]);

  const STRUCTURAL_BOUNDARY_TAGS = new Set([
    "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH",
    "NAV", "HEADER", "FOOTER", "ASIDE", "FORM", "FIELDSET", "DIALOG", "MENU"
  ]);

  const FORBIDDEN_INNER_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "PRE",
    "BUTTON", "SELECT", "OPTION", "OPTGROUP", "INPUT", "TEXTAREA",
    "IFRAME", "OBJECT", "EMBED", "CANVAS", "VIDEO", "AUDIO",
    "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH",
    "NAV", "HEADER", "FOOTER", "ASIDE", "FORM", "FIELDSET", "DIALOG", "MENU"
  ]);

  const BLOCK_CONTAINER_TAGS = new Set([
    "P", "LI", "UL", "OL", "DL", "DT", "DD", "DIV", "BLOCKQUOTE",
    "H1", "H2", "H3", "H4", "H5", "H6", "TR", "TD", "TH", "TABLE",
    "SECTION", "ARTICLE", "MAIN", "NAV", "HEADER", "FOOTER", "ASIDE",
    "FORM", "FIGURE", "FIGCAPTION", "DETAILS", "SUMMARY", "ADDRESS", "BODY"
  ]);

  const COLLAPSIBLE_PROSE_TAGS = new Set([
    "P", "LI", "DIV", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "BR"
  ]);

  const UNWRAP_SINGLE_BLOCK_TAGS = new Set([
    "P", "LI", "DIV", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "TD", "TH"
  ]);

  const replacements = new Map();
  let idCounter = 0;

  function toElement(node) {
    if (!node) return null;
    return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement || null;
  }

  function hasForbiddenAncestor(node) {
    let current = toElement(node);
    while (current) {
      if (current.id === "pisario-root") return "IN_OVERLAY";
      if (FORBIDDEN_ANCESTOR_TAGS.has(current.tagName)) return "FORBIDDEN_ANCESTOR";
      if (current.isContentEditable) return "CONTENT_EDITABLE";
      if (current.hasAttribute("data-pisario-inline-id")) return "ALREADY_REPLACED";
      current = current.parentElement;
    }
    return null;
  }

  function findClosestBlock(node) {
    let current = toElement(node);
    while (current) {
      if (BLOCK_CONTAINER_TAGS.has(current.tagName)) return current;
      current = current.parentElement;
    }
    return null;
  }

  function crossesStructuralUpTo(node, ancestor) {
    let current = toElement(node);
    while (current && current !== ancestor) {
      if (STRUCTURAL_BOUNDARY_TAGS.has(current.tagName)) return true;
      current = current.parentElement;
    }
    return false;
  }

  function findLastTextNodeBefore(root, boundaryNode) {
    if (!root || !boundaryNode) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let lastNonEmpty = null;
    let current = walker.nextNode();
    while (current) {
      if (
        current === boundaryNode ||
        (boundaryNode.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      ) {
        break;
      }
      if (String(current.nodeValue || "").length > 0) {
        lastNonEmpty = current;
      }
      current = walker.nextNode();
    }
    return lastNonEmpty;
  }

  function normalizeWorkingRange(range) {
    const working = range.cloneRange();

    // Ošetření trojkliku v prohlížeči, kdy konec spadne na offset 0 následujícího bloku
    if (working.endOffset === 0 && working.endContainer !== working.startContainer) {
      const originalTrimmed = working.toString().trim();
      const prevText = findLastTextNodeBefore(
        working.commonAncestorContainer,
        working.endContainer
      );
      if (prevText) {
        const candidate = working.cloneRange();
        try {
          candidate.setEnd(prevText, prevText.length);
          if (!candidate.collapsed && candidate.toString().trim() === originalTrimmed) {
            working.setEnd(prevText, prevText.length);
          }
        } catch {
          // Zachovej původní hranice
        }
      }
    }

    // Pokud rozsah obaluje přesně 1 blokový prvek (např. selectNode(p)), zaměř se na jeho obsah
    if (
      working.startContainer === working.endContainer &&
      working.startContainer.nodeType === Node.ELEMENT_NODE &&
      working.endOffset - working.startOffset === 1
    ) {
      const child = working.startContainer.childNodes[working.startOffset];
      if (child?.nodeType === Node.ELEMENT_NODE && UNWRAP_SINGLE_BLOCK_TAGS.has(child.tagName)) {
        working.selectNodeContents(child);
      }
    }

    return working;
  }

  function containsForbiddenInnerElement(working) {
    const root = toElement(working.commonAncestorContainer);
    if (!root) return false;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let current = walker.nextNode();
    while (current) {
      let intersects = false;
      try {
        intersects = working.intersectsNode(current);
      } catch {
        intersects = false;
      }
      if (
        intersects &&
        (FORBIDDEN_INNER_TAGS.has(current.tagName) ||
          current.isContentEditable ||
          current.hasAttribute("data-pisario-inline-id"))
      ) {
        return true;
      }
      current = walker.nextNode();
    }
    return false;
  }

  function collectIntersectingTextNodes(working) {
    const root = working.commonAncestorContainer;
    if (root.nodeType === Node.TEXT_NODE) {
      const start = Math.max(0, working.startOffset);
      const end = Math.min(root.length, working.endOffset);
      if (end > start && root.nodeValue.slice(start, end).trim()) {
        return [{ node: root, start, end }];
      }
      return [];
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const items = [];
    let current = walker.nextNode();
    while (current) {
      let intersects = false;
      try {
        intersects = working.intersectsNode(current);
      } catch {
        intersects = false;
      }
      if (intersects) {
        const start = current === working.startContainer ? working.startOffset : 0;
        const end = current === working.endContainer ? working.endOffset : current.length;
        if (end > start) {
          const sliceText = current.nodeValue.slice(start, end);
          if (sliceText.length > 0 && sliceText.trim().length > 0) {
            items.push({ node: current, start, end });
          }
        }
      }
      current = walker.nextNode();
    }
    return items;
  }

  function validateAndPrepareRange(range) {
    if (!range || typeof range.cloneRange !== "function") {
      return { ok: false, reason: "INVALID_RANGE" };
    }
    if (range.collapsed) return { ok: false, reason: "EMPTY_RANGE" };

    if (
      !range.startContainer?.isConnected ||
      !range.endContainer?.isConnected ||
      !range.commonAncestorContainer?.isConnected
    ) {
      return { ok: false, reason: "DETACHED_RANGE" };
    }

    const working = normalizeWorkingRange(range);
    if (!String(working.toString() || "").trim()) {
      return { ok: false, reason: "EMPTY_TEXT" };
    }

    if (document.body && !document.body.contains(working.commonAncestorContainer)) {
      return { ok: false, reason: "OUTSIDE_BODY" };
    }

    const ancestorReason =
      hasForbiddenAncestor(working.startContainer) ||
      hasForbiddenAncestor(working.endContainer) ||
      hasForbiddenAncestor(working.commonAncestorContainer);
    if (ancestorReason) return { ok: false, reason: ancestorReason };

    if (
      crossesStructuralUpTo(working.startContainer, working.commonAncestorContainer) ||
      crossesStructuralUpTo(working.endContainer, working.commonAncestorContainer)
    ) {
      return { ok: false, reason: "CROSSES_STRUCTURAL_BOUNDARY" };
    }

    if (containsForbiddenInnerElement(working)) {
      return { ok: false, reason: "CONTAINS_FORBIDDEN_ELEMENT" };
    }

    const sameBlock =
      findClosestBlock(working.startContainer) === findClosestBlock(working.endContainer);

    if (!sameBlock) {
      const textItems = collectIntersectingTextNodes(working);
      if (textItems.length === 0) {
        return { ok: false, reason: "EMPTY_TEXT_NODES" };
      }
      return { ok: true, range: working, multiBlock: true };
    }

    return { ok: true, range: working, multiBlock: false };
  }

  function canReplaceRangeInline(range) {
    const check = validateAndPrepareRange(range);
    return check.ok ? { ok: true, multiBlock: Boolean(check.multiBlock) } : { ok: false, reason: check.reason };
  }

  function applyInlineStyles(span, textValue, { multiBlock = false } = {}) {
    if (multiBlock) {
      Object.assign(span.style, {
        display: "block",
        whiteSpace: "pre-wrap",
        borderLeft: "3px solid rgba(37, 99, 235, 0.65)",
        padding: "4px 10px",
        borderRadius: "4px",
        cursor: "pointer",
        backgroundColor: "rgba(37, 99, 235, 0.14)",
        transition: "background-color 700ms ease-out"
      });
    } else {
      Object.assign(span.style, {
        textDecorationLine: "underline",
        textDecorationStyle: "dotted",
        textDecorationColor: "#2563eb",
        textDecorationThickness: "1.5px",
        textUnderlineOffset: "3px",
        cursor: "pointer",
        borderRadius: "3px",
        backgroundColor: "rgba(37, 99, 235, 0.16)",
        transition: "background-color 700ms ease-out"
      });
      if (textValue.includes("\n")) span.style.whiteSpace = "pre-wrap";
    }

    const settle = () => {
      if (span.isConnected && !span.matches(":hover") && document.activeElement !== span) {
        span.style.backgroundColor = "rgba(37, 99, 235, 0.04)";
      }
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => setTimeout(settle, 450));
    } else {
      setTimeout(settle, 450);
    }

    const highlight = () => { span.style.backgroundColor = "rgba(37, 99, 235, 0.13)"; };
    const dim = () => {
      if (document.activeElement !== span) span.style.backgroundColor = "rgba(37, 99, 235, 0.04)";
    };
    span.addEventListener("mouseenter", highlight);
    span.addEventListener("mouseleave", dim);
    span.addEventListener("focus", highlight);
    span.addEventListener("blur", () => { span.style.backgroundColor = "rgba(37, 99, 235, 0.04)"; });
  }

  function renderReplacementContent(span, textValue, outputFormat) {
    const richFormat = globalThis.PisarRichFormat || null;
    const useRich =
      outputFormat === "rich" &&
      Boolean(richFormat && typeof richFormat.buildRichDomFragment === "function");

    if (useRich) {
      span.dataset.pisarioRich = "true";
      span.style.whiteSpace = "normal";
      if (richFormat.hasRichFormatting(textValue)) {
        span.style.display = "block";
        span.style.textDecorationLine = "none";
      }
      span.replaceChildren(richFormat.buildRichDomFragment(textValue, document));
    } else {
      delete span.dataset.pisarioRich;
      span.textContent = textValue;
      if (textValue.includes("\n")) span.style.whiteSpace = "pre-wrap";
    }
  }

  function createReplacementSpan(id, textValue, { multiBlock = false, outputFormat = "plain" } = {}) {
    const richFormat = globalThis.PisarRichFormat || null;
    const isRichBlock =
      outputFormat === "rich" &&
      Boolean(richFormat && richFormat.hasRichFormatting(textValue));
    const span = document.createElement("span");
    span.className = "pisario-inline-replaced";
    span.dataset.pisarioInlineId = id;
    span.tabIndex = 0;
    span.setAttribute("role", "button");
    span.setAttribute(
      "aria-label",
      "Přeloženo přes PísařIO • klikni pro zobrazení akcí nebo vrácení originálu"
    );
    span.title = "Přeloženo přes PísařIO • kliknutím vrátíš originál nebo zobrazíš akce";
    applyInlineStyles(span, textValue, { multiBlock: multiBlock || isRichBlock });
    renderReplacementContent(span, textValue, outputFormat);
    return span;
  }

  function openToolbarForEntry(entry) {
    if (!entry.span.isConnected) {
      replacements.delete(entry.id);
      return;
    }
    if (!entry.overlay || typeof entry.overlay.showInlineActionsToolbar !== "function") return;

    entry.overlay.showInlineActionsToolbar({
      anchorRect: entry.span.getBoundingClientRect(),
      profileName: entry.profileName,
      usedFallback: entry.usedFallback,
      usageSummary: entry.usageSummary,
      onRestore: () => restoreInlineReplacement(entry.id),
      onCopy: async () => {
        if (entry.onCopy) return entry.onCopy(entry.resultText, entry.outputFormat);
        if (globalThis.PisarDomHelpers?.copyTextSafe) {
          return globalThis.PisarDomHelpers.copyTextSafe(entry.resultText);
        }
        return false;
      },
      onOpenPopover: entry.onOpenPopover
        ? () => {
            entry.onOpenPopover({
              id: entry.id,
              resultText: entry.resultText,
              originalText: entry.originalText,
              anchorRect: entry.span.getBoundingClientRect(),
              profileName: entry.profileName,
              usedFallback: entry.usedFallback,
              usageSummary: entry.usageSummary,
              outputFormat: entry.outputFormat,
              updateText: (nextText, meta = {}) => {
                if (!entry.span.isConnected) return false;
                const value = String(nextText ?? "");
                entry.resultText = value;
                if (meta.outputFormat) entry.outputFormat = meta.outputFormat;
                renderReplacementContent(entry.span, value, entry.outputFormat);
                if (meta.profileName) entry.profileName = meta.profileName;
                if (typeof meta.usedFallback === "boolean") entry.usedFallback = meta.usedFallback;
                if (meta && "usageSummary" in meta) entry.usageSummary = meta.usageSummary || null;
                return true;
              }
            });
          }
        : null
    });
  }

  function applyMultiBlockReplacement(workingRange, span) {
    const items = collectIntersectingTextNodes(workingRange);
    if (items.length === 0) return { ok: false, reason: "EMPTY_TEXT_NODES" };

    const affectedParents = new Set();
    const sliceNodes = [];

    // Rozděl částečně vybrané okrajové textové uzly od konce, aby se neposunuly offsety
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const { node, start, end } = items[i];
      if (node.parentNode) affectedParents.add(node.parentNode);

      let target = node;
      if (end < target.length) {
        target.splitText(end);
      }
      if (start > 0) {
        target = target.splitText(start);
      }
      sliceNodes.unshift(target);
    }

    const firstSlice = sliceNodes[0];
    if (!firstSlice || !firstSlice.parentNode) {
      return { ok: false, reason: "DETACHED_SLICE" };
    }

    const textSlices = sliceNodes.map((node) => ({
      node,
      originalValue: node.nodeValue
    }));

    firstSlice.parentNode.insertBefore(span, firstSlice);
    for (const item of textSlices) {
      item.node.nodeValue = "";
    }

    // Skryj prázdné vložené/následné odstavce, které byly kompletně součástí výběru (bez destrukce DOMu)
    const hiddenElements = [];
    const rootEl = toElement(workingRange.commonAncestorContainer);
    if (rootEl) {
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_ELEMENT);
      let current = walker.nextNode();
      while (current) {
        if (
          current !== span &&
          !current.contains(span) &&
          !span.contains(current) &&
          COLLAPSIBLE_PROSE_TAGS.has(current.tagName)
        ) {
          let intersects = false;
          try {
            intersects = workingRange.intersectsNode(current);
          } catch {
            intersects = false;
          }
          const hasMedia = Boolean(current.querySelector("img, svg, video, audio, canvas, iframe"));
          if (intersects && !hasMedia && !String(current.textContent || "").trim()) {
            hiddenElements.push({ el: current, prevDisplay: current.style.display });
            current.style.display = "none";
          }
        }
        current = walker.nextNode();
      }
    }

    return {
      ok: true,
      restoreMode: "slices",
      textSlices,
      hiddenElements,
      affectedParents: Array.from(affectedParents)
    };
  }

  function replaceRangeInline(range, resultText, opts = {}) {
    const check = validateAndPrepareRange(range);
    if (!check.ok) return { ok: false, reason: check.reason };

    const workingRange = check.range;
    const textValue = String(resultText ?? "");
    const originalText = workingRange.toString();
    const id = `pisario-inline-${++idCounter}-${Date.now().toString(36)}`;
    const outputFormat = opts.outputFormat || "plain";
    const span = createReplacementSpan(id, textValue, {
      multiBlock: Boolean(check.multiBlock),
      outputFormat
    });

    let restoreData;
    if (check.multiBlock) {
      const multiRes = applyMultiBlockReplacement(workingRange, span);
      if (!multiRes.ok) return { ok: false, reason: multiRes.reason };
      restoreData = multiRes;
    } else {
      let originalFragment;
      try {
        originalFragment = workingRange.extractContents();
      } catch {
        return { ok: false, reason: "EXTRACT_FAILED" };
      }

      try {
        workingRange.insertNode(span);
      } catch {
        try {
          workingRange.insertNode(originalFragment);
        } catch {
          // Obnovení selhalo
        }
        return { ok: false, reason: "INSERT_FAILED" };
      }
      restoreData = { restoreMode: "fragment", originalFragment };
    }

    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignoruj chybu zrušení výběru
    }

    const entry = {
      id,
      span,
      ...restoreData,
      originalText,
      resultText: textValue,
      outputFormat,
      profileName: opts.profileName || "",
      usedFallback: Boolean(opts.usedFallback),
      usageSummary: opts.usageSummary || null,
      overlay: opts.overlay || null,
      onCopy: typeof opts.onCopy === "function" ? opts.onCopy : null,
      onOpenPopover: typeof opts.onOpenPopover === "function" ? opts.onOpenPopover : null,
      onRestored: typeof opts.onRestored === "function" ? opts.onRestored : null
    };
    replacements.set(id, entry);

    span.addEventListener("click", (evt) => {
      evt.stopPropagation();
      openToolbarForEntry(entry);
    });
    span.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        evt.stopPropagation();
        openToolbarForEntry(entry);
      }
    });

    return { ok: true, id, element: span };
  }

  function restoreInlineReplacement(idOrElement) {
    const id =
      typeof idOrElement === "string"
        ? idOrElement
        : idOrElement instanceof Element
          ? idOrElement.getAttribute("data-pisario-inline-id")
          : null;
    if (!id) return { ok: false, reason: "INVALID_ID" };

    const entry = replacements.get(id);
    if (!entry) return { ok: false, reason: "NOT_FOUND" };

    if (entry.overlay && typeof entry.overlay.hideInlineActionsToolbar === "function") {
      entry.overlay.hideInlineActionsToolbar();
    }
    if (!entry.span.isConnected || !entry.span.parentNode) {
      replacements.delete(id);
      return { ok: false, reason: "DETACHED" };
    }

    if (entry.restoreMode === "slices") {
      entry.span.remove();
      for (const item of entry.textSlices || []) {
        if (item.node) item.node.nodeValue = item.originalValue;
      }
      for (const hidden of entry.hiddenElements || []) {
        if (hidden.el?.isConnected) hidden.el.style.display = hidden.prevDisplay;
      }
      for (const parent of entry.affectedParents || []) {
        if (parent?.isConnected && typeof parent.normalize === "function") parent.normalize();
      }
    } else {
      const parent = entry.span.parentNode;
      parent.insertBefore(entry.originalFragment, entry.span);
      entry.span.remove();
      parent.normalize();
    }

    replacements.delete(id);
    if (entry.onRestored) entry.onRestored(entry);
    return { ok: true, id };
  }

  globalThis.PisarInlineReplace = Object.freeze({
    canReplaceRangeInline,
    replaceRangeInline,
    restoreInlineReplacement
  });
})();
