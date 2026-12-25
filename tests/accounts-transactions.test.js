import { suite, test, assert } from './harness.js';
import { createDefaultState, validateState } from '../js/platform/storage.js';
import {
  createAccount,
  updateAccount,
  computeAccountMetrics,
  computeTotalBalance,
  deleteOrResolveAccount,
  getAccountDependencies,
  resolveAccountDependencies,
  archiveAccount,
  restoreAccount,
} from '../js/domain/accounts.js';
import { createGoal, contributeToGoal, computeGoalStatus, createRecurring, confirmRecurringPayment } from '../js/domain/budget.js';
import { MAX_AMOUNT_TYIYN } from '../js/domain/finance.js';
import {
  createTransaction,
  updateTransaction,
  deleteTransactionWithUndo,
  undoLastDelete,
  createUndoBuffer,
  clearUndoBuffer,
  createCustomCategory,
  updateCategory,
  filterTransactions,
  groupTransactionsByDay,
} from '../js/domain/transactions.js';

function seedTwoAccounts() {
  let state = createDefaultState();
  ({ state } = createAccount(state, { name: 'MBank', type: 'mbank', initialBalance: 100000 })); // 1000.00
  ({ state } = createAccount(state, { name: 'Наличные', type: 'cash', initialBalance: 50000 })); // 500.00
  return state;
}

suite('Accounts — Balances, Transfers & Safe Deletion', () => {
  test('computes account metrics accurately and preserves total net worth on internal transfers', () => {
    let state = seedTwoAccounts();
    const [mbank, cash] = state.accounts;

    ({ state } = createTransaction(state, {
      type: 'income',
      amount: 250000,
      accountId: mbank.id,
      categoryId: 'cat_inc_salary',
      date: '2026-12-05',
      comment: 'Аванс',
    }));
    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: 45025,
      accountId: cash.id,
      categoryId: 'cat_exp_groceries',
      date: '2026-12-06',
      comment: 'Продукты',
    }));

    const totalBeforeTransfer = computeTotalBalance(state.accounts, state.transactions);
    assert.equal(totalBeforeTransfer, 100000 + 50000 + 250000 - 45025); // 354975

    // Internal transfer 1000.00 from MBank to Cash
    ({ state } = createTransaction(state, {
      type: 'transfer',
      amount: 100000,
      accountId: mbank.id,
      toAccountId: cash.id,
      date: '2026-12-06',
      comment: 'Снятие наличных',
    }));

    const totalAfterTransfer = computeTotalBalance(state.accounts, state.transactions);
    assert.equal(totalAfterTransfer, totalBeforeTransfer);

    const mbankMetrics = computeAccountMetrics(state.accounts[0], state.transactions);
    assert.equal(mbankMetrics.totalIncome, 250000);
    assert.equal(mbankMetrics.totalExpense, 0);
    assert.equal(mbankMetrics.transfersOut, 100000);
    assert.equal(mbankMetrics.currentBalance, 100000 + 250000 - 100000); // 250000

    const cashMetrics = computeAccountMetrics(state.accounts[1], state.transactions);
    assert.equal(cashMetrics.transfersIn, 100000);
    assert.equal(cashMetrics.totalExpense, 45025);
    assert.equal(cashMetrics.currentBalance, 50000 + 100000 - 45025); // 104975
  });

  test('deleting account with transactions requires migration or archiving and prevents self-transfers', () => {
    let state = seedTwoAccounts();
    const [mbank, cash] = state.accounts;

    ({ state } = createTransaction(state, {
      type: 'income',
      amount: 50000,
      accountId: cash.id,
      categoryId: 'cat_inc_gifts',
      date: '2026-12-01',
    }));
    ({ state } = createTransaction(state, {
      type: 'transfer',
      amount: 20000,
      accountId: mbank.id,
      toAccountId: cash.id,
      date: '2026-12-02',
    }));

    const totalBefore = computeTotalBalance(state.accounts, state.transactions);

    // Reject raw delete without resolution
    assert.throws(() => deleteOrResolveAccount(state, cash.id), Error);

    // Archive resolution keeps history and excludes archived account from active total unless requested
    const archivedRes = deleteOrResolveAccount(state, cash.id, { mode: 'archive' });
    assert.equal(archivedRes.state.accounts.find((a) => a.id === cash.id).archived, true);
    assert.equal(computeTotalBalance(archivedRes.state.accounts, archivedRes.state.transactions, { includeArchived: true }), totalBefore);

    // Transfer resolution migrates initialBalance & non-internal transactions cleanly with exact total balance invariance
    const migratedRes = deleteOrResolveAccount(state, cash.id, { mode: 'transfer', targetAccountId: mbank.id });
    assert.equal(migratedRes.state.accounts.length, 1);
    // Internal transfer between mbank <-> cash was eliminated so no self-transfer remains
    assert.equal(migratedRes.state.transactions.some((t) => t.accountId === t.toAccountId), false);
    assert.equal(computeTotalBalance(migratedRes.state.accounts, migratedRes.state.transactions), totalBefore);
  });

  test('explicit transfer moves an opening balance even without dependencies', () => {
    const state = seedTwoAccounts();
    const [source, target] = state.accounts;
    assert.equal(getAccountDependencies(state, source.id).hasDependencies, false);
    const result = deleteOrResolveAccount(state, source.id, { mode: 'transfer', targetAccountId: target.id });
    assert.equal(result.action, 'migrated_and_deleted');
    assert.deepEqual(result.state.accounts, [{ ...target, initialBalance: 150000 }]);
    assert.equal(validateState(result.state).valid, true);
    assert.throws(() => deleteOrResolveAccount(state, source.id, { mode: 'transfer', targetAccountId: source.id }), /другой счёт/);
    assert.deepEqual(deleteOrResolveAccount(state, source.id).state.accounts, [target]);
  });

  test('merged opening balances respect both limits with and without dependencies', () => {
    for (const sign of [1, -1]) {
      let state = seedTwoAccounts();
      const [source, target] = state.accounts;
      const resolution = { mode: 'transfer', targetAccountId: target.id };
      ({ state } = updateAccount(state, source.id, { initialBalance: sign }));
      ({ state } = updateAccount(state, target.id, { initialBalance: sign * (MAX_AMOUNT_TYIYN - 1) }));
      const merged = deleteOrResolveAccount(state, source.id, resolution);
      assert.equal(merged.state.accounts[0].initialBalance, sign * MAX_AMOUNT_TYIYN);
      ({ state } = updateAccount(state, target.id, { initialBalance: sign * MAX_AMOUNT_TYIYN }));
      assert.throws(() => deleteOrResolveAccount(state, source.id, resolution), /Начальный баланс/);
      ({ state } = createTransaction(state, {
        type: 'transfer', accountId: source.id, toAccountId: target.id, amount: 100, date: '2026-12-03',
      }));
      assert.throws(() => deleteOrResolveAccount(state, source.id, resolution), /Начальный баланс/);
    }
  });

  test('keep_manual retains withdrawals exceeding initial savings when counting later contributions', () => {
    let state = seedTwoAccounts();
    const [source, target] = state.accounts;
    let goal;
    ({ state, goal } = createGoal(state, {
      name: 'Резерв', targetAmount: 50000, initialSaved: 1000, linkedAccountId: source.id,
    }));
    ({ state } = createTransaction(state, {
      type: 'transfer', accountId: source.id, toAccountId: target.id, goalId: goal.id,
      amount: 3000, date: '2026-12-03',
    }));
    for (const action of ['unlink', 'transfer']) {
      const resolved = resolveAccountDependencies(state, source.id, {
        goals: [{ goalId: goal.id, action, targetAccountId: target.id, mergedTransfersAction: 'keep_manual' }],
      }).state;
      assert.equal(validateState(resolved).valid, true);
      assert.equal(resolved.transactions[0].goalId, null);
      const funded = contributeToGoal(resolved, goal.id, {
        fromAccountId: source.id, amount: 5000, date: '2026-12-04',
      }).state;
      assert.equal(computeGoalStatus(funded.goals[0], funded).savedAmount, 3000);
    }
  });

  test('updateAccount renames account and rejects invalid initialBalance', () => {
    let state = seedTwoAccounts();
    const accId = state.accounts[0].id;
    ({ state } = updateAccount(state, accId, { name: 'MBank Основной', initialBalance: 200000 }));
    assert.equal(state.accounts[0].name, 'MBank Основной');
    assert.equal(state.accounts[0].initialBalance, 200000);
    assert.throws(() => updateAccount(state, accId, { initialBalance: 12.34 }), Error);
    assert.throws(() => createAccount(state, { name: 'Overflow', type: 'cash', initialBalance: MAX_AMOUNT_TYIYN + 100 }), Error);
  });

  test('blocks archiving when active goals or recurring payments depend on account, resolves explicitly, preserves history/balance, and restores', () => {
    let state = seedTwoAccounts();
    const [mbank, cash] = state.accounts;
    let savings, goal, rec;
    ({ state, account: savings } = createAccount(state, { name: 'Вклад', type: 'savings', initialBalance: 300000 }));
    ({ state, goal } = createGoal(state, { name: 'Отпуск', targetAmount: 500000, linkedAccountId: savings.id }));
    ({ state } = contributeToGoal(state, goal.id, { fromAccountId: mbank.id, amount: 100000, date: '2026-12-03', comment: 'На отпуск' }));
    ({ state, recurring: rec } = createRecurring(state, {
      title: 'Интернет',
      kind: 'subscription',
      amount: 15000,
      type: 'expense',
      categoryId: 'cat_exp_telecom',
      accountId: savings.id,
      frequency: 'monthly',
      nextDueDate: '2026-12-10',
    }));

    const totalBefore = computeTotalBalance(state.accounts, state.transactions, { includeArchived: true });
    const savingsMetricsBefore = computeAccountMetrics(savings, state.transactions);

    // 1. Archiving MUST be blocked while active goal & active recurring depend on savings
    const deps = getAccountDependencies(state, savings.id);
    assert.equal(deps.hasActiveDependencies, true);
    assert.equal(deps.activeGoals.length, 1);
    assert.equal(deps.activeRecurring.length, 1);
    assert.throws(() => archiveAccount(state, savings.id), /активные цели или регулярные платежи/);
    assert.throws(() => deleteOrResolveAccount(state, savings.id, { mode: 'archive' }), /активные цели/);
    assert.throws(() => updateAccount(state, savings.id, { archived: true }), /активные цели/);

    // 2. Partial resolution (only pausing recurring) still blocks archive because goal is still linked
    const pausedOnly = resolveAccountDependencies(state, savings.id, {
      recurring: [{ recurringId: rec.id, action: 'pause' }],
    }).state;
    assert.equal(pausedOnly.recurring.find((r) => r.id === rec.id).active, false);
    assert.throws(() => archiveAccount(pausedOnly, savings.id), /активные цели/);

    // 3. Explicit manual resolution: unlink goal + pause recurring, then archive succeeds
    const resolved = resolveAccountDependencies(state, savings.id, {
      goals: [{ goalId: goal.id, action: 'unlink' }],
      recurring: [{ recurringId: rec.id, action: 'pause' }],
    }).state;
    const archived = archiveAccount(resolved, savings.id);
    assert.equal(archived.action, 'archived');
    const archivedAcc = archived.state.accounts.find((a) => a.id === savings.id);
    assert.equal(archivedAcc.archived, true);

    // 4. Full transaction history & balance of archived account are preserved
    const metricsWhileArchived = computeAccountMetrics(archivedAcc, archived.state.transactions);
    assert.equal(metricsWhileArchived.currentBalance, savingsMetricsBefore.currentBalance);
    assert.equal(metricsWhileArchived.txCount, savingsMetricsBefore.txCount);
    assert.equal(computeTotalBalance(archived.state.accounts, archived.state.transactions, { includeArchived: true }), totalBefore);
    // Active total excludes archived account until restored
    assert.equal(
      computeTotalBalance(archived.state.accounts, archived.state.transactions, { includeArchived: false }),
      totalBefore - savingsMetricsBefore.currentBalance,
    );

    // 5. Transferring dependencies to another active account also works
    const transferred = resolveAccountDependencies(state, savings.id, {
      goals: [{ goalId: goal.id, action: 'transfer', targetAccountId: mbank.id }],
      recurring: [{ recurringId: rec.id, action: 'transfer', targetAccountId: cash.id }],
    }).state;
    assert.equal(transferred.goals.find((g) => g.id === goal.id).linkedAccountId, mbank.id);
    assert.equal(transferred.recurring.find((r) => r.id === rec.id).accountId, cash.id);
    const archivedAfterTransfer = archiveAccount(transferred, savings.id);
    assert.equal(archivedAfterTransfer.state.accounts.find((a) => a.id === savings.id).archived, true);

    // 6. Restore from archive brings account, balance & history back cleanly
    const restored = restoreAccount(archived.state, savings.id);
    assert.equal(restored.action, 'restored');
    assert.equal(restored.state.accounts.find((a) => a.id === savings.id).archived, false);
    assert.equal(computeTotalBalance(restored.state.accounts, restored.state.transactions), totalBefore);
    assert.equal(computeAccountMetrics(restored.state.accounts.find((a) => a.id === savings.id), restored.state.transactions).txCount, savingsMetricsBefore.txCount);

    // Confirming a paused recurring payment is blocked
    assert.throws(() => confirmRecurringPayment(archived.state, rec.id, '2026-12-10'), /паузе/);
  });

  test('updateTransaction clears dangling goalId when type changes away from transfer', () => {
    let state = seedTwoAccounts();
    const [mbank, cash] = state.accounts;
    let goal, tx;
    ({ state, goal } = createGoal(state, { name: 'Резерв', targetAmount: 200000, linkedAccountId: cash.id }));
    ({ state, transaction: tx } = contributeToGoal(state, goal.id, { fromAccountId: mbank.id, amount: 20000, date: '2026-12-05' }));
    assert.equal(tx.goalId, goal.id);
    assert.equal(computeGoalStatus(state.goals[0], state).savedAmount, 20000);

    ({ state, transaction: tx } = updateTransaction(state, tx.id, {
      type: 'expense',
      categoryId: 'cat_exp_other',
    }));
    assert.equal(tx.goalId, null);
    assert.equal(computeGoalStatus(state.goals[0], state).savedAmount, 0);
  });
});

suite('Transactions — CRUD, Undo, Categories, Filter & Grouping', () => {
  test('creates, updates, deletes with undo, and tracks MRU recent categories', () => {
    let state = seedTwoAccounts();
    const [mbank] = state.accounts;
    const undoBuffer = createUndoBuffer();

    let tx;
    ({ state, transaction: tx } = createTransaction(state, {
      type: 'expense',
      amount: '125,50',
      accountId: mbank.id,
      categoryId: 'cat_exp_cafe',
      date: '2026-12-06',
      time: '12:30',
      comment: 'Кофе',
    }));
    assert.equal(tx.amount, 12550);
    assert.equal(state.settings.recentCategoryIds[0], 'cat_exp_cafe');

    ({ state, transaction: tx } = updateTransaction(state, tx.id, {
      amount: '150,00',
      comment: 'Кофе и круассан',
    }));
    assert.equal(tx.amount, 15000);
    assert.equal(tx.comment, 'Кофе и круассан');

    ({ state } = deleteTransactionWithUndo(state, tx.id, undoBuffer));
    assert.equal(state.transactions.length, 0);

    ({ state } = undoLastDelete(state, undoBuffer));
    assert.equal(state.transactions.length, 1);
    assert.equal(state.transactions[0].amount, 15000);
    assert.equal(state.transactions[0].comment, 'Кофе и круассан');
  });

  test('creates and updates custom categories', () => {
    let state = seedTwoAccounts();
    let cat;
    ({ state, category: cat } = createCustomCategory(state, {
      name: 'Питомцы',
      type: 'expense',
      icon: 'heart',
      color: '#34D399',
    }));
    assert.equal(cat.isCustom, true);
    assert.equal(cat.name, 'Питомцы');

    ({ state } = updateCategory(state, cat.id, { name: 'Домашние питомцы' }));
    assert.equal(state.categories.find((c) => c.id === cat.id).name, 'Домашние питомцы');
  });

  test('filters by query, type, category, account (including transfer destination), date, and amount range', () => {
    let state = seedTwoAccounts();
    const [mbank, cash] = state.accounts;

    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: 35000,
      accountId: mbank.id,
      categoryId: 'cat_exp_groceries',
      date: '2026-12-05',
      comment: 'Сыр и хлеб',
    }));
    ({ state } = createTransaction(state, {
      type: 'income',
      amount: 500000,
      accountId: mbank.id,
      categoryId: 'cat_inc_salary',
      date: '2026-12-06',
      comment: 'Зарплата',
    }));
    ({ state } = createTransaction(state, {
      type: 'transfer',
      amount: 100000,
      accountId: mbank.id,
      toAccountId: cash.id,
      date: '2026-12-06',
      comment: 'На наличные',
    }));

    assert.equal(
      filterTransactions(state.transactions, state.categories, state.accounts, { query: 'хлеб' }).length,
      1,
    );
    assert.equal(
      filterTransactions(state.transactions, state.categories, state.accounts, { accountId: cash.id }).length,
      1,
    );
    assert.equal(
      filterTransactions(state.transactions, state.categories, state.accounts, { type: 'expense', minAmount: 30000, maxAmount: 40000 }).length,
      1,
    );
    assert.equal(
      filterTransactions(state.transactions, state.categories, state.accounts, { startDate: '2026-12-06', endDate: '2026-12-06' }).length,
      2,
    );
  });

  test('groupTransactionsByDay labels Сегодня/Вчера and excludes transfers from daily net flow', () => {
    let state = seedTwoAccounts();
    const [mbank, cash] = state.accounts;

    ({ state } = createTransaction(state, {
      type: 'income',
      amount: 100000,
      accountId: mbank.id,
      categoryId: 'cat_inc_salary',
      date: '2026-12-06',
      time: '09:00',
    }));
    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: 25000,
      accountId: mbank.id,
      categoryId: 'cat_exp_cafe',
      date: '2026-12-06',
      time: '13:00',
    }));
    ({ state } = createTransaction(state, {
      type: 'transfer',
      amount: 50000,
      accountId: mbank.id,
      toAccountId: cash.id,
      date: '2026-12-06',
      time: '14:00',
    }));
    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: 10000,
      accountId: cash.id,
      categoryId: 'cat_exp_transport',
      date: '2026-12-05',
      time: '18:00',
    }));

    const groups = groupTransactionsByDay(state.transactions, '2026-12-06');
    assert.equal(groups.length, 2);
    assert.equal(groups[0].title, 'Сегодня');
    assert.equal(groups[0].dailyNetFlow, 75000);
    assert.equal(groups[1].title, 'Вчера');
    assert.equal(groups[1].dailyNetFlow, -10000);
  });

  test('undoLastDelete preserves stack on validation failure, sanitizes dangling goal/recurring links, and clearUndoBuffer resets stack', () => {
    let state = createDefaultState();
    let mbank;
    let savings;
    let goal;
    let rec;
    let tx;
    ({ state, account: mbank } = createAccount(state, { name: 'MBank', type: 'mbank', initialBalance: 100000 }));
    ({ state, account: savings } = createAccount(state, { name: 'Копилка', type: 'savings', initialBalance: 0 }));
    ({ state, goal } = createGoal(state, { name: 'Отпуск', targetAmount: 500000, linkedAccountId: savings.id }));
    ({ state, recurring: rec } = createRecurring(state, {
      title: 'Интернет',
      amount: 10000,
      type: 'expense',
      categoryId: 'cat_exp_telecom',
      accountId: mbank.id,
      frequency: 'monthly',
      nextDueDate: '2026-12-10',
    }));
    ({ state, transaction: tx } = createTransaction(state, {
      type: 'transfer',
      amount: 20000,
      accountId: mbank.id,
      toAccountId: savings.id,
      date: '2026-12-06',
      goalId: goal.id,
      recurringId: rec.id,
    }));

    const buf = createUndoBuffer();
    ({ state } = deleteTransactionWithUndo(state, tx.id, buf));
    assert.equal(buf.stack.length, 1);

    // If destination account is missing, undo throws WITHOUT consuming the undo snapshot
    const withoutSavings = { ...state, accounts: state.accounts.filter((a) => a.id !== savings.id) };
    assert.throws(() => undoLastDelete(withoutSavings, buf), /счёт получателя/);
    assert.equal(buf.stack.length, 1);

    // If goal and recurring were deleted, undo succeeds and nulls out dangling references
    const withoutGoalAndRec = { ...state, goals: [], recurring: [] };
    const restored = undoLastDelete(withoutGoalAndRec, buf);
    assert.equal(restored.restored.goalId, null);
    assert.equal(restored.restored.recurringId, null);
    assert.equal(validateState(restored.state).valid, true);
    assert.equal(buf.stack.length, 0);

    // clearUndoBuffer empties pending snapshots
    ({ state } = deleteTransactionWithUndo(restored.state, tx.id, buf));
    assert.equal(buf.stack.length, 1);
    clearUndoBuffer(buf);
    assert.equal(buf.stack.length, 0);
  });
});
