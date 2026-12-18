import { suite, test, assert } from './harness.js';
import { parseMBankWorkbook, assertSafeXlsxZip } from '../js/mbank-workbook.js';
import { previewMBankImport, applyMBankImport } from '../js/import-export.js';
import { createDefaultState, validateState } from '../js/storage.js';
import { createAccount } from '../js/accounts.js';
import { createTransaction } from '../js/transactions.js';

const XLSX = globalThis.XLSX || (await import('../vendor/xlsx.full.min.js')).default;
const HEADER = ['Дата', 'Получатель/Плательщик', 'Дебет', 'Кредит', 'Операция'];
const SHOP = ['03.12.2026 09:10', 'Тестовый магазин', '17,00', '0,00', 'QR'];
const CREDIT = ['03.12.2026 12:20', 'Тестовый плательщик', 0, '50,02', 'Пополнение'];

function book(operations, { format = 'xlsx', opening = '100,00', closing = '133,02', currency = 'KGS', currencyRow, header = HEADER, date1904 = false } = {}) {
  const workbook = XLSX.utils.book_new();
  workbook.Workbook = { WBProps: { date1904 } };
  const rows = [
    [], ['Синтетическая выписка'], [], currencyRow ?? [`Валюта: ${currency}`], header,
    ...operations, [],
    ['Средства на начало периода:', null, opening],
    ['Списания за период:', null, '17,00'],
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
    assert.equal(defaults.importedCount, 1);
    assert.equal(defaults.skippedDuplicates, 1);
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
    const p = preview(rows, state, id, { opening: noisy, closing: 1234.56 });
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
