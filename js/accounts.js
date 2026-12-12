// Accounts & wallets domain logic: presets, metrics, net worth, archive & migration delete.

import { assertSafeInteger, parseAmountToTyiyn, safeAdd, safeSub, safeSum } from './finance.js';

export const ACCOUNT_TYPES = {
  mbank: { label: 'MBank', icon: 'smartphone', color: '#5DD6A0' },
  cash: { label: 'Наличные', icon: 'wallet', color: '#F5B942' },
  card: { label: 'Банковская карта', icon: 'card', color: '#60A5FA' },
  savings: { label: 'Накопительный счёт', icon: 'piggy', color: '#A69BFF' },
  custom: { label: 'Пользовательский счёт', icon: 'layers', color: '#F472B6' },
};

function generateId(prefix) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseInitialBalance(value) {
  if (typeof value === 'number') {
    assertSafeInteger(value, 'Начальный баланс');
    return value;
  }
  if (value === '' || value === null || value === undefined) {
    return 0;
  }
  return parseAmountToTyiyn(value, { allowZero: true, allowNegative: true });
}

export function createAccount(state, { name, type = 'custom', initialBalance = 0, color, icon } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Введите название счёта');
  }
  if (!Object.prototype.hasOwnProperty.call(ACCOUNT_TYPES, type)) {
    throw new Error('Неизвестный тип счёта');
  }
  const initBal = parseInitialBalance(initialBalance);
  const preset = ACCOUNT_TYPES[type];
  const account = {
    id: generateId('acc'),
    name: cleanName,
    type,
    initialBalance: initBal,
    color: typeof color === 'string' && color ? color : preset.color,
    icon: typeof icon === 'string' && icon ? icon : preset.icon,
    archived: false,
    createdAt: Date.now(),
  };

  const nextState = {
    ...state,
    accounts: [...state.accounts, account],
  };
  return { state: nextState, account };
}

export function updateAccount(state, accountId, patch = {}) {
  const idx = state.accounts.findIndex((a) => a.id === accountId);
  if (idx === -1) {
    throw new Error('Счёт не найден');
  }
  const existing = state.accounts[idx];

  const cleanName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!cleanName) {
    throw new Error('Название счёта не может быть пустым');
  }
  const nextType = patch.type !== undefined ? patch.type : existing.type;
  if (!Object.prototype.hasOwnProperty.call(ACCOUNT_TYPES, nextType)) {
    throw new Error('Неизвестный тип счёта');
  }
  const nextInitBal = patch.initialBalance !== undefined
    ? parseInitialBalance(patch.initialBalance)
    : existing.initialBalance;

  const updated = {
    ...existing,
    name: cleanName,
    type: nextType,
    initialBalance: nextInitBal,
    color: typeof patch.color === 'string' && patch.color ? patch.color : existing.color,
    icon: typeof patch.icon === 'string' && patch.icon ? patch.icon : existing.icon,
    archived: patch.archived !== undefined ? Boolean(patch.archived) : existing.archived,
  };

  const accounts = state.accounts.slice();
  accounts[idx] = updated;
  return { state: { ...state, accounts }, account: updated };
}

export function computeAccountMetrics(account, transactions) {
  assertSafeInteger(account.initialBalance, 'Начальный баланс счёта');
  let totalIncome = 0;
  let totalExpense = 0;
  let transfersIn = 0;
  let transfersOut = 0;
  const accountTransactions = [];

  for (const tx of transactions) {
    if (tx.accountId !== account.id && tx.toAccountId !== account.id) {
      continue;
    }
    accountTransactions.push(tx);
    if (tx.type === 'income' && tx.accountId === account.id) {
      totalIncome = safeAdd(totalIncome, tx.amount);
    } else if (tx.type === 'expense' && tx.accountId === account.id) {
      totalExpense = safeAdd(totalExpense, tx.amount);
    } else if (tx.type === 'transfer') {
      if (tx.accountId === account.id) {
        transfersOut = safeAdd(transfersOut, tx.amount);
      }
      if (tx.toAccountId === account.id) {
        transfersIn = safeAdd(transfersIn, tx.amount);
      }
    }
  }

  let currentBalance = account.initialBalance;
  currentBalance = safeAdd(currentBalance, totalIncome);
  currentBalance = safeSub(currentBalance, totalExpense);
  currentBalance = safeAdd(currentBalance, transfersIn);
  currentBalance = safeSub(currentBalance, transfersOut);

  return {
    accountId: account.id,
    initialBalance: account.initialBalance,
    totalIncome,
    totalExpense,
    transfersIn,
    transfersOut,
    currentBalance,
    txCount: accountTransactions.length,
    accountTransactions,
  };
}

export function computeTotalBalance(accounts, transactions, { includeArchived = false } = {}) {
  const balances = [];
  for (const acc of accounts) {
    if (!includeArchived && acc.archived) continue;
    balances.push(computeAccountMetrics(acc, transactions).currentBalance);
  }
  return safeSum(balances);
}

export function computeSavingsBalance(accounts, transactions) {
  const balances = [];
  for (const acc of accounts) {
    if (acc.archived || acc.type !== 'savings') continue;
    balances.push(computeAccountMetrics(acc, transactions).currentBalance);
  }
  return safeSum(balances);
}

export function getAccountDependencies(state, accountId) {
  const txCount = state.transactions.filter(
    (tx) => tx.accountId === accountId || tx.toAccountId === accountId,
  ).length;
  const goalCount = state.goals.filter((g) => g.linkedAccountId === accountId).length;
  const recurringCount = state.recurring.filter((r) => r.accountId === accountId).length;
  return {
    txCount,
    goalCount,
    recurringCount,
    hasDependencies: txCount > 0 || goalCount > 0 || recurringCount > 0,
  };
}

export function deleteOrResolveAccount(state, accountId, resolution = null) {
  const source = state.accounts.find((a) => a.id === accountId);
  if (!source) {
    throw new Error('Счёт не найден');
  }

  const deps = getAccountDependencies(state, accountId);

  if (resolution?.mode === 'archive') {
    const accounts = state.accounts.map((a) =>
      (a.id === accountId ? { ...a, archived: true } : a),
    );
    return { state: { ...state, accounts }, action: 'archived' };
  }

  if (deps.hasDependencies) {
    if (!resolution || resolution.mode !== 'transfer') {
      throw new Error('У счёта есть операции или привязки: выберите перенос операций на другой счёт или архивацию');
    }
    const targetId = resolution.targetAccountId;
    if (!targetId || targetId === accountId) {
      throw new Error('Выберите другой счёт для переноса операций');
    }
    const target = state.accounts.find((a) => a.id === targetId && !a.archived);
    if (!target) {
      throw new Error('Целевой счёт не найден или архивирован');
    }

    // Merge initial balance and remove self-transfers between source <-> target so total balance stays invariant
    const nextAccounts = state.accounts
      .filter((a) => a.id !== accountId)
      .map((a) =>
        (a.id === targetId
          ? { ...a, initialBalance: safeAdd(a.initialBalance, source.initialBalance) }
          : a),
      );

    // A transfer between the merged accounts no longer moves money, but its
    // signed contribution still belongs to the goal's history.
    const goalsById = new Map(state.goals.map((g) => [g.id, g]));
    const mergedByGoal = new Map();
    const nextTransactions = state.transactions
      .filter((tx) => {
        if (tx.type !== 'transfer') return true;
        const isPair =
          (tx.accountId === accountId && tx.toAccountId === targetId) ||
          (tx.accountId === targetId && tx.toAccountId === accountId);
        const linked = goalsById.get(tx.goalId)?.linkedAccountId;
        if (isPair && (linked === accountId || linked === targetId)) {
          if (!mergedByGoal.has(tx.goalId)) mergedByGoal.set(tx.goalId, []);
          mergedByGoal.get(tx.goalId).push({
            id: tx.id, date: tx.date, comment: tx.comment,
            amount: linked === tx.toAccountId ? tx.amount : -tx.amount,
          });
        }
        return !isPair;
      })
      .map((tx) => ({
        ...tx,
        accountId: tx.accountId === accountId ? targetId : tx.accountId,
        toAccountId: tx.toAccountId === accountId ? targetId : tx.toAccountId,
      }));

    const nextGoals = state.goals.map((g) => {
      const merged = mergedByGoal.get(g.id);
      const goal = g.linkedAccountId === accountId ? { ...g, linkedAccountId: targetId } : g;
      return merged ? { ...goal, mergedTransfers: [...(g.mergedTransfers || []), ...merged] } : goal;
    });

    const nextRecurring = state.recurring.map((r) =>
      (r.accountId === accountId ? { ...r, accountId: targetId } : r),
    );

    return {
      state: {
        ...state,
        accounts: nextAccounts,
        transactions: nextTransactions,
        goals: nextGoals,
        recurring: nextRecurring,
      },
      action: 'migrated_and_deleted',
    };
  }

  const nextAccounts = state.accounts.filter((a) => a.id !== accountId);
  return { state: { ...state, accounts: nextAccounts }, action: 'deleted' };
}
