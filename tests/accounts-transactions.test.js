import { suite, test, assert } from './harness.js';
import { createDefaultState } from '../js/storage.js';
import {
  createAccount,
  updateAccount,
  computeAccountMetrics,
  computeTotalBalance,
  deleteOrResolveAccount,
} from '../js/accounts.js';
import {
  createTransaction,
  updateTransaction,
  deleteTransactionWithUndo,
  undoLastDelete,
  createUndoBuffer,
  createCustomCategory,
  updateCategory,
  filterTransactions,
  groupTransactionsByDay,
} from '../js/transactions.js';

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

  test('updateAccount renames account and rejects invalid initialBalance', () => {
    let state = seedTwoAccounts();
    const accId = state.accounts[0].id;
    ({ state } = updateAccount(state, accId, { name: 'MBank Основной', initialBalance: 200000 }));
    assert.equal(state.accounts[0].name, 'MBank Основной');
    assert.equal(state.accounts[0].initialBalance, 200000);
    assert.throws(() => updateAccount(state, accId, { initialBalance: 12.34 }), Error);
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
});
