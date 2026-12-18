// Safe DOM utilities (zero innerHTML), SVG icon library, haptic feedback,
// balance animations, swipeable BottomSheet, Toast (with Undo), and Confirm Dialog.

const SVG_NS = 'http://www.w3.org/2000/svg';

export function el(tag, props = null, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'className' || key === 'class') {
        node.className = val;
      } else if (key === 'text') {
        node.textContent = String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val)) {
          if (dv !== undefined && dv !== null) {
            node.dataset[dk] = String(dv);
          }
        }
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(node.style, val);
      } else if (key.startsWith('on')) {
        if (typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        }
      } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden' || key === 'readOnly') {
        node[key] = Boolean(val);
      } else if (key === 'value') {
        node.value = String(val);
      } else {
        node.setAttribute(key, val === true ? '' : String(val));
      }
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      node.appendChild(child);
    }
  }
  return node;
}

export function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child instanceof Node) node.appendChild(child);
  }
  return node;
}

const ICON_SHAPES = {
  home: [
    ['path', { d: 'M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' }],
  ],
  chart: [
    ['path', { d: 'M4 19h16' }],
    ['path', { d: 'M7 16V9' }],
    ['path', { d: 'M12 16V5' }],
    ['path', { d: 'M17 16v-4' }],
  ],
  plus: [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'M5 12h14' }],
  ],
  target: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['circle', { cx: 12, cy: 12, r: 5 }],
    ['circle', { cx: 12, cy: 12, r: 1.5 }],
  ],
  lock: [
    ['rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 }],
    ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }],
  ],
  archive: [
    ['rect', { x: 3, y: 4, width: 18, height: 4, rx: 1 }],
    ['path', { d: 'M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8' }],
    ['path', { d: 'M10 12h4' }],
  ],
  info: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 16v-4M12 8h.01' }],
  ],
  clock: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 7v5l3 2' }],
  ],
  refresh: [
    ['path', { d: 'M20 11a8 8 0 0 0-14.6-4.4L4 8' }],
    ['path', { d: 'M4 4v4h4' }],
    ['path', { d: 'M4 13a8 8 0 0 0 14.6 4.4L20 16' }],
    ['path', { d: 'M20 20v-4h-4' }],
  ],
  settings: [
    ['circle', { cx: 12, cy: 12, r: 3 }],
    ['path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z' }],
  ],
  eye: [
    ['path', { d: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z' }],
    ['circle', { cx: 12, cy: 12, r: 2.5 }],
  ],
  eyeOff: [
    ['path', { d: 'M3 3l18 18' }],
    ['path', { d: 'M10.6 10.6a2.5 2.5 0 0 0 2.8 2.8' }],
    ['path', { d: 'M9.4 5.2A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.3 4.3' }],
    ['path', { d: 'M6.2 6.2A17 17 0 0 0 2 12s3.5 7 10 7a10.4 10.4 0 0 0 4.5-1' }],
  ],
  chevronLeft: [['path', { d: 'M15 6l-6 6 6 6' }]],
  chevronRight: [['path', { d: 'M9 6l6 6-6 6' }]],
  chevronDown: [['path', { d: 'M6 9l6 6 6-6' }]],
  search: [
    ['circle', { cx: 11, cy: 11, r: 7 }],
    ['path', { d: 'M20 20l-3.5-3.5' }],
  ],
  filter: [['path', { d: 'M4 6h16M7 12h10M10 18h4' }]],
  close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
  check: [['path', { d: 'M5 12l5 5L20 7' }]],
  trash: [
    ['path', { d: 'M4 7h16' }],
    ['path', { d: 'M9 7V4h6v3' }],
    ['path', { d: 'M7 7l1 13h8l1-13' }],
  ],
  edit: [
    ['path', { d: 'M12 20h9' }],
    ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' }],
  ],
  swap: [
    ['path', { d: 'M7 16V4m0 0L3 8m4-4l4 4' }],
    ['path', { d: 'M17 8v12m0 0l4-4m-4 4l-4-4' }],
  ],
  arrowUp: [['path', { d: 'M12 19V5m0 0l-6 6m6-6l6 6' }]],
  arrowDown: [['path', { d: 'M12 5v14m0 0l-6-6m6 6l6-6' }]],
  download: [
    ['path', { d: 'M12 4v11m0 0l-4-4m4 4l4-4' }],
    ['path', { d: 'M4 19h16' }],
  ],
  upload: [
    ['path', { d: 'M12 15V4m0 0l-4 4m4-4l4 4' }],
    ['path', { d: 'M4 19h16' }],
  ],
  shield: [['path', { d: 'M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z' }]],
  alert: [
    ['path', { d: 'M12 9v4m0 4h.01' }],
    ['path', { d: 'M10.3 3.9L2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z' }],
  ],
  calendar: [
    ['rect', { x: 3, y: 5, width: 18, height: 16, rx: 3 }],
    ['path', { d: 'M3 10h18M8 3v4M16 3v4' }],
  ],
  cart: [
    ['circle', { cx: 9, cy: 19, r: 1.5 }],
    ['circle', { cx: 17, cy: 19, r: 1.5 }],
    ['path', { d: 'M3 4h2l2.4 10.5a1 1 0 0 0 1 .8h8.8a1 1 0 0 0 1-.8L20 7H6' }],
  ],
  coffee: [
    ['path', { d: 'M4 8h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8z' }],
    ['path', { d: 'M16 9h2a2.5 2.5 0 0 1 0 5h-2' }],
    ['path', { d: 'M8 4v2M12 4v2' }],
  ],
  car: [
    ['path', { d: 'M5 12l2-5h10l2 5v6h-2v-2H7v2H5v-6z' }],
    ['circle', { cx: 7.5, cy: 14, r: 1 }],
    ['circle', { cx: 16.5, cy: 14, r: 1 }],
  ],
  wifi: [
    ['path', { d: 'M3 9a13 13 0 0 1 18 0' }],
    ['path', { d: 'M6.5 13a8 8 0 0 1 11 0' }],
    ['path', { d: 'M10 17a3 3 0 0 1 4 0' }],
    ['circle', { cx: 12, cy: 20, r: 0.8 }],
  ],
  repeat: [
    ['path', { d: 'M17 2l4 4-4 4' }],
    ['path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' }],
    ['path', { d: 'M7 22l-4-4 4-4' }],
    ['path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' }],
  ],
  book: [
    ['path', { d: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5z' }],
    ['path', { d: 'M6 17h13' }],
  ],
  heart: [['path', { d: 'M12 20s-7-4.5-9-8.5A5.2 5.2 0 0 1 12 6a5.2 5.2 0 0 1 9 5.5C19 15.5 12 20 12 20z' }]],
  gamepad: [
    ['rect', { x: 2, y: 7, width: 20, height: 11, rx: 5 }],
    ['path', { d: 'M7 12h4M9 10v4' }],
    ['circle', { cx: 15.5, cy: 11.5, r: 0.8 }],
    ['circle', { cx: 17.5, cy: 13.5, r: 0.8 }],
  ],
  shirt: [['path', { d: 'M8 4l4 2 4-2 5 4-2 4-3-1v9H8v-9l-3 1-2-4 5-4z' }]],
  bag: [
    ['path', { d: 'M5 8h14l-1 12H6L5 8z' }],
    ['path', { d: 'M9 8V6a3 3 0 0 1 6 0v2' }],
  ],
  gift: [
    ['rect', { x: 3, y: 8, width: 18, height: 4, rx: 1 }],
    ['path', { d: 'M5 12v8h14v-8M12 8v12' }],
    ['path', { d: 'M12 8H8.5a2 2 0 1 1 0-4C11 4 12 8 12 8zm0 0h3.5a2 2 0 1 0 0-4C13 4 12 8 12 8z' }],
  ],
  dots: [
    ['circle', { cx: 6, cy: 12, r: 1.4 }],
    ['circle', { cx: 12, cy: 12, r: 1.4 }],
    ['circle', { cx: 18, cy: 12, r: 1.4 }],
  ],
  briefcase: [
    ['rect', { x: 3, y: 7, width: 18, height: 13, rx: 3 }],
    ['path', { d: 'M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }],
  ],
  bolt: [['path', { d: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z' }]],
  graduation: [
    ['path', { d: 'M2 10l10-5 10 5-10 5-10-5z' }],
    ['path', { d: 'M6 12v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5' }],
  ],
  undo: [
    ['path', { d: 'M9 14L4 9l5-5' }],
    ['path', { d: 'M4 9h10a6 6 0 1 1 0 12h-3' }],
  ],
  percent: [
    ['path', { d: 'M19 5L5 19' }],
    ['circle', { cx: 7, cy: 7, r: 2 }],
    ['circle', { cx: 17, cy: 17, r: 2 }],
  ],
  plusCircle: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 8v8M8 12h8' }],
  ],
  smartphone: [
    ['rect', { x: 6, y: 2, width: 12, height: 20, rx: 3 }],
    ['path', { d: 'M11 18h2' }],
  ],
  wallet: [
    ['rect', { x: 3, y: 6, width: 18, height: 13, rx: 3 }],
    ['path', { d: 'M16 12h5v3h-5a1.5 1.5 0 0 1 0-3z' }],
    ['path', { d: 'M6 6V5a2 2 0 0 1 2-2h9' }],
  ],
  card: [
    ['rect', { x: 2, y: 5, width: 20, height: 14, rx: 3 }],
    ['path', { d: 'M2 10h20M6 15h4' }],
  ],
  piggy: [
    ['path', { d: 'M5 13a6 6 0 0 1 11-3.3L19 9v4l-1.5 1.2A5.8 5.8 0 0 1 14 19H9l-1 2H6v-2.2A5.8 5.8 0 0 1 5 13z' }],
    ['circle', { cx: 14, cy: 10.5, r: 0.8 }],
  ],
  layers: [
    ['path', { d: 'M12 3l9 4.5-9 4.5-9-4.5L12 3z' }],
    ['path', { d: 'M3 12l9 4.5 9-4.5' }],
    ['path', { d: 'M3 16.5L12 21l9-4.5' }],
  ],
  laptop: [
    ['rect', { x: 4, y: 5, width: 16, height: 11, rx: 2 }],
    ['path', { d: 'M2 19h20' }],
  ],
  tag: [
    ['path', { d: 'M20 12l-8 8-9-9V4h7l10 8z' }],
    ['circle', { cx: 7.5, cy: 7.5, r: 1 }],
  ],
  star: [['path', { d: 'M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9L12 3z' }]],
  sparkles: [
    ['path', { d: 'M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z' }],
    ['path', { d: 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z' }],
  ],
  user: [
    ['circle', { cx: 12, cy: 8, r: 4 }],
    ['path', { d: 'M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6' }],
  ],
  utensils: [
    ['path', { d: 'M6 3v7a2 2 0 0 0 4 0V3M8 10v11' }],
    ['path', { d: 'M16 3v18M16 3c2 1 3 3 3 6h-3' }],
  ],
  dumbbell: [['path', { d: 'M6 7v10M18 7v10M3 9v6M21 9v6M6 12h12' }]],
};

export const PICKABLE_CATEGORY_ICONS = [
  'cart', 'coffee', 'car', 'home', 'wifi', 'repeat', 'book', 'heart',
  'gamepad', 'shirt', 'bag', 'gift', 'briefcase', 'bolt', 'graduation',
  'utensils', 'dumbbell', 'laptop', 'tag', 'star',
];

export const PICKABLE_COLORS = [
  '#5DD6A0', '#A69BFF', '#FF777F', '#F5B942', '#60A5FA',
  '#38BDF8', '#C084FC', '#F472B6', '#FB923C', '#94949F',
];

const ICON_ALIASES = {
  add: 'plus',
  analytics: 'chart',
  planning: 'target',
};

export function icon(name, size = 20, className = '') {
  const resolved = ICON_ALIASES[name] || name;
  const shapes = ICON_SHAPES[resolved] || ICON_SHAPES.dots;
  const svg = svgEl('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.85',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    class: className || undefined,
  });

  for (const [tag, attrs] of shapes) {
    svg.appendChild(svgEl(tag, attrs));
  }
  return svg;
}

export function haptic(pattern = 10, enabled = true) {
  if (!enabled) return;
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore if vibration blocked
    }
  }
}

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const activeMoneyAnimations = new WeakMap();

export function animateMoneyValue(element, fromTyiyn, toTyiyn, formatter, animationsEnabled = true) {
  if (!element) return;
  const prevRaf = activeMoneyAnimations.get(element);
  if (prevRaf !== undefined) {
    cancelAnimationFrame(prevRaf);
    activeMoneyAnimations.delete(element);
  }
  if (!animationsEnabled || prefersReducedMotion() || fromTyiyn === toTyiyn) {
    element.textContent = formatter(toTyiyn);
    return;
  }
  const duration = 360;
  const start = performance.now();
  const fromBig = BigInt(fromTyiyn);
  const deltaBig = BigInt(toTyiyn) - fromBig;

  function step(now) {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const scaled = BigInt(Math.round(eased * 10000));
    const currentBig = fromBig + (deltaBig * scaled) / 10000n;
    const current = Number(currentBig);
    element.textContent = formatter(Number.isSafeInteger(current) ? current : toTyiyn);
    if (t < 1) {
      activeMoneyAnimations.set(element, requestAnimationFrame(step));
    } else {
      activeMoneyAnimations.delete(element);
      element.textContent = formatter(toTyiyn);
    }
  }
  activeMoneyAnimations.set(element, requestAnimationFrame(step));
}

// Keyboard viewport handler for sticky bottom sheet footers
export function initKeyboardViewportSync() {
  if (typeof window === 'undefined' || !window.visualViewport) return;
  const vv = window.visualViewport;
  const update = () => {
    const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--keyboard-inset', `${inset}px`);
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
}

// Toast Manager with Undo support
export class ToastManager {
  constructor(rootEl) {
    this.rootEl = rootEl;
    this.timer = null;
  }

  show(message, { actionLabel = null, onAction = null, durationMs = 4500 } = {}) {
    clearNode(this.rootEl);
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const item = el(
      'div',
      { className: 'toast-item', role: 'status' },
      el('span', { className: 'toast-msg', text: message }),
      actionLabel && onAction
        ? el('button', {
            type: 'button',
            className: 'toast-action',
            text: actionLabel,
            onClick: () => {
              this.dismiss();
              onAction();
            },
          })
        : null,
    );

    this.rootEl.appendChild(item);
    this.timer = setTimeout(() => this.dismiss(), durationMs);
  }

  dismiss() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    clearNode(this.rootEl);
  }
}

// Swipeable Bottom Sheet Manager
export class BottomSheetManager {
  constructor(rootEl) {
    this.rootEl = rootEl;
    this.activeClose = null;
  }

  open({ title, renderBody, renderFooter = null, onClose = null }) {
    this.close();
    this.rootEl.hidden = false;

    const backdrop = el('div', {
      className: 'sheet-backdrop',
      onClick: () => closeSheet(),
    });

    const sheet = el('div', {
      className: 'bottom-sheet',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
    });

    const closeBtn = el(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        'aria-label': 'Закрыть',
        onClick: () => closeSheet(),
      },
      icon('close', 18),
    );

    const dragArea = el(
      'div',
      { className: 'sheet-drag-area' },
      el('div', { className: 'sheet-handle' }),
      el(
        'div',
        { className: 'sheet-header-row' },
        el('h2', { className: 'sheet-title', text: title }),
        closeBtn,
      ),
    );

    const body = el('div', { className: 'sheet-body' });
    renderBody(body, { close: () => closeSheet() });

    sheet.appendChild(dragArea);
    sheet.appendChild(body);

    if (renderFooter) {
      const footer = el('div', { className: 'sheet-footer' });
      renderFooter(footer, { close: () => closeSheet() });
      sheet.appendChild(footer);
    }

    // Touch swipe down on drag handle/header to dismiss
    let startY = 0;
    let deltaY = 0;
    let dragging = false;

    const onTouchStart = (e) => {
      if (e.touches.length !== 1) return;
      startY = e.touches[0].clientY;
      deltaY = 0;
      dragging = true;
      sheet.style.transition = 'none';
    };

    const onTouchMove = (e) => {
      if (!dragging) return;
      deltaY = Math.max(0, e.touches[0].clientY - startY);
      if (deltaY > 0) {
        sheet.style.transform = `translateY(${deltaY}px)`;
      }
    };

    const onTouchEnd = () => {
      if (!dragging) return;
      dragging = false;
      sheet.style.transition = '';
      if (deltaY > 90) {
        closeSheet();
      } else {
        sheet.style.transform = '';
      }
    };

    dragArea.addEventListener('touchstart', onTouchStart, { passive: true });
    dragArea.addEventListener('touchmove', onTouchMove, { passive: true });
    dragArea.addEventListener('touchend', onTouchEnd);

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && activeConfirmCount === 0) {
        closeSheet();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const closeSheet = () => {
      window.removeEventListener('keydown', onKeyDown);
      clearNode(this.rootEl);
      this.rootEl.hidden = true;
      this.activeClose = null;
      if (onClose) onClose();
    };

    this.activeClose = closeSheet;
    this.rootEl.appendChild(backdrop);
    this.rootEl.appendChild(sheet);

    return { close: closeSheet, sheet, body };
  }

  close() {
    if (this.activeClose) {
      this.activeClose();
    }
  }
}

// Starting a browser download does not prove that the file was saved.
// Compare bytes, including any BOM and invalid JSON, without parsing the file.
export async function matchesRecoveryFile(file, content) {
  const expected = new TextEncoder().encode(content);
  if (!file || file.size !== expected.byteLength) return false;
  const actual = new Uint8Array(await file.arrayBuffer());
  return actual.length === expected.length && actual.every((byte, i) => byte === expected[i]);
}

function recoveryFilePicker(content, confirmButton) {
  const status = el('span', { role: 'status', className: 'text-muted',
    text: 'Выберите сохранённый файл для проверки. Он останется на устройстве.' });
  const input = el('input', {
    type: 'file', accept: '.json,application/json', 'aria-label': 'Проверить аварийную копию',
    style: { maxWidth: '100%' },
    onChange: async () => {
      confirmButton.disabled = true;
      const file = input.files[0];
      if (!file) return;
      status.textContent = 'Проверяем файл…';
      try {
        const matches = await matchesRecoveryFile(file, content);
        if (input.files[0] !== file) return;
        confirmButton.disabled = !matches;
        status.textContent = matches ? 'Копия проверена.' : 'Содержимое отличается. Выберите точную копию.';
      } catch {
        if (input.files[0] === file) status.textContent = 'Не удалось прочитать файл. Повторите выбор.';
      }
    },
  });
  return el('label', { className: 'stack-xs' }, status, input);
}

const activeConfirmCleanup = new WeakMap();
let activeConfirmCount = 0;

// Custom accessible modal dialog (replaces alert/confirm)
export function openConfirmDialog(rootEl, { title, message, confirmLabel = 'Подтвердить', cancelLabel = 'Отмена', danger = false, extraActions = [], requiredCopy = null }) {
  const prevCleanup = activeConfirmCleanup.get(rootEl);
  if (prevCleanup) {
    prevCleanup(false);
  }
  return new Promise((resolve) => {
    clearNode(rootEl);
    rootEl.hidden = false;
    activeConfirmCount += 1;

    let settled = false;
    const close = (result) => {
      if (settled) return;
      settled = true;
      activeConfirmCount = Math.max(0, activeConfirmCount - 1);
      activeConfirmCleanup.delete(rootEl);
      window.removeEventListener('keydown', onKey, true);
      clearNode(rootEl);
      rootEl.hidden = true;
      resolve(result);
    };
    activeConfirmCleanup.set(rootEl, close);

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        close(false);
      }
    };
    window.addEventListener('keydown', onKey, true);

    const backdrop = el('div', {
      className: 'sheet-backdrop',
      onClick: () => close(false),
    });

    const confirmButton = el('button', {
      type: 'button',
      className: danger ? 'btn-danger' : 'btn-primary',
      text: confirmLabel,
      disabled: requiredCopy !== null,
      onClick: () => { if (!confirmButton.disabled) close(true); },
    });

    const card = el(
      'div',
      { className: 'dialog-card', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
      el('h3', { style: { margin: 0, fontSize: '18px' }, text: title }),
      el('p', { style: { margin: 0, fontSize: '14px', color: 'var(--text-secondary)' }, text: message }),
      ...extraActions.map((act) =>
        el('button', {
          type: 'button',
          className: 'btn-secondary',
          text: act.label,
          onClick: () => act.onClick(),
        }),
      ),
      requiredCopy !== null ? recoveryFilePicker(requiredCopy, confirmButton) : null,
      el(
        'div',
        { className: 'filter-grid-2' },
        cancelLabel
          ? el('button', {
              type: 'button',
              className: 'btn-secondary',
              text: cancelLabel,
              onClick: () => close(false),
            })
          : null,
        confirmButton,
      ),
    );

    rootEl.appendChild(backdrop);
    rootEl.appendChild(card);
  });
}
