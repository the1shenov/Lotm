// Core monetary arithmetic (integer tyiyns only, zero float money math)
// and local-timezone calendar utilities.

export const MAX_AMOUNT_TYIYN = 99_999_999_999_900; // 999,999,999,999.00

export const MONTH_NAMES_RU = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

export const MONTH_NAMES_GENITIVE_RU = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

export const MONTH_NAMES_SHORT_RU = [
  'Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн',
  'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек',
];

export const WEEKDAY_SHORT_MON_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const WEEKDAY_SHORT_SUN_RU = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
export const WEEKDAY_FULL_RU = [
  'воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота',
];

export function assertSafeInteger(value, label = 'Значение') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new RangeError(`${label} выходит за пределы безопасного диапазона целых чисел`);
  }
  return value;
}

export function safeAdd(a, b) {
  assertSafeInteger(a, 'Слагаемое A');
  assertSafeInteger(b, 'Слагаемое B');
  const sum = BigInt(a) + BigInt(b);
  if (sum > BigInt(Number.MAX_SAFE_INTEGER) || sum < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError('Переполнение безопасного диапазона целых чисел при сложении');
  }
  return Number(sum);
}

export function safeSub(a, b) {
  assertSafeInteger(a, 'Уменьшаемое');
  assertSafeInteger(b, 'Вычитаемое');
  const diff = BigInt(a) - BigInt(b);
  if (diff > BigInt(Number.MAX_SAFE_INTEGER) || diff < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError('Переполнение безопасного диапазона целых чисел при вычитании');
  }
  return Number(diff);
}

export function safeSum(values) {
  let total = 0n;
  for (const val of values) {
    assertSafeInteger(val, 'Элемент суммы');
    total += BigInt(val);
    if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new RangeError('Переполнение безопасного диапазона целых чисел при суммировании');
    }
  }
  return Number(total);
}

export function divideTyiynRounded(numerator, denominator) {
  assertSafeInteger(numerator, 'Числитель');
  assertSafeInteger(denominator, 'Знаменатель');
  if (denominator === 0) {
    throw new RangeError('Деление на ноль недопустимо');
  }
  const num = BigInt(numerator);
  const den = BigInt(denominator);
  const negative = (num < 0n) !== (den < 0n);
  const absNum = num < 0n ? -num : num;
  const absDen = den < 0n ? -den : den;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const roundedAbs = remainder * 2n >= absDen ? quotient + 1n : quotient;
  const result = negative ? -roundedAbs : roundedAbs;
  if (result > BigInt(Number.MAX_SAFE_INTEGER) || result < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError('Результат деления выходит за пределы безопасного диапазона');
  }
  return Number(result);
}

// Derived percentages can exceed the safe range even when both amounts are valid.
// Return the same unavailable value used for an undefined ratio.
function safeBasisPoints(value) {
  const bps = Number(value);
  return Number.isSafeInteger(bps) ? bps : null;
}

export function calcBasisPoints(part, whole) {
  assertSafeInteger(part, 'Часть');
  assertSafeInteger(whole, 'Целое');
  if (whole === 0) return null;
  const scaled = BigInt(part) * 10000n;
  const den = BigInt(whole);
  const negative = (scaled < 0n) !== (den < 0n);
  const absNum = scaled < 0n ? -scaled : scaled;
  const absDen = den < 0n ? -den : den;
  const q = absNum / absDen;
  const r = absNum % absDen;
  const roundedAbs = r * 2n >= absDen ? q + 1n : q;
  const signed = negative ? -roundedAbs : roundedAbs;
  return safeBasisPoints(signed);
}

export function calcPercentChange(current, previous) {
  assertSafeInteger(current, 'Текущее значение');
  assertSafeInteger(previous, 'Предыдущее значение');
  if (previous === 0) return null;
  const diff = BigInt(current) - BigInt(previous);
  const absPrev = BigInt(previous) < 0n ? -BigInt(previous) : BigInt(previous);
  const scaled = diff * 10000n;
  const negative = scaled < 0n;
  const absScaled = negative ? -scaled : scaled;
  const q = absScaled / absPrev;
  const r = absScaled % absPrev;
  const roundedAbs = r * 2n >= absPrev ? q + 1n : q;
  const result = negative ? -roundedAbs : roundedAbs;
  return safeBasisPoints(result);
}

export function formatBasisPoints(bps, { showSign = false, decimals = 1 } = {}) {
  if (bps === null || bps === undefined) return '—';
  assertSafeInteger(bps, 'Базисные пункты');
  const isNeg = bps < 0;
  let absBps = isNeg ? -BigInt(bps) : BigInt(bps);
  // bps is 1/100 of 1% (e.g. 2500 -> 25.00%)
  let wholePart;
  let fracStr = '';
  if (decimals <= 0) {
    const q = absBps / 100n;
    const r = absBps % 100n;
    wholePart = r >= 50n ? q + 1n : q;
  } else if (decimals === 1) {
    const roundedTenths = (absBps + 5n) / 10n;
    wholePart = roundedTenths / 10n;
    fracStr = `,${String(roundedTenths % 10n)}`;
  } else {
    wholePart = absBps / 100n;
    fracStr = `,${String(absBps % 100n).padStart(2, '0')}`;
  }

  let sign = '';
  if (isNeg && (wholePart > 0n || fracStr.replace(/[,0]/g, '').length > 0)) {
    sign = '\u2212';
  } else if (showSign && !isNeg && (wholePart > 0n || fracStr.replace(/[,0]/g, '').length > 0)) {
    sign = '+';
  }
  return `${sign}${wholePart}${fracStr}%`;
}

export function parseAmountToTyiyn(raw, { allowZero = false, allowNegative = false } = {}) {
  if (raw === null || raw === undefined) {
    throw new Error('Введите сумму');
  }
  const str = String(raw)
    .trim()
    .replace(/[\s\u00A0\u202F']/g, '')
    .replace(/,/g, '.');

  if (!str) {
    throw new Error('Введите сумму');
  }

  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(str);
  if (!match) {
    throw new Error('Некорректный формат суммы');
  }

  const signChar = match[1] || '+';
  const rawIntPart = match[2] || '0';
  const intPart = rawIntPart.replace(/^0+/, '') || '0';
  const fracRaw = match[3] !== undefined ? match[3] : (match[4] || '');

  if (signChar === '-' && !allowNegative) {
    throw new Error('Сумма не может быть отрицательной');
  }
  if (fracRaw.length > 2) {
    throw new Error('Допустимо не более двух знаков после запятой');
  }
  if (intPart.length > 12) {
    throw new Error('Сумма превышает допустимый предел');
  }

  const fracPadded = fracRaw.padEnd(2, '0');
  const absTyiyn = BigInt(intPart) * 100n + BigInt(fracPadded);

  if (absTyiyn > BigInt(MAX_AMOUNT_TYIYN)) {
    throw new Error('Сумма превышает максимально допустимый диапазон');
  }
  if (absTyiyn === 0n && !allowZero) {
    throw new Error('Сумма должна быть больше нуля');
  }

  const signed = signChar === '-' ? -absTyiyn : absTyiyn;
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError('Сумма выходит за безопасный диапазон целых чисел');
  }
  return Number(signed);
}

function groupThousands(digitsStr) {
  let out = '';
  for (let i = 0; i < digitsStr.length; i += 1) {
    if (i > 0 && (digitsStr.length - i) % 3 === 0) {
      out += '\u00A0';
    }
    out += digitsStr[i];
  }
  return out;
}

export function formatMoney(
  tyiyn,
  {
    symbol = 'сом',
    decimalMode = 'always',
    showSign = false,
    hideAmounts = false,
    compact = false,
  } = {},
) {
  assertSafeInteger(tyiyn, 'Денежная сумма');
  if (hideAmounts) {
    return symbol ? `••••• ${symbol}` : '•••••';
  }

  const isNeg = tyiyn < 0;
  const abs = isNeg ? -BigInt(tyiyn) : BigInt(tyiyn);

  let whole = abs / 100n;
  let frac = Number(abs % 100n);

  if (decimalMode === 'hide') {
    if (frac >= 50) {
      whole += 1n;
    }
    frac = 0;
  }

  if (compact && whole >= 1_000_000n) {
    const tenthsMillions = (whole + 50_000n) / 100_000n;
    const mWhole = tenthsMillions / 10n;
    const mFrac = tenthsMillions % 10n;
    const sign = isNeg ? '\u2212' : (showSign && whole > 0n ? '+' : '');
    const suffix = symbol ? ` ${symbol}` : '';
    return `${sign}${mWhole}${mFrac > 0n ? `,${mFrac}` : ''} млн${suffix}`;
  }

  const wholeGrouped = groupThousands(whole.toString());
  let fracPart = '';
  if (decimalMode === 'always') {
    fracPart = `,${String(frac).padStart(2, '0')}`;
  } else if (decimalMode === 'auto' && frac !== 0) {
    fracPart = `,${String(frac).padStart(2, '0')}`;
  }

  let sign = '';
  if (isNeg && (whole > 0n || frac > 0)) {
    sign = '\u2212';
  } else if (showSign && !isNeg && (whole > 0n || frac > 0)) {
    sign = '+';
  }

  const suffix = symbol ? ` ${symbol}` : '';
  return `${sign}${wholeGrouped}${fracPart}${suffix}`;
}

export function formatTyiynForInput(tyiyn) {
  assertSafeInteger(tyiyn, 'Сумма для ввода');
  const isNeg = tyiyn < 0;
  const abs = isNeg ? -BigInt(tyiyn) : BigInt(tyiyn);
  const whole = abs / 100n;
  const frac = Number(abs % 100n);
  const prefix = isNeg ? '-' : '';
  if (frac === 0) {
    return `${prefix}${whole}`;
  }
  return `${prefix}${whole},${String(frac).padStart(2, '0')}`;
}

// Local calendar helpers (never parse YYYY-MM-DD with new Date(str))

export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDaysInMonth(year, month) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Некорректные год/месяц: ${year}-${month}`);
  }
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1];
}

export function isValidYearMonth(ym) {
  if (typeof ym !== 'string') return false;
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return year >= 1970 && year <= 2100 && month >= 1 && month <= 12;
}

export function isValidLocalDate(ymd) {
  if (typeof ymd !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1970 || year > 2100 || month < 1 || month > 12) return false;
  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) return false;
  const dt = new Date(year, month - 1, day, 0, 0, 0, 0);
  return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

export function parseLocalDate(ymd) {
  if (!isValidLocalDate(ymd)) {
    throw new Error(`Некорректная дата: ${ymd}`);
  }
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

export function formatLocalDateYMD(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayLocalYMD(now = new Date()) {
  return formatLocalDateYMD(now);
}

export function getCurrentLocalYM(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function parseCalendarDateUnbounded(ymd) {
  if (typeof ymd !== 'string') throw new Error(`Некорректная дата: ${ymd}`);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) throw new Error(`Некорректная дата: ${ymd}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > getDaysInMonth(y, mo)) {
    throw new Error(`Некорректная дата: ${ymd}`);
  }
  return new Date(y, mo - 1, d, 0, 0, 0, 0);
}

function shiftCalendarDays(ymd, deltaDays) {
  const dt = parseCalendarDateUnbounded(ymd);
  dt.setDate(dt.getDate() + deltaDays);
  return formatLocalDateYMD(dt);
}

export function addDaysLocal(ymd, deltaDays) {
  const dt = parseLocalDate(ymd);
  dt.setDate(dt.getDate() + deltaDays);
  return formatLocalDateYMD(dt);
}

export function diffDaysLocal(startYMD, endYMD) {
  const a = parseCalendarDateUnbounded(startYMD);
  const b = parseCalendarDateUnbounded(endYMD);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86_400_000);
}

export function shiftMonth(ym, deltaMonths) {
  if (!isValidYearMonth(ym)) {
    throw new Error(`Некорректный месяц: ${ym}`);
  }
  const [y, m] = ym.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + deltaMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = ((totalMonths % 12) + 12) % 12 + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export function advanceRecurringDate(ymd, frequency, anchorDay) {
  const dt = parseLocalDate(ymd);
  const year = dt.getFullYear();
  const month = dt.getMonth() + 1;
  const day = dt.getDate();
  const targetDay = Number.isInteger(anchorDay) && anchorDay >= 1 && anchorDay <= 31 ? anchorDay : day;

  if (frequency === 'weekly') {
    return addDaysLocal(ymd, 7);
  }

  let monthsToAdd = 1;
  if (frequency === 'quarterly') monthsToAdd = 3;
  else if (frequency === 'yearly') monthsToAdd = 12;
  else if (frequency !== 'monthly') {
    throw new Error(`Неизвестная периодичность: ${frequency}`);
  }

  const nextYM = shiftMonth(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`, monthsToAdd);
  const [ny, nm] = nextYM.split('-').map(Number);
  const clampedDay = Math.min(targetDay, getDaysInMonth(ny, nm));
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function getWeekdayIndex(ymd, firstDayOfWeek = 1) {
  const dt = parseLocalDate(ymd);
  const jsDay = dt.getDay(); // 0 = Sun..6 = Sat
  if (firstDayOfWeek === 0) return jsDay;
  return (jsDay + 6) % 7; // 0 = Mon..6 = Sun
}

export function enumerateDatesInRange(startYMD, endYMD) {
  if (startYMD > endYMD) return [];
  const total = diffDaysLocal(startYMD, endYMD);
  const list = [];
  for (let i = 0; i <= total; i += 1) {
    list.push(shiftCalendarDays(startYMD, i));
  }
  return list;
}

export function getMonthRangeLabel(ym) {
  if (!isValidYearMonth(ym)) return ym;
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES_RU[m - 1]} ${y}`;
}

export function formatHumanDateRU(ymd, { todayYMD = getTodayLocalYMD(), includeWeekday = false, short = false, relative = true } = {}) {
  if (!isValidLocalDate(ymd)) return ymd;
  if (relative) {
    if (ymd === todayYMD) return 'Сегодня';
    if (isValidLocalDate(todayYMD) && ymd === addDaysLocal(todayYMD, -1)) return 'Вчера';
  }
  const dt = parseLocalDate(ymd);
  const d = dt.getDate();
  const m = dt.getMonth();
  const y = dt.getFullYear();
  const todayYear = isValidLocalDate(todayYMD) ? Number(todayYMD.slice(0, 4)) : new Date().getFullYear();
  const monthWord = short ? MONTH_NAMES_SHORT_RU[m].toLowerCase() : MONTH_NAMES_GENITIVE_RU[m];
  const base = y === todayYear ? `${d} ${monthWord}` : `${d} ${monthWord} ${y}`;
  if (includeWeekday) {
    return `${base}, ${WEEKDAY_FULL_RU[dt.getDay()]}`;
  }
  return base;
}

export function getPeriodBounds({
  mode = 'month',
  ym = getCurrentLocalYM(),
  anchorDate = getTodayLocalYMD(),
  startDate = null,
  endDate = null,
  firstDayOfWeek = 1,
} = {}) {
  if (mode === 'week') {
    const ref = isValidLocalDate(anchorDate) ? anchorDate : getTodayLocalYMD();
    const offset = getWeekdayIndex(ref, firstDayOfWeek);
    const start = shiftCalendarDays(ref, -offset);
    const end = shiftCalendarDays(start, 6);
    return {
      mode: 'week',
      startDate: start,
      endDate: end,
      daysCount: 7,
      firstDayOfWeek,
      label: `${formatHumanDateRU(start, { relative: false, short: true })} – ${formatHumanDateRU(end, { relative: false, short: true })}`,
    };
  }

  if (mode === 'month') {
    const targetYM = isValidYearMonth(ym)
      ? ym
      : (isValidLocalDate(anchorDate) ? anchorDate.slice(0, 7) : getCurrentLocalYM());
    const [y, m] = targetYM.split('-').map(Number);
    const daysCount = getDaysInMonth(y, m);
    return {
      mode: 'month',
      ym: targetYM,
      startDate: `${targetYM}-01`,
      endDate: `${targetYM}-${String(daysCount).padStart(2, '0')}`,
      daysCount,
      firstDayOfWeek,
      label: getMonthRangeLabel(targetYM),
    };
  }

  if (mode === 'quarter') {
    const ref = isValidLocalDate(anchorDate) ? anchorDate : getTodayLocalYMD();
    const y = Number(ref.slice(0, 4));
    const m = Number(ref.slice(5, 7));
    const qIndex = Math.floor((m - 1) / 3); // 0..3
    const startMonth = qIndex * 3 + 1;
    const endMonth = startMonth + 2;
    const start = `${String(y).padStart(4, '0')}-${String(startMonth).padStart(2, '0')}-01`;
    const endDay = getDaysInMonth(y, endMonth);
    const end = `${String(y).padStart(4, '0')}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
    return {
      mode: 'quarter',
      year: y,
      quarter: qIndex + 1,
      startDate: start,
      endDate: end,
      daysCount: diffDaysLocal(start, end) + 1,
      firstDayOfWeek,
      label: `${qIndex + 1} квартал ${y}`,
    };
  }

  if (mode === 'year') {
    const ref = isValidLocalDate(anchorDate) ? anchorDate : getTodayLocalYMD();
    const y = Number(ref.slice(0, 4));
    const start = `${String(y).padStart(4, '0')}-01-01`;
    const end = `${String(y).padStart(4, '0')}-12-31`;
    return {
      mode: 'year',
      year: y,
      startDate: start,
      endDate: end,
      daysCount: isLeapYear(y) ? 366 : 365,
      firstDayOfWeek,
      label: `${y} год`,
    };
  }

  // custom range
  const safeStart = isValidLocalDate(startDate) ? startDate : getTodayLocalYMD();
  const safeEnd = isValidLocalDate(endDate) ? endDate : safeStart;
  const orderedStart = safeStart <= safeEnd ? safeStart : safeEnd;
  const orderedEnd = safeStart <= safeEnd ? safeEnd : safeStart;
  const daysCount = diffDaysLocal(orderedStart, orderedEnd) + 1;
  return {
    mode: 'custom',
    startDate: orderedStart,
    endDate: orderedEnd,
    daysCount,
    firstDayOfWeek,
    label: `${formatHumanDateRU(orderedStart, { relative: false, short: true })} – ${formatHumanDateRU(orderedEnd, { relative: false, short: true })}`,
  };
}

export function getPreviousPeriodBounds(bounds) {
  if (bounds.mode === 'week') {
    const prevEnd = shiftCalendarDays(bounds.startDate, -1);
    const prevStart = shiftCalendarDays(prevEnd, -6);
    return {
      mode: 'week',
      startDate: prevStart,
      endDate: prevEnd,
      daysCount: 7,
      firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
      label: 'Предыдущая неделя',
    };
  }

  if (bounds.mode === 'month') {
    const prevYM = shiftMonth(bounds.ym || bounds.startDate.slice(0, 7), -1);
    if (!isValidYearMonth(prevYM)) {
      const [py, pm] = prevYM.split('-').map(Number);
      const daysCount = getDaysInMonth(py, pm);
      return {
        mode: 'month',
        ym: prevYM,
        startDate: `${prevYM}-01`,
        endDate: `${prevYM}-${String(daysCount).padStart(2, '0')}`,
        daysCount,
        firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
        label: `${MONTH_NAMES_RU[pm - 1]} ${py}`,
      };
    }
    return getPeriodBounds({
      mode: 'month',
      ym: prevYM,
      firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
    });
  }

  if (bounds.mode === 'quarter') {
    const startYear = Number(bounds.startDate.slice(0, 4));
    const startMonth = Number(bounds.startDate.slice(5, 7));
    if (startYear <= 1970 && startMonth <= 3) {
      return {
        mode: 'quarter',
        year: startYear - 1,
        quarter: 4,
        startDate: `${String(startYear - 1).padStart(4, '0')}-10-01`,
        endDate: `${String(startYear - 1).padStart(4, '0')}-12-31`,
        daysCount: 92,
        firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
        label: `4 квартал ${startYear - 1}`,
      };
    }
    const prevAnchor = addDaysLocal(bounds.startDate, -1);
    return getPeriodBounds({
      mode: 'quarter',
      anchorDate: prevAnchor,
      firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
    });
  }

  if (bounds.mode === 'year') {
    const prevYear = (bounds.year ?? Number(bounds.startDate.slice(0, 4))) - 1;
    if (prevYear < 1970) {
      return {
        mode: 'year',
        year: prevYear,
        startDate: `${String(prevYear).padStart(4, '0')}-01-01`,
        endDate: `${String(prevYear).padStart(4, '0')}-12-31`,
        daysCount: isLeapYear(prevYear) ? 366 : 365,
        firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
        label: `${prevYear} год`,
      };
    }
    return getPeriodBounds({
      mode: 'year',
      anchorDate: `${String(prevYear).padStart(4, '0')}-01-01`,
      firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
    });
  }

  const prevEnd = shiftCalendarDays(bounds.startDate, -1);
  const prevStart = shiftCalendarDays(prevEnd, -(bounds.daysCount - 1));
  return {
    mode: 'custom',
    startDate: prevStart,
    endDate: prevEnd,
    daysCount: bounds.daysCount,
    firstDayOfWeek: bounds.firstDayOfWeek ?? 1,
    label: 'Предыдущий период',
  };
}
