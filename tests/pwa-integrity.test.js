import { suite, test, assert, skip } from './harness.js';

const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);

const JS_KEYWORDS = new Set([
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in',
  'instanceof', 'let', 'new', 'null', 'of', 'return', 'static', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'async', 'from', 'as', 'get', 'set',
]);

const KNOWN_BROWSER_GLOBALS = new Set([
  'Array', 'ArrayBuffer', 'BigInt', 'Blob', 'Boolean', 'Date', 'DataView', 'Error', 'Float64Array',
  'Int32Array', 'Intl', 'JSON', 'Map', 'Math', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError',
  'Reflect', 'RegExp', 'Set', 'String', 'Symbol', 'TextDecoder', 'TextEncoder', 'TypeError',
  'Uint8Array', 'Uint16Array', 'Uint32Array', 'URL', 'WeakMap', 'WeakSet', 'Worker', 'AbortController',
  'clearTimeout', 'console', 'crypto', 'document', 'encodeURIComponent', 'fetch', 'globalThis',
  'importScripts', 'isFinite', 'isNaN', 'localStorage', 'navigator', 'parseFloat', 'parseInt',
  'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'self', 'setInterval',
  'clearInterval', 'setTimeout', 'structuredClone', 'window', 'Response', 'Request', 'Headers',
  'caches', 'location', 'File', 'FileReader', 'Event', 'CustomEvent', 'HTMLElement', 'Node',
  'XLSX', 'Capacitor',
]);

function stripCommentsAndStrings(code) {
  let out = '';
  let i = 0;
  let prevNonSpace = '';
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    // Skip regex literals so quotes/brackets inside regexes don't desynchronize parsing
    if (ch === '/' && (!prevNonSpace || '([{,;:!?=+-*%&|^~<>'.includes(prevNonSpace) || /\b(?:return|throw|case|in|of)$/.test(out.trimEnd()))) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < code.length && code[j] !== '\n') {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === '[') inClass = true;
        else if (code[j] === ']') inClass = false;
        else if (code[j] === '/' && !inClass) { closed = true; j += 1; break; }
        j += 1;
      }
      if (closed) {
        while (j < code.length && /[a-z]/i.test(code[j])) j += 1;
        out += ' /re/ ';
        prevNonSpace = '/';
        i = j;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ' ';
      prevNonSpace = quote;
      i += 1;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === '\\') i += 2;
        else i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '`') {
      out += ' ';
      prevNonSpace = '`';
      i += 1;
      while (i < code.length && code[i] !== '`') {
        if (code[i] === '\\') {
          i += 2;
        } else if (code[i] === '$' && code[i + 1] === '{') {
          out += ' ( ';
          i += 2;
          let depth = 1;
          while (i < code.length && depth > 0) {
            if (code[i] === '{') depth += 1;
            else if (code[i] === '}') depth -= 1;
            if (depth > 0) out += code[i];
            i += 1;
          }
          out += ' ) ';
        } else {
          i += 1;
        }
      }
      i += 1;
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) prevNonSpace = ch;
    i += 1;
  }
  return out;
}

function collectDeclaredNames(cleanCode) {
  const declared = new Set();
  // Imports: import { a, b as c } from ..., import x from ..., import * as ns from ...
  for (const m of cleanCode.matchAll(/import\s+([\s\S]*?)\s+from\s+/g)) {
    const clause = m[1];
    for (const part of clause.split(/[,\n{}*]+/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(trimmed);
      if (asMatch) declared.add(asMatch[1]);
      else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) declared.add(trimmed);
    }
  }
  // Function & class declarations
  for (const m of cleanCode.matchAll(/\b(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) {
    declared.add(m[1]);
  }
  // Variable declarations (simple + object/array destructuring)
  for (const m of cleanCode.matchAll(/\b(?:const|let|var)\s+([^=;\n]+?)(?==|;|\bin\b|\bof\b|\n)/g)) {
    const lhs = m[1].replace(/[A-Za-z_$][\w$]*\s*:/g, ' ');
    for (const id of lhs.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      if (!JS_KEYWORDS.has(id[1])) declared.add(id[1]);
    }
  }
  // Function / arrow / catch parameter names (approximate; safe for catching missing imports)
  for (const m of cleanCode.matchAll(/\(([^()]*)\)\s*(?:=>|\{)/g)) {
    const params = m[1].replace(/=\s*[^,{}[\]]+/g, '').replace(/[A-Za-z_$][\w$]*\s*:/g, ' ');
    for (const id of params.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      if (!JS_KEYWORDS.has(id[1])) declared.add(id[1]);
    }
  }
  for (const m of cleanCode.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) {
    if (!JS_KEYWORDS.has(m[1])) declared.add(m[1]);
  }
  return declared;
}

suite('PWA & Security Integrity Checks', () => {
  test('sw.js precaches the app shell, module graph, workers and their scripts', async () => {
    if (!isNode) skip('Требуется Node.js для чтения файловой системы');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');

    const root = fileURLToPath(new URL('../', import.meta.url));
    const swText = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const precacheMatch = /const PRECACHE_PATHS\s*=\s*\[([\s\S]*?)\];/.exec(swText);
    assert.ok(precacheMatch, 'PRECACHE_PATHS not found in sw.js');
    const precacheSet = new Set(
      [...precacheMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]),
    );

    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    const queue = [
      './index.html',
      ...Array.from(html.matchAll(/\b(?:src|href)=["'](\.\/[^"']+)["']/g), (m) => m[1]),
      ...manifest.icons.map((icon) => icon.src),
    ];
    const visited = new Set();
    while (queue.length > 0) {
      const rel = queue.shift();
      if (visited.has(rel)) continue;
      visited.add(rel);
      assert.ok(precacheSet.has(rel), `Missing from sw.js PRECACHE_PATHS: ${rel}`);

      if (!rel.startsWith('./js/')) continue;
      const code = fs.readFileSync(path.join(root, rel), 'utf8');
      // Module specifiers, new Worker(new URL(..., import.meta.url)) and importScripts.
      const importRe = /(?:\bfrom|\bimport(?:Scripts)?|new\s+URL)\s*\(?\s*['"](\.\.?\/[^'"]+\.js)['"]/g;
      for (const [, specifier] of code.matchAll(importRe)) {
        queue.push('./' + path.posix.join(path.posix.dirname(rel), specifier));
      }
    }

    // Verify all precached non-root paths exist on disk
    for (const rel of precacheSet) {
      if (rel === './') continue;
      assert.ok(fs.existsSync(path.join(root, rel.slice(2))), `Stale PRECACHE_PATHS entry: ${rel}`);
      if (rel.endsWith('.js')) assert.ok(visited.has(rel), `Unreachable precached script: ${rel}`);
    }
  });

  test('index.html sets strict CSP & referrer policy and JS codebase has zero innerHTML/eval', async () => {
    if (!isNode) skip('Требуется Node.js для проверки исходников');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');

    const root = fileURLToPath(new URL('../', import.meta.url));
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.match(html, /name="referrer"\s+content="no-referrer"/);

    const walk = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith('.js')) out.push(full);
      }
      return out;
    };

    for (const file of walk(path.join(root, 'js'))) {
      const code = fs.readFileSync(file, 'utf8');
      const stripped = code.replace(/\/\/.*$/gm, '');
      assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\beval\s*\(/.test(stripped), false, `Forbidden DOM/eval sink in ${file}`);
    }
  });

  test('all js/** modules have zero undeclared free function calls (no-undef static check)', async () => {
    if (!isNode) skip('Требуется Node.js для статического анализа модулей');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');

    const root = fileURLToPath(new URL('../', import.meta.url));
    const walk = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith('.js')) out.push(full);
      }
      return out;
    };

    const issues = [];
    for (const file of walk(path.join(root, 'js'))) {
      const raw = fs.readFileSync(file, 'utf8');
      const clean = stripCommentsAndStrings(raw);
      const declared = collectDeclaredNames(clean);
      const callRe = /(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/gm;
      let m;
      while ((m = callRe.exec(clean)) !== null) {
        const name = m[2];
        if (JS_KEYWORDS.has(name) || KNOWN_BROWSER_GLOBALS.has(name) || declared.has(name)) continue;
        // Skip class/object method definitions: `methodName(...) {`
        const afterParenIdx = callRe.lastIndex;
        let depth = 1;
        let k = afterParenIdx;
        while (k < clean.length && depth > 0) {
          if (clean[k] === '(') depth += 1;
          else if (clean[k] === ')') depth -= 1;
          k += 1;
        }
        const rest = clean.slice(k).trimStart();
        if (rest.startsWith('{')) continue;
        const rel = path.relative(root, file).replace(/\\/g, '/');
        issues.push(`${rel}: undeclared call ${name}()`);
      }
    }
    assert.deepEqual(issues, [], `Found undeclared function calls:\n${issues.join('\n')}`);
  });

  test('sw.js isolates caches per scope and refuses to overwrite index.html shell with JSON navigation', async () => {
    if (!isNode) skip('Требуется Node.js для моделирования Service Worker');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const vm = await import('node:vm');
    const { fileURLToPath } = await import('node:url');

    const root = fileURLToPath(new URL('../', import.meta.url));
    const swCode = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

    const cacheStorage = new Map();
    const openCache = (name) => {
      if (!cacheStorage.has(name)) cacheStorage.set(name, new Map());
      const bucket = cacheStorage.get(name);
      return {
        async addAll(urls) {
          for (const u of urls) {
            const ct = u.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8';
            bucket.set(u, { ok: true, type: 'basic', headers: new Map([['content-type', ct]]), body: u, clone() { return this; } });
          }
        },
        async match(req) {
          const key = typeof req === 'string' ? req : req.url;
          return bucket.get(key) || undefined;
        },
        async put(req, resp) {
          const key = typeof req === 'string' ? req : req.url;
          bucket.set(key, resp);
        },
      };
    };

    // Pre-populate a sibling app cache on the same origin, a prefix-colliding sibling cache, AND an older version of this app's cache
    cacheStorage.set('pf-cache-sibling-v1.0.0', new Map([['https://example.test/sibling/index.html', 'sibling']]));
    cacheStorage.set('pf-cache-Lotm-test-v1.0.0', new Map([['https://example.test/Lotm-test/index.html', 'prefix-sibling']]));
    cacheStorage.set('pf-cache-Lotm-v1.0.0', new Map([['https://example.test/Lotm/index.html', 'old']]));

    const listeners = new Map();
    const waitPromises = [];
    const fetchMock = async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          type: 'basic',
          headers: new Map([['content-type', 'application/json']]),
          body: '{"name":"Ledger"}',
          clone() { return this; },
        };
      }
      return {
        ok: true,
        type: 'basic',
        headers: new Map([['content-type', 'text/html; charset=utf-8']]),
        body: '<!DOCTYPE html><div id="view-home"></div>',
        clone() { return this; },
      };
    };

    const sandbox = {
      URL,
      Response: { error: () => ({ ok: false, type: 'error' }) },
      fetch: fetchMock,
      caches: {
        open: async (name) => openCache(name),
        keys: async () => [...cacheStorage.keys()],
        delete: async (name) => cacheStorage.delete(name),
      },
      self: {
        location: { origin: 'https://example.test' },
        registration: { scope: 'https://example.test/Lotm/' },
        clients: { claim: async () => {} },
        skipWaiting: () => {},
        addEventListener: (type, fn) => listeners.set(type, fn),
      },
    };
    vm.runInNewContext(swCode, sandbox);

    const runEvent = async (type, extra = {}) => {
      const pending = [];
      let responsePromise = null;
      const evt = {
        ...extra,
        waitUntil: (p) => pending.push(Promise.resolve(p)),
        respondWith: (p) => { responsePromise = Promise.resolve(p); },
      };
      listeners.get(type)(evt);
      const resp = responsePromise ? await responsePromise : undefined;
      await Promise.all(pending);
      return resp;
    };

    await runEvent('install');
    await runEvent('activate');

    // Sibling app caches (including prefix-colliding Lotm-test) MUST survive; old Lotm cache MUST be cleaned up
    assert.equal(cacheStorage.has('pf-cache-sibling-v1.0.0'), true);
    assert.equal(cacheStorage.has('pf-cache-Lotm-test-v1.0.0'), true);
    assert.equal(cacheStorage.has('pf-cache-Lotm-v1.0.0'), false);
    const expectedVersion = swCode.match(/CACHE_SCHEMA_VERSION\s*=\s*'([^']+)'/)[1];
    assert.equal(cacheStorage.has(`pf-cache-Lotm-${expectedVersion}`), true);

    // Navigating to /Lotm (without trailing slash) MUST serve the cached app shell instead of bypassing SW
    const rootNoSlashNav = await runEvent('fetch', {
      request: { method: 'GET', mode: 'navigate', url: 'https://example.test/Lotm' },
    });
    assert.ok(rootNoSlashNav, 'rootNoSlash navigation must be intercepted');
    assert.match(rootNoSlashNav.headers.get('content-type'), /text\/html/);

    // Navigating directly to /Lotm/manifest.json MUST NOT overwrite /Lotm/index.html shell
    const manifestNav = await runEvent('fetch', {
      request: { method: 'GET', mode: 'navigate', url: 'https://example.test/Lotm/manifest.json' },
    });
    assert.equal(manifestNav.headers.get('content-type'), 'application/json');

    const cachedShell = cacheStorage.get(`pf-cache-Lotm-${expectedVersion}`).get('https://example.test/Lotm/index.html');
    assert.match(cachedShell.headers.get('content-type'), /text\/html/);
  });

  test('AndroidManifest removes INTERNET permission and disables cloud backup', async () => {
    if (!isNode) skip('Требуется Node.js для чтения AndroidManifest.xml');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');

    const root = fileURLToPath(new URL('../', import.meta.url));
    const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /android\.permission\.INTERNET.*tools:node="remove"/);
    assert.match(manifest, /android:allowBackup="false"/);
    assert.match(manifest, /android:usesCleartextTraffic="false"/);
  });
});
