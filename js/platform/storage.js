import { validBankMeta } from '../domain/mbank-review.js';
// LocalStorage persistence, schema versioning & migrations, strict validation,
// quota handling, and isolated demo sandbox.

import {
  addDaysLocal,
  getTodayLocalYMD,
  isValidLocalDate,
  isValidYearMonth,
  shiftMonth,
} from '../domain/finance.js';

export const SCHEMA_VERSION = 2;
export const STORAGE_KEY = 'pf_data_v2';
export const LEGACY_STORAGE_KEY_V1 = 'pf_data_v1';
export const DEMO_STORAGE_KEY = 'pf_demo_data';
export const DEMO_FLAG_KEY = 'pf_demo_active';
export const RECOVERY_PREFIX = 'pf_corrupted_backup_';
export const ALLOWED_STORAGE_KEYS = new Set([
  STORAGE_KEY,
  LEGACY_STORAGE_KEY_V1,
  DEMO_STORAGE_KEY,
  DEMO_FLAG_KEY,
]);

export function isAllowedStorageKey(key) {
  return typeof key === 'string' && (ALLOWED_STORAGE_KEYS.has(key) || /^pf_corrupted_backup_\d{1,22}$/.test(key));
}

export const CURRENCY_SYMBOLS = Object.freeze({
  KGS: 'сом',
  RUB: '₽',
  USD: '$',
  EUR: '€',
  KZT: '₸',
});

const SYMBOL_TO_CURRENCY = Object.freeze({
  сом: 'KGS',
  '₽': 'RUB',
  $: 'USD',
  '€': 'EUR',
  '₸': 'KZT',
});

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const PRESET_CATEGORIES = [
  // 13 Expense categories
  { id: 'cat_exp_groceries', name: 'Продукты', type: 'expense', icon: 'cart', color: '#5DD6A0', isCustom: false, archived: false },
  { id: 'cat_exp_cafe', name: 'Кафе и рестораны', type: 'expense', icon: 'coffee', color: '#F59E0B', isCustom: false, archived: false },
  { id: 'cat_exp_transport', name: 'Транспорт', type: 'expense', icon: 'car', color: '#60A5FA', isCustom: false, archived: false },
  { id: 'cat_exp_home', name: 'Дом', type: 'expense', icon: 'home', color: '#A69BFF', isCustom: false, archived: false },
  { id: 'cat_exp_telecom', name: 'Связь и интернет', type: 'expense', icon: 'wifi', color: '#38BDF8', isCustom: false, archived: false },
  { id: 'cat_exp_subscriptions', name: 'Подписки', type: 'expense', icon: 'repeat', color: '#C084FC', isCustom: false, archived: false },
  { id: 'cat_exp_education', name: 'Учёба', type: 'expense', icon: 'book', color: '#818CF8', isCustom: false, archived: false },
  { id: 'cat_exp_health', name: 'Здоровье', type: 'expense', icon: 'heart', color: '#FB7185', isCustom: false, archived: false },
  { id: 'cat_exp_entertainment', name: 'Развлечения', type: 'expense', icon: 'gamepad', color: '#F472B6', isCustom: false, archived: false },
  { id: 'cat_exp_clothes', name: 'Одежда', type: 'expense', icon: 'shirt', color: '#FB923C', isCustom: false, archived: false },
  { id: 'cat_exp_shopping', name: 'Покупки', type: 'expense', icon: 'bag', color: '#FBBF24', isCustom: false, archived: false },
  { id: 'cat_exp_gifts', name: 'Подарки', type: 'expense', icon: 'gift', color: '#EC4899', isCustom: false, archived: false },
  { id: 'cat_exp_other', name: 'Прочее', type: 'expense', icon: 'dots', color: '#94949F', isCustom: false, archived: false },
  // 7 Income categories
  { id: 'cat_inc_salary', name: 'Зарплата', type: 'income', icon: 'briefcase', color: '#5DD6A0', isCustom: false, archived: false },
  { id: 'cat_inc_freelance', name: 'Подработка', type: 'income', icon: 'bolt', color: '#34D399', isCustom: false, archived: false },
  { id: 'cat_inc_stipend', name: 'Стипендия', type: 'income', icon: 'graduation', color: '#A69BFF', isCustom: false, archived: false },
  { id: 'cat_inc_gifts', name: 'Подарки', type: 'income', icon: 'gift', color: '#F472B6', isCustom: false, archived: false },
  { id: 'cat_inc_refund', name: 'Возврат средств', type: 'income', icon: 'undo', color: '#38BDF8', isCustom: false, archived: false },
  { id: 'cat_inc_interest', name: 'Проценты', type: 'income', icon: 'percent', color: '#FBBF24', isCustom: false, archived: false },
  { id: 'cat_inc_other', name: 'Прочее', type: 'income', icon: 'plusCircle', color: '#94949F', isCustom: false, archived: false },
];

export const ACCOUNT_PRESETS = [
  { type: 'mbank', defaultName: 'MBank', icon: 'smartphone', color: '#5DD6A0' },
  { type: 'cash', defaultName: 'Наличные', icon: 'wallet', color: '#F5B942' },
  { type: 'card', defaultName: 'Банковская карта', icon: 'card', color: '#60A5FA' },
  { type: 'savings', defaultName: 'Накопительный счёт', icon: 'piggy', color: '#A69BFF' },
  { type: 'custom', defaultName: 'Пользовательский счёт', icon: 'layers', color: '#F472B6' },
];

export function clonePresetCategories() {
  return PRESET_CATEGORIES.map((c) => ({ ...c }));
}

export function createDefaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    onboardingCompleted: false,
    settings: {
      userName: '',
      currencyCode: 'KGS',
      currencySymbol: 'сом',
      decimalMode: 'always',
      firstDayOfWeek: 1,
      theme: 'dark',
      animations: true,
      hideAmounts: false,
      privacyScreen: true,
      recentCategoryIds: [],
    },
    accounts: [],
    categories: clonePresetCategories(),
    transactions: [],
    budgets: {},
    goals: [],
    recurring: [],
  };
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function isSafeInt(val) {
  return typeof val === 'number' && Number.isSafeInteger(val);
}

export function validatePreMigrationStructure(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Данные профиля не являются объектом');
  }
  for (const field of ['accounts', 'categories', 'transactions', 'goals', 'recurring']) {
    if (field in raw && raw[field] !== undefined && !Array.isArray(raw[field])) {
      throw new Error(`Некорректный раздел: ${field}`);
    }
  }
  for (const field of ['settings', 'budgets']) {
    if (field in raw && raw[field] !== undefined && !isPlainObject(raw[field])) {
      throw new Error(`Некорректный раздел: ${field}`);
    }
  }
  for (const goal of raw.goals || []) {
    if (goal && 'manualContributions' in goal && goal.manualContributions !== undefined && !Array.isArray(goal.manualContributions)) {
      throw new Error('Некорректная история пополнений');
    }
    if (goal && 'mergedTransfers' in goal && goal.mergedTransfers !== undefined && !Array.isArray(goal.mergedTransfers)) {
      throw new Error('Некорректная история объединённых переводов');
    }
  }
  for (const budget of Object.values(raw.budgets || {})) {
    if (!isPlainObject(budget) ||
        ('categoryLimits' in budget && budget.categoryLimits !== undefined && !isPlainObject(budget.categoryLimits))) {
      throw new Error('Некорректный бюджет');
    }
  }
}

export function migrateState(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Данные резервной копии не являются объектом');
  }
  const version = raw.schemaVersion ?? 1;
  if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) {
    throw new Error(`Неподдерживаемая версия схемы: ${String(raw.schemaVersion)}`);
  }

  const base = createDefaultState();
  const rawSettings = isPlainObject(raw.settings) ? raw.settings : {};

  const rawCode = typeof rawSettings.currencyCode === 'string' && rawSettings.currencyCode.trim()
    ? rawSettings.currencyCode.trim().toUpperCase()
    : '';
  const rawSym = typeof rawSettings.currencySymbol === 'string' && rawSettings.currencySymbol.trim()
    ? rawSettings.currencySymbol.trim()
    : '';
  const currencyCode = rawCode || SYMBOL_TO_CURRENCY[rawSym] || 'KGS';
  const currencySymbol = rawSym || CURRENCY_SYMBOLS[currencyCode] || 'сом';

  const settings = {
    userName: typeof rawSettings.userName === 'string' ? rawSettings.userName : base.settings.userName,
    currencyCode,
    currencySymbol,
    decimalMode: ['always', 'auto', 'hide'].includes(rawSettings.decimalMode) ? rawSettings.decimalMode : 'always',
    firstDayOfWeek: rawSettings.firstDayOfWeek === 0 || rawSettings.firstDayOfWeek === 1 ? rawSettings.firstDayOfWeek : 1,
    theme: ['dark', 'light', 'system'].includes(rawSettings.theme) ? rawSettings.theme : 'dark',
    animations: typeof rawSettings.animations === 'boolean' ? rawSettings.animations : true,
    hideAmounts: typeof rawSettings.hideAmounts === 'boolean' ? rawSettings.hideAmounts : false,
    privacyScreen: typeof rawSettings.privacyScreen === 'boolean' ? rawSettings.privacyScreen : true,
    recentCategoryIds: Array.isArray(rawSettings.recentCategoryIds)
      ? rawSettings.recentCategoryIds.filter((id) => typeof id === 'string').slice(0, 6)
      : [],
  };

  const accounts = Array.isArray(raw.accounts)
    ? raw.accounts.map((acc) => ({
        id: String(acc?.id || ''),
        name: String(acc?.name || ''),
        type: ['cash', 'mbank', 'card', 'savings', 'custom'].includes(acc?.type) ? acc.type : 'custom',
        initialBalance: acc?.initialBalance,
        color: typeof acc?.color === 'string' && acc.color ? acc.color : '#A69BFF',
        icon: typeof acc?.icon === 'string' && acc.icon ? acc.icon : 'wallet',
        archived: Boolean(acc?.archived),
        createdAt: isSafeInt(acc?.createdAt) ? acc.createdAt : Date.now(),
      }))
    : [];

  const rawCategories = Array.isArray(raw.categories) && raw.categories.length > 0
    ? raw.categories.map((cat) => ({
        id: String(cat?.id || ''),
        name: String(cat?.name || ''),
        type: cat?.type === 'income' ? 'income' : (cat?.type === 'expense' ? 'expense' : ''),
        icon: typeof cat?.icon === 'string' && cat.icon ? cat.icon : 'dots',
        color: typeof cat?.color === 'string' && cat.color ? cat.color : '#94949F',
        isCustom: Boolean(cat?.isCustom),
        archived: Boolean(cat?.archived),
      }))
    : clonePresetCategories();

  // Merge any missing preset categories if v1 lacked newly added defaults
  const catIds = new Set(rawCategories.map((c) => c.id));
  for (const preset of PRESET_CATEGORIES) {
    if (!catIds.has(preset.id)) {
      rawCategories.push({ ...preset });
    }
  }

  const transactions = Array.isArray(raw.transactions)
    ? raw.transactions.map((tx) => ({
        id: String(tx?.id || ''),
        type: tx?.type,
        amount: tx?.amount,
        accountId: String(tx?.accountId || ''),
        toAccountId: tx?.toAccountId ? String(tx.toAccountId) : null,
        categoryId: tx?.categoryId ? String(tx.categoryId) : null,
        date: String(tx?.date || ''),
        time: typeof tx?.time === 'string' ? tx.time : '',
        ...(tx?.mbank !== undefined ? { mbank: tx.mbank } : {}),
        comment: typeof tx?.comment === 'string' ? tx.comment : '',
        goalId: tx?.goalId ? String(tx.goalId) : null,
        recurringId: tx?.recurringId ? String(tx.recurringId) : null,
        createdAt: isSafeInt(tx?.createdAt) ? tx.createdAt : Date.now(),
        updatedAt: isSafeInt(tx?.updatedAt) ? tx.updatedAt : Date.now(),
      }))
    : [];

  const budgets = {};
  if (isPlainObject(raw.budgets)) {
    for (const [ym, entry] of Object.entries(raw.budgets)) {
      if (UNSAFE_OBJECT_KEYS.has(ym) || !isPlainObject(entry)) continue;
      const catLimits = {};
      if (isPlainObject(entry.categoryLimits)) {
        for (const [cid, val] of Object.entries(entry.categoryLimits)) {
          if (UNSAFE_OBJECT_KEYS.has(cid)) continue;
          catLimits[cid] = val;
        }
      }
      budgets[ym] = {
        overallLimit: entry.overallLimit ?? 0,
        categoryLimits: catLimits,
      };
    }
  }

  const goals = Array.isArray(raw.goals)
    ? raw.goals.map((g) => ({
        id: String(g?.id || ''),
        name: String(g?.name || ''),
        targetAmount: g?.targetAmount,
        initialSaved: g?.initialSaved ?? 0,
        ...(g?.mergedTransfers !== undefined
          ? {
              mergedTransfers: Array.isArray(g.mergedTransfers)
                ? g.mergedTransfers.map((t) => ({
                    id: String(t?.id || ''),
                    amount: t?.amount,
                    date: String(t?.date || ''),
                    comment: typeof t?.comment === 'string' ? t.comment : '',
                  }))
                : g.mergedTransfers,
            }
          : {}),
        manualContributions: Array.isArray(g?.manualContributions)
          ? g.manualContributions.map((c) => ({
              id: String(c?.id || ''),
              amount: c?.amount,
              date: String(c?.date || ''),
              comment: typeof c?.comment === 'string' ? c.comment : '',
            }))
          : [],
        linkedAccountId: g?.linkedAccountId ? String(g.linkedAccountId) : null,
        targetDate: typeof g?.targetDate === 'string' ? g.targetDate : '',
        icon: typeof g?.icon === 'string' && g.icon ? g.icon : 'target',
        color: typeof g?.color === 'string' && g.color ? g.color : '#A69BFF',
        createdAt: isSafeInt(g?.createdAt) ? g.createdAt : Date.now(),
      }))
    : [];

  const recurring = Array.isArray(raw.recurring)
    ? raw.recurring.map((r) => ({
        id: String(r?.id || ''),
        title: String(r?.title || ''),
        kind: ['subscription', 'installment', 'loan', 'tuition', 'other'].includes(r?.kind) ? r.kind : 'other',
        amount: r?.amount,
        type: r?.type === 'income' ? 'income' : 'expense',
        categoryId: String(r?.categoryId || ''),
        accountId: String(r?.accountId || ''),
        frequency: ['weekly', 'monthly', 'quarterly', 'yearly'].includes(r?.frequency) ? r.frequency : 'monthly',
        anchorDay: Number.isInteger(r?.anchorDay) && r.anchorDay >= 1 && r.anchorDay <= 31
          ? r.anchorDay
          : (isValidLocalDate(r?.nextDueDate) ? Number(r.nextDueDate.slice(8, 10)) : 1),
        nextDueDate: String(r?.nextDueDate || ''),
        lastPaidDate: r?.lastPaidDate ? String(r.lastPaidDate) : null,
        active: r?.active !== undefined ? Boolean(r.active) : true,
        comment: typeof r?.comment === 'string' ? r.comment : '',
        createdAt: isSafeInt(r?.createdAt) ? r.createdAt : Date.now(),
      }))
    : [];

  return {
    schemaVersion: SCHEMA_VERSION,
    onboardingCompleted: Boolean(raw.onboardingCompleted),
    settings,
    accounts,
    categories: rawCategories,
    transactions,
    budgets,
    goals,
    recurring,
  };
}

export function validateState(state) {
  const errors = [];
  if (!isPlainObject(state)) {
    return { valid: false, errors: ['Состояние должно быть объектом'] };
  }
  if (state.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`Неверная версия схемы: ожидается ${SCHEMA_VERSION}`);
  }
  if (!isPlainObject(state.settings)) {
    errors.push('Отсутствует раздел настроек');
  } else {
    const code = typeof state.settings.currencyCode === 'string' ? state.settings.currencyCode.trim() : '';
    const sym = typeof state.settings.currencySymbol === 'string' ? state.settings.currencySymbol.trim() : '';
    if (!code) {
      errors.push('Не указан код валюты профиля');
    } else if (!sym) {
      errors.push(`Не указан символ для валюты ${code}`);
    } else if (Object.hasOwn(CURRENCY_SYMBOLS, code) && CURRENCY_SYMBOLS[code] !== sym) {
      errors.push(`Несоответствие кода валюты (${code}) и символа (${sym})`);
    }
  }

  if (!Array.isArray(state.accounts)) {
    errors.push('Список счетов должен быть массивом');
  }
  if (!Array.isArray(state.categories)) {
    errors.push('Список категорий должен быть массивом');
  }
  if (!Array.isArray(state.transactions)) {
    errors.push('Список операций должен быть массивом');
  }
  if (!isPlainObject(state.budgets)) {
    errors.push('Раздел бюджетов должен быть объектом');
  }
  if (!Array.isArray(state.goals)) {
    errors.push('Список целей должен быть массивом');
  }
  if (!Array.isArray(state.recurring)) {
    errors.push('Список регулярных платежей должен быть массивом');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const accountIds = new Set();
  for (const acc of state.accounts) {
    if (!acc?.id || typeof acc.id !== 'string') {
      errors.push('Счёт без корректного идентификатора');
      continue;
    }
    if (accountIds.has(acc.id)) errors.push(`Дубликат ID счёта: ${acc.id}`);
    accountIds.add(acc.id);
    if (!acc.name || typeof acc.name !== 'string') {
      errors.push(`Счёт ${acc.id} без названия`);
    }
    if (!isSafeInt(acc.initialBalance)) {
      errors.push(`Некорректный начальный баланс счёта ${acc.id}`);
    }
  }

  const categoryIds = new Set();
  const categoryMap = new Map();
  for (const cat of state.categories) {
    if (!cat?.id || typeof cat.id !== 'string') {
      errors.push('Категория без корректного идентификатора');
      continue;
    }
    if (categoryIds.has(cat.id)) errors.push(`Дубликат ID категории: ${cat.id}`);
    categoryIds.add(cat.id);
    categoryMap.set(cat.id, cat);
    if (!cat.name || typeof cat.name !== 'string') {
      errors.push(`Категория ${cat.id} без названия`);
    }
    if (cat.type !== 'expense' && cat.type !== 'income') {
      errors.push(`Неверный тип категории ${cat.id}`);
    }
  }

  const goalIds = new Set();
  for (const goal of state.goals) {
    if (!goal?.id || typeof goal.id !== 'string') {
      errors.push('Цель без идентификатора');
      continue;
    }
    if (goalIds.has(goal.id)) errors.push(`Дубликат ID цели: ${goal.id}`);
    goalIds.add(goal.id);
    if (!goal.name || typeof goal.name !== 'string') {
      errors.push(`Цель ${goal.id} без названия`);
    }
    if (!isSafeInt(goal.targetAmount) || goal.targetAmount <= 0) {
      errors.push(`Некорректная целевая сумма цели ${goal.id}`);
    }
    if (!isSafeInt(goal.initialSaved) || goal.initialSaved < 0) {
      errors.push(`Некорректная начальная сумма цели ${goal.id}`);
    }
    if (goal.linkedAccountId !== null && !accountIds.has(goal.linkedAccountId)) {
      errors.push(`Цель ${goal.id} ссылается на несуществующий счёт ${goal.linkedAccountId}`);
    }
    if (goal.targetDate && !isValidLocalDate(goal.targetDate)) {
      errors.push(`Некорректная дата цели ${goal.id}: ${goal.targetDate}`);
    }
    if (goal.mergedTransfers !== undefined) {
      if (!Array.isArray(goal.mergedTransfers)) {
        errors.push(`Некорректная история переводов цели ${goal.id}`);
      } else {
        const mergedIds = new Set();
        for (const t of goal.mergedTransfers) {
          if (!t?.id || typeof t.id !== 'string' || mergedIds.has(t.id) ||
              !isSafeInt(t.amount) || t.amount === 0 || !isValidLocalDate(t.date) ||
              typeof t.comment !== 'string') {
            errors.push(`Некорректная история переводов цели ${goal.id}`);
            break;
          }
          mergedIds.add(t.id);
        }
      }
    }
    if (!Array.isArray(goal.manualContributions)) {
      errors.push(`Некорректная история пополнений цели ${goal.id}`);
    } else {
      const contribIds = new Set();
      for (const c of goal.manualContributions) {
        if (!c?.id || typeof c.id !== 'string' || contribIds.has(c.id) ||
            !isSafeInt(c.amount) || c.amount <= 0 || !isValidLocalDate(c.date) ||
            (c.comment !== undefined && typeof c.comment !== 'string')) {
          errors.push(`Некорректное пополнение в цели ${goal.id}`);
        } else {
          contribIds.add(c.id);
        }
      }
    }
  }

  const recurringIds = new Set();
  for (const rec of state.recurring) {
    if (!rec?.id || typeof rec.id !== 'string') {
      errors.push('Регулярный платёж без идентификатора');
      continue;
    }
    if (recurringIds.has(rec.id)) errors.push(`Дубликат ID регулярного платежа: ${rec.id}`);
    recurringIds.add(rec.id);
    if (!rec.title || typeof rec.title !== 'string') {
      errors.push(`Регулярный платёж ${rec.id} без названия`);
    }
    if (!isSafeInt(rec.amount) || rec.amount <= 0) {
      errors.push(`Некорректная сумма регулярного платежа ${rec.id}`);
    }
    if (rec.type !== 'expense' && rec.type !== 'income') {
      errors.push(`Неверный тип регулярного платежа ${rec.id}`);
    }
    if (!['subscription', 'installment', 'loan', 'tuition', 'other'].includes(rec.kind)) {
      errors.push(`Неверный вид регулярного платежа ${rec.id}`);
    }
    if (!['weekly', 'monthly', 'quarterly', 'yearly'].includes(rec.frequency)) {
      errors.push(`Неверная периодичность регулярного платежа ${rec.id}`);
    }
    if (!accountIds.has(rec.accountId)) {
      errors.push(`Регулярный платёж ${rec.id} ссылается на несуществующий счёт`);
    }
    if (!categoryIds.has(rec.categoryId)) {
      errors.push(`Регулярный платёж ${rec.id} ссылается на несуществующую категорию`);
    } else if ((rec.type === 'expense' || rec.type === 'income') && categoryMap.get(rec.categoryId).type !== rec.type) {
      errors.push(`Категория регулярного платежа ${rec.id} не соответствует его типу`);
    }
    if (!isValidLocalDate(rec.nextDueDate)) {
      errors.push(`Некорректная дата следующего платежа ${rec.id}`);
    }
    if (rec.lastPaidDate !== null && rec.lastPaidDate !== undefined && !isValidLocalDate(rec.lastPaidDate)) {
      errors.push(`Некорректная дата последней оплаты ${rec.id}`);
    }
  }

  const txIds = new Set();
  for (const tx of state.transactions) {
    if (!tx?.id || typeof tx.id !== 'string') {
      errors.push('Операция без идентификатора');
      continue;
    }
    if (txIds.has(tx.id)) errors.push(`Дубликат ID операции: ${tx.id}`);
    txIds.add(tx.id);
    if (tx.mbank !== undefined && !validBankMeta(tx.mbank)) {
      errors.push('Некорректные данные банковской операции');
    }
    if (!['expense', 'income', 'transfer'].includes(tx.type)) {
      errors.push(`Неверный тип операции ${tx.id}`);
    }
    if (!isSafeInt(tx.amount) || tx.amount <= 0) {
      errors.push(`Некорректная сумма операции ${tx.id}`);
    }
    if (!accountIds.has(tx.accountId)) {
      errors.push(`Операция ${tx.id} ссылается на несуществующий счёт ${tx.accountId}`);
    }
    if (tx.type === 'transfer') {
      if (!tx.toAccountId || !accountIds.has(tx.toAccountId)) {
        errors.push(`Перевод ${tx.id} ссылается на несуществующий счёт получателя`);
      } else if (tx.toAccountId === tx.accountId) {
        errors.push(`Перевод ${tx.id} указан на тот же самый счёт`);
      }
    } else {
      if (!tx.categoryId || !categoryMap.has(tx.categoryId)) {
        errors.push(`Операция ${tx.id} ссылается на несуществующую категорию ${tx.categoryId}`);
      } else if (categoryMap.get(tx.categoryId).type !== tx.type) {
        errors.push(`Категория операции ${tx.id} не соответствует её типу`);
      }
    }
    if (!isValidLocalDate(tx.date)) {
      errors.push(`Некорректная дата операции ${tx.id}: ${tx.date}`);
    }
    if (tx.time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(tx.time)) {
      errors.push(`Некорректное время операции ${tx.id}: ${tx.time}`);
    }
    if (tx.goalId !== null && tx.goalId !== undefined && !goalIds.has(tx.goalId)) {
      errors.push(`Операция ${tx.id} ссылается на несуществующую цель ${tx.goalId}`);
    }
    if (tx.recurringId !== null && tx.recurringId !== undefined && !recurringIds.has(tx.recurringId)) {
      errors.push(`Операция ${tx.id} ссылается на несуществующий регулярный платёж ${tx.recurringId}`);
    }
  }

  for (const [ym, entry] of Object.entries(state.budgets)) {
    if (!isValidYearMonth(ym)) {
      errors.push(`Некорректный месяц бюджета: ${ym}`);
      continue;
    }
    if (!isPlainObject(entry) || !isSafeInt(entry.overallLimit) || entry.overallLimit < 0) {
      errors.push(`Некорректный общий лимит бюджета за ${ym}`);
      continue;
    }
    if (!isPlainObject(entry.categoryLimits)) {
      errors.push(`Некорректные лимиты категорий за ${ym}`);
      continue;
    }
    for (const [cid, limit] of Object.entries(entry.categoryLimits)) {
      if (!categoryIds.has(cid)) {
        errors.push(`Бюджет за ${ym} содержит несуществующую категорию ${cid}`);
      }
      if (!isSafeInt(limit) || limit < 0) {
        errors.push(`Некорректный лимит категории ${cid} за ${ym}`);
      }
    }
  }

  // Verify aggregate totals fit within JS safe integer bounds so balances/analytics never overflow at render time.
  if (errors.length === 0) {
    const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
    const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
    const inSafeRange = (val) => val >= MIN_SAFE && val <= MAX_SAFE;

    const accStats = new Map();
    for (const acc of state.accounts) {
      accStats.set(acc.id, {
        initial: BigInt(acc.initialBalance),
        income: 0n,
        expense: 0n,
        transfersIn: 0n,
        transfersOut: 0n,
        archived: Boolean(acc.archived),
      });
    }
    let totalIncomeAll = 0n;
    let totalExpenseAll = 0n;
    for (const tx of state.transactions) {
      const amt = BigInt(tx.amount);
      const src = accStats.get(tx.accountId);
      if (tx.type === 'income') {
        if (src) src.income += amt;
        totalIncomeAll += amt;
      } else if (tx.type === 'expense') {
        if (src) src.expense += amt;
        totalExpenseAll += amt;
      } else if (tx.type === 'transfer') {
        if (src) src.transfersOut += amt;
        const dst = accStats.get(tx.toAccountId);
        if (dst) dst.transfersIn += amt;
      }
    }
    let activeBalanceTotal = 0n;
    let allBalanceTotal = 0n;
    let overflowed = !inSafeRange(totalIncomeAll) || !inSafeRange(totalExpenseAll);
    for (const st of accStats.values()) {
      const bal = st.initial + st.income - st.expense + st.transfersIn - st.transfersOut;
      if (
        !inSafeRange(st.income) || !inSafeRange(st.expense) ||
        !inSafeRange(st.transfersIn) || !inSafeRange(st.transfersOut) ||
        !inSafeRange(bal)
      ) {
        overflowed = true;
        break;
      }
      allBalanceTotal += bal;
      if (!st.archived) activeBalanceTotal += bal;
    }
    if (!inSafeRange(allBalanceTotal) || !inSafeRange(activeBalanceTotal)) {
      overflowed = true;
    }
    if (!overflowed) {
      for (const goal of state.goals) {
        let gSum = BigInt(goal.initialSaved);
        for (const t of goal.mergedTransfers || []) gSum += BigInt(t.amount);
        for (const c of goal.manualContributions || []) gSum += BigInt(c.amount);
        if (goal.linkedAccountId) {
          const mergedIds = new Set((goal.mergedTransfers || []).map((t) => t.id));
          for (const tx of state.transactions) {
            if (tx.goalId !== goal.id || tx.type !== 'transfer' || mergedIds.has(tx.id)) continue;
            if (tx.toAccountId === goal.linkedAccountId) gSum += BigInt(tx.amount);
            else if (tx.accountId === goal.linkedAccountId) gSum -= BigInt(tx.amount);
          }
        }
        if (!inSafeRange(gSum)) {
          overflowed = true;
          break;
        }
      }
    }
    if (overflowed) {
      errors.push('Суммарный баланс или итог операций выходит за пределы безопасного диапазона вычислений');
    }
  }

  return { valid: errors.length === 0, errors };
}

function resolveStorage(storage) {
  if (storage) return storage;
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  throw new Error('localStorage недоступен в текущей среде');
}

export function isDemoMode(storage) {
  const store = resolveStorage(storage);
  return store.getItem(DEMO_FLAG_KEY) === '1';
}

export function loadState(storage) {
  const store = resolveStorage(storage);
  const demo = isDemoMode(store);
  let primaryKey = demo ? DEMO_STORAGE_KEY : STORAGE_KEY;
  let rawText = store.getItem(primaryKey);

  // Migrate v1 key if present when v2 is empty
  if (!demo && rawText === null) {
    const legacyV1 = store.getItem(LEGACY_STORAGE_KEY_V1);
    if (legacyV1 !== null) {
      primaryKey = LEGACY_STORAGE_KEY_V1;
      rawText = legacyV1;
    }
  }

  if (rawText === null) {
    if (demo) {
      const demoState = createDemoState();
      saveState(demoState, store, { forceDemo: true });
      return { state: demoState, recoveryNotice: null, isDemo: true };
    }
    return { state: createDefaultState(), recoveryNotice: null, isDemo: false };
  }

  try {
    const parsed = JSON.parse(rawText);
    // Migration supplies defaults for legacy data. Never default away a broken v2 section or wrong v1 collection type.
    if (parsed?.schemaVersion === SCHEMA_VERSION || (primaryKey === STORAGE_KEY && parsed?.schemaVersion == null)) {
      const original = validateState(parsed);
      if (!original.valid) throw new Error(original.errors[0]);
    } else {
      validatePreMigrationStructure(parsed);
    }
    const migrated = migrateState(parsed);
    const check = validateState(migrated);
    if (!check.valid) {
      throw new Error(check.errors.join('; '));
    }
    return { state: migrated, recoveryNotice: null, isDemo: demo };
  } catch (err) {
    let stamp = Date.now();
    while (store.getItem(RECOVERY_PREFIX + stamp) !== null) stamp++;
    const backupKey = RECOVERY_PREFIX + stamp;
    let backedUp = false;
    try {
      store.setItem(backupKey, rawText);
      backedUp = store.getItem(backupKey) === rawText;
      if (backedUp) store.removeItem(primaryKey);
    } catch {
      // Keep the original in place when there is no space for a copy.
    }
    const notice = `Не удалось прочитать ${demo ? 'демонстрационные' : 'личные'} данные. ${err.message}. ` +
      (backedUp ? `Исходные данные сохранены в ${backupKey}.` : 'Не удалось создать аварийную копию. Скачайте исходные данные перед продолжением.');
    if (demo) {
      store.removeItem(DEMO_FLAG_KEY);
      // Load under the same lock, before the session takes its new personal snapshot.
      const personal = loadState(store);
      return { ...personal, recoveryNotice: [notice, personal.recoveryNotice].filter(Boolean).join(' ') };
    }
    // Never pair an empty profile with a snapshot of a still-readable v1 fallback.
    if (backedUp && primaryKey === STORAGE_KEY && store.getItem(STORAGE_KEY) === null &&
        store.getItem(LEGACY_STORAGE_KEY_V1) !== null) {
      const legacy = loadState(store);
      return { ...legacy, recoveryNotice: [notice, legacy.recoveryNotice || 'Открыт профиль предыдущей версии.'].join(' ') };
    }
    return {
      state: createDefaultState(),
      recoveryNotice: notice,
      recoveryRaw: rawText,
      recoveryBackedUp: backedUp,
      isDemo: false,
    };
  }
}

export function saveState(state, storage, { forceDemo = false, expectedDemo } = {}) {
  const store = resolveStorage(storage);
  if (!forceDemo && expectedDemo !== undefined && isDemoMode(store) !== expectedDemo) {
    return {
      ok: false,
      errorCode: 'MODE_MISMATCH',
      message: 'Режим профиля изменился. Повторите действие.',
    };
  }
  const check = validateState(state);
  if (!check.valid) {
    return {
      ok: false,
      errorCode: 'VALIDATION_ERROR',
      message: `Ошибка целостности данных: ${check.errors[0]}`,
    };
  }

  const key = forceDemo || isDemoMode(store) ? DEMO_STORAGE_KEY : STORAGE_KEY;
  let serialized;
  try {
    serialized = JSON.stringify(state);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'SERIALIZATION_ERROR',
      message: `Не удалось сериализовать данные: ${err.message}`,
    };
  }

  try {
    store.setItem(key, serialized);
    return { ok: true, key, bytes: serialized.length * 2 };
  } catch (err) {
    const isQuota =
      err?.name === 'QuotaExceededError' ||
      err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err?.code === 22 ||
      err?.code === 1014;
    if (isQuota) {
      return {
        ok: false,
        errorCode: 'QUOTA_EXCEEDED',
        message: 'Недостаточно места в локальном хранилище браузера. Скачайте резервную копию и освободите память.',
      };
    }
    return {
      ok: false,
      errorCode: 'STORAGE_WRITE_ERROR',
      message: `Не удалось сохранить данные локально: ${err?.message || 'неизвестная ошибка'}`,
    };
  }
}

export function createDemoState(todayYMD = getTodayLocalYMD()) {
  const base = createDefaultState();
  const currentYM = todayYMD.slice(0, 7);
  const prevYM = shiftMonth(currentYM, -1);
  const prev2YM = shiftMonth(currentYM, -2);
  const nowTs = Date.now();

  base.onboardingCompleted = true;
  base.settings.userName = 'Демо-профиль';
  base.settings.recentCategoryIds = [
    'cat_exp_groceries',
    'cat_exp_cafe',
    'cat_exp_transport',
    'cat_inc_salary',
  ];

  base.accounts = [
    { id: 'demo_acc_mbank', name: 'MBank', type: 'mbank', initialBalance: 1850000, color: '#5DD6A0', icon: 'smartphone', archived: false, createdAt: nowTs - 100000 },
    { id: 'demo_acc_cash', name: 'Наличные', type: 'cash', initialBalance: 640000, color: '#F5B942', icon: 'wallet', archived: false, createdAt: nowTs - 90000 },
    { id: 'demo_acc_card', name: 'Банковская карта', type: 'card', initialBalance: 1200000, color: '#60A5FA', icon: 'card', archived: false, createdAt: nowTs - 80000 },
    { id: 'demo_acc_savings', name: 'Накопительный счёт', type: 'savings', initialBalance: 5500000, color: '#A69BFF', icon: 'piggy', archived: false, createdAt: nowTs - 70000 },
  ];

  base.goals = [
    {
      id: 'demo_goal_laptop',
      name: 'Новый ноутбук',
      targetAmount: 12000000,
      initialSaved: 5500000,
      manualContributions: [],
      linkedAccountId: 'demo_acc_savings',
      targetDate: `${shiftMonth(currentYM, 4)}-15`,
      icon: 'laptop',
      color: '#A69BFF',
      createdAt: nowTs - 60000,
    },
    {
      id: 'demo_goal_cushion',
      name: 'Финансовая подушка',
      targetAmount: 25000000,
      initialSaved: 4000000,
      manualContributions: [
        { id: 'demo_gc_1', amount: 1500000, date: `${prevYM}-20`, comment: 'Отложено с премии' },
      ],
      linkedAccountId: null,
      targetDate: `${shiftMonth(currentYM, 10)}-01`,
      icon: 'shield',
      color: '#5DD6A0',
      createdAt: nowTs - 50000,
    },
  ];

  const todayDay = Number(todayYMD.slice(8, 10));
  const safeDay = (ym, d) => {
    const candidate = `${ym}-${String(Math.min(d, 28)).padStart(2, '0')}`;
    return candidate > todayYMD && ym === currentYM ? todayYMD : candidate;
  };

  base.recurring = [
    {
      id: 'demo_rec_internet',
      title: 'Домашний интернет Акнет',
      kind: 'subscription',
      amount: 145000,
      type: 'expense',
      categoryId: 'cat_exp_telecom',
      accountId: 'demo_acc_mbank',
      frequency: 'monthly',
      anchorDay: 10,
      nextDueDate: addDaysLocal(todayYMD, 2),
      lastPaidDate: `${prevYM}-10`,
      active: true,
      comment: 'Тариф 100 Мбит/с',
      createdAt: nowTs - 40000,
    },
    {
      id: 'demo_rec_tuition',
      title: 'Курсы английского',
      kind: 'tuition',
      amount: 550000,
      type: 'expense',
      categoryId: 'cat_exp_education',
      accountId: 'demo_acc_card',
      frequency: 'monthly',
      anchorDay: 15,
      nextDueDate: addDaysLocal(todayYMD, 6),
      lastPaidDate: `${prevYM}-15`,
      active: true,
      comment: 'Ежемесячный платёж',
      createdAt: nowTs - 35000,
    },
  ];

  const txs = [
    // Two months ago
    { id: 'demo_tx_1', type: 'income', amount: 7500000, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_inc_salary', date: `${prev2YM}-05`, time: '10:15', comment: 'Зарплата', goalId: null, recurringId: null },
    { id: 'demo_tx_2', type: 'expense', amount: 1800000, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_exp_home', date: `${prev2YM}-07`, time: '14:20', comment: 'Коммунальные услуги и аренда', goalId: null, recurringId: null },
    { id: 'demo_tx_3', type: 'expense', amount: 980000, accountId: 'demo_acc_card', toAccountId: null, categoryId: 'cat_exp_groceries', date: `${prev2YM}-12`, time: '19:10', comment: 'Супермаркет Фрунзе', goalId: null, recurringId: null },
    { id: 'demo_tx_4', type: 'expense', amount: 420000, accountId: 'demo_acc_cash', toAccountId: null, categoryId: 'cat_exp_cafe', date: `${prev2YM}-18`, time: '13:30', comment: 'Обед с коллегами', goalId: null, recurringId: null },
    // Previous month
    { id: 'demo_tx_5', type: 'income', amount: 7800000, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_inc_salary', date: `${prevYM}-05`, time: '09:50', comment: 'Зарплата', goalId: null, recurringId: null },
    { id: 'demo_tx_6', type: 'income', amount: 1250000, accountId: 'demo_acc_card', toAccountId: null, categoryId: 'cat_inc_freelance', date: `${prevYM}-14`, time: '17:00', comment: 'Дизайн макета', goalId: null, recurringId: null },
    { id: 'demo_tx_7', type: 'expense', amount: 1850000, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_exp_home', date: `${prevYM}-08`, time: '11:45', comment: 'Аренда и свет', goalId: null, recurringId: null },
    { id: 'demo_tx_8', type: 'expense', amount: 1120050, accountId: 'demo_acc_card', toAccountId: null, categoryId: 'cat_exp_groceries', date: `${prevYM}-11`, time: '18:35', comment: 'Продукты на неделю', goalId: null, recurringId: null },
    { id: 'demo_tx_9', type: 'expense', amount: 340000, accountId: 'demo_acc_cash', toAccountId: null, categoryId: 'cat_exp_transport', date: `${prevYM}-16`, time: '08:40', comment: 'Такси и проезд', goalId: null, recurringId: null },
    { id: 'demo_tx_10', type: 'transfer', amount: 1500000, accountId: 'demo_acc_mbank', toAccountId: 'demo_acc_savings', categoryId: null, date: `${prevYM}-18`, time: '12:00', comment: 'Пополнение на ноутбук', goalId: 'demo_goal_laptop', recurringId: null },
    { id: 'demo_tx_11', type: 'expense', amount: 550000, accountId: 'demo_acc_card', toAccountId: null, categoryId: 'cat_exp_education', date: `${prevYM}-21`, time: '16:15', comment: 'Курсы английского', goalId: null, recurringId: 'demo_rec_tuition' },
    // Current month
    { id: 'demo_tx_12', type: 'income', amount: 8200000, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_inc_salary', date: safeDay(currentYM, 1), time: '10:05', comment: 'Зарплата за месяц', goalId: null, recurringId: null },
    { id: 'demo_tx_13', type: 'expense', amount: 645000, accountId: 'demo_acc_card', toAccountId: null, categoryId: 'cat_exp_groceries', date: addDaysLocal(todayYMD, -3), time: '19:40', comment: 'Продукты Глобус', goalId: null, recurringId: null },
    { id: 'demo_tx_14', type: 'expense', amount: 195000, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_exp_cafe', date: addDaysLocal(todayYMD, -2), time: '13:15', comment: 'Кофе и ланч', goalId: null, recurringId: null },
    { id: 'demo_tx_15', type: 'expense', amount: 120000, accountId: 'demo_acc_cash', toAccountId: null, categoryId: 'cat_exp_transport', date: addDaysLocal(todayYMD, -1), time: '09:10', comment: 'Яндекс Go', goalId: null, recurringId: null },
    { id: 'demo_tx_16', type: 'transfer', amount: 1000000, accountId: 'demo_acc_mbank', toAccountId: 'demo_acc_savings', categoryId: null, date: addDaysLocal(todayYMD, -1), time: '18:00', comment: 'В копилку на ноутбук', goalId: 'demo_goal_laptop', recurringId: null },
    { id: 'demo_tx_17', type: 'expense', amount: 315075, accountId: 'demo_acc_mbank', toAccountId: null, categoryId: 'cat_exp_groceries', date: todayYMD, time: '12:20', comment: 'Овощи и молочка', goalId: null, recurringId: null },
    { id: 'demo_tx_18', type: 'expense', amount: 89000, accountId: 'demo_acc_card', toAccountId: null, categoryId: 'cat_exp_subscriptions', date: todayYMD, time: '08:00', comment: 'Музыка и облако', goalId: null, recurringId: null },
  ];

  // Ensure dates don't exceed today if todayDay === 1
  base.transactions = txs.map((tx, idx) => ({
    ...tx,
    date: tx.date > todayYMD ? todayYMD : tx.date,
    createdAt: nowTs - (30 - idx) * 1000,
    updatedAt: nowTs - (30 - idx) * 1000,
  }));
  // Keep tx_12 clean on day <= todayDay
  if (todayDay >= 1) {
    base.transactions[11].date = `${currentYM}-01`;
  }

  base.budgets = {
    [currentYM]: {
      overallLimit: 5000000,
      categoryLimits: {
        cat_exp_groceries: 1500000,
        cat_exp_cafe: 600000,
        cat_exp_transport: 500000,
      },
    },
  };

  return base;
}

// All browser reads that may recover data and all writes share this lock.
export function createStorageSession(store, locks) {
  let snapshot;
  let revision = 0;
  let unprotectedRaw;
  function readSnapshot() {
    const demo = isDemoMode(store);
    const raw = demo ? store.getItem(DEMO_STORAGE_KEY)
      : store.getItem(STORAGE_KEY) ?? store.getItem(LEGACY_STORAGE_KEY_V1);
    return { demo, raw };
  }
  async function run(operation, initial = false, { expectedRevision = revision, expectedDemo, verifiedCopy } = {}) {
    if (!locks) throw new Error('Для безопасной записи откройте приложение в браузере с Web Locks через HTTPS или localhost.');
    return locks.request(STORAGE_KEY, () => {
      const current = readSnapshot();
      if (!initial && (!snapshot || expectedRevision !== revision || current.demo !== snapshot.demo || current.raw !== snapshot.raw)) {
        throw new Error('Данные изменились. Обновите страницу и повторите действие.');
      }
      if (!initial && expectedDemo !== undefined && current.demo !== expectedDemo) {
        throw new Error('Режим профиля изменился. Повторите действие.');
      }
      if (!initial && unprotectedRaw !== undefined && verifiedCopy !== unprotectedRaw && operation !== enableDemoMode) {
        throw new Error('Сначала сохраните и проверьте аварийную копию профиля.');
      }
      const result = operation(store);
      if (result?.recoveryBackedUp === false) unprotectedRaw = result.recoveryRaw;
      else if (result?.ok !== false) unprotectedRaw = undefined;
      const latest = readSnapshot();
      if (initial || latest.demo !== current.demo || latest.raw !== current.raw) revision++;
      snapshot = latest;
      return result;
    });
  }
  return {
    get revision() { return revision; },
    quotaBytes: 5 * 1024 * 1024,
    load: () => run(loadState, true),
    write: (operation, options) => run(operation, false, options),
    getStore: () => store,
    getUsageInfo: () => getStorageUsageInfo(store),
  };
}

export function enableDemoMode(storage) {
  const store = resolveStorage(storage);
  const demoState = createDemoState();
  const res = saveState(demoState, store, { forceDemo: true });
  if (res.ok) store.setItem(DEMO_FLAG_KEY, '1');
  return { ...res, state: demoState };
}

export function disableDemoMode(storage) {
  const store = resolveStorage(storage);
  store.removeItem(DEMO_FLAG_KEY);
  return loadState(store);
}

export function getRecoveryKeys(storage) {
  const store = resolveStorage(storage);
  return Array.from({ length: store.length }, (_, i) => store.key(i))
    .filter((key) => key?.startsWith(RECOVERY_PREFIX));
}

export function getRecoveryArchive(storage) {
  const store = resolveStorage(storage);
  const keys = getRecoveryKeys(store).sort();
  if (!keys.length) return null;
  return JSON.stringify(Object.fromEntries(keys.map(key => [key, store.getItem(key)])));
}

export function resetPersonalData(storage, verifiedArchive = null) {
  const store = resolveStorage(storage);
  if (isDemoMode(store)) {
    const reset = enableDemoMode(store);
    if (!reset.ok) throw new Error(reset.message);
    return reset.state;
  }
  if (getRecoveryArchive(store) !== verifiedArchive) {
    throw new Error('Проверьте актуальную аварийную копию перед удалением данных.');
  }
  for (const key of getRecoveryKeys(store)) store.removeItem(key);
  store.removeItem(DEMO_FLAG_KEY);
  store.removeItem(DEMO_STORAGE_KEY);
  store.removeItem(STORAGE_KEY);
  store.removeItem(LEGACY_STORAGE_KEY_V1);
  return createDefaultState();
}

export function getStorageUsageInfo(storage) {
  const store = resolveStorage(storage);
  let totalChars = 0;
  let itemCount = 0;
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (!key) continue;
    if (key.startsWith('pf_')) {
      const val = store.getItem(key) || '';
      totalChars += key.length + val.length;
      itemCount += 1;
    }
  }
  const usedBytes = totalChars * 2; // UTF-16 code units in DOM localStorage
  const quotaBytes = 5 * 1024 * 1024; // Typical 5 MiB browser localStorage quota
  const percentUsed = Math.min(100, Math.round((usedBytes / quotaBytes) * 100));
  return { usedBytes, itemCount, quotaBytes, percentUsed };
}
