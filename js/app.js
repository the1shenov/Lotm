// Application entry point: platform bootstrap, modular action wiring, navigation,
// Android Back handling, live system theme sync, and PWA Service Worker lifecycle.
import {
  haptic,
  icon,
  initKeyboardViewportSync,
} from './ui/components.js';
import {
  initPlatform,
  minimizeAndroidApp,
} from './platform/runtime.js';
import {
  app,
  applyThemeAndPrefs,
  dom,
  registerActions,
  renderAll,
  renderBanners,
  setActiveTab,
  sheetManager,
  showRecoveryNotice,
  views,
} from './ui/store.js';
import { renderOnboarding } from './views/onboarding.js';
import { renderHomeView } from './views/home.js';
import { renderAnalyticsView } from './views/analytics.js';
import { renderPlanningView } from './views/planning.js';
import { renderSettingsView } from './views/settings.js';
import {
  openAccountDeleteResolutionSheet,
  openAccountDetailSheet,
  openAccountEditorSheet,
  openAccountArchiveDependenciesSheet,
} from './sheets/account-sheets.js';
import {
  openCategoryEditorSheet,
  openProfileQuickSheet,
  openTransactionSheet,
} from './sheets/transaction-sheets.js';
import {
  openBudgetEditorSheet,
  openGoalContributionSheet,
  openGoalEditorSheet,
  openRecurringEditorSheet,
} from './sheets/planning-sheets.js';
import {
  openBackupRestorePreviewSheet,
  openCSVExportSheet,
  openCSVImportSheet,
  openMBankImportSheet,
  readMBankFile,
} from './sheets/import-export-sheets.js';

registerActions({
  renderOnboarding,
  renderHomeView,
  renderAnalyticsView,
  renderPlanningView,
  renderSettingsView,
  openAccountDetailSheet,
  openAccountEditorSheet,
  openAccountDeleteResolutionSheet,
  openAccountArchiveDependenciesSheet,
  openProfileQuickSheet,
  openTransactionSheet,
  openCategoryEditorSheet,
  openBudgetEditorSheet,
  openGoalEditorSheet,
  openGoalContributionSheet,
  openRecurringEditorSheet,
  openCSVExportSheet,
  openBackupRestorePreviewSheet,
  readMBankFile,
  openMBankImportSheet,
  openCSVImportSheet,
});

function setupSystemThemeListener() {
  if (typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    if (app.state?.settings?.theme === 'system') {
      applyThemeAndPrefs();
    }
  };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
  else if (typeof mq.addListener === 'function') mq.addListener(onChange);
}

function setupPWAAndServiceWorker() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    app.deferredInstallPrompt = e;
  });

  window.addEventListener('online', renderBanners);
  window.addEventListener('offline', renderBanners);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
      if (reg.waiting) {
        app.waitingSW = reg.waiting;
        renderBanners();
      }
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            app.waitingSW = newWorker;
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

function initAndroidBack() {
  window.addEventListener('ledgerAndroidBack', () => {
    if (dom.dialogRoot && !dom.dialogRoot.hidden) {
      dom.dialogRoot.querySelector('.sheet-backdrop')?.click();
    } else if (dom.sheetRoot && !dom.sheetRoot.hidden) {
      sheetManager.close();
    } else if (app.state && app.activeTab !== 'home') {
      setActiveTab('home');
    } else {
      void minimizeAndroidApp();
    }
  });
}

function initNavigation() {
  dom.bottomNav.querySelectorAll('[data-icon-slot]').forEach((slot) => {
    const iconName = slot.dataset.iconSlot;
    slot.appendChild(icon(iconName, iconName === 'add' ? 24 : 21));
  });

  dom.bottomNav.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      setActiveTab(btn.dataset.nav);
    });
  });

  document.getElementById('nav-add-btn')?.addEventListener('click', () => {
    haptic(10, app.state?.settings?.animations);
    openTransactionSheet({ defaultType: 'expense' });
  });
}

async function boot() {
  const { isAndroid, storageSession } = initPlatform(globalThis);
  if (isAndroid) {
    // Register before storageSession.load() so Back still works if initial read fails.
    initAndroidBack();
  }

  const loaded = await storageSession.load();

  // On Android, MainActivity already applies IME bottom insets directly on android.R.id.content.
  if (!isAndroid) {
    initKeyboardViewportSync();
  }
  initNavigation();
  setupSystemThemeListener();

  app.state = loaded.state;
  app.demoActive = loaded.isDemo;

  applyThemeAndPrefs();
  renderAll({ recovery: loaded });

  if (!isAndroid) {
    setupPWAAndServiceWorker();
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  }

  showRecoveryNotice(loaded);
}

boot().catch((error) => {
  if (!views.home) return;
  views.home.textContent = '';
  const box = document.createElement('div');
  box.className = 'card stack-md';
  box.style.margin = '24px 16px';
  const title = document.createElement('h2');
  title.className = 'section-title';
  title.textContent = 'Не удалось открыть хранилище';
  const msg = document.createElement('p');
  msg.className = 'text-muted';
  msg.textContent = error?.message || 'Ошибка инициализации приложения.';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'btn-primary';
  retry.textContent = 'Повторить загрузку';
  retry.addEventListener('click', () => window.location.reload());
  box.append(title, msg, retry);
  views.home.appendChild(box);
});
