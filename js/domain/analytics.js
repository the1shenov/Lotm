import { isRefund } from './mbank-review.js';
// Analytics engine: 9 KPIs, comparable period deltas, 6 interactive chart series,
// and deterministic local insights in Russian.

import {
  MONTH_NAMES_RU,
  MONTH_NAMES_SHORT_RU,
  WEEKDAY_FULL_RU,
  calcBasisPoints,
  calcPercentChange,
  diffDaysLocal,
  divideTyiynRounded,
  enumerateDatesInRange,
  formatBasisPoints,
  formatHumanDateRU,
  formatMoney,
  getDaysInMonth,
  getPeriodBounds,
  getPreviousPeriodBounds,
  getTodayLocalYMD,
  getWeekdayIndex,
  parseLocalDate,
  safeAdd,
  safeSub,
  safeSum,
  shiftMonth,
} from './finance.js';

function computeSummaryForBounds(transactions, categoriesMap, bounds) {
  let totalIncome = 0;
  let totalRefunds = 0;
  let refundCount = 0;
  let totalExpense = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  let transferCount = 0;
  let maxExpense = null;
  const catTotals = new Map();
  const catCounts = new Map();

  for (const tx of transactions) {
    if (tx.date < bounds.startDate || tx.date > bounds.endDate) continue;
    if (isRefund(tx)) {
      totalRefunds = safeAdd(totalRefunds, tx.amount);
      refundCount += 1;
    } else if (tx.type === 'income') {
      totalIncome = safeAdd(totalIncome, tx.amount);
      incomeCount += 1;
    } else if (tx.type === 'expense') {
      totalExpense = safeAdd(totalExpense, tx.amount);
      expenseCount += 1;
      catTotals.set(tx.categoryId, safeAdd(catTotals.get(tx.categoryId) || 0, tx.amount));
      catCounts.set(tx.categoryId, (catCounts.get(tx.categoryId) || 0) + 1);
      if (!maxExpense || tx.amount > maxExpense.amount) {
        const cat = categoriesMap.get(tx.categoryId);
        maxExpense = {
          id: tx.id,
          amount: tx.amount,
          date: tx.date,
          categoryId: tx.categoryId,
          categoryName: cat?.name || 'Прочее',
          comment: tx.comment,
        };
      }
    } else if (tx.type === 'transfer') {
      transferCount += 1;
    }
  }

  const netCashFlow = safeSub(safeAdd(totalIncome, totalRefunds), totalExpense);
  const avgDailyExpense = divideTyiynRounded(totalExpense, bounds.daysCount);
  const avgTransactionAmount = expenseCount > 0 ? divideTyiynRounded(totalExpense, expenseCount) : 0;
  const transactionCount = incomeCount + refundCount + expenseCount + transferCount;
  const savingsRateBps = totalIncome > 0 ? calcBasisPoints(safeSub(totalIncome, totalExpense), totalIncome) : null;

  let topCategory = null;
  for (const [catId, amount] of catTotals.entries()) {
    if (!topCategory || amount > topCategory.amount) {
      const cat = categoriesMap.get(catId);
      topCategory = {
        categoryId: catId,
        name: cat?.name || 'Прочее',
        color: cat?.color || '#94949F',
        icon: cat?.icon || 'dots',
        amount,
        shareBps: totalExpense > 0 ? calcBasisPoints(amount, totalExpense) : 0,
      };
    }
  }

  return {
    totalIncome, totalRefunds, refundCount,
    totalExpense,
    netCashFlow,
    avgDailyExpense,
    avgTransactionAmount,
    transactionCount,
    incomeCount,
    expenseCount,
    transferCount,
    topCategory,
    maxExpense,
    savingsRateBps,
    catTotals,
    catCounts,
  };
}

export function computeAnalytics(state, periodSpec = {}, todayYMD = getTodayLocalYMD()) {
  const firstDayOfWeek = periodSpec.firstDayOfWeek ?? state.settings.firstDayOfWeek ?? 1;
  const bounds = getPeriodBounds({ ...periodSpec, firstDayOfWeek });
  const prevBounds = getPreviousPeriodBounds(bounds);
  const categoriesMap = new Map(state.categories.map((c) => [c.id, c]));

  const current = computeSummaryForBounds(state.transactions, categoriesMap, bounds);
  const previous = computeSummaryForBounds(state.transactions, categoriesMap, prevBounds);

  const rateDelta = current.savingsRateBps !== null && previous.savingsRateBps !== null
    ? current.savingsRateBps - previous.savingsRateBps
    : null;
  const comparison = {
    prevLabel: prevBounds.label,
    incomeDeltaBps: calcPercentChange(current.totalIncome, previous.totalIncome),
    expenseDeltaBps: calcPercentChange(current.totalExpense, previous.totalExpense),
    netCashFlowDelta: safeSub(current.netCashFlow, previous.netCashFlow),
    avgDailyExpenseDeltaBps: calcPercentChange(current.avgDailyExpense, previous.avgDailyExpense),
    avgTxDeltaBps: calcPercentChange(current.avgTransactionAmount, previous.avgTransactionAmount),
    txCountDelta: current.transactionCount - previous.transactionCount,
    savingsRateDeltaBps: Number.isSafeInteger(rateDelta) ? rateDelta : null,
  };

  // 1. Category Donut Series & 5. Horizontal Category Bars Series
  const categoryDonutSeries = [];
  for (const [catId, amount] of current.catTotals.entries()) {
    const cat = categoriesMap.get(catId);
    const prevAmount = previous.catTotals.get(catId) || 0;
    categoryDonutSeries.push({
      categoryId: catId,
      name: cat?.name || 'Прочее',
      color: cat?.color || '#94949F',
      icon: cat?.icon || 'dots',
      amount,
      prevAmount,
      deltaBps: calcPercentChange(amount, prevAmount),
      count: current.catCounts.get(catId) || 0,
      shareBps: current.totalExpense > 0 ? calcBasisPoints(amount, current.totalExpense) : 0,
    });
  }
  categoryDonutSeries.sort((a, b) => b.amount - a.amount);

  // 2. Daily Expense Series & 3. Cumulative Balance Series
  const days = enumerateDatesInRange(bounds.startDate, bounds.endDate);
  const dailyExpenseMap = new Map();
  const dailyExpenseCountMap = new Map();
  const dailyBalanceDeltaMap = new Map();

  const activeAccountIds = new Set(
    state.accounts.filter((a) => !a.archived).map((a) => a.id),
  );
  let openingBalance = safeSum(
    state.accounts.filter((a) => !a.archived).map((a) => a.initialBalance),
  );

  for (const tx of state.transactions) {
    // Active-account cash balance delta for cumulative net worth line
    let delta = 0;
    if (tx.type === 'income' && activeAccountIds.has(tx.accountId)) {
      delta = tx.amount;
    } else if (tx.type === 'expense' && activeAccountIds.has(tx.accountId)) {
      delta = -tx.amount;
    } else if (tx.type === 'transfer') {
      const srcActive = activeAccountIds.has(tx.accountId);
      const dstActive = activeAccountIds.has(tx.toAccountId);
      if (dstActive && !srcActive) delta = tx.amount;
      else if (srcActive && !dstActive) delta = -tx.amount;
    }

    if (tx.date < bounds.startDate) {
      openingBalance = safeAdd(openingBalance, delta);
    } else if (tx.date <= bounds.endDate) {
      if (delta !== 0) {
        dailyBalanceDeltaMap.set(tx.date, safeAdd(dailyBalanceDeltaMap.get(tx.date) || 0, delta));
      }
      if (tx.type === 'expense') {
        dailyExpenseMap.set(tx.date, safeAdd(dailyExpenseMap.get(tx.date) || 0, tx.amount));
        dailyExpenseCountMap.set(tx.date, (dailyExpenseCountMap.get(tx.date) || 0) + 1);
      }
    }
  }

  const dailyExpenseSeries = [];
  const cumulativeBalanceSeries = [];
  let runningBalance = openingBalance;

  for (const d of days) {
    const exp = dailyExpenseMap.get(d) || 0;
    const cnt = dailyExpenseCountMap.get(d) || 0;
    dailyExpenseSeries.push({
      date: d,
      label: formatHumanDateRU(d, { todayYMD, short: true, relative: false }),
      dayNum: Number(d.slice(8, 10)),
      amount: exp,
      count: cnt,
    });
    runningBalance = safeAdd(runningBalance, dailyBalanceDeltaMap.get(d) || 0);
    cumulativeBalanceSeries.push({
      date: d,
      label: formatHumanDateRU(d, { todayYMD, short: true, relative: false }),
      dayNum: Number(d.slice(8, 10)),
      balance: runningBalance,
    });
  }

  // 4. Monthly Income vs Expense Comparison Series (6 or 12 months)
  const monthCount = bounds.mode === 'year' ? 12 : 6;
  const endYM = bounds.endDate.slice(0, 7);
  const monthlyComparisonSeries = [];
  const monthBuckets = new Map();
  for (let i = monthCount - 1; i >= 0; i -= 1) {
    const ym = shiftMonth(endYM, -i);
    const mIdx = Number(ym.slice(5, 7)) - 1;
    const entry = {
      ym,
      label: `${MONTH_NAMES_RU[mIdx]} ${ym.slice(0, 4)}`,
      shortLabel: MONTH_NAMES_SHORT_RU[mIdx],
      income: 0,
      refunds: 0,
      expense: 0,
      net: 0,
    };
    monthlyComparisonSeries.push(entry);
    monthBuckets.set(ym, entry);
  }

  for (const tx of state.transactions) {
    const ym = tx.date.slice(0, 7);
    const bucket = monthBuckets.get(ym);
    if (!bucket) continue;
    if (tx.type === 'income') {
      if (isRefund(tx)) bucket.refunds = safeAdd(bucket.refunds, tx.amount);
      else bucket.income = safeAdd(bucket.income, tx.amount);
      bucket.net = safeAdd(bucket.net, tx.amount);
    } else if (tx.type === 'expense') {
      bucket.expense = safeAdd(bucket.expense, tx.amount);
      bucket.net = safeSub(bucket.net, tx.amount);
    }
  }

  // 6. Calendar Heatmap Series (single-pass O(N), optional when skipped by Home view)
  let calendarHeatmapSeries = null;
  if (periodSpec.includeHeatmap !== false) {
    const heatmapYM = bounds.mode === 'month' ? bounds.ym : bounds.endDate.slice(0, 7);
    const [hYear, hMonth] = heatmapYM.split('-').map(Number);
    const hDaysCount = getDaysInMonth(hYear, hMonth);
    const firstDayDate = `${heatmapYM}-01`;
    const lastDayDate = `${heatmapYM}-${String(hDaysCount).padStart(2, '0')}`;
    const leadingEmptyCount = getWeekdayIndex(firstDayDate, firstDayOfWeek);

    const byDate = new Map();
    for (const tx of state.transactions) {
      if (tx.date < firstDayDate || tx.date > lastDayDate) continue;
      let agg = byDate.get(tx.date);
      if (!agg) {
        agg = { expense: 0, income: 0, refunds: 0, txCount: 0 };
        byDate.set(tx.date, agg);
      }
      agg.txCount += 1;
      if (tx.type === 'expense') agg.expense = safeAdd(agg.expense, tx.amount);
      else if (isRefund(tx)) agg.refunds = safeAdd(agg.refunds, tx.amount);
      else if (tx.type === 'income') agg.income = safeAdd(agg.income, tx.amount);
    }

    const heatDaysRaw = [];
    let maxHeatExpense = 0;
    for (let day = 1; day <= hDaysCount; day += 1) {
      const dateStr = `${heatmapYM}-${String(day).padStart(2, '0')}`;
      const agg = byDate.get(dateStr);
      const exp = agg ? agg.expense : 0;
      const inc = agg ? agg.income : 0;
      const txCount = agg ? agg.txCount : 0;
      if (exp > maxHeatExpense) maxHeatExpense = exp;
      heatDaysRaw.push({ date: dateStr, dayNum: day, expense: exp, income: inc, refunds: agg?.refunds || 0, txCount });
    }

    const heatDays = heatDaysRaw.map((d) => {
      let level = 0;
      if (d.expense > 0 && maxHeatExpense > 0) {
        const bps = calcBasisPoints(d.expense, maxHeatExpense);
        if (bps >= 7500) level = 4;
        else if (bps >= 4500) level = 3;
        else if (bps >= 2000) level = 2;
        else level = 1;
      }
      return { ...d, level };
    });

    calendarHeatmapSeries = {
      ym: heatmapYM,
      label: `${MONTH_NAMES_RU[hMonth - 1]} ${hYear}`,
      firstDayOfWeek,
      leadingEmptyCount,
      days: heatDays,
    };
  }

  return {
    bounds,
    prevBounds,
    kpis: {
      totalIncome: current.totalIncome,
      totalRefunds: current.totalRefunds,
      refundCount: current.refundCount,
      totalExpense: current.totalExpense,
      netCashFlow: current.netCashFlow,
      avgDailyExpense: current.avgDailyExpense,
      avgTransactionAmount: current.avgTransactionAmount,
      transactionCount: current.transactionCount,
      incomeCount: current.incomeCount,
      expenseCount: current.expenseCount,
      transferCount: current.transferCount,
      topCategory: current.topCategory,
      maxExpense: current.maxExpense,
      savingsRateBps: current.savingsRateBps,
    },
    comparison,
    series: {
      categoryDonutSeries,
      dailyExpenseSeries,
      cumulativeBalanceSeries,
      monthlyComparisonSeries,
      categoryBarsSeries: categoryDonutSeries,
      calendarHeatmapSeries,
    },
  };
}

export function generateFinancialInsights(analyticsResult, state, todayYMD = getTodayLocalYMD()) {
  const { kpis, comparison, series, bounds } = analyticsResult;
  const fmtOpts = {
    symbol: state.settings.currencySymbol || 'сом',
    decimalMode: state.settings.decimalMode || 'always',
    hideAmounts: state.settings.hideAmounts || false,
  };

  const insights = [];

  if (!kpis.totalRefunds && kpis.totalIncome === 0 && kpis.totalExpense === 0) {
    return [
      {
        id: 'ins_empty',
        tone: 'neutral',
        title: 'Недостаточно данных за период',
        text: `Добавьте доходы или расходы за «${bounds.label}», чтобы сформировать выводы по структуре трат и динамике.`,
      },
    ];
  }

  // 1. Top expense category share
  if (kpis.topCategory) {
    insights.push({
      id: 'ins_top_cat',
      tone: 'info',
      title: 'Главная статья расходов',
      text: `Категория «${kpis.topCategory.name}» занимает ${formatBasisPoints(kpis.topCategory.shareBps)} всех трат (${formatMoney(kpis.topCategory.amount, fmtOpts)}).`,
    });
  }

  // 2. Period-over-period expense comparison
  if (comparison.expenseDeltaBps !== null) {
    const absBps = Math.abs(comparison.expenseDeltaBps);
    if (absBps >= 200) {
      const grew = comparison.expenseDeltaBps > 0;
      insights.push({
        id: 'ins_exp_change',
        tone: grew ? 'warning' : 'positive',
        title: grew ? 'Расходы выросли' : 'Расходы снизились',
        text: `Траты ${grew ? 'увеличились' : 'уменьшились'} на ${formatBasisPoints(absBps)} по сравнению с периодом «${comparison.prevLabel}».`,
      });
    } else {
      insights.push({
        id: 'ins_exp_stable',
        tone: 'neutral',
        title: 'Стабильный уровень расходов',
        text: `Расходы практически не изменились относительно периода «${comparison.prevLabel}» (${formatBasisPoints(comparison.expenseDeltaBps, { showSign: true })}).`,
      });
    }
  }

  // 3. Peak spending weekday / day
  if (kpis.totalExpense > 0) {
    const weekdayTotals = [0, 0, 0, 0, 0, 0, 0];
    let peakDay = null;
    for (const d of series.dailyExpenseSeries) {
      if (d.amount <= 0) continue;
      const jsWeekday = parseLocalDate(d.date).getDay();
      weekdayTotals[jsWeekday] = safeAdd(weekdayTotals[jsWeekday], d.amount);
      if (!peakDay || d.amount > peakDay.amount) {
        peakDay = d;
      }
    }
    let maxWd = 0;
    for (let i = 1; i < 7; i += 1) {
      if (weekdayTotals[i] > weekdayTotals[maxWd]) maxWd = i;
    }
    if (peakDay) {
      insights.push({
        id: 'ins_peak_day',
        tone: 'info',
        title: 'Пик трат',
        text: `Больше всего расходов пришлось на ${WEEKDAY_FULL_RU[maxWd]} (${formatMoney(weekdayTotals[maxWd], fmtOpts)}). Рекордный день: ${peakDay.label} — ${formatMoney(peakDay.amount, fmtOpts)}.`,
      });
    }
  }

  // 4. Fastest growing categories
  const growing = series.categoryBarsSeries
    .filter((c) => c.deltaBps !== null && c.deltaBps > 500 && c.amount > 0)
    .sort((a, b) => b.deltaBps - a.deltaBps);
  if (growing.length > 0) {
    const topGrow = growing[0];
    insights.push({
      id: 'ins_growing_cat',
      tone: 'warning',
      title: 'Рост в категории',
      text: `Наиболее заметный рост показала категория «${topGrow.name}»: +${formatBasisPoints(topGrow.deltaBps)} (с ${formatMoney(topGrow.prevAmount, fmtOpts)} до ${formatMoney(topGrow.amount, fmtOpts)}).`,
    });
  }

  // 5. Savings rate
  if (kpis.savingsRateBps !== null) {
    if (kpis.savingsRateBps >= 2000) {
      insights.push({
        id: 'ins_savings_good',
        tone: 'positive',
        title: 'Высокая норма сбережений',
        text: `Удалось сохранить ${formatBasisPoints(kpis.savingsRateBps)} доходов за период (чистый результат ${formatMoney(kpis.netCashFlow, { ...fmtOpts, showSign: true })}).`,
      });
    } else if (kpis.savingsRateBps >= 0) {
      insights.push({
        id: 'ins_savings_mid',
        tone: 'neutral',
        title: 'Сохранённая доля доходов',
        text: `Сохранено ${formatBasisPoints(kpis.savingsRateBps)} от поступлений за период.`,
      });
    } else {
      insights.push({
        id: 'ins_savings_neg',
        tone: 'warning',
        title: 'Расходы превысили доходы',
        text: `Расходы без учёта возвратов превысили доходы на ${formatMoney(Math.abs(safeSub(kpis.totalIncome, kpis.totalExpense)), fmtOpts)}.`,
      });
    }
  }

  // 6. Upcoming recurring payments within next 7 days (DST-safe local day diff)
  const upcomingRec = state.recurring
    .filter((r) => r.active && r.type === 'expense')
    .map((r) => ({
      ...r,
      daysDiff: diffDaysLocal(todayYMD, r.nextDueDate),
    }))
    .filter((r) => r.daysDiff >= -7 && r.daysDiff <= 7)
    .sort((a, b) => a.daysDiff - b.daysDiff);

  if (upcomingRec.length > 0) {
    const totalUpcoming = safeSum(upcomingRec.map((r) => r.amount));
    const names = upcomingRec.slice(0, 2).map((r) => r.title).join(', ');
    insights.push({
      id: 'ins_recurring',
      tone: 'info',
      title: 'Ближайшие регулярные платежи',
      text: `В ближайшие дни ожидается ${upcomingRec.length} обязат. (${names}${upcomingRec.length > 2 ? ' и др.' : ''}) на сумму ${formatMoney(totalUpcoming, fmtOpts)}.`,
    });
  }

  return insights;
}
