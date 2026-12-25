// Profile quick sheet, transaction creator/editor (with Undo), and custom category editor.
import {
  formatTyiynForInput,
  getCurrentLocalYM,
  getTodayLocalYMD,
} from '../domain/finance.js';
import {
  createCustomCategory,
  createTransaction,
  deleteTransactionWithUndo,
  undoLastDelete,
  updateCategory,
  updateTransaction,
} from '../domain/transactions.js';
import {
  PICKABLE_CATEGORY_ICONS,
  PICKABLE_COLORS,
  clearNode,
  el,
  haptic,
  icon,
  openConfirmDialog,
} from '../ui/components.js';
import {
  actions,
  app,
  commitState,
  dom,
  sheetManager,
  toastManager,
  undoBuffer,
  updateSettings,
} from '../ui/store.js';

export function openProfileQuickSheet() {
  const nameInput = el('input', {
    type: 'text',
    className: 'field-input',
    placeholder: 'Ваше имя',
    value: app.state.settings.userName || '',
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
            text: app.state.settings.hideAmounts ? 'Показать денежные суммы' : 'Скрыть денежные суммы',
            onClick: () => {
              updateSettings({ hideAmounts: !app.state.settings.hideAmounts });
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
export function openTransactionSheet({ defaultType = 'expense', editTxId = null, defaultAccountId = null } = {}) {
  const activeAccounts = app.state.accounts.filter((a) => !a.archived);
  if (activeAccounts.length === 0) {
    openConfirmDialog(dom.dialogRoot, {
      title: 'Сначала создайте счёт',
      message: 'Чтобы добавлять операции, нужен хотя бы один активный счёт (например, Наличные или MBank).',
      confirmLabel: 'Создать счёт',
      cancelLabel: 'Отмена',
    }).then((ok) => {
      if (ok) actions.openAccountEditorSheet(null);
    });
    return;
  }

  const editingTx = editTxId ? app.state.transactions.find((t) => t.id === editTxId) : null;
  let txType = editingTx ? editingTx.type : defaultType;
  let selectedCatId = editingTx?.categoryId || null;
  let selectedAccId = editingTx?.accountId || defaultAccountId || activeAccounts[0].id;
  let selectedToAccId = editingTx?.toAccountId || (activeAccounts[1]?.id || activeAccounts[0].id);
  const initialDate = editingTx?.date || (app.selectedYM === getCurrentLocalYM() ? getTodayLocalYMD() : `${app.selectedYM}-01`);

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

  function getSelectableCategories() {
    const active = app.state.categories.filter((c) => !c.archived && c.type === txType);
    if (editingTx && editingTx.categoryId) {
      const original = app.state.categories.find((c) => c.id === editingTx.categoryId && c.type === txType);
      if (original && original.archived && !active.some((c) => c.id === original.id)) {
        return [original, ...active];
      }
    }
    return active;
  }

  function ensureDefaultCategory() {
    if (txType === 'transfer') return;
    const selectable = getSelectableCategories();
    if (!selectedCatId || !selectable.some((c) => c.id === selectedCatId)) {
      const activeOnly = selectable.filter((c) => !c.archived);
      const recentMatch = app.state.settings.recentCategoryIds.find((rid) => activeOnly.some((c) => c.id === rid));
      selectedCatId = recentMatch || activeOnly[0]?.id || selectable[0]?.id || null;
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
            haptic(6, app.state.settings.animations);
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
      ? app.state.accounts.filter((a) => !a.archived || a.id === editingTx.accountId || a.id === editingTx.toAccountId)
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
              onClick: () => actions.openAccountEditorSheet(null),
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

    // Recent categories quick chips (active only, plus original archived category when editing)
    const cats = getSelectableCategories();
    const catById = new Map(cats.map((c) => [c.id, c]));
    const recentCats = app.state.settings.recentCategoryIds
      .map((id) => catById.get(id))
      .filter((c) => c && !c.archived);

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
                haptic(6, app.state.settings.animations);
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
              haptic(6, app.state.settings.animations);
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
          el('span', { className: 'cat-tile-name', text: cat.archived ? `${cat.name} (архив)` : cat.name }),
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
          el('span', { className: 'amount-currency-tag', text: app.state.settings.currencySymbol || 'сом' }),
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
                ? updateTransaction(app.state, editingTx.id, payload)
                : createTransaction(app.state, payload);
              if (await commitState(res.state, { animateBalance: true })) {
                haptic(12, app.state.settings.animations);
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
              const res = deleteTransactionWithUndo(app.state, editingTx.id, undoBuffer);
              if (!await commitState(res.state, { animateBalance: true })) {
                const idx = undoBuffer.stack.lastIndexOf(res.snapshot);
                if (idx !== -1) undoBuffer.stack.splice(idx, 1);
                return;
              }
              haptic(14, app.state.settings.animations);
              close();
              toastManager.show('Операция удалена', {
                actionLabel: 'Отменить',
                durationMs: 6500,
                onAction: async () => {
                  try {
                    const undoRes = undoLastDelete(app.state, undoBuffer);
                    if (!await commitState(undoRes.state, { animateBalance: true })) {
                      if (undoRes.snapshot) undoBuffer.stack.push(undoRes.snapshot);
                      return;
                    }
                    toastManager.show('Операция восстановлена');
                  } catch (err) {
                    toastManager.show(err.message);
                  }
                },
              });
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


export function openCategoryEditorSheet({ editCatId = null, defaultType = 'expense', onCreated = null } = {}) {
  const existing = editCatId ? app.state.categories.find((c) => c.id === editCatId) : null;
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
                ? updateCategory(app.state, existing.id, { name: nameInput.value, icon: selectedIcon, color: selectedColor })
                : createCustomCategory(app.state, { name: nameInput.value, type: catType, icon: selectedIcon, color: selectedColor });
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
              const res = updateCategory(app.state, existing.id, { archived: !existing.archived });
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

