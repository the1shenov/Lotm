// Analytics view: period selector, 9 KPIs, 6 SVG charts, and local deterministic insights.
import {
  formatBasisPoints,
  getTodayLocalYMD,
  isValidLocalDate,
  shiftMonth,
} from '../domain/finance.js';
import { computeAnalytics, generateFinancialInsights } from '../domain/analytics.js';
import {
  renderCalendarHeatmap,
  renderCategoryHorizontalBars,
  renderCumulativeBalanceChart,
  renderDailyExpensesBarChart,
  renderExpenseDonutChart,
  renderMonthlyComparisonChart,
} from '../ui/charts.js';
import { clearNode, el, icon } from '../ui/components.js';
import { app, fmt, views } from '../ui/store.js';

export function renderAnalyticsView() {
  const container = views.analytics;
  clearNode(container);

  const todayYMD = getTodayLocalYMD();
  const data = computeAnalytics(app.state, app.analyticsPeriod, todayYMD);
  const { kpis, comparison, series, bounds } = data;
  const anim = app.state.settings.animations;

  const modePills = el('div', { className: 'chip-scroll' });
  const modes = [
    { id: 'week', label: 'Неделя' },
    { id: 'month', label: 'Месяц' },
    { id: 'quarter', label: 'Квартал' },
    { id: 'year', label: 'Год' },
    { id: 'custom', label: 'Период' },
  ];

  for (const m of modes) {
    modePills.appendChild(
      el('button', {
        type: 'button',
        className: `chip-btn ${app.analyticsPeriod.mode === m.id ? 'is-active' : ''}`,
        text: m.label,
        onClick: () => {
          app.analyticsPeriod.mode = m.id;
          renderAnalyticsView();
        },
      }),
    );
  }

  let periodNav = null;
  if (app.analyticsPeriod.mode === 'custom') {
    periodNav = el(
      'div',
      { className: 'card filter-grid-2' },
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Начало' }),
        el('input', {
          type: 'date',
          className: 'field-input',
          value: app.analyticsPeriod.startDate,
          onChange: (e) => {
            if (isValidLocalDate(e.target.value)) {
              app.analyticsPeriod.startDate = e.target.value;
              renderAnalyticsView();
            }
          },
        }),
      ),
      el(
        'div',
        { className: 'field-group' },
        el('label', { className: 'field-label', text: 'Конец' }),
        el('input', {
          type: 'date',
          className: 'field-input',
          value: app.analyticsPeriod.endDate,
          onChange: (e) => {
            if (isValidLocalDate(e.target.value)) {
              app.analyticsPeriod.endDate = e.target.value;
              renderAnalyticsView();
            }
          },
        }),
      ),
    );
  } else {
    const stepPeriod = (dir) => {
      if (app.analyticsPeriod.mode === 'month') {
        app.analyticsPeriod.ym = shiftMonth(app.analyticsPeriod.ym, dir);
      } else if (app.analyticsPeriod.mode === 'week') {
        const dt = new Date(
          Number(app.analyticsPeriod.anchorDate.slice(0, 4)),
          Number(app.analyticsPeriod.anchorDate.slice(5, 7)) - 1,
          Number(app.analyticsPeriod.anchorDate.slice(8, 10)) + dir * 7,
        );
        app.analyticsPeriod.anchorDate = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      } else if (app.analyticsPeriod.mode === 'quarter') {
        const curYM = app.analyticsPeriod.anchorDate.slice(0, 7);
        app.analyticsPeriod.anchorDate = `${shiftMonth(curYM, dir * 3)}-15`;
      } else if (app.analyticsPeriod.mode === 'year') {
        const y = Number(app.analyticsPeriod.anchorDate.slice(0, 4)) + dir;
        app.analyticsPeriod.anchorDate = `${String(y).padStart(4, '0')}-06-15`;
      }
      renderAnalyticsView();
    };

    periodNav = el(
      'div',
      { className: 'month-switcher' },
      el('button', { type: 'button', className: 'month-nav-btn', 'aria-label': 'Назад', onClick: () => stepPeriod(-1) }, icon('chevronLeft', 18)),
      el('span', { className: 'month-label-btn', text: bounds.label, style: { cursor: 'default' } }),
      el('button', { type: 'button', className: 'month-nav-btn', 'aria-label': 'Вперёд', onClick: () => stepPeriod(1) }, icon('chevronRight', 18)),
    );
  }

  const fmtDelta = (bps, invertGood = false) => {
    if (bps === null || bps === undefined) return { text: '—', cls: 'text-muted' };
    const good = invertGood ? bps < 0 : bps > 0;
    const bad = invertGood ? bps > 0 : bps < 0;
    return {
      text: `${formatBasisPoints(bps, { showSign: true })} к прошл.`,
      cls: good ? 'text-income' : bad ? 'text-expense' : 'text-muted',
    };
  };

  const kpiCard = (label, valueStr, subStr, valClass = '', subClass = '') =>
    el(
      'div',
      { className: 'metric-card' },
      el('div', { className: 'metric-label', text: label }),
      el('div', { className: `metric-value money ${valClass}`, text: valueStr }),
      el('div', { className: `metric-sub ${subClass}`, text: subStr }),
    );

  const incDelta = fmtDelta(comparison.incomeDeltaBps, false);
  const expDelta = fmtDelta(comparison.expenseDeltaBps, true);
  const avgDailyDelta = fmtDelta(comparison.avgDailyExpenseDeltaBps, true);
  const avgTxDelta = fmtDelta(comparison.avgTxDeltaBps, true);

  const kpiGrid = el(
    'section',
    { className: 'metrics-grid analytics-metrics', 'aria-label': 'Ключевые показатели' },
    kpiCard('Общие доходы', fmt(kpis.totalIncome), incDelta.text, 'text-income', incDelta.cls),
    kpiCard('Общие расходы', fmt(kpis.totalExpense), expDelta.text, 'text-expense', expDelta.cls),
    kpiCard(
      'Чистый поток',
      fmt(kpis.netCashFlow, { showSign: true }),
      `${fmt(comparison.netCashFlowDelta, { showSign: true })} к прошл.`,
      kpis.netCashFlow > 0 ? 'text-income' : kpis.netCashFlow < 0 ? 'text-expense' : '',
    ),
    kpis.refundCount ? kpiCard('Возвраты', fmt(kpis.totalRefunds), `Операций · ${kpis.refundCount}`, 'text-accent') : null,
    kpiCard('Расход в день', fmt(kpis.avgDailyExpense), avgDailyDelta.text, '', avgDailyDelta.cls),
    kpiCard('Средний чек', fmt(kpis.avgTransactionAmount), avgTxDelta.text, '', avgTxDelta.cls),
    kpiCard(
      'Количество операций',
      String(kpis.transactionCount),
      `${comparison.txCountDelta >= 0 ? '+' : '\u2212'}${Math.abs(comparison.txCountDelta)} к прошл.`,
    ),
    kpiCard(
      'Топ категория',
      kpis.topCategory ? kpis.topCategory.name : 'Нет данных',
      kpis.topCategory ? `${fmt(kpis.topCategory.amount)} (${formatBasisPoints(kpis.topCategory.shareBps)})` : 'Нет расходов',
    ),
    kpiCard(
      'Макс. расход',
      kpis.maxExpense ? fmt(kpis.maxExpense.amount) : 'Нет данных',
      kpis.maxExpense ? kpis.maxExpense.categoryName : '—',
    ),
    kpiCard(
      'Норма сбережений',
      kpis.totalIncome ? formatBasisPoints(kpis.savingsRateBps) : 'Нет данных',
      kpis.totalIncome ? 'от общих доходов' : 'Нужны доходы за период',
      kpis.savingsRateBps !== null && kpis.savingsRateBps >= 0 ? 'text-income' : kpis.savingsRateBps !== null ? 'text-expense' : '',
    ),
  );

  // 6 Interactive Charts
  const donutSlot = el('div');
  const dailyBarsSlot = el('div');
  const cumLineSlot = el('div');
  const monthlySlot = el('div');
  const hbarsSlot = el('div');
  const heatmapSlot = el('div');

  renderExpenseDonutChart(donutSlot, series.categoryDonutSeries, kpis.totalExpense, fmt, anim);
  renderDailyExpensesBarChart(dailyBarsSlot, series.dailyExpenseSeries, kpis.avgDailyExpense, fmt, anim);
  renderCumulativeBalanceChart(cumLineSlot, series.cumulativeBalanceSeries, fmt, anim);
  renderMonthlyComparisonChart(monthlySlot, series.monthlyComparisonSeries, fmt, anim);
  renderCategoryHorizontalBars(hbarsSlot, series.categoryBarsSeries, fmt, anim);
  renderCalendarHeatmap(heatmapSlot, series.calendarHeatmapSeries, fmt, anim);

  // Local Insights
  const insights = generateFinancialInsights(data, app.state, todayYMD);
  const insightsSection = el(
    'section',
    { className: 'card stack-sm', 'aria-label': 'Финансовые выводы' },
    el(
      'div',
      { className: 'row-gap' },
      icon('sparkles', 18, 'text-accent'),
      el('h2', { className: 'section-title', text: 'Финансовые выводы' }),
    ),
    ...insights.map((ins) =>
      el(
        'div',
        { className: `insight-card is-${ins.tone}` },
        el('div', { className: 'insight-title', text: ins.title }),
        el('div', { className: 'insight-text', text: ins.text }),
      ),
    ),
  );

  container.appendChild(
    el('div', { className: 'top-bar' }, el('h1', { className: 'greeting-title', text: 'Аналитика' })),
  );
  container.appendChild(modePills);
  container.appendChild(periodNav);
  container.appendChild(kpiGrid);
  container.appendChild(donutSlot);
  container.appendChild(dailyBarsSlot);
  container.appendChild(cumLineSlot);
  container.appendChild(monthlySlot);
  container.appendChild(hbarsSlot);
  container.appendChild(heatmapSlot);
  container.appendChild(insightsSection);
}

