import { suite, test, assert } from './harness.js';
import { createBackupPayload, previewAndValidateBackup } from '../js/import-export.js';
import { createDefaultState } from '../js/storage.js';
import { createAccount, computeTotalBalance, deleteOrResolveAccount } from '../js/accounts.js';
import { createTransaction } from '../js/transactions.js';
import {
  setMonthlyBudget,
  computeMonthlyBudgetStatus,
  computeExpenseForecast,
  createGoal,
  contributeToGoal,
  computeGoalStatus,
  createRecurring,
  getRecurringStatus,
  confirmRecurringPayment,
} from '../js/budget.js';
import { computeAnalytics, generateFinancialInsights } from '../js/analytics.js';

function buildFixtureState() {
  let state = createDefaultState();
  ({ state } = createAccount(state, { name: 'MBank', type: 'mbank', initialBalance: 100000 }));
  ({ state } = createAccount(state, { name: 'Накопительный счёт', type: 'savings', initialBalance: 200000 }));
  const [mbank, savings] = state.accounts;

  // Previous month (2026-11)
  ({ state } = createTransaction(state, {
    type: 'income', amount: 1000000, accountId: mbank.id, categoryId: 'cat_inc_salary', date: '2026-11-05', comment: 'Зарплата ноябрь',
  }));
  ({ state } = createTransaction(state, {
    type: 'expense', amount: 400000, accountId: mbank.id, categoryId: 'cat_exp_groceries', date: '2026-11-10', comment: 'Продукты ноябрь',
  }));

  // Current month (2026-12)
  ({ state } = createTransaction(state, {
    type: 'income', amount: 1200000, accountId: mbank.id, categoryId: 'cat_inc_salary', date: '2026-12-01', comment: 'Зарплата декабрь',
  }));
  ({ state } = createTransaction(state, {
    type: 'expense', amount: 500000, accountId: mbank.id, categoryId: 'cat_exp_groceries', date: '2026-12-02', comment: 'Продукты',
  }));
  ({ state } = createTransaction(state, {
    type: 'expense', amount: 350000, accountId: mbank.id, categoryId: 'cat_exp_cafe', date: '2026-12-04', comment: 'Кафе',
  }));
  // Internal transfer should NEVER inflate income or expense
  ({ state } = createTransaction(state, {
    type: 'transfer', amount: 300000, accountId: mbank.id, toAccountId: savings.id, date: '2026-12-05', comment: 'Перевод на вклад',
  }));

  return state;
}

suite('Budget — Monthly Limits & Forecast', () => {
  test('computes warning at >=80% and exceeded at >100% while ignoring transfers', () => {
    let state = buildFixtureState();
    ({ state } = setMonthlyBudget(state, '2026-12', {
      overallLimit: 1000000, // 10,000.00; spent is 850,000 -> 85%
      categoryLimits: {
        cat_exp_groceries: 400000, // spent 500,000 -> 125% exceeded
        cat_exp_cafe: 500000, // spent 350,000 -> 70% ok
      },
    }));

    const status = computeMonthlyBudgetStatus(state, '2026-12', '2026-12-06');
    assert.equal(status.spent, 850000);
    assert.equal(status.remaining, 150000);
    assert.equal(status.usageBps, 8500);
    assert.equal(status.status, 'warning');
    assert.equal(status.daysRemaining, 26); // Dec 6..Dec 31 inclusive

    const groc = status.categories.find((c) => c.categoryId === 'cat_exp_groceries');
    assert.equal(groc.status, 'exceeded');
    assert.equal(groc.remaining, -100000);

    const cafe = status.categories.find((c) => c.categoryId === 'cat_exp_cafe');
    assert.equal(cafe.status, 'ok');
  });

  test('computes pace forecast only when observations are sufficient and includes disclaimer', () => {
    let state = buildFixtureState();
    ({ state } = setMonthlyBudget(state, '2026-12', { overallLimit: 2000000, categoryLimits: {} }));

    // Too early (day 1) -> insufficient observations
    const tooEarly = computeExpenseForecast(state, '2026-12', '2026-12-01');
    assert.equal(tooEarly.available, false);

    // Day 6 with 2 expense days -> available
    const forecast = computeExpenseForecast(state, '2026-12', '2026-12-06');
    assert.equal(forecast.available, true);
    assert.ok(forecast.projectedTotal > 2000000);
    assert.ok(forecast.projectedDeficit > 0);
    assert.match(forecast.disclaimer, /Математическая оценка/);
  });
});

suite('Goals & Recurring — Zero Double Counting & Explicit Payment Confirmation', () => {
  test('contributing to a savings-linked goal creates an internal transfer without inflating total balance or expenses', () => {
    let state = buildFixtureState();
    const [mbank, savings] = state.accounts;
    const totalBefore = computeTotalBalance(state.accounts, state.transactions);

    let goal;
    ({ state, goal } = createGoal(state, {
      name: 'Ноутбук',
      targetAmount: 1000000,
      initialSaved: 200000,
      linkedAccountId: savings.id,
      targetDate: '2027-04-06',
    }));

    ({ state } = contributeToGoal(state, goal.id, {
      amount: 150000,
      fromAccountId: mbank.id,
      date: '2026-12-06',
      comment: 'Пополнение цели',
    }));

    assert.equal(computeTotalBalance(state.accounts, state.transactions), totalBefore);
    const goalStatus = computeGoalStatus(state.goals[0], state, '2026-12-06');
    assert.equal(goalStatus.savedAmount, 350000);
    assert.equal(goalStatus.remainingAmount, 650000);
    assert.equal(goalStatus.progressBps, 3500);
    assert.ok(goalStatus.requiredMonthlyContribution > 0);
  });

  test('recurring obligations never auto-deduct until explicitly confirmed', () => {
    let state = buildFixtureState();
    const [mbank] = state.accounts;
    let rec;
    ({ state, recurring: rec } = createRecurring(state, {
      title: 'Подписка на музыку',
      kind: 'subscription',
      amount: 25000,
      type: 'expense',
      categoryId: 'cat_exp_subscriptions',
      accountId: mbank.id,
      frequency: 'monthly',
      nextDueDate: '2026-12-06',
    }));

    const txCountBefore = state.transactions.length;
    const status = getRecurringStatus(rec, '2026-12-06');
    assert.equal(status.status, 'due_today');
    assert.equal(state.transactions.length, txCountBefore);

    ({ state } = confirmRecurringPayment(state, rec.id, '2026-12-06'));
    assert.equal(state.transactions.length, txCountBefore + 1);
    const updatedRec = state.recurring.find((r) => r.id === rec.id);
    assert.equal(updatedRec.lastPaidDate, '2026-12-06');
    assert.equal(updatedRec.nextDueDate, '2027-01-06');
  });
});

suite('Analytics — KPIs, Chart Series & Local Insights', () => {
  test('computes all 9 KPIs, period comparisons, negative-capable cumulative balance, and local insights', () => {
    let state = buildFixtureState();
    const [mbank] = state.accounts;
    ({ state } = createRecurring(state, {
      title: 'Интернет',
      kind: 'subscription',
      amount: 120000,
      type: 'expense',
      categoryId: 'cat_exp_telecom',
      accountId: mbank.id,
      frequency: 'monthly',
      nextDueDate: '2026-12-09',
    }));

    const analytics = computeAnalytics(state, { mode: 'month', ym: '2026-12', firstDayOfWeek: 1 }, '2026-12-06');
    assert.equal(analytics.kpis.totalIncome, 1200000);
    assert.equal(analytics.kpis.totalExpense, 850000);
    assert.equal(analytics.kpis.netCashFlow, 350000);
    assert.equal(analytics.kpis.transactionCount, 4); // 1 inc + 2 exp + 1 transfer in period
    assert.equal(analytics.kpis.topCategory.categoryId, 'cat_exp_groceries');
    assert.equal(analytics.kpis.maxExpense.amount, 500000);
    assert.ok(analytics.kpis.savingsRateBps !== null);

    // Comparison against Nov 2026 (income 1,000,000 -> 1,200,000 = +20%, expense 400,000 -> 850,000 = +112.5%)
    assert.equal(analytics.comparison.incomeDeltaBps, 2000);
    assert.equal(analytics.comparison.expenseDeltaBps, 11250);

    // Chart series checks
    assert.equal(analytics.series.dailyExpenseSeries.length, 31);
    assert.equal(analytics.series.cumulativeBalanceSeries.length, 31);
    const lastPoint = analytics.series.cumulativeBalanceSeries[analytics.series.cumulativeBalanceSeries.length - 1];
    assert.equal(lastPoint.balance, computeTotalBalance(state.accounts, state.transactions));
    assert.equal(analytics.series.monthlyComparisonSeries.length, 6);
    assert.equal(analytics.series.calendarHeatmapSeries.days.length, 31);

    const insights = generateFinancialInsights(analytics, state, '2026-12-06');
    assert.ok(insights.length >= 4);
  });

  test('cumulativeBalanceSeries handles negative balances cleanly and empty state produces neutral insights', () => {
    let state = createDefaultState();
    ({ state } = createAccount(state, { name: 'Карта', type: 'card', initialBalance: 0 }));
    const emptyAnalytics = computeAnalytics(state, { mode: 'month', ym: '2026-12' }, '2026-12-06');
    assert.equal(emptyAnalytics.kpis.totalIncome, 0);
    assert.equal(emptyAnalytics.kpis.savingsRateBps, null);
    const emptyInsights = generateFinancialInsights(emptyAnalytics, state, '2026-12-06');
    assert.equal(emptyInsights.length, 1);
    assert.equal(emptyInsights[0].tone, 'neutral');

    // Add expense exceeding initial balance -> negative cumulative balance
    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: 50000,
      accountId: state.accounts[0].id,
      categoryId: 'cat_exp_other',
      date: '2026-12-03',
    }));
    const negAnalytics = computeAnalytics(state, { mode: 'month', ym: '2026-12' }, '2026-12-06');
    assert.equal(negAnalytics.series.cumulativeBalanceSeries[2].balance, -50000);
  });
});

suite('Goals and budgets — preservation of amounts', () => {
  test('merging either side preserves signed goal history through backup and restore', () => {
    let state = buildFixtureState();
    const [bank, savings] = state.accounts;
    const goal = createGoal(state, { name: 'Покупка', linkedAccountId: savings.id, targetAmount: 50000 });
    state = contributeToGoal(goal.state, goal.goal.id, {
      fromAccountId: bank.id, amount: 25000, date: '2026-12-03', comment: 'Взнос',
    }).state;
    state = createTransaction(state, {
      type: 'transfer', accountId: savings.id, toAccountId: bank.id, goalId: goal.goal.id,
      amount: 5000, date: '2026-12-04', comment: 'Возврат',
    }).state;
    const before = computeGoalStatus(goal.goal, state);
    for (const [source, target] of [[bank, savings], [savings, bank]]) {
      const merged = deleteOrResolveAccount(state, source.id, { mode: 'transfer', targetAccountId: target.id }).state;
      const backup = createBackupPayload(merged);
      assert.equal(merged.schemaVersion, 2);
      assert.equal(backup.schemaVersion, 3);
      assert.equal(backup.data.schemaVersion, 3);
      const { preview, migratedState: restored } = previewAndValidateBackup(JSON.stringify(backup));
      assert.equal(preview.schemaVersion, 3);
      assert.equal(restored.schemaVersion, 2);
      const legacy = structuredClone(backup);
      legacy.schemaVersion = legacy.data.schemaVersion = 2;
      assert.deepEqual(previewAndValidateBackup(JSON.stringify(legacy)).migratedState, restored);
      delete legacy.data.goals[0].mergedTransfers;
      legacy.schemaVersion = legacy.data.schemaVersion = 3;
      assert.equal(previewAndValidateBackup(JSON.stringify(legacy)).valid, false);
      assert.equal(computeTotalBalance(restored.accounts, restored.transactions), computeTotalBalance(state.accounts, state.transactions));
      const after = computeGoalStatus(restored.goals[0], restored);
      assert.equal(after.savedAmount, 20000);
      assert.deepEqual(after.history, before.history);
      assert.equal(after.linkedAccount.id, target.id);
      backup.data.goals[0].mergedTransfers[0].amount = 0.1;
      assert.equal(previewAndValidateBackup(JSON.stringify(backup)).valid, false);
    }
  });

  test('tiny income and limits with a large expense keep the dashboard and alerts available', () => {
    const state = buildFixtureState();
    state.transactions = state.transactions.filter(t => t.date === '2026-12-01' || t.date === '2026-12-02');
    for (const tx of state.transactions) tx.amount = tx.type === 'income' ? 1 : 1000000000000;
    state.budgets['2026-12'] = { overallLimit: 1, categoryLimits: { cat_exp_groceries: 1 } };
    const analytics = computeAnalytics(state, { mode: 'month', ym: '2026-12' }, '2026-12-10');
    assert.equal(analytics.kpis.savingsRateBps, null);
    assert.equal(analytics.kpis.netCashFlow, -999999999999);
    const budget = computeMonthlyBudgetStatus(state, '2026-12', '2026-12-10');
    assert.equal(budget.status, 'exceeded');
    assert.equal(budget.categories[0].status, 'exceeded');
    const goal = createGoal(state, { name: 'Тест', initialSaved: 1000000000000, targetAmount: 1 });
    assert.equal(computeGoalStatus(goal.goal, goal.state).progressBps, 10000);
  });
});
