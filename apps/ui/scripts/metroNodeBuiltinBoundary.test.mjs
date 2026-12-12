// @happier-test-preparation source
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import './metroPrivateEntityDependencies.test.mjs';

const require = createRequire(import.meta.url);
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(uiRoot, '../..');

// Expo's resolver chain is the boundary below the app resolver: on web it maps an
// uninstalled Node builtin to `{ type: 'empty' }`, otherwise it resolves the npm package.
function expoChain(moduleName) {
  if (moduleName === 'events') return { type: 'sourceFile', filePath: join(repoRoot, 'node_modules/events/events.js') };
  return { type: 'empty' };
}

test('the app resolver refuses Node builtins stubbed into a first-party UI graph on every platform', () => {
  const { resolver } = require('../metro.config.js');
  const firstParty = join(repoRoot, 'packages/cli-common/src/machines/managed/index.ts');
  const thirdParty = join(repoRoot, 'node_modules/some-dependency/index.js');
  const requests = [
    { platform: 'ios', origin: firstParty, moduleName: 'node:stream' },
    { platform: 'android', origin: firstParty, moduleName: 'async_hooks' },
    { platform: 'web', origin: firstParty, moduleName: 'node:stream' },
    // Third-party dormant Node branches keep their stub; installed polyfills stay real.
    { platform: 'ios', origin: thirdParty, moduleName: 'node:stream' },
    { platform: 'web', origin: thirdParty, moduleName: 'node:stream' },
    { platform: 'web', origin: firstParty, moduleName: 'events' },
  ];
  const refused = [];
  const resolved = [];
  for (const request of requests) {
    const context = {
      originModulePath: request.origin,
      mainFields: ['react-native', 'browser', 'main'],
      resolveRequest: (_context, moduleName) => expoChain(moduleName),
    };
    try {
      resolved.push(resolver.resolveRequest(context, request.moduleName, request.platform));
    } catch (error) {
      assert.equal(error.type, 'NotFoundError');
      assert.equal(error.filename, request.origin);
      refused.push(`${request.platform}:${request.moduleName}`);
    }
  }
  assert.deepEqual(refused, ['ios:node:stream', 'android:async_hooks', 'web:node:stream']);
  assert.equal(resolved.length, 3);
});
