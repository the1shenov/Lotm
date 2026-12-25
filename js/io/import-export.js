// CSV export (UTF-8 BOM + formula injection protection), JSON backup/preview/restore,
// and universal bank statement CSV parser & column-mapping importer.

import {
  assertSafeInteger,
  isValidLocalDate,
  parseAmountToTyiyn,
} from '../domain/finance.js';
import {
  SCHEMA_VERSION,
  migrateState,
  validatePreMigrationStructure,
  validateState,
} from '../platform/storage.js';
import { annotateMBankDuplicates, classifyOperation, isRefund, isSelected } from '../domain/mbank-review.js';
import { computeAccountMetrics } from '../domain/accounts.js';
import { createTransactionsBatch, sortTransactionsNewestFirst } from '../domain/transactions.js';

export function sanitizeCSVFormulaCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.length === 0) return '';
  if (/^[\s\t\r]*[=+\-@]|^[\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeCSVField(raw, delimiter = ';') {
  const str = String(raw ?? '');
  if (
    str.includes('"') ||
    str.includes(delimiter) ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatAmountCSV(tyiyn) {
  assertSafeInteger(tyiyn, 'Сумма для CSV');
  const abs = tyiyn < 0 ? -BigInt(tyiyn) : BigInt(tyiyn);
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, '0');
  return `${tyiyn < 0 ? '-' : ''}${whole}.${frac}`;
}

export function exportTransactionsToCSV(state, { startDate = '', endDate = '', delimiter = ';' } = {}) {
  const catMap = new Map(state.categories.map((c) => [c.id, c.name]));
  const accMap = new Map(state.accounts.map((a) => [a.id, a.name]));

  const filtered = sortTransactionsNewestFirst(
    state.transactions.filter((tx) => {
      if (startDate && tx.date < startDate) return false;
      if (endDate && tx.date > endDate) return false;
      return true;
    }),
  );

  const typeLabelMap = {
    expense: 'Расход',
    income: 'Доход',
    transfer: 'Перевод',
  };

  const headers = [
    'Дата',
    'Время',
    'Тип',
    'Категория',
    'Счёт',
    'Счёт зачисления',
    'Сумма',
    'Валюта',
    'Комментарий',
  ];

  const lines = [headers.map((h) => escapeCSVField(h, delimiter)).join(delimiter)];

  for (const tx of filtered) {
    const categoryName = tx.type === 'transfer'
      ? 'Перевод'
      : (catMap.get(tx.categoryId) || 'Прочее');
    const sourceAcc = accMap.get(tx.accountId) || '';
    const targetAcc = tx.toAccountId ? (accMap.get(tx.toAccountId) || '') : '';

    const cells = [
      tx.date,
      tx.time || '',
      typeLabelMap[tx.type] || tx.type,
      sanitizeCSVFormulaCell(categoryName),
      sanitizeCSVFormulaCell(sourceAcc),
      sanitizeCSVFormulaCell(targetAcc),
      formatAmountCSV(tx.amount),
      sanitizeCSVFormulaCell(state.settings.currencyCode || 'KGS'),
      sanitizeCSVFormulaCell(tx.comment || ''),
    ];

    lines.push(cells.map((c) => escapeCSVField(c, delimiter)).join(delimiter));
  }

  return `\uFEFF${lines.join('\n')}`;
}

// Older clients silently discard mergedTransfers in v2. Mark both layers of
// the file, including the inner data read by clients that ignore the envelope.
export const MERGED_TRANSFERS_BACKUP_VERSION = 3;

export function createBackupPayload(state, nowISO = new Date().toISOString()) {
  const check = validateState(state);
  if (!check.valid) {
    throw new Error(`Невозможно создать резервную копию: ${check.errors[0]}`);
  }
  const data = structuredClone(state);
  if (data.goals.some(goal => goal.mergedTransfers?.length)) {
    data.schemaVersion = MERGED_TRANSFERS_BACKUP_VERSION;
  }
  return {
    app: 'Personal Finance',
    schemaVersion: data.schemaVersion,
    createdAt: nowISO,
    data,
  };
}

export function previewAndValidateBackup(jsonString) {
  let parsed;
  try {
    parsed = JSON.parse(String(jsonString || ''));
  } catch (err) {
    return {
      valid: false,
      errors: [`Файл не является корректным JSON: ${err.message}`],
      preview: null,
      migratedState: null,
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      valid: false,
      errors: ['Некорректная структура резервной копии'],
      preview: null,
      migratedState: null,
    };
  }

  try {
    const wrapped = Object.hasOwn(parsed, 'data') || Object.hasOwn(parsed, 'app');
    const candidateData = wrapped ? parsed.data : parsed;
    const fileVersion = candidateData?.schemaVersion ?? 1;
    if (wrapped && (parsed.app !== 'Personal Finance' ||
        parsed.schemaVersion !== fileVersion)) {
      throw new Error('Неверный формат или версия резервной копии');
    }
    if (!Array.isArray(candidateData?.accounts) || !Array.isArray(candidateData.transactions)) {
      throw new Error('В копии отсутствуют списки счетов или операций');
    }
    if (candidateData.schemaVersion == null && !('settings' in candidateData && 'categories' in candidateData)) {
      throw new Error('Не удалось распознать старый формат резервной копии');
    }
    // The local profile remains v2. Only files with merged history need v3.
    if (fileVersion === MERGED_TRANSFERS_BACKUP_VERSION) {
      if (!Array.isArray(candidateData.goals) || !candidateData.goals.some(goal => goal?.mergedTransfers?.length)) {
        throw new Error('В копии v3 отсутствует история переводов объединённых счетов');
      }
      candidateData.schemaVersion = SCHEMA_VERSION;
    }
    if (candidateData.schemaVersion === SCHEMA_VERSION) {
      const original = validateState(candidateData);
      if (!original.valid) throw new Error(original.errors[0]);
    } else {
      validatePreMigrationStructure(candidateData);
    }
    const createdAt = typeof parsed.createdAt === 'string' ? parsed.createdAt : '';
    const migrated = migrateState(candidateData);
    const check = validateState(migrated);
    if (!check.valid) {
      return {
        valid: false,
        errors: check.errors,
        preview: null,
        migratedState: null,
      };
    }

    return {
      valid: true,
      errors: [],
      migratedState: migrated,
      preview: {
        schemaVersion: fileVersion,
        createdAt,
        userName: migrated.settings.userName || 'Без имени',
        currencySymbol: migrated.settings.currencySymbol || 'сом',
        counts: {
          accounts: migrated.accounts.length,
          categories: migrated.categories.length,
          transactions: migrated.transactions.length,
          budgets: Object.keys(migrated.budgets).length,
          goals: migrated.goals.length,
          recurring: migrated.recurring.length,
        },
      },
    };
  } catch (err) {
    return {
      valid: false,
      errors: [err.message || 'Ошибка проверки структуры резервной копии'],
      preview: null,
      migratedState: null,
    };
  }
}

function splitCSVRecords(text, delimiter, { sample = false } = {}) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
          const next = text[i + 1];
          if (!sample && next !== undefined && next !== delimiter && next !== '\r' && next !== '\n') {
            throw new Error('Лишние символы после закрывающей кавычки в CSV');
          }
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      if (sample && rows.length === 5) return rows;
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (!sample && inQuotes) throw new Error('Незакрытая кавычка в CSV');
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function detectCSVDelimiter(text) {
  // Sample complete records. Only the chosen delimiter can validate closing quotes.
  const candidates = [';', ',', '\t'];
  let bestDelimiter = ';';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = splitCSVRecords(text, delim, { sample: true }).map((row) => row.length);
    const maxCols = Math.max(...counts, 1);
    if (maxCols <= 1) continue;
    const minCols = Math.min(...counts);
    const consistencyBonus = minCols === maxCols ? 10 : 0;
    // A malformed field later in the sample can contain many unrelated separators.
    const score = counts[0] + consistencyBonus;
    if (score > bestScore) {
      bestScore = score;
      bestDelimiter = delim;
    }
  }
  return bestDelimiter;
}

export function parseCSVText(rawText, { hasHeader = true, delimiter = null } = {}) {
  const clean = String(rawText || '').replace(/^\uFEFF/, '');
  if (!clean.trim()) {
    return { delimiter: ';', headers: [], rows: [], hasHeader };
  }
  const chosenDelim = delimiter || detectCSVDelimiter(clean);
  const allRows = splitCSVRecords(clean, chosenDelim);
  if (allRows.length === 0) {
    return { delimiter: chosenDelim, headers: [], rows: [], hasHeader };
  }

  if (hasHeader) {
    const headers = allRows[0].map((h) => h.trim());
    const rows = allRows.slice(1);
    return { delimiter: chosenDelim, headers, rows, hasHeader: true };
  }

  const colCount = allRows[0].length;
  const headers = Array.from({ length: colCount }, (_, i) => `Колонка ${i + 1}`);
  return { delimiter: chosenDelim, headers, rows: allRows, hasHeader: false };
}

export function parseFlexibleCSVDate(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;

  const match = /^(?:(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})|(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}))(?:(?:T|\s+)([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/u.exec(str);
  if (!match) return null;
  const [, y, m, d, day, month, year, hour, minute] = match;
  const date = [y || year, (m || month).padStart(2, '0'), (d || day).padStart(2, '0')].join('-');
  if (!isValidLocalDate(date)) return null;
  return { date, time: hour ? `${hour.padStart(2, '0')}:${minute}` : '' };
}

export function guessCSVColumnMapping(headers) {
  const lower = headers.map((h) => h.toLowerCase());
  const matches = (header, patterns) => patterns.some((pattern) => header.includes(pattern));
  const findCol = (patterns) => lower.findIndex((header) => matches(header, patterns));
  const debit = ['дебет', 'расход', 'списан', 'debit'];
  const credit = ['кредит', 'приход', 'поступлен', 'доход', 'зачисл', 'credit'];
  const amount = ['сумма', 'amount', 'итого', 'sum'];

  return {
    dateCol: Math.max(0, findCol(['дата', 'date'])),
    timeCol: findCol(['время', 'time']),
    currencyCol: findCol(['валюта', 'currency']),
    amountCol: lower.findIndex((h) => matches(h, amount) && !matches(h, debit) && !matches(h, credit)),
    debitCol: findCol(debit),
    creditCol: findCol(credit),
    typeCol: findCol(['тип', 'вид', 'операция', 'type']),
    categoryCol: findCol(['категория', 'category']),
    commentCol: findCol(['комментар', 'описание', 'назначение', 'детали', 'comment', 'desc']),
  };
}

function resolveTypeHint(rawType) {
  const t = String(rawType || '').trim().toLowerCase();
  if (!t) return null;
  if (['доход', 'приход', 'поступление', 'зачисление', 'income', 'credit', '+'].includes(t)) {
    return 'income';
  }
  if (['расход', 'списание', 'оплата', 'покупка', 'expense', 'debit', '-'].includes(t)) {
    return 'expense';
  }
  return null;
}

const currencyCodes = new Map([
  ['сом', 'KGS'], ['сом.', 'KGS'], ['₽', 'RUB'], ['$', 'USD'], ['€', 'EUR'], ['₸', 'KZT'],
]);

function checkCurrency(label, currency) {
  const normalized = label.replace(/\.$/, '');
  const code = currencyCodes.get(normalized.toLowerCase()) || normalized.toUpperCase();
  if (code !== currency) throw new Error(`Валюта ${label} отличается от ${currency}`);
}

function currencyLabels(value) {
  const str = String(value ?? '');
  const out = [];
  const re = /\b(?:KGS|USD|EUR|RUB|GBP|KZT|CNY)\b|[€₽$₸]|(?<![\p{L}])сом\.?(?![\p{L}])/giu;
  let m;
  while ((m = re.exec(str)) !== null) {
    out.push(m[0].replace(/\.$/, ''));
  }
  return out;
}

function normalizeThousandsGrouping(text) {
  // Strict whitespace/apostrophe thousands grouping: reject irregular spaces like "1 2 3".
  if (/[\s\u00A0\u202F']/.test(text)) {
    if (!/^[+-]?\d{1,3}(?:[\s\u00A0\u202F']\d{3})+(?:[.,]\d{1,2})?$/.test(text)) {
      throw new Error('Некорректная группировка разрядов в сумме');
    }
    return text.replace(/[\s\u00A0\u202F']/g, '');
  }
  // US/Excel grouping with explicit decimal dot ("1,234.56") or 2+ comma groups ("1,234,567")
  if (/^[+-]?\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(text) || /^[+-]?\d{1,3}(?:,\d{3}){2,}$/.test(text)) {
    return text.replace(/,/g, '');
  }
  // European grouping with explicit decimal comma ("1.234,56") or 2+ dot groups ("1.234.567")
  if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(text) || /^[+-]?\d{1,3}(?:\.\d{3}){2,}$/.test(text)) {
    return text.replace(/\./g, '').replace(',', '.');
  }
  // Ambiguous single-separator 3-digit strings like "1.234" or "1,234" are left untouched
  // so parseAmountToTyiyn rejects >2 decimal digits instead of silently multiplying by 1000.
  return text;
}

function readBankAmount(raw, currency, allowZero) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error('Некорректный формат суммы');
    // Handle Excel's binary noise only at the numeric-cell boundary.
    // Compare decimal digits as integers, including carries such as 9.999999999999998.
    let normalized = String(raw);
    const parts = /^(-?)(\d+)\.(\d{2})(\d+)$/.exec(normalized);
    if (parts) {
      const [, sign, units, cents, rest] = parts;
      const scale = 10n ** BigInt(rest.length);
      const tail = BigInt(rest);
      const roundUp = (scale - tail) * 10000000n < scale;
      if (roundUp || tail * 10000000n < scale) {
        const minor = BigInt(units + cents) + (roundUp ? 1n : 0n);
        normalized = `${sign}${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`;
      }
    }
    return {
      amount: parseAmountToTyiyn(String(normalized), { allowZero, allowNegative: true }),
      explicitPlus: false,
    };
  }
  let text = String(raw ?? '').trim().replace(/^\u2212/u, '-');
  let leadingSign = '';
  const signPrefix = /^([+-])\s*/.exec(text);
  if (signPrefix) {
    leadingSign = signPrefix[1];
    text = text.slice(signPrefix[0].length);
  }
  const label = text.match(/^(?:[a-zа-яё]{2,5}\.?|[₽$€₸])|(?:[a-zа-яё]{2,5}\.?|[₽$€₸])$/iu);
  if (label) {
    checkCurrency(label[0], currency);
    text = text.replace(label[0], '').trim();
  }
  if (leadingSign) {
    if (/^[+-]/.test(text)) throw new Error('Некорректный формат суммы');
    text = `${leadingSign}${text}`;
  }
  const explicitPlus = text.startsWith('+');
  const normalized = normalizeThousandsGrouping(text);
  return { amount: parseAmountToTyiyn(normalized, { allowZero, allowNegative: true }), explicitPlus };
}

function duplicateKey(tx) {
  return JSON.stringify([tx.accountId, tx.type, tx.date, tx.time || '', tx.amount,
    (tx.comment || '').trim().toLowerCase()]);
}

function createCSVDuplicateMatcher(transactions, deduplicateWithinFile) {
  const existingCounts = new Map();
  for (const tx of transactions) {
    const key = duplicateKey(tx);
    existingCounts.set(key, (existingCounts.get(key) || 0) + 1);
  }
  const seenInFile = new Set();
  return (draft) => {
    const key = duplicateKey(draft);
    const remaining = existingCounts.get(key) || 0;
    if (remaining > 0) {
      existingCounts.set(key, remaining - 1);
      return 'existing';
    }
    // Only new occurrences participate in within-file deduplication.
    if (deduplicateWithinFile) {
      if (seenInFile.has(key)) return 'file';
      seenInFile.add(key);
    }
    return null;
  };
}

export function previewBankCSVImport(rows, mapping, state) {
  const targetAccountId = mapping?.targetAccountId;
  if (!targetAccountId || !state.accounts.some((a) => a.id === targetAccountId && !a.archived)) {
    throw new Error('Выберите действующий счёт для импорта операций');
  }

  const defaultExpenseCat = state.categories.find((c) => c.id === 'cat_exp_other' && !c.archived)?.id
    || state.categories.find((c) => c.type === 'expense' && !c.archived)?.id;
  const defaultIncomeCat = state.categories.find((c) => c.id === 'cat_inc_other' && !c.archived)?.id
    || state.categories.find((c) => c.type === 'income' && !c.archived)?.id;

  const catLookup = new Map();
  for (const cat of state.categories) {
    if (cat.archived) continue;
    catLookup.set(`${cat.type}:${cat.name.trim().toLowerCase()}`, cat.id);
  }

  const matchDuplicate = createCSVDuplicateMatcher(state.transactions, mapping.deduplicateWithinFile !== false);
  const currency = state.settings.currencyCode;

  let headerCurrencyError = null;
  try {
    for (const col of mapping.amountCol >= 0 ? [mapping.amountCol] : [mapping.debitCol, mapping.creditCol]) {
      const header = mapping.headers?.[col] || '';
      for (const label of currencyLabels(header)) {
        checkCurrency(label, currency);
      }
    }
  } catch (err) {
    headerCurrencyError = err.message;
  }

  const items = [];
  let validCount = 0;
  let errorCount = 0;
  let duplicateCount = 0;

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    const rowIndex = idx + 1;

    try {
      const rawDate = mapping.dateCol >= 0 ? row[mapping.dateCol] : '';
      const parsedDate = parseFlexibleCSVDate(rawDate);
      if (!parsedDate) {
        throw new Error(`Некорректная дата: «${String(rawDate || '').trim()}»`);
      }

      if (headerCurrencyError) {
        throw new Error(headerCurrencyError);
      }
      const currencyCell = mapping.currencyCol >= 0 ? String(row[mapping.currencyCol] ?? '').trim() : '';
      if (currencyCell) checkCurrency(currencyCell, currency);
      if (mapping.timeCol >= 0 && mapping.timeCol !== mapping.dateCol && row[mapping.timeCol]) {
        const time = String(row[mapping.timeCol]).trim();
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Некорректное время');
        parsedDate.time = time;
      }
      let txType;
      let amountTyiyn;
      const rawType = mapping.typeCol >= 0 ? String(row[mapping.typeCol] || '').trim() : '';
      const typeHint = resolveTypeHint(rawType);
      if (rawType && !typeHint) throw new Error('Неизвестный тип операции');

      if (Number.isInteger(mapping.amountCol) && mapping.amountCol >= 0) {
        const { amount, explicitPlus } = readBankAmount(row[mapping.amountCol], currency, false);
        const signType = amount < 0 ? 'expense' : explicitPlus ? 'income' : null;
        if (typeHint && signType && typeHint !== signType) throw new Error('Тип противоречит знаку суммы');
        txType = typeHint || signType || mapping.defaultType;
        if (txType !== 'income' && txType !== 'expense') {
          throw new Error('Для суммы без знака укажите тип операции или выберите колонку дебета или кредита');
        }
        amountTyiyn = Math.abs(amount);
      } else {
        const hasDebit = mapping.debitCol >= 0;
        const hasCredit = mapping.creditCol >= 0;
        if (!hasDebit && !hasCredit) {
          throw new Error('Не выбрана колонка суммы или расхода/прихода');
        }
        const debitCell = hasDebit ? row[mapping.debitCol] : '';
        const creditCell = hasCredit ? row[mapping.creditCol] : '';
        const hasDebitValue = typeof debitCell === 'number' || String(debitCell ?? '').trim() !== '';
        const hasCreditValue = typeof creditCell === 'number' || String(creditCell ?? '').trim() !== '';
        const debitSigned = hasDebitValue ? readBankAmount(debitCell, currency, true).amount : 0;
        const creditSigned = hasCreditValue ? readBankAmount(creditCell, currency, true).amount : 0;
        if (creditSigned < 0) {
          throw new Error('Отрицательное значение в колонке кредита (возможно сторно/возврат) — проверьте строку вручную');
        }
        const debitVal = Math.abs(debitSigned);
        const creditVal = creditSigned;

        if (debitVal > 0 && creditVal === 0) {
          txType = 'expense';
          amountTyiyn = debitVal;
        } else if (creditVal > 0 && debitVal === 0) {
          txType = 'income';
          amountTyiyn = creditVal;
        } else {
          throw new Error('Не удалось определить сумму расхода или поступления');
        }
      }

      const comment = mapping.commentCol >= 0 ? String(row[mapping.commentCol] || '').trim() : '';
      const rawCategory = mapping.categoryCol >= 0 ? String(row[mapping.categoryCol] || '').trim() : '';
      let categoryId = rawCategory ? catLookup.get(`${txType}:${rawCategory.toLowerCase()}`) : null;
      if (!categoryId) {
        categoryId = txType === 'income' ? defaultIncomeCat : defaultExpenseCat;
      }

      if (typeHint && txType !== typeHint) throw new Error('Тип противоречит направлению операции');
      const txDraft = {
        type: txType,
        amount: amountTyiyn,
        accountId: targetAccountId,
        categoryId,
        date: parsedDate.date,
        time: parsedDate.time,
        comment,
      };
      const duplicateSource = matchDuplicate(txDraft);
      const isDuplicate = duplicateSource !== null;
      if (isDuplicate) duplicateCount += 1;
      validCount += 1;

      items.push({
        rowIndex,
        valid: true,
        error: null,
        isDuplicate,
        duplicateSource,
        txDraft,
      });
    } catch (err) {
      errorCount += 1;
      items.push({
        rowIndex,
        valid: false,
        error: err.message || 'Ошибка разбора строки',
        isDuplicate: false,
        duplicateSource: null,
        txDraft: null,
      });
    }
  }

  return {
    items,
    validCount,
    errorCount,
    duplicateCount,
  };
}

export function applyBankCSVImport(state, previewItems, { skipDuplicates = true, deduplicateWithinFile = true } = {}) {
  const matchDuplicate = skipDuplicates ? createCSVDuplicateMatcher(state.transactions, deduplicateWithinFile) : null;
  const draftsToCreate = [];
  let skippedDuplicates = 0;
  let skippedErrors = 0;

  for (const item of previewItems) {
    if (!item.valid || !item.txDraft) {
      skippedErrors += 1;
      continue;
    }
    if (matchDuplicate?.(item.txDraft)) {
      skippedDuplicates += 1;
      continue;
    }
    draftsToCreate.push(item.txDraft);
  }

  const batch = createTransactionsBatch(state, draftsToCreate);

  return {
    state: batch.state,
    importedCount: batch.transactions.length,
    skippedDuplicates,
    skippedErrors,
  };
}

// MBank uses the same date/money validation and transaction creation as CSV.
// Its "Операция" column is a description, not the income/expense direction.
export function previewMBankImport(statement, targetAccountId, state) {
  const { columns, balances, currency, headers, operations } = statement;
  const currencyCode = state.settings.currencyCode;
  const labels = new Set(statement.currencies || []);
  if (currency) labels.add(currency);
  for (const value of [headers[columns.debitCol], headers[columns.creditCol], ...Object.values(balances)]) {
    for (const label of currencyLabels(value)) labels.add(label);
  }
  for (const label of labels) checkCurrency(label, currencyCode);
  let requiresCurrencyConfirmation = false;
  const rows = operations.map(({ cells }) => {
    const [party, operation] = [cells[columns.partyCol], cells[columns.operationCol]]
      .map((value) => String(value ?? '').trim());
    const comment = party && operation && party !== operation ? `${party} · ${operation}` : party || operation;
    const rowCurrency = String(cells[columns.currencyCol] ?? '').trim();
    if (rowCurrency) checkCurrency(rowCurrency, currencyCode);
    const amounts = [cells[columns.debitCol], cells[columns.creditCol]];
    const amountLabels = amounts.flatMap(currencyLabels);
    for (const label of amountLabels) checkCurrency(label, currencyCode);
    if (!labels.size && !rowCurrency && !amountLabels.length) requiresCurrencyConfirmation = true;
    return [
      cells[columns.dateCol],
      cells[columns.debitCol], cells[columns.creditCol], comment, cells[columns.currencyCol],
    ];
  });
  const preview = previewBankCSVImport(rows, {
    targetAccountId, dateCol: 0, debitCol: 1, creditCol: 2, commentCol: 3, currencyCol: 4,
    headers: ['', headers[columns.debitCol], headers[columns.creditCol]],
  }, state);
  const items = preview.items.map((item, i) => {
    const { cells, rowIndex } = operations[i];
    const rawId = cells[columns.idCol];
    // Numeric IDs with lost Excel precision must never confirm a match.
    const ref = typeof rawId === 'number' && (!Number.isSafeInteger(rawId) || Math.abs(rawId) >= 1e15)
      ? '' : String(rawId ?? '').trim();
    const id = ref.length <= 128 && !/^[-–—0]$/u.test(ref) ? ref : '';
    const kind = classifyOperation(cells[columns.operationCol]);
    if (item.valid) item.txDraft.mbank = { id, kind, currency: currencyCode };
    return {
      ...item, rowIndex, statementDate: cells[columns.dateCol], statementComment: rows[i][3],
      isDuplicate: false, duplicateSource: null, duplicateMatch: null, fileMatch: null,
    };
  });
  annotateMBankDuplicates(items, state, targetAccountId);

  const totals = { income: 0n, expense: 0n, refunds: 0n, refundCount: 0 };
  for (const item of items) {
    if (!item.valid) continue;
    const tx = item.txDraft;
    totals[tx.type] += BigInt(tx.amount);
    if (isRefund(tx)) {
      totals.refunds += BigInt(tx.amount);
      totals.refundCount += 1;
    }
  }
  const account = state.accounts.find((a) => a.id === targetAccountId);
  const accountBalance = BigInt(computeAccountMetrics(account, state.transactions).currentBalance);
  const period = {
    start: parseFlexibleCSVDate(statement.period?.start)?.date ?? null,
    end: parseFlexibleCSVDate(statement.period?.end)?.date ?? null,
  };
  const reconciliation = reconcileMBank(balances, totals, preview.errorCount, currencyCode);
  return {
    ...preview, currencyCode, requiresCurrencyConfirmation, items, period, accountBalance,
    duplicateCount: items.filter((item) => item.isDuplicate).length,
    possibleGroups: items.filter((item) => item.fileMatch?.kind === 'possible' && item.fileMatch.first === item.rowIndex).length,
    possibleExisting: items.filter((item) => item.duplicateMatch?.kind === 'possible').length,
    reconciliation,
  };
}

function reconcileMBank(balances, totals, errorCount, currency) {
  const invalidFields = [];
  const read = (key) => {
    const value = balances[key];
    if (value == null || value === '') return null;
    try {
      const amount = BigInt(readBankAmount(value, currency, true).amount);
      if (key === 'credits' && amount < 0n) throw new Error('Отрицательное зачисление');
      return key === 'debits' && amount < 0n ? -amount : amount;
    } catch {
      invalidFields.push(key);
      return null;
    }
  };
  const opening = read('opening');
  const closing = read('closing');
  const current = read('current');
  const credits = read('credits');
  const debits = read('debits');
  const diff = (a, b) => a === null || b === null ? null : a - b;
  const calculated = opening === null ? null : opening + totals.income - totals.expense;
  const declared = opening === null || credits === null || debits === null ? null : opening + credits - debits;
  const checks = {
    credits: diff(totals.income, credits),
    debits: diff(totals.expense, debits),
    declaredClosing: diff(declared, closing),
    calculatedClosing: diff(calculated, closing),
    closingCurrent: diff(closing, current),
    calculatedCurrent: diff(calculated, current),
  };
  const mismatch = Object.values(checks).some((n) => n !== null && n !== 0n);
  return {
    opening, closing, current, credits, debits, calculated, declared, totals, checks, invalidFields,
    difference: checks.calculatedClosing,
    status: invalidFields.length ? 'invalid' : errorCount ? 'incomplete' : mismatch ? 'mismatch'
      : checks.calculatedClosing === null ? 'missing' : 'matched',
  };
}

export function applyMBankImport(state, preview, decisions = new Map(), { confirmedCurrency } = {}) {
  if (preview.currencyCode !== state.settings.currencyCode ||
      (preview.requiresCurrencyConfirmation && confirmedCurrency !== preview.currencyCode)) {
    throw new Error('Проверьте валюту выписки перед импортом');
  }
  if (preview.items.some((item) => !item.valid)) {
    throw new Error('Исправьте ошибки строк в выписке перед импортом');
  }
  const selected = [];
  let skippedDuplicates = 0;
  let skippedExcluded = 0;
  for (const item of preview.items) {
    const decision = decisions.get(item.rowIndex);
    if (!isSelected(item, decisions)) {
      if (item.isDuplicate) skippedDuplicates += 1;
      else skippedExcluded += 1;
      continue;
    }
    selected.push({
      ...item,
      txDraft: { ...item.txDraft, categoryId: decision?.categoryId ?? item.txDraft.categoryId },
    });
  }
  // An explicit selection can include a same-minute same-amount payment,
  // so don't apply CSV's set-based duplicate suppression a second time.
  const result = applyBankCSVImport(state, selected, { skipDuplicates: false });
  const check = validateState(result.state);
  if (!check.valid) throw new Error(check.errors[0]);
  return { ...result, skippedDuplicates, skippedExcluded };
}
