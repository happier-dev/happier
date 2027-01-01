import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { resolveUiWebExportEnv } from '../pipeline/release/build-ui-web-bundle.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('release UI web bundle export enables Expo Router web modal support', () => {
  const script = fs.readFileSync(
    path.join(repoRoot, 'scripts', 'pipeline', 'release', 'build-ui-web-bundle.mjs'),
    'utf8',
  );

  assert.match(script, /EXPO_UNSTABLE_WEB_MODAL:\s*'1'/);
});

test('the release export reads the plugin pages its own preparation wrote', () => {
  const env = resolveUiWebExportEnv({ baseEnv: {}, channel: 'preview' });
  assert.equal(
    env.HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY,
    path.join(repoRoot, 'apps', 'ui', '.expo', 'hstack', 'plugin-ui-inputs', 'inventory.js'),
  );
});
