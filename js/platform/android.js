// Android-only adapter. Shares the exact StorageSession contract and schema with Web storage.
import {
  loadState,
  enableDemoMode,
  isDemoMode,
  isAllowedStorageKey,
} from './storage.js';

const LIMIT = 32 * 1024 * 1024;
const textEncoder = new TextEncoder();

export function getAndroidBridge(scope = globalThis) {
  const cap = scope.Capacitor;
  if (cap?.getPlatform?.() !== 'android' || !cap.isNativePlatform?.()) return null;
  const bridge = cap.Plugins?.LedgerNative;
  if (!bridge) throw new Error('Не удалось запустить внутреннее хранилище Ledger.');
  return bridge;
}

function memoryStore(input = {}) {
  const map = new Map(Object.entries(input));
  return {
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem(key, value) {
      if (!isAllowedStorageKey(key)) throw new Error('Недопустимый ключ внутреннего хранилища.');
      map.set(key, String(value));
    },
    removeItem: (key) => map.delete(key),
    values: () => Object.fromEntries(map),
  };
}

function decode(payload) {
  const values = JSON.parse(payload);
  if (!values || typeof values !== 'object' || Array.isArray(values) ||
      Object.entries(values).some(([k, v]) => !isAllowedStorageKey(k) || typeof v !== 'string')) {
    throw new Error('Не удалось проверить внутреннее хранилище. Данные не изменены.');
  }
  return values;
}

function areMapsEqual(a, b) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

export function createAndroidStorage(bridge, load = loadState) {
  let values = null;
  let nativeRevision = null;
  let sessionRevision = 0;
  let unprotectedRaw;
  let queue = Promise.resolve();

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function apply(op, initial = false, { expectedRevision = sessionRevision, expectedDemo, verifiedCopy } = {}) {
    return enqueue(async () => {
      if (initial) {
        const result = await bridge.readProfiles();
        const nextRevision = result?.revision;
        if (!Number.isSafeInteger(nextRevision) || nextRevision < 0) {
          throw new Error('Недопустимая версия хранилища.');
        }
        values = decode(result.payload);
        nativeRevision = nextRevision;
      }
      if (values === null) throw new Error('Внутреннее хранилище не открыто.');
      if (!initial && expectedRevision !== sessionRevision) {
        throw new Error('Данные изменились. Обновите экран и повторите действие.');
      }
      if (!initial && expectedDemo !== undefined && isDemoMode(memoryStore(values)) !== expectedDemo) {
        throw new Error('Режим профиля изменился. Повторите действие.');
      }
      if (!initial && unprotectedRaw !== undefined && verifiedCopy !== unprotectedRaw && op !== enableDemoMode) {
        throw new Error('Сначала сохраните и проверьте аварийную копию профиля.');
      }

      const store = memoryStore(values);
      const result = op(store);
      if (result?.ok === false) return result;

      const next = store.values();
      const changed = !areMapsEqual(values, next);
      if (changed) {
        const payload = JSON.stringify(next);
        if (textEncoder.encode(payload).length > LIMIT) {
          throw new Error('Внутреннее хранилище превысило 32 МБ. Данные не изменены.');
        }
        const saved = await bridge.writeProfiles({ payload, revision: nativeRevision });
        if (saved?.revision !== nativeRevision + 1) {
          throw new Error('Не удалось подтвердить сохранение. Перезапустите Ledger.');
        }
        values = next;
        nativeRevision = saved.revision;
      }

      if (result?.recoveryBackedUp === false) unprotectedRaw = result.recoveryRaw;
      else if (result?.ok !== false) unprotectedRaw = undefined;

      if (initial || changed) sessionRevision += 1;
      return result;
    });
  }

  function getUsageInfo() {
    const current = values ?? {};
    const payload = JSON.stringify(current);
    const usedBytes = textEncoder.encode(payload).length;
    const itemCount = Object.keys(current).length;
    const percentUsed = Math.min(100, Math.round((usedBytes / LIMIT) * 100));
    return { usedBytes, itemCount, quotaBytes: LIMIT, percentUsed };
  }

  return {
    get revision() { return sessionRevision; },
    quotaBytes: LIMIT,
    load: () => apply(load, true),
    write: (op, options) => apply(op, false, options),
    getStore: () => memoryStore(values ?? {}),
    getUsageInfo,
  };
}

export async function applyAndroidScreenPrivacy(bridge, enabled) {
  const target = Boolean(enabled);
  if (!bridge || typeof bridge.setScreenPrivacy !== 'function') {
    return { ok: false, enabled: null, message: 'Защита экрана недоступна на этой платформе.' };
  }
  try {
    const res = await bridge.setScreenPrivacy({ enabled: target });
    const actual = res && typeof res.enabled === 'boolean' ? res.enabled : target;
    if (actual !== target) {
      return {
        ok: false,
        enabled: actual,
        message: 'Система не подтвердила изменение защиты экрана.',
      };
    }
    return { ok: true, enabled: actual };
  } catch (err) {
    return {
      ok: false,
      enabled: null,
      message: err?.message || 'Не удалось изменить защиту экрана.',
    };
  }
}

export async function applyAndroidSystemBarsTheme(bridge, effectiveTheme) {
  if (!bridge || typeof bridge.setSystemBarsTheme !== 'function') return;
  try {
    await bridge.setSystemBarsTheme({ theme: effectiveTheme === 'light' ? 'light' : 'dark' });
  } catch {
    // Ignore on mocks or older native wrappers
  }
}

export const androidStoreLimitBytes = LIMIT;
