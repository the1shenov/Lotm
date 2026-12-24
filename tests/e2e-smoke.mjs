import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));

function resolveChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/data/user/0/com.agy/files/runtime/bin/chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('which', [name], { encoding: 'utf8' }).trim();
      if (found) return found;
    } catch {}
  }
  throw new Error('Chromium/Chrome binary not found. Set CHROME_PATH.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (!urlPath.startsWith('/Lotm')) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      let rel = urlPath.slice('/Lotm'.length);
      if (!rel || rel === '/') rel = '/index.html';
      const filePath = path.join(ROOT_DIR, rel);
      if (!filePath.startsWith(ROOT_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.events.get(msg.method) || []) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, []);
    this.events.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed');
    }
    return res.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await sleep(100);
  }
  throw new Error(`Timeout waiting for: ${label}`);
}

const chromeBin = resolveChromeBinary();
const { server, port } = await startServer();
const baseUrl = `http://127.0.0.1:${port}/Lotm/`;
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-e2e-'));
const cdpPort = 9222 + Math.floor(Math.random() * 500);

const chromeArgs = [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${userDataDir}`,
  '--window-size=390,844',
  '--disable-extensions',
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank',
];

const chrome = spawn(chromeBin, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
const pageErrors = [];
let client;

try {
  const target = await waitFor(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const list = await r.json();
      return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch { return null; }
  }, 'Chromium CDP target', 15000);

  client = new CDPClient(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Network.enable');
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });

  client.on('Runtime.exceptionThrown', (params) => {
    const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Unknown exception';
    pageErrors.push(`EXCEPTION: ${desc}`);
  });
  client.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      pageErrors.push(`CONSOLE_ERROR: ${params.args.map((a) => a.value ?? a.description).join(' ')}`);
    }
  });

  // 1. Clean Onboarding (P0-01)
  await client.send('Page.navigate', { url: baseUrl });
  await waitFor(() => client.eval(`Boolean(document.getElementById('onboarding-root')) && !document.getElementById('onboarding-root').hidden`), 'onboarding visible');
  await client.eval(`(() => {
    const root = document.getElementById('onboarding-root');
    const inputs = root.querySelectorAll('input');
    inputs[0].value = 'Азамат';
    inputs[2].value = '';
    const startBtn = [...root.querySelectorAll('button')].find(b => b.textContent.includes('Начать учёт финансов'));
    startBtn.click();
  })()`);
  await waitFor(() => client.eval(`document.getElementById('onboarding-root')?.hidden && document.getElementById('view-home')?.textContent?.includes('Азамат')`), 'home rendered after onboarding');
  console.log('[E2E PASS] Onboarding completed cleanly');

  // 2. New Transaction Sheet (P0-02): expense, 2nd account, transfer & reload persistence
  await client.eval(`document.getElementById('nav-add-btn').click()`);
  await waitFor(() => client.eval(`!document.getElementById('sheet-root')?.hidden`), 'tx sheet open');
  await client.eval(`(() => {
    const sheet = document.getElementById('sheet-root');
    sheet.querySelector('input.amount-input').value = '150,50';
    [...sheet.querySelectorAll('button')].find(b => b.textContent.includes('Сохранить операцию')).click();
  })()`);
  await waitFor(() => client.eval(`document.getElementById('sheet-root')?.hidden && document.getElementById('view-home')?.textContent?.includes('150,50')`), 'expense saved');

  await client.eval(`document.querySelector('#view-home .ledger-actions [aria-expanded]').click()`);
  await client.eval(`document.querySelector('#view-home .ledger-more:not([hidden]) .account-pill-card').click()`);
  await waitFor(() => client.eval(`!document.getElementById('sheet-root')?.hidden && document.getElementById('sheet-root')?.textContent?.includes('Новый счёт')`), 'account sheet open');
  await client.eval(`(() => {
    const sheet = document.getElementById('sheet-root');
    const inputs = sheet.querySelectorAll('input');
    inputs[0].value = 'Наличные';
    inputs[1].value = '500';
    [...sheet.querySelectorAll('button')].find(b => b.textContent.includes('Создать счёт')).click();
  })()`);
  await waitFor(() => client.eval(`document.getElementById('sheet-root')?.hidden && document.getElementById('view-home')?.textContent?.includes('Наличные')`), '2nd account created');

  await client.eval(`document.getElementById('nav-add-btn').click()`);
  await waitFor(() => client.eval(`!document.getElementById('sheet-root')?.hidden`), 'transfer sheet open');
  await client.eval(`(() => {
    const sheet = document.getElementById('sheet-root');
    [...sheet.querySelectorAll('button.seg-btn')].find(b => b.textContent === 'Перевод').click();
    sheet.querySelector('input.amount-input').value = '100';
    [...sheet.querySelectorAll('button')].find(b => b.textContent.includes('Сохранить операцию')).click();
  })()`);
  await waitFor(() => client.eval(`document.getElementById('sheet-root')?.hidden`), 'transfer saved');

  await client.send('Page.reload', {});
  await waitFor(() => client.eval(`Boolean(document.getElementById('view-home')?.textContent?.includes('349,50'))`), 'persisted balance 349,50');
  console.log('[E2E PASS] Transactions, accounts & reload persistence verified');

  const scopeCheck = await client.eval(`(() => {
    const home = document.getElementById('view-home');
    const balance = () => home.querySelector('.ledger-value').textContent;
    const totals = () => home.querySelector('.ledger-metrics').textContent;
    const all = balance();
    const month = totals();
    home.querySelector('.month-nav-btn').click();
    const previous = balance() === all && totals() !== month && !!home.querySelector('.empty-state');
    home.querySelector('[aria-label="Следующий месяц"]').click();
    const cash = [...home.querySelectorAll('.ledger-accounts button')].find(b => b.textContent === 'Наличные');
    cash.click();
    const scoped = balance() !== all && totals() !== month && home.querySelectorAll('.tx-row').length === 1;
    home.querySelector('.ledger-accounts button').click();
    return previous && scoped && balance() === all && totals() === month;
  })()`);
  if (!scopeCheck) throw new Error('Home balance, period or account scope mismatch');
  console.log('[E2E PASS] Home balance, period and account scope verified');

  // 3. Custom Analytics Period (P1-10)
  await client.eval(`document.querySelector('[data-nav="analytics"]').click()`);
  await waitFor(() => client.eval(`!document.getElementById('view-analytics')?.hidden`), 'analytics visible');
  await client.eval(`[...document.querySelectorAll('#view-analytics button.chip-btn')].find(b => b.textContent === 'Период').click()`);
  await waitFor(() => client.eval(`document.querySelectorAll('#view-analytics input[type="date"]').length === 2`), 'custom date inputs');
  await client.eval(`(() => {
    const [startEl] = document.querySelectorAll('#view-analytics input[type="date"]');
    startEl.value = '2026-12-01';
    startEl.dispatchEvent(new Event('change', { bubbles: true }));
    const [, endEl] = document.querySelectorAll('#view-analytics input[type="date"]');
    endEl.value = '2026-12-31';
    endEl.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(200);
  console.log('[E2E PASS] Analytics custom period inputs verified');

  // 4. Service Worker offline shell & JSON navigation protection (P1-11)
  await waitFor(() => client.eval(`navigator.serviceWorker.ready.then(r => Boolean(r.active))`), 'SW active');
  await client.send('Page.reload', {});
  await waitFor(() => client.eval(`Boolean(navigator.serviceWorker.controller)`), 'SW controlling page');
  await client.send('Page.navigate', { url: `${baseUrl}manifest.json` });
  await waitFor(() => client.eval(`Boolean(document.body?.textContent?.includes('"Ledger"'))`), 'manifest.json opened');
  await client.send('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
  });
  await client.send('Page.navigate', { url: baseUrl });
  await waitFor(() => client.eval(`Boolean(document.getElementById('view-home')?.textContent?.includes('349,50'))`), 'offline HTML shell preserved');
  await client.send('Network.emulateNetworkConditions', {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  console.log('[E2E PASS] Service Worker offline shell survived manifest.json navigation');

  // Exercise the actual BIFF8 worker and the preview on a narrow screen.
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 320, height: 700, deviceScaleFactor: 1, mobile: true,
  });
  const XLSX = (await import('../vendor/xlsx.full.min.js')).default;
  const workbook = XLSX.utils.book_new();
  const ride = ['08.02.2025 10:30', 'Транспорт', 10, null, 'Проезд'];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Валюта: KGS'], ['Текущий остаток средств: 80,00'],
    ['Дата', 'Получатель', 'Дебет', 'Кредит', 'Операция'],
    ride, ride, ['09.02.2025 10:30', 'Магазин', null, 5, 'Возврат'],
    ['Средства на начало периода:', 100], ['Средства на конец периода:', 85],
  ]), 'Test');
  const encoded = XLSX.write(workbook, { type: 'base64', bookType: 'biff8' });
  await client.eval(`(async () => {
    const api = await import('./js/sheets/import-export-sheets.js');
    const bytes = Uint8Array.from(atob('${encoded}'), ch => ch.charCodeAt(0));
    api.openMBankImportSheet(await api.readMBankFile(new File([bytes], 'demo.xls')));
    const account = document.querySelector('#sheet-root select');
    account.selectedIndex = 1;
    account.dispatchEvent(new Event('change'));
  })()`);
  await waitFor(() => client.eval(`document.querySelector('.mbank-selection')?.textContent.includes('Выбрано 3')`), 'MBank selection');
  await sleep(350);
  const reviewOK = await client.eval(`(() => {
    const root = document.querySelector('#sheet-root');
    const filter = (value) => {
      const select = root.querySelector('[aria-label="Фильтр операций"]');
      select.value = value;
      select.dispatchEvent(new Event('change'));
      return root.querySelectorAll('.mbank-preview-row').length;
    };
    const body = root.querySelector('.sheet-body');
    if (body.scrollWidth > body.clientWidth + 1 || !body.textContent.includes('85,00')) return false;
    if (filter('possible') !== 2) return false;
    const forecast = () => root.querySelector('.mbank-selection .mbank-line:last-child strong').textContent;
    const before = forecast();
    root.querySelector('input[type=checkbox]').click();
    if (before === forecast() || !root.querySelector('.sheet-footer').textContent.includes('2')) return false;
    return filter('excluded') === 1 && filter('refunds') === 1 && filter('all') === 3 &&
      !root.querySelector('input[type=checkbox]').checked && body.scrollWidth <= body.clientWidth + 1;
  })()`);
  if (!reviewOK) throw new Error('Mobile MBank preview, filters or forecast failed');
  console.log('[E2E PASS] MBank XLS worker, 320px layout, filters, selection and forecast');
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });

  // 5. Browser test runner tests/index.html (P2-14)
  await client.send('Page.navigate', { url: `${baseUrl}tests/index.html` });
  const browserSummary = await waitFor(() => client.eval(`(() => {
    const el = document.getElementById('summary');
    if (!el || !el.dataset.total) return null;
    return {
      total: Number(el.dataset.total),
      passed: Number(el.dataset.passed),
      skipped: Number(el.dataset.skipped),
      failed: Number(el.dataset.failed),
    };
  })()`), 'tests/index.html completion');
  if (browserSummary.failed !== 0 || browserSummary.skipped !== 5) {
    throw new Error(`Unexpected browser test summary: ${JSON.stringify(browserSummary)}`);
  }
  console.log(`[E2E PASS] Browser tests/index.html: ${JSON.stringify(browserSummary)}`);

  // 6. Android mock demo->personal race (P0-03)
  await client.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      let snap = { revision: 0, payload: '{}' };
      try {
        const saved = sessionStorage.getItem('__mock_snap__');
        if (saved) snap = JSON.parse(saved);
      } catch {}
      const persist = () => { try { sessionStorage.setItem('__mock_snap__', JSON.stringify(snap)); } catch {} };
      window.Capacitor = {
        getPlatform: () => 'android',
        isNativePlatform: () => true,
        Plugins: {
          LedgerNative: {
            async readProfiles() { return JSON.parse(JSON.stringify(snap)); },
            async writeProfiles({ payload, revision }) {
              await new Promise((r) => setTimeout(r, 80));
              if (revision !== snap.revision) throw new Error('STALE_REVISION');
              snap = { revision: revision + 1, payload };
              persist();
              return { revision: snap.revision };
            },
            async setScreenPrivacy({ enabled }) { return { enabled: Boolean(enabled) }; },
            async setSystemBarsTheme() {},
            async minimize() {},
          },
        },
      };
    })();`,
  });
  await client.send('Page.navigate', { url: baseUrl });
  await waitFor(() => client.eval(`Boolean(document.getElementById('onboarding-root')) && !document.getElementById('onboarding-root').hidden`), 'android mock onboarding');
  await client.eval(`(() => {
    const root = document.getElementById('onboarding-root');
    root.querySelectorAll('input')[0].value = 'PERSONAL_ANDROID_999';
    [...root.querySelectorAll('button')].find(b => b.textContent.includes('Начать учёт финансов')).click();
  })()`);
  await waitFor(() => client.eval(`document.getElementById('onboarding-root')?.hidden && document.getElementById('view-home')?.textContent?.includes('PERSONAL_ANDROID_999')`), 'android personal saved');

  await client.eval(`document.querySelector('[data-nav="settings"]').click()`);
  await waitFor(() => client.eval(`!document.getElementById('view-settings')?.hidden`), 'settings open');
  await client.eval(`document.querySelector('[aria-label="Демонстрационный режим"]').click()`);
  await waitFor(() => client.eval(`document.querySelector('[aria-label="Демонстрационный режим"]')?.getAttribute('aria-checked') === 'true'`), 'demo enabled on android');

  await client.eval(`(() => {
    document.querySelector('[aria-label="Демонстрационный режим"]').click();
    setTimeout(() => {
      document.querySelector('[aria-label="Конфиденциальность"]')?.click();
    }, 10);
  })()`);
  await sleep(400);

  await client.send('Page.reload', {});
  await waitFor(() => client.eval(`Boolean(document.getElementById('view-home')?.textContent?.includes('PERSONAL_ANDROID_999'))`), 'android personal profile intact');
  const raceCheck = await client.eval(`(() => {
    const snap = JSON.parse(sessionStorage.getItem('__mock_snap__'));
    const map = JSON.parse(snap.payload);
    const personal = JSON.parse(map.pf_data_v2);
    return {
      demoFlag: map.pf_demo_active || null,
      userName: personal.settings.userName,
      txCount: personal.transactions.length,
    };
  })()`);
  if (raceCheck.demoFlag !== null || raceCheck.userName !== 'PERSONAL_ANDROID_999' || raceCheck.txCount !== 0) {
    throw new Error(`Android race check failed: ${JSON.stringify(raceCheck)}`);
  }
  console.log(`[E2E PASS] Android demo->personal race blocked cleanly: ${JSON.stringify(raceCheck)}`);

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught browser errors detected:\n${pageErrors.join('\n')}`);
  }
  console.log('[E2E PASS] 0 uncaught console/page errors');
} finally {
  client?.close();
  chrome.kill('SIGKILL');
  server.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
