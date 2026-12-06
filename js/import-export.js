// CSV export (UTF-8 BOM + formula injection protection), JSON backup/preview/restore,
// and universal bank statement CSV parser & column-mapping importer.

import {
  assertSafeInteger,
  isValidLocalDate,
  parseAmountToTyiyn,
} from './finance.js';
import {
  SCHEMA_VERSION,
  migrateState,
  validateState,
} from './storage.js';
import { createTransaction, sortTransactionsNewestFirst } from './transactions.js';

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

export function createBackupPayload(state, nowISO = new Date().toISOString()) {
  const check = validateState(state);
  if (!check.valid) {
    throw new Error(`Невозможно создать резервную копию: ${check.errors[0]}`);
  }
  return {
    app: 'Personal Finance',
    schemaVersion: SCHEMA_VERSION,
    createdAt: nowISO,
    data: structuredClone(state),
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
    if (wrapped && (parsed.app !== 'Personal Finance' ||
        parsed.schemaVersion !== (candidateData?.schemaVersion ?? 1))) {
      throw new Error('Неверный формат или версия резервной копии');
    }
    if (!Array.isArray(candidateData?.accounts) || !Array.isArray(candidateData.transactions)) {
      throw new Error('В копии отсутствуют списки счетов или операций');
    }
    if (candidateData.schemaVersion == null && !('settings' in candidateData && 'categories' in candidateData)) {
      throw new Error('Не удалось распознать старый формат резервной копии');
    }
    if (candidateData.schemaVersion === SCHEMA_VERSION) {
      const original = validateState(candidateData);
      if (!original.valid) throw new Error(original.errors[0]);
    } else {
      for (const field of ['categories', 'goals', 'recurring']) {
        if (field in candidateData && !Array.isArray(candidateData[field])) {
          throw new Error(`Некорректный раздел: ${field}`);
        }
      }
      for (const field of ['settings', 'budgets']) {
        if (field in candidateData && (!candidateData[field] ||
            typeof candidateData[field] !== 'object' || Array.isArray(candidateData[field]))) {
          throw new Error(`Некорректный раздел: ${field}`);
        }
      }
      for (const goal of candidateData.goals || []) {
        if (goal && 'manualContributions' in goal && !Array.isArray(goal.manualContributions)) {
          throw new Error('Некорректная история пополнений');
        }
      }
      for (const budget of Object.values(candidateData.budgets || {})) {
        if (!budget || typeof budget !== 'object' || Array.isArray(budget) ||
            ('categoryLimits' in budget && (!budget.categoryLimits ||
              typeof budget.categoryLimits !== 'object' || Array.isArray(budget.categoryLimits)))) {
          throw new Error('Некорректный бюджет');
        }
      }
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
        schemaVersion: migrated.schemaVersion,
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

function splitCSVRecords(text, delimiter) {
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
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function detectCSVDelimiter(text) {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);

  const candidates = [';', ',', '\t'];
  let bestDelimiter = ';';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => splitCSVRecords(line, delim)[0]?.length || 1);
    const maxCols = Math.max(...counts, 1);
    if (maxCols <= 1) continue;
    const minCols = Math.min(...counts);
    const consistencyBonus = minCols === maxCols ? 10 : 0;
    const score = maxCols + consistencyBonus;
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

  let datePart = '';
  let timePart = '';

  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?)?/.exec(str);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    datePart = `${y}-${m}-${d}`;
    if (isoMatch[4] && isoMatch[5]) {
      timePart = `${isoMatch[4].padStart(2, '0')}:${isoMatch[5]}`;
    }
  } else {
    const dmyMatch = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?)?/.exec(str);
    if (dmyMatch) {
      const d = dmyMatch[1].padStart(2, '0');
      const m = dmyMatch[2].padStart(2, '0');
      const y = dmyMatch[3];
      datePart = `${y}-${m}-${d}`;
      if (dmyMatch[4] && dmyMatch[5]) {
        timePart = `${dmyMatch[4].padStart(2, '0')}:${dmyMatch[5]}`;
      }
    }
  }

  if (!datePart || !isValidLocalDate(datePart)) {
    return null;
  }
  if (timePart && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timePart)) {
    timePart = '';
  }
  return { date: datePart, time: timePart };
}

export function guessCSVColumnMapping(headers) {
  const lower = headers.map((h) => h.toLowerCase());
  const findCol = (patterns) => lower.findIndex((h) => patterns.some((p) => h.includes(p)));

  return {
    dateCol: Math.max(0, findCol(['дата', 'date'])),
    timeCol: findCol(['время', 'time']),
    currencyCol: findCol(['валюта', 'currency']),
    amountCol: findCol(['сумма', 'amount', 'итого', 'sum']),
    debitCol: findCol(['расход', 'списание', 'debit']),
    creditCol: findCol(['приход', 'поступление', 'доход', 'credit']),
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
  ['сом', 'KGS'], ['₽', 'RUB'], ['$', 'USD'], ['€', 'EUR'],
]);

function checkCurrency(label, currency) {
  const code = currencyCodes.get(label.toLowerCase()) || label.toUpperCase();
  if (code !== currency) throw new Error(`Валюта ${label} отличается от ${currency}`);
}

function readBankAmount(raw, currency, allowZero) {
  let text = String(raw ?? '').trim();
  const label = text.match(/^[a-zа-яё₽$€]+|[a-zа-яё₽$€]+$/iu);
  if (label) {
    checkCurrency(label[0], currency);
    text = text.replace(label[0], '').trim();
  }
  return { amount: parseAmountToTyiyn(text, { allowZero, allowNegative: true }), explicitPlus: text.startsWith('+') };
}

function duplicateKey(tx) {
  return JSON.stringify([tx.accountId, tx.type, tx.date, tx.time || '', tx.amount,
    (tx.comment || '').trim().toLowerCase()]);
}

export function previewBankCSVImport(rows, mapping, state) {
  const targetAccountId = mapping?.targetAccountId;
  if (!targetAccountId || !state.accounts.some((a) => a.id === targetAccountId && !a.archived)) {
    throw new Error('Выберите действующий счёт для импорта операций');
  }

  const defaultExpenseCat = state.categories.find((c) => c.id === 'cat_exp_other')?.id
    || state.categories.find((c) => c.type === 'expense' && !c.archived)?.id;
  const defaultIncomeCat = state.categories.find((c) => c.id === 'cat_inc_other')?.id
    || state.categories.find((c) => c.type === 'income' && !c.archived)?.id;

  const catLookup = new Map();
  for (const cat of state.categories) {
    if (cat.archived) continue;
    catLookup.set(`${cat.type}:${cat.name.trim().toLowerCase()}`, cat.id);
  }

  const seen = new Set(state.transactions.map(duplicateKey));
  const currency = state.settings.currencyCode;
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

      for (const col of mapping.amountCol >= 0 ? [mapping.amountCol] : [mapping.debitCol, mapping.creditCol]) {
        const header = mapping.headers?.[col] || '';
        for (const label of header.match(/\b(?:KGS|USD|EUR|RUB|GBP|KZT|CNY)\b|[€₽$]|сом/giu) || []) {
          checkCurrency(label, currency);
        }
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
        txType = typeHint || signType || mapping.defaultType || 'income';
        amountTyiyn = Math.abs(amount);
      } else {
        const hasDebit = mapping.debitCol >= 0;
        const hasCredit = mapping.creditCol >= 0;
        if (!hasDebit && !hasCredit) {
          throw new Error('Не выбрана колонка суммы или расхода/прихода');
        }
        const debitRaw = hasDebit ? String(row[mapping.debitCol] || '').trim() : '';
        const creditRaw = hasCredit ? String(row[mapping.creditCol] || '').trim() : '';
        const debitVal = debitRaw ? Math.abs(readBankAmount(debitRaw, currency, true).amount) : 0;
        const creditVal = creditRaw ? Math.abs(readBankAmount(creditRaw, currency, true).amount) : 0;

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
      const key = duplicateKey({ accountId: targetAccountId, type: txType, ...parsedDate, amount: amountTyiyn, comment });
      const isDuplicate = seen.has(key);
      seen.add(key);

      if (isDuplicate) duplicateCount += 1;
      validCount += 1;

      items.push({
        rowIndex,
        valid: true,
        error: null,
        isDuplicate,
        txDraft: {
          type: txType,
          amount: amountTyiyn,
          accountId: targetAccountId,
          categoryId,
          date: parsedDate.date,
          time: parsedDate.time,
          comment,
        },
      });
    } catch (err) {
      errorCount += 1;
      items.push({
        rowIndex,
        valid: false,
        error: err.message || 'Ошибка разбора строки',
        isDuplicate: false,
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

export function applyBankCSVImport(state, previewItems, { skipDuplicates = true } = {}) {
  const seen = new Set(state.transactions.map(duplicateKey));
  let nextState = state;
  let importedCount = 0;
  let skippedDuplicates = 0;
  let skippedErrors = 0;

  for (const item of previewItems) {
    if (!item.valid || !item.txDraft) {
      skippedErrors += 1;
      continue;
    }
    const key = duplicateKey(item.txDraft);
    if (skipDuplicates && seen.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    const res = createTransaction(nextState, item.txDraft);
    seen.add(key);
    nextState = res.state;
    importedCount += 1;
  }

  return {
    state: nextState,
    importedCount,
    skippedDuplicates,
    skippedErrors,
  };
}
