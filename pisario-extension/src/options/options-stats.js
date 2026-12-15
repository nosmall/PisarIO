/**
 * Řadič záložky „AI Statistiky“ v Nastavení PísařIO.
 * Spravuje stav filtrů, export CSV/JSON, vynulování statistik a živou synchronizaci UI.
 */
import { SUPPORTED_CURRENCIES } from "../core/defaults.js";
import { formatFxRateBadge, normalizeCurrency } from "../core/fx-rates.js";
import {
  exportUsageStatsCsv,
  exportUsageStatsJson,
  queryUsageStats,
  toLocalDateKey
} from "../core/usage-stats.js";
import { ensureFreshFxRates, getFxState, setDisplayCurrency } from "../fx-storage.js";
import { clearUsageStats, getUsageStats } from "../usage-storage.js";
import {
  el,
  makeLabeledSelect,
  populateSelectOptions,
  renderStatsBreakdown,
  renderStatsKpis,
  renderStatsRecent
} from "./options-stats-view.js";

const RANGE_OPTIONS = Object.freeze([
  { value: "today", label: "Dnes" },
  { value: "7d", label: "7 dní" },
  { value: "30d", label: "30 dní" },
  { value: "90d", label: "90 dní" },
  { value: "all", label: "Vše" }
]);

const GROUP_OPTIONS = Object.freeze([
  { value: "model", label: "Podle modelu" },
  { value: "profile", label: "Podle AI profilu" },
  { value: "template", label: "Podle šablony akce" },
  { value: "date", label: "Po dnech" }
]);

const SORT_OPTIONS = Object.freeze([
  { value: "cost", label: "Náklady (nejvyšší)" },
  { value: "tokens", label: "Tokeny (nejvíce)" },
  { value: "requests", label: "Počet akcí" },
  { value: "latency", label: "Odezva (nejdelší)" }
]);

const PROVIDER_OPTIONS = Object.freeze([
  { value: "", label: "Všichni poskytovatelé" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "local", label: "Lokální / LAN" },
  { value: "cloud", label: "Ostatní cloud API" },
  { value: "translator", label: "Překladač (bez AI)" }
]);

function triggerFileDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createStatsController({ getState, notify, onToggleOverlayUsage }) {
  const root = document.getElementById("stats-root");
  if (!root) {
    return { refresh: async () => {}, render: () => {} };
  }

  let rawStats = null;
  let lastQuery = null;
  let showAllRecent = false;
  let fxState = { currency: SUPPORTED_CURRENCIES.USD, rates: null };
  let fxLoading = false;
  let fxError = null;
  let fxSyncInFlight = false;
  let fxSyncGeneration = 0;
  let localFxWriteDepth = 0;
  let overlayPrefSaving = false;
  const filterState = {
    range: "30d",
    profileId: "",
    model: "",
    templateId: "",
    providerKind: "",
    groupBy: "model",
    sortBy: "cost"
  };

  // --- 1. Karta: Přehled, filtry a KPI ---
  const overviewCard = el("div", "card");
  const overviewHead = el("div", "card-head");
  const overviewTitleWrap = el("div");
  overviewTitleWrap.append(
    el("h2", "", "AI Statistiky & Náklady"),
    el(
      "p",
      "muted",
      "Lokální přehled spotřebovaných tokenů, přesných nákladů z API (např. OpenRouter) a průměrné odezvy."
    )
  );

  const actionsWrap = el("div", "stats-header-actions");
  const btnExportCsv = el("button", "btn btn-secondary btn-sm", "Export CSV");
  btnExportCsv.type = "button";
  btnExportCsv.id = "btn-stats-export-csv";

  const btnExportJson = el("button", "btn btn-secondary btn-sm", "Export JSON");
  btnExportJson.type = "button";
  btnExportJson.id = "btn-stats-export-json";

  const btnClear = el("button", "btn btn-danger btn-sm", "Vynulovat statistiky");
  btnClear.type = "button";
  btnClear.id = "btn-stats-clear";

  actionsWrap.append(btnExportCsv, btnExportJson, btnClear);
  overviewHead.append(overviewTitleWrap, actionsWrap);

  const rangeBar = el("div", "stats-range-bar");
  const rangeGroup = el("div", "stats-range-group");
  rangeGroup.setAttribute("role", "group");
  rangeGroup.setAttribute("aria-label", "Časové období statistik");

  const rangeButtons = RANGE_OPTIONS.map((opt) => {
    const btn = el("button", "stats-range-btn", opt.label);
    btn.type = "button";
    btn.dataset.range = opt.value;
    if (opt.value === filterState.range) {
      btn.classList.add("is-active");
    }
    btn.setAttribute("aria-pressed", String(opt.value === filterState.range));
    btn.addEventListener("click", () => {
      filterState.range = opt.value;
      showAllRecent = false;
      render();
    });
    rangeGroup.appendChild(btn);
    return btn;
  });

  const btnResetFilters = el("button", "btn btn-ghost btn-sm", "Zrušit filtry");
  btnResetFilters.type = "button";
  btnResetFilters.id = "btn-stats-reset-filters";
  btnResetFilters.hidden = true;
  rangeBar.append(rangeGroup, btnResetFilters);

  const filtersGrid = el("div", "stats-filters-grid");
  const profileFilter = makeLabeledSelect("stats-filter-profile", "AI profil");
  const modelFilter = makeLabeledSelect("stats-filter-model", "Model");
  const templateFilter = makeLabeledSelect("stats-filter-template", "Šablona akce");
  const providerFilter = makeLabeledSelect(
    "stats-filter-provider",
    "Poskytovatel",
    PROVIDER_OPTIONS
  );
  filtersGrid.append(
    profileFilter.wrap,
    modelFilter.wrap,
    templateFilter.wrap,
    providerFilter.wrap
  );

  const kpiGrid = el("div", "stats-kpi-grid");
  kpiGrid.id = "stats-kpi-grid";

  const unpricedNotice = el("div", "inline-alert inline-alert-info");
  unpricedNotice.id = "stats-unpriced-notice";
  unpricedNotice.hidden = true;

  const overlayPrefBox = el("div", "stats-overlay-pref");
  const overlayPrefLabel = el("label", "checkbox-row stats-overlay-pref-toggle");
  const overlayUsageToggle = document.createElement("input");
  overlayUsageToggle.type = "checkbox";
  overlayUsageToggle.id = "stats-show-overlay-usage";
  overlayUsageToggle.setAttribute("aria-describedby", "stats-show-overlay-usage-hint");
  overlayPrefLabel.append(
    overlayUsageToggle,
    el("span", "", "Zobrazovat cenu, tokeny a odezvu přímo na stránce (Nerd stats)")
  );
  const overlayPrefHint = el(
    "small",
    "field-hint stats-pref-hint",
    "Zobrazí kompaktní štítek v čtecí bublině, mini-liště a krátkém oznámení. Dědí výše zvolenou měnu (USD / CZK / EUR); výchozí stav je vypnuto."
  );
  overlayPrefHint.id = "stats-show-overlay-usage-hint";
  overlayPrefBox.append(overlayPrefLabel, overlayPrefHint);

  const privacyNote = el(
    "p",
    "muted stats-privacy-note",
    "Soukromí: Ukládají se pouze číselné počty tokenů, ceny, časy a názvy profilů/modelů v chrome.storage.local – nikdy samotné texty ani navštívené weby. Statistiky se nesynchronizují do Chrome Sync."
  );

  overviewCard.append(
    overviewHead,
    rangeBar,
    filtersGrid,
    kpiGrid,
    unpricedNotice,
    overlayPrefBox,
    privacyNote
  );

  // --- 2. Karta: Rozpad spotřeby ---
  const breakdownCard = el("div", "card");
  const breakdownHead = el("div", "card-head");
  const breakdownTitleWrap = el("div");
  const breakdownTitle = el("h2", "", "Rozpad spotřeby podle modelu");
  breakdownTitleWrap.append(
    breakdownTitle,
    el("p", "muted", "Porovnej, který model nebo profil spotřeboval nejvíce tokenů a prostředků.")
  );

  const controlsRow = el("div", "stats-controls-row");
  const groupSelect = makeLabeledSelect("stats-group-by", "Seskupit", GROUP_OPTIONS);
  const sortSelect = makeLabeledSelect("stats-sort-by", "Řadit podle", SORT_OPTIONS);
  controlsRow.append(groupSelect.wrap, sortSelect.wrap);
  breakdownHead.append(breakdownTitleWrap, controlsRow);

  const breakdownBody = el("div");
  breakdownBody.id = "stats-breakdown-body";
  breakdownCard.append(breakdownHead, breakdownBody);

  // --- 3. Karta: Poslední zaznamenané AI akce ---
  const recentCard = el("div", "card");
  const recentHead = el("div", "card-head");
  const recentTitleWrap = el("div");
  recentTitleWrap.append(
    el("h2", "", "Poslední AI akce"),
    el("p", "muted", "Detailní přehled až posledních 100 běhů odpovídajících aktivnímu filtru.")
  );
  const recentCountBadge = el("span", "badge", "0 záznamů");
  recentCountBadge.id = "stats-recent-badge";
  recentHead.append(recentTitleWrap, recentCountBadge);

  const recentBody = el("div");
  recentBody.id = "stats-recent-body";
  recentCard.append(recentHead, recentBody);

  root.replaceChildren(overviewCard, breakdownCard, recentCard);

  function hasNarrowFilter() {
    return Boolean(
      filterState.range !== "30d" ||
        filterState.profileId ||
        filterState.model ||
        filterState.templateId ||
        filterState.providerKind
    );
  }

  function syncFilterDropdowns(query) {
    const settings = getState?.();
    const profileMap = new Map(
      query.availableFilters.profiles.map((p) => [p.id, p.label])
    );
    for (const prof of settings?.profiles ?? []) {
      if (prof?.id && !profileMap.has(prof.id)) {
        profileMap.set(prof.id, prof.name);
      }
    }
    const profileItems = Array.from(profileMap.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "cs"));

    const modelItems = query.availableFilters.models.map((m) => ({ value: m, label: m }));
    const templateItems = query.availableFilters.templates.map((t) => ({
      value: t.id,
      label: t.label
    }));

    populateSelectOptions(
      profileFilter.select,
      profileItems,
      "Všechny profily",
      filterState.profileId
    );
    populateSelectOptions(modelFilter.select, modelItems, "Všechny modely", filterState.model);
    populateSelectOptions(
      templateFilter.select,
      templateItems,
      "Všechny šablony",
      filterState.templateId
    );
    providerFilter.select.value = filterState.providerKind;
    groupSelect.select.value = filterState.groupBy;
    sortSelect.select.disabled = filterState.groupBy === "date";
    if (!sortSelect.select.disabled) {
      sortSelect.select.value = filterState.sortBy;
    }

    rangeButtons.forEach((btn) => {
      const active = btn.dataset.range === filterState.range;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    btnResetFilters.hidden = !hasNarrowFilter();
    btnExportCsv.disabled = query.rows.length === 0;
    btnExportJson.disabled = !query.hasAnyData;
    btnClear.disabled = !query.hasAnyData;
  }

  function isStatsPanelVisible() {
    const panel = root.closest(".tab-panel");
    return !panel || !panel.hidden;
  }

  function buildFxViewProps() {
    return {
      currency: fxState.currency,
      rates: fxState.rates,
      loading: fxLoading,
      error: fxError,
      onSelectCurrency: (currency) => {
        void handleSelectCurrency(currency);
      },
      onRefreshFx: () => {
        void syncFxRates({ force: true, silent: false });
      }
    };
  }

  async function syncFxRates({ force = false, silent = false } = {}) {
    if (fxState.currency === SUPPORTED_CURRENCIES.USD) {
      return;
    }
    if (fxSyncInFlight && !force) {
      return;
    }

    const gen = ++fxSyncGeneration;
    fxSyncInFlight = true;
    fxLoading = true;
    if (force) {
      fxError = null;
    }
    render();

    localFxWriteDepth += 1;
    try {
      const result = await ensureFreshFxRates({ force });
      if (gen !== fxSyncGeneration) {
        if (result?.state?.rates) {
          fxState = { ...fxState, rates: result.state.rates };
        }
        return;
      }

      if (result?.state) {
        fxState = {
          currency: fxState.currency,
          rates: result.state.rates ?? fxState.rates
        };
      }
      fxError = result?.error ?? null;

      if (!silent) {
        if (fxError) {
          notify(
            result?.usedCache
              ? "Kurz ČNB se nepodařilo obnovit – používám uložený kurz z cache."
              : "Nepodařilo se načíst kurz ČNB – zobrazeno v USD.",
            "error"
          );
        } else {
          const badge = formatFxRateBadge(fxState.currency, fxState.rates);
          notify(
            badge ? `Kurz ČNB aktualizován (${badge.shortLabel}).` : "Kurz ČNB aktualizován.",
            "success"
          );
        }
      }
    } catch (err) {
      if (gen === fxSyncGeneration) {
        fxError = err instanceof Error ? err.message : "Kurz ČNB se nepodařilo načíst.";
        if (!silent) {
          notify(
            fxState.rates
              ? "Kurz ČNB se nepodařilo obnovit – používám uložený kurz z cache."
              : "Nepodařilo se načíst kurz ČNB – zobrazeno v USD.",
            "error"
          );
        }
      }
    } finally {
      localFxWriteDepth = Math.max(0, localFxWriteDepth - 1);
      if (gen === fxSyncGeneration) {
        fxSyncInFlight = false;
        fxLoading = false;
      }
      render();
    }
  }

  async function handleSelectCurrency(rawCurrency) {
    const target = normalizeCurrency(rawCurrency);
    if (target === fxState.currency) {
      if (target !== SUPPORTED_CURRENCIES.USD && !fxState.rates && !fxSyncInFlight) {
        await syncFxRates({ force: false, silent: true });
      }
      return;
    }

    fxError = null;
    fxState = { ...fxState, currency: target };

    if (target === SUPPORTED_CURRENCIES.USD) {
      fxSyncGeneration += 1;
      fxSyncInFlight = false;
      fxLoading = false;
      render();
      localFxWriteDepth += 1;
      try {
        fxState = await setDisplayCurrency(target);
      } finally {
        localFxWriteDepth = Math.max(0, localFxWriteDepth - 1);
      }
      render();
      return;
    }

    if (!fxState.rates) {
      fxLoading = true;
    }
    render();

    localFxWriteDepth += 1;
    try {
      fxState = await setDisplayCurrency(target);
    } finally {
      localFxWriteDepth = Math.max(0, localFxWriteDepth - 1);
    }

    if (fxState.currency !== SUPPORTED_CURRENCIES.USD) {
      await syncFxRates({ force: false, silent: true });
    } else {
      fxLoading = false;
      render();
    }
  }

  function render() {
    if (!overlayPrefSaving) {
      overlayUsageToggle.checked = Boolean(getState?.()?.showUsageInOverlay);
    }
    const effectiveSort = filterState.groupBy === "date" ? "date" : filterState.sortBy;
    const query = queryUsageStats(rawStats, { ...filterState, sortBy: effectiveSort });
    lastQuery = query;
    const fxProps = buildFxViewProps();
    syncFilterDropdowns(query);
    renderStatsKpis(kpiGrid, unpricedNotice, query, fxProps);
    renderStatsBreakdown(breakdownTitle, breakdownBody, query, fxProps);
    renderStatsRecent(recentCountBadge, recentBody, query, {
      showAllRecent,
      fx: fxProps,
      onToggleShowAll: () => {
        showAllRecent = !showAllRecent;
        render();
      }
    });
  }

  async function refresh() {
    const prevCurrency = fxState.currency;
    const prevValidFor = fxState.rates?.validFor ?? null;
    const prevFetchedAt = fxState.rates?.fetchedAt ?? null;
    const [nextStats, nextFxState] = await Promise.all([
      getUsageStats(),
      localFxWriteDepth === 0 ? getFxState() : Promise.resolve(fxState)
    ]);
    rawStats = nextStats;
    if (localFxWriteDepth === 0) {
      fxState = nextFxState;
      if (fxState.currency === SUPPORTED_CURRENCIES.USD) {
        fxError = null;
        fxLoading = false;
      } else if (
        fxState.rates &&
        (fxState.rates.validFor !== prevValidFor || fxState.rates.fetchedAt !== prevFetchedAt)
      ) {
        fxError = null;
      }
    }
    render();

    if (
      isStatsPanelVisible() &&
      localFxWriteDepth === 0 &&
      fxState.currency !== SUPPORTED_CURRENCIES.USD &&
      !fxSyncInFlight &&
      (!fxError || prevCurrency !== fxState.currency)
    ) {
      void syncFxRates({ force: false, silent: true });
    }
  }

  overlayUsageToggle.addEventListener("change", async () => {
    const prevChecked = Boolean(getState?.()?.showUsageInOverlay);
    const nextChecked = overlayUsageToggle.checked;
    if (typeof onToggleOverlayUsage !== "function") {
      overlayUsageToggle.checked = prevChecked;
      return;
    }
    overlayPrefSaving = true;
    overlayUsageToggle.disabled = true;
    try {
      const result = await onToggleOverlayUsage(nextChecked);
      if (result === false) {
        overlayUsageToggle.checked = prevChecked;
      }
    } catch (err) {
      overlayUsageToggle.checked = prevChecked;
      notify?.(
        err instanceof Error ? err.message : "Nepodařilo se uložit nastavení.",
        "error"
      );
    } finally {
      overlayPrefSaving = false;
      overlayUsageToggle.disabled = false;
      const latestState = getState?.();
      if (latestState && typeof latestState.showUsageInOverlay === "boolean") {
        overlayUsageToggle.checked = latestState.showUsageInOverlay;
      }
    }
  });

  profileFilter.select.addEventListener("change", () => {
    filterState.profileId = profileFilter.select.value;
    showAllRecent = false;
    render();
  });
  modelFilter.select.addEventListener("change", () => {
    filterState.model = modelFilter.select.value;
    showAllRecent = false;
    render();
  });
  templateFilter.select.addEventListener("change", () => {
    filterState.templateId = templateFilter.select.value;
    showAllRecent = false;
    render();
  });
  providerFilter.select.addEventListener("change", () => {
    filterState.providerKind = providerFilter.select.value;
    showAllRecent = false;
    render();
  });
  groupSelect.select.addEventListener("change", () => {
    filterState.groupBy = groupSelect.select.value;
    render();
  });
  sortSelect.select.addEventListener("change", () => {
    filterState.sortBy = sortSelect.select.value;
    render();
  });

  btnResetFilters.addEventListener("click", () => {
    filterState.range = "30d";
    filterState.profileId = "";
    filterState.model = "";
    filterState.templateId = "";
    filterState.providerKind = "";
    showAllRecent = false;
    render();
  });

  btnExportCsv.addEventListener("click", () => {
    if (!lastQuery || lastQuery.rows.length === 0) return;
    const csv = exportUsageStatsCsv(lastQuery, {
      currency: fxState.currency,
      rates: fxState.rates
    });
    const filename = `pisario-statistiky-${toLocalDateKey(new Date())}.csv`;
    triggerFileDownload(csv, filename, "text/csv;charset=utf-8");
    notify(`Statistiky exportovány do ${filename}.`, "success");
  });

  btnExportJson.addEventListener("click", () => {
    if (!rawStats) return;
    const json = exportUsageStatsJson(rawStats);
    const filename = `pisario-statistiky-${toLocalDateKey(new Date())}.json`;
    triggerFileDownload(json, filename, "application/json;charset=utf-8");
    notify(`Statistiky exportovány do ${filename}.`, "success");
  });

  btnClear.addEventListener("click", async () => {
    if (
      !window.confirm(
        "Opravdu chceš trvale vynulovat lokální AI statistiky? Profily, šablony ani API klíče zůstanou nedotčeny."
      )
    ) {
      return;
    }
    rawStats = await clearUsageStats();
    showAllRecent = false;
    render();
    notify("Lokální AI statistiky byly vynulovány.", "info");
  });

  return { refresh, render };
}
