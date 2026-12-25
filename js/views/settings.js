// Settings View: profile, theme, Android FLAG_SECURE privacy screen toggle,
// accounts (including archived restore), categories, backups/imports, and safe reset.
import {
  getRecoveryArchive,
  resetPersonalData,
} from '../platform/storage.js';
import {
  computeAccountMetrics,
  restoreAccount,
} from '../domain/accounts.js';
import {
  clearNode,
  el,
  haptic,
  icon,
  openConfirmDialog,
} from '../ui/components.js';
import {
  getStorageSession,
  isNativeAndroid,
  syncNativeScreenPrivacy,
} from '../platform/runtime.js';
import {
  clearUndoBuffer,
} from '../domain/transactions.js';
import {
  actions,
  app,
  applyThemeAndPrefs,
  commitState,
  dom,
  downloadJSONBackup,
  fmt,
  renderAll,
  safeTriggerDownload,
  switchDemoMode,
  toastManager,
  undoBuffer,
  updateSettings,
  views,
  writeProfile,
} from '../ui/store.js';

const MAX_TEXT_IMPORT_BYTES = 15 * 1024 * 1024;

export function createStatementInput() {
  return el('input', {
    type: 'file',
    accept: '.csv,.txt,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (/\.xlsx?$/i.test(file.name)) {
          actions.openMBankImportSheet(await actions.readMBankFile(file));
        } else {
          if (file.size > MAX_TEXT_IMPORT_BYTES) {
            toastManager.show('CSV-файл слишком большой (максимум 15 МБ)');
            return;
          }
          actions.openCSVImportSheet(await file.text());
        }
      } catch (error) {
        toastManager.show(error?.message || 'Не удалось открыть выписку');
      }
    },
  });
}

export function renderSettingsView() {
  const container = views.settings;
  clearNode(container);
  const state = app.state;
  const androidApp = isNativeAndroid();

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
      el('option', {
        value: `${code}|${sym}`,
        text: label,
        selected: state.settings.currencyCode === code || state.settings.currencySymbol === sym,
      }),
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

  const privacyRow = androidApp
    ? el(
        'div',
        { className: 'row-between' },
        el(
          'div',
          { className: 'stack-xs', style: { gap: '2px' } },
          el('span', { style: { fontWeight: '600' }, text: 'Защита экрана (запрет скриншотов)' }),
          el('span', { className: 'metric-sub', text: 'Скрывает балансы в списке недавних приложений и блокирует снимки экрана' }),
        ),
        makeSwitch(
          state.settings.privacyScreen !== false,
          async () => {
            const nextPrivacy = !(state.settings.privacyScreen !== false);
            const res = await syncNativeScreenPrivacy(nextPrivacy);
            if (!res?.ok) {
              toastManager.show(res?.message || 'Не удалось изменить защиту экрана');
              renderSettingsView();
              return;
            }
            await updateSettings({ privacyScreen: res.enabled });
          },
          'Защита экрана от скриншотов',
        ),
      )
    : null;

  const prefsCard = el(
    'section',
    { className: 'card stack-md', 'aria-label': 'Основные настройки' },
    el('h2', { className: 'section-title', text: 'Персонализация' }),
    el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Имя пользователя' }), nameInput),
    el(
      'div',
      { className: 'stack-md' },
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Валюта' }),
        currencySel,
        el('span', { className: 'metric-sub', text: 'Меняет обозначение и проверку выписок без пересчёта прошлых сумм' }),
      ),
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
    privacyRow,
    el(
      'div',
      { className: 'row-between' },
      el('div', { className: 'stack-xs', style: { gap: '2px' } }, el('span', { style: { fontWeight: '600' }, text: 'Демонстрационный режим' }), el('span', { className: 'metric-sub', text: 'Отдельная песочница с примерами' })),
      makeSwitch(app.demoActive, async () => {
        await switchDemoMode(!app.demoActive);
      }, 'Демонстрационный режим'),
    ),
  );

  // 2. Accounts Manager (active + archived with direct detail view and restore)
  const accountsGroup = el('div', { className: 'settings-group' });
  const sortedAccounts = [
    ...state.accounts.filter((a) => !a.archived),
    ...state.accounts.filter((a) => a.archived),
  ];
  for (const acc of sortedAccounts) {
    const m = computeAccountMetrics(acc, state.transactions);
    accountsGroup.appendChild(
      el(
        'div',
        { className: 'settings-row' },
        el(
          'button',
          {
            type: 'button',
            className: 'row-gap',
            style: { minWidth: 0, flex: 1, textAlign: 'left' },
            onClick: () => actions.openAccountDetailSheet(acc.id),
          },
          el('span', { className: 'icon-badge', style: { backgroundColor: `${acc.color}22`, color: acc.color } }, icon(acc.icon, 16)),
          el(
            'div',
            { className: 'settings-row-meta' },
            el(
              'div',
              { className: 'row-gap', style: { gap: '6px' } },
              el('span', { className: 'settings-row-title', text: acc.name }),
              acc.archived ? el('span', { className: 'archived-badge', text: 'Архив' }) : null,
            ),
            el('div', { className: 'settings-row-sub money', text: `${fmt(m.currentBalance)} · ${m.txCount} опер.` }),
          ),
        ),
        acc.archived
          ? el('button', {
              type: 'button',
              className: 'btn-secondary',
              text: 'Восстановить',
              onClick: async () => {
                const res = restoreAccount(app.state, acc.id);
                if (!await commitState(res.state, { animateBalance: true })) return;
                toastManager.show(`Счёт «${acc.name}» восстановлен из архива`);
              },
            })
          : el('button', {
              type: 'button',
              className: 'icon-btn',
              'aria-label': `Редактировать счёт ${acc.name}`,
              onClick: () => actions.openAccountEditorSheet(acc.id),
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
          onClick: () => actions.openCategoryEditorSheet({ editCatId: cat.id }),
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
  const storageSession = getStorageSession();
  const usage = storageSession.getUsageInfo();
  const usedKB = Math.max(1, Math.round(usage.usedBytes / 1024));
  const limitMB = Math.round(usage.quotaBytes / (1024 * 1024));
  const isStandalone = androidApp || window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

  const jsonFileInput = el('input', {
    type: 'file',
    accept: '.json,application/json',
    hidden: true,
    onChange: async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (file.size > MAX_TEXT_IMPORT_BYTES) {
          toastManager.show('Файл резервной копии слишком большой (максимум 15 МБ)');
          return;
        }
        const text = await file.text();
        actions.openBackupRestorePreviewSheet(text);
      } catch (error) {
        toastManager.show(error?.message || 'Не удалось прочитать файл резервной копии');
      }
    },
  });

  const csvFileInput = createStatementInput();

  const dataGroup = el(
    'div',
    { className: 'settings-group' },
    el(
      'button',
      { type: 'button', className: 'settings-row', onClick: () => actions.openCSVExportSheet() },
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
      { type: 'button', className: 'settings-row', onClick: () => { void downloadJSONBackup(); } },
      el('div', { className: 'settings-row-meta' }, el('div', { className: 'settings-row-title', text: 'Скачать резервную копию (JSON)' }), el('div', { className: 'settings-row-sub', text: 'Открытый JSON без шифрования · храните в защищённом месте' })),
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
      el('span', { className: 'metric-label', text: androidApp ? `Занято в приватном хранилище (до ${limitMB} МБ)` : 'Занято в localStorage' }),
      el('span', { className: 'money', style: { fontSize: '13px', fontWeight: '700' }, text: `${usedKB} КБ (${usage.percentUsed}%) · ключей: ${usage.itemCount}` }),
    ),
    el('div', { className: 'progress-track' }, el('div', { className: 'progress-fill', style: { width: `${Math.max(2, usage.percentUsed)}%` } })),
    androidApp
      ? el('div', { className: 'delta-pill is-positive' }, icon('shield', 14), 'Автономное приложение Android · без доступа в интернет')
      : isStandalone
        ? el('div', { className: 'delta-pill is-positive' }, icon('check', 14), 'Установлено как приложение на главный экран')
        : el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: 'Установить приложение на главный экран',
            onClick: async () => {
              if (app.deferredInstallPrompt) {
                app.deferredInstallPrompt.prompt();
                const choice = await app.deferredInstallPrompt.userChoice;
                app.deferredInstallPrompt = null;
                if (choice?.outcome === 'accepted') {
                  toastManager.show('Приложение добавлено на главный экран');
                }
              } else {
                openConfirmDialog(dom.dialogRoot, {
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
      text: app.demoActive ? 'Сбросить демонстрационные данные' : 'Сбросить все локальные данные',
      onClick: () => {
        const demo = app.demoActive;
        const archive = demo ? null : getRecoveryArchive(storageSession.getStore());
        const expectedRevision = storageSession.revision;
        const actionsList = demo ? [] : [
          { label: 'Сначала скачать резервную копию', onClick: () => { void downloadJSONBackup(); } },
        ];
        if (archive !== null) {
          actionsList.push({
            label: 'Скачать аварийные копии',
            onClick: () => {
              void safeTriggerDownload(
                'personal-finance-backup-recovery.json',
                archive,
                'application/json',
                androidApp ? 'Архив аварийных копий сохранён' : 'Скачивание архива начато',
              );
            },
          });
        }
        openConfirmDialog(dom.dialogRoot, {
          title: demo ? 'Сбросить примеры?' : 'Удалить все данные?',
          message: demo
            ? 'Приложение заново создаст демонстрационные примеры. Личный профиль сохранится.'
            : `Профиль «${state.settings.userName || 'Без имени'}» содержит ${state.transactions.length} операций. Все данные Ledger на этом устройстве будут удалены. ${archive === null ? 'Сначала сохраните нужные данные.' : 'Скачайте архив аварийных копий и выберите его для проверки.'}`,
          confirmLabel: demo ? 'Сбросить примеры' : 'Удалить всё',
          cancelLabel: 'Отмена',
          danger: true,
          extraActions: actionsList,
          requiredCopy: archive,
        }).then(async (confirmed) => {
          if (!confirmed || demo !== app.demoActive) return;
          const reset = await writeProfile((store) => resetPersonalData(store, archive), { expectedRevision });
          if (!reset) return;
          clearUndoBuffer(undoBuffer);
          app.state = reset;
          app.lastRenderedTotalBalance = null;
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
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title', text: 'Счета' }), el('button', { type: 'button', className: 'text-action-btn', text: '+ Счёт', onClick: () => actions.openAccountEditorSheet(null) })),
      accountsGroup,
    ),
  );
  container.appendChild(
    el(
      'section',
      { className: 'stack-sm' },
      el('div', { className: 'section-header' }, el('h2', { className: 'section-title', text: 'Категории' }), el('button', { type: 'button', className: 'text-action-btn', text: '+ Категория', onClick: () => actions.openCategoryEditorSheet({}) })),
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
