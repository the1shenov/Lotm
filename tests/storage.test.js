import { suite, test, assert } from './harness.js';
import { matchesRecoveryFile } from '../js/ui/components.js';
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
  getRecoveryArchive,
} from '../js/platform/storage.js';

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

suite('Storage — reset and recovery', () => {
  test('reset in demo mode restores examples and preserves both personal keys', () => {
    const store = createMemoryStorage();
    saveState(createDefaultState(), store);
    store.setItem('pf_data_v1', 'legacy');
    const before = store.getItem(STORAGE_KEY);
    const demo = enableDemoMode(store).state;
    demo.transactions = [];
    saveState(demo, store);
    const reset = resetPersonalData(store);
    assert.ok(reset.transactions.length > 0);
    assert.equal(isDemoMode(store), true);
    assert.deepEqual(loadState(store).state, reset);
    assert.equal(store.getItem(STORAGE_KEY), before);
    assert.equal(store.getItem('pf_data_v1'), 'legacy');
  });

  test('a corrupt demo loads the personal snapshot before the next write', async () => {
    const store = createMemoryStorage();
    const personal = createDefaultState();
    personal.settings.userName = 'Алия';
    personal.onboardingCompleted = true;
    saveState(personal, store);
    enableDemoMode(store);
    store.setItem(DEMO_STORAGE_KEY, '{');
    const session = createStorageSession(store, { request: (_, run) => run() });
    const loaded = await session.load();
    assert.ok(loaded.recoveryNotice);
    assert.equal(loaded.isDemo, false);
    assert.deepEqual(loaded.state, personal);
    loaded.state.settings.theme = 'light';
    assert.ok((await session.write(s => saveState(loaded.state, s))).ok);
    assert.equal(loadState(store).state.settings.userName, 'Алия');
  });

  test('broken v2 collections are backed up before migration and full reset only removes Ledger keys', () => {
    const store = createMemoryStorage();
    store.setItem('other-app', 'keep');
    const invalid = JSON.stringify({ ...createDefaultState(), transactions: { tx: { amount: 10 } } });
    store.setItem(STORAGE_KEY, invalid);
    const loaded = loadState(store);
    assert.ok(loaded.recoveryNotice);
    assert.equal(loaded.recoveryRaw, invalid);
    assert.ok(store._keys().some(k => k.startsWith('pf_corrupted_backup_') && store.getItem(k) === invalid));
    const previous = getRecoveryArchive(store);
    store.setItem('pf_corrupted_backup_123', 'another');
    assert.throws(() => resetPersonalData(store), /аварийную копию/);
    assert.throws(() => resetPersonalData(store, previous), /аварийную копию/);
    assert.equal(store.getItem('pf_corrupted_backup_123'), 'another');
    resetPersonalData(store, getRecoveryArchive(store));
    assert.deepEqual(store._keys(), ['other-app']);
  });

  test('quota failure keeps the original available for direct download', () => {
    const store = createMemoryStorage();
    store.setItem(STORAGE_KEY, '{broken');
    store.setItem = () => { throw new Error('QuotaExceededError'); };
    const loaded = loadState(store);
    assert.equal(loaded.recoveryBackedUp, false);
    assert.equal(loaded.recoveryRaw, '{broken');
    assert.equal(store.getItem(STORAGE_KEY), '{broken');
    assert.ok(loaded.recoveryNotice.includes('Не удалось создать'));
  });

  test('corrupt demo and v2 cannot hide a valid v1 fallback', () => {
    const store = createMemoryStorage();
    store.setItem('pf_data_v1', JSON.stringify({ schemaVersion: 1, settings: { userName: 'Алия' } }));
    store.setItem(STORAGE_KEY, '{bad-profile');
    store.setItem(DEMO_STORAGE_KEY, '{bad-demo');
    store.setItem(DEMO_FLAG_KEY, '1');
    const loaded = loadState(store);
    assert.equal(loaded.isDemo, false);
    assert.equal(loaded.state.settings.userName, 'Алия');
    const backups = store._keys().filter(k => k.startsWith('pf_corrupted_backup_'));
    assert.deepEqual(backups.map(k => store.getItem(k)).sort(), ['{bad-demo', '{bad-profile']);
  });

  test('legacy storage still upgrades a minimal v1 profile', () => {
    const store = createMemoryStorage();
    store.setItem('pf_data_v1', JSON.stringify({ schemaVersion: 1, settings: { userName: 'Алия' } }));
    const loaded = loadState(store);
    assert.equal(loaded.recoveryNotice, null);
    assert.equal(loaded.state.settings.userName, 'Алия');
    assert.equal(loaded.state.schemaVersion, 2);
  });
});

suite('Storage — verified recovery and delayed writes', () => {
  test('only an exact file matches corrupted text, including the BOM and line endings', async () => {
    const raw = '\uFEFF{сломан\r\n';
    assert.equal(await matchesRecoveryFile(null, raw), false);
    assert.equal(await matchesRecoveryFile(new Blob([raw.slice(1)]), raw), false);
    assert.equal(await matchesRecoveryFile(new Blob([raw.replace('{', '[')]), raw), false);
    assert.equal(await matchesRecoveryFile(new Blob([raw]), raw), true);
    assert.equal(await matchesRecoveryFile(new Blob([]), ''), true);
  });

  test('an unprotected profile cannot be replaced without verification of the same copy', async () => {
    const store = createMemoryStorage();
    store.setItem(STORAGE_KEY, '{bad');
    const set = store.setItem;
    store.setItem = (key, value) => {
      if (key.startsWith('pf_corrupted_backup_')) throw new Error('QuotaExceededError');
      set(key, value);
    };
    const session = createStorageSession(store, { request: (_, fn) => fn() });
    const loaded = await session.load();
    const write = s => saveState(loaded.state, s);
    for (const verifiedCopy of [undefined, '{other']) {
      const [attempt] = await Promise.allSettled([session.write(write, { verifiedCopy })]);
      assert.equal(attempt.status, 'rejected');
      assert.equal(store.getItem(STORAGE_KEY), '{bad');
    }
    assert.ok((await session.write(write, { verifiedCopy: loaded.recoveryRaw })).ok);
    assert.equal(loadState(store).recoveryNotice, null);
  });

  test('a change during confirmation blocks stale work before applying it, even in the same tab', async () => {
    for (const sameTab of [true, false]) {
      const store = createMemoryStorage();
      const locks = { request: (_, fn) => fn() };
      const reviewer = createStorageSession(store, locks);
      await reviewer.load();
      const expectedRevision = reviewer.revision;
      const writer = sameTab ? reviewer : createStorageSession(store, locks);
      if (!sameTab) await writer.load();
      const next = createDefaultState();
      next.settings.userName = 'Новый профиль';
      await writer.write(s => saveState(next, s));
      let applied = false;
      const [attempt] = await Promise.allSettled([
        reviewer.write(() => { applied = true; }, { expectedRevision }),
      ]);
      assert.equal(attempt.status, 'rejected');
      assert.equal(applied, false);
      assert.equal(loadState(store).state.settings.userName, 'Новый профиль');
    }
  });

  test('triggers recovery for corrupt v1 collections, rejects aggregate overflow, and validates recurring category type', () => {
    // P1-07: corrupt v1 with transactions as object must trigger recovery backup (not silently turn into [])
    const store = createMemoryStorage();
    const brokenV1 = JSON.stringify({
      schemaVersion: 1,
      settings: { userName: 'V1' },
      accounts: [],
      categories: [],
      transactions: { bad: true },
    });
    store.setItem('pf_data_v1', brokenV1);
    const loaded = loadState(store);
    assert.ok(loaded.recoveryNotice);
    assert.equal(loaded.recoveryRaw, brokenV1);
    assert.ok(store._keys().some((k) => k.startsWith('pf_corrupted_backup_')));

    // P1-08: 91 transactions of MAX_AMOUNT_TYIYN exceed safe integer aggregate and are rejected by validateState
    const overflowState = createDefaultState();
    overflowState.accounts.push({
      id: 'acc_1', name: 'Test', type: 'cash', initialBalance: 0, color: '#fff', icon: 'wallet', archived: false, createdAt: 1,
    });
    for (let i = 0; i < 91; i += 1) {
      overflowState.transactions.push({
        id: `tx_${i}`, type: 'expense', amount: 99_999_999_999_900, accountId: 'acc_1',
        toAccountId: null, categoryId: 'cat_exp_other', date: '2026-12-06', time: '', comment: '',
        goalId: null, recurringId: null, createdAt: 1, updatedAt: 1,
      });
    }
    const overflowCheck = validateState(overflowState);
    assert.equal(overflowCheck.valid, false);
    assert.match(overflowCheck.errors.join(' '), /безопасного диапазона/i);

    // P2-04: recurring income referencing an expense category is rejected by validateState
    const badRecState = createDefaultState();
    badRecState.accounts.push({
      id: 'acc_1', name: 'Test', type: 'cash', initialBalance: 0, color: '#fff', icon: 'wallet', archived: false, createdAt: 1,
    });
    badRecState.recurring.push({
      id: 'rec_1', title: 'Неверный платёж', kind: 'subscription', amount: 1000, type: 'income',
      categoryId: 'cat_exp_groceries', accountId: 'acc_1', frequency: 'monthly', anchorDay: 5,
      nextDueDate: '2026-12-05', lastPaidDate: null, active: true, comment: '', createdAt: 1,
    });
    const recCheck = validateState(badRecState);
    assert.equal(recCheck.valid, false);
    assert.match(recCheck.errors.join(' '), /не соответствует его типу/i);
  });
});
