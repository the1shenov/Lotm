import { suite, test, assert } from './harness.js';
import { createAndroidStorage } from '../js/android.js';
import { enableDemoMode, disableDemoMode, resetPersonalData, saveState } from '../js/storage.js';
import { createAccount } from '../js/accounts.js';
import { createTransaction } from '../js/transactions.js';
import { createBackupPayload, previewAndValidateBackup } from '../js/import-export.js';

function mock() {
  let snapshot = { revision: 0, payload: '{}' };
  return {
    fail: false,
    async readProfiles() { return structuredClone(snapshot); },
    async writeProfiles({ revision, payload }) {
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
    const { state, account } = createAccount(initial.state, { name: 'Mobile wallet', type: 'mbank', initialBalance: 12470 });
    const tx = createTransaction(state, { type:'expense', amount:17, accountId:account.id,
      categoryId:'cat_exp_other', date:'2026-12-07', comment:'Test' }).state;
    assert.equal((await session.write((s) => saveState(tx,s))).ok,true);
    session = createAndroidStorage(native);
    const after = await session.load();
    assert.equal(after.state.accounts[0].initialBalance,12470);
    assert.equal(after.state.transactions[0].amount,17);
    assert.equal(after.state.transactions[0].comment,'Test');
  });
  test('native failure does not update the optimistic snapshot', async () => {
    const native = mock(), session = createAndroidStorage(native);
    const { state } = await session.load();
    const { state: changed } = createAccount(state, { name:'Safe', type:'cash', initialBalance:120 });
    native.fail = true;
    let rejected = false;
    try { await session.write(s => saveState(changed,s)); } catch { rejected=true; }
    assert.equal(rejected,true);
    assert.equal(session.getStore().getItem('pf_data_v2'),null);
    native.fail = false;
    const again = createAndroidStorage(native);
    assert.equal((await again.load()).state.accounts.length,0);
  });
  test('rejects a stale competing writer', async () => {
    const native = mock(), a = createAndroidStorage(native), b = createAndroidStorage(native);
    const {state} = await a.load(); await b.load();
    const {state: one} = createAccount(state,{name:'Winner',type:'cash',initialBalance:10});
    const {state: two} = createAccount(state,{name:'Stale',type:'cash',initialBalance:12});
    await a.write(s=>saveState(one,s));
    let rejected=false;
    try { await b.write(s=>saveState(two,s)); } catch {rejected=true;}
    assert.equal(rejected,true);
    assert.equal((await b.load()).state.accounts[0].name,'Winner');
  });
  test('JSON backup route remains compatible; the demo and reset are isolated', async () => {
    const native = mock(), session = createAndroidStorage(native);
    const {state} = await session.load();
    const { state: next } = createAccount(state,{name:'Restored',type:'cash',initialBalance:70});
    const check = previewAndValidateBackup(JSON.stringify(createBackupPayload(next)));
    assert.equal(check.valid,true);
    await session.write(s=>saveState(check.migratedState,s));
    assert.equal((await session.write(enableDemoMode)).ok,true);
    assert.equal((await session.load()).isDemo,true);
    const personal = await session.write(disableDemoMode);
    assert.equal(personal.state.accounts[0].initialBalance,70);
    await session.write(resetPersonalData);
    assert.equal((await session.load()).state.accounts.length,0);
  });
});
