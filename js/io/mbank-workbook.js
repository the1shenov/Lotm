// Format adapter: no ledger writes, network access, or formula evaluation.
export const MBANK_MAX_BYTES = 10 * 1024 * 1024;
export const XLSX_MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const XLSX_MAX_ENTRY_UNCOMPRESSED_BYTES = 30 * 1024 * 1024;
const XLSX_MAX_ZIP_ENTRIES = 500;
const MAX_ROWS = 10000;
const MAX_COLS = 128;
const text = (value) => String(value ?? '').trim();
const label = (value) => text(value).toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ');

function headerColumns(row) {
  const names = row.map(label);
  const find = (re) => names.findIndex((name) => re.test(name));
  return {
    dateCol: find(/^(?:дата(?:\s|:|$)|date\b)/u),
    partyCol: find(/^(?:получатель|плательщик|контрагент|отправитель|recipient|payer|counterparty)/u),
    debitCol: find(/^(?:дебет|списание|debit)/u),
    creditCol: find(/^(?:кредит|зачисление|credit)/u),
    operationCol: find(/^(?:операция|описание операции|назначение|operation|description)/u),
    idCol: find(/^(?:(?:id|идентификатор|номер|№)\s*(?:транзакции|операции)|transaction[ _-]?id|id|rrn)$/u),
    currencyCol: find(/^(?:валюта|currency)$/u),
  };
}

const isHeader = (mapping) => ['dateCol', 'partyCol', 'debitCol', 'creditCol', 'operationCol']
  .every((key) => mapping[key] >= 0);

const balanceLabels = [
  ['current', /^(?:текущий остаток(?: средств)?|доступный остаток|current balance|available balance)\s*:?\s*/iu],
  ['credits', /^(?:(?:зачисления|поступления) за период|итого зачислений|total credits)\s*:?\s*/iu],
  ['debits', /^(?:списания за период|итого списаний|total debits)\s*:?\s*/iu],
  ['opening', /^(?:средства на начало периода|начальный остаток|входящий остаток|остаток на начало(?: периода)?|opening balance)\s*:?\s*/iu],
  ['closing', /^(?:средства на конец периода|конечный остаток|исходящий остаток|остаток на конец(?: периода)?|closing balance)\s*:?\s*/iu],
];
const blank = (cell) => cell === null || cell === undefined || text(cell) === '';
const amountCell = (value) => {
  if (typeof value === 'number') {
    return value;
  }
  const raw = text(value);
  if (!raw || /^[-–—]$/u.test(raw)) return '';
  const paren = /^\(\s*([+-])?\s*(\d[\d\s.,']*)\s*\)$/u.exec(raw);
  if (paren) return `-${paren[2].trim()}`;
  return raw.replace(/^\u2212/u, '-');
};

function extractRowCurrencies(row) {
  const found = [];
  row.forEach((value, i) => {
    const match = /^(?:валюта(?: сч[её]та)?|currency)(?:\s*:\s*|\s+|$)(.*)$/iu.exec(text(value));
    if (!match) return;
    const code = match[1].trim() || text(row.slice(i + 1).find((cell) => !blank(cell)));
    if (code) found.push(code);
  });
  return found;
}

function sameColumns(a, b) {
  return (
    a.dateCol === b.dateCol
    && a.partyCol === b.partyCol
    && a.debitCol === b.debitCol
    && a.creditCol === b.creditCol
    && a.operationCol === b.operationCol
    && a.idCol === b.idCol
    && a.currencyCol === b.currencyCol
  );
}

export function assertSafeXlsxZip(view) {
  const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
  const minEocd = Math.max(0, view.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = view.byteLength - 22; i >= minEocd; i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Повреждённый архив XLSX (отсутствует оглавление ZIP)');
  }
  const totalEntries = dv.getUint16(eocdOffset + 10, true);
  const cdSize = dv.getUint32(eocdOffset + 12, true);
  const cdOffset = dv.getUint32(eocdOffset + 16, true);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('Архив XLSX (ZIP64) превышает допустимый размер');
  }
  if (totalEntries > XLSX_MAX_ZIP_ENTRIES) {
    throw new Error('Архив XLSX содержит слишком много внутренних файлов');
  }
  if (cdOffset + cdSize > view.byteLength) {
    throw new Error('Повреждённая структура архива XLSX');
  }
  let pos = cdOffset;
  let totalUncompressed = 0;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (pos + 46 > view.byteLength || dv.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Повреждённая запись в оглавлении архива XLSX');
    }
    const uncompressed = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    if (uncompressed === 0xffffffff || uncompressed > XLSX_MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error('Распакованный лист XLSX превышает безопасный лимит памяти');
    }
    totalUncompressed += uncompressed;
    if (totalUncompressed > XLSX_MAX_UNCOMPRESSED_BYTES) {
      throw new Error('Распакованный размер файла XLSX превышает 50 МБ');
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
}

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
  if (xlsx) assertSafeXlsxZip(view);

  const book = XLSX.read(view, {
    type: 'array',
    sheetRows: MAX_ROWS + 1,
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    bookVBA: false,
  });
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
      currencies.push(...extractRowCurrencies(row));
    }
    const balances = { opening: null, closing: null, current: null, credits: null, debits: null };
    const footerTotals = {};
    const period = { start: null, end: null };
    for (const row of rows.slice(0, header)) {
      const title = row.map(text).join(' ');
      if (!/(?:период|выписка|period|statement)/iu.test(title)) continue;
      const dates = title.match(/\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}[./-]\d{1,2}[./-]\d{1,2})\b/gu);
      if (dates?.length === 2) [period.start, period.end] = dates;
    }
    const operations = [];
    const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
    let footer = false;

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const first = row.findIndex((cell) => !blank(cell));
      if (first < 0) continue;
      const head = text(row[first]);

      if (i > header) {
        const rowHeaderCols = headerColumns(row);
        if (isHeader(rowHeaderCols)) {
          if (footer || !sameColumns(columns, rowHeaderCols)) {
            throw new Error('В файле несколько таблиц MBank. Импортируйте по одной таблице за раз.');
          }
          continue;
        }
        // A transaction description beginning with «Валюта» is still a posting.
        const rowCurrencies = blank(row[columns.dateCol]) || /^(?:валюта|currency)/iu.test(head)
          ? extractRowCurrencies(row) : [];
        if (rowCurrencies.length > 0) {
          if (footer) {
            throw new Error('В файле несколько таблиц или валютных блоков MBank. Импортируйте по одной таблице за раз.');
          }
          currencies.push(...rowCurrencies);
          continue;
        }
      }

      const summary = balanceLabels.find(([, re]) => re.test(head));
      if (summary) {
        const [key, re] = summary;
        if (balances[key] !== null) {
          throw new Error('В файле несколько таблиц MBank. Импортируйте по одной таблице за раз.');
        }
        const raw = head.replace(re, '').trim() || row.slice(first + 1).find((cell) => !blank(cell));
        const val = amountCell(raw);
        balances[key] = (val === '' || val === null || val === undefined) ? null : val;
        if (i > header) footer = true;
        continue;
      }
      if (i <= header) continue;
      if (/^итого(?:\s|:|$)/iu.test(head)) {
        // Some versions print both turnover totals on the same line.
        for (const [key, col] of [['debits', columns.debitCol], ['credits', columns.creditCol]]) {
          const amount = amountCell(row[col]);
          if (col !== first && amount !== '') footerTotals[key] = amount;
        }
        footer = true;
        continue;
      }
      const date = excelDate(row[columns.dateCol], XLSX, date1904);
      const debitVal = amountCell(row[columns.debitCol]);
      const creditVal = amountCell(row[columns.creditCol]);
      const hasAmount = (debitVal !== '' && debitVal !== null && debitVal !== undefined)
        || (creditVal !== '' && creditVal !== null && creditVal !== undefined);
      if (footer) {
        if (/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/u.test(date) && hasAmount) {
          throw new Error('После итоговой строки обнаружены дополнительные операции или вторая таблица MBank.');
        }
        continue;
      }
      const cells = [...row];
      cells[columns.dateCol] = date;
      cells[columns.debitCol] = debitVal;
      cells[columns.creditCol] = creditVal;
      operations.push({ rowIndex: i + 1, cells });
    }

    for (const key of ['credits', 'debits']) {
      balances[key] ??= footerTotals[key] ?? null;
    }
    statements.push({ headers, columns, currency: currencies[0] || '', currencies, period, balances, operations });
  }

  if (statements.length !== 1) {
    throw new Error(statements.length ? 'В файле несколько таблиц MBank. Импортируйте по одной таблице за раз.' :
      'Не найдены колонки MBank: дата, получатель/плательщик, дебет, кредит и операция');
  }
  if (!statements[0].operations.length) throw new Error('В выписке нет операций');
  return statements[0];
}
