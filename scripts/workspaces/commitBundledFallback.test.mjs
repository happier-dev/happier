// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import test from 'node:test';
import { isRollingDeferredProductOutput } from './commitTreeEntryLoads.mjs';

test('rolling recovery can publish SDK declarations but cannot replace runtime copies or source', () => {
  assert.equal(isRollingDeferredProductOutput('apps/cli/assets/bundled-plugin-manifests/codex.json'), false);
  assert.equal(isRollingDeferredProductOutput('packages/plugin-sdk/src/actions/dtos/example.generated.ts'), true);
  assert.equal(isRollingDeferredProductOutput('packages/plugins/codex/src/manifest.ts'), false);
  assert.equal(isRollingDeferredProductOutput('packages/protocol/src/tools/autoApprovedNames.generated.ts'), false);
});
