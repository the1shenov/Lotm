import { suite, test, assert } from './harness.js';
import { createDefaultState, validateState } from '../js/storage.js';
import { createAccount } from '../js/accounts.js';
import { createTransaction } from '../js/transactions.js';
import {
  exportTransactionsToCSV,
  sanitizeCSVFormulaCell,
  createBackupPayload,
  previewAndValidateBackup,
  parseCSVText,
  parseFlexibleCSVDate,
  previewBankCSVImport,
  applyBankCSVImport,
} from '../js/import-export.js';

function seedImportExportState() {
  let state = createDefaultState();
  state.onboardingCompleted = true;
  state.settings.userName = 'Азамат';
  ({ state } = createAccount(state, { name: 'MBank', type: 'mbank', initialBalance: 500000 }));
  const accId = state.accounts[0].id;
  ({ state } = createTransaction(state, {
    type: 'expense',
    amount: '1250,50',
    accountId: accId,
    categoryId: 'cat_exp_groceries',
    date: '2026-12-06',
    time: '14:20',
    comment: '=HYPERLINK("http://evil.example","Клик"); "Чек №1"',
  }));
  return state;
}

suite('Import/Export — CSV Export & Formula Injection Defense', () => {
  test('sanitizeCSVFormulaCell prefixes dangerous leading characters including after whitespace', () => {
    assert.equal(sanitizeCSVFormulaCell('=1+1'), "'=1+1");
    assert.equal(sanitizeCSVFormulaCell(' =SUM(A1:A2)'), "' =SUM(A1:A2)");
    assert.equal(sanitizeCSVFormulaCell('+cmd|"/C calc"!A0'), "'+cmd|\"/C calc\"!A0");
    assert.equal(sanitizeCSVFormulaCell('-100+200'), "'-100+200");
    assert.equal(sanitizeCSVFormulaCell('@SUM(1,1)'), "'@SUM(1,1)");
    assert.equal(sanitizeCSVFormulaCell('\t=2+2'), "'\t=2+2");
    assert.equal(sanitizeCSVFormulaCell('Обычный комментарий'), 'Обычный комментарий');
  });

  test('exportTransactionsToCSV starts with UTF-8 BOM, escapes quotes/delimiters, and neutralizes formulas', () => {
    const state = seedImportExportState();
    const csv = exportTransactionsToCSV(state);
    assert.equal(csv.startsWith('\uFEFF'), true);
    const lines = csv.slice(1).trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^Дата;Время;Тип;Категория;Счёт;Счёт зачисления;Сумма;Валюта;Комментарий/);
    assert.match(lines[1], /'=HYPERLINK\(""http:\/\/evil\.example"",""Клик""\); ""Чек №1""/);
  });

  test('exportTransactionsToCSV supports period filtering', () => {
    let state = seedImportExportState();
    const accId = state.accounts[0].id;
    ({ state } = createTransaction(state, {
      type: 'income',
      amount: '5000',
      accountId: accId,
      categoryId: 'cat_inc_salary',
      date: '2026-11-15',
      comment: 'Ноябрь',
    }));
    const filtered = exportTransactionsToCSV(state, { startDate: '2026-12-01', endDate: '2026-12-31' });
    const lines = filtered.slice(1).trim().split('\n');
    assert.equal(lines.length, 2);
  });
});

suite('Import/Export — JSON Backup, Validation & XSS Preservation', () => {
  test('creates backup payload and restores valid preview without losing XSS-like literal text', () => {
    let state = seedImportExportState();
    const accId = state.accounts[0].id;
    const xssPayload = '<img src=x onerror=alert(1)>';
    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: '100',
      accountId: accId,
      categoryId: 'cat_exp_cafe',
      date: '2026-12-06',
      comment: xssPayload,
    }));

    const payload = createBackupPayload(state, '2026-12-06T12:00:00.000Z');
    assert.equal(payload.schemaVersion, 2);
    assert.equal(payload.data.schemaVersion, 2);
    const json = JSON.stringify(payload);
    const result = previewAndValidateBackup(json);

    assert.equal(result.valid, true);
    assert.equal(result.preview.schemaVersion, 2);
    assert.equal(result.preview.counts.accounts, 1);
    assert.equal(result.preview.counts.transactions, 2);
    assert.equal(validateState(result.migratedState).valid, true);
    assert.equal(result.migratedState.transactions[0].comment, xssPayload);
  });

  test('rejects corrupted JSON, float amounts, and dangling references cleanly', () => {
    assert.equal(previewAndValidateBackup('{bad json').valid, false);

    const state = seedImportExportState();
    const badFloat = createBackupPayload(state);
    badFloat.data.transactions[0].amount = 12.34;
    assert.equal(previewAndValidateBackup(JSON.stringify(badFloat)).valid, false);

    const badRef = createBackupPayload(state);
    badRef.data.transactions[0].accountId = 'nonexistent';
    assert.equal(previewAndValidateBackup(JSON.stringify(badRef)).valid, false);
  });
});

suite('Import/Export — Universal Bank CSV Parser & Column Mapping', () => {
  test('parses semicolon/comma/tab CSV with quoted cells and flexible dates', () => {
    const raw = '\uFEFFДата;Сумма;Описание\n06.12.2026 15:40;"-450,25";"Кофе; ""Арома"""\n2026-12-05;15000.00;Пополнение\n';
    const parsed = parseCSVText(raw);
    assert.equal(parsed.delimiter, ';');
    assert.deepEqual(parsed.headers, ['Дата', 'Сумма', 'Описание']);
    assert.equal(parsed.rows.length, 2);
    assert.deepEqual(parseFlexibleCSVDate('06.12.2026 15:40'), { date: '2026-12-06', time: '15:40' });
    assert.deepEqual(parseFlexibleCSVDate('2026-12-05'), { date: '2026-12-05', time: '' });
  });

  test('maps bank CSV columns, detects duplicates, and imports valid rows safely', () => {
    let state = seedImportExportState();
    const accId = state.accounts[0].id;
    ({ state } = createTransaction(state, {
      type: 'expense',
      amount: '450,25',
      accountId: accId,
      categoryId: 'cat_exp_cafe',
      date: '2026-12-05',
      comment: 'Кофе Арома',
    }));

    const csvText = [
      'Дата,Операция,Сумма,Категория,Комментарий',
      '05.12.2026,Расход,-450.25,Кафе и рестораны,Кофе Арома', // duplicate!
      '06.12.2026,Поступление,"+12 000,00",Зарплата,Фриланс проект', // new income
      '31.02.2026,Расход,500,Продукты,Невалидная дата', // invalid date -> error
    ].join('\n');

    const parsed = parseCSVText(csvText);
    const preview = previewBankCSVImport(
      parsed.rows,
      {
        dateCol: 0,
        typeCol: 1,
        amountCol: 2,
        categoryCol: 3,
        commentCol: 4,
        targetAccountId: accId,
      },
      state,
    );

    assert.equal(preview.items.length, 3);
    assert.equal(preview.items[0].isDuplicate, true);
    assert.equal(preview.items[1].valid, true);
    assert.equal(preview.items[1].txDraft.type, 'income');
    assert.equal(preview.items[1].txDraft.amount, 1200000);
    assert.equal(preview.items[2].valid, false);
    assert.equal(preview.duplicateCount, 1);
    assert.equal(preview.errorCount, 1);

    const applied = applyBankCSVImport(state, preview.items, { skipDuplicates: true });
    assert.equal(applied.importedCount, 1);
    assert.equal(applied.skippedDuplicates, 1);
    assert.equal(applied.skippedErrors, 1);
    assert.equal(applied.state.transactions.length, 3);
  });
});

suite('Import — financial data integrity', () => {
  test('rejects unrelated JSON, broken sections and mismatched envelopes before migration', () => {
    const state = seedImportExportState();
    for (const input of [{}, [], {accounts: [], transactions: []},
      {...state, transactions: {}}, {...state, budgets: []},
      {...createBackupPayload(state), app: 'Other'},
      {...createBackupPayload(state), schemaVersion: 1}]) {
      const preview = previewAndValidateBackup(JSON.stringify(input));
      assert.equal(preview.valid, false);
      assert.equal(preview.migratedState, null);
    }
    assert.equal(previewAndValidateBackup(JSON.stringify(state)).valid, true);
    assert.equal(previewAndValidateBackup(JSON.stringify({...state, schemaVersion: 1})).valid, true);
  });

  test('checks currency in amount, header and currency column, and respects signed amounts', () => {
    const state = seedImportExportState();
    const mapping = { dateCol: 0, amountCol: 1, currencyCol: 2, typeCol: 3, targetAccountId: state.accounts[0].id };
    const rows = [
      ['2026-12-04', '10 сом', 'KGS'], ['2026-12-04', '-10', 'сом'],
      ['2026-12-04', '10 USD', 'KGS'], ['2026-12-04', '10', 'EUR'],
      ['2026-12-04', '-10', 'KGS', 'Доход'], ['2026-12-04', '10', 'KGS', 'Перевод'],
    ];
    const preview = previewBankCSVImport(rows, mapping, state);
    assert.equal(preview.errorCount, 4);
    assert.equal(preview.items[0].txDraft.type, 'income');
    assert.equal(preview.items[1].txDraft.type, 'expense');
    assert.equal(previewBankCSVImport(rows.slice(0, 1), {...mapping, headers: ['Дата', 'Сумма USD']}, state).errorCount, 1);
    assert.equal(previewBankCSVImport([['2026-12-04', '20 €']], {...mapping, amountCol: -1, debitCol: 1}, state).errorCount, 1);
  });

  test('checks duplicates within a file and against current data at apply time', () => {
    const state = seedImportExportState();
    const mapping = { dateCol: 0, timeCol: 1, amountCol: 2, commentCol: 3, targetAccountId: state.accounts[0].id };
    const row = ['2026-12-04', '09:00', '-30', 'Проезд'];
    const preview = previewBankCSVImport([row, row, [...row.slice(0, 3), ''], [row[0], '10:00', ...row.slice(2)]], mapping, state);
    assert.equal(preview.duplicateCount, 1);
    const initial = applyBankCSVImport(state, preview.items.slice(0, 1));
    const next = applyBankCSVImport(initial.state, preview.items);
    assert.equal(next.importedCount, 2);
    assert.equal(applyBankCSVImport(next.state, preview.items).importedCount, 0);
    assert.equal(applyBankCSVImport(state, preview.items, { skipDuplicates: false }).importedCount, 4);
  });
});

suite('CSV — strict dates', () => {
  test('validates the entire cell including optional time and seconds', () => {
    for (const raw of ['2026-12-123', '06.12.2026abc', '2026-12-01 24:00', '01/12/2026 1:60', '2026-12-01T10:00:60']) {
      assert.equal(parseFlexibleCSVDate(raw), null, raw);
    }
    assert.deepEqual(parseFlexibleCSVDate(' 2026-12-06T09:10:59 '), { date: '2026-12-06', time: '09:10' });
    assert.deepEqual(parseFlexibleCSVDate('6/12/2026 0:05'), { date: '2026-12-06', time: '00:05' });
  });
});
