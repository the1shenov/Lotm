// Transactions & categories domain logic: CRUD, MRU recent categories,
// undo buffer, search/filtering, and local day grouping.

import { isRefund } from './mbank-review.js';
import {
  MAX_AMOUNT_TYIYN,
  assertSafeInteger,
  formatHumanDateRU,
  isValidLocalDate,
  parseAmountToTyiyn,
  safeAdd,
  safeSub,
} from './finance.js';

function generateId(prefix) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parsePositiveAmount(amount) {
  if (typeof amount === 'number') {
    assertSafeInteger(amount, 'Сумма операции');
    if (amount <= 0) {
      throw new Error('Сумма операции должна быть больше нуля');
    }
    if (amount > MAX_AMOUNT_TYIYN) {
      throw new Error('Сумма операции превышает максимально допустимый диапазон');
    }
    return amount;
  }
  return parseAmountToTyiyn(amount, { allowZero: false, allowNegative: false });
}

function validateTimeString(time) {
  if (!time) return '';
  const trimmed = String(time).trim();
  if (!trimmed) return '';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
    throw new Error('Укажите корректное время в формате ЧЧ:ММ');
  }
  return trimmed;
}

function recordRecentCategory(recentIds, categoryId) {
  if (!categoryId) return recentIds;
  const filtered = recentIds.filter((id) => id !== categoryId);
  return [categoryId, ...filtered].slice(0, 6);
}

function buildValidatedTransaction(state, input, activeAccounts, activeCategories, goalIds, recurringIds) {
  const type = input?.type;
  if (!['expense', 'income', 'transfer'].includes(type)) {
    throw new Error('Некорректный тип операции');
  }

  const amount = parsePositiveAmount(input?.amount);
  const accountId = String(input?.accountId || '');
  if (!activeAccounts.has(accountId)) {
    throw new Error('Выберите действующий счёт');
  }

  let toAccountId = null;
  let categoryId = null;

  if (type === 'transfer') {
    toAccountId = String(input?.toAccountId || '');
    if (!activeAccounts.has(toAccountId)) {
      throw new Error('Выберите счёт зачисления');
    }
    if (toAccountId === accountId) {
      throw new Error('Счёт списания и счёт зачисления должны отличаться');
    }
  } else {
    categoryId = String(input?.categoryId || '');
    const cat = activeCategories.get(categoryId);
    if (!cat) {
      throw new Error('Выберите категорию');
    }
    if (cat.type !== type) {
      throw new Error('Выбранная категория не соответствует типу операции');
    }
  }

  const date = String(input?.date || '');
  if (!isValidLocalDate(date)) {
    throw new Error('Укажите корректную дату операции');
  }
  const time = validateTimeString(input?.time || '');
  const comment = String(input?.comment || '').trim();
  const goalId = input?.goalId ? String(input.goalId) : null;
  const recurringId = input?.recurringId ? String(input.recurringId) : null;

  if (goalId && !goalIds.has(goalId)) {
    throw new Error('Указанная цель не найдена');
  }
  if (recurringId && !recurringIds.has(recurringId)) {
    throw new Error('Указанный регулярный платёж не найден');
  }

  const nowTs = Date.now();
  return {
    id: generateId('tx'),
    type,
    amount,
    accountId,
    toAccountId,
    categoryId,
    date,
    time,
    comment,
    ...(input.mbank ? { mbank: { ...input.mbank } } : {}),
    goalId,
    recurringId,
    createdAt: nowTs,
    updatedAt: nowTs,
  };
}

export function createTransaction(state, input) {
  const activeAccounts = new Set(state.accounts.filter((a) => !a.archived).map((a) => a.id));
  const activeCategories = new Map(state.categories.filter((c) => !c.archived).map((c) => [c.id, c]));
  const goalIds = new Set(state.goals.map((g) => g.id));
  const recurringIds = new Set(state.recurring.map((r) => r.id));

  const tx = buildValidatedTransaction(state, input, activeAccounts, activeCategories, goalIds, recurringIds);

  const recentCategoryIds = tx.type === 'transfer'
    ? state.settings.recentCategoryIds
    : recordRecentCategory(state.settings.recentCategoryIds, tx.categoryId);

  const nextState = {
    ...state,
    settings: {
      ...state.settings,
      recentCategoryIds,
    },
    transactions: [tx, ...state.transactions],
  };
  return { state: nextState, transaction: tx };
}

export function createTransactionsBatch(state, inputs) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    return { state, transactions: [] };
  }
  const activeAccounts = new Set(state.accounts.filter((a) => !a.archived).map((a) => a.id));
  const activeCategories = new Map(state.categories.filter((c) => !c.archived).map((c) => [c.id, c]));
  const goalIds = new Set(state.goals.map((g) => g.id));
  const recurringIds = new Set(state.recurring.map((r) => r.id));

  const created = [];
  let recentCategoryIds = state.settings.recentCategoryIds;
  for (const input of inputs) {
    const tx = buildValidatedTransaction(state, input, activeAccounts, activeCategories, goalIds, recurringIds);
    created.push(tx);
    if (tx.type !== 'transfer') {
      recentCategoryIds = recordRecentCategory(recentCategoryIds, tx.categoryId);
    }
  }

  // Match sequential createTransaction prepend order: last created item ends up at index 0.
  const prepended = created.slice().reverse();
  const nextState = {
    ...state,
    settings: {
      ...state.settings,
      recentCategoryIds,
    },
    transactions: [...prepended, ...state.transactions],
  };
  return { state: nextState, transactions: created };
}

export function updateTransaction(state, txId, patch = {}) {
  const idx = state.transactions.findIndex((t) => t.id === txId);
  if (idx === -1) {
    throw new Error('Операция не найдена');
  }
  const existing = state.transactions[idx];

  const type = patch.type !== undefined ? patch.type : existing.type;
  if (!['expense', 'income', 'transfer'].includes(type)) {
    throw new Error('Некорректный тип операции');
  }

  const amount = patch.amount !== undefined ? parsePositiveAmount(patch.amount) : existing.amount;
  const accountId = patch.accountId !== undefined ? String(patch.accountId) : existing.accountId;
  if (!state.accounts.some((a) => a.id === accountId)) {
    throw new Error('Выбранный счёт не найден');
  }

  let toAccountId = patch.toAccountId !== undefined ? (patch.toAccountId ? String(patch.toAccountId) : null) : existing.toAccountId;
  let categoryId = patch.categoryId !== undefined ? (patch.categoryId ? String(patch.categoryId) : null) : existing.categoryId;

  if (type === 'transfer') {
    categoryId = null;
    if (!toAccountId || !state.accounts.some((a) => a.id === toAccountId)) {
      throw new Error('Выберите счёт зачисления');
    }
    if (toAccountId === accountId) {
      throw new Error('Счёт списания и счёт зачисления должны отличаться');
    }
  } else {
    toAccountId = null;
    const cat = state.categories.find((c) => c.id === categoryId);
    if (!cat || cat.type !== type) {
      throw new Error('Выберите категорию, соответствующую типу операции');
    }
  }

  const date = patch.date !== undefined ? String(patch.date) : existing.date;
  if (!isValidLocalDate(date)) {
    throw new Error('Укажите корректную дату операции');
  }
  const time = patch.time !== undefined ? validateTimeString(patch.time) : existing.time;
  const comment = patch.comment !== undefined ? String(patch.comment).trim() : existing.comment;

  let nextGoalId = existing.goalId ?? null;
  if (nextGoalId) {
    const linkedGoal = state.goals.find((g) => g.id === nextGoalId);
    const matchesGoalTransfer = type === 'transfer' && linkedGoal && linkedGoal.linkedAccountId &&
      (accountId === linkedGoal.linkedAccountId || toAccountId === linkedGoal.linkedAccountId);
    if (!matchesGoalTransfer) {
      nextGoalId = null;
    }
  }

  const updated = {
    ...existing,
    type,
    amount,
    accountId,
    toAccountId,
    categoryId,
    goalId: nextGoalId,
    date,
    time,
    comment,
    updatedAt: Date.now(),
  };

  if (type !== existing.type || accountId !== existing.accountId) delete updated.mbank;
  const transactions = state.transactions.slice();
  transactions[idx] = updated;

  const recentCategoryIds = type === 'transfer'
    ? state.settings.recentCategoryIds
    : recordRecentCategory(state.settings.recentCategoryIds, categoryId);

  return {
    state: {
      ...state,
      settings: { ...state.settings, recentCategoryIds },
      transactions,
    },
    transaction: updated,
  };
}

export function createUndoBuffer(maxItems = 10) {
  return {
    stack: [],
    maxItems,
  };
}

export function clearUndoBuffer(undoBuffer) {
  if (undoBuffer && Array.isArray(undoBuffer.stack)) {
    undoBuffer.stack.length = 0;
  }
}

export function deleteTransactionWithUndo(state, txId, undoBuffer) {
  const idx = state.transactions.findIndex((t) => t.id === txId);
  if (idx === -1) {
    throw new Error('Операция для удаления не найдена');
  }
  const removed = state.transactions[idx];
  const transactions = state.transactions.filter((t) => t.id !== txId);
  const snapshot = { tx: { ...removed }, index: idx, deletedAt: Date.now() };

  if (undoBuffer) {
    undoBuffer.stack.push(snapshot);
    if (undoBuffer.stack.length > undoBuffer.maxItems) {
      undoBuffer.stack.shift();
    }
  }

  return {
    state: { ...state, transactions },
    removed,
    snapshot,
  };
}

export function undoLastDelete(state, undoBuffer) {
  if (!undoBuffer || undoBuffer.stack.length === 0) {
    throw new Error('Нет удалённых операций для восстановления');
  }
  const snapshot = undoBuffer.stack[undoBuffer.stack.length - 1];
  const rawTx = snapshot.tx;

  if (!state.accounts.some((a) => a.id === rawTx.accountId)) {
    throw new Error('Невозможно восстановить операцию: исходный счёт был удалён');
  }
  if (rawTx.type === 'transfer' && !state.accounts.some((a) => a.id === rawTx.toAccountId)) {
    throw new Error('Невозможно восстановить перевод: счёт получателя был удалён');
  }
  if (rawTx.type !== 'transfer' && !state.categories.some((c) => c.id === rawTx.categoryId)) {
    throw new Error('Невозможно восстановить операцию: категория была удалена');
  }

  // Sanitize optional links so restoring after a goal/recurring deletion stays valid.
  let nextGoalId = rawTx.goalId ?? null;
  if (nextGoalId) {
    const linkedGoal = state.goals.find((g) => g.id === nextGoalId);
    const matchesGoalTransfer = rawTx.type === 'transfer' && linkedGoal && linkedGoal.linkedAccountId &&
      (rawTx.accountId === linkedGoal.linkedAccountId || rawTx.toAccountId === linkedGoal.linkedAccountId);
    if (!matchesGoalTransfer) {
      nextGoalId = null;
    }
  }
  const nextRecurringId = rawTx.recurringId && state.recurring.some((r) => r.id === rawTx.recurringId)
    ? rawTx.recurringId
    : null;
  const tx = {
    ...rawTx,
    goalId: nextGoalId,
    recurringId: nextRecurringId,
  };

  undoBuffer.stack.pop();

  if (state.transactions.some((t) => t.id === tx.id)) {
    return { state, restored: tx, snapshot };
  }

  const transactions = state.transactions.slice();
  const insertIdx = Math.min(Math.max(0, snapshot.index), transactions.length);
  transactions.splice(insertIdx, 0, tx);

  return {
    state: { ...state, transactions },
    restored: tx,
    snapshot,
  };
}

export function createCustomCategory(state, { name, type, icon = 'tag', color = '#A69BFF' } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Введите название категории');
  }
  if (type !== 'expense' && type !== 'income') {
    throw new Error('Выберите тип категории: расход или доход');
  }
  const duplicate = state.categories.find(
    (c) => !c.archived && c.type === type && c.name.toLowerCase() === cleanName.toLowerCase(),
  );
  if (duplicate) {
    throw new Error('Категория с таким названием уже существует');
  }

  const category = {
    id: generateId('cat_custom'),
    name: cleanName,
    type,
    icon: typeof icon === 'string' && icon ? icon : 'tag',
    color: typeof color === 'string' && color ? color : '#A69BFF',
    isCustom: true,
    archived: false,
  };

  return {
    state: {
      ...state,
      categories: [...state.categories, category],
    },
    category,
  };
}

export function updateCategory(state, categoryId, patch = {}) {
  const idx = state.categories.findIndex((c) => c.id === categoryId);
  if (idx === -1) {
    throw new Error('Категория не найдена');
  }
  const existing = state.categories[idx];
  const cleanName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!cleanName) {
    throw new Error('Название категории не может быть пустым');
  }

  const updated = {
    ...existing,
    name: cleanName,
    icon: typeof patch.icon === 'string' && patch.icon ? patch.icon : existing.icon,
    color: typeof patch.color === 'string' && patch.color ? patch.color : existing.color,
    archived: patch.archived !== undefined ? Boolean(patch.archived) : existing.archived,
  };

  const categories = state.categories.slice();
  categories[idx] = updated;
  return { state: { ...state, categories }, category: updated };
}

export function filterTransactions(transactions, categories, accounts, filters = {}) {
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const accMap = new Map(accounts.map((a) => [a.id, a]));

  const query = String(filters.query || '').trim().toLowerCase();
  const type = filters.type || 'all';
  const categoryId = filters.categoryId || 'all';
  const accountId = filters.accountId || 'all';
  const startDate = filters.startDate || '';
  const endDate = filters.endDate || '';
  const minAmount = typeof filters.minAmount === 'number' && Number.isSafeInteger(filters.minAmount) ? filters.minAmount : null;
  const maxAmount = typeof filters.maxAmount === 'number' && Number.isSafeInteger(filters.maxAmount) ? filters.maxAmount : null;

  return transactions.filter((tx) => {
    const reportingType = isRefund(tx) ? 'refund' : tx.type;
    if (type !== 'all' && reportingType !== type) return false;
    if (categoryId !== 'all' && tx.categoryId !== categoryId) return false;
    if (accountId !== 'all' && tx.accountId !== accountId && tx.toAccountId !== accountId) return false;
    if (startDate && tx.date < startDate) return false;
    if (endDate && tx.date > endDate) return false;
    if (minAmount !== null && tx.amount < minAmount) return false;
    if (maxAmount !== null && tx.amount > maxAmount) return false;

    if (query) {
      const catName = tx.categoryId ? (catMap.get(tx.categoryId)?.name || '') : 'перевод';
      const srcName = accMap.get(tx.accountId)?.name || '';
      const dstName = tx.toAccountId ? (accMap.get(tx.toAccountId)?.name || '') : '';
      const haystack = `${tx.comment} ${catName} ${srcName} ${dstName}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });
}

export function sortTransactionsNewestFirst(transactions) {
  return transactions.slice().sort((a, b) => {
    if (a.date !== b.date) return a.date > b.date ? -1 : 1;
    const ta = a.time || '';
    const tb = b.time || '';
    if (ta !== tb) return ta > tb ? -1 : 1;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

export function groupTransactionsByDay(transactions, todayYMD) {
  const sorted = sortTransactionsNewestFirst(transactions);
  const groups = [];
  let currentGroup = null;

  for (const tx of sorted) {
    if (!currentGroup || currentGroup.date !== tx.date) {
      currentGroup = {
        date: tx.date,
        title: formatHumanDateRU(tx.date, { todayYMD }),
        dailyNetFlow: 0,
        items: [],
      };
      groups.push(currentGroup);
    }
    currentGroup.items.push(tx);
    if (tx.type === 'income') {
      currentGroup.dailyNetFlow = safeAdd(currentGroup.dailyNetFlow, tx.amount);
    } else if (tx.type === 'expense') {
      currentGroup.dailyNetFlow = safeSub(currentGroup.dailyNetFlow, tx.amount);
    }
  }

  return groups;
}
