import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';

const repoRoot = new URL('../..', import.meta.url).pathname;

test('manual tests dispatch can run an exact bounded UI E2E spec selection', async () => {
  const dispatch = await readFile(join(repoRoot, '.github', 'workflows', 'tests-dispatch.yml'), 'utf8');
  const reusable = await readFile(join(repoRoot, '.github', 'workflows', 'tests.yml'), 'utf8');

  assert.match(dispatch, /ui_e2e_specs:/, 'manual dispatch should expose the optional exact-spec selection');
  assert.match(dispatch, /ui_e2e_specs:\s*\$\{\{\s*needs\.resolve\.outputs\.ui_e2e_specs\s*\}\}/, 'dispatch should pass only the admitted selection to the reusable workflow');
  assert.match(reusable, /UI_E2E_SPECS:\s*\$\{\{\s*inputs\.ui_e2e_specs\s*\}\}/, 'the UI E2E job should receive the selection only as environment data');
  assert.match(reusable, /packages\/tests\/suites\/ui-e2e\/\*\.spec\.ts/, 'targeted specs should be restricted to the canonical UI E2E directory');
  assert.match(reusable, /pnpm run test:e2e:ui --config playwright\.ui-ci\.config\.mjs "\$\{specs\[@\]\}"/, 'validated specs should be passed as a quoted argument array');
  assert.match(reusable, /node scripts\/ci\/select-ui-e2e-shard\.mjs --shard "\$\{\{ matrix\.shard \}\}\/18"/, 'full runs should balance complete spec files through the canonical shard selector');
  assert.doesNotMatch(reusable, /test:e2e:ui -- --shard=/, 'the workflow should not use index-based Playwright sharding');
  assert.match(reusable, /\[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18\]/, 'an empty selection should preserve the complete eighteen-shard gate');
  const mediaUploads = YAML.parse(reusable).jobs['ui-e2e'].steps.filter((step) =>
    step.uses?.startsWith('actions/upload-artifact@') && step.with.name.includes('ui-e2e-playwright-artifacts'),
  );
  assert.ok(mediaUploads.length > 0, 'UI E2E failures should retain browser media');
  for (const upload of mediaUploads) {
    assert.equal(upload.with['compression-level'], 0, 'failure artifacts should skip recompressing browser media');
  }
});
