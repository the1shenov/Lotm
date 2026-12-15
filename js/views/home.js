// Home View: hero balance, monthly KPIs, accounts strip (active + archived shortcut),
// quick actions, debounced search/filters, DocumentFragment rendering, and history pagination.
import {
  MONTH_NAMES_SHORT_RU,
  addDaysLocal,
  calcPercentChange,
  formatBasisPoints,
  formatHumanDateRU,
  getMonthRangeLabel,
  getTodayLocalYMD,
  parseAmountToTyiyn,
  safeAdd,
  safeSub,
  safeSum,
  shiftMonth,
} from '../finance.js';
import {
  computeAllAccountBalances,
} from '../accounts.js';
import {
  filterTransactions,
  groupTransactionsByDay,
} from '../transactions.js';
import { computeGoalStatus } from '../budget.js';
import { computeAnalytics } from '../analytics.js';
import { renderBalanceSparkline } from '../charts.js';
import {
  animateMoneyValue,
  clearNode,
  el,
  haptic,
  icon,
} from '../ui.js';
import {
  actions,
  app,
  fmt,
  getGreetingPrefix,
  openMonthYearPicker,
  setActiveTab,
  updateSettings,
  views,
} from '../store.js';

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

export function renderHomeView({ animateBalance = false } = {}) {
  const container = views.home;
  clearNode(container);
  historyVisibleLimit = HISTORY_PAGE_SIZE;

  const state = app.state;
  const todayYMD = getTodayLocalYMD();
  const activeAccounts = state.accounts.filter((a) => !a.archived);
  const archivedAccounts = state.accounts.filter((a) => a.archived);
  const accountBalances = computeAllAccountBalances(state.accounts, state.transactions);
  const totalBalance = safeSum(activeAccounts.map((a) => accountBalances.get(a.id) ?? 0));
  const savingsAccBalance = safeSum(
    activeAccounts.filter((a) => a.type === 'savings').map((a) => accountBalances.get(a.id) ?? 0),
  );

  const unlinkedGoalsTotal = safeSum(
    state.goals
      .filter((g) => !g.linkedAccountId)
      .map((g) => computeGoalStatus(g, state, todayYMD).savedAmount),
  );
  const displaySavings = safeAdd(savingsAccBalance, unlinkedGoalsTotal);

  // Skip unused heatmap computation on Home view for faster renders.
  const monthAnalytics = computeAnalytics(state, { mode: 'month', ym: app.selectedYM, includeHeatmap: false }, todayYMD);
  const { totalIncome, totalExpense, netCashFlow, savingsRateBps } = monthAnalytics.kpis;
  const prevNet = safeSub(netCashFlow, monthAnalytics.comparison.netCashFlowDelta);

  const userName = state.settings.userName;
  const greetingText = userName ? `${getGreetingPrefix()}, ${userName}` : getGreetingPrefix();
  const initials = userName ? userName.slice(0, 1).toUpperCase() : '';

  const topBar = el(
    'header',
    { className: 'top-bar' },
    el(
      'div',
      { className: 'greeting-wrap' },
      el('div', { className: 'greeting-date', text: formatHumanDateRU(todayYMD, { relative: false, includeWeekday: true }) }),
      el('h1', { className: 'greeting-title', text: greetingText }),
    ),
    el(
      'div',
      { className: 'top-actions' },
      el(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          'aria-label': state.settings.hideAmounts ? 'Показать суммы' : 'Скрыть суммы',
          onClick: () => {
            haptic(8, state.settings.animations);
            updateSettings({ hideAmounts: !state.settings.hideAmounts });
          },
        },
        icon(state.settings.hideAmounts ? 'eyeOff' : 'eye', 19),
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'avatar-btn',
          'aria-label': 'Профиль пользователя',
          onClick: () => actions.openProfileQuickSheet(),
        },
        initials ? initials : icon('user', 18),
      ),
    ),
  );

  const monthSwitcher = el(
    'div',
    { className: 'month-switcher' },
    el(
      'button',
      {
        type: 'button',
        className: 'month-nav-btn',
        'aria-label': 'Предыдущий месяц',
        onClick: () => {
          app.selectedYM = shiftMonth(app.selectedYM, -1);
          app.analyticsPeriod.ym = app.selectedYM;
          renderHomeView();
        },
      },
      icon('chevronLeft', 18),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'month-label-btn',
        onClick: () =>
          openMonthYearPicker(app.selectedYM, (pickedYM) => {
            app.selectedYM = pickedYM;
            app.analyticsPeriod.ym = pickedYM;
            renderHomeView();
          }),
      },
      icon('calendar', 16),
      el('span', { text: getMonthRangeLabel(app.selectedYM) }),
      icon('chevronDown', 15),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'month-nav-btn',
        'aria-label': 'Следующий месяц',
        onClick: () => {
          app.selectedYM = shiftMonth(app.selectedYM, 1);
          app.analyticsPeriod.ym = app.selectedYM;
          renderHomeView();
        },
      },
      icon('chevronRight', 18),
    ),
  );

  const heroBalanceEl = el('div', { className: 'hero-balance money' });
  if (animateBalance && app.lastRenderedTotalBalance !== null && !state.settings.hideAmounts) {
    animateMoneyValue(heroBalanceEl, app.lastRenderedTotalBalance, totalBalance, (v) => fmt(v), state.settings.animations);
  } else {
    heroBalanceEl.textContent = fmt(totalBalance);
  }
  app.lastRenderedTotalBalance = totalBalance;

  const prevMonthHasData = state.transactions.some(
    (tx) => tx.date >= monthAnalytics.prevBounds.startDate && tx.date <= monthAnalytics.prevBounds.endDate,
  );

  let deltaPill;
  if (!prevMonthHasData) {
    deltaPill = el('span', { className: 'delta-pill', text: 'Нет данных за прошлый месяц' });
  } else {
    const diff = monthAnalytics.comparison.netCashFlowDelta;
    const pct = prevNet !== 0 ? calcPercentChange(netCashFlow, prevNet) : null;
    const cls = diff > 0 ? 'is-positive' : diff < 0 ? 'is-negative' : '';
    const pctText = pct !== null ? ` (${formatBasisPoints(pct, { showSign: true })})` : '';
    deltaPill = el('span', {
      className: `delta-pill ${cls} money`,
      text: `${fmt(diff, { showSign: true })}${pctText} к прошл. мес.`,
    });
  }

  const sparklineBox = el('div', { className: 'sparkline-wrap' });
  renderBalanceSparkline(sparklineBox, monthAnalytics.series.cumulativeBalanceSeries);

  const heroCard = el(
    'section',
    { className: 'hero-card', 'aria-label': 'Общий финансовый обзор' },
    el(
      'div',
      { className: 'hero-top-row' },
      el(
        'div',
        { style: { minWidth: 0, flex: 1 } },
        el('div', { className: 'hero-kicker', text: 'Общий остаток на счетах' }),
        heroBalanceEl,
      ),
    ),
    sparklineBox,
    el(
      'div',
      { className: 'hero-period-row' },
      el(
        'div',
        { className: 'hero-flow-block' },
        el('span', { className: 'hero-flow-label', text: `Чистый поток (${MONTH_NAMES_SHORT_RU[Number(app.selectedYM.slice(5, 7)) - 1]})` }),
        el('span', {
          className: `hero-flow-value money ${netCashFlow > 0 ? 'text-income' : netCashFlow < 0 ? 'text-expense' : ''}`,
          text: fmt(netCashFlow, { showSign: true }),
        }),
      ),
      deltaPill,
    ),
  );

  const savingsRateText = totalIncome ? formatBasisPoints(savingsRateBps) : 'Нет данных';
  const metricsGrid = el(
    'section',
    { className: 'metrics-grid', 'aria-label': 'Показатели месяца' },
    el(
      'div',
      { className: 'metric-card' },
      el('div', { className: 'metric-label' }, icon('arrowDown', 14, 'text-income'), 'Доходы за месяц'),
      el('div', { className: 'metric-value money text-income', text: fmt(totalIncome) }),
      el('div', { className: 'metric-sub', text: monthAnalytics.kpis.incomeCount > 0 ? `${monthAnalytics.kpis.incomeCount} поступлений` : 'Нет поступлений' }),
    ),
    el(
      'div',
      { className: 'metric-card' },
      el('div', { className: 'metric-label' }, icon('arrowUp', 14, 'text-expense'), 'Расходы за месяц'),
      el('div', { className: 'metric-value money text-expense', text: fmt(totalExpense) }),
      el('div', { className: 'metric-sub', text: monthAnalytics.kpis.expenseCount > 0 ? `${monthAnalytics.kpis.expenseCount} списаний` : 'Нет списаний' }),
    ),
    el(
      'div',
      { className: 'metric-card' },
      el('div', { className: 'metric-label' }, icon('piggy', 14, 'text-accent'), 'Сумма накоплений'),
      el('div', { className: 'metric-value money text-accent', text: fmt(displaySavings) }),
      el('div', { className: 'metric-sub', text: savingsAccBalance > 0 ? 'Включено в общий остаток' : 'Накоп. счета и цели' }),
    ),
    el(
      'div',
      { className: 'metric-card' },
      el('div', { className: 'metric-label' }, icon('percent', 14), 'Сохранено доходов'),
      el('div', {
        className: `metric-value money ${savingsRateBps !== null && savingsRateBps > 0 ? 'text-income' : savingsRateBps !== null && savingsRateBps < 0 ? 'text-expense' : 'text-muted'}`,
        text: savingsRateText,
      }),
      el('div', { className: 'metric-sub', text: !totalIncome ? 'Появится после дохода' : 'Доля от доходов' }),
    ),
  );

  const accountsStrip = el('div', { className: 'accounts-strip' });
  for (const acc of activeAccounts) {
    const accBal = accountBalances.get(acc.id) ?? 0;
    accountsStrip.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'account-pill-card',
          onClick: () => actions.openAccountDetailSheet(acc.id),
        },
        el(
          'div',
          { className: 'account-pill-top' },
          el(
            'span',
            {
              className: 'icon-badge',
              style: { backgroundColor: `${acc.color}22`, color: acc.color },
            },
            icon(acc.icon, 16),
          ),
          el('span', { className: 'account-pill-name', text: acc.name }),
        ),
        el('div', { className: 'account-pill-bal money', text: fmt(accBal) }),
      ),
    );
  }
  accountsStrip.appendChild(
    el(
      'button',
      {
        type: 'button',
        className: 'account-pill-card',
        style: { borderStyle: 'dashed', justifyContent: 'center', alignItems: 'center', minWidth: '122px' },
        onClick: () => actions.openAccountEditorSheet(null),
      },
      icon('plus', 20, 'text-accent'),
      el('span', { className: 'account-pill-name', style: { color: 'var(--color-accent)' }, text: 'Новый счёт' }),
    ),
  );

  const quickActions = el(
    'section',
    { className: 'quick-actions', 'aria-label': 'Быстрые действия' },
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => actions.openTransactionSheet({ defaultType: 'expense' }),
      },
      el('span', { className: 'quick-action-icon', style: { backgroundColor: 'var(--color-expense-soft)', color: 'var(--color-expense)' } }, icon('arrowUp', 18)),
      el('span', { className: 'quick-action-label', text: 'Расход' }),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => actions.openTransactionSheet({ defaultType: 'income' }),
      },
      el('span', { className: 'quick-action-icon', style: { backgroundColor: 'var(--color-income-soft)', color: 'var(--color-income)' } }, icon('arrowDown', 18)),
      el('span', { className: 'quick-action-label', text: 'Доход' }),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => actions.openTransactionSheet({ defaultType: 'transfer' }),
      },
      el('span', { className: 'quick-action-icon', style: { backgroundColor: 'var(--color-accent-soft)', color: 'var(--color-accent)' } }, icon('swap', 18)),
      el('span', { className: 'quick-action-label', text: 'Перевод' }),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => setActiveTab('planning'),
      },
      el('span', { className: 'quick-action-icon', style: { backgroundColor: 'var(--color-warning-soft)', color: 'var(--color-warning)' } }, icon('target', 18)),
      el('span', { className: 'quick-action-label', text: 'Бюджет' }),
    ),
  );

  const historyListSlot = el('div', { className: 'tx-groups' });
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
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Счёт' }), accSel),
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
  renderTransactionHistory(historyListSlot);

  container.appendChild(topBar);
  container.appendChild(monthSwitcher);
  container.appendChild(heroCard);
  container.appendChild(metricsGrid);
  container.appendChild(
    el(
      'div',
      { className: 'stack-sm' },
      el(
        'div',
        { className: 'section-header' },
        el('h2', { className: 'section-title', text: 'Счета и кошельки' }),
        el('button', {
          type: 'button',
          className: 'text-action-btn',
          text: archivedAccounts.length ? `Управление · архив (${archivedAccounts.length})` : 'Управление',
          onClick: () => setActiveTab('settings'),
        }),
      ),
      accountsStrip,
    ),
  );
  container.appendChild(quickActions);
  container.appendChild(
    el(
      'section',
      { className: 'stack-sm', 'aria-label': 'История операций' },
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title', text: 'История операций' })),
      el(
        'div',
        { className: 'search-bar-row' },
        el('div', { className: 'search-input-wrap' }, el('span', { className: 'search-icon' }, icon('search', 16)), searchInput),
        filterToggleBtn,
      ),
      filterPanelSlot,
      historyListSlot,
    ),
  );
}

function resolveHomeDateFilterRange(todayYMD) {
  const p = app.homeFilters.periodPreset;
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
    if (app.homeFilters.minAmountRaw.trim()) {
      minAmount = parseAmountToTyiyn(app.homeFilters.minAmountRaw, { allowZero: true });
    }
  } catch { /* ignore incomplete input while typing */ }
  try {
    if (app.homeFilters.maxAmountRaw.trim()) {
      maxAmount = parseAmountToTyiyn(app.homeFilters.maxAmountRaw, { allowZero: true });
    }
  } catch { /* ignore incomplete input while typing */ }

  const filtered = filterTransactions(state.transactions, state.categories, state.accounts, {
    query: app.homeFilters.query,
    type: app.homeFilters.type,
    categoryId: app.homeFilters.categoryId,
    accountId: app.homeFilters.accountId,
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
        el('span', { className: 'tx-day-title', text: group.title }),
        el('span', { className: `tx-day-net money ${netClass}`, text: netText }),
      ),
    );

    for (const tx of visibleItems) {
      card.appendChild(renderTransactionRow(tx, catMap, accMap));
      renderedCount += 1;
    }

    frag.appendChild(card);
  }

  if (renderedCount < filtered.length) {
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
    ? `Перевод: ${srcAcc?.name || '?'} → ${dstAcc?.name || '?'}`
    : (cat?.name || 'Прочее');

  const subParts = [];
  if (tx.comment) subParts.push(tx.comment);
  if (!isTransfer && srcAcc) subParts.push(srcAcc.name);
  const subText = subParts.join(' · ') || 'Без комментария';

  let amountText = fmt(tx.amount);
  let amountClass = 'text-accent';
  if (tx.type === 'income') {
    amountText = `+${fmt(tx.amount)}`;
    amountClass = 'text-income';
  } else if (tx.type === 'expense') {
    amountText = `\u2212${fmt(tx.amount)}`;
    amountClass = 'text-expense';
  }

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
      el('div', { className: `tx-amount money ${amountClass}`, text: amountText }),
      tx.time ? el('div', { className: 'tx-time tabular', text: tx.time }) : null,
    ),
  );
}
