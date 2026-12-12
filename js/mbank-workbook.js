// Format adapter: no ledger writes, network access, or formula evaluation.
export const MBANK_MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 10000;
const MAX_COLS = 128;
const text = (value) => String(value ?? '').trim();
const label = (value) => text(value).toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ');

function headerColumns(row) {
  const names = row.map(label);
  const find = (re) => names.findIndex((name) => re.test(name));
  return {
    dateCol: find(/^(?:дата\b|дата(?:\s|$)|date\b)/u),
    partyCol: find(/^(?:получатель|плательщик|контрагент|отправитель|recipient|payer|counterparty)/u),
    debitCol: find(/^(?:дебет|списание|debit)/u),
    creditCol: find(/^(?:кредит|зачисление|credit)/u),
    operationCol: find(/^(?:операция|описание операции|назначение|operation|description)/u),
    currencyCol: find(/^(?:валюта|currency)$/u),
  };
}

const isHeader = (mapping) => ['dateCol', 'partyCol', 'debitCol', 'creditCol', 'operationCol']
  .every((key) => mapping[key] >= 0);

const balanceLabels = [
  ['opening', /^(?:средства на начало периода|начальный остаток|входящий остаток|остаток на начало(?: периода)?|opening balance)\s*:?\s*/iu],
  ['closing', /^(?:средства на конец периода|конечный остаток|исходящий остаток|остаток на конец(?: периода)?|closing balance)\s*:?\s*/iu],
];
const blank = (cell) => !text(cell);
const amountCell = (value) => /^(?:[-–—]|\(\s*[-+]?\d[\d\s.,']*\s*\))$/u.test(text(value))
  ? (/^\(/u.test(text(value)) ? `-${text(value).slice(1, -1).trim()}` : '')
  : text(value).replace(/^\u2212/u, '-');

function excelDate(value, XLSX, date1904) {
  if (typeof value !== 'number') return text(value);
  const d = XLSX.SSF.parse_date_code(value, { date1904 });
  if (!d) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.y}-${pad(d.m)}-${pad(d.d)}${value % 1 ? ` ${pad(d.H)}:${pad(d.M)}` : ''}`;
}

export function parseMBankWorkbook(bytes, XLSX) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!view.length || view.length > MBANK_MAX_BYTES) throw new Error('Выберите Excel-файл размером до 10 МБ');
  const xls = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((b, i) => view[i] === b);
  const xlsx = view[0] === 0x50 && view[1] === 0x4b && view[2] === 3 && view[3] === 4;
  if (!xls && !xlsx) throw new Error('Файл не похож на XLS (BIFF8) или XLSX');

  const book = XLSX.read(view, { type: 'array', sheetRows: MAX_ROWS + 1, cellFormula: false });
  const statements = [];
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet?.['!ref']) continue;
    // Anchor at A1 so row numbers and column indices match what Excel shows.
    const range = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref']);
    const rowLimit = Math.min(range.e.r, MAX_ROWS);
    const colLimit = Math.min(range.e.c, MAX_COLS - 1);
    const grid = XLSX.utils.sheet_to_json(sheet, {
      header: 1, raw: true, defval: null, blankrows: true,
      range: { s: { r: 0, c: 0 }, e: { r: Math.min(rowLimit, 59), c: colLimit } },
    });
    const header = grid.findIndex((row) => isHeader(headerColumns(row)));
    if (header < 0) continue;
    if (range.e.r >= MAX_ROWS || range.e.c >= MAX_COLS) {
      throw new Error('Выписка превышает 10 000 строк или 128 столбцов; разбейте период на части');
    }

    const rows = XLSX.utils.sheet_to_json(sheet, {
      header: 1, raw: true, defval: null, blankrows: true,
      range: { s: { r: 0, c: 0 }, e: range.e },
    });
    const columns = headerColumns(rows[header]);
    const headers = rows[header].map(text);
    // Merged header cells can leave empty columns between the label and the code.
    const currencies = [];
    for (const row of rows.slice(0, header)) {
      row.forEach((value, i) => {
        const match = /^(?:валюта(?: сч[её]та)?|currency)(?:\s*:\s*|\s+|$)(.*)$/iu.exec(text(value));
        if (!match) return;
        const code = match[1].trim() || text(row.slice(i + 1).find((cell) => !blank(cell)));
        if (code) currencies.push(code);
      });
    }
    const balances = { opening: null, closing: null };
    const operations = [];
    const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
    let footer = false;

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const first = row.findIndex((cell) => !blank(cell));
      if (first < 0) continue;
      const head = text(row[first]);
      const summary = balanceLabels.find(([, re]) => re.test(head));
      if (summary) {
        const [key, re] = summary;
        const raw = head.replace(re, '') || row.slice(first + 1).find((cell) => !blank(cell));
        balances[key] = amountCell(raw) || null;
        if (i > header) footer = true;
        continue;
      }
      if (i <= header || isHeader(headerColumns(row))) continue;
      if (/^(?:зачисления|списания) за период|^итого\b|^итого\s*:/iu.test(head)) {
        footer = true;
        continue;
      }
      const date = excelDate(row[columns.dateCol], XLSX, date1904);
      if (footer && !/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/u.test(date)) continue;
      const cells = [...row];
      cells[columns.dateCol] = date;
      cells[columns.debitCol] = amountCell(row[columns.debitCol]);
      cells[columns.creditCol] = amountCell(row[columns.creditCol]);
      operations.push({ rowIndex: i + 1, cells });
    }

    statements.push({ headers, columns, currency: currencies[0] || '', currencies, balances, operations });
  }

  if (statements.length !== 1) {
    throw new Error(statements.length ? 'В файле несколько таблиц MBank. Импортируйте по одной таблице за раз.' :
      'Не найдены колонки MBank: дата, получатель/плательщик, дебет, кредит и операция');
  }
  if (!statements[0].operations.length) throw new Error('В выписке нет операций');
  return statements[0];
}
