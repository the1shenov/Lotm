import { runAll } from './harness.js';
import './finance.test.js';
import './storage.test.js';
import './accounts-transactions.test.js';
import './analytics-budget.test.js';
import './import-export-security.test.js';
import './mbank-import.test.js';
import './android-storage.test.js';

const summary = await runAll();
for (const r of summary.results) {
  const mark = r.ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${r.suiteName} :: ${r.name}`);
  if (!r.ok) {
    console.error(`   -> ${r.error?.stack || r.error}`);
  }
}

console.log(`\nTotal: ${summary.total}, Passed: ${summary.passed}, Failed: ${summary.failed}`);
if (summary.failed > 0) {
  process.exitCode = 1;
}
