// CSV export, JSON backup preview/restore, MBank Excel Web Worker import, and CSV bank import sheets.
import { getTodayLocalYMD } from '../domain/finance.js';
import { saveState } from '../platform/storage.js';
import {
  applyBankCSVImport,
  applyMBankImport,
  exportTransactionsToCSV,
  guessCSVColumnMapping,
  parseCSVText,
  previewAndValidateBackup,
  previewBankCSVImport,
  previewMBankImport,
} from '../io/import-export.js';
import { bankKinds, isRefund, isSelected, selectionSummary } from '../domain/mbank-review.js';
import { MBANK_MAX_BYTES } from '../io/mbank-workbook.js';
import { clearNode, el, openConfirmDialog } from '../ui/components.js';
import { getStorageSession, isNativeAndroid } from '../platform/runtime.js';
import { clearUndoBuffer } from '../domain/transactions.js';
import {
  app,
  commitState,
  dom,
  finishCommit,
  fmt,
  safeTriggerDownload,
  sheetManager,
  toastManager,
  undoBuffer,
  writeProfile,
} from '../ui/store.js';

export function openCSVExportSheet() {
  let scope = 'all';
  const startInput = el('input', { type: 'date', className: 'field-input', value: `${app.selectedYM}-01` });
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
          onClick: async () => {
            let startDate = '';
            let endDate = '';
            if (scope === 'month') {
              startDate = `${app.selectedYM}-01`;
              endDate = `${app.selectedYM}-31`;
            } else if (scope === 'custom') {
              startDate = startInput.value;
              endDate = endInput.value;
            }
            const csv = exportTransactionsToCSV(app.state, { startDate, endDate });
            const saved = await safeTriggerDownload(
              `personal-finance-${getTodayLocalYMD()}.csv`,
              csv,
              'text/csv',
              isNativeAndroid() ? 'CSV-файл сохранён' : 'CSV файл сформирован',
            );
            if (saved) close();
          },
        }),
      );
    },
  });
}

export function openBackupRestorePreviewSheet(jsonText) {
  const result = previewAndValidateBackup(jsonText);
  if (!result.valid) {
    openConfirmDialog(dom.dialogRoot, {
      title: 'Файл резервной копии повреждён',
      message: `Восстановление отменено, текущие данные не изменены. Ошибки: ${result.errors.slice(0, 3).join('; ')}`,
      confirmLabel: 'Понятно',
      cancelLabel: '',
    });
    return;
  }

  const { preview, migratedState } = result;
  const androidApp = isNativeAndroid();
  const localPrivacyEnabled = app.state?.settings?.privacyScreen !== false;
  const backupDisablesPrivacy = androidApp && localPrivacyEnabled && migratedState.settings?.privacyScreen === false;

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
      if (backupDisablesPrivacy) {
        body.appendChild(
          el('p', {
            className: 'metric-sub',
            style: { whiteSpace: 'normal', color: 'var(--color-warning)' },
            text: 'В копии отключена защита экрана от скриншотов. На этом устройстве защита останется включённой (изменить можно в Настройках).',
          }),
        );
      }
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
            const stateToCommit = androidApp
              ? {
                  ...migratedState,
                  settings: {
                    ...migratedState.settings,
                    privacyScreen: localPrivacyEnabled,
                  },
                }
              : migratedState;
            if (await commitState(stateToCommit, { animateBalance: true })) {
              clearUndoBuffer(undoBuffer);
              close();
              toastManager.show('Данные успешно восстановлены из резервной копии');
            }
          },
        }),
      );
    },
  });
}

export async function readMBankFile(file) {
  if (file.size > MBANK_MAX_BYTES) throw new Error('Выберите Excel-файл размером до 10 МБ');
  const bytes = await file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../io/mbank-worker.js', import.meta.url));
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
    worker.onmessageerror = () => finish(reject, new Error('Не удалось передать результат разбора Excel'));
    worker.onerror = () => finish(reject, new Error('Не удалось запустить локальный разбор Excel'));
    worker.postMessage(bytes, [bytes]);
  });
}

function formatBankBalance(value) {
  if (value === null) return 'нет данных';
  if (app.state.settings.hideAmounts) return fmt(0);
  const sign = value < 0n ? '−' : '';
  const abs = value < 0n ? -value : value;
  const whole = new Intl.NumberFormat('ru-KG').format(abs / 100n);
  return `${sign}${whole},${String(abs % 100n).padStart(2, '0')} ${app.state.settings.currencySymbol || 'сом'}`;
}

const checkNames = {
  credits: 'Поступления · строки − банк',
  debits: 'Списания · строки − банк',
  declaredClosing: 'По оборотам банка − конец',
  calculatedClosing: 'По строкам − конец',
  closingCurrent: 'Конец − текущий',
  calculatedCurrent: 'По строкам − текущий',
};

function bankLine(name, amount, highlight = false) {
  return el('div', { className: 'mbank-line' },
    el('span', { text: name }),
    el('strong', { className: highlight ? 'text-warning' : '', text: formatBankBalance(amount) }),
  );
}

function bankSummary(preview) {
  const { reconciliation: b, period, currencyCode, possibleGroups, possibleExisting } = preview;
  const checks = Object.entries(b.checks);
  const differences = checks.filter(([, v]) => v !== null && v !== 0n);
  const status = {
    matched: 'Доступные суммы сходятся',
    missing: 'Нет начального или конечного остатка',
    invalid: 'Некорректные итоги банка',
    incomplete: 'Исправьте ошибки строк перед импортом. Сверка неполная',
    mismatch: 'Обнаруженные расхождения',
  }[b.status];
  const periodLabel = period.start && period.end ? `${period.start} — ${period.end}` : 'Период не указан';
  const fields = { opening: 'Начало', closing: 'Конец', current: 'Текущий остаток', credits: 'Поступления', debits: 'Списания' };
  return el('div', { className: 'stack-sm' },
    el('section', { className: 'mbank-panel' },
      el('strong', { text: 'Сверка баланса' }),
      el('small', { text: `${periodLabel} · ${currencyCode} · строк ${preview.items.length}` }),
      bankLine('Начальный остаток', b.opening),
      bankLine('Поступления по строкам', b.totals.income),
      bankLine('Списания по строкам', b.totals.expense),
      bankLine('Расчётный остаток', b.calculated),
      bankLine('Остаток по выписке', b.closing),
      bankLine('Текущий остаток', b.current),
      el('details', {},
        el('summary', { text: 'Обороты банка и все проверки' }),
        bankLine('Зачисления банка', b.credits),
        bankLine('Списания банка', b.debits),
        bankLine('Начало + приход − расход банка', b.declared),
        ...checks.map(([key, value]) => bankLine(checkNames[key], value, Boolean(value))),
      ),
    ),
    el('section', { className: 'mbank-panel' },
      el('strong', { className: b.status === 'matched' ? 'text-income' : 'text-warning', text: status }),
      ...b.invalidFields.map((key) => el('span', { text: `${fields[key]} · неверная сумма` })),
      ...differences.map(([key, value]) => bankLine(checkNames[key], value, true)),
      possibleGroups ? el('span', { text: `Возможные дубликаты в файле · групп ${possibleGroups}` }) : null,
      possibleExisting ? el('span', { text: `Похожие записи на счёте · ${possibleExisting}` }) : null,
      bankLine(`Возвраты · ${b.totals.refundCount}`, b.totals.refunds),
      el('small', { text: 'Возвраты уже входят в поступления. Баланс не выравнивается автоматически.' }),
    ),
  );
}

function comparisonText(tx) {
  return `${tx.date} ${tx.time || ''} · ${tx.type === 'income' ? '+' : '−'}${fmt(tx.amount)} · ${tx.comment || 'Без описания'}`;
}

export function openMBankImportSheet(statement) {
  const accounts = app.state.accounts.filter((a) => !a.archived);
  if (!accounts.length) {
    toastManager.show('Сначала создайте хотя бы один счёт для импорта');
    return;
  }

  const pageSize = 25;
  const decisions = new Map();
  const previewSlot = el('div', { className: 'stack-sm' });
  let accountId = '';
  let page = 0;
  let filter = 'all';
  let importButton;
  let preview = null;
  let previewRevision;
  let saving = false;

  function refresh() {
    clearNode(previewSlot);
    if (importButton) importButton.disabled = true;
    if (!accountId) {
      previewSlot.append(el('p', { className: 'text-muted', text: 'Выберите счёт, чтобы увидеть все строки и возможные повторы.' }));
      return;
    }
    if (!preview) {
      try {
        preview = previewMBankImport(statement, accountId, app.state);
        previewRevision = getStorageSession().revision;
      } catch (err) {
        previewSlot.append(el('p', { className: 'inline-error', text: err.message }));
        return;
      }
    }

    if (preview.errorCount) {
      previewSlot.append(el('strong', { className: 'text-expense', text: 'Откройте «Ошибки» и исправьте файл. До этого импорт недоступен.' }));
    }
    if (preview.requiresCurrencyConfirmation) {
      previewSlot.append(el('strong', { className: 'text-warning',
        text: `Валюта указана не для всех операций. Проверьте, что вся выписка в ${preview.currencyCode}.` }));
    }
    previewSlot.append(bankSummary(preview));
    const selection = el('section', { className: 'mbank-panel mbank-selection', 'aria-live': 'polite' });
    const filters = {
      all: ['Все операции', () => true],
      fresh: ['Новые', (i) => i.valid && !i.isDuplicate && !i.duplicateMatch && !i.fileMatch],
      matches: ['Совпадения', (i) => i.isDuplicate || i.fileMatch?.kind === 'id'],
      possible: ['Возможные дубликаты', (i) => i.fileMatch?.kind === 'possible' || i.duplicateMatch?.kind === 'possible'],
      refunds: ['Возвраты', (i) => i.valid && isRefund(i.txDraft)],
      errors: ['Ошибки', (i) => !i.valid],
      excluded: ['Исключённые', (i) => i.valid && !isSelected(i, decisions)],
    };
    const filterSelect = el('select', {
      className: 'field-select', 'aria-label': 'Фильтр операций',
      onChange: ({ target }) => {
        filter = target.value;
        page = 0;
        refresh();
        previewSlot.querySelector('[aria-label="Фильтр операций"]').scrollIntoView({ block: 'start' });
      },
    });
    function updateSelection() {
      const selected = selectionSummary(preview, decisions);
      selection.replaceChildren(
        el('strong', { text: `Выбрано ${selected.count} из ${preview.items.length}` }),
        bankLine('Сейчас на счёте Ledger', preview.accountBalance),
        bankLine('Поступления', selected.income),
        bankLine('Из них возвраты', selected.refunds),
        bankLine('Списания', selected.expense),
        bankLine('После импорта', selected.projected),
      );
      filterSelect.replaceChildren(...Object.entries(filters).map(([value, [name, test]]) =>
        el('option', { value, text: `${name} · ${preview.items.filter(test).length}`, selected: value === filter })));
      if (importButton) {
        importButton.disabled = saving || selected.count === 0 || preview.errorCount > 0;
        importButton.textContent = preview.errorCount ? `Ошибок в файле · ${preview.errorCount}`
          : `Импортировать · ${selected.count}`;
      }
    }
    updateSelection();
    previewSlot.append(selection,
      el('small', { className: 'text-muted', text: 'Точные совпадения пропущены. Возможные повторы выбраны. Сравните их перед импортом.' }),
      filterSelect,
    );
    const visible = preview.items.filter(filters[filter][1]);
    page = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1));
    const from = page * pageSize;
    const to = Math.min(from + pageSize, visible.length);
    if (!visible.length) previewSlot.append(el('span', { className: 'text-muted', text: 'Нет таких операций' }));
    const categories = Object.fromEntries(['income', 'expense'].map((type) =>
      [type, app.state.categories.filter((category) => !category.archived && category.type === type)]));
    for (const item of visible.slice(from, to)) {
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
            type: 'checkbox', checked: isSelected(item, decisions),
            onChange: ({ target }) => {
              choice.include = target.checked;
              decisions.set(item.rowIndex, choice);
              if (filter === 'excluded') refresh();
              else updateSelection();
            },
          }), 'Импортировать строку'),
          select,
        );
      }
      const match = item.duplicateMatch;
      const other = item.fileMatch;
      const kind = tx?.mbank.kind;
      previewSlot.append(el('div', { className: 'stack-sm mbank-preview-row' },
        el('strong', { text: caption }),
        kind && kind !== 'payment' ? el('strong', { className: 'text-accent', text: bankKinds[kind] }) : null,
        item.statementComment ? el('span', { text: item.statementComment }) : null,
        item.error ? el('span', { className: 'text-expense', text: item.error }) : null,
        match ? el('span', { className: 'text-warning',
          text: `${match.kind === 'possible' ? 'Похожая запись' : match.kind === 'id' ? 'Тот же ID' : 'Точное совпадение'} в Ledger · ${comparisonText(match)}` }) : null,
        other ? el('span', { className: 'text-warning',
          text: `${other.kind === 'id' ? 'Тот же ID' : 'Возможный повтор'} · строка #${other.rowIndex} из группы (${other.count}) · ${comparisonText(other.tx)}` }) : null,
        ...controls,
      ));
    }
    const turnPage = (delta) => {
      page += delta;
      refresh();
      previewSlot.querySelector('[aria-label="Фильтр операций"]').scrollIntoView({ block: 'start' });
    };
    if (visible.length > pageSize) previewSlot.append(el('div', { className: 'row-between' },
      el('button', { type: 'button', className: 'btn-secondary', text: 'Назад', disabled: !page, onClick: () => turnPage(-1) }),
      el('span', { text: `${from + 1}–${to} из ${visible.length}` }),
      el('button', { type: 'button', className: 'btn-secondary', text: 'Далее', disabled: to >= visible.length, onClick: () => turnPage(1) }),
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
            filter = 'all';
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
      importButton = el('button', {
        type: 'button', className: 'btn-primary', disabled: true, text: 'Импортировать операции',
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
              const confirmed = await openConfirmDialog(dom.dialogRoot, {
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
              const latest = previewMBankImport(statement, accountId, app.state);
              if (latest.accountBalance !== reviewed.accountBalance ||
                  latest.items.some((item, i) => item.isDuplicate !== reviewed.items[i].isDuplicate
                    || item.duplicateMatch?.kind !== reviewed.items[i].duplicateMatch?.kind)) {
                preview = latest;
                previewRevision = getStorageSession().revision;
                decisions.clear();
                refresh();
                throw new Error('История изменилась. Проверьте совпадения заново.');
              }
              result = applyMBankImport(app.state, latest, selected, { confirmedCurrency });
              if (!result.importedCount) throw new Error('Нет выбранных операций для импорта');
              return saveState(result.state, store);
            }, { expectedRevision });
            if (finishCommit(saved, result?.state, true)) {
              close();
              toastManager.show(`Импортировано: ${result.importedCount} · повторы пропущены: ${result.skippedDuplicates} · исключено: ${result.skippedExcluded}`);
            }
          } catch (err) {
            toastManager.show(err.message || 'Не удалось сохранить импорт');
          } finally {
            saving = false;
            button.disabled = !preview || preview.errorCount > 0 || !selectionSummary(preview, decisions).count;
          }
        },
      });
      footer.append(importButton);
    },
  });
}

export function openCSVImportSheet(rawText) {
  const activeAccounts = app.state.accounts.filter((a) => !a.archived);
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
  const useSplit = guess.amountCol < 0 && (guess.debitCol >= 0 || guess.creditCol >= 0);
  const mapping = {
    dateCol: guess.dateCol,
    headers: parsed.headers,
    currencyCol: guess.currencyCol,
    timeCol: guess.timeCol,
    amountCol: useSplit ? -1 : guess.amountCol,
    debitCol: useSplit ? guess.debitCol : -1,
    creditCol: useSplit ? guess.creditCol : -1,
    typeCol: guess.typeCol,
    categoryCol: guess.categoryCol,
    commentCol: guess.commentCol,
    targetAccountId: activeAccounts[0].id,
    deduplicateWithinFile: false,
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
      currentPreview = previewBankCSVImport(parsed.rows, mapping, app.state);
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
        const statusText = !item.valid
          ? item.error
          : (item.isDuplicate
            ? (item.duplicateSource === 'file' ? 'Повтор в файле' : 'Уже есть в базе')
            : 'OK');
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

      const dedupFileCheckbox = el('input', {
        type: 'checkbox',
        checked: mapping.deduplicateWithinFile,
        onChange: (e) => {
          mapping.deduplicateWithinFile = e.target.checked;
          refreshPreview();
        },
      });

      let amountSel;
      let debitSel;
      let creditSel;
      amountSel = makeColSelect(mapping.amountCol, true, (v) => {
        mapping.amountCol = v;
        if (v >= 0) {
          mapping.debitCol = -1;
          mapping.creditCol = -1;
          if (debitSel) debitSel.value = '-1';
          if (creditSel) creditSel.value = '-1';
        }
      });
      debitSel = makeColSelect(mapping.debitCol, true, (v) => {
        mapping.debitCol = v;
        if (v >= 0) {
          mapping.amountCol = -1;
          if (amountSel) amountSel.value = '-1';
        }
      });
      creditSel = makeColSelect(mapping.creditCol, true, (v) => {
        mapping.creditCol = v;
        if (v >= 0) {
          mapping.amountCol = -1;
          if (amountSel) amountSel.value = '-1';
        }
      });

      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Счёт зачисления' }), accSel));
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дата' }), makeColSelect(mapping.dateCol, false, (v) => { mapping.dateCol = v; })),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Сумма (плюс — доход, минус — расход)' }), amountSel),
        ),
      );
      body.appendChild(
        el(
          'div',
          { className: 'filter-grid-2' },
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дебет / расход (раздельно)' }), debitSel),
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Кредит / приход (раздельно)' }), creditSel),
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
        el('label', { className: 'row-gap', style: { fontSize: '13.5px', cursor: 'pointer' } }, skipDupCheckbox, 'Пропускать уже существующие операции'),
      );
      body.appendChild(
        el('label', { className: 'row-gap', style: { fontSize: '13.5px', cursor: 'pointer' } }, dedupFileCheckbox, 'Считать одинаковые строки внутри одного файла дубликатами'),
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
            const res = applyBankCSVImport(app.state, currentPreview.items, {
              skipDuplicates,
              deduplicateWithinFile: mapping.deduplicateWithinFile,
            });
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

