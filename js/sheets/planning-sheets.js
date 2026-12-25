// Planning bottom sheets: monthly budget, financial goals, goal contributions, and recurring payments.
import {
  formatTyiynForInput,
  getMonthRangeLabel,
  getTodayLocalYMD,
} from '../domain/finance.js';
import {
  contributeToGoal,
  createGoal,
  createRecurring,
  deleteGoal,
  deleteRecurring,
  setMonthlyBudget,
  updateGoal,
  updateRecurring,
} from '../domain/budget.js';
import {
  PICKABLE_COLORS,
  clearNode,
  el,
} from '../ui/components.js';
import {
  app,
  commitState,
  sheetManager,
  toastManager,
} from '../ui/store.js';

export function openBudgetEditorSheet(ym) {
  const currentEntry = app.state.budgets[ym] || { overallLimit: 0, categoryLimits: {} };
  const overallInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    className: 'field-input money',
    placeholder: '0 (без общего лимита)',
    value: currentEntry.overallLimit > 0 ? formatTyiynForInput(currentEntry.overallLimit) : '',
  });
  const expCats = app.state.categories.filter((c) => !c.archived && c.type === 'expense');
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
              const res = setMonthlyBudget(app.state, ym, {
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

export function openGoalEditorSheet(goalId = null) {
  const existing = goalId ? app.state.goals.find((g) => g.id === goalId) : null;
  const savingsAccounts = app.state.accounts.filter((a) => (!a.archived && a.type === 'savings') || a.id === existing?.linkedAccountId);
  let selectedColor = existing?.color || '#A69BFF';

  const nameInput = el('input', { type: 'text', className: 'field-input', placeholder: 'Например, Ноутбук', value: existing?.name || '', maxLength: 60 });
  const targetInput = el('input', { type: 'text', inputmode: 'decimal', className: 'field-input money', placeholder: '85 000,00', value: existing ? formatTyiynForInput(existing.targetAmount) : '' });
  const initInput = el('input', { type: 'text', inputmode: 'decimal', className: 'field-input money', placeholder: '0', value: existing ? formatTyiynForInput(existing.initialSaved) : '0' });
  const dateInput = el('input', { type: 'date', className: 'field-input', value: existing?.targetDate || '' });
  let mergedTransfersAction = 'preserve';
  const mergedActionSel = el(
    'select',
    {
      className: 'field-select',
      onChange: (e) => { mergedTransfersAction = e.target.value; },
    },
    el('option', { value: 'preserve', text: 'Сохранить историю переводов с датами и знаками', selected: true }),
    el('option', { value: 'keep_manual', text: 'Свернуть накопленную сумму в ручной/начальный вклад' }),
    el('option', { value: 'clear', text: 'Очистить прошлую историю переводов цели' }),
  );
  const mergedActionGroup = el(
    'div',
    { className: 'field-group', hidden: true },
    el('label', { className: 'field-label', text: 'Что сделать с прошлой историей переводов цели?' }),
    mergedActionSel,
  );
  const hasExistingTransferHistory = Boolean(
    existing
    && (existing.mergedTransfers?.length
      || (existing.linkedAccountId && app.state.transactions.some((tx) => tx.goalId === existing.id && tx.type === 'transfer'))),
  );
  const updateMergedActionVisibility = () => {
    const nextLinked = accSel.value || null;
    mergedActionGroup.hidden = !(hasExistingTransferHistory && nextLinked !== existing.linkedAccountId);
  };
  const accSel = el(
    'select',
    {
      className: 'field-select',
      onChange: () => updateMergedActionVisibility(),
    },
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
      body.appendChild(mergedActionGroup);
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
                mergedTransfersAction,
                targetDate: dateInput.value,
                color: selectedColor,
              };
              const res = existing ? updateGoal(app.state, existing.id, payload) : createGoal(app.state, payload);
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
              const res = deleteGoal(app.state, existing.id);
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

export function openGoalContributionSheet(goalId) {
  const goal = app.state.goals.find((g) => g.id === goalId);
  if (!goal) return;
  const sourceAccs = app.state.accounts.filter((a) => !a.archived && a.id !== goal.linkedAccountId);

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
        el('div', { className: 'amount-hero-box' }, amtInput, el('span', { className: 'amount-currency-tag', text: app.state.settings.currencySymbol || 'сом' })),
      );
      if (srcSel) {
        body.appendChild(
          el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Списать со счёта (внутренний перевод)' }), srcSel),
        );
      }
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Дата' }), dateInput));
      body.appendChild(el('div', { className: 'field-group' }, el('label', { className: 'field-label', text: 'Комментарий' }), commentInput));
      if (activeCheckbox) {
        body.appendChild(
          el(
            'label',
            { className: 'row-gap', style: { fontSize: '13.5px', cursor: 'pointer' } },
            activeCheckbox,
            recActive ? 'Платёж активен (снимите галочку для паузы)' : 'Возобновить регулярный платёж',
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
          text: 'Пополнить цель',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const res = contributeToGoal(app.state, goal.id, {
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

export function openRecurringEditorSheet(recId = null) {
  const activeAccounts = app.state.accounts.filter((a) => !a.archived);
  if (activeAccounts.length === 0) {
    toastManager.show('Сначала создайте счёт');
    return;
  }
  const existing = recId ? app.state.recurring.find((r) => r.id === recId) : null;
  let recType = existing?.type || 'expense';
  let recActive = existing ? Boolean(existing.active) : true;
  const selectableAccounts = existing
    ? app.state.accounts.filter((a) => !a.archived || a.id === existing.accountId)
    : activeAccounts;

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
    ...selectableAccounts.map((a) => el('option', {
      value: a.id,
      text: a.archived ? `${a.name} (в архиве)` : a.name,
      selected: existing?.accountId === a.id,
    })),
  );
  const activeCheckbox = existing
    ? el('input', {
        type: 'checkbox',
        checked: recActive,
        onChange: (e) => { recActive = e.target.checked; },
      })
    : null;
  const catSel = el('select', { className: 'field-select' });
  const dateInput = el('input', { type: 'date', className: 'field-input', value: existing?.nextDueDate || getTodayLocalYMD() });
  const commentInput = el('input', { type: 'text', className: 'field-input', placeholder: 'Заметка', value: existing?.comment || '' });
  const errorBox = el('div', { className: 'inline-error', hidden: true });

  function refillCats() {
    clearNode(catSel);
    const cats = app.state.categories.filter((c) => !c.archived && c.type === recType);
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
      if (activeCheckbox) {
        body.appendChild(
          el(
            'label',
            { className: 'row-gap', style: { fontSize: '13.5px', cursor: 'pointer' } },
            activeCheckbox,
            recActive ? 'Платёж активен (снимите галочку для паузы)' : 'Возобновить регулярный платёж',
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
                active: recActive,
                comment: commentInput.value,
              };
              const res = existing ? updateRecurring(app.state, existing.id, payload) : createRecurring(app.state, payload);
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
              const res = deleteRecurring(app.state, existing.id);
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

