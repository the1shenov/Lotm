// Transactions & categories domain logic: CRUD, MRU recent categories,
// undo buffer, search/filtering, and local day grouping.

import {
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

export function createTransaction(state, input) {
  const type = input?.type;
  if (!['expense', 'income', 'transfer'].includes(type)) {
    throw new Error('Некорректный тип операции');
  }

  const amount = parsePositiveAmount(input?.amount);
  const accountId = String(input?.accountId || '');
  const account = state.accounts.find((a) => a.id === accountId && !a.archived);
  if (!account) {
    throw new Error('Выберите действующий счёт');
  }

  let toAccountId = null;
  let categoryId = null;

  if (type === 'transfer') {
    toAccountId = String(input?.toAccountId || '');
    const targetAcc = state.accounts.find((a) => a.id === toAccountId && !a.archived);
    if (!targetAcc) {
      throw new Error('Выберите счёт зачисления');
    }
    if (toAccountId === accountId) {
      throw new Error('Счёт списания и счёт зачисления должны отличаться');
    }
  } else {
    categoryId = String(input?.categoryId || '');
    const cat = state.categories.find((c) => c.id === categoryId && !c.archived);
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

  if (goalId && !state.goals.some((g) => g.id === goalId)) {
    throw new Error('Указанная цель не найдена');
  }
  if (recurringId && !state.recurring.some((r) => r.id === recurringId)) {
    throw new Error('Указанный регулярный платёж не найден');
  }

  const nowTs = Date.now();
  const tx = {
    id: generateId('tx'),
    type,
    amount,
    accountId,
    toAccountId,
    categoryId,
    date,
    time,
    comment,
    goalId,
    recurringId,
    createdAt: nowTs,
    updatedAt: nowTs,
  };

  const recentCategoryIds = type === 'transfer'
    ? state.settings.recentCategoryIds
    : recordRecentCategory(state.settings.recentCategoryIds, categoryId);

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

  const updated = {
    ...existing,
    type,
    amount,
    accountId,
    toAccountId,
    categoryId,
    date,
    time,
    comment,
    updatedAt: Date.now(),
  };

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

export function deleteTransactionWithUndo(state, txId, undoBuffer) {
  const idx = state.transactions.findIndex((t) => t.id === txId);
  if (idx === -1) {
    throw new Error('Операция для удаления не найдена');
  }
  const removed = state.transactions[idx];
  const transactions = state.transactions.filter((t) => t.id !== txId);

  if (undoBuffer) {
    undoBuffer.stack.push({ tx: { ...removed }, index: idx, deletedAt: Date.now() });
    if (undoBuffer.stack.length > undoBuffer.maxItems) {
      undoBuffer.stack.shift();
    }
  }

  return {
    state: { ...state, transactions },
    removed,
  };
}

export function undoLastDelete(state, undoBuffer) {
  if (!undoBuffer || undoBuffer.stack.length === 0) {
    throw new Error('Нет удалённых операций для восстановления');
  }
  const snapshot = undoBuffer.stack.pop();
  const tx = snapshot.tx;

  if (!state.accounts.some((a) => a.id === tx.accountId)) {
    throw new Error('Невозможно восстановить операцию: исходный счёт был удалён');
  }
  if (tx.type === 'transfer' && !state.accounts.some((a) => a.id === tx.toAccountId)) {
    throw new Error('Невозможно восстановить перевод: счёт получателя был удалён');
  }
  if (tx.type !== 'transfer' && !state.categories.some((c) => c.id === tx.categoryId)) {
    throw new Error('Невозможно восстановить операцию: категория была удалена');
  }

  if (state.transactions.some((t) => t.id === tx.id)) {
    return { state, restored: tx };
  }

  const transactions = state.transactions.slice();
  const insertIdx = Math.min(Math.max(0, snapshot.index), transactions.length);
  transactions.splice(insertIdx, 0, tx);

  return {
    state: { ...state, transactions },
    restored: tx,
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
    if (type !== 'all' && tx.type !== type) return false;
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
