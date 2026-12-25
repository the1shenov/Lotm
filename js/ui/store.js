// Shared application state store, persistence helpers, banners, routing, and month picker.
import {
  MONTH_NAMES_RU,
  formatMoney,
  getCurrentLocalYM,
  getTodayLocalYMD,
  shiftMonth,
} from '../domain/finance.js';
import {
  disableDemoMode,
  enableDemoMode,
  saveState,
} from '../platform/storage.js';
import { clearUndoBuffer, createUndoBuffer } from '../domain/transactions.js';
import {
  MERGED_TRANSFERS_BACKUP_VERSION,
  createBackupPayload,
} from '../io/import-export.js';
import {
  BottomSheetManager,
  ToastManager,
  clearNode,
  el,
  haptic,
  icon,
  openConfirmDialog,
} from './components.js';
import {
  getStorageSession,
  isNativeAndroid,
  syncNativeScreenPrivacy,
  syncNativeSystemBars,
  triggerDownload,
} from '../platform/runtime.js';

export const views = {
  home: document.getElementById('view-home'),
  analytics: document.getElementById('view-analytics'),
  planning: document.getElementById('view-planning'),
  settings: document.getElementById('view-settings'),
};

export const dom = {
  bannerStack: document.getElementById('banner-stack'),
  onboardingRoot: document.getElementById('onboarding-root'),
  sheetRoot: document.getElementById('sheet-root'),
  dialogRoot: document.getElementById('dialog-root'),
  toastRoot: document.getElementById('toast-root'),
  bottomNav: document.getElementById('bottom-nav'),
};

export const sheetManager = new BottomSheetManager(dom.sheetRoot);
export const toastManager = new ToastManager(dom.toastRoot);
export const undoBuffer = createUndoBuffer();

export const app = {
  state: null,
  demoActive: false,
  modeTransitioning: false,
  activeTab: 'home',
  selectedYM: getCurrentLocalYM(),
  lastRenderedTotalBalance: null,
  filtersExpanded: false,
  deferredInstallPrompt: null,
  waitingSW: null,
  homeFilters: {
    query: '',
    type: 'all',
    categoryId: 'all',
    accountId: 'all',
    periodPreset: 'selected_month',
    startDate: '',
    endDate: '',
    minAmountRaw: '',
    maxAmountRaw: '',
  },
  analyticsPeriod: {
    mode: 'month',
    ym: getCurrentLocalYM(),
    anchorDate: getTodayLocalYMD(),
    startDate: `${getCurrentLocalYM()}-01`,
    endDate: getTodayLocalYMD(),
  },
};

// Late-bound UI action registry to prevent circular module dependencies.
export const REQUIRED_ACTION_KEYS = Object.freeze([
  'renderOnboarding',
  'renderHomeView',
  'renderAnalyticsView',
  'renderPlanningView',
  'renderSettingsView',
  'openAccountDetailSheet',
  'openAccountEditorSheet',
  'openAccountDeleteResolutionSheet',
  'openAccountArchiveDependenciesSheet',
  'openProfileQuickSheet',
  'openTransactionSheet',
  'openCategoryEditorSheet',
  'openBudgetEditorSheet',
  'openGoalEditorSheet',
  'openGoalContributionSheet',
  'openRecurringEditorSheet',
  'openCSVExportSheet',
  'openBackupRestorePreviewSheet',
  'readMBankFile',
  'openMBankImportSheet',
  'openCSVImportSheet',
]);

export const actions = {};

export function registerActions(map) {
  if (!map || typeof map !== 'object') {
    throw new Error('Реестр действий интерфейса не передан.');
  }
  Object.assign(actions, map);
  const missing = REQUIRED_ACTION_KEYS.filter((key) => typeof actions[key] !== 'function');
  if (missing.length > 0) {
    throw new Error(`Не зарегистрированы обязательные обработчики интерфейса: ${missing.join(', ')}`);
  }
}

export async function writeProfile(operation, options) {
  try {
    return await getStorageSession().write(operation, options);
  } catch (error) {
    toastManager.show(error.message);
    return null;
  }
}

export function fmt(tyiyn, extra = {}) {
  return formatMoney(tyiyn, {
    symbol: app.state?.settings?.currencySymbol || 'сом',
    decimalMode: app.state?.settings?.decimalMode || 'always',
    hideAmounts: app.state?.settings?.hideAmounts || false,
    ...extra,
  });
}

export function getGreetingPrefix() {
  const hr = new Date().getHours();
  if (hr >= 5 && hr < 12) return 'Доброе утро';
  if (hr >= 12 && hr < 18) return 'Добрый день';
  if (hr >= 18 && hr < 23) return 'Добрый вечер';
  return 'Доброй ночи';
}

export function getEffectiveTheme() {
  const theme = app.state?.settings?.theme || 'dark';
  if (theme === 'light') return 'light';
  if (theme === 'system' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function applyThemeAndPrefs() {
  if (!app.state) return;
  const theme = app.state.settings.theme || 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  document.body.setAttribute('data-animations', app.state.settings.animations ? 'on' : 'off');

  const effective = getEffectiveTheme();
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', effective === 'light' ? '#F2F3F7' : '#0B0B0D');
  }
  if (isNativeAndroid()) {
    void syncNativeSystemBars(effective);
    void syncNativeScreenPrivacy(app.state.settings.privacyScreen !== false);
  }
}

let settingsWriteChain = Promise.resolve();

export async function commitState(
  nextState,
  { animateBalance = false, expectedRevision, expectedDemo = app.demoActive, verifiedCopy } = {},
) {
  if (app.modeTransitioning) {
    toastManager.show('Дождитесь завершения переключения режима');
    return false;
  }
  const session = getStorageSession();
  const targetRevision = expectedRevision ?? session.revision;
  const res = await writeProfile(
    (store) => saveState(nextState, store, { expectedDemo }),
    { expectedRevision: targetRevision, expectedDemo, verifiedCopy },
  );
  if (app.demoActive !== expectedDemo) return false;
  return finishCommit(res, nextState, animateBalance);
}

export function finishCommit(res, nextState, animateBalance) {
  if (!res) return false;
  if (!res.ok) {
    openConfirmDialog(dom.dialogRoot, {
      title: 'Ошибка сохранения',
      message: res.message,
      confirmLabel: 'Понятно',
      cancelLabel: '',
      extraActions: [
        {
          label: 'Скачать резервную копию (JSON)',
          onClick: () => { void downloadJSONBackup(); },
        },
      ],
    });
    return false;
  }
  app.state = nextState;
  applyThemeAndPrefs();
  renderAll({ animateBalance });
  return true;
}

export function updateSettings(patch) {
  if (app.modeTransitioning || !app.state) return Promise.resolve(false);
  const targetDemo = app.demoActive;
  const task = settingsWriteChain.then(async () => {
    if (app.modeTransitioning || !app.state || app.demoActive !== targetDemo) return false;
    const next = {
      ...app.state,
      settings: {
        ...app.state.settings,
        ...patch,
      },
    };
    return commitState(next, { expectedDemo: targetDemo });
  });
  settingsWriteChain = task.catch(() => {});
  return task;
}

export async function switchDemoMode(enable, { fromOnboarding = false } = {}) {
  if (app.modeTransitioning) return false;
  const targetEnable = Boolean(enable);
  if (targetEnable === app.demoActive) return false;

  app.modeTransitioning = true;
  renderBanners();
  try {
    if (targetEnable) {
      const res = await writeProfile(enableDemoMode, { expectedDemo: false });
      if (!res) return false;
      if (!res.ok) {
        toastManager.show(res.message);
        return false;
      }
      clearUndoBuffer(undoBuffer);
      app.state = res.state;
      app.demoActive = true;
      app.lastRenderedTotalBalance = null;
      applyThemeAndPrefs();
      renderAll();
      toastManager.show(fromOnboarding ? 'Включён демо-режим с примерами операций' : 'Демо-режим включён');
      return true;
    }

    const restored = await writeProfile(disableDemoMode, { expectedDemo: true });
    if (!restored) return false;
    exitDemo(restored);
    return true;
  } finally {
    app.modeTransitioning = false;
    if (app.state) renderBanners();
  }
}

export async function safeTriggerDownload(filename, content, mimeType, successMessage = '') {
  try {
    const res = await triggerDownload(filename, content, mimeType);
    if (res.cancelled) {
      toastManager.show('Сохранение файла отменено');
      return false;
    }
    if (successMessage) toastManager.show(successMessage);
    return true;
  } catch (err) {
    toastManager.show(err?.message || 'Не удалось сохранить файл');
    return false;
  }
}

export async function downloadJSONBackup() {
  try {
    const payload = createBackupPayload(app.state);
    const json = JSON.stringify(payload);
    const dateTag = getTodayLocalYMD();
    const msg = payload.schemaVersion === MERGED_TRANSFERS_BACKUP_VERSION
      ? (isNativeAndroid()
        ? 'Резервная копия сохранена (формат v3 для истории объединённых счетов)'
        : 'Скачивание начато. Для восстановления истории объединённых счетов нужен Ledger с поддержкой v3.')
      : (isNativeAndroid() ? 'Резервная копия сохранена' : 'Скачивание резервной копии начато');
    return await safeTriggerDownload(`personal-finance-backup-${dateTag}.json`, json, 'application/json', msg);
  } catch (err) {
    toastManager.show(err.message);
    return false;
  }
}

export function downloadRawAction(raw) {
  return {
    label: 'Скачать исходные данные',
    onClick: () => {
      void safeTriggerDownload(
        'personal-finance-backup-raw.json',
        raw,
        'application/json',
        isNativeAndroid() ? 'Исходные данные сохранены' : 'Скачивание исходных данных начато',
      );
    },
  };
}

export function showRecoveryNotice(loaded) {
  if (!loaded.recoveryNotice) return;
  openConfirmDialog(dom.dialogRoot, {
    title: 'Восстановление хранилища',
    message: loaded.recoveryNotice,
    confirmLabel: 'Понятно',
    cancelLabel: '',
    extraActions: loaded.recoveryRaw === undefined ? [] : [downloadRawAction(loaded.recoveryRaw)],
  });
}

export function exitDemo(restored) {
  clearUndoBuffer(undoBuffer);
  app.state = restored.state;
  app.demoActive = false;
  app.lastRenderedTotalBalance = null;
  applyThemeAndPrefs();
  renderAll({ recovery: restored });
  showRecoveryNotice(restored);
  if (!restored.recoveryNotice) toastManager.show('Демо-режим выключен');
}

export function renderBanners() {
  clearNode(dom.bannerStack);

  if (app.demoActive) {
    dom.bannerStack.appendChild(
      el(
        'div',
        { className: 'system-banner is-demo' },
        el('span', { className: 'banner-text', text: 'Демонстрационный режим · личные данные не затронуты' }),
        el('button', {
          type: 'button',
          className: 'banner-action',
          text: app.modeTransitioning ? 'Переключение...' : 'Выключить',
          disabled: app.modeTransitioning,
          onClick: async () => {
            await switchDemoMode(false);
          },
        }),
      ),
    );
  }

  // Android APK has no INTERNET permission and is always offline by design — skip redundant offline banner.
  if (!isNativeAndroid() && typeof navigator !== 'undefined' && navigator.onLine === false) {
    dom.bannerStack.appendChild(
      el(
        'div',
        { className: 'system-banner' },
        el('span', { className: 'banner-text', text: 'Офлайн-режим · данные сохраняются на устройстве' }),
      ),
    );
  }

  if (app.waitingSW) {
    dom.bannerStack.appendChild(
      el(
        'div',
        { className: 'system-banner is-update' },
        el('span', { className: 'banner-text', text: 'Доступна новая версия приложения' }),
        el('button', {
          type: 'button',
          className: 'banner-action',
          text: 'Обновить',
          onClick: () => {
            app.waitingSW.postMessage({ type: 'SKIP_WAITING' });
          },
        }),
      ),
    );
  }
}

export function setActiveTab(tab) {
  if (!views[tab]) return;
  app.activeTab = tab;
  haptic(8, app.state?.settings?.animations);

  for (const [key, section] of Object.entries(views)) {
    section.hidden = key !== tab;
  }

  dom.bottomNav.querySelectorAll('.nav-item').forEach((btn) => {
    const isTarget = btn.dataset.nav === tab;
    btn.classList.toggle('is-active', isTarget);
    if (isTarget) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  renderActiveTab();
}

export function renderActiveTab({ animateBalance = false } = {}) {
  const tabRenderers = {
    home: () => actions.renderHomeView({ animateBalance }),
    analytics: () => actions.renderAnalyticsView(),
    planning: () => actions.renderPlanningView(),
    settings: () => actions.renderSettingsView(),
  };
  const fn = tabRenderers[app.activeTab];
  if (!fn) return;
  const actionKey = `render${app.activeTab.charAt(0).toUpperCase()}${app.activeTab.slice(1)}View`;
  if (typeof actions[actionKey] !== 'function') {
    throw new Error(`Экран «${app.activeTab}» не зарегистрирован.`);
  }
  fn();
}

export function renderAll({ animateBalance = false, recovery } = {}) {
  renderBanners();
  if (!app.state.onboardingCompleted) {
    if (typeof actions.renderOnboarding !== 'function') {
      throw new Error('Экран первичной настройки не зарегистрирован.');
    }
    actions.renderOnboarding(recovery);
    return;
  }
  dom.onboardingRoot.hidden = true;
  clearNode(dom.onboardingRoot);
  renderActiveTab({ animateBalance });
}

export function openMonthYearPicker(currentYM, onSelectYM) {
  let pickedYear = Number(currentYM.slice(0, 4));
  const currentMonth = Number(currentYM.slice(5, 7));

  sheetManager.open({
    title: 'Выбор месяца и года',
    renderBody: (body, { close }) => {
      const yearLabel = el('strong', { style: { fontSize: '18px' }, text: String(pickedYear) });
      const grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' } });

      const renderMonths = () => {
        yearLabel.textContent = String(pickedYear);
        clearNode(grid);
        MONTH_NAMES_RU.forEach((mName, idx) => {
          const mNum = idx + 1;
          const ymStr = `${pickedYear}-${String(mNum).padStart(2, '0')}`;
          const isCurrent = pickedYear === Number(currentYM.slice(0, 4)) && mNum === currentMonth;
          grid.appendChild(
            el('button', {
              type: 'button',
              className: isCurrent ? 'btn-primary' : 'btn-secondary',
              style: { minHeight: '44px', fontSize: '13.5px', padding: '8px' },
              text: mName,
              onClick: () => {
                onSelectYM(ymStr);
                close();
              },
            }),
          );
        });
      };

      const yearBar = el(
        'div',
        { className: 'row-between' },
        el(
          'button',
          {
            type: 'button',
            className: 'month-nav-btn',
            'aria-label': 'Предыдущий год',
            onClick: () => {
              pickedYear = Math.max(1970, pickedYear - 1);
              renderMonths();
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
              pickedYear = Math.min(2100, pickedYear + 1);
              renderMonths();
            },
          },
          icon('chevronRight', 18),
        ),
      );

      renderMonths();
      body.appendChild(yearBar);
      body.appendChild(grid);
      body.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Текущий месяц',
          onClick: () => {
            onSelectYM(getCurrentLocalYM());
            close();
          },
        }),
      );
    },
  });
}

export { shiftMonth };
