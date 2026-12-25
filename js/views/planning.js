// Planning view: monthly budgets, spending pace forecast, goals, and recurring payments.
import {
  formatBasisPoints,
  formatHumanDateRU,
  getMonthRangeLabel,
  getTodayLocalYMD,
  shiftMonth,
} from '../domain/finance.js';
import {
  computeExpenseForecast,
  computeGoalStatus,
  computeMonthlyBudgetStatus,
  confirmRecurringPayment,
  getRecurringStatus,
  updateRecurring,
} from '../domain/budget.js';
import { clearNode, el, icon, openConfirmDialog } from '../ui/components.js';
import {
  actions,
  app,
  commitState,
  dom,
  fmt,
  openMonthYearPicker,
  toastManager,
  views,
} from '../ui/store.js';

export function renderPlanningView() {
  const container = views.planning;
  clearNode(container);

  const todayYMD = getTodayLocalYMD();
  const budget = computeMonthlyBudgetStatus(app.state, app.selectedYM, todayYMD);
  const forecast = computeExpenseForecast(app.state, app.selectedYM, todayYMD);

  const monthBar = el(
    'div',
    { className: 'month-switcher' },
    el('button', {
      type: 'button',
      className: 'month-nav-btn',
      'aria-label': 'Предыдущий месяц',
      onClick: () => {
        app.selectedYM = shiftMonth(app.selectedYM, -1);
        renderPlanningView();
      },
    }, icon('chevronLeft', 18)),
    el('button', {
      type: 'button',
      className: 'month-label-btn',
      onClick: () =>
        openMonthYearPicker(app.selectedYM, (ym) => {
          app.selectedYM = ym;
          renderPlanningView();
        }),
    }, icon('calendar', 16), getMonthRangeLabel(app.selectedYM)),
    el('button', {
      type: 'button',
      className: 'month-nav-btn',
      'aria-label': 'Следующий месяц',
      onClick: () => {
        app.selectedYM = shiftMonth(app.selectedYM, 1);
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
        onClick: () => actions.openBudgetEditorSheet(app.selectedYM),
      }),
    ),
  );

  if (budget.overallLimit === 0 && budget.categories.filter((c) => c.limit > 0).length === 0) {
    budgetCard.appendChild(
      el(
        'div',
        { className: 'empty-state', style: { padding: '18px' } },
        el('p', { className: 'empty-desc', text: `Установите общий лимит или лимиты по категориям на ${getMonthRangeLabel(app.selectedYM)}.` }),
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: 'Настроить бюджет',
          onClick: () => actions.openBudgetEditorSheet(app.selectedYM),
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
      el('button', { type: 'button', className: 'text-action-btn', text: '+ Цель', onClick: () => actions.openGoalEditorSheet(null) }),
    ),
  );

  if (app.state.goals.length === 0) {
    goalsSection.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('p', { className: 'empty-desc', text: 'Создайте финансовую цель: ноутбук, обучение, финансовая подушка или крупная покупка.' }),
        el('button', { type: 'button', className: 'btn-secondary', text: 'Создать цель', onClick: () => actions.openGoalEditorSheet(null) }),
      ),
    );
  } else {
    for (const goal of app.state.goals) {
      const gs = computeGoalStatus(goal, app.state, todayYMD);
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
              onClick: () => actions.openGoalContributionSheet(goal.id),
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
              onClick: () => actions.openGoalEditorSheet(goal.id),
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
      el('button', { type: 'button', className: 'text-action-btn', text: '+ Платёж', onClick: () => actions.openRecurringEditorSheet(null) }),
    ),
  );

  const freqLabel = { weekly: 'Еженедельно', monthly: 'Ежемесячно', quarterly: 'Раз в квартал', yearly: 'Ежегодно' };

  if (app.state.recurring.length === 0) {
    recSection.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('p', { className: 'empty-desc', text: 'Добавьте подписки, рассрочки, кредиты или оплату обучения. Средства списываются только по вашему подтверждению.' }),
        el('button', { type: 'button', className: 'btn-secondary', text: 'Добавить обязательство', onClick: () => actions.openRecurringEditorSheet(null) }),
      ),
    );
  } else {
    for (const item of app.state.recurring) {
      const st = getRecurringStatus(item, todayYMD);
      const pillClass = st.status === 'overdue' ? 'is-negative' : st.status === 'due_today' || st.status === 'due_soon' ? 'is-warning' : '';
      const acc = app.state.accounts.find((a) => a.id === item.accountId);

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
                      openConfirmDialog(dom.dialogRoot, {
                        title: `Подтвердить платёж «${item.title}»?`,
                        message: `Будет создана операция на сумму ${fmt(item.amount)} со счёта «${acc?.name || ''}», а дата следующего платежа сдвинется вперёд.`,
                        confirmLabel: 'Оплатить сейчас',
                      }).then(async (ok) => {
                        if (!ok) return;
                        try {
                          const res = confirmRecurringPayment(app.state, item.id, todayYMD);
                          if (!await commitState(res.state, { animateBalance: true })) return;
                          toastManager.show('Платёж подтверждён и записан в операции');
                        } catch (err) {
                          toastManager.show(err.message);
                        }
                      });
                    },
                  })
                : el('button', {
                    type: 'button',
                    className: 'btn-secondary',
                    text: 'Возобновить',
                    onClick: async () => {
                      if (!acc || acc.archived) {
                        toastManager.show('Счёт платежа в архиве — выберите другой счёт или восстановите исходный');
                        actions.openRecurringEditorSheet(item.id);
                        return;
                      }
                      try {
                        const res = updateRecurring(app.state, item.id, { active: true });
                        if (!await commitState(res.state)) return;
                        toastManager.show(`Платёж «${item.title}» возобновлён`);
                      } catch (err) {
                        toastManager.show(err.message);
                      }
                    },
                  }),
              el('button', {
                type: 'button',
                className: 'icon-btn',
                'aria-label': `Изменить ${item.title}`,
                onClick: () => actions.openRecurringEditorSheet(item.id),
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

