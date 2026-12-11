import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { parseSync, transformFromAstSync } from '@babel/core';
import { transform } from 'esbuild';
import { expect, it } from 'vitest';

it('validates getExecutionRun in the Metro client before returning a tool result', async () => {
    const require = createRequire(import.meta.url);
    const collectDependencies = require('metro/private/ModuleGraph/worker/collectDependencies').default;
    const metroRuntime = await readFile(require.resolve('metro-runtime/src/polyfills/require.js'), 'utf8');
    const source = await readFile(new URL('./actions.ts', import.meta.url), 'utf8');
    const babelOptions = { babelrc: false, configFile: false } as const;
    const { code } = await transform(source, {
        loader: 'ts',
        format: 'cjs',
        define: { 'import.meta.url': 'undefined' },
    });
    const collected = collectDependencies(parseSync(code, babelOptions), {
        asyncRequireModulePath: 'metro-runtime/src/modules/asyncRequire',
        dynamicRequires: 'reject',
        keepRequireNames: true,
        inlineableCalls: [],
    });
    const compiled = transformFromAstSync(collected.ast, undefined, babelOptions)!.code;
    const context = createContext({ __DEV__: true, __METRO_GLOBAL_PREFIX__: '', process: { env: {} }, console });
    context.global = context;
    runInContext(metroRuntime, context);

    // Let Metro resolve the transformed Voice module's requires. Supply its real
    // source dependencies from Vitest so this test does not build the whole app.
    const dependencyMap: number[] = [];
    for (const [index, entry] of collected.dependencies.entries()) {
        const moduleId = index + 1;
        dependencyMap.push(moduleId);
        const sourcePath = fileURLToPath(new URL(entry.name.replace(/\.js$/, '.ts'), import.meta.url));
        const exports = await import(sourcePath);
        context.__d((_global: unknown, _require: unknown, _default: unknown, _all: unknown, module: { exports: unknown }) => {
            module.exports = exports;
        }, moduleId, []);
    }

    const factory = runInContext(`
        (function(global, require, importDefault, importAll, module, exports, ${collected.dependencyMapName}) {
            ${compiled}
        })
    `, context);
    context.__d(factory, 0, dependencyMap);
    const { decodeVoiceAssistantActions } = context.__r(0) as typeof import('./actions.js');
    expect(decodeVoiceAssistantActions([{ t: 'getExecutionRun', args: {} }]).failure).toMatchObject({
        ok: false,
        errorCode: 'invalid_parameters',
        details: { issues: [{ path: ['runId'] }] },
    });
    expect(decodeVoiceAssistantActions([{ t: 'getExecutionRun', args: { runId: 'run-1' } }]).actions)
        .toEqual([{ t: 'getExecutionRun', args: { runId: 'run-1' } }]);
}, 60_000);
