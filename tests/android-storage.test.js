import { suite, test, assert } from './harness.js';
import { createAndroidStorage, androidStoreLimitBytes, applyAndroidScreenPrivacy } from '../js/platform/android.js';
import {
  enableDemoMode,
  disableDemoMode,
  getRecoveryArchive,
  resetPersonalData,
  saveState,
  STORAGE_KEY,
} from '../js/platform/storage.js';
import { createAccount, deleteOrResolveAccount } from '../js/domain/accounts.js';
import { createTransaction } from '../js/domain/transactions.js';
import { createGoal, contributeToGoal, computeGoalStatus } from '../js/domain/budget.js';
import { createBackupPayload, previewAndValidateBackup } from '../js/io/import-export.js';

function mock() {
  let snapshot = { revision: 0, payload: '{}' };
  return {
    fail: false,
    delayMs: 0,
    async readProfiles() { return structuredClone(snapshot); },
    async writeProfiles({ revision, payload }) {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.fail) throw Error('cannot write');
      if (revision !== snapshot.revision) throw Error('stale');
      snapshot = { revision: revision + 1, payload };
      return { revision: snapshot.revision };
    },
  };
}

suite('Android private storage adapter', () => {
  test('persists an exact tyiyn balance and reads the same snapshot after restart', async () => {
    const native = mock();
    let session = createAndroidStorage(native);
    const initial = await session.load();
    assert.equal(initial.state.settings.privacyScreen, true);
    const { state, account } = createAccount(initial.state, { name: 'Mobile wallet', type: 'mbank', initialBalance: 12470 });
    const tx = createTransaction(state, {
      type: 'expense', amount: 17, accountId: account.id,
      categoryId: 'cat_exp_other', date: '2026-12-07', comment: 'Test',
    }).state;
    assert.equal((await session.write((s) => saveState(tx, s))).ok, true);
    session = createAndroidStorage(native);
    const after = await session.load();
    assert.equal(after.state.accounts[0].initialBalance, 12470);
    assert.equal(after.state.transactions[0].amount, 17);
    assert.equal(after.state.transactions[0].comment, 'Test');
  });

  test('native failure does not update the optimistic snapshot', async () => {
    const native = mock();
    const session = createAndroidStorage(native);
    const { state } = await session.load();
    const { state: changed } = createAccount(state, { name: 'Safe', type: 'cash', initialBalance: 120 });
    native.fail = true;
    let rejected = false;
    try { await session.write((s) => saveState(changed, s)); } catch { rejected = true; }
    assert.equal(rejected, true);
    assert.equal(session.getStore().getItem('pf_data_v2'), null);
    native.fail = false;
    const again = createAndroidStorage(native);
    assert.equal((await again.load()).state.accounts.length, 0);
  });

  test('rejects a stale competing writer and enforces expectedRevision CAS', async () => {
    const native = mock();
    const a = createAndroidStorage(native);
    const b = createAndroidStorage(native);
    const { state } = await a.load();
    await b.load();
    const revBefore = a.revision;
    const { state: one } = createAccount(state, { name: 'Winner', type: 'cash', initialBalance: 10 });
    const { state: two } = createAccount(state, { name: 'Stale', type: 'cash', initialBalance: 12 });
    await a.write((s) => saveState(one, s), { expectedRevision: revBefore });
    assert.ok(a.revision > revBefore);

    // Same session with stale expectedRevision is rejected
    let staleLocal = false;
    try { await a.write((s) => saveState(two, s), { expectedRevision: revBefore }); } catch { staleLocal = true; }
    assert.equal(staleLocal, true);

    // Competing session is rejected by native revision
    let rejected = false;
    try { await b.write((s) => saveState(two, s)); } catch { rejected = true; }
    assert.equal(rejected, true);
    assert.equal((await b.load()).state.accounts[0].name, 'Winner');
  });

  test('rejects competing snapshots from the same revision and blocks demo-to-personal race', async () => {
    const native = mock();
    native.delayMs = 20;
    const session = createAndroidStorage(native);
    const { state } = await session.load();
    const personal = createAccount(
      { ...state, onboardingCompleted: true, settings: { ...state.settings, userName: 'PERSONAL_MARKER_42' } },
      { name: 'Личный счёт', type: 'cash', initialBalance: 10000 },
    ).state;
    await session.write((s) => saveState(personal, s));
    const personalRawBefore = JSON.parse((await native.readProfiles()).payload)[STORAGE_KEY];

    // Two competing writes launched concurrently from the SAME revision: only the first succeeds.
    const altA = createAccount(personal, { name: 'A', type: 'cash', initialBalance: 100 }).state;
    const altB = createAccount(personal, { name: 'B', type: 'mbank', initialBalance: 200 }).state;
    const [rA, rB] = await Promise.allSettled([
      session.write((s) => saveState(altA, s)),
      session.write((s) => saveState(altB, s)),
    ]);
    assert.equal(rA.status, 'fulfilled');
    assert.equal(rB.status, 'rejected');

    // Re-seed clean personal profile, enter demo, then race disableDemoMode against a stale demo write!
    await session.write((s) => saveState(personal, s));
    const entered = await session.write(enableDemoMode, { expectedDemo: false });
    assert.equal(entered.ok, true);
    const demoSnapshot = { ...entered.state, settings: { ...entered.state.settings, hideAmounts: true } };

    const [exitRes, staleDemoWrite] = await Promise.allSettled([
      session.write(disableDemoMode, { expectedDemo: true }),
      session.write((s) => saveState(demoSnapshot, s, { expectedDemo: true }), { expectedDemo: true }),
    ]);
    assert.equal(exitRes.status, 'fulfilled');
    assert.equal(staleDemoWrite.status, 'rejected');

    const reloaded = await createAndroidStorage(native).load();
    assert.equal(reloaded.isDemo, false);
    assert.equal(reloaded.state.settings.userName, 'PERSONAL_MARKER_42');
    assert.equal(reloaded.state.transactions.length, 0);
    assert.equal(JSON.parse((await native.readProfiles()).payload)[STORAGE_KEY], personalRawBefore);
  });

  test('applyAndroidScreenPrivacy surfaces native bridge rejections and flag mismatches', async () => {
    const okRes = await applyAndroidScreenPrivacy({ setScreenPrivacy: async ({ enabled }) => ({ enabled }) }, true);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.enabled, true);

    const mismatchRes = await applyAndroidScreenPrivacy({ setScreenPrivacy: async () => ({ enabled: false }) }, true);
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.enabled, false);

    const errRes = await applyAndroidScreenPrivacy({
      setScreenPrivacy: async () => { throw new Error('window locked'); },
    }, true);
    assert.equal(errRes.ok, false);
    assert.match(errRes.message, /window locked/);
  });

  test('JSON backup v3 (mergedTransfers), recovery archive, demo and reset are compatible', async () => {
    const native = mock();
    const session = createAndroidStorage(native);
    let { state } = await session.load();
    let bank, savings, goal;
    ({ state, account: bank } = createAccount(state, { name: 'Bank', type: 'mbank', initialBalance: 50000 }));
    ({ state, account: savings } = createAccount(state, { name: 'Savings', type: 'savings', initialBalance: 10000 }));
    ({ state, goal } = createGoal(state, { name: 'Goal', targetAmount: 100000, linkedAccountId: savings.id }));
    ({ state } = contributeToGoal(state, goal.id, { fromAccountId: bank.id, amount: 25000, date: '2026-12-07' }));
    ({ state } = deleteOrResolveAccount(state, savings.id, { mode: 'transfer', targetAccountId: bank.id }));

    const backupV3 = createBackupPayload(state);
    assert.equal(backupV3.schemaVersion, 3);
    const check = previewAndValidateBackup(JSON.stringify(backupV3));
    assert.equal(check.valid, true);
    await session.write((s) => saveState(check.migratedState, s));

    const usage = session.getUsageInfo();
    assert.equal(usage.quotaBytes, androidStoreLimitBytes);
    assert.ok(usage.usedBytes > 0);
    assert.equal(getRecoveryArchive(session.getStore()), null);

    // Demo mode reset must NOT erase personal profile
    assert.equal((await session.write(enableDemoMode)).ok, true);
    assert.equal((await session.load()).isDemo, true);
    await session.write((s) => resetPersonalData(s));
    const personal = await session.write(disableDemoMode);
    assert.equal(personal.state.goals.length, 1);
    assert.equal(computeGoalStatus(personal.state.goals[0], personal.state).savedAmount, 25000);

    // Personal reset cleans store
    await session.write((s) => resetPersonalData(s, null));
    assert.equal((await session.load()).state.accounts.length, 0);
  });

  test('enforces unprotectedRaw lock when recovery backup fails', async () => {
    const native = mock();
    const session = createAndroidStorage(native, () => ({
      state: { schemaVersion: 2, onboardingCompleted: false, settings: {}, accounts: [], categories: [], transactions: [], budgets: {}, goals: [], recurring: [] },
      recoveryNotice: 'Corrupt',
      recoveryRaw: '{broken',
      recoveryBackedUp: false,
      isDemo: false,
    }));
    await session.load();
    let blocked = false;
    try {
      await session.write((s) => { s.setItem(STORAGE_KEY, '{}'); return { ok: true }; });
    } catch (err) {
      blocked = /аварийную копию/.test(err.message);
    }
    assert.equal(blocked, true);

    const allowed = await session.write(
      (s) => { s.setItem(STORAGE_KEY, '{}'); return { ok: true }; },
      { verifiedCopy: '{broken' },
    );
    assert.equal(allowed.ok, true);
  });
});
