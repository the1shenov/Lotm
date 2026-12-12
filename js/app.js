// Application entry point: state store, navigation, onboarding, Home, Analytics,
// Planning, Settings, interactive Bottom Sheets, and PWA/SW lifecycle.

import {
  MONTH_NAMES_RU,
  MONTH_NAMES_SHORT_RU,
  calcPercentChange,
  formatBasisPoints,
  formatHumanDateRU,
  formatMoney,
  formatTyiynForInput,
  getCurrentLocalYM,
  getMonthRangeLabel,
  getTodayLocalYMD,
  isValidLocalDate,
  parseAmountToTyiyn,
  safeAdd,
  safeSub,
  safeSum,
  shiftMonth,
} from './finance.js';
import {
  ACCOUNT_PRESETS,
  disableDemoMode,
  enableDemoMode,
  getRecoveryArchive,
  getStorageUsageInfo,
  createStorageSession,
  resetPersonalData,
  saveState,
} from './storage.js';
import {
  ACCOUNT_TYPES,
  computeAccountMetrics,
  computeSavingsBalance,
  computeTotalBalance,
  createAccount,
  deleteOrResolveAccount,
  getAccountDependencies,
  updateAccount,
} from './accounts.js';
import {
  createCustomCategory,
  createTransaction,
  createUndoBuffer,
  deleteTransactionWithUndo,
  filterTransactions,
  groupTransactionsByDay,
  sortTransactionsNewestFirst,
  undoLastDelete,
  updateCategory,
  updateTransaction,
} from './transactions.js';
import {
  computeExpenseForecast,
  computeGoalStatus,
  computeMonthlyBudgetStatus,
  confirmRecurringPayment,
  contributeToGoal,
  createGoal,
  createRecurring,
  deleteGoal,
  deleteRecurring,
  getRecurringStatus,
  setMonthlyBudget,
  updateGoal,
  updateRecurring,
} from './budget.js';
import { computeAnalytics, generateFinancialInsights } from './analytics.js';
import {
  renderBalanceSparkline,
  renderCalendarHeatmap,
  renderCategoryHorizontalBars,
  renderCumulativeBalanceChart,
  renderDailyExpensesBarChart,
  renderExpenseDonutChart,
  renderMonthlyComparisonChart,
} from './charts.js';
import {
  MERGED_TRANSFERS_BACKUP_VERSION,
  applyBankCSVImport,
  applyMBankImport,
  createBackupPayload,
  exportTransactionsToCSV,
  guessCSVColumnMapping,
  parseCSVText,
  previewAndValidateBackup,
  previewBankCSVImport,
  previewMBankImport,
} from './import-export.js';
import { MBANK_MAX_BYTES } from './mbank-workbook.js';
import {
  BottomSheetManager,
  PICKABLE_CATEGORY_ICONS,
  PICKABLE_COLORS,
  ToastManager,
  animateMoneyValue,
  clearNode,
  el,
  haptic,
  icon,
  initKeyboardViewportSync,
  openConfirmDialog,
} from './ui.js';

const views = {
  home: document.getElementById('view-home'),
  analytics: document.getElementById('view-analytics'),
  planning: document.getElementById('view-planning'),
  settings: document.getElementById('view-settings'),
};

const bannerStack = document.getElementById('banner-stack');
const onboardingRoot = document.getElementById('onboarding-root');
const sheetRoot = document.getElementById('sheet-root');
const dialogRoot = document.getElementById('dialog-root');
const toastRoot = document.getElementById('toast-root');
const bottomNav = document.getElementById('bottom-nav');

const sheetManager = new BottomSheetManager(sheetRoot);
const toastManager = new ToastManager(toastRoot);
const undoBuffer = createUndoBuffer();

const storageSession = createStorageSession(localStorage, navigator.locks);
async function writeProfile(operation, options) {
  try {
    return await storageSession.write(operation, options);
  } catch (error) {
    toastManager.show(error.message);
    return null;
  }
}

let state = null;
let demoActive = false;
let activeTab = 'home';
let selectedYM = getCurrentLocalYM();
let lastRenderedTotalBalance = null;
let filtersExpanded = false;
let deferredInstallPrompt = null;
let waitingSW = null;

let homeFilters = {
  query: '',
  type: 'all',
  categoryId: 'all',
  accountId: 'all',
  periodPreset: 'selected_month', // 'selected_month' | '7d' | '30d' | 'all' | 'custom'
  startDate: '',
  endDate: '',
  minAmountRaw: '',
  maxAmountRaw: '',
};

let analyticsPeriod = {
  mode: 'month', // 'week' | 'month' | 'quarter' | 'year' | 'custom'
  ym: getCurrentLocalYM(),
  anchorDate: getTodayLocalYMD(),
  startDate: `${getCurrentLocalYM()}-01`,
  endDate: getTodayLocalYMD(),
};

function fmt(tyiyn, extra = {}) {
  return formatMoney(tyiyn, {
    symbol: state?.settings?.currencySymbol || 'сом',
    decimalMode: state?.settings?.decimalMode || 'always',
    hideAmounts: state?.settings?.hideAmounts || false,
    ...extra,
  });
}

function getGreetingPrefix() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'Доброе утро';
  if (hr >= 12 && hr < 18) return 'Добрый день';
  if (hr >= 18 && hr < 23) return 'Добрый вечер';
  return 'Доброй ночи';
}

function applyThemeAndPrefs() {
  if (!state) return;
  const theme = state.settings.theme || 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  document.body.setAttribute('data-animations', state.settings.animations ? 'on' : 'off');

  let isLight = theme === 'light';
  if (theme === 'system' && typeof window.matchMedia === 'function') {
    isLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', isLight ? '#F2F3F7' : '#0B0B0D');
  }
}

async function commitState(nextState, { animateBalance = false, expectedRevision, verifiedCopy } = {}) {
  const res = await writeProfile(store => saveState(nextState, store), { expectedRevision, verifiedCopy });
  return finishCommit(res, nextState, animateBalance);
}

function finishCommit(res, nextState, animateBalance) {
  if (!res) return false;
  if (!res.ok) {
    openConfirmDialog(dialogRoot, {
      title: 'Ошибка сохранения',
      message: res.message,
      confirmLabel: 'Понятно',
      cancelLabel: '',
      extraActions: [
        {
          label: 'Скачать резервную копию (JSON)',
          onClick: () => downloadJSONBackup(),
        },
      ],
    });
    return false;
  }
  state = nextState;
  applyThemeAndPrefs();
  renderAll({ animateBalance });
  return true;
}

function updateSettings(patch) {
  const next = {
    ...state,
    settings: {
      ...state.settings,
      ...patch,
    },
  };
  return commitState(next);
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: filename, style: { display: 'none' } });
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function downloadJSONBackup() {
  try {
    const payload = createBackupPayload(state);
    const json = JSON.stringify(payload, null, 2);
    const dateTag = getTodayLocalYMD();
    triggerDownload(`personal-finance-backup-${dateTag}.json`, json, 'application/json;charset=utf-8');
    toastManager.show(payload.schemaVersion === MERGED_TRANSFERS_BACKUP_VERSION
      ? 'Скачивание начато. Для восстановления истории объединённых счетов нужен Ledger с поддержкой v3.'
      : 'Скачивание резервной копии начато');
  } catch (err) {
    toastManager.show(err.message);
  }
}

function downloadRawAction(raw) {
  return {
    label: 'Скачать исходные данные',
    onClick: () => triggerDownload('personal-finance-backup-raw.json', raw, 'application/json'),
  };
}

function showRecoveryNotice(loaded) {
  if (!loaded.recoveryNotice) return;
  openConfirmDialog(dialogRoot, {
    title: 'Восстановление хранилища',
    message: loaded.recoveryNotice,
    confirmLabel: 'Понятно',
    cancelLabel: '',
    extraActions: loaded.recoveryRaw === undefined ? [] : [downloadRawAction(loaded.recoveryRaw)],
  });
}

function exitDemo(restored) {
  state = restored.state;
  demoActive = false;
  lastRenderedTotalBalance = null;
  applyThemeAndPrefs();
  renderAll({ recovery: restored });
  showRecoveryNotice(restored);
  if (!restored.recoveryNotice) toastManager.show('Демо-режим выключен');
}

function renderBanners() {
  clearNode(bannerStack);

  if (demoActive) {
    bannerStack.appendChild(
      el(
        'div',
        { className: 'system-banner is-demo' },
        el('span', { className: 'banner-text', text: 'Демонстрационный режим · личные данные не затронуты' }),
        el('button', {
          type: 'button',
          className: 'banner-action',
          text: 'Выключить',
          onClick: async () => {
            const restored = await writeProfile(disableDemoMode);
            if (!restored) return;
            exitDemo(restored);
          },
        }),
      ),
    );
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    bannerStack.appendChild(
      el(
        'div',
        { className: 'system-banner' },
        el('span', { className: 'banner-text', text: 'Офлайн-режим · данные сохраняются на устройстве' }),
      ),
    );
  }

  if (waitingSW) {
    bannerStack.appendChild(
      el(
        'div',
        { className: 'system-banner is-update' },
        el('span', { className: 'banner-text', text: 'Доступна новая версия приложения' }),
        el('button', {
          type: 'button',
          className: 'banner-action',
          text: 'Обновить',
          onClick: () => {
            waitingSW.postMessage({ type: 'SKIP_WAITING' });
          },
        }),
      ),
    );
  }
}

function setActiveTab(tab) {
  if (!views[tab]) return;
  activeTab = tab;
  haptic(8, state?.settings?.animations);

  for (const [key, section] of Object.entries(views)) {
    section.hidden = key !== tab;
  }

  bottomNav.querySelectorAll('.nav-item').forEach((btn) => {
    const isTarget = btn.dataset.nav === tab;
    btn.classList.toggle('is-active', isTarget);
    if (isTarget) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  renderActiveTab();
}

function renderActiveTab({ animateBalance = false } = {}) {
  if (activeTab === 'home') renderHomeView({ animateBalance });
  else if (activeTab === 'analytics') renderAnalyticsView();
  else if (activeTab === 'planning') renderPlanningView();
  else if (activeTab === 'settings') renderSettingsView();
}

function renderAll({ animateBalance = false, recovery } = {}) {
  renderBanners();
  if (!state.onboardingCompleted) {
    renderOnboarding(recovery);
    return;
  }
  onboardingRoot.hidden = true;
  clearNode(onboardingRoot);
  renderActiveTab({ animateBalance });
}

// ============================================================================
// ONBOARDING
// ============================================================================
function renderOnboarding(recovery) {
  onboardingRoot.hidden = false;
  clearNode(onboardingRoot);

  let selectedPreset = ACCOUNT_PRESETS[0];
  let decimalMode = 'always';

  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Например, Азамат',
    value: state.settings.userName || '',
    maxLength: 40,
  });

  const accNameInput = el('input', {
    type: 'text',
    className: 'field-input',
    value: selectedPreset.defaultName,
    maxLength: 40,
  });

  const balanceInput = el('input', {
    type: 'text',
    className: 'field-input money',
    inputmode: 'decimal',
    placeholder: '0,00',
    value: '0',
  });

  const errorBox = el('div', { className: 'inline-error', hidden: true });

  const presetWrap = el('div', { className: 'chip-scroll' });
  const presetBtns = ACCOUNT_PRESETS.filter((p) => p.type !== 'custom').map((preset) => {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `chip-btn ${preset.type === selectedPreset.type ? 'is-active' : ''}`,
        onClick: () => {
          selectedPreset = preset;
          accNameInput.value = preset.defaultName;
          presetBtns.forEach((b, idx) => b.classList.toggle('is-active', ACCOUNT_PRESETS[idx] === preset));
        },
      },
      icon(preset.icon, 16),
      preset.defaultName,
    );
    presetWrap.appendChild(btn);
    return btn;
  });

  const decSeg = el('div', { className: 'segmented' });
  const decOptions = [
    { val: 'always', label: '0,00' },
    { val: 'auto', label: 'Авто' },
    { val: 'hide', label: 'Целые' },
  ];
  const decBtns = decOptions.map((opt) => {
    const b = el('button', {
      type: 'button',
      className: `seg-btn ${opt.val === decimalMode ? 'is-active' : ''}`,
      text: opt.label,
      onClick: () => {
        decimalMode = opt.val;
        decBtns.forEach((x, idx) => x.classList.toggle('is-active', decOptions[idx].val === decimalMode));
      },
    });
    decSeg.appendChild(b);
    return b;
  });

  const finishOnboarding = async () => {
    errorBox.hidden = true;
    try {
      const initBalance = balanceInput.value.trim() === ''
        ? 0
        : parseAmountToTyiyn(balanceInput.value, { allowZero: true, allowNegative: true });

      let next = {
        ...state,
        onboardingCompleted: true,
        settings: {
          ...state.settings,
          userName: nameInput.value.trim(),
          decimalMode,
        },
      };

      if (next.accounts.length === 0) {
        ({ state: next } = createAccount(next, {
          name: accNameInput.value.trim() || selectedPreset.defaultName,
          type: selectedPreset.type,
          initialBalance: initBalance,
          icon: selectedPreset.icon,
          color: selectedPreset.color,
        }));
      }

      const expectedRevision = storageSession.revision;
      let verifiedCopy;
      if (recovery?.recoveryBackedUp === false) {
        const confirmed = await openConfirmDialog(dialogRoot, {
          title: 'Заменить повреждённый профиль?',
          message: 'Аварийная копия не создана. Скачайте исходные данные, прежде чем начать заново.',
          extraActions: [downloadRawAction(recovery.recoveryRaw)],
          requiredCopy: recovery.recoveryRaw,
          confirmLabel: 'Начать заново',
          danger: true,
        });
        if (!confirmed) return;
        verifiedCopy = recovery.recoveryRaw;
      }
      haptic(12, next.settings.animations);
      if (!await commitState(next, { animateBalance: true, expectedRevision, verifiedCopy })) return;
      toastManager.show('Профиль готов к работе');
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    }
  };

  const container = el(
    'div',
    { className: 'onboarding-container' },
    el(
      'div',
      { className: 'stack-md' },
      el(
        'div',
        { className: 'row-gap', style: { marginTop: '6px' } },
        el(
          'div',
          {
            className: 'icon-badge',
            style: { width: '44px', height: '44px', borderRadius: '14px', backgroundColor: 'var(--color-accent-soft)', color: 'var(--color-accent)' },
          },
          icon('wallet', 22),
        ),
        el(
          'div',
          { className: 'stack-xs', style: { gap: '2px' } },
          el('span', { className: 'metric-sub', text: 'Ledger · KGS' }),
          el('h1', { style: { margin: 0, fontSize: '22px', letterSpacing: '-0.02em' }, text: 'Добро пожаловать' }),
        ),
      ),
      el(
        'p',
        { className: 'text-muted', style: { margin: 0, fontSize: '14px' } },
        'Все финансовые расчёты выполняются локально на вашем устройстве с точностью до тыйына.',
      ),
      el(
        'div',
        { className: 'card stack-md' },
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Как к вам обращаться' }), nameInput),
        el(
          'div',
          { className: 'field-group' },
          el('label', { className: 'field-label', text: 'Отображение тыйынов' }),
          decSeg,
        ),
      ),
      el(
        'div',
        { className: 'card stack-md' },
        el('h2', { className: 'section-title', text: 'Создайте первый счёт' }),
        presetWrap,
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Название счёта' }), accNameInput),
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Текущий остаток (сом)' }), balanceInput),
        errorBox,
      ),
    ),
    el(
      'div',
      { className: 'stack-sm' },
      el('button', {
        type: 'button',
        className: 'btn-primary',
        text: 'Начать учёт финансов',
        onClick: finishOnboarding,
      }),
      el('button', {
        type: 'button',
        className: 'btn-secondary',
        text: 'Включить демонстрационный режим',
        onClick: async () => {
          const res = await writeProfile(enableDemoMode);
          if (!res) return;
          if (!res.ok) { toastManager.show(res.message); return; }
          state = res.state;
          demoActive = true;
          lastRenderedTotalBalance = null;
          applyThemeAndPrefs();
          renderAll();
          toastManager.show('Включён демо-режим с примерами операций');
        },
      }),
    ),
  );

  onboardingRoot.appendChild(container);
}

// ============================================================================
// MONTH & YEAR PICKER SHEET
// ============================================================================
function openMonthYearPicker(currentYM, onSelectYM) {
  let pickerYear = Number(currentYM.slice(0, 4));

  sheetManager.open({
    title: 'Выбор месяца и года',
    renderBody: (body, { close }) => {
      const yearLabel = el('span', { className: 'money', style: { fontSize: '18px', fontWeight: '700' }, text: String(pickerYear) });
      const yearRow = el(
        'div',
        { className: 'month-switcher' },
        el(
          'button',
          {
            type: 'button',
            className: 'month-nav-btn',
            'aria-label': 'Предыдущий год',
            onClick: () => {
              pickerYear = Math.max(1970, pickerYear - 1);
              yearLabel.textContent = String(pickerYear);
              renderMonthGrid();
            },
          },
          icon('chevronLeft', 18),
        ),
        yearLabel,
        el(
          'button',
          {
            type: 'button',
            className: 'month-nav-btn',
            'aria-label': 'Следующий год',
            onClick: () => {
              pickerYear = Math.min(2099, pickerYear + 1);
              yearLabel.textContent = String(pickerYear);
              renderMonthGrid();
            },
          },
          icon('chevronRight', 18),
        ),
      );

      const grid = el('div', { className: 'cat-grid' });

      function renderMonthGrid() {
        clearNode(grid);
        MONTH_NAMES_RU.forEach((mName, idx) => {
          const ymStr = `${String(pickerYear).padStart(4, '0')}-${String(idx + 1).padStart(2, '0')}`;
          const isSelected = ymStr === currentYM;
          grid.appendChild(
            el('button', {
              type: 'button',
              className: `cat-tile ${isSelected ? 'is-selected' : ''}`,
              style: { minHeight: '50px' },
              onClick: () => {
                onSelectYM(ymStr);
                close();
              },
            }, el('span', { className: 'cat-tile-name', text: mName })),
          );
        });
      }

      renderMonthGrid();
      body.appendChild(yearRow);
      body.appendChild(grid);
      body.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Перейти к текущему месяцу',
          onClick: () => {
            onSelectYM(getCurrentLocalYM());
            close();
          },
        }),
      );
    },
  });
}

// ============================================================================
// HOME VIEW
// ============================================================================
function renderHomeView({ animateBalance = false } = {}) {
  const container = views.home;
  clearNode(container);

  const todayYMD = getTodayLocalYMD();
  const activeAccounts = state.accounts.filter((a) => !a.archived);
  const totalBalance = computeTotalBalance(state.accounts, state.transactions);
  const savingsAccBalance = computeSavingsBalance(state.accounts, state.transactions);

  // Also compute unlinked goals earmarked balance for informational clarity
  const unlinkedGoalsTotal = safeSum(
    state.goals
      .filter((g) => !g.linkedAccountId)
      .map((g) => computeGoalStatus(g, state, todayYMD).savedAmount),
  );
  const displaySavings = safeAdd(savingsAccBalance, unlinkedGoalsTotal);

  const monthAnalytics = computeAnalytics(state, { mode: 'month', ym: selectedYM }, todayYMD);
  const { totalIncome, totalExpense, netCashFlow, savingsRateBps } = monthAnalytics.kpis;
  const prevNet = safeSub(netCashFlow, monthAnalytics.comparison.netCashFlowDelta);

  // Top Bar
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
          onClick: () => openProfileQuickSheet(),
        },
        initials ? initials : icon('user', 18),
      ),
    ),
  );

  // Month Switcher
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
          selectedYM = shiftMonth(selectedYM, -1);
          analyticsPeriod.ym = selectedYM;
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
          openMonthYearPicker(selectedYM, (pickedYM) => {
            selectedYM = pickedYM;
            analyticsPeriod.ym = pickedYM;
            renderHomeView();
          }),
      },
      icon('calendar', 16),
      el('span', { text: getMonthRangeLabel(selectedYM) }),
      icon('chevronDown', 15),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'month-nav-btn',
        'aria-label': 'Следующий месяц',
        onClick: () => {
          selectedYM = shiftMonth(selectedYM, 1);
          analyticsPeriod.ym = selectedYM;
          renderHomeView();
        },
      },
      icon('chevronRight', 18),
    ),
  );

  // Hero Balance Card
  const heroBalanceEl = el('div', { className: 'hero-balance money' });
  if (animateBalance && lastRenderedTotalBalance !== null && !state.settings.hideAmounts) {
    animateMoneyValue(heroBalanceEl, lastRenderedTotalBalance, totalBalance, (v) => fmt(v), state.settings.animations);
  } else {
    heroBalanceEl.textContent = fmt(totalBalance);
  }
  lastRenderedTotalBalance = totalBalance;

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
        el('span', { className: 'hero-flow-label', text: `Чистый поток (${MONTH_NAMES_SHORT_RU[Number(selectedYM.slice(5, 7)) - 1]})` }),
        el('span', {
          className: `hero-flow-value money ${netCashFlow > 0 ? 'text-income' : netCashFlow < 0 ? 'text-expense' : ''}`,
          text: fmt(netCashFlow, { showSign: true }),
        }),
      ),
      deltaPill,
    ),
  );

  // 4 Secondary Metric Cards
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

  // Accounts Strip
  const accountsStrip = el('div', { className: 'accounts-strip' });
  for (const acc of activeAccounts) {
    const metrics = computeAccountMetrics(acc, state.transactions);
    accountsStrip.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'account-pill-card',
          onClick: () => openAccountDetailSheet(acc.id),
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
        el('div', { className: 'account-pill-bal money', text: fmt(metrics.currentBalance) }),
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
        onClick: () => openAccountEditorSheet(null),
      },
      icon('plus', 20, 'text-accent'),
      el('span', { className: 'account-pill-name', style: { color: 'var(--color-accent)' }, text: 'Новый счёт' }),
    ),
  );

  // Quick Actions
  const quickActions = el(
    'section',
    { className: 'quick-actions', 'aria-label': 'Быстрые действия' },
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => openTransactionSheet({ defaultType: 'expense' }),
      },
      el('span', { className: 'quick-action-icon', style: { backgroundColor: 'var(--color-expense-soft)', color: 'var(--color-expense)' } }, icon('arrowUp', 18)),
      el('span', { className: 'quick-action-label', text: 'Расход' }),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => openTransactionSheet({ defaultType: 'income' }),
      },
      el('span', { className: 'quick-action-icon', style: { backgroundColor: 'var(--color-income-soft)', color: 'var(--color-income)' } }, icon('arrowDown', 18)),
      el('span', { className: 'quick-action-label', text: 'Доход' }),
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'quick-action-btn',
        onClick: () => openTransactionSheet({ defaultType: 'transfer' }),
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

  // Search & Filter Section
  const historyListSlot = el('div', { className: 'tx-groups' });
  const filterPanelSlot = el('div');

  const searchInput = el('input', {
    type: 'search',
    className: 'field-input',
    placeholder: 'Поиск по комментарию, категории, счёту...',
    value: homeFilters.query,
    onInput: (e) => {
      homeFilters.query = e.target.value;
      renderTransactionHistory(historyListSlot);
    },
  });

  const hasActiveFilter = () => (
    homeFilters.type !== 'all' ||
    homeFilters.categoryId !== 'all' ||
    homeFilters.accountId !== 'all' ||
    homeFilters.periodPreset !== 'selected_month' ||
    homeFilters.minAmountRaw.trim() !== '' ||
    homeFilters.maxAmountRaw.trim() !== ''
  );

  const filterToggleBtn = el(
    'button',
    {
      type: 'button',
      className: `filter-toggle-btn ${filtersExpanded || hasActiveFilter() ? 'is-active' : ''}`,
      'aria-label': 'Фильтры операций',
      onClick: () => {
        filtersExpanded = !filtersExpanded;
        filterToggleBtn.classList.toggle('is-active', filtersExpanded || hasActiveFilter());
        renderFiltersPanel();
      },
    },
    icon('filter', 19),
  );

  function renderFiltersPanel() {
    clearNode(filterPanelSlot);
    if (!filtersExpanded) return;

    const typeSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          homeFilters.type = e.target.value;
          renderTransactionHistory(historyListSlot);
        },
      },
      el('option', { value: 'all', text: 'Все типы', selected: homeFilters.type === 'all' }),
      el('option', { value: 'expense', text: 'Расходы', selected: homeFilters.type === 'expense' }),
      el('option', { value: 'income', text: 'Доходы', selected: homeFilters.type === 'income' }),
      el('option', { value: 'transfer', text: 'Переводы', selected: homeFilters.type === 'transfer' }),
    );

    const catSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          homeFilters.categoryId = e.target.value;
          renderTransactionHistory(historyListSlot);
        },
      },
      el('option', { value: 'all', text: 'Все категории', selected: homeFilters.categoryId === 'all' }),
      ...state.categories.map((c) =>
        el('option', {
          value: c.id,
          text: `${c.name} (${c.type === 'income' ? 'дох.' : 'расх.'})`,
          selected: homeFilters.categoryId === c.id,
        }),
      ),
    );

    const accSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          homeFilters.accountId = e.target.value;
          renderTransactionHistory(historyListSlot);
        },
      },
      el('option', { value: 'all', text: 'Все счета', selected: homeFilters.accountId === 'all' }),
      ...state.accounts.map((a) =>
        el('option', {
          value: a.id,
          text: a.archived ? `${a.name} (архив)` : a.name,
          selected: homeFilters.accountId === a.id,
        }),
      ),
    );

    const periodSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          homeFilters.periodPreset = e.target.value;
          renderFiltersPanel();
          renderTransactionHistory(historyListSlot);
        },
      },
      el('option', { value: 'selected_month', text: `Месяц: ${getMonthRangeLabel(selectedYM)}`, selected: homeFilters.periodPreset === 'selected_month' }),
      el('option', { value: '7d', text: 'Последние 7 дней', selected: homeFilters.periodPreset === '7d' }),
      el('option', { value: '30d', text: 'Последние 30 дней', selected: homeFilters.periodPreset === '30d' }),
      el('option', { value: 'all', text: 'За всё время', selected: homeFilters.periodPreset === 'all' }),
      el('option', { value: 'custom', text: 'Произвольный диапазон', selected: homeFilters.periodPreset === 'custom' }),
    );

    const customDateRow = homeFilters.periodPreset === 'custom'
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
              value: homeFilters.startDate || `${selectedYM}-01`,
              onChange: (e) => {
                homeFilters.startDate = e.target.value;
                renderTransactionHistory(historyListSlot);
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
              value: homeFilters.endDate || todayYMD,
              onChange: (e) => {
                homeFilters.endDate = e.target.value;
                renderTransactionHistory(historyListSlot);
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
      value: homeFilters.minAmountRaw,
      onInput: (e) => {
        homeFilters.minAmountRaw = e.target.value;
        renderTransactionHistory(historyListSlot);
      },
    });
    const maxInp = el('input', {
      type: 'text',
      inputmode: 'decimal',
      className: 'field-input money',
      placeholder: 'Сумма до',
      value: homeFilters.maxAmountRaw,
      onInput: (e) => {
        homeFilters.maxAmountRaw = e.target.value;
        renderTransactionHistory(historyListSlot);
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
            homeFilters = {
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
            filterToggleBtn.classList.toggle('is-active', filtersExpanded);
            renderFiltersPanel();
            renderTransactionHistory(historyListSlot);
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
          text: 'Управление',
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
  const p = homeFilters.periodPreset;
  if (p === 'selected_month') {
    return { startDate: `${selectedYM}-01`, endDate: `${selectedYM}-31` };
  }
  if (p === '7d') {
    const dt = new Date();
    dt.setDate(dt.getDate() - 6);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return { startDate: `${y}-${m}-${d}`, endDate: todayYMD };
  }
  if (p === '30d') {
    const dt = new Date();
    dt.setDate(dt.getDate() - 29);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return { startDate: `${y}-${m}-${d}`, endDate: todayYMD };
  }
  if (p === 'custom') {
    return { startDate: homeFilters.startDate || '', endDate: homeFilters.endDate || '' };
  }
  return { startDate: '', endDate: '' };
}

function renderTransactionHistory(container) {
  clearNode(container);
  const todayYMD = getTodayLocalYMD();
  const { startDate, endDate } = resolveHomeDateFilterRange(todayYMD);

  let minAmount = null;
  let maxAmount = null;
  try {
    if (homeFilters.minAmountRaw.trim()) {
      minAmount = parseAmountToTyiyn(homeFilters.minAmountRaw, { allowZero: true });
    }
  } catch { /* ignore incomplete input while typing */ }
  try {
    if (homeFilters.maxAmountRaw.trim()) {
      maxAmount = parseAmountToTyiyn(homeFilters.maxAmountRaw, { allowZero: true });
    }
  } catch { /* ignore incomplete input while typing */ }

  const filtered = filterTransactions(state.transactions, state.categories, state.accounts, {
    query: homeFilters.query,
    type: homeFilters.type,
    categoryId: homeFilters.categoryId,
    accountId: homeFilters.accountId,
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
              onClick: () => openTransactionSheet({ defaultType: 'expense' }),
            })
          : null,
      ),
    );
    return;
  }

  const catMap = new Map(state.categories.map((c) => [c.id, c]));
  const accMap = new Map(state.accounts.map((a) => [a.id, a]));
  const groups = groupTransactionsByDay(filtered, todayYMD);

  for (const group of groups) {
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

    for (const tx of group.items) {
      card.appendChild(renderTransactionRow(tx, catMap, accMap));
    }

    container.appendChild(card);
  }
}

function renderTransactionRow(tx, catMap, accMap) {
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
      onClick: () => openTransactionSheet({ editTxId: tx.id }),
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

// ============================================================================
// QUICK PROFILE SHEET
// ============================================================================
function openProfileQuickSheet() {
  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Ваше имя',
    value: state.settings.userName || '',
    maxLength: 40,
  });

  sheetManager.open({
    title: 'Профиль',
    renderBody: (body) => {
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Имя в приветствии' }), nameInput));
      body.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn-secondary',
            text: state.settings.hideAmounts ? 'Показать денежные суммы' : 'Скрыть денежные суммы',
            onClick: () => {
              updateSettings({ hideAmounts: !state.settings.hideAmounts });
              sheetManager.close();
            },
          },
        ),
      );
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Сохранить',
          onClick: async () => {
            if (!await updateSettings({ userName: nameInput.value.trim() })) return;
            close();
            toastManager.show('Профиль обновлён');
          },
        }),
      );
    },
  });
}

// ============================================================================
// ADD / EDIT TRANSACTION BOTTOM SHEET + INLINE CUSTOM CATEGORY CREATOR
// ============================================================================
function openTransactionSheet({ defaultType = 'expense', editTxId = null, defaultAccountId = null } = {}) {
  const activeAccounts = state.accounts.filter((a) => !a.archived);
  if (activeAccounts.length === 0) {
    openConfirmDialog(dialogRoot, {
      title: 'Сначала создайте счёт',
      message: 'Чтобы добавлять операции, нужен хотя бы один активный счёт (например, Наличные или MBank).',
      confirmLabel: 'Создать счёт',
      cancelLabel: 'Отмена',
    }).then((ok) => {
      if (ok) openAccountEditorSheet(null);
    });
    return;
  }

  const editingTx = editTxId ? state.transactions.find((t) => t.id === editTxId) : null;
  let txType = editingTx ? editingTx.type : defaultType;
  let selectedCatId = editingTx?.categoryId || null;
  let selectedAccId = editingTx?.accountId || defaultAccountId || activeAccounts[0].id;
  let selectedToAccId = editingTx?.toAccountId || (activeAccounts[1]?.id || activeAccounts[0].id);
  const initialDate = editingTx?.date || (selectedYM === getCurrentLocalYM() ? getTodayLocalYMD() : `${selectedYM}-01`);

  const amountInput = el('input', {
    type: 'text',
    className: 'amount-input',
    inputmode: 'decimal',
    placeholder: '0,00',
    value: editingTx ? formatTyiynForInput(editingTx.amount) : '',
    'aria-label': 'Сумма операции',
  });
  const commentInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Комментарий (необязательно)',
    value: editingTx?.comment || '',
    maxLength: 140,
  });
  const dateInput = el('input', {
    type: 'date',
    className: 'field-input',
    value: initialDate,
  });
  const timeInput = el('input', {
    type: 'time',
    className: 'field-input',
    value: editingTx?.time || '',
  });
  const errorBox = el('div', { className: 'inline-error', hidden: true });
  const dynamicSection = el('div', { className: 'stack-md' });

  const typeSeg = el('div', { className: 'segmented' });
  const typeOptions = [
    { val: 'expense', label: 'Расход' },
    { val: 'income', label: 'Доход' },
    { val: 'transfer', label: 'Перевод' },
  ];

  function ensureDefaultCategory() {
    if (txType === 'transfer') return;
    const validForType = state.categories.filter((c) => !c.archived && c.type === txType);
    if (!selectedCatId || !validForType.some((c) => c.id === selectedCatId)) {
      const recentMatch = state.settings.recentCategoryIds.find((rid) => validForType.some((c) => c.id === rid));
      selectedCatId = recentMatch || validForType[0]?.id || null;
    }
  }

  function renderTypeButtons() {
    clearNode(typeSeg);
    for (const opt of typeOptions) {
      typeSeg.appendChild(
        el('button', {
          type: 'button',
          className: `seg-btn ${txType === opt.val ? 'is-active' : ''}`,
          text: opt.label,
          onClick: () => {
            txType = opt.val;
            haptic(6, state.settings.animations);
            ensureDefaultCategory();
            renderTypeButtons();
            renderDynamicSection();
          },
        }),
      );
    }
  }

  function renderDynamicSection() {
    clearNode(dynamicSection);
    ensureDefaultCategory();

    const availableAccs = editingTx
      ? state.accounts.filter((a) => !a.archived || a.id === editingTx.accountId || a.id === editingTx.toAccountId)
      : activeAccounts;

    if (txType === 'transfer') {
      if (availableAccs.length < 2) {
        dynamicSection.appendChild(
          el(
            'div',
            { className: 'empty-state', style: { padding: '16px' } },
            el('p', { className: 'empty-desc', text: 'Для перевода между счетами нужно минимум два счёта.' }),
            el('button', {
              type: 'button',
              className: 'btn-secondary',
              text: 'Добавить второй счёт',
              onClick: () => openAccountEditorSheet(null),
            }),
          ),
        );
        return;
      }

      if (selectedToAccId === selectedAccId) {
        selectedToAccId = availableAccs.find((a) => a.id !== selectedAccId)?.id || selectedAccId;
      }

      const fromSel = el(
        'select',
        {
          className: 'field-select',
          onChange: (e) => {
            selectedAccId = e.target.value;
          },
        },
        ...availableAccs.map((a) =>
          el('option', { value: a.id, text: a.name, selected: a.id === selectedAccId }),
        ),
      );
      const toSel = el(
        'select',
        {
          className: 'field-select',
          onChange: (e) => {
            selectedToAccId = e.target.value;
          },
        },
        ...availableAccs.map((a) =>
          el('option', { value: a.id, text: a.name, selected: a.id === selectedToAccId }),
        ),
      );

      dynamicSection.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Со счёта' }), fromSel),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'На счёт' }), toSel),
        ),
      );
      return;
    }

    // Account picker
    const accSel = el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          selectedAccId = e.target.value;
        },
      },
      ...availableAccs.map((a) =>
        el('option', { value: a.id, text: a.name, selected: a.id === selectedAccId }),
      ),
    );
    dynamicSection.appendChild(
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Счёт' }), accSel),
    );

    // Recent categories quick chips
    const cats = state.categories.filter((c) => !c.archived && c.type === txType);
    const catById = new Map(cats.map((c) => [c.id, c]));
    const recentCats = state.settings.recentCategoryIds
      .map((id) => catById.get(id))
      .filter(Boolean);

    if (recentCats.length > 0) {
      const recentStrip = el('div', { className: 'chip-scroll' });
      for (const rc of recentCats) {
        recentStrip.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `chip-btn ${selectedCatId === rc.id ? 'is-active' : ''}`,
              onClick: () => {
                selectedCatId = rc.id;
                haptic(6, state.settings.animations);
                renderDynamicSection();
              },
            },
            icon(rc.icon, 15),
            rc.name,
          ),
        );
      }
      dynamicSection.appendChild(
        el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Недавние категории' }), recentStrip),
      );
    }

    // Category Grid + "+ Своя"
    const catGrid = el('div', { className: 'cat-grid' });
    for (const cat of cats) {
      catGrid.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `cat-tile ${selectedCatId === cat.id ? 'is-selected' : ''}`,
            onClick: () => {
              selectedCatId = cat.id;
              haptic(6, state.settings.animations);
              renderDynamicSection();
            },
          },
          el(
            'span',
            {
              className: 'icon-badge',
              style: { backgroundColor: `${cat.color}24`, color: cat.color },
            },
            icon(cat.icon, 17),
          ),
          el('span', { className: 'cat-tile-name', text: cat.name }),
        ),
      );
    }

    catGrid.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'cat-tile',
          style: { border: '1.5px dashed var(--border-strong)' },
          onClick: () =>
            openCategoryEditorSheet({
              defaultType: txType,
              onCreated: (newCat) => {
                selectedCatId = newCat.id;
                openTransactionSheet({
                  defaultType: txType,
                  editTxId,
                  defaultAccountId: selectedAccId,
                });
              },
            }),
        },
        icon('plus', 18, 'text-accent'),
        el('span', { className: 'cat-tile-name text-accent', text: 'Своя' }),
      ),
    );

    dynamicSection.appendChild(
      el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Категория' }), catGrid),
    );
  }

  renderTypeButtons();
  renderDynamicSection();

  sheetManager.open({
    title: editingTx ? 'Редактировать операцию' : 'Новая операция',
    renderBody: (body) => {
      body.appendChild(typeSeg);
      body.appendChild(
        el(
          'div',
          { className: 'amount-hero-box' },
          amountInput,
          el('span', { className: 'amount-currency-tag', text: state.settings.currencySymbol || 'сом' }),
        ),
      );
      body.appendChild(errorBox);
      body.appendChild(dynamicSection);
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дата' }), dateInput),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Время (необяз.)' }), timeInput),
        ),
      );
      body.appendChild(
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Комментарий' }), commentInput),
      );
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: editingTx ? 'Сохранить изменения' : 'Сохранить операцию',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const payload = {
                type: txType,
                amount: amountInput.value,
                accountId: selectedAccId,
                toAccountId: txType === 'transfer' ? selectedToAccId : null,
                categoryId: txType === 'transfer' ? null : selectedCatId,
                date: dateInput.value,
                time: timeInput.value,
                comment: commentInput.value,
              };
              const res = editingTx
                ? updateTransaction(state, editingTx.id, payload)
                : createTransaction(state, payload);
              if (await commitState(res.state, { animateBalance: true })) {
                haptic(12, state.settings.animations);
                close();
                toastManager.show(editingTx ? 'Операция обновлена' : 'Операция сохранена');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );

      if (editingTx) {
        footer.appendChild(
          el('button', {
            type: 'button',
            className: 'btn-danger',
            text: 'Удалить операцию',
            onClick: async () => {
              const res = deleteTransactionWithUndo(state, editingTx.id, undoBuffer);
              if (await commitState(res.state, { animateBalance: true })) {
                haptic(14, state.settings.animations);
                close();
                toastManager.show('Операция удалена', {
                  actionLabel: 'Отменить',
                  durationMs: 6500,
                  onAction: async () => {
                    try {
                      const undoRes = undoLastDelete(state, undoBuffer);
                      if (!await commitState(undoRes.state, { animateBalance: true })) return;
                      toastManager.show('Операция восстановлена');
                    } catch (err) {
                      toastManager.show(err.message);
                    }
                  },
                });
              }
            },
          }),
        );
      }
    },
  });

  if (!editingTx) {
    amountInput.focus({ preventScroll: true });
  }
}

// ============================================================================
// ACCOUNT DETAIL & ACCOUNT EDITOR / SAFE DELETION SHEETS
// ============================================================================
function openAccountDetailSheet(accountId) {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return;
  const metrics = computeAccountMetrics(acc, state.transactions);
  const catMap = new Map(state.categories.map((c) => [c.id, c]));
  const accMap = new Map(state.accounts.map((a) => [a.id, a]));
  const txs = sortTransactionsNewestFirst(metrics.accountTransactions);

  sheetManager.open({
    title: acc.name,
    renderBody: (body, { close }) => {
      body.appendChild(
        el(
          'div',
          { className: 'hero-card', style: { padding: '16px' } },
          el('div', { className: 'hero-kicker', text: ACCOUNT_TYPES[acc.type]?.label || 'Счёт' }),
          el('div', { className: 'hero-balance money', text: fmt(metrics.currentBalance) }),
          el('div', { className: 'metric-sub money', text: `Начальный остаток: ${fmt(metrics.initialBalance)}` }),
        ),
      );

      body.appendChild(
        el(
          'div',
          { className: 'metrics-grid' },
          el(
            'div',
            { className: 'metric-card' },
            el('div', { className: 'metric-label', text: 'Доходы' }),
            el('div', { className: 'metric-value money text-income', text: fmt(metrics.totalIncome) }),
          ),
          el(
            'div',
            { className: 'metric-card' },
            el('div', { className: 'metric-label', text: 'Расходы' }),
            el('div', { className: 'metric-value money text-expense', text: fmt(metrics.totalExpense) }),
          ),
          el(
            'div',
            { className: 'metric-card' },
            el('div', { className: 'metric-label', text: 'Входящие переводы' }),
            el('div', { className: 'metric-value money text-accent', text: fmt(metrics.transfersIn) }),
          ),
          el(
            'div',
            { className: 'metric-card' },
            el('div', { className: 'metric-label', text: 'Исходящие переводы' }),
            el('div', { className: 'metric-value money', text: fmt(metrics.transfersOut) }),
          ),
        ),
      );

      body.appendChild(el('h3', { className: 'section-title', text: `Операции по счёту (${txs.length})` }));
      if (txs.length === 0) {
        body.appendChild(el('p', { className: 'metric-sub', text: 'По этому счёту пока нет операций.' }));
      } else {
        const listCard = el('div', { className: 'tx-day-group' });
        for (const tx of txs.slice(0, 30)) {
          listCard.appendChild(renderTransactionRow(tx, catMap, accMap));
        }
        body.appendChild(listCard);
      }

      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: 'Перевод со счёта',
            onClick: () => {
              close();
              openTransactionSheet({ defaultType: 'transfer', defaultAccountId: acc.id });
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: 'Редактировать счёт',
            onClick: () => {
              close();
              openAccountEditorSheet(acc.id);
            },
          }),
        ),
      );
    },
  });
}

function openAccountEditorSheet(accountId = null) {
  const existing = accountId ? state.accounts.find((a) => a.id === accountId) : null;
  let selectedType = existing?.type || 'mbank';
  let selectedColor = existing?.color || ACCOUNT_PRESETS[0].color;

  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Название счёта',
    value: existing?.name || ACCOUNT_PRESETS[0].defaultName,
    maxLength: 40,
  });
  const initBalInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    className: 'field-input money',
    placeholder: '0,00',
    value: existing ? formatTyiynForInput(existing.initialBalance) : '0',
  });
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  const typeWrap = el('div', { className: 'chip-scroll' });
  const typeBtns = ACCOUNT_PRESETS.map((preset) => {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `chip-btn ${preset.type === selectedType ? 'is-active' : ''}`,
        onClick: () => {
          selectedType = preset.type;
          selectedColor = preset.color;
          if (!existing) nameInput.value = preset.defaultName;
          typeBtns.forEach((b, idx) => b.classList.toggle('is-active', ACCOUNT_PRESETS[idx].type === selectedType));
        },
      },
      icon(preset.icon, 16),
      preset.defaultName,
    );
    typeWrap.appendChild(btn);
    return btn;
  });

  sheetManager.open({
    title: existing ? 'Редактировать счёт' : 'Новый счёт',
    renderBody: (body) => {
      body.appendChild(el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Тип счёта' }), typeWrap));
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Название' }), nameInput));
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Начальный баланс (сом)' }), initBalInput));
      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: existing ? 'Сохранить счёт' : 'Создать счёт',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const preset = ACCOUNT_PRESETS.find((p) => p.type === selectedType) || ACCOUNT_PRESETS[4];
              const res = existing
                ? updateAccount(state, existing.id, {
                    name: nameInput.value,
                    type: selectedType,
                    initialBalance: initBalInput.value.trim() || '0',
                    icon: preset.icon,
                    color: selectedColor,
                  })
                : createAccount(state, {
                    name: nameInput.value,
                    type: selectedType,
                    initialBalance: initBalInput.value.trim() || '0',
                    icon: preset.icon,
                    color: selectedColor,
                  });
              if (await commitState(res.state, { animateBalance: true })) {
                close();
                toastManager.show(existing ? 'Счёт обновлён' : 'Счёт создан');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );

      if (existing) {
        footer.appendChild(
          el('button', {
            type: 'button',
            className: 'btn-danger',
            text: 'Удалить или архивировать',
            onClick: () => {
              close();
              openAccountDeleteResolutionSheet(existing.id);
            },
          }),
        );
      }
    },
  });
}

function openAccountDeleteResolutionSheet(accountId) {
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return;
  const deps = getAccountDependencies(state, accountId);
  const otherActive = state.accounts.filter((a) => a.id !== accountId && !a.archived);

  if (!deps.hasDependencies) {
    openConfirmDialog(dialogRoot, {
      title: `Удалить счёт «${acc.name}»?`,
      message: 'По этому счёту нет операций, его можно удалить безвозвратно.',
      confirmLabel: 'Удалить',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      const res = deleteOrResolveAccount(state, accountId, { mode: 'delete' });
      if (!await commitState(res.state, { animateBalance: true })) return;
      toastManager.show('Счёт удалён');
    });
    return;
  }

  let selectedTargetId = otherActive[0]?.id || '';
  const targetSel = el(
    'select',
    {
      className: 'field-select',
      onChange: (e) => {
        selectedTargetId = e.target.value;
      },
    },
    ...otherActive.map((a) => el('option', { value: a.id, text: a.name, selected: a.id === selectedTargetId })),
  );

  sheetManager.open({
    title: `Счёт «${acc.name}» содержит данные`,
    renderBody: (body, { close }) => {
      body.appendChild(
        el(
          'p',
          { className: 'text-muted', style: { margin: 0, fontSize: '13.5px' } },
          `Связано операций: ${deps.txCount}, целей: ${deps.goalCount}, регулярных платежей: ${deps.recurringCount}. Для сохранения целостности учёта выберите действие:`,
        ),
      );

      body.appendChild(
        el(
          'div',
          { className: 'card stack-sm' },
          el('h3', { className: 'section-title', text: 'Архивировать счёт' }),
          el('p', { className: 'metric-sub', text: 'Счёт скроется из активного списка, а вся история операций сохранится.' }),
          el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: 'Отправить в архив',
            onClick: async () => {
              const res = deleteOrResolveAccount(state, accountId, { mode: 'archive' });
              if (await commitState(res.state, { animateBalance: true })) {
                close();
                toastManager.show('Счёт перемещён в архив');
              }
            },
          }),
        ),
      );

      if (otherActive.length > 0) {
        body.appendChild(
          el(
            'div',
            { className: 'card stack-sm' },
            el('h3', { className: 'section-title', text: 'Перенести операции и удалить' }),
            el('p', { className: 'metric-sub', text: 'Начальный остаток и операции перейдут на выбранный счёт. Переводы между этими счетами исчезнут из списка операций, а взносы на цели останутся в истории целей.' }),
            targetSel,
            el('button', {
              type: 'button',
              className: 'btn-danger',
              text: 'Перенести и удалить счёт',
              onClick: async () => {
                const res = deleteOrResolveAccount(state, accountId, {
                  mode: 'transfer',
                  targetAccountId: selectedTargetId,
                });
                if (await commitState(res.state, { animateBalance: true })) {
                  close();
                  toastManager.show('Операции перенесены, счёт удалён');
                }
              },
            }),
          ),
        );
      }
    },
  });
}

// ============================================================================
// CUSTOM CATEGORY CREATOR / EDITOR SHEET
// ============================================================================
function openCategoryEditorSheet({ editCatId = null, defaultType = 'expense', onCreated = null } = {}) {
  const existing = editCatId ? state.categories.find((c) => c.id === editCatId) : null;
  let catType = existing?.type || defaultType;
  let selectedIcon = existing?.icon || PICKABLE_CATEGORY_ICONS[0];
  let selectedColor = existing?.color || PICKABLE_COLORS[0];

  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Например, Питомцы',
    value: existing?.name || '',
    maxLength: 32,
  });
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  const typeSeg = el('div', { className: 'segmented' });
  if (!existing) {
    const opts = [{ val: 'expense', label: 'Расход' }, { val: 'income', label: 'Доход' }];
    const renderTypeSeg = () => {
      clearNode(typeSeg);
      opts.forEach((o) => {
        typeSeg.appendChild(
          el('button', {
            type: 'button',
            className: `seg-btn ${catType === o.val ? 'is-active' : ''}`,
            text: o.label,
            onClick: () => {
              catType = o.val;
              renderTypeSeg();
            },
          }),
        );
      });
    };
    renderTypeSeg();
  }

  const iconGrid = el('div', { className: 'wrap-row' });
  const renderIconPickers = () => {
    clearNode(iconGrid);
    PICKABLE_CATEGORY_ICONS.forEach((ic) => {
      iconGrid.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'icon-btn',
            style: {
              borderColor: selectedIcon === ic ? 'var(--color-accent)' : 'var(--border-subtle)',
              backgroundColor: selectedIcon === ic ? 'var(--color-accent-soft)' : 'var(--bg-elevated)',
              color: selectedIcon === ic ? selectedColor : 'var(--text-primary)',
            },
            onClick: () => {
              selectedIcon = ic;
              renderIconPickers();
            },
          },
          icon(ic, 18),
        ),
      );
    });
  };
  renderIconPickers();

  const colorWrap = el('div', { className: 'wrap-row' });
  const renderColors = () => {
    clearNode(colorWrap);
    PICKABLE_COLORS.forEach((col) => {
      colorWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `color-swatch ${selectedColor === col ? 'is-selected' : ''}`,
            'aria-label': `Цвет ${col}`,
            onClick: () => {
              selectedColor = col;
              renderColors();
              renderIconPickers();
            },
          },
          el('span', { className: 'color-swatch-inner', style: { backgroundColor: col } }),
        ),
      );
    });
  };
  renderColors();

  sheetManager.open({
    title: existing ? 'Редактировать категорию' : 'Новая категория',
    renderBody: (body) => {
      if (!existing) body.appendChild(typeSeg);
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Название' }), nameInput));
      body.appendChild(el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Цвет' }), colorWrap));
      body.appendChild(el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Иконка' }), iconGrid));
      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: existing ? 'Сохранить' : 'Создать категорию',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const res = existing
                ? updateCategory(state, existing.id, { name: nameInput.value, icon: selectedIcon, color: selectedColor })
                : createCustomCategory(state, { name: nameInput.value, type: catType, icon: selectedIcon, color: selectedColor });
              if (await commitState(res.state)) {
                close();
                toastManager.show(existing ? 'Категория обновлена' : 'Категория создана');
                if (onCreated && !existing) onCreated(res.category);
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );
      if (existing && existing.isCustom) {
        footer.appendChild(
          el('button', {
            type: 'button',
            className: 'btn-danger',
            text: existing.archived ? 'Восстановить категорию' : 'Архивировать категорию',
            onClick: async () => {
              const res = updateCategory(state, existing.id, { archived: !existing.archived });
              if (await commitState(res.state)) {
                close();
                toastManager.show(existing.archived ? 'Категория восстановлена' : 'Категория скрыта в архив');
              }
            },
          }),
        );
      }
    },
  });
}

// ============================================================================
// ANALYTICS VIEW
// ============================================================================
function renderAnalyticsView() {
  const container = views.analytics;
  clearNode(container);

  const todayYMD = getTodayLocalYMD();
  const data = computeAnalytics(state, analyticsPeriod, todayYMD);
  const { kpis, comparison, series, bounds } = data;
  const anim = state.settings.animations;

  const modePills = el('div', { className: 'chip-scroll' });
  const modes = [
    { id: 'week', label: 'Неделя' },
    { id: 'month', label: 'Месяц' },
    { id: 'quarter', label: 'Квартал' },
    { id: 'year', label: 'Год' },
    { id: 'custom', label: 'Период' },
  ];

  for (const m of modes) {
    modePills.appendChild(
      el('button', {
        type: 'button',
        className: `chip-btn ${analyticsPeriod.mode === m.id ? 'is-active' : ''}`,
        text: m.label,
        onClick: () => {
          analyticsPeriod.mode = m.id;
          renderAnalyticsView();
        },
      }),
    );
  }

  let periodNav = null;
  if (analyticsPeriod.mode === 'custom') {
    periodNav = el(
      'div',
      { className: 'card filter-grid-2' },
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Начало' }),
        el('input', {
          type: 'date',
          className: 'field-input',
          value: analyticsPeriod.startDate,
          onChange: (e) => {
            if (isValidLocalDate(e.target.value)) {
              analyticsPeriod.startDate = e.target.value;
              renderAnalyticsView();
            }
          },
        }),
      ),
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Конец' }),
        el('input', {
          type: 'date',
          className: 'field-input',
          value: analyticsPeriod.endDate,
          onChange: (e) => {
            if (isValidLocalDate(e.target.value)) {
              analyticsPeriod.endDate = e.target.value;
              renderAnalyticsView();
            }
          },
        }),
      ),
    );
  } else {
    const stepPeriod = (dir) => {
      if (analyticsPeriod.mode === 'month') {
        analyticsPeriod.ym = shiftMonth(analyticsPeriod.ym, dir);
      } else if (analyticsPeriod.mode === 'week') {
        const dt = new Date(
          Number(analyticsPeriod.anchorDate.slice(0, 4)),
          Number(analyticsPeriod.anchorDate.slice(5, 7)) - 1,
          Number(analyticsPeriod.anchorDate.slice(8, 10)) + dir * 7,
        );
        analyticsPeriod.anchorDate = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      } else if (analyticsPeriod.mode === 'quarter') {
        const curYM = analyticsPeriod.anchorDate.slice(0, 7);
        analyticsPeriod.anchorDate = `${shiftMonth(curYM, dir * 3)}-15`;
      } else if (analyticsPeriod.mode === 'year') {
        const y = Number(analyticsPeriod.anchorDate.slice(0, 4)) + dir;
        analyticsPeriod.anchorDate = `${String(y).padStart(4, '0')}-06-15`;
      }
      renderAnalyticsView();
    };

    periodNav = el(
      'div',
      { className: 'month-switcher' },
      el('button', { type: 'button', className: 'month-nav-btn', 'aria-label': 'Назад', onClick: () => stepPeriod(-1) }, icon('chevronLeft', 18)),
      el('span', { className: 'month-label-btn', text: bounds.label, style: { cursor: 'default' } }),
      el('button', { type: 'button', className: 'month-nav-btn', 'aria-label': 'Вперёд', onClick: () => stepPeriod(1) }, icon('chevronRight', 18)),
    );
  }

  const fmtDelta = (bps, invertGood = false) => {
    if (bps === null || bps === undefined) return { text: '—', cls: 'text-muted' };
    const good = invertGood ? bps < 0 : bps > 0;
    const bad = invertGood ? bps > 0 : bps < 0;
    return {
      text: `${formatBasisPoints(bps, { showSign: true })} к прошл.`,
      cls: good ? 'text-income' : bad ? 'text-expense' : 'text-muted',
    };
  };

  const kpiCard = (label, valueStr, subStr, valClass = '', subClass = '') =>
    el(
      'div',
      { className: 'metric-card' },
      el('div', { className: 'metric-label', text: label }),
      el('div', { className: `metric-value money ${valClass}`, text: valueStr }),
      el('div', { className: `metric-sub ${subClass}`, text: subStr }),
    );

  const incDelta = fmtDelta(comparison.incomeDeltaBps, false);
  const expDelta = fmtDelta(comparison.expenseDeltaBps, true);
  const avgDailyDelta = fmtDelta(comparison.avgDailyExpenseDeltaBps, true);
  const avgTxDelta = fmtDelta(comparison.avgTxDeltaBps, true);

  const kpiGrid = el(
    'section',
    { className: 'metrics-grid', 'aria-label': 'Ключевые показатели' },
    kpiCard('Общие доходы', fmt(kpis.totalIncome), incDelta.text, 'text-income', incDelta.cls),
    kpiCard('Общие расходы', fmt(kpis.totalExpense), expDelta.text, 'text-expense', expDelta.cls),
    kpiCard(
      'Чистый поток',
      fmt(kpis.netCashFlow, { showSign: true }),
      `${fmt(comparison.netCashFlowDelta, { showSign: true })} к прошл.`,
      kpis.netCashFlow > 0 ? 'text-income' : kpis.netCashFlow < 0 ? 'text-expense' : '',
    ),
    kpiCard('Ср. расход в день', fmt(kpis.avgDailyExpense), avgDailyDelta.text, '', avgDailyDelta.cls),
    kpiCard('Средний размер траты', fmt(kpis.avgTransactionAmount), avgTxDelta.text, '', avgTxDelta.cls),
    kpiCard(
      'Количество операций',
      String(kpis.transactionCount),
      `${comparison.txCountDelta >= 0 ? '+' : '\u2212'}${Math.abs(comparison.txCountDelta)} к прошл.`,
    ),
    kpiCard(
      'Топ категория',
      kpis.topCategory ? kpis.topCategory.name : 'Нет данных',
      kpis.topCategory ? `${fmt(kpis.topCategory.amount)} (${formatBasisPoints(kpis.topCategory.shareBps)})` : 'Нет расходов',
    ),
    kpiCard(
      'Макс. расход',
      kpis.maxExpense ? fmt(kpis.maxExpense.amount) : 'Нет данных',
      kpis.maxExpense ? kpis.maxExpense.categoryName : '—',
    ),
    kpiCard(
      'Норма сбережений',
      kpis.totalIncome ? formatBasisPoints(kpis.savingsRateBps) : 'Нет данных',
      kpis.totalIncome ? 'от общих доходов' : 'Нужны доходы за период',
      kpis.savingsRateBps !== null && kpis.savingsRateBps >= 0 ? 'text-income' : kpis.savingsRateBps !== null ? 'text-expense' : '',
    ),
  );

  // 6 Interactive Charts
  const donutSlot = el('div');
  const dailyBarsSlot = el('div');
  const cumLineSlot = el('div');
  const monthlySlot = el('div');
  const hbarsSlot = el('div');
  const heatmapSlot = el('div');

  renderExpenseDonutChart(donutSlot, series.categoryDonutSeries, kpis.totalExpense, fmt, anim);
  renderDailyExpensesBarChart(dailyBarsSlot, series.dailyExpenseSeries, kpis.avgDailyExpense, fmt, anim);
  renderCumulativeBalanceChart(cumLineSlot, series.cumulativeBalanceSeries, fmt, anim);
  renderMonthlyComparisonChart(monthlySlot, series.monthlyComparisonSeries, fmt, anim);
  renderCategoryHorizontalBars(hbarsSlot, series.categoryBarsSeries, fmt, anim);
  renderCalendarHeatmap(heatmapSlot, series.calendarHeatmapSeries, fmt, anim);

  // Local Insights
  const insights = generateFinancialInsights(data, state, todayYMD);
  const insightsSection = el(
    'section',
    { className: 'card stack-sm', 'aria-label': 'Финансовые выводы' },
    el(
      'div',
      { className: 'row-gap' },
      icon('sparkles', 18, 'text-accent'),
      el('h2', { className: 'section-title', text: 'Финансовые выводы' }),
    ),
    ...insights.map((ins) =>
      el(
        'div',
        { className: `insight-card is-${ins.tone}` },
        el('div', { className: 'insight-title', text: ins.title }),
        el('div', { className: 'insight-text', text: ins.text }),
      ),
    ),
  );

  container.appendChild(
    el('div', { className: 'top-bar' }, el('h1', { className: 'greeting-title', text: 'Аналитика' })),
  );
  container.appendChild(modePills);
  container.appendChild(periodNav);
  container.appendChild(kpiGrid);
  container.appendChild(donutSlot);
  container.appendChild(dailyBarsSlot);
  container.appendChild(cumLineSlot);
  container.appendChild(monthlySlot);
  container.appendChild(hbarsSlot);
  container.appendChild(heatmapSlot);
  container.appendChild(insightsSection);
}

// ============================================================================
// PLANNING VIEW (Budgets, Pace Forecast, Goals, Recurring Payments)
// ============================================================================
function renderPlanningView() {
  const container = views.planning;
  clearNode(container);

  const todayYMD = getTodayLocalYMD();
  const budget = computeMonthlyBudgetStatus(state, selectedYM, todayYMD);
  const forecast = computeExpenseForecast(state, selectedYM, todayYMD);

  const monthBar = el(
    'div',
    { className: 'month-switcher' },
    el('button', {
      type: 'button',
      className: 'month-nav-btn',
      'aria-label': 'Предыдущий месяц',
      onClick: () => {
        selectedYM = shiftMonth(selectedYM, -1);
        renderPlanningView();
      },
    }, icon('chevronLeft', 18)),
    el('button', {
      type: 'button',
      className: 'month-label-btn',
      onClick: () =>
        openMonthYearPicker(selectedYM, (ym) => {
          selectedYM = ym;
          renderPlanningView();
        }),
    }, icon('calendar', 16), getMonthRangeLabel(selectedYM)),
    el('button', {
      type: 'button',
      className: 'month-nav-btn',
      'aria-label': 'Следующий месяц',
      onClick: () => {
        selectedYM = shiftMonth(selectedYM, 1);
        renderPlanningView();
      },
    }, icon('chevronRight', 18)),
  );

  // 1. Monthly Budget Card
  const budgetCard = el('section', { className: 'card stack-md', 'aria-label': 'Месячный бюджет' });
  budgetCard.appendChild(
    el(
      'div',
      { className: 'row-between' },
      el('h2', { className: 'section-title', text: 'Месячный бюджет' }),
      el('button', {
        type: 'button',
        className: 'text-action-btn',
        text: budget.overallLimit > 0 ? 'Изменить' : 'Установить',
        onClick: () => openBudgetEditorSheet(selectedYM),
      }),
    ),
  );

  if (budget.overallLimit === 0 && budget.categories.filter((c) => c.limit > 0).length === 0) {
    budgetCard.appendChild(
      el(
        'div',
        { className: 'empty-state', style: { padding: '18px' } },
        el('p', { className: 'empty-desc', text: `Установите общий лимит или лимиты по категориям на ${getMonthRangeLabel(selectedYM)}.` }),
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Настроить бюджет',
          onClick: () => openBudgetEditorSheet(selectedYM),
        }),
      ),
    );
  } else {
    if (budget.status === 'warning') {
      budgetCard.appendChild(
        el('div', { className: 'delta-pill is-warning' }, icon('alert', 14), `Использовано ${formatBasisPoints(budget.usageBps)} бюджета — приближение к лимиту`),
      );
    } else if (budget.status === 'exceeded') {
      budgetCard.appendChild(
        el('div', { className: 'delta-pill is-negative' }, icon('alert', 14), `Перерасход бюджета на ${fmt(Math.abs(budget.remaining))}`),
      );
    }

    if (budget.overallLimit > 0) {
      const pct = Math.min(100, Math.round((budget.usageBps ?? 10000) / 100));
      budgetCard.appendChild(
        el(
          'div',
          { className: 'stack-xs' },
          el(
            'div',
            { className: 'row-between' },
            el('span', { className: 'metric-label', text: 'Общий лимит' }),
            el('span', { className: 'money', style: { fontWeight: '700' }, text: `${fmt(budget.spent)} / ${fmt(budget.overallLimit)}` }),
          ),
          el('div', { className: 'progress-track' }, el('div', { className: `progress-fill is-${budget.status}`, style: { width: `${pct}%` } })),
          el(
            'div',
            { className: 'row-between', style: { fontSize: '12px', color: 'var(--text-secondary)' } },
            el('span', { className: 'money', text: budget.remaining >= 0 ? `Осталось: ${fmt(budget.remaining)}` : `Перерасход: ${fmt(Math.abs(budget.remaining))}` }),
            el('span', { className: 'money', text: `${formatBasisPoints(budget.usageBps)} · ${budget.daysRemaining} дн. до конца` }),
          ),
          budget.safeDailyAllowance !== null
            ? el('div', { className: 'metric-sub money', text: `Допустимый расход: ${fmt(budget.safeDailyAllowance)} / день` })
            : null,
        ),
      );
    }

    const catWithLimits = budget.categories.filter((c) => c.limit > 0);
    if (catWithLimits.length > 0) {
      const catList = el('div', { className: 'stack-sm' });
      for (const c of catWithLimits) {
        const pct = Math.min(100, Math.round((c.usageBps ?? 10000) / 100));
        catList.appendChild(
          el(
            'div',
            { className: 'stack-xs' },
            el(
              'div',
              { className: 'row-between', style: { fontSize: '13px' } },
              el('span', { style: { fontWeight: '600' }, text: c.name }),
              el('span', {
                className: `money ${c.status === 'exceeded' ? 'text-expense' : c.status === 'warning' ? 'text-warning' : ''}`,
                text: `${fmt(c.spent)} / ${fmt(c.limit)}`,
              }),
            ),
            el('div', { className: 'progress-track', style: { height: '7px' } }, el('div', { className: `progress-fill is-${c.status}`, style: { width: `${pct}%` } })),
          ),
        );
      }
      budgetCard.appendChild(catList);
    }
  }

  // 2. Pace Forecast Card
  const forecastCard = el('section', { className: 'card stack-sm', 'aria-label': 'Прогноз расходов' });
  forecastCard.appendChild(el('h2', { className: 'section-title', text: 'Прогноз расходов к концу месяца' }));

  if (!forecast.available) {
    forecastCard.appendChild(el('p', { className: 'text-muted', style: { margin: 0, fontSize: '13.5px' }, text: forecast.reason }));
  } else {
    forecastCard.appendChild(
      el(
        'div',
        { className: 'metrics-grid' },
        el('div', { className: 'metric-card', style: { background: 'var(--bg-elevated)' } }, el('div', { className: 'metric-label', text: 'Текущий темп' }), el('div', { className: 'metric-value money', text: `${fmt(forecast.currentDailyPace)}/д` })),
        el('div', { className: 'metric-card', style: { background: 'var(--bg-elevated)' } }, el('div', { className: 'metric-label', text: 'Оценка на месяц' }), el('div', { className: `metric-value money ${forecast.projectedDeficit > 0 ? 'text-expense' : ''}`, text: fmt(forecast.projectedTotal) })),
      ),
    );
    if (forecast.budgetLimit > 0) {
      forecastCard.appendChild(
        el(
          'div',
          { className: `insight-card ${forecast.projectedDeficit > 0 ? 'is-warning' : 'is-positive'}` },
          el('div', {
            className: 'insight-title',
            text: forecast.projectedDeficit > 0
              ? `Вероятный дефицит: ${fmt(forecast.projectedDeficit)}`
              : 'Текущий темп укладывается в бюджет',
          }),
          el('div', {
            className: 'insight-text',
            text: forecast.projectedDeficit > 0 && forecast.requiredDailyReduction > 0
              ? `Чтобы остаться в лимите, нужно сократить ежедневные траты примерно на ${fmt(forecast.requiredDailyReduction)} в день.`
              : 'При сохранении текущего темпа лимит месяца не будет превышен.',
          }),
        ),
      );
    }
    forecastCard.appendChild(el('p', { className: 'metric-sub', style: { margin: 0, whiteSpace: 'normal' }, text: forecast.disclaimer }));
  }

  // 3. Financial Goals
  const goalsSection = el('section', { className: 'stack-sm', 'aria-label': 'Финансовые цели' });
  goalsSection.appendChild(
    el(
      'div',
      { className: 'section-header' },
      el('h2', { className: 'section-title', text: 'Финансовые цели' }),
      el('button', { type: 'button', className: 'text-action-btn', text: '+ Цель', onClick: () => openGoalEditorSheet(null) }),
    ),
  );

  if (state.goals.length === 0) {
    goalsSection.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('p', { className: 'empty-desc', text: 'Создайте финансовую цель: ноутбук, обучение, финансовая подушка или крупная покупка.' }),
        el('button', { type: 'button', className: 'btn-secondary', text: 'Создать цель', onClick: () => openGoalEditorSheet(null) }),
      ),
    );
  } else {
    for (const goal of state.goals) {
      const gs = computeGoalStatus(goal, state, todayYMD);
      const pct = Math.min(100, Math.round(gs.progressBps / 100));
      const historyBox = el('div', { className: 'stack-xs', hidden: true });
      if (gs.history.length > 0) {
        for (const h of gs.history.slice(0, 8)) {
          historyBox.appendChild(
            el(
              'div',
              { className: 'row-between', style: { fontSize: '12px', padding: '4px 0', borderTop: '1px solid var(--border-subtle)' } },
              el('span', { className: 'text-muted', text: `${formatHumanDateRU(h.date, { todayYMD })} · ${h.comment}` }),
              el('span', { className: `money ${h.amount < 0 ? 'text-expense' : 'text-income'}`, text: fmt(h.amount, { showSign: true }) }),
            ),
          );
        }
      }

      goalsSection.appendChild(
        el(
          'div',
          { className: 'card stack-sm' },
          el(
            'div',
            { className: 'row-between' },
            el(
              'div',
              { className: 'stack-xs', style: { gap: '2px', minWidth: 0 } },
              el('div', { style: { fontSize: '16px', fontWeight: '700' }, text: goal.name }),
              el('div', {
                className: 'metric-sub',
                text: gs.linkedAccount
                  ? `Привязана к «${gs.linkedAccount.name}» (перевод без двойного учёта)`
                  : 'Отдельный учёт накоплений',
              }),
            ),
            el('span', { className: `delta-pill ${gs.isCompleted ? 'is-positive' : ''} money`, text: formatBasisPoints(gs.progressBps, { decimals: 0 }) }),
          ),
          el('div', { className: 'progress-track' }, el('div', { className: 'progress-fill is-ok', style: { width: `${pct}%`, backgroundColor: goal.color } })),
          el(
            'div',
            { className: 'row-between', style: { fontSize: '13px' } },
            el('span', { className: 'money', style: { fontWeight: '700' }, text: `${fmt(gs.savedAmount)} / ${fmt(goal.targetAmount)}` }),
            el('span', { className: 'text-muted money', text: gs.remainingAmount > 0 ? `Осталось: ${fmt(gs.remainingAmount)}` : 'Цель достигнута!' }),
          ),
          goal.targetDate || gs.requiredMonthlyContribution !== null
            ? el('div', {
                className: 'metric-sub money',
                text: `${goal.targetDate ? `Срок: ${formatHumanDateRU(goal.targetDate, { relative: false })}` : ''}${gs.requiredMonthlyContribution > 0 ? ` · Взнос: ~${fmt(gs.requiredMonthlyContribution)}/мес` : ''}`,
              })
            : null,
          el(
            'div',
            { className: 'row-gap' },
            el('button', {
              type: 'button',
              className: 'btn-secondary',
              style: { flex: 1 },
              text: 'Пополнить',
              onClick: () => openGoalContributionSheet(goal.id),
            }),
            gs.history.length > 0
              ? el('button', {
                  type: 'button',
                  className: 'btn-secondary',
                  text: `История (${gs.history.length})`,
                  onClick: () => {
                    historyBox.hidden = !historyBox.hidden;
                  },
                })
              : null,
            el('button', {
              type: 'button',
              className: 'icon-btn',
              'aria-label': `Редактировать цель ${goal.name}`,
              onClick: () => openGoalEditorSheet(goal.id),
            }, icon('edit', 17)),
          ),
          historyBox,
        ),
      );
    }
  }

  // 4. Recurring Obligations
  const recSection = el('section', { className: 'stack-sm', 'aria-label': 'Регулярные платежи' });
  recSection.appendChild(
    el(
      'div',
      { className: 'section-header' },
      el('h2', { className: 'section-title', text: 'Регулярные платежи' }),
      el('button', { type: 'button', className: 'text-action-btn', text: '+ Платёж', onClick: () => openRecurringEditorSheet(null) }),
    ),
  );

  const freqLabel = { weekly: 'Еженедельно', monthly: 'Ежемесячно', quarterly: 'Раз в квартал', yearly: 'Ежегодно' };

  if (state.recurring.length === 0) {
    recSection.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('p', { className: 'empty-desc', text: 'Добавьте подписки, рассрочки, кредиты или оплату обучения. Средства списываются только по вашему подтверждению.' }),
        el('button', { type: 'button', className: 'btn-secondary', text: 'Добавить обязательство', onClick: () => openRecurringEditorSheet(null) }),
      ),
    );
  } else {
    for (const item of state.recurring) {
      const st = getRecurringStatus(item, todayYMD);
      const pillClass = st.status === 'overdue' ? 'is-negative' : st.status === 'due_today' || st.status === 'due_soon' ? 'is-warning' : '';
      const acc = state.accounts.find((a) => a.id === item.accountId);

      recSection.appendChild(
        el(
          'div',
          { className: 'card stack-sm' },
          el(
            'div',
            { className: 'row-between' },
            el(
              'div',
              { className: 'stack-xs', style: { gap: '2px', minWidth: 0 } },
              el('div', { style: { fontSize: '15.5px', fontWeight: '700' }, text: item.title }),
              el('div', {
                className: 'metric-sub',
                text: `${freqLabel[item.frequency] || item.frequency} · ${formatHumanDateRU(item.nextDueDate, { relative: false })} · ${acc?.name || ''}`,
              }),
            ),
            el('div', { className: `money ${item.type === 'income' ? 'text-income' : 'text-expense'}`, style: { fontWeight: '700' }, text: fmt(item.amount) }),
          ),
          el(
            'div',
            { className: 'row-between' },
            el('span', { className: `delta-pill ${pillClass}`, text: st.label }),
            el(
              'div',
              { className: 'row-gap' },
              item.active
                ? el('button', {
                    type: 'button',
                    className: 'btn-secondary',
                    text: 'Подтвердить оплату',
                    onClick: () => {
                      openConfirmDialog(dialogRoot, {
                        title: `Подтвердить платёж «${item.title}»?`,
                        message: `Будет создана операция на сумму ${fmt(item.amount)} со счёта «${acc?.name || ''}», а дата следующего платежа сдвинется вперёд.`,
                        confirmLabel: 'Оплатить сейчас',
                      }).then(async (ok) => {
                        if (!ok) return;
                        try {
                          const res = confirmRecurringPayment(state, item.id, todayYMD);
                          if (!await commitState(res.state, { animateBalance: true })) return;
                          toastManager.show('Платёж подтверждён и записан в операции');
                        } catch (err) {
                          toastManager.show(err.message);
                        }
                      });
                    },
                  })
                : null,
              el('button', {
                type: 'button',
                className: 'icon-btn',
                'aria-label': `Изменить ${item.title}`,
                onClick: () => openRecurringEditorSheet(item.id),
              }, icon('edit', 17)),
            ),
          ),
        ),
      );
    }
  }

  container.appendChild(el('div', { className: 'top-bar' }, el('h1', { className: 'greeting-title', text: 'Планирование' })));
  container.appendChild(monthBar);
  container.appendChild(budgetCard);
  container.appendChild(forecastCard);
  container.appendChild(goalsSection);
  container.appendChild(recSection);
}

function openBudgetEditorSheet(ym) {
  const currentEntry = state.budgets[ym] || { overallLimit: 0, categoryLimits: {} };
  const overallInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    className: 'field-input money',
    placeholder: '0 (без общего лимита)',
    value: currentEntry.overallLimit > 0 ? formatTyiynForInput(currentEntry.overallLimit) : '',
  });
  const expCats = state.categories.filter((c) => !c.archived && c.type === 'expense');
  const catInputs = new Map();
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  sheetManager.open({
    title: `Бюджет на ${getMonthRangeLabel(ym)}`,
    renderBody: (body) => {
      body.appendChild(
        el(
          'div',
          { className: 'field-group' },
          el('label', { className: 'field-label', text: 'Общий месячный лимит расходов (сом)' }),
          overallInput,
        ),
      );
      body.appendChild(el('span', { className: 'field-label', text: 'Лимиты по категориям (необязательно)' }));
      for (const cat of expCats) {
        const existingLim = currentEntry.categoryLimits?.[cat.id] || 0;
        const inp = el('input', {
          type: 'text',
          inputmode: 'decimal',
          className: 'field-input money',
          placeholder: '0',
          value: existingLim > 0 ? formatTyiynForInput(existingLim) : '',
        });
        catInputs.set(cat.id, inp);
        body.appendChild(
          el(
            'div',
            { className: 'row-between', style: { gap: '10px' } },
            el('span', { style: { flex: '1', fontSize: '13.5px', fontWeight: '600' }, text: cat.name }),
            el('div', { style: { width: '135px' } }, inp),
          ),
        );
      }
      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Сохранить бюджет',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const catLimits = {};
              for (const [cid, inp] of catInputs.entries()) {
                if (inp.value.trim()) {
                  catLimits[cid] = inp.value.trim();
                }
              }
              const res = setMonthlyBudget(state, ym, {
                overallLimit: overallInput.value.trim() || '0',
                categoryLimits: catLimits,
              });
              if (await commitState(res.state)) {
                close();
                toastManager.show('Бюджет обновлён');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );
    },
  });
}

function openGoalEditorSheet(goalId = null) {
  const existing = goalId ? state.goals.find((g) => g.id === goalId) : null;
  const savingsAccounts = state.accounts.filter((a) => (!a.archived && a.type === 'savings') || a.id === existing?.linkedAccountId);
  let selectedColor = existing?.color || '#A69BFF';

  const nameInput = el('input', { type: 'text', className: 'field-input', placeholder: 'Например, Ноутбук', value: existing?.name || '', maxLength: 60 });
  const targetInput = el('input', { type: 'text', inputmode: 'decimal', className: 'field-input money', placeholder: '85 000,00', value: existing ? formatTyiynForInput(existing.targetAmount) : '' });
  const initInput = el('input', { type: 'text', inputmode: 'decimal', className: 'field-input money', placeholder: '0', value: existing ? formatTyiynForInput(existing.initialSaved) : '0' });
  const dateInput = el('input', { type: 'date', className: 'field-input', value: existing?.targetDate || '' });
  const accSel = el(
    'select',
    { className: 'field-select' },
    el('option', { value: '', text: 'Не привязывать к счёту', selected: !existing?.linkedAccountId }),
    ...savingsAccounts.map((a) => el('option', { value: a.id, text: a.name, selected: existing?.linkedAccountId === a.id })),
  );
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  const colorRow = el('div', { className: 'wrap-row' });
  const renderColors = () => {
    clearNode(colorRow);
    PICKABLE_COLORS.slice(0, 6).forEach((col) => {
      colorRow.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `color-swatch ${selectedColor === col ? 'is-selected' : ''}`,
            onClick: () => {
              selectedColor = col;
              renderColors();
            },
          },
          el('span', { className: 'color-swatch-inner', style: { backgroundColor: col } }),
        ),
      );
    });
  };
  renderColors();

  sheetManager.open({
    title: existing ? 'Редактировать цель' : 'Новая финансовая цель',
    renderBody: (body) => {
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Название цели' }), nameInput));
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Целевая сумма' }), targetInput),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Уже накоплено' }), initInput),
        ),
      );
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Желаемая дата (необяз.)' }), dateInput));
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Привязка к накопительному счёту' }), accSel));
      body.appendChild(el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Цвет' }), colorRow));
      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: existing ? 'Сохранить цель' : 'Создать цель',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const payload = {
                name: nameInput.value,
                targetAmount: targetInput.value,
                initialSaved: initInput.value.trim() || '0',
                linkedAccountId: accSel.value || null,
                targetDate: dateInput.value,
                color: selectedColor,
              };
              const res = existing ? updateGoal(state, existing.id, payload) : createGoal(state, payload);
              if (await commitState(res.state)) {
                close();
                toastManager.show(existing ? 'Цель обновлена' : 'Цель создана');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );
      if (existing) {
        footer.appendChild(
          el('button', {
            type: 'button',
            className: 'btn-danger',
            text: 'Удалить цель',
            onClick: async () => {
              const res = deleteGoal(state, existing.id);
              if (await commitState(res.state)) {
                close();
                toastManager.show('Цель удалена');
              }
            },
          }),
        );
      }
    },
  });
}

function openGoalContributionSheet(goalId) {
  const goal = state.goals.find((g) => g.id === goalId);
  if (!goal) return;
  const sourceAccs = state.accounts.filter((a) => !a.archived && a.id !== goal.linkedAccountId);

  if (goal.linkedAccountId && sourceAccs.length === 0) {
    toastManager.show('Нужен другой активный счёт для внутреннего перевода на цель');
    return;
  }

  const amtInput = el('input', { type: 'text', inputmode: 'decimal', className: 'amount-input', placeholder: '0,00' });
  const commentInput = el('input', { type: 'text', className: 'field-input', placeholder: 'Комментарий', value: `Пополнение «${goal.name}»` });
  const dateInput = el('input', { type: 'date', className: 'field-input', value: getTodayLocalYMD() });
  const srcSel = goal.linkedAccountId
    ? el('select', { className: 'field-select' }, ...sourceAccs.map((a) => el('option', { value: a.id, text: a.name })))
    : null;
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  sheetManager.open({
    title: `Пополнить «${goal.name}»`,
    renderBody: (body) => {
      body.appendChild(
        el('div', { className: 'amount-hero-box' }, amtInput, el('span', { className: 'amount-currency-tag', text: state.settings.currencySymbol || 'сом' })),
      );
      if (srcSel) {
        body.appendChild(
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Списать со счёта (внутренний перевод)' }), srcSel),
        );
      }
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дата' }), dateInput));
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Комментарий' }), commentInput));
      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Пополнить цель',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const res = contributeToGoal(state, goal.id, {
                amount: amtInput.value,
                fromAccountId: srcSel ? srcSel.value : null,
                date: dateInput.value,
                comment: commentInput.value,
              });
              if (await commitState(res.state, { animateBalance: true })) {
                close();
                toastManager.show('Цель пополнена');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );
    },
  });
}

function openRecurringEditorSheet(recId = null) {
  const activeAccounts = state.accounts.filter((a) => !a.archived);
  if (activeAccounts.length === 0) {
    toastManager.show('Сначала создайте счёт');
    return;
  }
  const existing = recId ? state.recurring.find((r) => r.id === recId) : null;
  let recType = existing?.type || 'expense';

  const titleInput = el('input', { type: 'text', className: 'field-input', placeholder: 'Например, Подписка Яндекс', value: existing?.title || '', maxLength: 60 });
  const amtInput = el('input', { type: 'text', inputmode: 'decimal', className: 'field-input money', placeholder: '0,00', value: existing ? formatTyiynForInput(existing.amount) : '' });
  const kindSel = el(
    'select',
    { className: 'field-select' },
    el('option', { value: 'subscription', text: 'Подписка', selected: existing?.kind === 'subscription' }),
    el('option', { value: 'installment', text: 'Рассрочка', selected: existing?.kind === 'installment' }),
    el('option', { value: 'loan', text: 'Кредитный платёж', selected: existing?.kind === 'loan' }),
    el('option', { value: 'tuition', text: 'Оплата обучения', selected: existing?.kind === 'tuition' }),
    el('option', { value: 'other', text: 'Другое обязательство', selected: !existing || existing.kind === 'other' }),
  );
  const freqSel = el(
    'select',
    { className: 'field-select' },
    el('option', { value: 'monthly', text: 'Ежемесячно', selected: !existing || existing.frequency === 'monthly' }),
    el('option', { value: 'weekly', text: 'Еженедельно', selected: existing?.frequency === 'weekly' }),
    el('option', { value: 'quarterly', text: 'Раз в квартал', selected: existing?.frequency === 'quarterly' }),
    el('option', { value: 'yearly', text: 'Ежегодно', selected: existing?.frequency === 'yearly' }),
  );
  const accSel = el(
    'select',
    { className: 'field-select' },
    ...activeAccounts.map((a) => el('option', { value: a.id, text: a.name, selected: existing?.accountId === a.id })),
  );
  const catSel = el('select', { className: 'field-select' });
  const dateInput = el('input', { type: 'date', className: 'field-input', value: existing?.nextDueDate || getTodayLocalYMD() });
  const commentInput = el('input', { type: 'text', className: 'field-input', placeholder: 'Заметка', value: existing?.comment || '' });
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  function refillCats() {
    clearNode(catSel);
    const cats = state.categories.filter((c) => !c.archived && c.type === recType);
    for (const c of cats) {
      catSel.appendChild(el('option', { value: c.id, text: c.name, selected: existing?.categoryId === c.id }));
    }
  }
  refillCats();

  const typeSeg = el('div', { className: 'segmented' });
  const renderTypeSeg = () => {
    clearNode(typeSeg);
    [{ val: 'expense', label: 'Расход' }, { val: 'income', label: 'Доход' }].forEach((o) => {
      typeSeg.appendChild(
        el('button', {
          type: 'button',
          className: `seg-btn ${recType === o.val ? 'is-active' : ''}`,
          text: o.label,
          onClick: () => {
            recType = o.val;
            renderTypeSeg();
            refillCats();
          },
        }),
      );
    });
  };
  renderTypeSeg();

  sheetManager.open({
    title: existing ? 'Редактировать регулярный платёж' : 'Новый регулярный платёж',
    renderBody: (body) => {
      body.appendChild(typeSeg);
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Название' }), titleInput));
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Сумма' }), amtInput),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Вид' }), kindSel),
        ),
      );
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Категория' }), catSel),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Счёт' }), accSel),
        ),
      );
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Периодичность' }), freqSel),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Ближайшая дата' }), dateInput),
        ),
      );
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Комментарий' }), commentInput));
      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: existing ? 'Сохранить' : 'Добавить платёж',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const payload = {
                title: titleInput.value,
                kind: kindSel.value,
                amount: amtInput.value,
                type: recType,
                categoryId: catSel.value,
                accountId: accSel.value,
                frequency: freqSel.value,
                nextDueDate: dateInput.value,
                comment: commentInput.value,
              };
              const res = existing ? updateRecurring(state, existing.id, payload) : createRecurring(state, payload);
              if (await commitState(res.state)) {
                close();
                toastManager.show(existing ? 'Регулярный платёж обновлён' : 'Регулярный платёж добавлен');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );
      if (existing) {
        footer.appendChild(
          el('button', {
            type: 'button',
            className: 'btn-danger',
            text: 'Удалить',
            onClick: async () => {
              const res = deleteRecurring(state, existing.id);
              if (await commitState(res.state)) {
                close();
                toastManager.show('Регулярный платёж удалён');
              }
            },
          }),
        );
      }
    },
  });
}

// ============================================================================
// SETTINGS VIEW (Preferences, Accounts, Categories, CSV/JSON, PWA, Reset)
// ============================================================================
function renderSettingsView() {
  const container = views.settings;
  clearNode(container);

  const makeSwitch = (isOn, onToggle, labelText) =>
    el(
      'button',
      {
        type: 'button',
        className: `switch-btn ${isOn ? 'is-on' : ''}`,
        role: 'switch',
        'aria-checked': isOn ? 'true' : 'false',
        'aria-label': labelText,
        onClick: () => {
          haptic(8, state.settings.animations);
          onToggle();
        },
      },
      el('span', { className: 'switch-track' }, el('span', { className: 'switch-thumb' })),
    );

  // 1. Profile & Display
  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    value: state.settings.userName || '',
    placeholder: 'Ваше имя',
    maxLength: 40,
    onChange: (e) => updateSettings({ userName: e.target.value.trim() }),
  });

  const currencySel = el(
    'select',
    {
      className: 'field-select',
      onChange: (e) => {
        const [code, symbol] = e.target.value.split('|');
        updateSettings({ currencyCode: code, currencySymbol: symbol });
      },
    },
    ...[
      ['KGS', 'сом', 'Кыргызский сом (сом)'],
      ['RUB', '₽', 'Российский рубль (₽)'],
      ['USD', '$', 'Доллар США ($)'],
      ['EUR', '€', 'Евро (€)'],
      ['KZT', '₸', 'Тенге (₸)'],
    ].map(([code, sym, label]) =>
      el('option', { value: `${code}|${sym}`, text: label, selected: state.settings.currencySymbol === sym }),
    ),
  );

  const decSel = el(
    'select',
    {
      className: 'field-select',
      onChange: (e) => updateSettings({ decimalMode: e.target.value }),
    },
    el('option', { value: 'always', text: 'Всегда показывать (,00)', selected: state.settings.decimalMode === 'always' }),
    el('option', { value: 'auto', text: 'Только если есть тыйыны', selected: state.settings.decimalMode === 'auto' }),
    el('option', { value: 'hide', text: 'Скрывать дробную часть', selected: state.settings.decimalMode === 'hide' }),
  );

  const weekStartSel = el(
    'select',
    {
      className: 'field-select',
      onChange: (e) => updateSettings({ firstDayOfWeek: Number(e.target.value) }),
    },
    el('option', { value: '1', text: 'Понедельник', selected: state.settings.firstDayOfWeek === 1 }),
    el('option', { value: '0', text: 'Воскресенье', selected: state.settings.firstDayOfWeek === 0 }),
  );

  const themeSel = el(
    'select',
    {
      className: 'field-select',
      onChange: (e) => updateSettings({ theme: e.target.value }),
    },
    el('option', { value: 'dark', text: 'Тёмная', selected: state.settings.theme === 'dark' }),
    el('option', { value: 'light', text: 'Светлая', selected: state.settings.theme === 'light' }),
    el('option', { value: 'system', text: 'Как в системе', selected: state.settings.theme === 'system' }),
  );

  const prefsCard = el(
    'section',
    { className: 'card stack-md', 'aria-label': 'Основные настройки' },
    el('h2', { className: 'section-title', text: 'Персонализация' }),
    el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Имя пользователя' }), nameInput),
    el(
      'div',
      { className: 'filter-grid-2' },
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Валюта' }), currencySel),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дробная часть' }), decSel),
    ),
    el(
      'div',
      { className: 'filter-grid-2' },
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Начало недели' }), weekStartSel),
      el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Тема' }), themeSel),
    ),
    el(
      'div',
      { className: 'row-between' },
      el('span', { style: { fontWeight: '600' }, text: 'Плавные анимации и виброотклик' }),
      makeSwitch(state.settings.animations, () => updateSettings({ animations: !state.settings.animations }), 'Анимации'),
    ),
    el(
      'div',
      { className: 'row-between' },
      el('span', { style: { fontWeight: '600' }, text: 'Скрывать суммы на экране' }),
      makeSwitch(state.settings.hideAmounts, () => updateSettings({ hideAmounts: !state.settings.hideAmounts }), 'Конфиденциальность'),
    ),
    el(
      'div',
      { className: 'row-between' },
      el('div', { className: 'stack-xs', style: { gap: '2px' } }, el('span', { style: { fontWeight: '600' }, text: 'Демонстрационный режим' }), el('span', { className: 'metric-sub', text: 'Отдельная песочница с примерами' })),
      makeSwitch(demoActive, async () => {
        if (demoActive) {
          const restored = await writeProfile(disableDemoMode);
          if (restored) exitDemo(restored);
          return;
        }
        const res = await writeProfile(enableDemoMode);
        if (!res) return;
        if (!res.ok) { toastManager.show(res.message); return; }
        state = res.state;
        demoActive = true;
        toastManager.show('Демо-режим включён');
        lastRenderedTotalBalance = null;
        applyThemeAndPrefs();
        renderAll();
      }, 'Демонстрационный режим'),
    ),
  );

  // 2. Accounts Manager
  const accountsGroup = el('div', { className: 'settings-group' });
  for (const acc of state.accounts) {
    const m = computeAccountMetrics(acc, state.transactions);
    accountsGroup.appendChild(
      el(
        'div',
        { className: 'settings-row' },
        el(
          'div',
          { className: 'row-gap', style: { minWidth: 0, flex: 1 } },
          el('span', { className: 'icon-badge', style: { backgroundColor: `${acc.color}22`, color: acc.color } }, icon(acc.icon, 16)),
          el(
            'div',
            { className: 'settings-row-meta' },
            el('div', { className: 'settings-row-title', text: acc.archived ? `${acc.name} (архив)` : acc.name }),
            el('div', { className: 'settings-row-sub money', text: `${fmt(m.currentBalance)} · ${m.txCount} опер.` }),
          ),
        ),
        acc.archived
          ? el('button', {
              type: 'button',
              className: 'btn-secondary',
              text: 'Восстановить',
              onClick: async () => {
                const res = updateAccount(state, acc.id, { archived: false });
                if (!await commitState(res.state, { animateBalance: true })) return;
                toastManager.show('Счёт восстановлен из архива');
              },
            })
          : el('button', {
              type: 'button',
              className: 'icon-btn',
              'aria-label': `Редактировать счёт ${acc.name}`,
              onClick: () => openAccountEditorSheet(acc.id),
            }, icon('edit', 17)),
      ),
    );
  }

  // 3. Categories Manager
  const categoriesGroup = el('div', { className: 'settings-group' });
  for (const cat of state.categories) {
    categoriesGroup.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'settings-row',
          onClick: () => openCategoryEditorSheet({ editCatId: cat.id }),
        },
        el(
          'div',
          { className: 'row-gap', style: { minWidth: 0, flex: 1 } },
          el('span', { className: 'icon-badge', style: { backgroundColor: `${cat.color}22`, color: cat.color } }, icon(cat.icon, 16)),
          el(
            'div',
            { className: 'settings-row-meta' },
            el('div', { className: 'settings-row-title', text: cat.archived ? `${cat.name} (скрыта)` : cat.name }),
            el('div', { className: 'settings-row-sub', text: `${cat.type === 'income' ? 'Доход' : 'Расход'}${cat.isCustom ? ' · своя' : ''}` }),
          ),
        ),
        icon('edit', 16, 'text-muted'),
      ),
    );
  }

  // 4. Data Management, Backup, CSV, PWA Install, Reset
  const usage = getStorageUsageInfo();
  const usedKB = Math.max(1, Math.round(usage.usedBytes / 1024));
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

  const jsonFileInput = el('input', {
    type: 'file',
    accept: '.json,application/json',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const text = await file.text();
      openBackupRestorePreviewSheet(text);
    },
  });

  const csvFileInput = el('input', {
    type: 'file',
    accept: '.csv,.txt,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (/\.xlsx?$/i.test(file.name)) openMBankImportSheet(await readMBankFile(file));
        else openCSVImportSheet(await file.text());
      } catch (error) {
        toastManager.show(error.message || 'Не удалось открыть выписку');
      }
    },
  });

  const dataGroup = el(
    'div',
    { className: 'settings-group' },
    el(
      'button',
      { type: 'button', className: 'settings-row', onClick: () => openCSVExportSheet() },
      el('div', { className: 'settings-row-meta' }, el('div', { className: 'settings-row-title', text: 'Экспорт операций в CSV' }), el('div', { className: 'settings-row-sub', text: 'UTF-8 BOM для Excel и Google Таблиц' })),
      icon('download', 18, 'text-accent'),
    ),
    el(
      'button',
      { type: 'button', className: 'settings-row', onClick: () => csvFileInput.click() },
      el('div', { className: 'settings-row-meta' }, el('div', { className: 'settings-row-title', text: 'Импорт банковской выписки' }), el('div', { className: 'settings-row-sub', text: 'MBank XLS/XLSX или CSV · без отправки файла' })),
      icon('upload', 18, 'text-accent'),
    ),
    el(
      'button',
      { type: 'button', className: 'settings-row', onClick: () => downloadJSONBackup() },
      el('div', { className: 'settings-row-meta' }, el('div', { className: 'settings-row-title', text: 'Скачать резервную копию (JSON)' }), el('div', { className: 'settings-row-sub', text: 'Все счета, операции, бюджеты, цели и настройки' })),
      icon('shield', 18, 'text-income'),
    ),
    el(
      'button',
      { type: 'button', className: 'settings-row', onClick: () => jsonFileInput.click() },
      el('div', { className: 'settings-row-meta' }, el('div', { className: 'settings-row-title', text: 'Восстановить из резервной копии' }), el('div', { className: 'settings-row-sub', text: 'Предпросмотр и строгая проверка файла' })),
      icon('refresh', 18, 'text-accent'),
    ),
  );

  const pwaCard = el(
    'section',
    { className: 'card stack-sm', 'aria-label': 'Установка и хранилище' },
    el('h2', { className: 'section-title', text: 'Приложение и хранилище' }),
    el(
      'div',
      { className: 'row-between' },
      el('span', { className: 'metric-label', text: 'Занято в localStorage' }),
      el('span', { className: 'money', style: { fontSize: '13px', fontWeight: '700' }, text: `${usedKB} КБ (${usage.percentUsed}%) · ключей: ${usage.itemCount}` }),
    ),
    el('div', { className: 'progress-track' }, el('div', { className: 'progress-fill', style: { width: `${Math.max(2, usage.percentUsed)}%` } })),
    isStandalone
      ? el('div', { className: 'delta-pill is-positive' }, icon('check', 14), 'Установлено как приложение на главный экран')
      : el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Установить приложение на главный экран',
          onClick: async () => {
            if (deferredInstallPrompt) {
              deferredInstallPrompt.prompt();
              const choice = await deferredInstallPrompt.userChoice;
              deferredInstallPrompt = null;
              if (choice?.outcome === 'accepted') {
                toastManager.show('Приложение добавлено на главный экран');
              }
            } else {
              openConfirmDialog(dialogRoot, {
                title: 'Установка на главный экран',
                message: 'На Android в Chrome нажмите меню (⋮) → «Добавить на главный экран» или «Установить приложение». На iPhone в Safari нажмите «Поделиться» → «На экран „Домой“».',
                confirmLabel: 'Понятно',
                cancelLabel: '',
              });
            }
          },
        }),
    el('button', {
      type: 'button',
      className: 'btn-danger',
      text: demoActive ? 'Сбросить демонстрационные данные' : 'Сбросить все локальные данные',
      onClick: () => {
        const demo = demoActive;
        const archive = demo ? null : getRecoveryArchive();
        const expectedRevision = storageSession.revision;
        const actions = demo ? [] : [
          { label: 'Сначала скачать резервную копию', onClick: downloadJSONBackup },
        ];
        if (archive !== null) {
          actions.push({
            label: 'Скачать аварийные копии',
            onClick: () => triggerDownload('personal-finance-backup-recovery.json', archive, 'application/json'),
          });
        }
        openConfirmDialog(dialogRoot, {
          title: demo ? 'Сбросить примеры?' : 'Удалить все данные?',
          message: demo
            ? 'Приложение заново создаст демонстрационные примеры. Личный профиль сохранится.'
            : `Профиль «${state.settings.userName || 'Без имени'}» содержит ${state.transactions.length} операций. Все данные Ledger в этом браузере будут удалены. ${archive === null ? 'Сначала сохраните нужные данные.' : 'Скачайте архив аварийных копий и выберите его для проверки.'}`,
          confirmLabel: demo ? 'Сбросить примеры' : 'Удалить всё',
          cancelLabel: 'Отмена',
          danger: true,
          extraActions: actions,
          requiredCopy: archive,
        }).then(async (confirmed) => {
          if (!confirmed || demo !== demoActive) return;
          const reset = await writeProfile(store => resetPersonalData(store, archive), { expectedRevision });
          if (!reset) return;
          state = reset;
          lastRenderedTotalBalance = null;
          applyThemeAndPrefs();
          renderAll();
          toastManager.show(demo ? 'Примеры восстановлены' : 'Данные полностью сброшены');
        });
      },
    }),
  );

  container.appendChild(el('div', { className: 'top-bar' }, el('h1', { className: 'greeting-title', text: 'Настройки' })));
  container.appendChild(prefsCard);
  container.appendChild(
    el(
      'section',
      { className: 'stack-sm' },
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title', text: 'Счета' }), el('button', { type: 'button', className: 'text-action-btn', text: '+ Счёт', onClick: () => openAccountEditorSheet(null) })),
      accountsGroup,
    ),
  );
  container.appendChild(
    el(
      'section',
      { className: 'stack-sm' },
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title', text: 'Категории' }), el('button', { type: 'button', className: 'text-action-btn', text: '+ Категория', onClick: () => openCategoryEditorSheet({}) })),
      categoriesGroup,
    ),
  );
  container.appendChild(
    el(
      'section',
      { className: 'stack-sm' },
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title', text: 'Данные и резервные копии' })),
      dataGroup,
      jsonFileInput,
      csvFileInput,
    ),
  );
  container.appendChild(pwaCard);
}

// ============================================================================
// CSV EXPORT / CSV BANK IMPORT / JSON RESTORE PREVIEW SHEETS
// ============================================================================
function openCSVExportSheet() {
  let scope = 'all';
  const startInput = el('input', { type: 'date', className: 'field-input', value: `${selectedYM}-01` });
  const endInput = el('input', { type: 'date', className: 'field-input', value: getTodayLocalYMD() });
  const rangeBox = el('div', { className: 'filter-grid-2', hidden: true }, startInput, endInput);

  const scopeSeg = el('div', { className: 'segmented' });
  const opts = [
    { id: 'all', label: 'Все' },
    { id: 'month', label: 'Месяц' },
    { id: 'custom', label: 'Период' },
  ];
  const renderSeg = () => {
    clearNode(scopeSeg);
    opts.forEach((o) => {
      scopeSeg.appendChild(
        el('button', {
          type: 'button',
          className: `seg-btn ${scope === o.id ? 'is-active' : ''}`,
          text: o.label,
          onClick: () => {
            scope = o.id;
            rangeBox.hidden = scope !== 'custom';
            renderSeg();
          },
        }),
      );
    });
  };
  renderSeg();

  sheetManager.open({
    title: 'Экспорт в CSV',
    renderBody: (body) => {
      body.appendChild(el('div', { className: 'field-group' }, el('span', { className: 'field-label', text: 'Период выгрузки' }), scopeSeg));
      body.appendChild(rangeBox);
      body.appendChild(el('p', { className: 'metric-sub', style: { whiteSpace: 'normal' }, text: 'Файл кодируется с UTF-8 BOM и защитой от формульных инъекций (=, +, -, @) для безопасного открытия в Excel и Google Таблицах.' }));
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Скачать CSV',
          onClick: () => {
            let startDate = '';
            let endDate = '';
            if (scope === 'month') {
              startDate = `${selectedYM}-01`;
              endDate = `${selectedYM}-31`;
            } else if (scope === 'custom') {
              startDate = startInput.value;
              endDate = endInput.value;
            }
            const csv = exportTransactionsToCSV(state, { startDate, endDate });
            triggerDownload(`personal-finance-${getTodayLocalYMD()}.csv`, csv, 'text/csv;charset=utf-8');
            close();
            toastManager.show('CSV файл сформирован');
          },
        }),
      );
    },
  });
}

function openBackupRestorePreviewSheet(jsonText) {
  const result = previewAndValidateBackup(jsonText);
  if (!result.valid) {
    openConfirmDialog(dialogRoot, {
      title: 'Файл резервной копии повреждён',
      message: `Восстановление отменено, текущие данные не изменены. Ошибки: ${result.errors.slice(0, 3).join('; ')}`,
      confirmLabel: 'Понятно',
      cancelLabel: '',
    });
    return;
  }

  const { preview, migratedState } = result;
  sheetManager.open({
    title: 'Предпросмотр резервной копии',
    renderBody: (body) => {
      body.appendChild(
        el(
          'div',
          { className: 'card stack-xs', style: { background: 'var(--bg-elevated)' } },
          el('div', { className: 'row-between' }, el('span', { className: 'text-muted', text: 'Версия схемы' }), el('strong', { text: `v${preview.schemaVersion}` })),
          preview.createdAt ? el('div', { className: 'row-between' }, el('span', { className: 'text-muted', text: 'Создана' }), el('span', { text: preview.createdAt.slice(0, 10) })) : null,
          el('div', { className: 'row-between' }, el('span', { className: 'text-muted', text: 'Профиль' }), el('span', { text: `${preview.userName} (${preview.currencySymbol})` })),
          el('div', { className: 'row-between' }, el('span', { className: 'text-muted', text: 'Счетов' }), el('strong', { className: 'money', text: String(preview.counts.accounts) })),
          el('div', { className: 'row-between' }, el('span', { className: 'text-muted', text: 'Операций' }), el('strong', { className: 'money', text: String(preview.counts.transactions) })),
          el('div', { className: 'row-between' }, el('span', { className: 'text-muted', text: 'Целей / рег. платежей' }), el('strong', { className: 'money', text: `${preview.counts.goals} / ${preview.counts.recurring}` })),
        ),
      );
      body.appendChild(
        el('p', { className: 'metric-sub', style: { whiteSpace: 'normal' }, text: 'Текущие данные профиля будут заменены содержимым резервной копии.' }),
      );
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Подтвердить восстановление',
          onClick: async () => {
            if (await commitState(migratedState, { animateBalance: true })) {
              close();
              toastManager.show('Данные успешно восстановлены из резервной копии');
            }
          },
        }),
      );
    },
  });
}

async function readMBankFile(file) {
  if (file.size > MBANK_MAX_BYTES) throw new Error('Выберите Excel-файл размером до 10 МБ');
  const bytes = await file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./mbank-worker.js', import.meta.url));
    const finish = (callback, value) => {
      clearTimeout(timer);
      worker.terminate();
      callback(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Excel-файл слишком сложный или повреждён')), 30000);
    worker.onmessage = ({ data }) => {
      if (data.error) finish(reject, new Error(data.error));
      else finish(resolve, data.statement);
    };
    worker.onerror = () => finish(reject, new Error('Не удалось запустить локальный разбор Excel'));
    worker.postMessage(bytes, [bytes]);
  });
}

function formatBankBalance(value) {
  if (value === null) return 'не указан';
  if (state.settings.hideAmounts) return fmt(0);
  const sign = value < 0n ? '−' : '';
  const abs = value < 0n ? -value : value;
  const whole = new Intl.NumberFormat('ru-KG').format(abs / 100n);
  return `${sign}${whole},${String(abs % 100n).padStart(2, '0')} ${state.settings.currencySymbol || 'сом'}`;
}

function openMBankImportSheet(statement) {
  const accounts = state.accounts.filter((a) => !a.archived);
  if (!accounts.length) {
    toastManager.show('Сначала создайте хотя бы один счёт для импорта');
    return;
  }

  const pageSize = 25;
  const decisions = new Map();
  const previewSlot = el('div', { className: 'stack-sm' });
  let accountId = '';
  let page = 0;
  let preview = null;
  let previewRevision;
  let saving = false;

  function refresh() {
    clearNode(previewSlot);
    if (!accountId) {
      previewSlot.append(el('p', { className: 'text-muted', text: 'Выберите счёт, чтобы увидеть все строки и возможные повторы.' }));
      return;
    }
    if (!preview) {
      try {
        preview = previewMBankImport(statement, accountId, state);
        previewRevision = storageSession.revision;
      } catch (err) {
        previewSlot.append(el('p', { className: 'inline-error', text: err.message }));
        return;
      }
    }

    const { reconciliation: balance } = preview;
    if (preview.requiresCurrencyConfirmation) {
      previewSlot.append(el('strong', { className: 'text-warning',
        text: `Валюта указана не для всех операций. Проверьте, что вся выписка в ${preview.currencyCode}.` }));
    }
    const message = {
      matched: 'Банковские остатки сходятся.',
      invalid: 'Сверка недоступна: в файле некорректный банковский остаток.',
      missing: 'Сверка недоступна: в файле не указан один из остатков.',
      mismatch: 'Остатки не сходятся. Проверьте выписку. Приложение не создаст корректирующую операцию.',
      incomplete: 'В выписке есть строки с ошибками. Сверка остатков неполная.',
    }[balance.status];
    previewSlot.append(el('div', { className: 'stack-sm' },
      el('strong', { className: balance.status === 'matched' ? 'text-income' : 'text-warning', text: message }),
      el('span', { className: 'text-muted', text: `Начало: ${formatBankBalance(balance.opening)} · Конец по банку: ${formatBankBalance(balance.closing)}` }),
      el('span', { className: 'text-muted', text: `Конец по всем строкам файла: ${formatBankBalance(balance.calculated)}${balance.difference === null ? '' : ` · Разница: ${formatBankBalance(balance.difference)}`}` }),
      el('span', { className: 'text-muted', text: `Строк: ${preview.items.length} · Совпадений: ${preview.duplicateCount} · Ошибок: ${preview.errorCount}` }),
      el('span', { className: 'text-muted', text: 'Совпадения по умолчанию пропускаются. Включите строку, если это отдельный платёж. Категорию можно поменять до импорта.' }),
    ));

    const from = page * pageSize;
    const to = Math.min(from + pageSize, preview.items.length);
    const categories = Object.fromEntries(['income', 'expense'].map((type) =>
      [type, state.categories.filter((category) => !category.archived && category.type === type)]));
    for (const item of preview.items.slice(from, to)) {
      const tx = item.txDraft;
      const caption = tx ? `#${item.rowIndex} · ${tx.date}${tx.time ? ' ' + tx.time : ''} · ${tx.type === 'income' ? '+' : '−'}${fmt(tx.amount)}` : `#${item.rowIndex} · ${item.statementDate || 'Дата не распознана'}`;
      const controls = [];
      if (item.valid) {
        const choice = decisions.get(item.rowIndex) || {};
        const select = el('select', {
          className: 'field-select', 'aria-label': `Категория, строка ${item.rowIndex}`,
          onChange: (event) => {
            choice.categoryId = event.target.value;
            decisions.set(item.rowIndex, choice);
          },
        }, el('option', { value: '', text: 'Выберите категорию', selected: !tx.categoryId }),
        ...categories[tx.type].map((c) => el('option', {
          value: c.id, text: c.name, selected: c.id === (choice.categoryId ?? tx.categoryId),
        })));
        controls.push(
          el('label', { className: 'row-gap' }, el('input', {
            type: 'checkbox', checked: choice.include ?? !item.isDuplicate,
            onChange: ({ target }) => {
              choice.include = target.checked;
              decisions.set(item.rowIndex, choice);
            },
          }), 'Импортировать строку'),
          select,
        );
      }
      const match = item.duplicateMatch;
      const note = !item.valid ? item.error : match
        ? `${match.kind === 'exact' ? 'Совпадает с операцией в приложении' : 'Возможный повтор (в том числе ручной)'}${match.time ? ' · ' + match.time : ''}${match.comment ? ' · ' + match.comment : ''}`
        : '';
      previewSlot.append(el('div', { className: 'stack-sm mbank-preview-row' },
        el('strong', { text: caption }),
        item.statementComment ? el('span', { text: item.statementComment }) : null,
        note ? el('span', { className: item.valid ? 'text-warning' : 'text-expense', text: note }) : null,
        ...controls,
      ));
    }
    const turnPage = (delta) => {
      page += delta;
      refresh();
      previewSlot.scrollIntoView({ block: 'start' });
    };
    previewSlot.append(el('div', { className: 'row-between' },
      el('button', { type: 'button', className: 'btn-secondary', text: 'Назад', disabled: !page, onClick: () => turnPage(-1) }),
      el('span', { text: `${from + 1}–${to} из ${preview.items.length}` }),
      el('button', { type: 'button', className: 'btn-secondary', text: 'Далее', disabled: to >= preview.items.length, onClick: () => turnPage(1) }),
    ));
  }

  sheetManager.open({
    title: 'Импорт выписки MBank',
    renderBody: (body) => {
      body.append(el('label', { className: 'field-group' },
        el('span', { className: 'field-label', text: 'Счёт в приложении' }),
        el('select', {
          className: 'field-select',
          onChange: ({ target }) => {
            accountId = target.value;
            page = 0;
            preview = null;
            decisions.clear();
            refresh();
          },
        }, el('option', { value: '', text: 'Выберите счёт', selected: true }),
        ...accounts.map((a) => el('option', { value: a.id, text: a.name }))),
      ), previewSlot);
      refresh();
    },
    renderFooter: (footer, { close }) => {
      footer.append(el('button', {
        type: 'button', className: 'btn-primary', text: 'Импортировать операции',
        onClick: async ({ currentTarget: button }) => {
          if (!preview || saving) return;
          saving = true;
          button.disabled = true;
          try {
            const reviewed = preview;
            const expectedRevision = previewRevision;
            const selected = structuredClone(decisions);
            let confirmedCurrency;
            if (reviewed.requiresCurrencyConfirmation) {
              const confirmed = await openConfirmDialog(dialogRoot, {
                title: 'Проверьте валюту выписки',
                message: `Валюта определена не для всех строк. Все суммы будут записаны в ${reviewed.currencyCode} без конвертации.`,
                confirmLabel: `Подтверждаю ${reviewed.currencyCode}`,
              });
              if (!confirmed) return;
              confirmedCurrency = reviewed.currencyCode;
            }
            // Never hold the lock while waiting for the user. Recheck the reviewed
            // profile and apply the import in the same synchronous write transaction.
            let result;
            const saved = await writeProfile((store) => {
              if (!button.isConnected || reviewed !== preview) {
                throw new Error('Выбор счёта изменился. Проверьте выписку заново.');
              }
              const latest = previewMBankImport(statement, accountId, state);
              if (latest.items.some((item, i) => item.isDuplicate !== reviewed.items[i].isDuplicate)) {
                preview = latest;
                decisions.clear();
                refresh();
                throw new Error('История изменилась. Проверьте совпадения заново.');
              }
              result = applyMBankImport(state, latest, selected, { confirmedCurrency });
              if (!result.importedCount) throw new Error('Нет выбранных операций для импорта');
              return saveState(result.state, store);
            }, { expectedRevision });
            if (finishCommit(saved, result?.state, true)) {
              close();
              toastManager.show(`Импортировано: ${result.importedCount} · повторы пропущены: ${result.skippedDuplicates} · ошибок: ${result.skippedErrors}`);
            }
          } catch (err) {
            toastManager.show(err.message || 'Не удалось сохранить импорт');
          } finally {
            saving = false;
            button.disabled = false;
          }
        },
      }));
    },
  });
}

function openCSVImportSheet(rawText) {
  const activeAccounts = state.accounts.filter((a) => !a.archived);
  if (activeAccounts.length === 0) {
    toastManager.show('Сначала создайте хотя бы один счёт для импорта');
    return;
  }

  let hasHeader = true;
  let parsed = parseCSVText(rawText, { hasHeader });
  if (parsed.rows.length === 0) {
    toastManager.show('CSV-файл не содержит строк с операциями');
    return;
  }

  const guess = guessCSVColumnMapping(parsed.headers);
  const mapping = {
    dateCol: guess.dateCol,
    headers: parsed.headers,
    currencyCol: guess.currencyCol,
    timeCol: guess.timeCol,
    amountCol: guess.amountCol >= 0 ? guess.amountCol : (guess.debitCol >= 0 || guess.creditCol >= 0 ? -1 : 1),
    debitCol: guess.debitCol,
    creditCol: guess.creditCol,
    typeCol: guess.typeCol,
    categoryCol: guess.categoryCol,
    commentCol: guess.commentCol,
    targetAccountId: activeAccounts[0].id,
  };
  let skipDuplicates = true;
  let currentPreview = null;

  const previewSlot = el('div', { className: 'stack-sm' });
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  function makeColSelect(currentVal, allowNone, onChange) {
    return el(
      'select',
      {
        className: 'field-select',
        onChange: (e) => {
          onChange(Number(e.target.value));
          refreshPreview();
        },
      },
      allowNone ? el('option', { value: '-1', text: '— не использовать —', selected: currentVal < 0 }) : null,
      ...parsed.headers.map((h, idx) =>
        el('option', { value: String(idx), text: `${idx + 1}: ${h || 'Без имени'}`, selected: currentVal === idx }),
      ),
    );
  }

  function refreshPreview() {
    currentPreview = null;
    clearNode(previewSlot);
    errorBox.hidden = true;
    try {
      currentPreview = previewBankCSVImport(parsed.rows, mapping, state);
      previewSlot.appendChild(
        el(
          'div',
          { className: 'row-between', style: { fontSize: '12.5px' } },
          el('span', { className: 'text-income', text: `Готово: ${currentPreview.validCount}` }),
          el('span', { className: 'text-warning', text: `Дубликаты: ${currentPreview.duplicateCount}` }),
          el('span', { className: 'text-expense', text: `Ошибки: ${currentPreview.errorCount}` }),
        ),
      );

      const table = el('table', { className: 'preview-table' });
      table.appendChild(
        el(
          'thead',
          null,
          el('tr', null, el('th', { text: 'Дата' }), el('th', { text: 'Сумма' }), el('th', { text: 'Статус' }), el('th', { text: 'Комментарий' })),
        ),
      );
      const tbody = el('tbody');
      for (const item of currentPreview.items.slice(0, 8)) {
        const statusText = !item.valid ? item.error : (item.isDuplicate ? 'Возможный дубликат' : 'OK');
        const statusCls = !item.valid ? 'text-expense' : (item.isDuplicate ? 'text-warning' : 'text-income');
        tbody.appendChild(
          el(
            'tr',
            null,
            el('td', { text: item.txDraft?.date || '—' }),
            el('td', { className: 'money', text: item.txDraft ? `${item.txDraft.type === 'income' ? '+' : '\u2212'}${fmt(item.txDraft.amount)}` : '—' }),
            el('td', { className: statusCls, text: statusText }),
            el('td', { text: item.txDraft?.comment || '' }),
          ),
        );
      }
      table.appendChild(tbody);
      previewSlot.appendChild(el('div', { className: 'preview-table-wrap' }, table));
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.hidden = false;
    }
  }

  sheetManager.open({
    title: 'Импорт выписки CSV',
    renderBody: (body) => {
      const accSel = el(
        'select',
        {
          className: 'field-select',
          onChange: (e) => {
            mapping.targetAccountId = e.target.value;
            refreshPreview();
          },
        },
        ...activeAccounts.map((a) => el('option', { value: a.id, text: a.name, selected: a.id === mapping.targetAccountId })),
      );

      const hasHeaderCheckbox = el('input', {
        type: 'checkbox',
        checked: hasHeader,
        onChange: (e) => {
          hasHeader = e.target.checked;
          parsed = parseCSVText(rawText, { hasHeader });
          mapping.headers = parsed.headers;
          refreshPreview();
        },
      });

      const skipDupCheckbox = el('input', {
        type: 'checkbox',
        checked: skipDuplicates,
        onChange: (e) => {
          skipDuplicates = e.target.checked;
        },
      });

      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Счёт зачисления' }), accSel));
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дата' }), makeColSelect(mapping.dateCol, false, (v) => { mapping.dateCol = v; })),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Сумма (плюс — доход, минус — расход)' }), makeColSelect(mapping.amountCol, true, (v) => { mapping.amountCol = v; })),
        ),
      );
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Расход (если раздельно)' }), makeColSelect(mapping.debitCol, true, (v) => { mapping.debitCol = v; })),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Приход (если раздельно)' }), makeColSelect(mapping.creditCol, true, (v) => { mapping.creditCol = v; })),
        ),
      );
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Тип операции' }), makeColSelect(mapping.typeCol, true, (v) => { mapping.typeCol = v; })),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Категория' }), makeColSelect(mapping.categoryCol, true, (v) => { mapping.categoryCol = v; })),
        ),
      );
      body.appendChild(
        el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Комментарий' }), makeColSelect(mapping.commentCol, true, (v) => { mapping.commentCol = v; })),
      );
      body.appendChild(
        el('label', { className: 'row-gap', style: { fontSize: '13.5px', cursor: 'pointer' } }, hasHeaderCheckbox, 'Первая строка содержит заголовки'),
      );
      body.appendChild(
        el('label', { className: 'row-gap', style: { fontSize: '13.5px', cursor: 'pointer' } }, skipDupCheckbox, 'Пропускать возможные дубликаты'),
      );
      body.appendChild(errorBox);
      body.appendChild(previewSlot);
      refreshPreview();
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Импортировать операции',
          onClick: async () => {
            if (!currentPreview) return;
            const res = applyBankCSVImport(state, currentPreview.items, { skipDuplicates });
            if (await commitState(res.state, { animateBalance: true })) {
              close();
              toastManager.show(`Импортировано: ${res.importedCount} · пропущено дубл.: ${res.skippedDuplicates}`);
            }
          },
        }),
      );
    },
  });
}

// ============================================================================
// PWA & SERVICE WORKER INITIALIZATION
// ============================================================================
function setupPWAAndServiceWorker() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  window.addEventListener('online', renderBanners);
  window.addEventListener('offline', renderBanners);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
      if (reg.waiting) {
        waitingSW = reg.waiting;
        renderBanners();
      }
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            waitingSW = newWorker;
            renderBanners();
          }
        });
      });
    }).catch(() => {
      // Non-fatal if SW unavailable (e.g. non-secure non-localhost context)
    });

    let controller = navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      const previous = controller;
      controller = navigator.serviceWorker.controller;
      // The first clients.claim() should not discard an onboarding draft.
      if (!previous || !controller || previous === controller || refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  }
}

function initNavigation() {
  bottomNav.querySelectorAll('[data-icon-slot]').forEach((slot) => {
    const iconName = slot.dataset.iconSlot;
    slot.appendChild(icon(iconName, iconName === 'add' ? 24 : 21));
  });

  bottomNav.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      setActiveTab(btn.dataset.nav);
    });
  });

  document.getElementById('nav-add-btn')?.addEventListener('click', () => {
    haptic(10, state?.settings?.animations);
    openTransactionSheet({ defaultType: 'expense' });
  });
}

async function boot() {
  const loaded = await storageSession.load();
  initKeyboardViewportSync();
  initNavigation();

  state = loaded.state;
  demoActive = loaded.isDemo;

  applyThemeAndPrefs();
  renderAll({ recovery: loaded });
  setupPWAAndServiceWorker();

  showRecoveryNotice(loaded);
}

boot().catch((error) => { views.home.textContent = error.message; });
