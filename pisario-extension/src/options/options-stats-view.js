/**
 * Čistá vykreslovací vrstva (DOM API bez innerHTML) pro záložku „AI Statistiky“.
 */
import { SUPPORTED_CURRENCIES } from "../core/defaults.js";
import { FX_CURRENCY_LIST, formatFxRateBadge, normalizeCurrency } from "../core/fx-rates.js";
import {
  formatDisplayCost,
  formatLatencyMs,
  formatTokenCount,
  formatUsdCost,
  getProviderKindLabel
} from "../core/usage-stats.js";

export const DEFAULT_RECENT_LIMIT = 15;

export function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== "") {
    node.textContent = text;
  }
  return node;
}

export function makeLabeledSelect(id, labelText, options = []) {
  const wrap = el("label", "field");
  wrap.appendChild(el("span", "", labelText));
  const select = document.createElement("select");
  select.id = id;
  for (const opt of options) {
    const option = document.createElement("option");
    option.value = opt.value;
    option.textContent = opt.label;
    select.appendChild(option);
  }
  wrap.appendChild(select);
  return { wrap, select };
}

export function populateSelectOptions(selectEl, items, allLabel, selectedValue) {
  selectEl.replaceChildren();
  const allOpt = document.createElement("option");
  allOpt.value = "";
  allOpt.textContent = allLabel;
  selectEl.appendChild(allOpt);

  let foundSelected = selectedValue === "";
  for (const item of items) {
    const opt = document.createElement("option");
    opt.value = item.value;
    opt.textContent = item.label;
    if (item.value === selectedValue) {
      opt.selected = true;
      foundSelected = true;
    }
    selectEl.appendChild(opt);
  }

  if (!foundSelected && selectedValue) {
    const fallbackOpt = document.createElement("option");
    fallbackOpt.value = selectedValue;
    fallbackOpt.textContent = selectedValue;
    fallbackOpt.selected = true;
    selectEl.appendChild(fallbackOpt);
  }
}

function providerBadgeClass(kind) {
  if (kind === "openrouter") return "badge stats-badge-openrouter";
  if (kind === "local") return "badge stats-badge-local";
  if (kind === "translator") return "badge stats-badge-translator";
  return "badge stats-badge-cloud";
}

function formatRecentTime(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) {
    return "–";
  }
  return dt.toLocaleString("cs-CZ", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function resolveFxContext(fx = {}) {
  const selectedCurrency = normalizeCurrency(fx?.currency);
  const rates = fx?.rates ?? null;
  const loading = Boolean(fx?.loading);
  const error = typeof fx?.error === "string" && fx.error.trim() ? fx.error.trim() : null;
  const hasActiveFx = selectedCurrency !== SUPPORTED_CURRENCIES.USD && Boolean(rates);
  const effectiveCurrency = hasActiveFx ? selectedCurrency : SUPPORTED_CURRENCIES.USD;
  return {
    selectedCurrency,
    rates,
    loading,
    error,
    hasActiveFx,
    costFmtOpts: {
      currency: effectiveCurrency,
      rates: hasActiveFx ? rates : null
    }
  };
}

function makeCurrencySwitcher(selectedCurrency, onSelectCurrency) {
  const group = el("div", "stats-currency-group");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Měna zobrazení nákladů");
  for (const code of FX_CURRENCY_LIST) {
    const active = code === selectedCurrency;
    const btn = el(
      "button",
      active ? "stats-currency-btn is-active" : "stats-currency-btn",
      code
    );
    btn.type = "button";
    btn.dataset.currency = code;
    btn.setAttribute("aria-pressed", String(active));
    if (typeof onSelectCurrency === "function") {
      btn.addEventListener("click", () => onSelectCurrency(code));
    }
    group.appendChild(btn);
  }
  return group;
}

function makeFxRefreshButton(loading, onRefreshFx) {
  const btn = el(
    "button",
    loading ? "stats-fx-refresh-btn is-loading" : "stats-fx-refresh-btn",
    "↻"
  );
  btn.type = "button";
  btn.id = "btn-stats-refresh-fx";
  btn.setAttribute("aria-label", "Obnovit kurz ČNB");
  btn.title = loading ? "Načítám kurz ČNB…" : "Obnovit kurz ČNB";
  btn.disabled = loading;
  if (typeof onRefreshFx === "function") {
    btn.addEventListener("click", () => onRefreshFx());
  }
  return btn;
}

function makeCostFxMeta({ summary, costKnown, fxCtx, onRefreshFx }) {
  const { selectedCurrency, rates, loading, error, hasActiveFx } = fxCtx;
  if (selectedCurrency === SUPPORTED_CURRENCIES.USD) {
    return null;
  }

  const meta = el("div", "stats-kpi-fx-meta");
  meta.id = "stats-kpi-fx-meta";

  if (hasActiveFx) {
    const textWrap = el("span", "stats-fx-meta-text");
    if (costKnown && summary.costUsd > 0) {
      textWrap.appendChild(document.createTextNode(`USD: ${formatUsdCost(summary.costUsd)} • `));
    }
    const badge = formatFxRateBadge(selectedCurrency, rates);
    if (badge) {
      const badgeLabel = error ? `${badge.shortLabel} (offline cache)` : badge.shortLabel;
      const badgeEl = el("span", "stats-fx-badge", badgeLabel);
      badgeEl.title = error ? `${badge.tooltip} (${error})` : badge.tooltip;
      textWrap.appendChild(badgeEl);
    }
    if (error) {
      meta.classList.add("is-stale");
    }
    meta.append(textWrap, makeFxRefreshButton(loading, onRefreshFx));
    return meta;
  }

  if (loading) {
    meta.classList.add("is-loading");
    meta.append(
      el("span", "stats-fx-meta-text", "Načítám kurz ČNB…"),
      makeFxRefreshButton(true, onRefreshFx)
    );
    return meta;
  }

  meta.classList.add("is-warning");
  const warnText = el("span", "stats-fx-meta-text", "Kurz ČNB nedostupný – zobrazeno v USD");
  if (error) {
    warnText.title = error;
  }
  meta.append(warnText, makeFxRefreshButton(false, onRefreshFx));
  return meta;
}

function makeKpiCard({ id, label, value, sub, accent = false, headerExtra = null, footerEl = null }) {
  const card = el("div", accent ? "stats-kpi-card is-accent" : "stats-kpi-card");
  card.id = id;
  if (headerExtra) {
    const head = el("div", "stats-kpi-head");
    head.append(el("span", "stats-kpi-label", label), headerExtra);
    card.appendChild(head);
  } else {
    card.appendChild(el("span", "stats-kpi-label", label));
  }
  card.append(
    el("strong", "stats-kpi-value", value),
    el("span", "stats-kpi-sub", sub)
  );
  if (footerEl) {
    card.appendChild(footerEl);
  }
  return card;
}

export function renderStatsKpis(kpiGrid, unpricedNotice, query, fx = {}) {
  const { summary } = query;
  const fxCtx = resolveFxContext(fx);
  const { costFmtOpts, selectedCurrency } = fxCtx;
  const costKnown = summary.costRequests > 0;
  const costValue =
    summary.requests === 0
      ? formatDisplayCost(0, costFmtOpts)
      : formatDisplayCost(summary.costUsd, { ...costFmtOpts, hasKnownCost: costKnown });

  let costSub = "Zatím bez zaznamenaných nákladů";
  if (summary.requests > 0) {
    if (!costKnown) {
      costSub = "Poskytovatel nevrací cenu v API";
    } else if (summary.costUsd === 0) {
      costSub = `Lokální / zdarma (${summary.costRequests} akcí)`;
    } else {
      const avgText = formatDisplayCost(summary.avgCostPerRequest, costFmtOpts);
      const per1kText = formatDisplayCost(summary.costPer1kRequests, costFmtOpts);
      costSub = `Průměr ${avgText} / akce • ${per1kText} / 1 000 akcí`;
    }
  }

  const currencySwitcher = makeCurrencySwitcher(selectedCurrency, fx?.onSelectCurrency);
  const fxMetaEl = makeCostFxMeta({
    summary,
    costKnown,
    fxCtx,
    onRefreshFx: fx?.onRefreshFx
  });

  const tokenParts = [
    `Vstup ${formatTokenCount(summary.promptTokens)}`,
    `Výstup ${formatTokenCount(summary.completionTokens)}`
  ];
  if (summary.reasoningTokens > 0) {
    tokenParts.push(`Reasoning ${formatTokenCount(summary.reasoningTokens)}`);
  }
  if (summary.cachedTokens > 0) {
    tokenParts.push(`Cache ${formatTokenCount(summary.cachedTokens)}`);
  }

  const actionParts = [];
  if (summary.fallbackRequests > 0) actionParts.push(`Fallback: ${summary.fallbackRequests}`);
  if (summary.failedRequests > 0) actionParts.push(`Chyby: ${summary.failedRequests}`);
  const actionSub =
    actionParts.length > 0
      ? actionParts.join(" • ")
      : summary.requests > 0
        ? "Vše dokončeno bez fallbacku a chyb"
        : "Počítají se korektury, překlady i testy";

  const latencySub =
    summary.requests > 0
      ? `Průměr z ${summary.requests} úspěšných akcí`
      : "Měřeno od odeslání po dokončení";

  kpiGrid.replaceChildren(
    makeKpiCard({
      id: "stats-kpi-cost",
      label: "Celkové náklady (API)",
      value: costValue,
      sub: costSub,
      accent: true,
      headerExtra: currencySwitcher,
      footerEl: fxMetaEl
    }),
    makeKpiCard({
      id: "stats-kpi-tokens",
      label: "Celkem tokenů",
      value: formatTokenCount(summary.totalTokens),
      sub: tokenParts.join(" • ")
    }),
    makeKpiCard({
      id: "stats-kpi-requests",
      label: "Úspěšné AI akce",
      value: formatTokenCount(summary.requests),
      sub: actionSub
    }),
    makeKpiCard({
      id: "stats-kpi-latency",
      label: "Průměrná odezva",
      value: formatLatencyMs(summary.avgLatencyMs),
      sub: latencySub
    })
  );

  if (summary.unpricedRequests > 0) {
    const zeroCostText = formatDisplayCost(0, costFmtOpts);
    unpricedNotice.hidden = false;
    unpricedNotice.textContent = `U ${summary.unpricedRequests} akcí poskytovatel nevrátil pole usage.cost – jejich tokeny jsou započítány, ale finanční součet zahrnuje pouze akce s cenou z API (OpenRouter) a lokální servery (${zeroCostText}).`;
  } else {
    unpricedNotice.hidden = true;
    unpricedNotice.textContent = "";
  }
}

export function renderStatsBreakdown(breakdownTitle, breakdownBody, query, fx = {}) {
  const { hasActiveFx, costFmtOpts } = resolveFxContext(fx);
  const groupLabels = {
    model: ["Rozpad spotřeby podle modelu", "Model"],
    profile: ["Rozpad spotřeby podle AI profilu", "AI profil"],
    template: ["Rozpad spotřeby podle šablony akce", "Šablona akce"],
    date: ["Rozpad spotřeby po dnech", "Datum"]
  };
  const [headingText, firstColLabel] = groupLabels[query.filters.groupBy] ?? groupLabels.model;
  breakdownTitle.textContent = headingText;

  if (query.rows.length === 0) {
    const empty = el("div", "stats-empty");
    empty.append(
      el(
        "strong",
        "",
        query.hasAnyData
          ? "Pro zvolený filtr nejsou k dispozici žádná data."
          : "Zatím nejsou zaznamenány žádné AI akce."
      ),
      el(
        "span",
        "",
        query.hasAnyData
          ? "Zkus rozšířit časové období nebo klikni na „Zrušit filtry“."
          : "Statistiky se ukládají automaticky při každé korektuře, překladu i testu spojení."
      )
    );
    breakdownBody.replaceChildren(empty);
    return;
  }

  const wrap = el("div", "stats-table-wrap");
  const table = el("table", "stats-table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const col of [
    { label: firstColLabel, num: false },
    { label: "Akce", num: true },
    { label: "Tokeny (vstup / výstup)", num: true },
    { label: "Náklady", num: true },
    { label: "Prům. odezva", num: true }
  ]) {
    headRow.appendChild(el("th", col.num ? "is-num" : "", col.label));
  }
  thead.appendChild(headRow);

  const tbody = document.createElement("tbody");
  for (const row of query.rows) {
    const tr = document.createElement("tr");

    const entityTd = document.createElement("td");
    const entityBox = el("div", "stats-entity-cell");
    const topLine = el("div", "stats-entity-top");
    topLine.appendChild(el("span", "stats-entity-title", row.label));
    if (row.providerKind) {
      topLine.appendChild(
        el("span", providerBadgeClass(row.providerKind), getProviderKindLabel(row.providerKind))
      );
    }
    entityBox.appendChild(topLine);
    if (row.sublabel) {
      entityBox.appendChild(el("span", "stats-entity-sub", row.sublabel));
    }
    const track = el("div", "stats-share-track");
    track.setAttribute("aria-hidden", "true");
    const fill = el("div", "stats-share-fill");
    fill.style.width = `${Math.max(row.sharePct > 0 ? 3 : 0, row.sharePct)}%`;
    track.appendChild(fill);
    entityBox.appendChild(track);
    entityTd.appendChild(entityBox);

    const reqTd = el("td", "is-num");
    reqTd.appendChild(el("span", "stats-cell-main", formatTokenCount(row.requests)));
    const reqNotes = [];
    if (row.fallbackRequests > 0) reqNotes.push(`fallback ${row.fallbackRequests}`);
    if (row.failedRequests > 0) reqNotes.push(`chyby ${row.failedRequests}`);
    if (reqNotes.length > 0) {
      reqTd.appendChild(el("span", "stats-cell-sub", reqNotes.join(" • ")));
    }

    const tokTd = el("td", "is-num");
    tokTd.appendChild(el("span", "stats-cell-main", formatTokenCount(row.totalTokens)));
    const tokDetail = `${formatTokenCount(row.promptTokens)} / ${formatTokenCount(row.completionTokens)}`;
    const extraDetail =
      row.reasoningTokens > 0
        ? `${tokDetail} (R ${formatTokenCount(row.reasoningTokens)})`
        : tokDetail;
    tokTd.appendChild(el("span", "stats-cell-sub", extraDetail));

    const costTd = el("td", "is-num");
    const hasKnownRowCost = row.costRequests > 0;
    const costMainEl = el(
      "span",
      "stats-cell-main",
      formatDisplayCost(row.costUsd, { ...costFmtOpts, hasKnownCost: hasKnownRowCost })
    );
    const usdRowText = hasKnownRowCost ? formatUsdCost(row.costUsd) : null;
    if (hasActiveFx && hasKnownRowCost) {
      costMainEl.title = `Původní cena z API: ${usdRowText}`;
    }
    costTd.appendChild(costMainEl);
    let costNote = `${row.sharePct.toFixed(1).replace(".", ",")} % podíl`;
    if (!hasKnownRowCost && row.requests > 0) {
      costNote = "bez ceny v API";
    } else if (row.unpricedRequests > 0) {
      costNote = `${row.unpricedRequests} bez ceny`;
    }
    if (hasActiveFx && hasKnownRowCost && row.costUsd > 0) {
      costNote = `${usdRowText} • ${costNote}`;
    }
    costTd.appendChild(el("span", "stats-cell-sub", costNote));

    const latTd = el("td", "is-num");
    latTd.appendChild(el("span", "stats-cell-main", formatLatencyMs(row.avgLatencyMs)));

    tr.append(entityTd, reqTd, tokTd, costTd, latTd);
    tbody.appendChild(tr);
  }

  table.append(thead, tbody);
  wrap.appendChild(table);
  breakdownBody.replaceChildren(wrap);
}

export function renderStatsRecent(
  recentCountBadge,
  recentBody,
  query,
  { showAllRecent, onToggleShowAll, fx = {} }
) {
  const { hasActiveFx, costFmtOpts } = resolveFxContext(fx);
  const list = query.recent ?? [];
  recentCountBadge.textContent = `${list.length} záznamů`;

  if (list.length === 0) {
    const empty = el("div", "stats-empty");
    empty.appendChild(
      el("span", "", "V tomto filtru zatím nejsou žádné jednotlivé záznamy posledních akcí.")
    );
    recentBody.replaceChildren(empty);
    return;
  }

  const visibleCount = showAllRecent ? list.length : Math.min(list.length, DEFAULT_RECENT_LIMIT);
  const visible = list.slice(0, visibleCount);

  const wrap = el("div", "stats-table-wrap");
  const table = el("table", "stats-table");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const col of [
    { label: "Čas", num: false },
    { label: "Profil & Model", num: false },
    { label: "Šablona", num: false },
    { label: "Tokeny", num: true },
    { label: "Náklady", num: true },
    { label: "Odezva", num: true },
    { label: "Stav", num: false }
  ]) {
    headRow.appendChild(el("th", col.num ? "is-num" : "", col.label));
  }
  thead.appendChild(headRow);

  const tbody = document.createElement("tbody");
  for (const item of visible) {
    const tr = document.createElement("tr");
    const timeTd = el("td", "", formatRecentTime(item.timestamp));

    const modelTd = document.createElement("td");
    modelTd.append(
      el("span", "stats-cell-main", item.model),
      el("span", "stats-cell-sub", item.profileName)
    );

    const tplTd = el("td", "", item.templateTitle);

    const tokTd = el("td", "is-num");
    if (item.hasUsage) {
      tokTd.append(
        el("span", "stats-cell-main", formatTokenCount(item.totalTokens)),
        el(
          "span",
          "stats-cell-sub",
          `${formatTokenCount(item.promptTokens)} / ${formatTokenCount(item.completionTokens)}`
        )
      );
    } else {
      tokTd.textContent = "–";
    }

    const costTd = el("td", "is-num");
    if (item.status === "error") {
      costTd.textContent = "–";
    } else {
      const hasItemCost = item.costUsd !== null;
      const displayCost = formatDisplayCost(item.costUsd, {
        ...costFmtOpts,
        hasKnownCost: hasItemCost
      });
      if (hasActiveFx && hasItemCost && item.costUsd > 0) {
        const usdText = formatUsdCost(item.costUsd);
        const mainEl = el("span", "stats-cell-main", displayCost);
        mainEl.title = `Původní cena z API: ${usdText}`;
        costTd.append(mainEl, el("span", "stats-cell-sub", usdText));
      } else {
        costTd.textContent = displayCost;
      }
    }

    const latTd = el("td", "is-num", formatLatencyMs(item.latencyMs));

    const statusTd = document.createElement("td");
    if (item.status === "error") {
      statusTd.appendChild(el("span", "badge stats-badge-error", "Chyba"));
    } else if (item.usedFallback) {
      statusTd.appendChild(el("span", "badge stats-badge-warn", "Fallback"));
    } else {
      statusTd.appendChild(el("span", "badge stats-badge-local", "OK"));
    }

    tr.append(timeTd, modelTd, tplTd, tokTd, costTd, latTd, statusTd);
    tbody.appendChild(tr);
  }

  table.append(thead, tbody);
  wrap.appendChild(table);

  const nodes = [wrap];
  if (list.length > DEFAULT_RECENT_LIMIT) {
    const foot = el("div", "stats-recent-foot");
    foot.appendChild(
      el("span", "muted", `Zobrazeno ${visible.length} z ${list.length} posledních akcí.`)
    );
    const toggleBtn = el(
      "button",
      "btn btn-secondary btn-sm",
      showAllRecent ? `Zobrazit jen ${DEFAULT_RECENT_LIMIT}` : `Zobrazit všech ${list.length}`
    );
    toggleBtn.type = "button";
    toggleBtn.addEventListener("click", onToggleShowAll);
    foot.appendChild(toggleBtn);
    nodes.push(foot);
  }

  recentBody.replaceChildren(...nodes);
}
