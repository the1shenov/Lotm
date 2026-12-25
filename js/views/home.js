import { bankKinds } from '../domain/mbank-review.js';
import {
  addDaysLocal,
  formatHumanDateRU,
  getMonthRangeLabel,
  getTodayLocalYMD,
  parseAmountToTyiyn,
  safeSum,
  shiftMonth,
} from '../domain/finance.js';
import {
  computeAllAccountBalances,
} from '../domain/accounts.js';
import {
  filterTransactions,
  groupTransactionsByDay,
} from '../domain/transactions.js';
import { createStatementInput } from './settings.js';
import { computeAnalytics } from '../domain/analytics.js';
import { renderBalanceSparkline } from '../ui/charts.js';
import {
  animateMoneyValue,
  clearNode,
  el,
  haptic,
  icon,
} from '../ui/components.js';
import {
  actions,
  app,
  fmt,
  openMonthYearPicker,
  setActiveTab,
  switchDemoMode,
  updateSettings,
  views,
} from '../ui/store.js';

const HISTORY_PAGE_SIZE = 60;
let historyVisibleLimit = HISTORY_PAGE_SIZE;
let historyDebounceTimer = null;

function scheduleHistoryRender(container, { resetPagination = true } = {}) {
  if (historyDebounceTimer) {
    clearTimeout(historyDebounceTimer);
  }
  historyDebounceTimer = setTimeout(() => {
    historyDebounceTimer = null;
    if (resetPagination) historyVisibleLimit = HISTORY_PAGE_SIZE;
    renderTransactionHistory(container);
  }, 180);
}

let showHistory = false;
let selectedId = null;

function selectMonth(ym) {
  app.selectedYM = ym;
  app.analyticsPeriod.ym = ym;
  app.homeFilters.periodPreset = 'selected_month';
  renderHomeView();
}

function monthPicker() {
  return el('div', { className: 'month-switcher' },
    el('button', {
      className: 'month-nav-btn', 'aria-label': 'Предыдущий месяц',
      onClick: () => selectMonth(shiftMonth(app.selectedYM, -1)),
    }, icon('chevronLeft', 17)),
    el('button', {
      className: 'month-label-btn', text: getMonthRangeLabel(app.selectedYM),
      onClick: () => openMonthYearPicker(app.selectedYM, selectMonth),
    }),
    el('button', {
      className: 'month-nav-btn', 'aria-label': 'Следующий месяц',
      onClick: () => selectMonth(shiftMonth(app.selectedYM, 1)),
    }, icon('chevronRight', 17)),
  );
}

function homeHeader() {
  return el('header', { className: 'ledger-header' },
    el('h1', {}, el('img', { src: './icons/ledger-v2-favicon.svg', alt: '', width: 32, height: 32 }), 'Ledger'),
    app.demoActive && el('button', {
      className: 'demo-exit', text: 'Демо-данные', 'aria-label': 'Выключить демонстрационный режим',
      disabled: app.modeTransitioning, onClick: () => switchDemoMode(false),
    }),
  );
}

function accountSelector(accounts) {
  const strip = el('div', { className: 'ledger-accounts', role: 'group', 'aria-label': 'Выбор счёта' });
  for (const acc of [{ id: null, name: 'Все счета', icon: 'wallet' }, ...accounts]) {
    strip.append(el('button', {
      'aria-pressed': String(selectedId === acc.id), title: acc.name,
      onClick: () => {
        selectedId = acc.id;
        app.homeFilters.accountId = 'all';
        showHistory = false;
        renderHomeView();
      },
    }, icon(acc.icon, 15), el('span', { text: acc.name })));
  }
  return strip;
}

function balancePanel(accounts, selected, balance, animate) {
  const { settings } = app.state;
  const amount = el('strong');
  const number = v => fmt(v, { symbol: '' });
  amount.style.setProperty('--amount-size', (97 / number(balance).length) + 'vw');
  if (animate && !settings.hideAmounts && app.lastRenderedTotalBalance !== null) {
    animateMoneyValue(amount, app.lastRenderedTotalBalance, balance, number, settings.animations);
  } else {
    amount.textContent = number(balance);
  }
  app.lastRenderedTotalBalance = balance;

  const input = createStatementInput();
  const more = el('div', { className: 'ledger-more', hidden: true },
    el('button', { text: settings.userName || 'Профиль', onClick: () => actions.openProfileQuickSheet() }),
    selected && el('button', { text: 'Детали счёта', onClick: () => actions.openAccountDetailSheet(selected.id) }),
    el('button', { className: 'account-pill-card', text: 'Новый счёт', onClick: () => actions.openAccountEditorSheet(null) }),
    el('button', { text: 'Управление счетами', onClick: () => setActiveTab('settings') }),
    el('button', { text: 'Бюджет', onClick: () => setActiveTab('planning') }),
  );
  const action = (name, label, onClick) => el('button', { onClick }, el('span', {}, icon(name, 22)), label);
  const expand = action('dots', 'Ещё', () => {
    more.hidden = !more.hidden;
    expand.setAttribute('aria-expanded', String(!more.hidden));
  });
  expand.setAttribute('aria-expanded', 'false');
  return el('section', { className: 'ledger-balance' },
    accountSelector(accounts),
    el('div', { className: 'ledger-total' },
      el('div', {},
        el('div', { className: 'ledger-caption', text: selected ? 'Остаток на счёте' : 'Сейчас на счетах' }),
        el('div', { className: 'money ledger-value' }, amount, el('small', { text: settings.currencySymbol || 'сом' })),
      ),
      el('button', {
        'aria-label': settings.hideAmounts ? 'Показать суммы' : 'Скрыть суммы',
        onClick: () => {
          haptic(8, settings.animations);
          updateSettings({ hideAmounts: !settings.hideAmounts });
        },
      }, icon(settings.hideAmounts ? 'eyeOff' : 'eye', 22)),
    ),
    el('div', { className: 'ledger-actions' },
      action('swap', 'Перевод', () => actions.openTransactionSheet({ defaultType: 'transfer' })),
      action('download', 'Импорт', () => input.click()), expand,
    ), input, more,
  );
}

function monthlyTotals({ totalIncome, totalExpense, netCashFlow }) {
  const metric = (label, value) => {
    const text = fmt(value, {
      symbol: '', showSign: true, decimalMode: app.state.settings.decimalMode === 'hide' ? 'hide' : 'auto',
    });
    // On narrow screens wrap only between groups of thousands.
    const amount = el('strong', { className: 'money', text: text.replaceAll('\u00a0', ' ') });
    amount.style.setProperty('--amount-size', (36 / text.length) + 'vw');
    return el('div', {}, label, amount);
  };
  return el('div', { className: 'ledger-metrics' },
    metric('Доходы', totalIncome), metric('Расходы', -totalExpense), metric('Разница', netCashFlow),
  );
}

export function renderHomeView({ animateBalance = false } = {}) {
  const container = views.home;
  clearTimeout(historyDebounceTimer);
  clearNode(container);
  historyVisibleLimit = showHistory ? HISTORY_PAGE_SIZE : 3;
  const state = app.state;
  const todayYMD = getTodayLocalYMD();
  const accounts = state.accounts.filter(a => !a.archived);
  const selected = accounts.find(a => a.id === selectedId);
  if (!selected) selectedId = null;
  const balances = computeAllAccountBalances(state.accounts, state.transactions);
  const balance = selected ? balances.get(selected.id) : safeSum(accounts.map(a => balances.get(a.id) ?? 0));
  // Keep both sides of transfers visible. Analytics already excludes transfers from income and expenses.
  const scope = selected ? {
    ...state, accounts: [selected],
    transactions: state.transactions.filter(tx => tx.accountId === selectedId || tx.toAccountId === selectedId),
  } : state;
  const month = computeAnalytics(scope, { mode: 'month', ym: app.selectedYM, includeHeatmap: false }, todayYMD);
  const panel = el('section', { className: 'ledger-month' },
    el('div', { className: 'section-header' }, el('h2', {}, 'За месяц'), monthPicker()),
    monthlyTotals(month.kpis),
    month.kpis.refundCount ? el('small', { className: 'text-muted',
      text: `В разнице учтены возвраты · ${fmt(month.kpis.totalRefunds)}` }) : null,
    el('div', { className: 'section-header ledger-history' },
      el('h2', {}, 'Операции'),
      el('button', {
        text: showHistory ? 'Свернуть' : 'Все →', 'aria-expanded': String(showHistory),
        onClick: () => { showHistory = !showHistory; renderHomeView(); },
      }),
    ),
  );
  const historyListSlot = el('div', { className: 'tx-groups' });
  if (showHistory) appendFilters(panel, historyListSlot, state, todayYMD);
  renderTransactionHistory(historyListSlot);
  panel.append(historyListSlot);
  container.append(homeHeader(), balancePanel(accounts, selected, balance, animateBalance), panel);
  const current = container.querySelector('.ledger-accounts [aria-pressed="true"]');
  current.parentElement.scrollLeft = Math.max(0, current.offsetLeft + current.offsetWidth - current.parentElement.clientWidth);
  if (!state.settings.hideAmounts) {
    const chart = el('div', { className: 'sparkline-wrap' });
    renderBalanceSparkline(chart, month.series.cumulativeBalanceSeries);
    container.append(el('section', { className: 'card ledger-chart' },
      el('h2', { className: 'section-title', text: 'Остаток по дням · ' + getMonthRangeLabel(app.selectedYM) }), chart));
  }
}

function appendFilters(panel, historyListSlot, state, todayYMD) {
  const filterPanelSlot = el('div');

  const searchInput = el('input', {
    type: 'search',
    className: 'field-input',
    placeholder: 'Поиск по комментарию, категории, счёту...',
    value: app.homeFilters.query,
    onInput: (e) => {
      app.homeFilters.query = e.target.value;
      scheduleHistoryRender(historyListSlot);
    },
  });

  const hasActiveFilter = () => (
    app.homeFilters.type !== 'all' ||
    app.homeFilters.categoryId !== 'all' ||
    app.homeFilters.accountId !== 'all' ||
    app.homeFilters.periodPreset !== 'selected_month' ||
    app.homeFilters.minAmountRaw.trim() !== '' ||
    app.homeFilters.maxAmountRaw.trim() !== ''
  );

  const filterToggleBtn = el(
    'button',
    {
      type: 'button',
      className: `filter-toggle-btn ${app.filtersExpanded || hasActiveFilter() ? 'is-active' : ''}`,
      'aria-label': 'Фильтры операций',
      onClick: () => {
        app.filtersExpanded = !app.filtersExpanded;
        filterToggleBtn.classList.toggle('is-active', app.filtersExpanded || hasActiveFilter());
        renderFiltersPanel();
      },
    },
    icon('filter', 19),
  );

  function renderFiltersPanel() {
    clearNode(filterPanelSlot);
    if (!app.filtersExpanded) return;

    const refreshNow = () => {
      historyVisibleLimit = HISTORY_PAGE_SIZE;
      renderTransactionHistory(historyListSlot);
    };

    const typeSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          app.homeFilters.type = e.target.value;
          refreshNow();
        },
      },
      el('option', { value: 'all', text: 'Все типы', selected: app.homeFilters.type === 'all' }),
      el('option', { value: 'expense', text: 'Расходы', selected: app.homeFilters.type === 'expense' }),
      el('option', { value: 'refund', text: 'Возвраты', selected: app.homeFilters.type === 'refund' }),
      el('option', { value: 'income', text: 'Доходы', selected: app.homeFilters.type === 'income' }),
      el('option', { value: 'transfer', text: 'Переводы', selected: app.homeFilters.type === 'transfer' }),
    );

    const catSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          app.homeFilters.categoryId = e.target.value;
          refreshNow();
        },
      },
      el('option', { value: 'all', text: 'Все категории', selected: app.homeFilters.categoryId === 'all' }),
      ...state.categories.map((c) =>
        el('option', {
          value: c.id,
          text: `${c.name} (${c.type === 'income' ? 'дох.' : 'расх.'})`,
          selected: app.homeFilters.categoryId === c.id,
        }),
      ),
    );

    const accSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          app.homeFilters.accountId = e.target.value;
          refreshNow();
        },
      },
      el('option', { value: 'all', text: 'Все счета', selected: app.homeFilters.accountId === 'all' }),
      ...state.accounts.map((a) =>
        el('option', {
          value: a.id,
          text: a.archived ? `${a.name} (архив)` : a.name,
          selected: app.homeFilters.accountId === a.id,
        }),
      ),
    );

    const periodSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          app.homeFilters.periodPreset = e.target.value;
          renderFiltersPanel();
          refreshNow();
        },
      },
      el('option', { value: 'selected_month', text: `Месяц: ${getMonthRangeLabel(app.selectedYM)}`, selected: app.homeFilters.periodPreset === 'selected_month' }),
      el('option', { value: '7d', text: 'Последние 7 дней', selected: app.homeFilters.periodPreset === '7d' }),
      el('option', { value: '30d', text: 'Последние 30 дней', selected: app.homeFilters.periodPreset === '30d' }),
      el('option', { value: 'all', text: 'За всё время', selected: app.homeFilters.periodPreset === 'all' }),
      el('option', { value: 'custom', text: 'Произвольный диапазон', selected: app.homeFilters.periodPreset === 'custom' }),
    );

    const customDateRow = app.homeFilters.periodPreset === 'custom'
      ? el(
          'div',
          { className: 'filter-grid-2' },
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label', text: 'С даты' }),
            el('input', {
              type: 'date',
              className: 'field-input',
              value: app.homeFilters.startDate || `${app.selectedYM}-01`,
              onChange: (e) => {
                app.homeFilters.startDate = e.target.value;
                refreshNow();
              },
            }),
          ),
          el(
            'div',
            { className: 'field-group' },
            el('label', { className: 'field-label', text: 'По дату' }),
            el('input', {
              type: 'date',
              className: 'field-input',
              value: app.homeFilters.endDate || todayYMD,
              onChange: (e) => {
                app.homeFilters.endDate = e.target.value;
                refreshNow();
              },
            }),
          ),
        )
      : null;

    const minInp = el('input', {
      type: 'text',
      inputmode: 'decimal',
      className: 'field-input money',
      placeholder: 'Сумма от',
      value: app.homeFilters.minAmountRaw,
      onInput: (e) => {
        app.homeFilters.minAmountRaw = e.target.value;
        scheduleHistoryRender(historyListSlot);
      },
    });
    const maxInp = el('input', {
      type: 'text',
      inputmode: 'decimal',
      className: 'field-input money',
      placeholder: 'Сумма до',
      value: app.homeFilters.maxAmountRaw,
      onInput: (e) => {
        app.homeFilters.maxAmountRaw = e.target.value;
        scheduleHistoryRender(historyListSlot);
      },
    });

    filterPanelSlot.appendChild(
      el(
        'div',
        { className: 'filter-panel' },
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Тип' }), typeSel),
          !selectedId && el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Счёт' }), accSel),
        ),
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Категория' }), catSel),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Период' }), periodSel),
        ),
        customDateRow,
        el('div', { className: 'filter-grid-2' }, minInp, maxInp),
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Сбросить фильтры',
          onClick: () => {
            app.homeFilters = {
              query: '',
              type: 'all',
              categoryId: 'all',
              accountId: 'all',
              periodPreset: 'selected_month',
              startDate: '',
              endDate: '',
              minAmountRaw: '',
              maxAmountRaw: '',
            };
            searchInput.value = '';
            filterToggleBtn.classList.toggle('is-active', app.filtersExpanded);
            renderFiltersPanel();
            refreshNow();
          },
        }),
      ),
    );
  }

  renderFiltersPanel();
  panel.append(el('div', { className: 'search-bar-row' },
    el('div', { className: 'search-input-wrap' }, el('span', { className: 'search-icon' }, icon('search', 16)), searchInput),
    filterToggleBtn,
  ), filterPanelSlot);
}

function resolveHomeDateFilterRange(todayYMD) {
  const p = showHistory ? app.homeFilters.periodPreset : 'selected_month';
  if (p === 'selected_month') {
    return { startDate: `${app.selectedYM}-01`, endDate: `${app.selectedYM}-31` };
  }
  if (p === '7d') {
    return { startDate: addDaysLocal(todayYMD, -6), endDate: todayYMD };
  }
  if (p === '30d') {
    return { startDate: addDaysLocal(todayYMD, -29), endDate: todayYMD };
  }
  if (p === 'custom') {
    return { startDate: app.homeFilters.startDate || '', endDate: app.homeFilters.endDate || '' };
  }
  return { startDate: '', endDate: '' };
}

export function renderTransactionHistory(container) {
  clearNode(container);
  const state = app.state;
  const todayYMD = getTodayLocalYMD();
  const { startDate, endDate } = resolveHomeDateFilterRange(todayYMD);

  let minAmount = null;
  let maxAmount = null;
  try {
    if (showHistory && app.homeFilters.minAmountRaw.trim()) {
      minAmount = parseAmountToTyiyn(app.homeFilters.minAmountRaw, { allowZero: true });
    }
  } catch { /* ignore incomplete input while typing */ }
  try {
    if (showHistory && app.homeFilters.maxAmountRaw.trim()) {
      maxAmount = parseAmountToTyiyn(app.homeFilters.maxAmountRaw, { allowZero: true });
    }
  } catch { /* ignore incomplete input while typing */ }

  const filters = showHistory ? app.homeFilters : {};
  const filtered = filterTransactions(state.transactions, state.categories, state.accounts, {
    query: filters.query,
    type: filters.type,
    categoryId: filters.categoryId,
    accountId: selectedId || filters.accountId,
    startDate,
    endDate,
    minAmount,
    maxAmount,
  });

  if (filtered.length === 0) {
    const noOpsAtAll = state.transactions.length === 0;
    container.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        icon('wallet', 28, 'text-accent'),
        el('h3', { className: 'empty-title', text: noOpsAtAll ? 'История операций пока пуста' : 'Ничего не найдено' }),
        el('p', {
          className: 'empty-desc',
          text: noOpsAtAll
            ? 'Нажмите «+» внизу экрана, чтобы записать первый расход, доход или перевод.'
            : 'Попробуйте изменить параметры поиска или выбрать другой период.',
        }),
        noOpsAtAll
          ? el('button', {
              type: 'button',
              className: 'btn-secondary',
              text: 'Добавить операцию',
              onClick: () => actions.openTransactionSheet({ defaultType: 'expense' }),
            })
          : null,
      ),
    );
    return;
  }

  const catMap = new Map(state.categories.map((c) => [c.id, c]));
  const accMap = new Map(state.accounts.map((a) => [a.id, a]));
  const groups = groupTransactionsByDay(filtered, todayYMD);

  const frag = document.createDocumentFragment();
  let renderedCount = 0;

  for (const group of groups) {
    if (renderedCount >= historyVisibleLimit) break;
    const remainingSlots = historyVisibleLimit - renderedCount;
    const visibleItems = group.items.slice(0, remainingSlots);

    const netText = group.dailyNetFlow === 0
      ? fmt(0)
      : fmt(group.dailyNetFlow, { showSign: true });
    const netClass = group.dailyNetFlow > 0 ? 'text-income' : group.dailyNetFlow < 0 ? 'text-expense' : 'text-muted';

    const card = el(
      'div',
      { className: 'tx-day-group' },
      el(
        'div',
        { className: 'tx-day-header' },
        el('span', { className: 'tx-day-title', text: ['Сегодня', 'Вчера'].includes(group.title)
          ? group.title + ', ' + formatHumanDateRU(group.date, { relative: false, short: true }) : group.title }),
        showHistory && el('span', { className: `tx-day-net money ${netClass}`, text: netText }),
      ),
    );

    for (const tx of visibleItems) {
      card.appendChild(renderTransactionRow(tx, catMap, accMap));
      renderedCount += 1;
    }

    frag.appendChild(card);
  }

  if (showHistory && renderedCount < filtered.length) {
    const left = filtered.length - renderedCount;
    const nextBatch = Math.min(HISTORY_PAGE_SIZE, left);
    frag.appendChild(
      el('button', {
        type: 'button',
        className: 'btn-secondary',
        text: `Показать ещё ${nextBatch} (осталось ${left})`,
        onClick: () => {
          historyVisibleLimit += HISTORY_PAGE_SIZE;
          renderTransactionHistory(container);
        },
      }),
    );
  }

  container.appendChild(frag);
}

export function renderTransactionRow(tx, catMap, accMap) {
  const isTransfer = tx.type === 'transfer';
  const cat = tx.categoryId ? catMap.get(tx.categoryId) : null;
  const srcAcc = accMap.get(tx.accountId);
  const dstAcc = tx.toAccountId ? accMap.get(tx.toAccountId) : null;

  const badgeColor = isTransfer ? '#A69BFF' : (cat?.color || '#94949F');
  const iconName = isTransfer ? 'swap' : (cat?.icon || 'dots');
  const titleText = isTransfer
    ? 'Перевод'
    : (cat?.name || 'Прочее');

  const subParts = [];
  if (tx.mbank && tx.mbank.kind !== 'payment') subParts.push(bankKinds[tx.mbank.kind]);
  if (isTransfer) subParts.push(`${srcAcc?.name || '?'} → ${dstAcc?.name || '?'}`);
  else if (srcAcc) subParts.push(srcAcc.name);
  if (showHistory && tx.comment) subParts.push(tx.comment);
  const subText = subParts.join(' · ') || 'Без комментария';

  const transferSign = !selectedId ? '↔ ' : tx.accountId === selectedId ? '−' : '+';
  const sign = isTransfer ? transferSign : tx.type === 'income' ? '+' : '−';
  const amountText = sign + fmt(tx.amount, { symbol: '' }).replaceAll('\u00a0', ' ');

  return el(
    'button',
    {
      type: 'button',
      className: 'tx-row',
      onClick: () => actions.openTransactionSheet({ editTxId: tx.id }),
    },
    el(
      'span',
      {
        className: 'tx-cat-icon',
        style: { backgroundColor: `${badgeColor}22`, color: badgeColor },
      },
      icon(iconName, 19),
    ),
    el(
      'div',
      { className: 'tx-meta' },
      el('div', { className: 'tx-title', text: titleText }),
      el('div', { className: 'tx-sub', text: subText }),
    ),
    el(
      'div',
      { className: 'tx-amount-col' },
      el('div', { className: 'tx-amount money', text: amountText }),
      showHistory && tx.time ? el('div', { className: 'tx-time tabular', text: tx.time }) : null,
    ),
  );
}
