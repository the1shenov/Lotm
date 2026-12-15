import { runAll } from './harness.js';
import './finance.test.js';
import './storage.test.js';
import './android-storage.test.js';
import './accounts-transactions.test.js';
import './analytics-budget.test.js';
import './import-export-security.test.js';
import './mbank-import.test.js';
import './pwa-integrity.test.js';

const summary = await runAll();
for (const r of summary.results) {
  const mark = r.skipped ? 'SKIP' : (r.ok ? 'PASS' : 'FAIL');
  console.log(`[${mark}] ${r.suiteName} :: ${r.name}${r.skipped && r.reason ? ` (${r.reason})` : ''}`);
  if (!r.ok) {
    console.error(`   -> ${r.error?.stack || r.error}`);
  }
}

console.log(`\nTotal: ${summary.total}, Passed: ${summary.passed}, Skipped: ${summary.skipped}, Failed: ${summary.failed}`);
if (summary.failed > 0) {
  process.exitCode = 1;
}
