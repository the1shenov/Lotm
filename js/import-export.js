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

  const candidateData = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  const createdAt = typeof parsed.createdAt === 'string' ? parsed.createdAt : '';

  try {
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
    dateCol: Math.max(0, findCol(['дата', 'date', 'время', 'time'])),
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
  if (['доход', 'приход', 'поступление', 'зачисление', 'income', 'credit', '+'].some((w) => t.includes(w))) {
    return 'income';
  }
  if (['расход', 'списание', 'оплата', 'покупка', 'expense', 'debit', '-'].some((w) => t.includes(w))) {
    return 'expense';
  }
  return null;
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

      let txType = mapping.defaultType === 'income' ? 'income' : 'expense';
      let amountTyiyn = 0;

      const typeHint = mapping.typeCol >= 0 ? resolveTypeHint(row[mapping.typeCol]) : null;

      if (mapping.amountCol >= 0 && mapping.amountCol !== null && mapping.amountCol !== undefined) {
        const rawAmt = String(row[mapping.amountCol] ?? '').trim();
        // Strip currency labels like KGS / сом / RUB while keeping digits, sign, comma, dot
        const cleanedAmt = rawAmt.replace(/(?:KGS|сом|RUB|USD|EUR|₽|\$|€)/gi, '').trim();
        const signed = parseAmountToTyiyn(cleanedAmt, { allowZero: false, allowNegative: true });
        if (signed < 0) {
          txType = 'expense';
          amountTyiyn = -signed;
        } else {
          amountTyiyn = signed;
          if (typeHint) {
            txType = typeHint;
          } else if (cleanedAmt.startsWith('+')) {
            txType = 'income';
          }
        }
      } else {
        const hasDebit = mapping.debitCol >= 0;
        const hasCredit = mapping.creditCol >= 0;
        if (!hasDebit && !hasCredit) {
          throw new Error('Не выбрана колонка суммы или расхода/прихода');
        }
        const debitRaw = hasDebit ? String(row[mapping.debitCol] || '').trim() : '';
        const creditRaw = hasCredit ? String(row[mapping.creditCol] || '').trim() : '';
        const debitVal = debitRaw ? Math.abs(parseAmountToTyiyn(debitRaw, { allowZero: true, allowNegative: true })) : 0;
        const creditVal = creditRaw ? Math.abs(parseAmountToTyiyn(creditRaw, { allowZero: true, allowNegative: true })) : 0;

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

      const normalizedComment = comment.toLowerCase();
      const isDuplicate = state.transactions.some((existing) => (
        existing.type === txType &&
        existing.date === parsedDate.date &&
        existing.amount === amountTyiyn &&
        existing.accountId === targetAccountId &&
        (!normalizedComment || existing.comment.trim().toLowerCase() === normalizedComment)
      ));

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
  let nextState = state;
  let importedCount = 0;
  let skippedDuplicates = 0;
  let skippedErrors = 0;

  for (const item of previewItems) {
    if (!item.valid || !item.txDraft) {
      skippedErrors += 1;
      continue;
    }
    if (skipDuplicates && item.isDuplicate) {
      skippedDuplicates += 1;
      continue;
    }
    const res = createTransaction(nextState, item.txDraft);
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
