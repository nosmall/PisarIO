/**
 * Čistý vyhledávací výběr AI modelů (combobox) bez externích závislostí.
 * Nahrazuje nativní <datalist>, který v Chromu skrývá nabídku při již vyplněné hodnotě.
 */

const MAX_RENDERED_ITEMS = 120;

function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems)) {
    return [];
  }
  const seen = new Set();
  const normalized = [];
  for (const item of rawItems) {
    const id = String(typeof item === "string" ? item : item?.id ?? "").trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const name =
      typeof item === "object" && typeof item?.name === "string"
        ? item.name.trim()
        : "";
    const label = name && name !== id ? name : "";
    normalized.push({
      id,
      name: label,
      searchText: `${id} ${label}`.toLowerCase()
    });
  }
  return normalized;
}

export function createModelPicker({
  inputEl,
  panelEl,
  toggleBtn = null,
  onSelect = null
}) {
  let items = [];
  let filtered = [];
  let activeIndex = -1;
  let isOpen = false;
  let loadedForUrl = "";

  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "model-picker-search";
  searchInput.placeholder = "Hledat model (např. gemini, claude, flash, gemma)…";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "Filtrovat načtené modely");

  const countEl = document.createElement("span");
  countEl.className = "model-picker-count";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-ghost btn-sm model-picker-close";
  closeBtn.textContent = "×";
  closeBtn.title = "Zavřít seznam modelů";
  closeBtn.setAttribute("aria-label", "Zavřít seznam modelů");

  const headEl = document.createElement("div");
  headEl.className = "model-picker-head";
  headEl.append(searchInput, countEl, closeBtn);

  const listEl = document.createElement("div");
  listEl.className = "model-picker-list";
  listEl.setAttribute("role", "listbox");

  panelEl.replaceChildren(headEl, listEl);
  panelEl.hidden = true;

  function syncToggleVisibility() {
    if (!toggleBtn) {
      return;
    }
    toggleBtn.hidden = items.length === 0;
    toggleBtn.setAttribute("aria-expanded", String(isOpen));
  }

  function updateActiveHighlight() {
    const buttons = listEl.querySelectorAll(".model-picker-option");
    buttons.forEach((btn, idx) => {
      const isActive = idx === activeIndex;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
      if (isActive) {
        btn.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function selectModel(modelId) {
    inputEl.value = modelId;
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    onSelect?.(modelId);
    close({ focusInput: true });
  }

  function renderList(query = searchInput.value) {
    const tokens = String(query ?? "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    filtered =
      tokens.length === 0
        ? items
        : items.filter((entry) =>
            tokens.every((token) => entry.searchText.includes(token))
          );

    const currentVal = String(inputEl.value ?? "").trim();
    const visible = filtered.slice(0, MAX_RENDERED_ITEMS);
    activeIndex = visible.length > 0 ? 0 : -1;

    countEl.textContent =
      tokens.length > 0
        ? `${filtered.length} z ${items.length}`
        : `${items.length} modelů`;

    listEl.replaceChildren();

    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "model-picker-empty";
      empty.textContent = "Žádný načtený model neodpovídá filtru. Můžeš napsat ID ručně do pole výše.";
      listEl.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    visible.forEach((entry, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "model-picker-option";
      btn.setAttribute("role", "option");
      btn.dataset.modelId = entry.id;

      const isCurrent = entry.id === currentVal;
      if (isCurrent) {
        btn.classList.add("is-current");
      }
      if (idx === activeIndex) {
        btn.classList.add("is-active");
      }
      btn.setAttribute("aria-selected", String(idx === activeIndex));

      const main = document.createElement("span");
      main.className = "model-picker-id";
      main.textContent = entry.id;
      btn.appendChild(main);

      if (entry.name) {
        const sub = document.createElement("span");
        sub.className = "model-picker-name";
        sub.textContent = entry.name;
        btn.appendChild(sub);
      }

      if (isCurrent) {
        const mark = document.createElement("span");
        mark.className = "model-picker-check";
        mark.textContent = "✓";
        btn.appendChild(mark);
      }

      btn.addEventListener("mouseenter", () => {
        activeIndex = idx;
        updateActiveHighlight();
      });
      btn.addEventListener("click", () => selectModel(entry.id));
      fragment.appendChild(btn);
    });

    if (filtered.length > MAX_RENDERED_ITEMS) {
      const more = document.createElement("div");
      more.className = "model-picker-more";
      more.textContent = `+ dalších ${filtered.length - MAX_RENDERED_ITEMS} modelů – upřesni vyhledávání výše.`;
      fragment.appendChild(more);
    }

    listEl.appendChild(fragment);
  }

  function open({ query = "", focusSearch = true } = {}) {
    if (items.length === 0) {
      return;
    }
    isOpen = true;
    panelEl.hidden = false;
    searchInput.value = query;
    renderList(query);
    syncToggleVisibility();
    if (focusSearch) {
      searchInput.focus();
      searchInput.select();
    }
  }

  function close({ focusInput = false } = {}) {
    if (!isOpen && panelEl.hidden) {
      return;
    }
    isOpen = false;
    panelEl.hidden = true;
    syncToggleVisibility();
    if (focusInput) {
      inputEl.focus();
    }
  }

  function toggle() {
    if (isOpen) {
      close();
    } else {
      open({ query: "", focusSearch: true });
    }
  }

  function setModels(rawItems, { sourceUrl = "", openPanel = false } = {}) {
    items = normalizeItems(rawItems);
    loadedForUrl = sourceUrl ? String(sourceUrl).trim() : "";
    syncToggleVisibility();
    if (items.length === 0) {
      close();
      return;
    }
    if (openPanel) {
      open({ query: "", focusSearch: true });
    } else if (isOpen) {
      renderList(searchInput.value);
    }
  }

  function clear() {
    items = [];
    filtered = [];
    activeIndex = -1;
    loadedForUrl = "";
    searchInput.value = "";
    listEl.replaceChildren();
    close();
    syncToggleVisibility();
  }

  function handleKeyDown(evt) {
    if (!isOpen) {
      if (evt.key === "ArrowDown" && items.length > 0 && evt.target === inputEl) {
        evt.preventDefault();
        open({ query: "", focusSearch: true });
      }
      return;
    }
    const visibleCount = Math.min(filtered.length, MAX_RENDERED_ITEMS);
    if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopPropagation();
      close({ focusInput: true });
      return;
    }
    if (evt.key === "ArrowDown") {
      evt.preventDefault();
      if (visibleCount > 0) {
        activeIndex = (activeIndex + 1) % visibleCount;
        updateActiveHighlight();
      }
      return;
    }
    if (evt.key === "ArrowUp") {
      evt.preventDefault();
      if (visibleCount > 0) {
        activeIndex = activeIndex <= 0 ? visibleCount - 1 : activeIndex - 1;
        updateActiveHighlight();
      }
      return;
    }
    if (evt.key === "Enter" && activeIndex >= 0 && activeIndex < visibleCount) {
      evt.preventDefault();
      selectModel(filtered[activeIndex].id);
    }
  }

  const onDocMouseDown = (evt) => {
    if (!isOpen) {
      return;
    }
    const target = evt.target;
    if (
      panelEl.contains(target) ||
      target === inputEl ||
      (toggleBtn && toggleBtn.contains(target))
    ) {
      return;
    }
    close();
  };

  searchInput.addEventListener("input", () => renderList(searchInput.value));
  searchInput.addEventListener("keydown", handleKeyDown);
  inputEl.addEventListener("keydown", handleKeyDown);
  closeBtn.addEventListener("click", () => close({ focusInput: true }));
  toggleBtn?.addEventListener("click", toggle);
  document.addEventListener("mousedown", onDocMouseDown);

  syncToggleVisibility();

  return {
    setModels,
    clear,
    open,
    close,
    toggle,
    getCount: () => items.length,
    getSourceUrl: () => loadedForUrl,
    isOpen: () => isOpen,
    destroy() {
      document.removeEventListener("mousedown", onDocMouseDown);
    }
  };
}
