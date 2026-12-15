// Monthly & category budgets, mathematical spending pace forecast,
// financial savings goals, and recurring obligations (manual confirmation only).

import {
  MAX_AMOUNT_TYIYN,
  advanceRecurringDate,
  assertSafeInteger,
  calcBasisPoints,
  diffDaysLocal,
  divideTyiynRounded,
  getCurrentLocalYM,
  getDaysInMonth,
  getTodayLocalYMD,
  isValidLocalDate,
  isValidYearMonth,
  parseAmountToTyiyn,
  safeAdd,
  safeSub,
} from './finance.js';
import { createTransaction } from './transactions.js';

function generateId(prefix) {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseNonNegLimit(value) {
  if (typeof value === 'number') {
    assertSafeInteger(value, 'Лимит бюджета');
    if (value < 0) throw new Error('Лимит бюджета не может быть отрицательным');
    if (value > MAX_AMOUNT_TYIYN) throw new Error('Лимит бюджета превышает максимально допустимый диапазон');
    return value;
  }
  if (value === '' || value === null || value === undefined) return 0;
  return parseAmountToTyiyn(value, { allowZero: true, allowNegative: false });
}

function parsePositiveAmount(value) {
  if (typeof value === 'number') {
    assertSafeInteger(value, 'Сумма');
    if (value <= 0) throw new Error('Сумма должна быть больше нуля');
    if (value > MAX_AMOUNT_TYIYN) throw new Error('Сумма превышает максимально допустимый диапазон');
    return value;
  }
  return parseAmountToTyiyn(value, { allowZero: false, allowNegative: false });
}

export function setMonthlyBudget(state, ym, { overallLimit = 0, categoryLimits = {} } = {}) {
  if (!isValidYearMonth(ym)) {
    throw new Error('Некорректный формат месяца бюджета');
  }
  const cleanOverall = parseNonNegLimit(overallLimit);
  const cleanCatLimits = {};

  for (const [catId, rawLim] of Object.entries(categoryLimits || {})) {
    const cat = state.categories.find((c) => c.id === catId && c.type === 'expense');
    if (!cat) continue;
    const lim = parseNonNegLimit(rawLim);
    if (lim > 0) {
      cleanCatLimits[catId] = lim;
    }
  }

  const nextBudgets = {
    ...state.budgets,
    [ym]: {
      overallLimit: cleanOverall,
      categoryLimits: cleanCatLimits,
    },
  };

  return {
    state: {
      ...state,
      budgets: nextBudgets,
    },
    budget: nextBudgets[ym],
  };
}

export function computeMonthlyBudgetStatus(state, ym, todayYMD = getTodayLocalYMD()) {
  if (!isValidYearMonth(ym)) {
    throw new Error('Некорректный месяц для расчёта бюджета');
  }
  const [year, month] = ym.split('-').map(Number);
  const totalDaysInMonth = getDaysInMonth(year, month);
  const currentYM = todayYMD.slice(0, 7);

  let daysRemaining = 0;
  if (ym === currentYM) {
    const todayDay = Number(todayYMD.slice(8, 10));
    daysRemaining = Math.max(1, totalDaysInMonth - todayDay + 1);
  } else if (ym > currentYM) {
    daysRemaining = totalDaysInMonth;
  }

  const startDate = `${ym}-01`;
  const endDate = `${ym}-${String(totalDaysInMonth).padStart(2, '0')}`;
  const entry = state.budgets[ym] || { overallLimit: 0, categoryLimits: {} };

  let totalSpent = 0;
  const spentByCat = new Map();

  for (const tx of state.transactions) {
    if (tx.type !== 'expense') continue;
    if (tx.date < startDate || tx.date > endDate) continue;
    totalSpent = safeAdd(totalSpent, tx.amount);
    spentByCat.set(tx.categoryId, safeAdd(spentByCat.get(tx.categoryId) || 0, tx.amount));
  }

  const overallLimit = entry.overallLimit || 0;
  const remaining = overallLimit > 0 ? safeSub(overallLimit, totalSpent) : 0;
  const usageBps = overallLimit > 0 ? calcBasisPoints(totalSpent, overallLimit) : null;
  let status = 'unset';
  if (overallLimit > 0) {
    if (totalSpent > overallLimit) status = 'exceeded';
    else if (usageBps >= 8000) status = 'warning';
    else status = 'ok';
  }

  let safeDailyAllowance = null;
  if (overallLimit > 0 && daysRemaining > 0) {
    safeDailyAllowance = remaining > 0 ? divideTyiynRounded(remaining, daysRemaining) : 0;
  }

  const categories = [];
  for (const cat of state.categories) {
    if (cat.type !== 'expense') continue;
    const limit = entry.categoryLimits?.[cat.id] || 0;
    const spent = spentByCat.get(cat.id) || 0;
    if (limit === 0 && spent === 0) continue;
    const catRemaining = limit > 0 ? safeSub(limit, spent) : 0;
    const catUsageBps = limit > 0 ? calcBasisPoints(spent, limit) : null;
    let catStatus = 'unset';
    if (limit > 0) {
      if (spent > limit) catStatus = 'exceeded';
      else if (catUsageBps >= 8000) catStatus = 'warning';
      else catStatus = 'ok';
    }
    categories.push({
      categoryId: cat.id,
      name: cat.name,
      icon: cat.icon,
      color: cat.color,
      limit,
      spent,
      remaining: catRemaining,
      usageBps: catUsageBps,
      status: catStatus,
    });
  }

  categories.sort((a, b) => {
    if (a.limit > 0 && b.limit === 0) return -1;
    if (a.limit === 0 && b.limit > 0) return 1;
    return b.spent - a.spent;
  });

  return {
    ym,
    overallLimit,
    spent: totalSpent,
    remaining,
    usageBps,
    status,
    totalDaysInMonth,
    daysRemaining,
    safeDailyAllowance,
    categories,
  };
}

export function computeExpenseForecast(state, ym = getCurrentLocalYM(), todayYMD = getTodayLocalYMD()) {
  if (!isValidYearMonth(ym) || !isValidLocalDate(todayYMD)) {
    return {
      available: false,
      reason: 'Некорректная дата для расчёта прогноза темпа расходов.',
    };
  }
  const currentYM = todayYMD.slice(0, 7);
  if (ym !== currentYM) {
    return {
      available: false,
      reason: 'Прогноз темпа расходов формируется только для текущего календарного месяца.',
    };
  }

  const [year, month] = ym.split('-').map(Number);
  const totalDaysInMonth = getDaysInMonth(year, month);
  const elapsedDays = Number(todayYMD.slice(8, 10));
  const startDate = `${ym}-01`;

  let spentToDateBig = 0n;
  let expenseTxCount = 0;
  const expenseDays = new Set();

  for (const tx of state.transactions) {
    if (tx.type !== 'expense') continue;
    if (tx.date < startDate || tx.date > todayYMD) continue;
    spentToDateBig += BigInt(tx.amount);
    expenseTxCount += 1;
    expenseDays.add(tx.date);
  }

  if (spentToDateBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      available: false,
      reason: 'Прогноз превышает безопасный диапазон расчётов.',
    };
  }
  const spentToDate = Number(spentToDateBig);

  if (elapsedDays < 3 || (expenseDays.size < 2 && expenseTxCount < 3)) {
    return {
      available: false,
      reason: 'Недостаточно наблюдений: прогноз появится после минимум 3 дней месяца и нескольких расходных операций.',
    };
  }

  const currentDailyPace = divideTyiynRounded(spentToDate, elapsedDays);

  // BigInt rounded projection: round((spentToDate * totalDaysInMonth) / elapsedDays)
  const num = BigInt(spentToDate) * BigInt(totalDaysInMonth);
  const den = BigInt(elapsedDays);
  const q = num / den;
  const r = num % den;
  const projectedBig = r * 2n >= den ? q + 1n : q;
  if (projectedBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      available: false,
      reason: 'Прогноз превышает безопасный диапазон расчётов.',
    };
  }
  const projectedTotal = Number(projectedBig);

  const budgetLimit = state.budgets[ym]?.overallLimit || 0;
  const projectedDeficit = budgetLimit > 0 && projectedTotal > budgetLimit
    ? safeSub(projectedTotal, budgetLimit)
    : 0;

  const daysRemaining = Math.max(1, totalDaysInMonth - elapsedDays + 1);
  let requiredDailyReduction = 0;
  if (budgetLimit > 0 && projectedDeficit > 0) {
    const allowedRemainingTotal = budgetLimit > spentToDate ? safeSub(budgetLimit, spentToDate) : 0;
    const allowedRemainingDaily = divideTyiynRounded(allowedRemainingTotal, daysRemaining);
    if (currentDailyPace > allowedRemainingDaily) {
      requiredDailyReduction = safeSub(currentDailyPace, allowedRemainingDaily);
    }
  }

  return {
    available: true,
    elapsedDays,
    totalDaysInMonth,
    daysRemaining,
    spentToDate,
    currentDailyPace,
    projectedTotal,
    budgetLimit,
    projectedDeficit,
    requiredDailyReduction,
    disclaimer: 'Математическая оценка на основе текущего темпа трат, не гарантированный прогноз.',
  };
}

// Financial Goals

export function createGoal(state, { name, targetAmount, initialSaved = 0, linkedAccountId = null, targetDate = '', icon = 'target', color = '#A69BFF' } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Введите название цели');
  const parsedTarget = parsePositiveAmount(targetAmount);
  const parsedInitial = parseNonNegLimit(initialSaved);

  const linkedId = linkedAccountId ? String(linkedAccountId) : null;
  if (linkedId && !state.accounts.some((a) => a.id === linkedId && !a.archived)) {
    throw new Error('Выбранный накопительный счёт не найден');
  }
  if (targetDate && !isValidLocalDate(targetDate)) {
    throw new Error('Укажите корректную желаемую дату достижения цели');
  }

  const goal = {
    id: generateId('goal'),
    name: cleanName,
    targetAmount: parsedTarget,
    initialSaved: parsedInitial,
    manualContributions: [],
    linkedAccountId: linkedId,
    targetDate: targetDate || '',
    icon: icon || 'target',
    color: color || '#A69BFF',
    createdAt: Date.now(),
  };

  return {
    state: {
      ...state,
      goals: [...state.goals, goal],
    },
    goal,
  };
}

export function updateGoal(state, goalId, patch = {}) {
  const idx = state.goals.findIndex((g) => g.id === goalId);
  if (idx === -1) throw new Error('Цель не найдена');
  const existing = state.goals[idx];

  const cleanName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  if (!cleanName) throw new Error('Название цели не может быть пустым');
  const targetAmount = patch.targetAmount !== undefined ? parsePositiveAmount(patch.targetAmount) : existing.targetAmount;
  const initialSaved = patch.initialSaved !== undefined ? parseNonNegLimit(patch.initialSaved) : existing.initialSaved;
  const linkedAccountId = patch.linkedAccountId !== undefined
    ? (patch.linkedAccountId ? String(patch.linkedAccountId) : null)
    : existing.linkedAccountId;
  if (linkedAccountId) {
    const targetAcc = state.accounts.find((a) => a.id === linkedAccountId);
    if (!targetAcc) throw new Error('Привязанный счёт не найден');
    if (targetAcc.archived && linkedAccountId !== existing.linkedAccountId) {
      throw new Error('Нельзя привязать цель к архивному счёту');
    }
  }
  const targetDate = patch.targetDate !== undefined ? String(patch.targetDate || '') : existing.targetDate;
  if (targetDate && !isValidLocalDate(targetDate)) {
    throw new Error('Укажите корректную дату цели');
  }

  let nextInitialSaved = initialSaved;
  let nextManualContributions = existing.manualContributions;
  let nextMergedTransfers = existing.mergedTransfers;
  let nextTransactions = state.transactions;

  const accountChanged = linkedAccountId !== existing.linkedAccountId;
  if (accountChanged) {
    // Freeze any existing live transfers linked to the previous account with their original signed direction
    // so re-linking to another account never flips their sign and unlinking never hides past contributions.
    const existingMerged = existing.mergedTransfers || [];
    const existingMergedIds = new Set(existingMerged.map((t) => t.id));
    const snapshotted = [];
    const detachedTxIds = new Set();

    if (existing.linkedAccountId) {
      for (const tx of state.transactions) {
        if (tx.goalId !== existing.id || tx.type !== 'transfer') continue;
        if (tx.toAccountId === existing.linkedAccountId || tx.accountId === existing.linkedAccountId) {
          detachedTxIds.add(tx.id);
          if (!existingMergedIds.has(tx.id)) {
            snapshotted.push({
              id: tx.id,
              amount: tx.toAccountId === existing.linkedAccountId ? tx.amount : -tx.amount,
              date: tx.date,
              comment: tx.comment || '',
            });
          }
        }
      }
    }

    if (detachedTxIds.size > 0) {
      nextTransactions = state.transactions.map((tx) =>
        (detachedTxIds.has(tx.id) ? { ...tx, goalId: null } : tx),
      );
    }

    const combinedMerged = [...existingMerged, ...snapshotted];
    if (combinedMerged.length > 0) {
      const action = patch.mergedTransfersAction || 'preserve';
      if (action === 'keep_manual') {
        let netMerged = 0;
        for (const t of combinedMerged) {
          netMerged = safeAdd(netMerged, t.amount);
        }
        if (!linkedAccountId && netMerged > 0) {
          nextManualContributions = [
            {
              id: generateId('gc_merged'),
              amount: netMerged,
              date: patch.date || getTodayLocalYMD(),
              comment: 'Перенесено из объединённых счетов',
            },
            ...(existing.manualContributions || []),
          ];
        } else {
          nextInitialSaved = Math.max(0, safeAdd(nextInitialSaved, netMerged));
        }
        nextMergedTransfers = undefined;
      } else if (action === 'clear') {
        nextMergedTransfers = undefined;
      } else {
        nextMergedTransfers = combinedMerged;
      }
    }
  }

  const updated = {
    ...existing,
    name: cleanName,
    targetAmount,
    initialSaved: nextInitialSaved,
    manualContributions: nextManualContributions,
    linkedAccountId,
    targetDate,
    icon: patch.icon || existing.icon,
    color: patch.color || existing.color,
  };
  if (nextMergedTransfers !== undefined) {
    updated.mergedTransfers = nextMergedTransfers;
  } else {
    delete updated.mergedTransfers;
  }

  const goals = state.goals.slice();
  goals[idx] = updated;
  return { state: { ...state, goals, transactions: nextTransactions }, goal: updated };
}

export function deleteGoal(state, goalId) {
  if (!state.goals.some((g) => g.id === goalId)) {
    throw new Error('Цель не найдена');
  }
  return {
    state: {
      ...state,
      goals: state.goals.filter((g) => g.id !== goalId),
      transactions: state.transactions.map((tx) =>
        (tx.goalId === goalId ? { ...tx, goalId: null } : tx),
      ),
    },
  };
}

export function contributeToGoal(state, goalId, { amount, fromAccountId = null, date = getTodayLocalYMD(), comment = '' } = {}) {
  const goal = state.goals.find((g) => g.id === goalId);
  if (!goal) throw new Error('Финансовая цель не найдена');

  const parsedAmount = parsePositiveAmount(amount);
  if (!isValidLocalDate(date)) throw new Error('Укажите корректную дату пополнения');

  if (goal.linkedAccountId) {
    if (!fromAccountId) {
      throw new Error('Выберите счёт списания для внутреннего перевода на цель');
    }
    if (fromAccountId === goal.linkedAccountId) {
      throw new Error('Счёт списания должен отличаться от привязанного накопительного счёта');
    }
    return createTransaction(state, {
      type: 'transfer',
      amount: parsedAmount,
      accountId: fromAccountId,
      toAccountId: goal.linkedAccountId,
      date,
      comment: String(comment || '').trim() || `Пополнение цели «${goal.name}»`,
      goalId: goal.id,
    });
  }

  const entry = {
    id: generateId('gc'),
    amount: parsedAmount,
    date,
    comment: String(comment || '').trim() || 'Пополнение цели',
  };

  const goals = state.goals.map((g) =>
    (g.id === goalId
      ? { ...g, manualContributions: [entry, ...g.manualContributions] }
      : g),
  );

  return {
    state: {
      ...state,
      goals,
    },
    contribution: entry,
  };
}

export function computeGoalStatus(goal, state, todayYMD = getTodayLocalYMD()) {
  let contributionsSum = 0;
  const history = [];
  const seenMergedIds = new Set();

  for (const tx of goal.mergedTransfers || []) {
    seenMergedIds.add(tx.id);
    contributionsSum = safeAdd(contributionsSum, tx.amount);
    history.push({
      ...tx,
      isTransfer: true,
      comment: tx.comment || (tx.amount > 0 ? 'Внутренний перевод' : 'Списание с цели'),
    });
  }

  if (goal.linkedAccountId) {
    for (const tx of state.transactions) {
      if (tx.goalId !== goal.id || tx.type !== 'transfer' || seenMergedIds.has(tx.id)) continue;
      if (tx.toAccountId === goal.linkedAccountId) {
        contributionsSum = safeAdd(contributionsSum, tx.amount);
        history.push({
          id: tx.id,
          amount: tx.amount,
          date: tx.date,
          comment: tx.comment || 'Внутренний перевод',
          isTransfer: true,
        });
      } else if (tx.accountId === goal.linkedAccountId) {
        contributionsSum = safeSub(contributionsSum, tx.amount);
        history.push({
          id: tx.id,
          amount: -tx.amount,
          date: tx.date,
          comment: tx.comment || 'Списание с цели',
          isTransfer: true,
        });
      }
    }
  } else {
    for (const c of goal.manualContributions) {
      contributionsSum = safeAdd(contributionsSum, c.amount);
      history.push({
        id: c.id,
        amount: c.amount,
        date: c.date,
        comment: c.comment || 'Пополнение',
        isTransfer: false,
      });
    }
  }

  history.sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : 0));

  const savedRaw = safeAdd(goal.initialSaved, contributionsSum);
  const savedAmount = Math.max(0, savedRaw);
  const remainingAmount = savedAmount >= goal.targetAmount ? 0 : safeSub(goal.targetAmount, savedAmount);
  const progressBps = savedAmount >= goal.targetAmount ? 10000 : calcBasisPoints(savedAmount, goal.targetAmount);

  let requiredMonthlyContribution = null;
  let daysLeft = null;
  if (goal.targetDate && isValidLocalDate(goal.targetDate)) {
    daysLeft = diffDaysLocal(todayYMD, goal.targetDate);
    if (remainingAmount > 0 && daysLeft > 0) {
      const monthsLeft = Math.max(1, Math.ceil(daysLeft / 30));
      requiredMonthlyContribution = divideTyiynRounded(remainingAmount, monthsLeft);
    } else if (remainingAmount === 0) {
      requiredMonthlyContribution = 0;
    }
  }

  const linkedAccount = goal.linkedAccountId
    ? state.accounts.find((a) => a.id === goal.linkedAccountId) || null
    : null;

  return {
    goalId: goal.id,
    savedAmount,
    remainingAmount,
    progressBps,
    isCompleted: remainingAmount === 0,
    daysLeft,
    requiredMonthlyContribution,
    linkedAccount,
    history,
  };
}

// Recurring Payments & Obligations

export function createRecurring(state, input) {
  const title = String(input?.title || '').trim();
  if (!title) throw new Error('Введите название регулярного платежа');
  const kind = ['subscription', 'installment', 'loan', 'tuition', 'other'].includes(input?.kind)
    ? input.kind
    : 'other';
  const amount = parsePositiveAmount(input?.amount);
  const type = input?.type === 'income' ? 'income' : 'expense';
  const accountId = String(input?.accountId || '');
  if (!state.accounts.some((a) => a.id === accountId && !a.archived)) {
    throw new Error('Выберите действующий счёт');
  }
  const categoryId = String(input?.categoryId || '');
  const cat = state.categories.find((c) => c.id === categoryId && c.type === type);
  if (!cat) {
    throw new Error('Выберите корректную категорию');
  }
  const frequency = ['weekly', 'monthly', 'quarterly', 'yearly'].includes(input?.frequency)
    ? input.frequency
    : 'monthly';
  const nextDueDate = String(input?.nextDueDate || '');
  if (!isValidLocalDate(nextDueDate)) {
    throw new Error('Укажите корректную дату ближайшего платежа');
  }
  const anchorDay = Number(nextDueDate.slice(8, 10));

  const recurring = {
    id: generateId('rec'),
    title,
    kind,
    amount,
    type,
    categoryId,
    accountId,
    frequency,
    anchorDay,
    nextDueDate,
    lastPaidDate: null,
    active: true,
    comment: String(input?.comment || '').trim(),
    createdAt: Date.now(),
  };

  return {
    state: {
      ...state,
      recurring: [...state.recurring, recurring],
    },
    recurring,
  };
}

export function updateRecurring(state, recId, patch = {}) {
  const idx = state.recurring.findIndex((r) => r.id === recId);
  if (idx === -1) throw new Error('Регулярный платёж не найден');
  const existing = state.recurring[idx];

  const title = patch.title !== undefined ? String(patch.title).trim() : existing.title;
  if (!title) throw new Error('Название платежа не может быть пустым');
  const amount = patch.amount !== undefined ? parsePositiveAmount(patch.amount) : existing.amount;
  const type = patch.type !== undefined ? (patch.type === 'income' ? 'income' : 'expense') : existing.type;
  const accountId = patch.accountId !== undefined ? String(patch.accountId) : existing.accountId;
  const targetAcc = state.accounts.find((a) => a.id === accountId);
  if (!targetAcc) throw new Error('Счёт не найден');
  if (targetAcc.archived && accountId !== existing.accountId) {
    throw new Error('Нельзя перенести регулярный платёж на архивный счёт');
  }
  const nextActive = patch.active !== undefined ? Boolean(patch.active) : existing.active;
  if (nextActive && targetAcc.archived) {
    throw new Error('Сначала восстановите счёт из архива или выберите другой счёт');
  }
  const categoryId = patch.categoryId !== undefined ? String(patch.categoryId) : existing.categoryId;
  const cat = state.categories.find((c) => c.id === categoryId && c.type === type);
  if (!cat) throw new Error('Категория не соответствует типу платежа');
  const nextDueDate = patch.nextDueDate !== undefined ? String(patch.nextDueDate) : existing.nextDueDate;
  if (!isValidLocalDate(nextDueDate)) throw new Error('Укажите корректную дату платежа');

  const updated = {
    ...existing,
    title,
    kind: ['subscription', 'installment', 'loan', 'tuition', 'other'].includes(patch.kind) ? patch.kind : existing.kind,
    amount,
    type,
    categoryId,
    accountId,
    frequency: ['weekly', 'monthly', 'quarterly', 'yearly'].includes(patch.frequency) ? patch.frequency : existing.frequency,
    anchorDay: patch.nextDueDate !== undefined && nextDueDate !== existing.nextDueDate
      ? Number(nextDueDate.slice(8, 10))
      : existing.anchorDay,
    nextDueDate,
    active: patch.active !== undefined ? Boolean(patch.active) : existing.active,
    comment: patch.comment !== undefined ? String(patch.comment).trim() : existing.comment,
  };

  const recurring = state.recurring.slice();
  recurring[idx] = updated;
  return { state: { ...state, recurring }, recurring: updated };
}

export function deleteRecurring(state, recId) {
  if (!state.recurring.some((r) => r.id === recId)) {
    throw new Error('Регулярный платёж не найден');
  }
  return {
    state: {
      ...state,
      recurring: state.recurring.filter((r) => r.id !== recId),
      transactions: state.transactions.map((tx) =>
        (tx.recurringId === recId ? { ...tx, recurringId: null } : tx),
      ),
    },
  };
}

export function getRecurringStatus(item, todayYMD = getTodayLocalYMD()) {
  if (!item.active) {
    return { status: 'paused', label: 'На паузе', daysUntil: null };
  }
  const daysUntil = diffDaysLocal(todayYMD, item.nextDueDate);
  if (daysUntil < 0) {
    return { status: 'overdue', label: `Просрочено (${Math.abs(daysUntil)} дн.)`, daysUntil };
  }
  if (daysUntil === 0) {
    return { status: 'due_today', label: 'Оплата сегодня', daysUntil: 0 };
  }
  if (daysUntil <= 5) {
    return { status: 'due_soon', label: `Через ${daysUntil} дн.`, daysUntil };
  }
  return { status: 'upcoming', label: 'Запланировано', daysUntil };
}

export function confirmRecurringPayment(state, recurringId, paymentDate = getTodayLocalYMD()) {
  const item = state.recurring.find((r) => r.id === recurringId);
  if (!item) throw new Error('Регулярный платёж не найден');
  if (!item.active) throw new Error('Регулярный платёж на паузе. Сначала возобновите его.');
  if (!isValidLocalDate(paymentDate)) throw new Error('Некорректная дата оплаты');

  const txResult = createTransaction(state, {
    type: item.type,
    amount: item.amount,
    accountId: item.accountId,
    categoryId: item.categoryId,
    date: paymentDate,
    comment: item.comment ? `${item.title} · ${item.comment}` : item.title,
    recurringId: item.id,
  });

  const nextDue = advanceRecurringDate(item.nextDueDate, item.frequency, item.anchorDay);
  const nextRecurring = txResult.state.recurring.map((r) =>
    (r.id === recurringId
      ? { ...r, lastPaidDate: paymentDate, nextDueDate: nextDue }
      : r),
  );

  return {
    state: {
      ...txResult.state,
      recurring: nextRecurring,
    },
    transaction: txResult.transaction,
    nextDueDate: nextDue,
  };
}
