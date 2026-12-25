import { suite, test, assert } from './harness.js';
import {
  MAX_AMOUNT_TYIYN,
  parseAmountToTyiyn,
  safeAdd,
  safeSub,
  safeSum,
  divideTyiynRounded,
  calcBasisPoints,
  calcPercentChange,
  formatMoney,
  parseLocalDate,
  formatLocalDateYMD,
  isValidLocalDate,
  shiftMonth,
  getDaysInMonth,
  advanceRecurringDate,
  getPeriodBounds,
  getPreviousPeriodBounds,
  getMonthRangeLabel,
  getWeekdayIndex,
} from '../js/domain/finance.js';

suite('Finance — Tyiyn Parsing & Precision', () => {
  test('parses comma and dot decimals to integer tyiyns without floats', () => {
    assert.equal(parseAmountToTyiyn('1250,50'), 125050);
    assert.equal(parseAmountToTyiyn('1250.5'), 125050);
    assert.equal(parseAmountToTyiyn('0,01'), 1);
    assert.equal(parseAmountToTyiyn('12 500,75'), 1250075);
    assert.equal(parseAmountToTyiyn('100\u00A0000'), 10000000);
    assert.equal(safeAdd(parseAmountToTyiyn('19.99'), parseAmountToTyiyn('0.01')), 2000);
    assert.equal(safeAdd(parseAmountToTyiyn('0.1'), parseAmountToTyiyn('0.2')), 30);
  });

  test('rejects zero, negative, malformed, >2 decimals, and overflow amounts by default', () => {
    for (const bad of ['', '   ', '0', '0.00', '-10', '12.345', '12.3.4', 'abc', '999999999999.01']) {
      assert.throws(() => parseAmountToTyiyn(bad), Error, `Expected rejection for "${bad}"`);
    }
    assert.equal(parseAmountToTyiyn(String(MAX_AMOUNT_TYIYN / 100)), MAX_AMOUNT_TYIYN);
  });

  test('supports allowZero and allowNegative options when requested', () => {
    assert.equal(parseAmountToTyiyn('0', { allowZero: true }), 0);
    assert.equal(parseAmountToTyiyn('-450,25', { allowNegative: true }), -45025);
    assert.equal(parseAmountToTyiyn('+15000', { allowNegative: true }), 1500000);
  });

  test('safe integer math throws RangeError on unsafe overflow', () => {
    assert.equal(safeAdd(100, 250), 350);
    assert.equal(safeSub(250, 100), 150);
    assert.equal(safeSum([10, 20, 30]), 60);
    assert.throws(() => safeAdd(Number.MAX_SAFE_INTEGER, 1), RangeError);
    assert.throws(() => safeSub(Number.MIN_SAFE_INTEGER, 1), RangeError);
    assert.throws(() => safeAdd(100.5, 1), RangeError);
  });

  test('integer division and basis points calculation round half-away-from-zero', () => {
    assert.equal(divideTyiynRounded(100, 3), 33);
    assert.equal(divideTyiynRounded(200, 3), 67);
    assert.equal(divideTyiynRounded(-5, 2), -3);
    assert.equal(calcBasisPoints(1, 4), 2500); // 25.00%
    assert.equal(calcBasisPoints(1, 0), null);
    assert.equal(calcPercentChange(150, 100), 5000); // +50.00%
    assert.equal(calcPercentChange(50, 100), -5000); // -50.00%
    assert.equal(calcPercentChange(100, 0), null);
  });
});

suite('Finance — Money Formatting', () => {
  test('formats grouping, decimals, signs, and preserves minus on negative sub-unit amounts', () => {
    assert.equal(formatMoney(125050, { symbol: 'сом' }), '1\u00A0250,50 сом');
    assert.equal(formatMoney(-5, { symbol: 'сом' }), '\u22120,05 сом');
    assert.equal(formatMoney(500, { symbol: 'сом', showSign: true }), '+5,00 сом');
    assert.equal(formatMoney(10000, { symbol: 'сом', decimalMode: 'auto' }), '100 сом');
    assert.equal(formatMoney(10050, { symbol: 'сом', decimalMode: 'auto' }), '100,50 сом');
    assert.equal(formatMoney(10050, { symbol: 'сом', decimalMode: 'hide' }), '101 сом');
    assert.equal(formatMoney(10049, { symbol: 'сом', decimalMode: 'hide' }), '100 сом');
    assert.equal(formatMoney(125050, { symbol: 'сом', hideAmounts: true }), '••••• сом');
  });
});

suite('Finance — Local Calendar & Periods', () => {
  test('validates leap years and month boundaries accurately in local calendar', () => {
    assert.equal(isValidLocalDate('2024-02-29'), true);
    assert.equal(isValidLocalDate('2025-02-29'), false);
    assert.equal(isValidLocalDate('2000-02-29'), true);
    assert.equal(isValidLocalDate('1900-02-29'), false);
    assert.equal(isValidLocalDate('2026-04-31'), false);
    assert.equal(getDaysInMonth(2024, 2), 29);
    assert.equal(getDaysInMonth(2025, 2), 28);
  });

  test('parseLocalDate and formatLocalDateYMD never shift across UTC timezones', () => {
    const dt = parseLocalDate('2026-03-01');
    assert.equal(dt.getFullYear(), 2026);
    assert.equal(dt.getMonth(), 2);
    assert.equal(dt.getDate(), 1);
    assert.equal(formatLocalDateYMD(dt), '2026-03-01');
  });

  test('shiftMonth crosses year boundaries properly', () => {
    assert.equal(shiftMonth('2026-12', 1), '2027-01');
    assert.equal(shiftMonth('2026-01', -1), '2025-12');
    assert.equal(shiftMonth('2026-03', -15), '2024-12');
  });

  test('advanceRecurringDate clamps month-end dates for leap and non-leap years', () => {
    assert.equal(advanceRecurringDate('2024-01-31', 'monthly', 31), '2024-02-29');
    assert.equal(advanceRecurringDate('2024-02-29', 'monthly', 31), '2024-03-31');
    assert.equal(advanceRecurringDate('2025-01-31', 'monthly', 31), '2025-02-28');
    assert.equal(advanceRecurringDate('2024-02-29', 'yearly', 29), '2025-02-28');
    assert.equal(advanceRecurringDate('2026-12-06', 'weekly', 6), '2026-12-13');
    assert.equal(advanceRecurringDate('2026-11-30', 'quarterly', 30), '2027-02-28');
  });

  test('computes period bounds and previous comparable periods cleanly', () => {
    // 2026-12-06 is Sunday (0 in JS getDay)
    assert.equal(getWeekdayIndex('2026-12-06', 1), 6); // Monday-first -> Sunday is index 6
    assert.equal(getWeekdayIndex('2026-12-06', 0), 0); // Sunday-first -> Sunday is index 0

    const weekMon = getPeriodBounds({ mode: 'week', anchorDate: '2026-12-06', firstDayOfWeek: 1 });
    assert.equal(weekMon.startDate, '2026-11-30');
    assert.equal(weekMon.endDate, '2026-12-06');

    const prevWeek = getPreviousPeriodBounds(weekMon);
    assert.equal(prevWeek.startDate, '2026-11-23');
    assert.equal(prevWeek.endDate, '2026-11-29');

    const month = getPeriodBounds({ mode: 'month', ym: '2024-02' });
    assert.equal(month.startDate, '2024-02-01');
    assert.equal(month.endDate, '2024-02-29');
    assert.equal(getPreviousPeriodBounds(month).endDate, '2024-01-31');

    const quarter = getPeriodBounds({ mode: 'quarter', anchorDate: '2026-05-15' });
    assert.equal(quarter.startDate, '2026-04-01');
    assert.equal(quarter.endDate, '2026-06-30');
    assert.equal(getPreviousPeriodBounds(quarter).startDate, '2026-01-01');
    assert.equal(getPreviousPeriodBounds(quarter).endDate, '2026-03-31');

    const year = getPeriodBounds({ mode: 'year', anchorDate: '2026-05-15' });
    assert.equal(year.startDate, '2026-01-01');
    assert.equal(year.endDate, '2026-12-31');
    assert.equal(getPreviousPeriodBounds(year).startDate, '2025-01-01');
    assert.equal(getPreviousPeriodBounds(year).endDate, '2025-12-31');

    const custom = getPeriodBounds({ mode: 'custom', startDate: '2026-12-01', endDate: '2026-12-10' });
    assert.equal(custom.daysCount, 10);
    const prevCustom = getPreviousPeriodBounds(custom);
    assert.equal(prevCustom.startDate, '2026-11-21');
    assert.equal(prevCustom.endDate, '2026-11-30');

    assert.equal(getMonthRangeLabel('2026-12'), 'Декабрь 2026');
  });
});

suite('Finance — extreme percentages', () => {
  test('out-of-range percentages are unavailable without weakening integer checks', () => {
    for (const sign of [-1, 1]) {
      assert.equal(calcBasisPoints(sign * MAX_AMOUNT_TYIYN, 1), null);
      assert.equal(calcPercentChange(sign * MAX_AMOUNT_TYIYN, 1), null);
    }
    assert.throws(() => calcBasisPoints(1.5, 1), RangeError);
    assert.throws(() => calcPercentChange(1, Number.MAX_SAFE_INTEGER + 1), RangeError);
  });
});
