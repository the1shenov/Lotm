// Pure SVG & safe DOM interactive visualizations (no external charting libraries, no innerHTML).

import {
  MONTH_NAMES_SHORT_RU,
  WEEKDAY_SHORT_MON_RU,
  WEEKDAY_SHORT_SUN_RU,
  formatBasisPoints,
  safeAdd,
} from '../domain/finance.js';
import { clearNode, el, haptic, icon, svgEl } from './components.js';

let gradientSeq = 0;
function nextGradId(prefix) {
  gradientSeq += 1;
  return `${prefix}_${gradientSeq}`;
}

function renderEmptyChartMessage(container, title, message = 'Недостаточно данных за выбранный период') {
  clearNode(container);
  container.appendChild(
    el(
      'div',
      { className: 'chart-card' },
      title ? el('div', { className: 'chart-header' }, el('h3', { className: 'chart-title', text: title })) : null,
      el(
        'div',
        { className: 'empty-state', style: { padding: '20px 12px', borderStyle: 'solid' } },
        el('p', { className: 'empty-desc', text: message }),
      ),
    ),
  );
}

// 1. Compact Hero Sparkline (Home main card)
export function renderBalanceSparkline(container, series) {
  clearNode(container);
  if (!series || series.length === 0) {
    container.appendChild(el('div', { className: 'metric-sub', text: 'Нет операций за период' }));
    return;
  }

  const width = 320;
  const height = 62;
  const padX = 4;
  const padY = 6;
  const values = series.map((p) => p.balance);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = maxVal - minVal;

  const points = series.map((p, i) => {
    const x = series.length === 1
      ? width / 2
      : padX + (i / (series.length - 1)) * (width - padX * 2);
    const ratio = span === 0 ? 0.5 : (p.balance - minVal) / span;
    const y = height - padY - ratio * (height - padY * 2);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const gradId = nextGradId('spark_grad');
  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: 'none',
    role: 'img',
    'aria-label': 'График динамики накопленного баланса',
  });

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': 'var(--color-accent)', 'stop-opacity': '0.36' }));
  grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': 'var(--color-accent)', 'stop-opacity': '0.0' }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  if (points.length === 1) {
    svg.appendChild(svgEl('line', {
      x1: padX,
      y1: points[0].y,
      x2: width - padX,
      y2: points[0].y,
      stroke: 'var(--color-accent)',
      'stroke-width': '2',
      'stroke-dasharray': '4 4',
    }));
    svg.appendChild(svgEl('circle', {
      cx: points[0].x,
      cy: points[0].y,
      r: 4,
      fill: 'var(--color-accent)',
    }));
  } else {
    const lineD = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
    const areaD = `${lineD} L${points[points.length - 1].x} ${height} L${points[0].x} ${height} Z`;

    svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
    svg.appendChild(svgEl('path', {
      d: lineD,
      fill: 'none',
      stroke: 'var(--color-accent)',
      'stroke-width': '2.4',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
    const last = points[points.length - 1];
    svg.appendChild(svgEl('circle', {
      cx: last.x,
      cy: last.y,
      r: 3.5,
      fill: 'var(--color-accent)',
      stroke: 'var(--bg-card)',
      'stroke-width': '1.5',
    }));
  }

  container.appendChild(svg);
}

// 2. Expense Structure Donut Chart (Analytics #1)
export function renderExpenseDonutChart(container, series, totalExpense, fmtMoney, animationsEnabled = true) {
  if (!series || series.length === 0 || totalExpense <= 0) {
    renderEmptyChartMessage(container, 'Структура расходов', 'Добавьте расходы за период, чтобы увидеть распределение по категориям.');
    return;
  }

  clearNode(container);
  let selectedIdx = 0;

  const size = 196;
  const cx = size / 2;
  const cy = size / 2;
  const r = 72;
  const strokeWidth = 24;
  const circumference = 2 * Math.PI * r;

  const svg = svgEl('svg', {
    width: size,
    height: size,
    viewBox: `0 0 ${size} ${size}`,
    role: 'img',
    'aria-label': 'Кольцевая диаграмма структуры расходов',
  });

  // Base track
  svg.appendChild(svgEl('circle', {
    cx,
    cy,
    r,
    fill: 'none',
    stroke: 'var(--bg-elevated)',
    'stroke-width': strokeWidth,
  }));

  const centerLabel = el('span', { className: 'donut-center-label' });
  const centerVal = el('span', { className: 'donut-center-val money' });
  const inspector = el('div', { className: 'chart-inspector' });

  const segmentEls = [];
  const legendEls = [];

  let cumulativeOffset = 0;
  const totalBig = BigInt(totalExpense);

  series.forEach((item, idx) => {
    const segLen = Number((BigInt(item.amount) * BigInt(Math.round(circumference * 100))) / totalBig) / 100;
    const gap = series.length > 1 ? Math.min(3, segLen * 0.2) : 0;
    const visibleLen = Math.max(2, segLen - gap);
    const dashArray = `${visibleLen.toFixed(2)} ${circumference.toFixed(2)}`;
    const dashOffset = -cumulativeOffset;
    cumulativeOffset += segLen;

    const seg = svgEl('circle', {
      cx,
      cy,
      r,
      fill: 'none',
      stroke: item.color || '#A69BFF',
      'stroke-width': strokeWidth,
      'stroke-dasharray': dashArray,
      'stroke-dashoffset': dashOffset.toFixed(2),
      transform: `rotate(-90 ${cx} ${cy})`,
      style: 'cursor: pointer; transition: stroke-width 150ms ease, opacity 150ms ease;',
      tabindex: '0',
      role: 'button',
      'aria-label': `${item.name}: ${fmtMoney(item.amount)}`,
    });

    const selectItem = () => {
      selectedIdx = idx;
      haptic(8, animationsEnabled);
      updateSelection();
    };
    seg.addEventListener('click', selectItem);
    seg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectItem();
      }
    });
    svg.appendChild(seg);
    segmentEls.push(seg);

    const legBtn = el(
      'button',
      {
        type: 'button',
        className: 'legend-item',
        onClick: selectItem,
      },
      el('span', { className: 'legend-dot', style: { backgroundColor: item.color } }),
      el('span', { text: `${item.name} · ${formatBasisPoints(item.shareBps)}` }),
    );
    legendEls.push(legBtn);
  });

  function updateSelection() {
    const active = series[selectedIdx];
    centerLabel.textContent = active.name;
    centerVal.textContent = fmtMoney(active.amount);

    clearNode(inspector);
    inspector.appendChild(
      el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' }, text: active.name }),
    );
    inspector.appendChild(
      el('span', {
        className: 'money',
        text: `${fmtMoney(active.amount)} (${formatBasisPoints(active.shareBps)}) · ${active.count} опер.`,
      }),
    );

    segmentEls.forEach((s, idx) => {
      s.setAttribute('stroke-width', idx === selectedIdx ? String(strokeWidth + 5) : String(strokeWidth - 1));
      s.setAttribute('opacity', idx === selectedIdx ? '1' : '0.68');
    });
    legendEls.forEach((b, idx) => {
      b.classList.toggle('is-selected', idx === selectedIdx);
    });
  }

  const donutWrap = el(
    'div',
    { className: 'donut-wrap' },
    svg,
    el('div', { className: 'donut-center' }, centerLabel, centerVal),
  );

  const card = el(
    'div',
    { className: 'chart-card' },
    el(
      'div',
      { className: 'chart-header' },
      el('h3', { className: 'chart-title', text: 'Структура расходов' }),
      el('span', { className: 'metric-sub money', text: `Всего: ${fmtMoney(totalExpense)}` }),
    ),
    el('div', { className: 'donut-layout' }, donutWrap, inspector, el('div', { className: 'legend-list' }, ...legendEls)),
  );

  updateSelection();
  container.appendChild(card);
}

// 3. Daily Expenses Bar Chart (Analytics #2)
export function renderDailyExpensesBarChart(container, series, avgDaily, fmtMoney, animationsEnabled = true) {
  const hasAny = series && series.some((d) => d.amount > 0);
  if (!hasAny) {
    renderEmptyChartMessage(container, 'Ежедневные расходы', 'За выбранный период нет расходных операций.');
    return;
  }

  clearNode(container);

  // Aggregate long periods (>45 days) into weekly or monthly buckets so SVG bars & labels never overlap
  let displaySeries = series;
  let periodUnit = 'дн.';
  if (series.length > 150) {
    const byMonth = new Map();
    for (const item of series) {
      const ym = item.date.slice(0, 7);
      let bucket = byMonth.get(ym);
      if (!bucket) {
        const mIdx = Number(ym.slice(5, 7)) - 1;
        bucket = {
          date: item.date,
          label: `${MONTH_NAMES_SHORT_RU[mIdx]} ${ym.slice(0, 4)}`,
          axisLabel: MONTH_NAMES_SHORT_RU[mIdx],
          amount: 0,
          count: 0,
        };
        byMonth.set(ym, bucket);
      }
      bucket.amount = safeAdd(bucket.amount, item.amount);
      bucket.count += item.count;
    }
    displaySeries = [...byMonth.values()];
    periodUnit = 'мес.';
  } else if (series.length > 45) {
    displaySeries = [];
    for (let i = 0; i < series.length; i += 7) {
      const chunk = series.slice(i, i + 7);
      let sum = 0;
      let cnt = 0;
      for (const item of chunk) {
        sum = safeAdd(sum, item.amount);
        cnt += item.count;
      }
      displaySeries.push({
        date: chunk[0].date,
        label: chunk.length > 1 ? `${chunk[0].label} – ${chunk[chunk.length - 1].label}` : chunk[0].label,
        axisLabel: `${chunk[0].dayNum}.${chunk[0].date.slice(5, 7)}`,
        amount: sum,
        count: cnt,
      });
    }
    periodUnit = 'нед.';
  }

  let selectedIdx = displaySeries.reduce((best, cur, idx) => (cur.amount > displaySeries[best].amount ? idx : best), 0);
  const width = 340;
  const height = 152;
  const padL = 8;
  const padR = 8;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const guideVal = periodUnit === 'дн.' ? (avgDaily || 0) : 0;
  const maxVal = Math.max(...displaySeries.map((d) => d.amount), guideVal, 1);
  const step = plotW / displaySeries.length;
  const barW = Math.max(2, Math.min(18, step * 0.66));

  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Столбиковый график расходов по периоду',
  });

  // Average horizontal guide (daily mode)
  if (guideVal > 0) {
    const avgY = padT + plotH - (guideVal / maxVal) * plotH;
    svg.appendChild(svgEl('line', {
      x1: padL,
      y1: avgY.toFixed(1),
      x2: width - padR,
      y2: avgY.toFixed(1),
      stroke: 'var(--text-muted)',
      'stroke-width': '1',
      'stroke-dasharray': '4 4',
    }));
  }

  const barRects = [];
  const labelInterval = displaySeries.length <= 10 ? 1 : displaySeries.length <= 20 ? 3 : Math.max(5, Math.ceil(displaySeries.length / 7));

  displaySeries.forEach((item, idx) => {
    const cx = padL + idx * step + step / 2;
    const rawH = item.amount > 0 ? Math.max(4, (item.amount / maxVal) * plotH) : 2;
    const y = padT + plotH - rawH;

    const rect = svgEl('rect', {
      x: (cx - barW / 2).toFixed(1),
      y: y.toFixed(1),
      width: barW.toFixed(1),
      height: rawH.toFixed(1),
      rx: Math.min(4, barW / 2).toFixed(1),
      fill: item.amount > 0 ? 'var(--color-expense)' : 'var(--bg-elevated)',
      style: 'cursor: pointer; transition: opacity 120ms ease;',
    });

    // Transparent larger hit area for comfortable mobile tapping
    const hitArea = svgEl('rect', {
      x: (padL + idx * step).toFixed(1),
      y: padT,
      width: step.toFixed(1),
      height: plotH,
      fill: 'transparent',
      style: 'cursor: pointer;',
      tabindex: '0',
      role: 'button',
      'aria-label': `${item.label}: ${fmtMoney(item.amount)}`,
    });

    const onSelect = () => {
      selectedIdx = idx;
      haptic(8, animationsEnabled);
      updateSelection();
    };
    hitArea.addEventListener('click', onSelect);
    hitArea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    });

    svg.appendChild(rect);
    svg.appendChild(hitArea);
    barRects.push(rect);

    if (idx % labelInterval === 0 || idx === displaySeries.length - 1) {
      const txt = svgEl('text', {
        x: cx.toFixed(1),
        y: height - 5,
        'text-anchor': 'middle',
        fill: 'var(--text-muted)',
        'font-size': '9.5',
      });
      txt.textContent = item.axisLabel ?? String(item.dayNum);
      svg.appendChild(txt);
    }
  });

  const inspector = el('div', { className: 'chart-inspector' });

  function updateSelection() {
    const active = displaySeries[selectedIdx];
    clearNode(inspector);
    inspector.appendChild(el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' }, text: active.label }));
    inspector.appendChild(
      el('span', {
        className: 'money',
        text: `${fmtMoney(active.amount)} · ${active.count} трат`,
      }),
    );

    barRects.forEach((r, idx) => {
      if (displaySeries[idx].amount === 0) {
        r.setAttribute('opacity', idx === selectedIdx ? '0.8' : '0.35');
      } else {
        r.setAttribute('opacity', idx === selectedIdx ? '1' : '0.52');
      }
    });
  }

  updateSelection();

  const chartTitle = periodUnit === 'мес.' ? 'Расходы по месяцам' : periodUnit === 'нед.' ? 'Расходы по неделям' : 'Ежедневные расходы';
  container.appendChild(
    el(
      'div',
      { className: 'chart-card' },
      el(
        'div',
        { className: 'chart-header' },
        el('h3', { className: 'chart-title', text: chartTitle }),
        el('span', { className: 'metric-sub money', text: `Ср.: ${fmtMoney(avgDaily)}/д` }),
      ),
      svg,
      inspector,
    ),
  );
}

// 4. Cumulative Balance Line Chart (Analytics #3 — supports negative balances)
export function renderCumulativeBalanceChart(container, series, fmtMoney, animationsEnabled = true) {
  if (!series || series.length === 0) {
    renderEmptyChartMessage(container, 'Динамика накопленного баланса', 'Добавьте счета или операции для построения линии баланса.');
    return;
  }

  clearNode(container);

  // Downsample long periods (>60 days) evenly so SVG hit areas & X-axis labels stay crisp
  let displaySeries = series;
  const isLongSeries = series.length > 60;
  if (isLongSeries) {
    const maxPoints = 48;
    const stride = (series.length - 1) / (maxPoints - 1);
    displaySeries = [];
    for (let i = 0; i < maxPoints; i += 1) {
      const idx = i === maxPoints - 1 ? series.length - 1 : Math.round(i * stride);
      const item = series[idx];
      const mIdx = Number(item.date.slice(5, 7)) - 1;
      displaySeries.push({
        ...item,
        axisLabel: series.length > 150 ? MONTH_NAMES_SHORT_RU[mIdx] : `${item.dayNum}.${item.date.slice(5, 7)}`,
      });
    }
  }

  let selectedIdx = displaySeries.length - 1;
  const width = 340;
  const height = 152;
  const padX = 10;
  const padT = 14;
  const padB = 24;
  const plotW = width - padX * 2;
  const plotH = height - padT - padB;

  const vals = displaySeries.map((p) => p.balance);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);
  const span = maxVal - minVal;

  const getY = (val) => {
    if (span === 0) return padT + plotH / 2;
    return padT + plotH - ((val - minVal) / span) * plotH;
  };

  const points = displaySeries.map((p, idx) => {
    const x = displaySeries.length === 1 ? width / 2 : padX + (idx / (displaySeries.length - 1)) * plotW;
    return {
      x: Number(x.toFixed(1)),
      y: Number(getY(p.balance).toFixed(1)),
      item: p,
    };
  });

  const gradId = nextGradId('cum_grad');
  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Линейный график накопленного баланса',
  });

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': 'var(--color-accent)', 'stop-opacity': '0.32' }));
  grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': 'var(--color-accent)', 'stop-opacity': '0.0' }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  // Zero baseline when crossing negative <-> positive
  if (minVal < 0 && maxVal > 0) {
    const zeroY = getY(0);
    svg.appendChild(svgEl('line', {
      x1: padX,
      y1: zeroY.toFixed(1),
      x2: width - padX,
      y2: zeroY.toFixed(1),
      stroke: 'var(--color-expense)',
      'stroke-width': '1',
      'stroke-dasharray': '4 4',
      opacity: '0.65',
    }));
  }

  if (points.length > 1) {
    const lineD = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
    const baseLineY = minVal >= 0 ? padT + plotH : (maxVal <= 0 ? padT : getY(0));
    const areaD = `${lineD} L${points[points.length - 1].x} ${baseLineY.toFixed(1)} L${points[0].x} ${baseLineY.toFixed(1)} Z`;

    svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
    svg.appendChild(svgEl('path', {
      d: lineD,
      fill: 'none',
      stroke: minVal < 0 && maxVal <= 0 ? 'var(--color-expense)' : 'var(--color-accent)',
      'stroke-width': '2.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
  }

  const markerLine = svgEl('line', {
    x1: points[selectedIdx].x,
    y1: padT,
    x2: points[selectedIdx].x,
    y2: padT + plotH,
    stroke: 'var(--border-strong)',
    'stroke-width': '1',
    'stroke-dasharray': '3 3',
  });
  const markerDot = svgEl('circle', {
    cx: points[selectedIdx].x,
    cy: points[selectedIdx].y,
    r: 5,
    fill: 'var(--color-accent)',
    stroke: 'var(--bg-card)',
    'stroke-width': '2',
  });
  svg.appendChild(markerLine);
  svg.appendChild(markerDot);

  // Hit columns
  const colW = plotW / displaySeries.length;
  const labelInterval = displaySeries.length <= 10 ? 1 : displaySeries.length <= 20 ? 3 : Math.max(6, Math.ceil(displaySeries.length / 6));
  points.forEach((p, idx) => {
    const hit = svgEl('rect', {
      x: (padX + idx * colW).toFixed(1),
      y: padT,
      width: Math.max(4, colW).toFixed(1),
      height: plotH,
      fill: 'transparent',
      style: 'cursor: pointer;',
      tabindex: '0',
      role: 'button',
      'aria-label': `${p.item.label}: ${fmtMoney(p.item.balance)}`,
    });
    const onSelect = () => {
      selectedIdx = idx;
      haptic(8, animationsEnabled);
      updateSelection();
    };
    hit.addEventListener('click', onSelect);
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    });
    svg.appendChild(hit);

    if (idx % labelInterval === 0 || idx === points.length - 1) {
      const txt = svgEl('text', {
        x: p.x,
        y: height - 5,
        'text-anchor': 'middle',
        fill: 'var(--text-muted)',
        'font-size': '9.5',
      });
      txt.textContent = p.item.axisLabel ?? String(p.item.dayNum);
      svg.appendChild(txt);
    }
  });

  const inspector = el('div', { className: 'chart-inspector' });

  function updateSelection() {
    const pt = points[selectedIdx];
    markerLine.setAttribute('x1', pt.x);
    markerLine.setAttribute('x2', pt.x);
    markerDot.setAttribute('cx', pt.x);
    markerDot.setAttribute('cy', pt.y);
    markerDot.setAttribute('fill', pt.item.balance < 0 ? 'var(--color-expense)' : 'var(--color-accent)');

    clearNode(inspector);
    inspector.appendChild(el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' }, text: pt.item.label }));
    inspector.appendChild(
      el('span', {
        className: `money ${pt.item.balance < 0 ? 'text-expense' : ''}`,
        style: { fontWeight: '700' },
        text: fmtMoney(pt.item.balance),
      }),
    );
  }

  updateSelection();

  container.appendChild(
    el(
      'div',
      { className: 'chart-card' },
      el('div', { className: 'chart-header' }, el('h3', { className: 'chart-title', text: 'Накопленный баланс' })),
      svg,
      inspector,
    ),
  );
}

// 5. Monthly Income vs Expense Comparison Chart (Analytics #4)
export function renderMonthlyComparisonChart(container, series, fmtMoney, animationsEnabled = true) {
  const hasAny = series && series.some((m) => m.income > 0 || m.expense > 0);
  if (!hasAny) {
    renderEmptyChartMessage(container, 'Доходы и расходы по месяцам', 'Недостаточно данных за последние месяцы.');
    return;
  }

  clearNode(container);
  let selectedIdx = series.length - 1;

  const width = 340;
  const height = 160;
  const padL = 8;
  const padR = 8;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxVal = Math.max(...series.flatMap((m) => [m.income, m.expense]), 1);
  const groupW = plotW / series.length;
  const barW = Math.max(5, Math.min(14, groupW * 0.34));

  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Сравнение доходов и расходов по месяцам',
  });

  const groupNodes = [];
  series.forEach((m, idx) => {
    const cx = padL + idx * groupW + groupW / 2;
    const incH = m.income > 0 ? Math.max(4, (m.income / maxVal) * plotH) : 2;
    const expH = m.expense > 0 ? Math.max(4, (m.expense / maxVal) * plotH) : 2;

    const g = svgEl('g');
    const incRect = svgEl('rect', {
      x: (cx - barW - 1.5).toFixed(1),
      y: (padT + plotH - incH).toFixed(1),
      width: barW.toFixed(1),
      height: incH.toFixed(1),
      rx: '3',
      fill: 'var(--color-income)',
    });
    const expRect = svgEl('rect', {
      x: (cx + 1.5).toFixed(1),
      y: (padT + plotH - expH).toFixed(1),
      width: barW.toFixed(1),
      height: expH.toFixed(1),
      rx: '3',
      fill: 'var(--color-expense)',
    });

    const lbl = svgEl('text', {
      x: cx.toFixed(1),
      y: height - 6,
      'text-anchor': 'middle',
      fill: 'var(--text-muted)',
      'font-size': series.length > 8 ? '8.5' : '10',
    });
    lbl.textContent = m.shortLabel;

    const hit = svgEl('rect', {
      x: (padL + idx * groupW).toFixed(1),
      y: padT,
      width: groupW.toFixed(1),
      height: height - padT,
      fill: 'transparent',
      style: 'cursor: pointer;',
      tabindex: '0',
      role: 'button',
      'aria-label': `${m.label}: доходы ${fmtMoney(m.income)}, расходы ${fmtMoney(m.expense)}`,
    });

    const onSelect = () => {
      selectedIdx = idx;
      haptic(8, animationsEnabled);
      updateSelection();
    };
    hit.addEventListener('click', onSelect);
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    });

    g.appendChild(incRect);
    g.appendChild(expRect);
    g.appendChild(lbl);
    g.appendChild(hit);
    svg.appendChild(g);
    groupNodes.push({ incRect, expRect });
  });

  const inspector = el('div', { className: 'chart-inspector' });

  function updateSelection() {
    const m = series[selectedIdx];
    clearNode(inspector);
    inspector.appendChild(el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' }, text: m.label }));
    inspector.appendChild(
      el(
        'span',
        { className: 'money' },
        m.refunds ? el('span', { className: 'text-accent', text: `Возвраты ${fmtMoney(m.refunds)} · ` }) : null,
        el('span', { className: 'text-income', text: `+${fmtMoney(m.income)}` }),
        ' · ',
        el('span', { className: 'text-expense', text: `\u2212${fmtMoney(m.expense)}` }),
      ),
    );
    groupNodes.forEach((n, idx) => {
      const op = idx === selectedIdx ? '1' : '0.48';
      n.incRect.setAttribute('opacity', op);
      n.expRect.setAttribute('opacity', op);
    });
  }

  updateSelection();

  container.appendChild(
    el(
      'div',
      { className: 'chart-card' },
      el(
        'div',
        { className: 'chart-header' },
        el('h3', { className: 'chart-title', text: 'Доходы и расходы по месяцам' }),
        el(
          'div',
          { className: 'row-gap', style: { fontSize: '11px', color: 'var(--text-secondary)' } },
          el('span', { className: 'legend-dot', style: { backgroundColor: 'var(--color-income)' } }),
          'Дох.',
          el('span', { className: 'legend-dot', style: { backgroundColor: 'var(--color-expense)' } }),
          'Расх.',
        ),
      ),
      svg,
      inspector,
    ),
  );
}

// 6. Horizontal Category Expense Bars (Analytics #5)
export function renderCategoryHorizontalBars(container, series, fmtMoney, animationsEnabled = true) {
  if (!series || series.length === 0) {
    renderEmptyChartMessage(container, 'Расходы по категориям', 'Категории появятся после добавления первых расходов.');
    return;
  }

  clearNode(container);
  let selectedIdx = 0;
  const maxAmount = Math.max(...series.map((c) => c.amount), 1);

  const inspector = el('div', { className: 'chart-inspector' });
  const listEl = el('div', { className: 'hbar-list' });
  const rowButtons = [];

  series.forEach((item, idx) => {
    const widthPct = Math.max(4, Math.round((item.amount / maxAmount) * 100));
    const deltaText = item.prevAmount ? formatBasisPoints(item.deltaBps, { showSign: true }) : 'новый';

    const rowBtn = el(
      'button',
      {
        type: 'button',
        className: 'hbar-row',
        onClick: () => {
          selectedIdx = idx;
          haptic(8, animationsEnabled);
          updateSelection();
        },
      },
      el(
        'div',
        { className: 'hbar-top' },
        el(
          'span',
          { className: 'row-gap', style: { minWidth: 0, overflow: 'hidden' } },
          el(
            'span',
            {
              className: 'icon-badge',
              style: { width: '26px', height: '26px', borderRadius: '9px', backgroundColor: `${item.color}24`, color: item.color },
            },
            icon(item.icon, 14),
          ),
          el('span', { style: { fontWeight: '600', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: item.name }),
        ),
        el('span', { className: 'money', style: { fontWeight: '700', flexShrink: 0 }, text: fmtMoney(item.amount) }),
      ),
      el(
        'div',
        { className: 'hbar-track' },
        el('div', { className: 'hbar-fill', style: { width: `${widthPct}%`, backgroundColor: item.color } }),
      ),
      el(
        'div',
        { className: 'row-between', style: { fontSize: '11px', color: 'var(--text-secondary)' } },
        el('span', { text: `${formatBasisPoints(item.shareBps)} · ${item.count} опер.` }),
        el('span', { text: `к прошл. пер.: ${deltaText}` }),
      ),
    );

    listEl.appendChild(rowBtn);
    rowButtons.push(rowBtn);
  });

  function updateSelection() {
    const active = series[selectedIdx];
    clearNode(inspector);
    inspector.appendChild(el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' }, text: active.name }));
    inspector.appendChild(
      el('span', {
        className: 'money',
        text: `${fmtMoney(active.amount)} · доля ${formatBasisPoints(active.shareBps)}`,
      }),
    );
    rowButtons.forEach((b, idx) => b.classList.toggle('is-selected', idx === selectedIdx));
  }

  updateSelection();

  container.appendChild(
    el(
      'div',
      { className: 'chart-card' },
      el('div', { className: 'chart-header' }, el('h3', { className: 'chart-title', text: 'Расходы по категориям' })),
      inspector,
      listEl,
    ),
  );
}

// 7. Calendar Activity Heatmap (Analytics #6)
export function renderCalendarHeatmap(container, heatmapData, fmtMoney, animationsEnabled = true) {
  if (!heatmapData || !heatmapData.days || heatmapData.days.length === 0) {
    renderEmptyChartMessage(container, 'Календарь финансовой активности');
    return;
  }

  clearNode(container);
  let selectedIdx = heatmapData.days.reduce((best, cur, idx) => (cur.expense > heatmapData.days[best].expense ? idx : best), 0);

  const weekdayLabels = heatmapData.firstDayOfWeek === 0 ? WEEKDAY_SHORT_SUN_RU : WEEKDAY_SHORT_MON_RU;
  const weekdaysRow = el(
    'div',
    { className: 'heatmap-weekdays' },
    ...weekdayLabels.map((w) => el('span', { text: w })),
  );

  const grid = el('div', { className: 'heatmap-grid' });
  for (let e = 0; e < heatmapData.leadingEmptyCount; e += 1) {
    grid.appendChild(el('div', { className: 'heatmap-cell is-empty', 'aria-hidden': 'true' }));
  }

  const inspector = el('div', { className: 'chart-inspector' });
  const cellBtns = [];

  heatmapData.days.forEach((day, idx) => {
    const btn = el('button', {
      type: 'button',
      className: `heatmap-cell lvl-${day.level}`,
      text: String(day.dayNum),
      'aria-label': `${day.date}: расходы ${fmtMoney(day.expense)}, доходы ${fmtMoney(day.income)}`,
      onClick: () => {
        selectedIdx = idx;
        haptic(8, animationsEnabled);
        updateSelection();
      },
    });
    grid.appendChild(btn);
    cellBtns.push(btn);
  });

  function updateSelection() {
    const d = heatmapData.days[selectedIdx];
    clearNode(inspector);
    inspector.appendChild(el('span', { style: { fontWeight: '600', color: 'var(--text-primary)' }, text: `${d.dayNum} (${heatmapData.label})` }));
    inspector.appendChild(
      el(
        'span',
        { className: 'money' },
        `Расход: ${fmtMoney(d.expense)} · Доход: ${fmtMoney(d.income)} (${d.txCount} опер.)`,
        d.refunds ? ` · Возвраты ${fmtMoney(d.refunds)}` : null,
      ),
    );
    cellBtns.forEach((b, idx) => b.classList.toggle('is-selected', idx === selectedIdx));
  }

  updateSelection();

  container.appendChild(
    el(
      'div',
      { className: 'chart-card' },
      el(
        'div',
        { className: 'chart-header' },
        el('h3', { className: 'chart-title', text: 'Календарь активности' }),
        el('span', { className: 'metric-sub', text: heatmapData.label }),
      ),
      weekdaysRow,
      grid,
      inspector,
    ),
  );
}
