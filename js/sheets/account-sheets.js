// Account detail, editor, safe deletion/merge, explicit dependency resolution before archive,
// and account restoration from archive.
import { formatTyiynForInput } from '../domain/finance.js';
import { ACCOUNT_PRESETS } from '../platform/storage.js';
import {
  ACCOUNT_TYPES,
  archiveAccount,
  computeAccountMetrics,
  createAccount,
  deleteOrResolveAccount,
  getAccountDependencies,
  resolveAccountDependencies,
  restoreAccount,
  updateAccount,
} from '../domain/accounts.js';
import { sortTransactionsNewestFirst } from '../domain/transactions.js';
import {
  clearNode,
  el,
  icon,
  openConfirmDialog,
} from '../ui/components.js';
import {
  actions,
  app,
  commitState,
  dom,
  fmt,
  sheetManager,
  toastManager,
} from '../ui/store.js';
import { renderTransactionRow } from '../views/home.js';

export function openAccountDetailSheet(accountId) {
  const state = app.state;
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return;
  const metrics = computeAccountMetrics(acc, state.transactions);
  const catMap = new Map(state.categories.map((c) => [c.id, c]));
  const accMap = new Map(state.accounts.map((a) => [a.id, a]));
  const txs = sortTransactionsNewestFirst(metrics.accountTransactions);

  sheetManager.open({
    title: acc.archived ? `${acc.name} (архив)` : acc.name,
    renderBody: (body, { close }) => {
      body.appendChild(
        el(
          'div',
          { className: 'hero-card', style: { padding: '16px' } },
          el(
            'div',
            { className: 'row-between' },
            el('div', { className: 'hero-kicker', text: ACCOUNT_TYPES[acc.type]?.label || 'Счёт' }),
            acc.archived ? el('span', { className: 'archived-badge', text: 'В архиве' }) : null,
          ),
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
          metrics.totalRefunds ? el('div', { className: 'metric-card' },
            el('div', { className: 'metric-label', text: 'Возвраты' }),
            el('div', { className: 'metric-value money text-accent', text: fmt(metrics.totalRefunds) }),
          ) : null,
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

      if (acc.archived) {
        body.appendChild(
          el('button', {
            type: 'button',
            className: 'btn-primary',
            text: 'Восстановить счёт из архива',
            onClick: async () => {
              const res = restoreAccount(app.state, acc.id);
              if (await commitState(res.state, { animateBalance: true })) {
                close();
                toastManager.show(`Счёт «${acc.name}» восстановлен из архива`);
              }
            },
          }),
        );
      } else {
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
                actions.openTransactionSheet({ defaultType: 'transfer', defaultAccountId: acc.id });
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
      }
    },
  });
}

export function openAccountEditorSheet(accountId = null) {
  const state = app.state;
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
                ? updateAccount(app.state, existing.id, {
                    name: nameInput.value,
                    type: selectedType,
                    initialBalance: initBalInput.value.trim() || '0',
                    icon: preset.icon,
                    color: selectedColor,
                  })
                : createAccount(app.state, {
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

// Explicit dependency resolver before archiving: never mutates goals or recurring automatically.
export function openAccountArchiveDependenciesSheet(accountId) {
  const state = app.state;
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return;
  const deps = getAccountDependencies(state, accountId);
  const otherActive = state.accounts.filter((a) => a.id !== accountId && !a.archived);

  // User must explicitly choose a resolution for each active goal and each active recurring item.
  const goalDecisions = new Map();
  for (const goal of deps.activeGoals) {
    goalDecisions.set(goal.id, {
      goalId: goal.id,
      action: '',
      targetAccountId: otherActive[0]?.id || '',
      mergedTransfersAction: 'preserve',
    });
  }

  const recurringDecisions = new Map();
  for (const rec of deps.activeRecurring) {
    recurringDecisions.set(rec.id, {
      recurringId: rec.id,
      action: '',
      targetAccountId: otherActive[0]?.id || '',
    });
  }

  const errorBox = el('div', { className: 'inline-error', hidden: true });

  sheetManager.open({
    title: `Зависимости счёта «${acc.name}»`,
    renderBody: (body) => {
      body.appendChild(
        el(
          'p',
          { className: 'text-muted', style: { margin: 0, fontSize: '13.5px' } },
          'Архивация заблокирована, пока к счёту привязаны активные цели или регулярные платежи. Выберите действие для каждой зависимости — история операций и остаток счёта полностью сохранятся.',
        ),
      );

      if (deps.activeGoals.length > 0) {
        body.appendChild(el('h3', { className: 'section-title', text: `Активные цели (${deps.activeGoals.length})` }));
        for (const goal of deps.activeGoals) {
          const dec = goalDecisions.get(goal.id);
          const itemBox = el('div', { className: 'dep-card' });
          const hasGoalHistory = Boolean(
            goal.mergedTransfers?.length
            || state.transactions.some((tx) => tx.goalId === goal.id && tx.type === 'transfer'),
          );

          const renderGoalControls = () => {
            clearNode(itemBox);
            itemBox.appendChild(
              el(
                'div',
                { className: 'dep-row' },
                el('strong', { text: goal.name }),
                el('span', { className: 'metric-sub money', text: `Цель: ${fmt(goal.targetAmount)}` }),
              ),
            );

            const actionSel = el(
              'select',
              {
                className: 'field-select',
                onChange: (e) => {
                  dec.action = e.target.value;
                  renderGoalControls();
                },
              },
              el('option', { value: '', text: '— Выберите действие —', selected: dec.action === '' }),
              otherActive.length > 0
                ? el('option', { value: 'transfer', text: 'Перенести на другой счёт', selected: dec.action === 'transfer' })
                : null,
              el('option', { value: 'unlink', text: 'Отвязать от счёта (ручные пополнения)', selected: dec.action === 'unlink' }),
            );
            itemBox.appendChild(actionSel);

            if (dec.action === 'transfer' && otherActive.length > 0) {
              itemBox.appendChild(
                el(
                  'select',
                  {
                    className: 'field-select',
                    onChange: (e) => { dec.targetAccountId = e.target.value; },
                  },
                  ...otherActive.map((a) => el('option', { value: a.id, text: a.name, selected: a.id === dec.targetAccountId })),
                ),
              );
            }

            if ((dec.action === 'transfer' || dec.action === 'unlink') && hasGoalHistory) {
              itemBox.appendChild(
                el(
                  'div',
                  { className: 'field-group' },
                  el('label', { className: 'field-label', text: 'История прошлых переводов цели' }),
                  el(
                    'select',
                    {
                      className: 'field-select',
                      onChange: (e) => { dec.mergedTransfersAction = e.target.value; },
                    },
                    el('option', { value: 'preserve', text: 'Сохранить историю переводов с датами и знаками (рекомендуется)', selected: dec.mergedTransfersAction === 'preserve' }),
                    el('option', { value: 'keep_manual', text: 'Свернуть итоговую сумму в начальный/ручной вклад', selected: dec.mergedTransfersAction === 'keep_manual' }),
                    el('option', { value: 'clear', text: 'Очистить прошлую историю переводов цели', selected: dec.mergedTransfersAction === 'clear' }),
                  ),
                ),
              );
            }
          };

          renderGoalControls();
          body.appendChild(itemBox);
        }
      }

      if (deps.activeRecurring.length > 0) {
        body.appendChild(el('h3', { className: 'section-title', text: `Активные регулярные платежи (${deps.activeRecurring.length})` }));
        for (const rec of deps.activeRecurring) {
          const dec = recurringDecisions.get(rec.id);
          const itemBox = el('div', { className: 'dep-card' });

          const renderRecControls = () => {
            clearNode(itemBox);
            itemBox.appendChild(
              el(
                'div',
                { className: 'dep-row' },
                el('strong', { text: rec.title }),
                el('span', { className: 'metric-sub money', text: fmt(rec.amount) }),
              ),
            );

            const actionSel = el(
              'select',
              {
                className: 'field-select',
                onChange: (e) => {
                  dec.action = e.target.value;
                  renderRecControls();
                },
              },
              el('option', { value: '', text: '— Выберите действие —', selected: dec.action === '' }),
              otherActive.length > 0
                ? el('option', { value: 'transfer', text: 'Перенести на другой счёт', selected: dec.action === 'transfer' })
                : null,
              el('option', { value: 'pause', text: 'Поставить на паузу', selected: dec.action === 'pause' }),
            );
            itemBox.appendChild(actionSel);

            if (dec.action === 'transfer' && otherActive.length > 0) {
              itemBox.appendChild(
                el(
                  'select',
                  {
                    className: 'field-select',
                    onChange: (e) => { dec.targetAccountId = e.target.value; },
                  },
                  ...otherActive.map((a) => el('option', { value: a.id, text: a.name, selected: a.id === dec.targetAccountId })),
                ),
              );
            }
          };

          renderRecControls();
          body.appendChild(itemBox);
        }
      }

      body.appendChild(errorBox);
    },
    renderFooter: (footer, { close }) => {
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Применить решения и архивировать счёт',
          onClick: async () => {
            errorBox.hidden = true;
            try {
              const resolved = resolveAccountDependencies(app.state, accountId, {
                goals: [...goalDecisions.values()],
                recurring: [...recurringDecisions.values()],
              });
              const archived = archiveAccount(resolved.state, accountId);
              if (await commitState(archived.state, { animateBalance: true })) {
                close();
                toastManager.show('Зависимости обновлены, счёт перемещён в архив');
              }
            } catch (err) {
              errorBox.textContent = err.message;
              errorBox.hidden = false;
            }
          },
        }),
      );
      footer.appendChild(
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Отмена',
          onClick: () => close(),
        }),
      );
    },
  });
}

export function openAccountDeleteResolutionSheet(accountId) {
  const state = app.state;
  const acc = state.accounts.find((a) => a.id === accountId);
  if (!acc) return;
  const deps = getAccountDependencies(state, accountId);
  const otherActive = state.accounts.filter((a) => a.id !== accountId && !a.archived);

  if (!deps.hasDependencies) {
    openConfirmDialog(dom.dialogRoot, {
      title: `Удалить счёт «${acc.name}»?`,
      message: 'По этому счёту нет операций, его можно удалить безвозвратно.',
      confirmLabel: 'Удалить',
      danger: true,
    }).then(async (ok) => {
      if (!ok) return;
      const res = deleteOrResolveAccount(app.state, accountId, { mode: 'delete' });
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
          `Связано операций: ${deps.txCount}, активных целей: ${deps.activeGoals.length}, активных регулярных платежей: ${deps.activeRecurring.length}. Для сохранения целостности учёта выберите действие:`,
        ),
      );

      body.appendChild(
        el(
          'div',
          { className: 'card stack-sm' },
          el('h3', { className: 'section-title', text: 'Архивировать счёт' }),
          el('p', {
            className: 'metric-sub',
            style: { whiteSpace: 'normal' },
            text: deps.hasActiveDependencies
              ? `Нельзя архивировать напрямую: к счёту привязано ${deps.activeGoals.length} цел. и ${deps.activeRecurring.length} акт. регулярн. платеж. Нажмите ниже, чтобы перенести, приостановить или отвязать их вручную.`
              : 'Счёт скроется из активного списка, а вся история операций и остаток сохранятся. Счёт можно восстановить из архива в любой момент.',
          }),
          el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: deps.hasActiveDependencies ? 'Разобрать зависимости и архивировать' : 'Отправить в архив',
            onClick: async () => {
              if (deps.hasActiveDependencies) {
                close();
                openAccountArchiveDependenciesSheet(accountId);
                return;
              }
              try {
                const res = archiveAccount(app.state, accountId);
                if (await commitState(res.state, { animateBalance: true })) {
                  close();
                  toastManager.show('Счёт перемещён в архив');
                }
              } catch (err) {
                toastManager.show(err.message);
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
            el('p', { className: 'metric-sub', style: { whiteSpace: 'normal' }, text: 'Начальный остаток и операции перейдут на выбранный счёт. Переводы между этими счетами исчезнут из списка операций, а взносы на цели останутся в истории целей.' }),
            targetSel,
            el('button', {
              type: 'button',
              className: 'btn-danger',
              text: 'Перенести и удалить счёт',
              onClick: async () => {
                const res = deleteOrResolveAccount(app.state, accountId, {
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
