import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';

import { projectActionDtoDeclarations, projectNeutralActionDtoDeclarations } from './generateActionTypeMap.mjs';

test('DTO references follow named re-exports in their own module without opening unused private imports', () => {
  const repoRoot = resolve('fixture');
  const actions = resolve(repoRoot, 'packages/protocol/src/actions');
  const declarations = new Map([
    [resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { alpha: ['alpha.read'] } as const;"],
    [resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;'],
    [resolve(actions, 'pluginActionDtos.ts'), `
      import type { Unused } from 'private-module';
      import type { Payload as Local } from './bridge.js';
      export type PluginActionInputById = { 'alpha.read': Local };
      export type PluginActionResultById = { 'alpha.read': Local };
    `],
    [resolve(actions, 'bridge.ts'), "export type { Original as Payload } from './leaf.js';"],
    [resolve(actions, 'leaf.ts'), `
      type Local = { first: string; second: number };
      export interface Original { value: Local }
    `],
  ]);
  const project = () => projectNeutralActionDtoDeclarations({ repoRoot, declarations, readSource: path => declarations.get(path) });
  const { outputs } = project();
  const index = outputs.get('packages/plugin-sdk/src/actions/actionTypeMap.generated.ts');
  assert.match(index, /import type \{ Original as Local \} from '\.\/dtos\/leaf\.generated\.js'/u);
  const leaf = outputs.get('packages/plugin-sdk/src/actions/dtos/leaf.generated.ts');
  assert.match(leaf, /type Local = \{\s*first: string;\s*second: number;/u);
  assert.match(leaf, /interface Original \{\s*value: Local;/u);
  declarations.set(resolve(actions, 'bridge.ts'), "export type { Original as Payload } from 'private-module';");
  assert.throws(project, /Private DTO dependency/u);
});

test('resolving a wider shared DTO module reads its statements in proportion to its size', async () => {
  const projectorUrl = new URL('./generateActionTypeMap.mjs?count-shared-statements', import.meta.url).href;
  const typeScriptUrl = import.meta.resolve('typescript');
  const observedTypeScriptUrl = `${typeScriptUrl}?count-shared-statements`;
  // Observe reads of the fixture's real TypeScript statements through any array traversal.
  const observedTypeScriptSource = `
    import ts from ${JSON.stringify(typeScriptUrl)};
    export const observedFiles = new Map();
    export default Object.create(ts, {
      createSourceFile: { value(...args) {
        const source = ts.createSourceFile(...args);
        const observeRead = observedFiles.get(source.fileName);
        if (observeRead) source.statements = new Proxy(source.statements, {
          get(statements, key, receiver) {
            if (typeof key === 'string' && /^[0-9]+$/u.test(key)) observeRead();
            return Reflect.get(statements, key, receiver);
          },
        });
        return source;
      } },
    });
  `;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'typescript' && context.parentURL === projectorUrl) {
        return { url: observedTypeScriptUrl, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === observedTypeScriptUrl) {
        return { format: 'module', source: observedTypeScriptSource, shortCircuit: true };
      }
      return next(url, context);
    },
  });
  const [{ observedFiles }, { projectNeutralActionDtoDeclarations: project }] = await Promise.all([
    import(observedTypeScriptUrl), import(projectorUrl),
  ]).finally(() => hooks.deregister());

  const statementReads = (width) => {
    const repoRoot = resolve('fixture');
    const actions = resolve(repoRoot, 'packages/protocol/src/actions');
    const shapesPath = resolve(actions, 'shapes.ts');
    const aliases = Array.from({ length: width }, (_, index) => `Shape${index}`);
    const declarations = new Map([
      [resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { alpha: ['alpha.read'] } as const;"],
      [resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;'],
      [resolve(actions, 'pluginActionDtos.ts'), `
        import type { ${aliases.join(', ')} } from './shapes.js';
        export type PluginActionInputById = { 'alpha.read': [${aliases.join(', ')}] };
        export type PluginActionResultById = PluginActionInputById;
      `],
      [shapesPath, aliases.map((alias, index) => `export type ${alias} = ${index};`).join('\n')],
    ]);
    let reads = 0;
    observedFiles.set(shapesPath, () => { reads++; });
    const { outputs } = project({ repoRoot, declarations, readSource: path => declarations.get(path) });
    observedFiles.delete(shapesPath);
    const output = outputs.get('packages/plugin-sdk/src/actions/dtos/shapes.generated.ts');
    assert.deepEqual(new Set([...output.matchAll(/\bexport type (Shape\d+)\b/gu)].map(match => match[1])), new Set(aliases));
    assert.ok(reads > 0, 'the probe must observe the consumed module');
    return reads;
  };

  const narrowWidth = 32;
  const widthRatio = 2;
  const narrowReads = statementReads(narrowWidth);
  const wideReads = statementReads(narrowWidth * widthRatio);
  assert.ok(wideReads <= narrowReads * widthRatio,
    `doubling the shared DTO module increased statement reads from ${narrowReads} to ${wideReads}`);
});

test('shares closed DTO shapes across roots while keeping family exports and bound types', () => {
  const repoRoot = resolve('fixture');
  const protocol = resolve(repoRoot, 'packages/protocol/src/actions');
  const shape = '{ readonly kind: "page"; readonly names?: readonly string[]; readonly total: number }';
  const declarations = new Map([
    [resolve(protocol, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = Object.freeze({ alpha: ['alpha.read'], beta: ['beta.read'] } as const);"],
    [resolve(protocol, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = Object.freeze({} as const);'],
    [resolve(protocol, 'pluginActionDtos.ts'), `
      import type { AlphaActionInputById, AlphaActionResultById } from './alpha.js';
      import type { BetaActionInputById, BetaActionResultById } from './beta.js';
      export type PluginActionInputById = AlphaActionInputById & BetaActionInputById;
      export type PluginActionResultById = AlphaActionResultById & BetaActionResultById;
    `],
    [resolve(protocol, 'alpha.ts'), `
      type Scoped<T> = { readonly value: T; readonly label: string };
      export type AlphaActionInputById = { 'alpha.read': Scoped<string> };
      export type AlphaActionResultById = { 'alpha.read': ${shape} };
    `],
    [resolve(protocol, 'beta.ts'), `
      type Scoped<T> = { readonly value: T; readonly label: string };
      export type BetaActionInputById = { 'beta.read': Scoped<number> };
      export type BetaActionResultById = { 'beta.read': ${shape} };
    `],
  ]);
  const project = () => projectActionDtoDeclarations({ repoRoot, declarations, readSource: path => declarations.get(path) });
  const { outputs, inputKeys, resultKeys } = project();
  const dtos = 'packages/plugin-sdk/src/actions/dtos';
  assert.deepEqual(inputKeys, ['alpha.read', 'beta.read']);
  assert.deepEqual(resultKeys, inputKeys);
  const alpha = outputs.get(`${dtos}/alpha.generated.ts`);
  const beta = outputs.get(`${dtos}/beta.generated.ts`);
  assert.match(alpha, /Scoped<string>/);
  assert.match(beta, /Scoped<number>/);
  assert.match(alpha, /export type AlphaActionResultById/);
  assert.match(beta, /export type BetaActionResultById/);
  const closure = [...outputs.values()].join('\n');
  assert.equal(closure.match(/readonly total: number/g)?.length, 1);
  assert.deepEqual([...project().outputs], [...outputs]);
});
