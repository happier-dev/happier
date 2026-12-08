import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Configuration contract only: a packaged WebView response still needs live QA.
test('desktop config enforces the step-one CSP without restricting guest scripts', async () => {
  const config = JSON.parse(await readFile(new URL('../apps/ui/src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const csp = config.app.security.csp;
  assert.equal(typeof csp, 'string');
  for (const directive of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"]) {
    assert.ok(csp.split(';').map(value => value.trim()).includes(directive), directive);
  }
  assert.ok(!csp.includes('script-src'));
  assert.ok(!csp.includes('connect-src'));
  // P03 2026-12-07 15:30: step 1 only. Delete this override when step 2
  // enforces strict script-src on desktop after moving guests to URL frames.
  assert.deepEqual(config.app.security.dangerousDisableAssetCspModification, ['script-src', 'style-src']);
});
