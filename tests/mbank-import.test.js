import { suite, test, assert } from './harness.js';
import { parseMBankWorkbook, assertSafeXlsxZip } from '../js/io/mbank-workbook.js';
import { createBackupPayload, previewAndValidateBackup, previewMBankImport, applyMBankImport } from '../js/io/import-export.js';
import { createDefaultState, validateState, saveState } from '../js/platform/storage.js';
import { createAccount, computeAccountMetrics } from '../js/domain/accounts.js';
import { createTransaction } from '../js/domain/transactions.js';

import { selectionSummary, classifyOperation } from '../js/domain/mbank-review.js';
import { computeAnalytics } from '../js/domain/analytics.js';

const XLSX = globalThis.XLSX || (await import('../vendor/xlsx.full.min.js')).default;
const HEADER = ['Дата', 'Получатель/Плательщик', 'Дебет', 'Кредит', 'Операция'];
const SHOP = ['03.12.2026 09:10', 'Тестовый магазин', '17,00', '0,00', 'QR'];
const CREDIT = ['03.12.2026 12:20', 'Тестовый плательщик', 0, '50,02', 'Пополнение'];

function book(operations, { format = 'xlsx', debits = '17,00', opening = '100,00', closing = '133,02', currency = 'KGS', currencyRow, header = HEADER, date1904 = false } = {}) {
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { WBProps: { date1904 } };
  const rows = [
    [], ['Синтетическая выписка'], [], currencyRow ?? [`Валюта: ${currency}`], header,
    ...operations, [],
    ['Средства на начало периода:', null, opening],
    ['Списания за период:', null, debits],
    ['Средства на конец периода:', null, closing],
    [], ['Дата: 04.12.2026'],
  ];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Выписка');
  return new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: format }));
}

function ledger() {
  const { state, account } = createAccount(createDefaultState(), { name: 'Демо-банк', type: 'mbank', initialBalance: 1042 });
  return { state, id: account.id };
}

function preview(rows, state, id, options) {
  return previewMBankImport(parseMBankWorkbook(book(rows, options), XLSX), id, state);
}

suite('Импорт MBank', () => {
  for (const format of ['biff8', 'xlsx']) {
    test(`проверяет валюту в соседних ячейках и конфликтующие метки ${format}`, () => {
      const { state, id } = ledger();
      const options = { format, currencyRow: ['Валюта', 'USD'] };
      assert.throws(() => preview([SHOP], state, id, options), /отличается/);
      options.currencyRow = ['Валюта: KGS', 'Currency:', null, 'USD'];
      assert.throws(() => preview([SHOP], state, id, options), /отличается/);
      options.currencyRow = ['Валюта счёта:', null, 'KGS'];
      const valid = preview([SHOP], state, id, options);
      assert.equal(valid.requiresCurrencyConfirmation, false);
      assert.equal(applyMBankImport(state, valid).importedCount, 1);
      assert.throws(() => preview([SHOP], state, id, { ...options, opening: '100 USD' }), /отличается/);
    });

    test(`читает реальные двоичные форматы ${format}, строки и остатки, без угадывания категории`, () => {
      const { state, id } = ledger();
      const p = preview([SHOP, CREDIT], state, id, { format });
      assert.equal(p.validCount, 2);
      assert.equal(p.errorCount, 0);
      assert.equal(p.items[0].rowIndex, 6);
      assert.equal(p.items[0].txDraft.type, 'expense');
      assert.equal(p.items[0].txDraft.amount, 1700);
      assert.equal(p.items[0].txDraft.comment, 'Тестовый магазин · QR');
      assert.equal(p.items[0].txDraft.categoryId, 'cat_exp_other');
      assert.equal(p.items[1].txDraft.amount, 5002);
      assert.equal(p.items[1].txDraft.type, 'income');
      assert.equal(p.reconciliation.status, 'matched');
      assert.equal(p.reconciliation.calculated, 13302n);
    });
  }

  test('без указания валюты требуется явное подтверждение валюты профиля', () => {
    const { state, id } = ledger();
    const p = preview([SHOP], state, id, { currencyRow: [] });
    assert.equal(p.requiresCurrencyConfirmation, true);
    assert.throws(() => applyMBankImport(state, p), /валюту/);
    assert.throws(() => applyMBankImport(state, p, new Map(), { confirmedCurrency: 'USD' }), /валюту/);
    assert.equal(applyMBankImport(state, p, new Map(), { confirmedCurrency: 'KGS' }).importedCount, 1);
  });

  test('числовая дата Excel распознаётся в системах 1900 и 1904', () => {
    const { state, id } = ledger();
    const day = Date.UTC(2026, 11, 3);
    for (const date1904 of [false, true]) {
      const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
      const serial = (day - epoch) / 86400000 + 0.5;
      const p = preview([[serial, 'Магазин', 17, 0, 'Оплата']], state, id, { date1904 });
      assert.equal(p.items[0].txDraft.date, '2026-12-03');
      assert.equal(p.items[0].txDraft.time, '12:00');
    }
  });

  test('расхождение банка не создаёт корректировку и не меняет существующие данные', () => {
    const { state, id } = ledger();
    const snapshot = structuredClone(state);
    const p = preview([SHOP, CREDIT], state, id, { closing: '140,00' });
    assert.equal(p.reconciliation.status, 'mismatch');
    assert.equal(p.reconciliation.difference, -698n);
    const r = applyMBankImport(state, p, new Map([[6, { categoryId: 'cat_exp_groceries' }]]));
    assert.equal(r.importedCount, 2);
    assert.equal(r.state.transactions.find((tx) => tx.type === 'expense').categoryId, 'cat_exp_groceries');
    assert.deepEqual(r.state.accounts, state.accounts);
    assert.equal(validateState(r.state).valid, true);
    assert.deepEqual(state, snapshot);
  });

  test('пересекающиеся периоды пропускают старые, но не новые и не схлопывают одинаковые операции', () => {
    const { state, id } = ledger();
    const first = applyMBankImport(state, preview([SHOP, SHOP], state, id));
    assert.equal(first.importedCount, 2);
    const overlap = preview([SHOP, SHOP, SHOP, CREDIT], first.state, id);
    assert.deepEqual(overlap.items.map((item) => item.isDuplicate), [true, true, false, false]);
    const second = applyMBankImport(first.state, overlap);
    assert.equal(second.importedCount, 2);
    assert.equal(second.skippedDuplicates, 2);
    assert.equal(second.state.transactions.length, 4);
    assert.equal(applyMBankImport(second.state, preview([SHOP, CREDIT], second.state, id)).importedCount, 0);
  });

  test('ручная запись без времени и с другим комментарием помечается, но решение остаётся за пользователем', () => {
    const { state, id } = ledger();
    const manual = createTransaction(state, {
      type: 'expense', date: '2026-12-03', accountId: id, amount: 1700, categoryId: 'cat_exp_other', comment: 'Записано вручную',
    }).state;
    const p = preview([SHOP, SHOP], manual, id);
    assert.deepEqual(p.items.map((item) => item.duplicateMatch?.kind), ['possible', undefined]);
    const defaults = applyMBankImport(manual, p);
    // A suggestion must not suppress a payment without a decision.
    assert.equal(defaults.importedCount, 2);
    assert.equal(defaults.skippedDuplicates, 0);
    assert.equal(applyMBankImport(manual, p, new Map([[6, { include: false }]])).importedCount, 1);
    assert.equal(applyMBankImport(manual, p, new Map([[6, { include: true }]])).importedCount, 2);
    assert.equal(applyMBankImport(manual, p, new Map([[6, { include: true }], [7, { include: false }]])).importedCount, 1);
    assert.equal(manual.transactions.length, 1);
  });

  test('точное совпадение имеет приоритет над похожей строкой', () => {
    const { state, id } = ledger();
    const seeded = applyMBankImport(state, preview([SHOP], state, id)).state;
    const other = [...SHOP];
    other[1] = 'Другой магазин';
    const p = preview([other, SHOP], seeded, id);
    assert.deepEqual(p.items.map((item) => item.duplicateMatch?.kind), [undefined, 'exact']);
  });

  test('ошибки строк видны, отсутствие остатка не выдаётся за успешную сверку, валюта проверяется', () => {
    const { state, id } = ledger();
    const bad = preview([['не дата', 'Тест', 0, 17, 'Оплата'], SHOP], state, id);
    assert.equal(bad.items.length, 2);
    assert.equal(bad.items[0].valid, false);
    assert.throws(() => applyMBankImport(state, bad), /ошибки строк/);
    assert.equal(bad.reconciliation.status, 'incomplete');
    assert.equal(preview([SHOP], state, id, { opening: null }).reconciliation.status, 'missing');
    assert.equal(preview([SHOP], state, id, { closing: 'ошибка' }).reconciliation.status, 'invalid');
    assert.throws(() => preview([SHOP], state, id, { currency: 'USD' }), /отличается/);
    assert.throws(() => parseMBankWorkbook(new Uint8Array([1, 2, 3]), XLSX), /не похож/);
  });

  test('распознаёт заголовок «Дата:» и итоговые строки без обязательного двоеточия', () => {
    const { state, id } = ledger();
    const header = ['Дата:', ...HEADER.slice(1)];
    assert.equal(preview([SHOP], state, id, { header }).validCount, 1);
    for (const footer of ['Итого', 'Итого за период', 'Итого:']) {
      const summary = [footer, null, '17,00', '0,00'];
      const p = preview([SHOP, summary, ['04.12.2026']], state, id);
      assert.equal(p.items.length, 1);
      assert.equal(p.errorCount, 0);
      assert.throws(() => preview([SHOP, summary, CREDIT], state, id), /После итоговой строки/);
    }
  });

  test('устраняет погрешность Excel только в числовых ячейках при точности до тыйына', () => {
    const { state, id } = ledger();
    const noisy = 99.99000000000001;
    const rows = [
      [SHOP[0], SHOP[1], -noisy, 0, 'QR'],
      [CREDIT[0], CREDIT[1], 0, 1234.5599999999999, 'Пополнение'],
    ];
    const p = preview(rows, state, id, { opening: noisy, closing: 1234.56, debits: noisy });
    assert.equal(p.errorCount, 0);
    assert.deepEqual(p.items.map((item) => item.txDraft.amount), [9999, 123456]);
    assert.equal(p.reconciliation.status, 'matched');
    const invalid = [String(noisy), 1.234, 1.23000001].map((value) => [SHOP[0], SHOP[1], value, 0, 'QR']);
    assert.equal(preview(invalid, state, id).errorCount, invalid.length);
  });

  test('игнорирует служебную строку с датой после футера, поддерживает (-17,00) и блокирует ZIP-бомбу', () => {
    const { state, id } = ledger();
    // Row with date only after footer ("Итого") must not inflate errorCount
    const workbook = XLSX.utils.book_new();
    const rows = [
      ['Валюта: KGS'],
      HEADER,
      ['03.12.2026 09:10', 'Магазин', '(-17,00)', '0,00', 'QR'],
      ['Итого:', null, '17,00', '0,00'],
      ['Средства на начало периода:', null, '100,00'],
      ['Средства на конец периода:', null, '83,00'],
      ['04.12.2026', 'Дата формирования выписки', null, null, null],
    ];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Выписка');
    const bytes = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }));
    const parsed = parseMBankWorkbook(bytes, XLSX);
    assert.equal(parsed.operations.length, 1);
    const p = previewMBankImport(parsed, id, state);
    assert.equal(p.errorCount, 0);
    assert.equal(p.items[0].txDraft.amount, 1700);
    assert.equal(p.reconciliation.status, 'matched');

    // Synthetic ZIP header claiming >50 MiB uncompressed entry is rejected before XLSX.read
    const fakeZip = new Uint8Array(100);
    const dv = new DataView(fakeZip.buffer);
    dv.setUint32(0, 0x04034b50, true); // Local file header signature
    // Central directory header at offset 30 (46 bytes)
    dv.setUint32(30, 0x02014b50, true);
    dv.setUint32(30 + 24, 60 * 1024 * 1024, true); // 60 MiB uncompressed
    // EOCD at offset 76 (22 bytes)
    dv.setUint32(76, 0x06054b50, true);
    dv.setUint16(76 + 10, 1, true); // 1 entry
    dv.setUint32(76 + 12, 46, true); // CD size
    dv.setUint32(76 + 16, 30, true); // CD offset
    assert.throws(() => assertSafeXlsxZip(fakeZip), /лимит|превышает/);
  });

  test('отклоняет числовые суммы с >2 знаками (1.234), неверную группировку ("1 2 3") и два валютных блока на одном листе', () => {
    const { state, id } = ledger();
    // P1-01: numeric cell 1.234 must be rejected (NOT turned into 123400 tyiyn)
    const numPrecision = preview([['03.12.2026 09:10', 'Магазин', 1.234, 0, 'Оплата']], state, id);
    assert.equal(numPrecision.errorCount, 1);
    assert.equal(numPrecision.validCount, 0);

    // P1-01: ambiguous text "1.234" and irregular spacing "1 2 3" must also be rejected
    const badText = preview([
      ['03.12.2026 09:10', 'Магазин', '1.234', '0', 'Оплата'],
      ['03.12.2026 09:11', 'Магазин', '1 2 3', '0', 'Оплата'],
    ], state, id);
    assert.equal(badText.errorCount, 2);
    assert.equal(badText.validCount, 0);

    // P1-02: two currency blocks on one sheet must throw multi-table error
    const multiWb = XLSX.utils.book_new();
    const multiRows = [
      ['Валюта: KGS'],
      HEADER,
      SHOP,
      ['Средства на конец периода:', null, '83,00'],
      [],
      ['Валюта: USD'],
      HEADER,
      ['03.12.2026 10:00', 'USD Shop', '10,00', '0,00', 'Card'],
      ['Средства на конец периода:', null, '90,00'],
    ];
    XLSX.utils.book_append_sheet(multiWb, XLSX.utils.aoa_to_sheet(multiRows), 'Выписка');
    const multiBytes = new Uint8Array(XLSX.write(multiWb, { type: 'array', bookType: 'xlsx' }));
    assert.throws(() => parseMBankWorkbook(multiBytes, XLSX), /несколько таблиц|валютных блоков/i);

    // Repeated page-break header of the SAME table before footer still succeeds
    const pagedWb = XLSX.utils.book_new();
    const pagedRows = [
      ['Валюта: KGS'],
      HEADER,
      SHOP,
      HEADER,
      CREDIT,
      ['Средства на начало периода:', null, '100,00'],
      ['Средства на конец периода:', null, '133,02'],
    ];
    XLSX.utils.book_append_sheet(pagedWb, XLSX.utils.aoa_to_sheet(pagedRows), 'Выписка');
    const pagedBytes = new Uint8Array(XLSX.write(pagedWb, { type: 'array', bookType: 'xlsx' }));
    const parsedPaged = parseMBankWorkbook(pagedBytes, XLSX);
    assert.equal(parsedPaged.operations.length, 2);
    assert.equal(previewMBankImport(parsedPaged, id, state).reconciliation.status, 'matched');
  });
});

function excelTable(rows, format = 'biff8') {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Test');
  return parseMBankWorkbook(XLSX.write(workbook, { type: 'array', bookType: format }), XLSX);
}

suite('Сверка и повторы MBank', () => {
  test('два возврата и четыре пары поездок в 163 строках', () => {
    const { state, id } = ledger();
    // Synthetic dates, names and amounts. No personal workbook in Git.
    const trips = Array.from({ length: 4 }, (_, i) =>
      [`04.02.2025 10:0${i}`, 'Транспорт', 12, null, 'Проезд']);
    const rows = [
      ['Выписка за период с 01.02.2025 по 28.02.2025'],
      ['Валюта счёта', 'KGS'], ['Текущий остаток средств: 76,00'], HEADER,
      ...trips.flatMap((trip) => [trip, trip]),
      ...Array.from({ length: 152 }, (_, i) => ['05.02.2025', `Точка ${i}`, 1, null, 'Покупка']),
      ['03.02.2025', 'Тест', null, '1\u202f248,00', 'Пополнение'],
      ['07.02.2025', 'Тест', null, 2.01, 'Возврат после корректировки платежа'],
      ['11.02.2025', 'Тест', null, 0.52, 'Возврат комиссии'],
      ['Средства на начало периода:', 100],
      ['Зачисления за период:', '1\u00a0250,53'], ['Списания за период:', '248.00'],
      ['Средства на конец периода:', '1,100.00'],
    ];
    const p = previewMBankImport(excelTable(rows), id, state);
    assert.deepEqual(p.period, { start: '2025-02-01', end: '2025-02-28' });
    assert.equal(p.validCount, 163);
    assert.equal(p.possibleGroups, 4);
    assert.equal(p.items.filter((i) => i.fileMatch).length, 8);
    assert.equal(p.duplicateCount, 0);
    const b = p.reconciliation;
    assert.deepEqual(b.totals, { income: 125053n, expense: 24800n, refunds: 253n, refundCount: 2 });
    assert.deepEqual(b.checks, {
      credits: 0n, debits: 0n, declaredClosing: 253n, calculatedClosing: 253n,
      closingCurrent: 102400n, calculatedCurrent: 102653n,
    });
    const result = applyMBankImport(state, p);
    assert.equal(result.importedCount, 163);
    const restored = previewAndValidateBackup(JSON.stringify(createBackupPayload(result.state))).migratedState;
    const repeat = previewMBankImport(excelTable(rows, 'xlsx'), id, restored);
    assert.equal(applyMBankImport(restored, repeat).importedCount, 0);
    assert.equal(selectionSummary(repeat, new Map()).projected, 101295n);
    const { kpis, series } = computeAnalytics(restored, { mode: 'month', ym: '2025-02' });
    assert.equal(kpis.totalIncome, 124800);
    assert.equal(kpis.totalRefunds, 253);
    assert.equal(kpis.transactionCount, 163);
    assert.equal(kpis.netCashFlow, 100253);
    assert.equal(series.monthlyComparisonSeries.at(-1).income, 124800);
    assert.equal(series.monthlyComparisonSeries.at(-1).refunds, 253);
    assert.equal(series.cumulativeBalanceSeries.at(-1).balance, 101295);
  });

  test('совпадающий конец не маскирует ошибки в обоих оборотах', () => {
    const { state, id } = ledger();
    const b = previewMBankImport(excelTable([
      ['Валюта: KGS'], HEADER, SHOP, CREDIT, ['Итого', null, 18, '51,02'],
      ['Начальный остаток', 100], ['Конечный остаток', 133.02],
    ]), id, state).reconciliation;
    assert.equal(b.difference, 0n);
    assert.equal(b.checks.credits, -100n);
    assert.equal(b.checks.debits, -100n);
    assert.equal(b.checks.closingCurrent, null);
    assert.equal(b.status, 'mismatch');
  });

  test('пропущенные и ошибочные суммы не подменяются нулём', () => {
    const { state, id } = ledger();
    const b = previewMBankImport(excelTable([
      ['Текущий остаток средств: ?'], ['Валюта: KGS'], HEADER, SHOP,
      ['Начальный остаток', '—'], ['Конечный остаток', 0], ['Списания за период', 17],
    ]), id, state).reconciliation;
    assert.deepEqual(b.invalidFields, ['current']);
    assert.equal(b.calculated, null);
    assert.equal(b.closing, 0n);
    assert.equal(b.checks.debits, 0n);
    assert.equal(b.checks.credits, null);
    assert.equal(b.status, 'invalid');
    assert.throws(() => previewMBankImport(excelTable([
      ['Текущий остаток средств: 10 USD'], ['Валюта: KGS'], HEADER, SHOP,
    ]), id, state), /отличается/);
  });

  test('ID отличает отдельный платёж от повтора и сохраняется в JSON', () => {
    const { state, id } = ledger();
    const header = [...HEADER, 'ID транзакции'];
    const a = [...SHOP, '001'];
    const b = [...SHOP, '002'];
    const p = preview([a, a, b], state, id, { header });
    assert.deepEqual(p.items.map((i) => i.isDuplicate), [false, true, false]);
    const saved = applyMBankImport(state, p);
    assert.equal(saved.importedCount, 2);
    const restored = previewAndValidateBackup(JSON.stringify(createBackupPayload(saved.state))).migratedState;
    const changed = [...a];
    changed[4] = 'Другое описание';
    assert.equal(preview([changed], restored, id, { header }).items[0].duplicateMatch.kind, 'id');
    changed[2] = 23;
    const conflict = preview([changed], restored, id, { header }).items[0];
    assert.equal(conflict.isDuplicate, false);
    assert.equal(conflict.duplicateMatch.kind, 'possible');
    assert.equal(preview([[...SHOP, '003']], restored, id, { header }).duplicateCount, 0);
    const other = createAccount(restored, { name: 'Второй', type: 'mbank' });
    assert.equal(preview([a], other.state, other.account.id, { header }).duplicateCount, 0);
  });

  test('прогноз с переводом и исключением совпадает с результатом записи', () => {
    const { state, id } = ledger();
    const second = createAccount(state, { name: 'Кошелёк', type: 'cash' });
    const seeded = createTransaction(second.state, {
      type: 'transfer', date: '2026-12-02', amount: 900, accountId: second.account.id, toAccountId: id,
    }).state;
    const p = preview([SHOP, CREDIT], seeded, id);
    const choices = new Map([[6, { include: false }]]);
    assert.equal(selectionSummary(p, new Map()).projected, 5244n);
    const selected = selectionSummary(p, choices);
    assert.equal(selected.projected, 6944n);
    assert.equal(selected.expense, 0n);
    const result = applyMBankImport(seeded, p, choices);
    assert.equal(result.skippedExcluded, 1);
    assert.equal(computeAccountMetrics(state.accounts[0], result.state.transactions).currentBalance, 6944);
    assert.equal(p.reconciliation.calculated, 13302n);
  });

  test('возврат не меняет знак, отмена и корректировка различаются', () => {
    assert.deepEqual(['Возврат', 'Отменённая операция', 'Корректировка суммы', 'Возмещение комиссии',
      'Возврат после корректировки платежа', 'Оплата'].map(classifyOperation),
    ['refund', 'reversal', 'adjustment', 'feeRefund', 'adjustedRefund', 'payment']);
    const { state, id } = ledger();
    const p = preview([[...SHOP.slice(0, 4), 'Возврат'], [...CREDIT.slice(0, 4), 'Отмена платежа']], state, id);
    assert.equal(p.reconciliation.totals.expense, 1700n);
    assert.equal(p.reconciliation.totals.refunds, 5002n);
    const metrics = computeAccountMetrics(state.accounts[0], applyMBankImport(state, p).state.transactions);
    assert.equal(metrics.totalIncome, 0);
    assert.equal(metrics.totalRefunds, 5002);
    assert.equal(metrics.currentBalance, 4344);
  });

  test('ошибка последней строки и отказ хранилища оставляют старый профиль целым', () => {
    const { state, id } = ledger();
    const seeded = applyMBankImport(state, preview([CREDIT], state, id)).state;
    const before = JSON.stringify(seeded);
    const p = preview([SHOP, SHOP], seeded, id);
    assert.throws(() => applyMBankImport(seeded, p, new Map([[7, { categoryId: 'absent' }]])), /категори/);
    let writes = 0;
    const storage = { getItem: () => null, setItem: () => { writes += 1; throw new Error('quota'); } };
    assert.equal(saveState(applyMBankImport(seeded, p).state, storage).ok, false);
    assert.equal(writes, 1);
    assert.equal(JSON.stringify(seeded), before);
  });

  test('точность BigInt выше предела безопасных сумм Number', () => {
    const { state, id } = ledger();
    const p = preview(Array.from({ length: 100 }, () => [SHOP[0], 'Тест', 0, '999 999 999 998,99', 'Тест']), state, id);
    assert.equal(p.reconciliation.totals.income, 9999999999989900n);
    assert.equal(selectionSummary(p, new Map()).projected, 9999999999990942n);
    assert.throws(() => applyMBankImport(state, p), /диапазон|переполн|лимит/i);
    assert.equal(state.transactions.length, 0);
  });
});
