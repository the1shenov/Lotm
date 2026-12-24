import { isRefund } from './mbank-review.js';
// Accounts & wallets domain logic: presets, metrics, net worth, archive & migration delete.

import { MAX_AMOUNT_TYIYN, assertSafeInteger, parseAmountToTyiyn, safeAdd, safeSub, safeSum } from './finance.js';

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
    if (Math.abs(value) > MAX_AMOUNT_TYIYN) {
      throw new Error('Начальный баланс превышает максимально допустимый диапазон');
    }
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

  const nextArchived = patch.archived !== undefined ? Boolean(patch.archived) : existing.archived;
  if (nextArchived && !existing.archived) {
    const deps = getAccountDependencies(state, accountId);
    if (deps.hasActiveDependencies) {
      const err = new Error('Нельзя архивировать счёт: к нему привязаны активные цели или регулярные платежи. Сначала перенесите, приостановите или отвяжите их.');
      err.code = 'ACCOUNT_HAS_ACTIVE_DEPENDENCIES';
      err.dependencies = deps;
      throw err;
    }
  }

  const updated = {
    ...existing,
    name: cleanName,
    type: nextType,
    initialBalance: nextInitBal,
    color: typeof patch.color === 'string' && patch.color ? patch.color : existing.color,
    icon: typeof patch.icon === 'string' && patch.icon ? patch.icon : existing.icon,
    archived: nextArchived,
  };

  const accounts = state.accounts.slice();
  accounts[idx] = updated;
  return { state: { ...state, accounts }, account: updated };
}

export function computeAccountMetrics(account, transactions) {
  assertSafeInteger(account.initialBalance, 'Начальный баланс счёта');
  let totalIncome = 0;
  let totalRefunds = 0;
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
      if (isRefund(tx)) totalRefunds = safeAdd(totalRefunds, tx.amount);
      else totalIncome = safeAdd(totalIncome, tx.amount);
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
  currentBalance = safeAdd(currentBalance, totalRefunds);
  currentBalance = safeSub(currentBalance, totalExpense);
  currentBalance = safeAdd(currentBalance, transfersIn);
  currentBalance = safeSub(currentBalance, transfersOut);

  return {
    accountId: account.id,
    initialBalance: account.initialBalance,
    totalIncome,
    totalRefunds,
    totalExpense,
    transfersIn,
    transfersOut,
    currentBalance,
    txCount: accountTransactions.length,
    accountTransactions,
  };
}

export function computeAllAccountBalances(accounts, transactions) {
  const balances = new Map();
  for (const acc of accounts) {
    assertSafeInteger(acc.initialBalance, 'Начальный баланс счёта');
    balances.set(acc.id, BigInt(acc.initialBalance));
  }
  for (const tx of transactions) {
    assertSafeInteger(tx.amount, 'Сумма операции');
    const amt = BigInt(tx.amount);
    if (tx.type === 'income') {
      if (balances.has(tx.accountId)) balances.set(tx.accountId, balances.get(tx.accountId) + amt);
    } else if (tx.type === 'expense') {
      if (balances.has(tx.accountId)) balances.set(tx.accountId, balances.get(tx.accountId) - amt);
    } else if (tx.type === 'transfer') {
      if (balances.has(tx.accountId)) balances.set(tx.accountId, balances.get(tx.accountId) - amt);
      if (balances.has(tx.toAccountId)) balances.set(tx.toAccountId, balances.get(tx.toAccountId) + amt);
    }
  }
  const result = new Map();
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  const minSafe = BigInt(Number.MIN_SAFE_INTEGER);
  for (const [id, bigBal] of balances.entries()) {
    if (bigBal > maxSafe || bigBal < minSafe) {
      throw new RangeError('Переполнение безопасного диапазона целых чисел при расчёте баланса');
    }
    result.set(id, Number(bigBal));
  }
  return result;
}

export function computeTotalBalance(accounts, transactions, { includeArchived = false } = {}) {
  const map = computeAllAccountBalances(accounts, transactions);
  const balances = [];
  for (const acc of accounts) {
    if (!includeArchived && acc.archived) continue;
    balances.push(map.get(acc.id) ?? 0);
  }
  return safeSum(balances);
}

export function computeSavingsBalance(accounts, transactions) {
  const map = computeAllAccountBalances(accounts, transactions);
  const balances = [];
  for (const acc of accounts) {
    if (acc.archived || acc.type !== 'savings') continue;
    balances.push(map.get(acc.id) ?? 0);
  }
  return safeSum(balances);
}

export function getAccountDependencies(state, accountId) {
  const txCount = state.transactions.filter(
    (tx) => tx.accountId === accountId || tx.toAccountId === accountId,
  ).length;
  const activeGoals = state.goals.filter((g) => g.linkedAccountId === accountId);
  const allRecurring = state.recurring.filter((r) => r.accountId === accountId);
  const activeRecurring = allRecurring.filter((r) => r.active);
  const pausedRecurring = allRecurring.filter((r) => !r.active);
  const goalCount = activeGoals.length;
  const recurringCount = allRecurring.length;
  return {
    txCount,
    goalCount,
    recurringCount,
    activeGoals,
    activeRecurring,
    pausedRecurring,
    hasActiveDependencies: activeGoals.length > 0 || activeRecurring.length > 0,
    hasDependencies: txCount > 0 || goalCount > 0 || recurringCount > 0,
  };
}

export function resolveAccountDependencies(state, accountId, { goals = [], recurring = [] } = {}) {
  const source = state.accounts.find((a) => a.id === accountId);
  if (!source) {
    throw new Error('Счёт не найден');
  }

  const activeTargetIds = new Set(
    state.accounts.filter((a) => !a.archived && a.id !== accountId).map((a) => a.id),
  );

  const goalActions = new Map(goals.map((item) => [item.goalId, item]));
  const recurringActions = new Map(recurring.map((item) => [item.recurringId, item]));

  const detachedTxIds = new Set();

  const nextGoals = state.goals.map((goal) => {
    const act = goalActions.get(goal.id);
    if (!act || goal.linkedAccountId !== accountId) return goal;
    if (act.action !== 'transfer' && act.action !== 'unlink') {
      throw new Error(`Выберите действие для цели «${goal.name}»`);
    }
    if (act.action === 'transfer' && (!act.targetAccountId || !activeTargetIds.has(act.targetAccountId))) {
      throw new Error(`Выберите действующий счёт для переноса цели «${goal.name}»`);
    }

    // Freeze live transfers from the archived account with their signed amounts before changing linkedAccountId.
    const existingMerged = goal.mergedTransfers || [];
    const existingMergedIds = new Set(existingMerged.map((t) => t.id));
    const snapshotted = [];
    for (const tx of state.transactions) {
      if (tx.goalId !== goal.id || tx.type !== 'transfer') continue;
      if (tx.toAccountId === accountId || tx.accountId === accountId) {
        detachedTxIds.add(tx.id);
        if (!existingMergedIds.has(tx.id)) {
          snapshotted.push({
            id: tx.id,
            amount: tx.toAccountId === accountId ? tx.amount : -tx.amount,
            date: tx.date,
            comment: tx.comment || '',
          });
        }
      }
    }

    const combinedMerged = [...existingMerged, ...snapshotted];
    const nextLinkedId = act.action === 'transfer' ? act.targetAccountId : null;
    const next = { ...goal, linkedAccountId: nextLinkedId };
    const historyAction = act.mergedTransfersAction || 'preserve';

    if (combinedMerged.length > 0) {
      if (historyAction === 'clear') {
        delete next.mergedTransfers;
      } else if (historyAction === 'keep_manual') {
        let netMerged = 0;
        for (const t of combinedMerged) netMerged = safeAdd(netMerged, t.amount);
        if (!nextLinkedId && netMerged > 0) {
          const entry = {
            id: generateId('gc_merged'),
            amount: netMerged,
            date: act.date || combinedMerged[0].date,
            comment: 'Перенесено из объединённых счетов',
          };
          next.manualContributions = [entry, ...(goal.manualContributions || [])];
        } else {
          const initialSaved = safeAdd(goal.initialSaved, netMerged);
          // Only signed transfer history can carry a deficit into future contributions.
          if (initialSaved < 0) return { ...next, mergedTransfers: combinedMerged };
          next.initialSaved = initialSaved;
        }
        delete next.mergedTransfers;
      } else {
        next.mergedTransfers = combinedMerged;
      }
    }

    return next;
  });

  const nextTransactions = detachedTxIds.size > 0
    ? state.transactions.map((tx) => (detachedTxIds.has(tx.id) ? { ...tx, goalId: null } : tx))
    : state.transactions;

  const nextRecurring = state.recurring.map((rec) => {
    const act = recurringActions.get(rec.id);
    if (!act || rec.accountId !== accountId) return rec;
    if (act.action === 'transfer') {
      if (!act.targetAccountId || !activeTargetIds.has(act.targetAccountId)) {
        throw new Error(`Выберите действующий счёт для регулярного платежа «${rec.title}»`);
      }
      return { ...rec, accountId: act.targetAccountId };
    }
    if (act.action === 'pause') {
      return { ...rec, active: false };
    }
    throw new Error(`Выберите действие для регулярного платежа «${rec.title}»`);
  });

  return {
    state: {
      ...state,
      transactions: nextTransactions,
      goals: nextGoals,
      recurring: nextRecurring,
    },
  };
}

export function archiveAccount(state, accountId) {
  const source = state.accounts.find((a) => a.id === accountId);
  if (!source) {
    throw new Error('Счёт не найден');
  }
  const deps = getAccountDependencies(state, accountId);
  if (deps.hasActiveDependencies) {
    const err = new Error('Нельзя архивировать счёт: к нему привязаны активные цели или регулярные платежи. Перенесите, приостановите или отвяжите их перед архивацией.');
    err.code = 'ACCOUNT_HAS_ACTIVE_DEPENDENCIES';
    err.dependencies = deps;
    throw err;
  }
  const accounts = state.accounts.map((a) =>
    (a.id === accountId ? { ...a, archived: true } : a),
  );
  return { state: { ...state, accounts }, account: accounts.find((a) => a.id === accountId), action: 'archived' };
}

export function restoreAccount(state, accountId) {
  const source = state.accounts.find((a) => a.id === accountId);
  if (!source) {
    throw new Error('Счёт не найден');
  }
  if (!source.archived) {
    return { state, account: source, action: 'already_active' };
  }
  const accounts = state.accounts.map((a) =>
    (a.id === accountId ? { ...a, archived: false } : a),
  );
  return { state: { ...state, accounts }, account: accounts.find((a) => a.id === accountId), action: 'restored' };
}

export function deleteOrResolveAccount(state, accountId, resolution = null) {
  const source = state.accounts.find((a) => a.id === accountId);
  if (!source) {
    throw new Error('Счёт не найден');
  }

  const deps = getAccountDependencies(state, accountId);

  if (resolution?.mode === 'archive') {
    return archiveAccount(state, accountId);
  }

  if (deps.hasDependencies && resolution?.mode !== 'transfer') {
    throw new Error('У счёта есть операции или привязки: выберите перенос операций на другой счёт или архивацию');
  }

  if (resolution?.mode === 'transfer') {
    const targetId = resolution.targetAccountId;
    if (!targetId || targetId === accountId) {
      throw new Error('Выберите другой счёт для переноса операций');
    }
    const target = state.accounts.find((a) => a.id === targetId && !a.archived);
    if (!target) {
      throw new Error('Целевой счёт не найден или архивирован');
    }

    // Merge initial balance and remove self-transfers between source <-> target so total balance stays invariant
    const initialBalance = parseInitialBalance(safeAdd(target.initialBalance, source.initialBalance));
    const nextAccounts = state.accounts
      .filter((a) => a.id !== accountId)
      .map((a) => (a.id === targetId ? { ...a, initialBalance } : a));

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
