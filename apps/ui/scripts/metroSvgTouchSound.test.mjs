import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('Metro excludes SVG Android touch sound only in the SVG web graph', () => {
  const { resolver } = require('../metro.config.js');
  const svgRoot = dirname(require.resolve('react-native-svg/package.json'));
  const nativeTarget = { type: 'sourceFile', filePath: join(svgRoot, 'src/fabric/NativeSvgSoundModule.ts') };
  const originModulePath = join(svgRoot, 'src/lib/SvgTouchableMixin.ts');
  const request = '../fabric/NativeSvgSoundModule';
  const context = {
    originModulePath,
    mainFields: ['react-native', 'browser', 'main'],
    resolveRequest: () => nativeTarget,
  };

  assert.deepEqual(resolver.resolveRequest(context, request, 'web'), { type: 'empty' });
  assert.deepEqual(resolver.resolveRequest(context, request, 'android'), nativeTarget);
  assert.deepEqual(resolver.resolveRequest({
    ...context,
    originModulePath: join(svgRoot, 'src/lib/OtherImporter.ts'),
  }, request, 'web'), nativeTarget);
});
