import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { build } from 'esbuild';
import ts from 'typescript';

test('every normalized plugin-visible client-capable Action exposes its declared string selector', async t => {
  const started = performance.now();
  const bundled = await build({
    stdin: { contents: `import { listActionSpecs, PLUGIN_ACTION_INPUT_SCHEMAS } from './packages/protocol/src/actions/actionSpecs.ts';
      function hasSelector(schema, required) {
        const def = schema._zod.def;
        if (def.type === 'union') return def.options.every(option => hasSelector(option, required));
        if (def.type === 'intersection') return hasSelector(def.left, required) && hasSelector(def.right, required);
        if (def.type !== 'object') return false;
        const selector = def.shape.clientId;
        return Boolean(selector && selector.safeParse(undefined).success === !required
          && selector.safeParse('exact-client').success && !selector.safeParse(1).success);
      }
      export const actions = listActionSpecs().filter(spec => spec.surfaces.plugin && spec.outputSchema
        && (spec.executionPlacement === 'client' || spec.executionPlacements?.includes('client')))
        .map(spec => ({ id: spec.id, required: spec.requireClientId === true }));
      export const runtimeMissing = actions.filter(({ id, required }) => !hasSelector(PLUGIN_ACTION_INPUT_SCHEMAS[id], required));
      // Dynamic invocation uses the neutral parser adapter, not a native object.
      const invoke = PLUGIN_ACTION_INPUT_SCHEMAS['action.invoke'];
      const request = { action: { pluginId: 'acme.plugin', localId: 'open-details' } };
      const selected = invoke.safeParse({ ...request, clientId: 'exact-client' });
      export const outerSelectorValid = invoke.safeParse(request).success && selected.success
        && selected.data.clientId === 'exact-client' && !invoke.safeParse({ ...request, clientId: 1 }).success;`,
    resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'node', format: 'cjs', conditions: ['happier-source'],
    tsconfigRaw: {}, logLevel: 'silent',
  });
  const runtime = { exports: {} };
  runInThisContext(`(function(module, exports, require) { ${bundled.outputFiles[0].text}\n})`,
    { filename: resolve('packages/protocol/src/actions/actionSpecs.ts') })(runtime, runtime.exports, createRequire(import.meta.url));
  const { actions, runtimeMissing, outerSelectorValid } = runtime.exports;
  assert.ok(actions.length > 0, 'the real normalized catalog must be loaded');
  assert.deepEqual(runtimeMissing, [], 'the normalized runtime schemas must admit the same selector');
  assert.equal(outerSelectorValid, true, 'outer action.invoke must admit and retain only an optional string selector');
  const path = resolve('packages/plugin-sdk/src/actions/actionTypeMap.generated.ts');
  const program = ts.createProgram([path], { strict: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(path);
  const symbol = checker.getExportsOfModule(checker.getSymbolAtLocation(source))
    .find(symbol => symbol.name === 'PluginActionInputById');
  const inputs = checker.getDeclaredTypeOfSymbol(symbol);
  const missing = [];
  for (const { id, required } of [...actions, { id: 'action.invoke', required: false }]) {
    const row = checker.getPropertyOfType(inputs, id);
    const input = row && checker.getTypeOfSymbolAtLocation(row, source);
    const selector = input && checker.getPropertyOfType(input, 'clientId');
    if (!selector || Boolean(selector.flags & ts.SymbolFlags.Optional) === required
      || checker.typeToString(checker.getTypeOfSymbolAtLocation(selector, source)) !== (required ? 'string' : 'string | undefined')) missing.push(id);
  }
  t.diagnostic(JSON.stringify({ clientCapableActions: actions.length, missing, elapsedMs: Math.round(performance.now() - started) }));
  assert.deepEqual(missing, [], 'normalized client placement must not be erased by schema carriers');
});
