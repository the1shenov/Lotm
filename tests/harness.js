// Zero-dependency test harness compatible with Node.js and Browser ES Modules

const registeredTests = [];
let currentSuite = 'Общие';

export function suite(name, fn) {
  const prevSuite = currentSuite;
  currentSuite = name;
  try {
    fn();
  } finally {
    currentSuite = prevSuite;
  }
}

export function test(name, fn) {
  registeredTests.push({ suiteName: currentSuite, name, fn });
}

function deepEqualValues(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualValues(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqualValues(a[key], b[key])) return false;
  }
  return true;
}

function formatVal(val) {
  try {
    return JSON.stringify(val, (_, v) => (typeof v === 'bigint' ? `${v}n` : v));
  } catch {
    return String(val);
  }
}

export const assert = {
  ok(cond, msg = 'Expected condition to be truthy') {
    if (!cond) throw new Error(msg);
  },
  equal(actual, expected, msg) {
    if (!Object.is(actual, expected)) {
      throw new Error(msg || `Expected ${formatVal(expected)}, got ${formatVal(actual)}`);
    }
  },
  notEqual(actual, unexpected, msg) {
    if (Object.is(actual, unexpected)) {
      throw new Error(msg || `Expected value not to equal ${formatVal(unexpected)}`);
    }
  },
  deepEqual(actual, expected, msg) {
    if (!deepEqualValues(actual, expected)) {
      throw new Error(msg || `Expected deepEqual:\n  expected: ${formatVal(expected)}\n  actual:   ${formatVal(actual)}`);
    }
  },
  throws(fn, matcher, msg) {
    let threw = false;
    let err = null;
    try {
      fn();
    } catch (e) {
      threw = true;
      err = e;
    }
    if (!threw) {
      throw new Error(msg || 'Expected function to throw, but it did not');
    }
    if (matcher) {
      if (typeof matcher === 'function' && !(err instanceof matcher)) {
        throw new Error(msg || `Expected error instance of ${matcher.name}, got ${err?.constructor?.name}`);
      }
      if (matcher instanceof RegExp && !matcher.test(String(err?.message || err))) {
        throw new Error(msg || `Expected error matching ${matcher}, got "${err?.message || err}"`);
      }
    }
  },
  match(value, regex, msg) {
    if (!regex.test(String(value))) {
      throw new Error(msg || `Expected "${value}" to match ${regex}`);
    }
  },
};

class SkipTestError extends Error {
  constructor(reason = 'Skipped') {
    super(reason);
    this.isSkip = true;
  }
}

export function skip(reason = 'Skipped') {
  throw new SkipTestError(reason);
}

export async function runAll() {
  const results = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const item of registeredTests) {
    try {
      await item.fn();
      passed += 1;
      results.push({ suiteName: item.suiteName, name: item.name, ok: true, skipped: false, error: null });
    } catch (err) {
      if (err?.isSkip) {
        skipped += 1;
        results.push({ suiteName: item.suiteName, name: item.name, ok: true, skipped: true, reason: err.message, error: null });
      } else {
        failed += 1;
        results.push({ suiteName: item.suiteName, name: item.name, ok: false, skipped: false, error: err });
      }
    }
  }

  return {
    passed,
    failed,
    skipped,
    total: registeredTests.length,
    results,
  };
}
