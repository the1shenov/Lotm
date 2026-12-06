import { suite, test, assert } from './harness.js';
import {
  SCHEMA_VERSION,
  STORAGE_KEY,
  DEMO_STORAGE_KEY,
  DEMO_FLAG_KEY,
  PRESET_CATEGORIES,
  createDefaultState,
  createStorageSession,
  migrateState,
  validateState,
  loadState,
  saveState,
  enableDemoMode,
  disableDemoMode,
  isDemoMode,
  resetPersonalData,
  getStorageUsageInfo,
} from '../js/storage.js';

function createMemoryStorage({ throwOnSet = null } = {}) {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (throwOnSet) {
        const err = new Error(throwOnSet.message || 'Quota exceeded');
        err.name = throwOnSet.name || 'QuotaExceededError';
        throw err;
      }
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
    _keys() {
      return Array.from(map.keys());
    },
  };
}

suite('Storage — Default State & Schema Migration', () => {
  test('createDefaultState initializes v2 with zero unsolicited demo transactions and 20 preset categories', () => {
    const state = createDefaultState();
    assert.equal(state.schemaVersion, SCHEMA_VERSION);
    assert.equal(state.onboardingCompleted, false);
    assert.equal(state.settings.currencyCode, 'KGS');
    assert.equal(state.settings.currencySymbol, 'сом');
    assert.equal(state.accounts.length, 0);
    assert.equal(state.transactions.length, 0);
    const expenses = state.categories.filter((c) => c.type === 'expense');
    const incomes = state.categories.filter((c) => c.type === 'income');
    assert.equal(expenses.length, 13);
    assert.equal(incomes.length, 7);
    assert.equal(PRESET_CATEGORIES.length, 20);
    assert.equal(validateState(state).valid, true);
  });

  test('migrateState upgrades v1 payload cleanly to v2 without losing operations', () => {
    const v1 = {
      schemaVersion: 1,
      onboardingCompleted: true,
      settings: { userName: 'Алия', theme: 'dark' },
      accounts: [
        { id: 'acc_1', name: 'MBank', type: 'mbank', initialBalance: 500000, color: '#5DD6A0', icon: 'bank' },
      ],
      categories: [],
      transactions: [
        { id: 'tx_1', type: 'expense', amount: 25000, accountId: 'acc_1', categoryId: 'cat_exp_groceries', date: '2026-11-15', comment: 'Магазин' },
      ],
      budgets: {
        '2026-11': { overallLimit: 3000000, categoryLimits: { cat_exp_groceries: 1000000 } },
      },
      goals: [
        { id: 'g_1', name: 'Ноутбук', targetAmount: 8500000, initialSaved: 1000000 },
      ],
      recurring: [
        { id: 'r_1', title: 'Интернет', amount: 120000, type: 'expense', categoryId: 'cat_exp_telecom', accountId: 'acc_1', frequency: 'monthly', nextDueDate: '2026-12-10' },
      ],
    };

    const migrated = migrateState(v1);
    assert.equal(migrated.schemaVersion, 2);
    assert.equal(migrated.settings.userName, 'Алия');
    assert.equal(migrated.settings.currencyCode, 'KGS');
    assert.equal(migrated.settings.decimalMode, 'always');
    assert.equal(migrated.settings.firstDayOfWeek, 1);
    assert.equal(migrated.accounts[0].archived, false);
    assert.equal(migrated.categories.length, 20);
    assert.equal(migrated.transactions[0].goalId, null);
    assert.equal(migrated.transactions[0].recurringId, null);
    assert.equal(migrated.goals[0].manualContributions.length, 0);
    assert.equal(migrated.recurring[0].active, true);
    assert.equal(validateState(migrated).valid, true);
  });
});

suite('Storage — Validation & Error Resilience', () => {
  test('validateState rejects floats, bad transfers, dangling IDs, invalid dates, and duplicates', () => {
    const base = createDefaultState();
    base.accounts.push(
      { id: 'acc_1', name: 'Наличные', type: 'cash', initialBalance: 0, color: '#A69BFF', icon: 'wallet', archived: false, createdAt: 1000 },
      { id: 'acc_2', name: 'MBank', type: 'mbank', initialBalance: 0, color: '#5DD6A0', icon: 'bank', archived: false, createdAt: 1000 },
    );

    const badFloat = structuredClone(base);
    badFloat.transactions.push({ id: 't1', type: 'expense', amount: 12.5, accountId: 'acc_1', toAccountId: null, categoryId: 'cat_exp_groceries', date: '2026-12-01', time: '', comment: '', goalId: null, recurringId: null, createdAt: 1, updatedAt: 1 });
    assert.equal(validateState(badFloat).valid, false);

    const badSelfTransfer = structuredClone(base);
    badSelfTransfer.transactions.push({ id: 't1', type: 'transfer', amount: 1000, accountId: 'acc_1', toAccountId: 'acc_1', categoryId: null, date: '2026-12-01', time: '', comment: '', goalId: null, recurringId: null, createdAt: 1, updatedAt: 1 });
    assert.equal(validateState(badSelfTransfer).valid, false);

    const badDanglingAcc = structuredClone(base);
    badDanglingAcc.transactions.push({ id: 't1', type: 'expense', amount: 1000, accountId: 'acc_missing', toAccountId: null, categoryId: 'cat_exp_groceries', date: '2026-12-01', time: '', comment: '', goalId: null, recurringId: null, createdAt: 1, updatedAt: 1 });
    assert.equal(validateState(badDanglingAcc).valid, false);

    const badDate = structuredClone(base);
    badDate.transactions.push({ id: 't1', type: 'expense', amount: 1000, accountId: 'acc_1', toAccountId: null, categoryId: 'cat_exp_groceries', date: '2025-02-29', time: '', comment: '', goalId: null, recurringId: null, createdAt: 1, updatedAt: 1 });
    assert.equal(validateState(badDate).valid, false);

    const dupIds = structuredClone(base);
    dupIds.transactions.push(
      { id: 't1', type: 'expense', amount: 1000, accountId: 'acc_1', toAccountId: null, categoryId: 'cat_exp_groceries', date: '2026-12-01', time: '', comment: '', goalId: null, recurringId: null, createdAt: 1, updatedAt: 1 },
      { id: 't1', type: 'expense', amount: 2000, accountId: 'acc_1', toAccountId: null, categoryId: 'cat_exp_groceries', date: '2026-12-02', time: '', comment: '', goalId: null, recurringId: null, createdAt: 2, updatedAt: 2 },
    );
    assert.equal(validateState(dupIds).valid, false);
  });

  test('corrupted JSON in storage backs up raw value and recovers cleanly', () => {
    const storage = createMemoryStorage();
    storage.setItem(STORAGE_KEY, '{not-valid-json');
    const loaded = loadState(storage);
    assert.equal(loaded.state.schemaVersion, SCHEMA_VERSION);
    assert.ok(loaded.recoveryNotice);
    const backupKeys = storage._keys().filter((k) => k.startsWith('pf_corrupted_backup_'));
    assert.equal(backupKeys.length, 1);
    assert.equal(storage.getItem(backupKeys[0]), '{not-valid-json');
  });

  test('QuotaExceededError returns structured failure without throwing or corrupting existing data', () => {
    const storage = createMemoryStorage();
    const initial = createDefaultState();
    initial.settings.userName = 'Тимур';
    assert.equal(saveState(initial, storage).ok, true);

    const failingStorage = {
      getItem: (k) => storage.getItem(k),
      setItem: () => {
        const err = new Error('Storage full');
        err.name = 'QuotaExceededError';
        throw err;
      },
      removeItem: (k) => storage.removeItem(k),
      key: (i) => storage.key(i),
      get length() { return storage.length; },
    };

    const next = structuredClone(initial);
    next.settings.userName = 'Другое';
    const res = saveState(next, failingStorage);
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'QUOTA_EXCEEDED');
    // Original saved state remains untouched
    assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).settings.userName, 'Тимур');
  });
});

suite('Storage — Demo Mode Isolation & Usage Info', () => {
  test('enabling and disabling demo mode leaves personal data untouched', () => {
    const storage = createMemoryStorage();
    const personal = createDefaultState();
    personal.onboardingCompleted = true;
    personal.settings.userName = 'Азамат';
    personal.accounts.push({
      id: 'acc_personal',
      name: 'Личный MBank',
      type: 'mbank',
      initialBalance: 100000,
      color: '#5DD6A0',
      icon: 'bank',
      archived: false,
      createdAt: 1000,
    });
    saveState(personal, storage);

    const demoResult = enableDemoMode(storage);
    assert.equal(isDemoMode(storage), true);
    assert.ok(demoResult.state.transactions.length > 10);
    assert.ok(storage.getItem(DEMO_STORAGE_KEY));
    assert.equal(storage.getItem(DEMO_FLAG_KEY), '1');

    const restored = disableDemoMode(storage);
    assert.equal(isDemoMode(storage), false);
    assert.equal(restored.state.settings.userName, 'Азамат');
    assert.equal(restored.state.accounts[0].id, 'acc_personal');
    assert.equal(restored.state.transactions.length, 0);

    const usage = getStorageUsageInfo(storage);
    assert.ok(usage.usedBytes > 0);
    assert.ok(usage.itemCount >= 1);

    resetPersonalData(storage);
    const afterReset = loadState(storage);
    assert.equal(afterReset.state.accounts.length, 0);
    assert.equal(afterReset.state.onboardingCompleted, false);
  });
});

suite('Storage — concurrent browser sessions', () => {
  function testLocks() {
    let queue = Promise.resolve();
    return { request(name, operation) {
      const result = queue.then(operation);
      queue = result.catch(() => {});
      return result;
    } };
  }

  test('two writers with the same snapshot cannot overwrite one another', async () => {
    const store = createMemoryStorage();
    const locks = testLocks();
    const a = createStorageSession(store, locks);
    const b = createStorageSession(store, locks);
    const [first, second] = await Promise.all([a.load(), b.load()]);
    first.state.settings.userName = 'First';
    second.state.settings.userName = 'Second';
    const results = await Promise.allSettled([
      a.write(s => saveState(first.state, s)),
      b.write(s => saveState(second.state, s)),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter(r => r.status === 'rejected').length, 1);
    assert.ok(['First', 'Second'].includes(loadState(store).state.settings.userName));
  });

  test('a stale demo tab cannot save into personal storage', async () => {
    const store = createMemoryStorage();
    const locks = testLocks();
    const a = createStorageSession(store, locks);
    const b = createStorageSession(store, locks);
    await a.load();
    await a.write(enableDemoMode);
    const demo = await b.load();
    await a.write(disableDemoMode);
    const [result] = await Promise.allSettled([b.write(s => saveState(demo.state, s))]);
    assert.equal(result.status, 'rejected');
    assert.equal(store.getItem(STORAGE_KEY), null);
  });

  test('failed demo initialization keeps the personal profile active', () => {
    const store = createMemoryStorage({ throwOnSet: { name: 'QuotaExceededError' } });
    assert.equal(enableDemoMode(store).ok, false);
    assert.equal(isDemoMode(store), false);
  });
});
