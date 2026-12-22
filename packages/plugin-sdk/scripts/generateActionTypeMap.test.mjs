import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import ts from 'typescript';

import {
  createActionTypeMapTimingReporter,
  publishPreparedActionTypeMap,
  runCachedActionTypeMap,
  runActionTypeMapWithWorkspaceLock,
  validateGeneratedModuleSyntax,
  writeFileIfChanged,
} from './generateActionTypeMap.mjs';
import * as actionTypeMapGenerator from './generateActionTypeMap.mjs';
import { captureActionSchemaInputs, deriveActionDtoSchemas, readActionCatalog } from './deriveActionDtos.mjs';
import { EMBEDDED_FEATURE_POLICIES_OUTPUT, writeEmbeddedFeaturePolicies } from '../../protocol/scripts/generate-embedded-feature-policies.mjs';
import { withCommitLock } from '../../../scripts/workspaces/commitWriterLock.mjs';
import { withWorkspaceBundleLock } from '../../../scripts/workspaces/workspaceBundleLock.mjs';
import { withPatchedProcessEnv } from '../../../apps/stack/scripts/testkit/core/env_scope.mjs';

// These independent temporary-lock fixtures may contend. The routed runner's
// charged-payload wait restriction belongs to its real workspace publication.
withPatchedProcessEnv(test, { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: undefined });
const hasFlock = process.platform !== 'win32' && spawnSync('flock', ['--version']).status === 0;

test('Action map null fingerprints never admit stale outputs when an input disappears', async t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-null-fingerprint-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cachePath = resolve(directory, 'cache.json');
  const outputPath = resolve(directory, 'output.ts');
  const stale = 'export type Catalog = {};\n';
  const current = 'export type Catalog = { catalogRefresh?: { kind: "refresh" } };\n';
  writeFileSync(outputPath, stale);
  writeFileSync(cachePath, JSON.stringify({ version: 1, outputPath, inputPaths: [resolve(directory, 'removed-input.ts')],
    fingerprint: null, outputDigest: createHash('sha256').update(stale).digest('hex') }));
  let derivations = 0;
  await runCachedActionTypeMap({ cachePath, outputPath, derive: async () => {
    derivations += 1;
    return { inputPaths: [], output: current };
  } });
  assert.equal(derivations, 1, 'a missing input requires real derivation');
  assert.equal(readFileSync(outputPath, 'utf8'), current);
});

test('automation source list DTO retains the closed catalog refresh intent', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['automation_events'] });
  const dto = derived.outputs.get(resolve('packages/protocol/src/actions/automationEventsActionDtos.ts'));
  assert.ok(dto, 'the automation family must produce its canonical DTO');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const inputs = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'AutomationEventsActionInputById').type;
  const list = inputs.members.find(member => member.name.text === 'automation.event.sources.list').type;
  const refresh = list.members.find(member => member.name.text === 'catalogRefresh');
  assert.ok(refresh, 'catalog scheduling must reach SDK Action callers');
  assert.equal(refresh.questionToken?.kind, ts.SyntaxKind.QuestionToken);
  const shape = refresh.type.getText(source);
  assert.match(shape, /kind: 'refresh'/u);
  assert.match(shape, /kind: 'retry'/u);
  assert.match(shape, /retryAt: number/u);
});

test('approval reads derive sanitized requester attribution instead of opaque JSON', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['approvals'] });
  const dto = derived.outputs.get(resolve('packages/protocol/src/actions/approvalsActionDtos.ts'));
  assert.ok(dto, 'the approval family must produce its canonical DTO');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const results = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'ApprovalsActionResultById').type;
  const get = results.members.find(member => member.name.text === 'approval.request.get').type;
  assert.equal(ts.isTypeLiteralNode(get), true, 'get must expose the public request rather than JsonValue');
  const request = get.members.find(member => member.name.text === 'request').type;
  const attributions = [];
  const visit = node => {
    if (ts.isPropertySignature(node) && node.name.text === 'actionRequestAttributionV1') attributions.push(node);
    ts.forEachChild(node, visit);
  };
  visit(request);
  assert.ok(attributions.length > 0, 'the public execution origin retains its admitted cause');
  for (const attribution of attributions) {
    const shape = attribution.getText(source);
    for (const field of ['requestRef', 'requester', 'accountId', 'persona', 'sessionId', 'origin']) {
      assert.match(shape, new RegExp(`\\b${field}\\??:`, 'u'));
    }
    assert.doesNotMatch(shape, /\b(?:unknown|any|JsonValue)\b/u);
  }
  assert.doesNotMatch(get.getText(source), /\b(?:externalActionExecutionAuthorization|externalActionInputSignature|originalActionEnvelope|decidingAccountId|toolInput)\??:/u);
  const list = results.members.find(member => member.name.text === 'approval.request.list').type;
  assert.equal(ts.isTypeLiteralNode(list), true, 'list must expose its existing header projection');
  assert.ok(list.members.some(member => member.name.text === 'items'));
});

test('Action DTO derivation follows re-exported specs and respects metadata helper scope', async () => {
  const repoRoot = process.cwd();
  const actions = resolve(repoRoot, 'packages/protocol/src/actions');
  const inputSnapshot = captureActionSchemaInputs(repoRoot);
  inputSnapshot.set(resolve(actions, 'actionIds.ts'), `
    export const ACTION_ID_FAMILIES_V1 = { fixture: ['fixture.read'] } as const;
  `);
  inputSnapshot.set(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  inputSnapshot.set(resolve(actions, 'specs/catalog.ts'), `
    export { FIXTURE_ACTION_SPECS } from './fixture.js';
  `);
  inputSnapshot.set(resolve(actions, 'specs/fixture.ts'), `
    import { z } from 'zod/mini';
    throw new Error('Catalog source must not execute');
    const metadata = { id: 'fixture.read' } as const;
    function identity<const T>(metadata: T) { return metadata; }
    export const FIXTURE_ACTION_SPECS = [{
      ...identity(metadata),
      inputSchema: z.object({ value: z.string() }),
      outputSchema: z.boolean(),
    }] as const;
  `);
  inputSnapshot.set(resolve(actions, 'actionSpecs.ts'), `
    import { FIXTURE_ACTION_SPECS } from './specs/catalog.js';
    export const ACTION_SPECS = [...FIXTURE_ACTION_SPECS] as const;
    function readActionSpec(id: string) {
      let spec: unknown;
      return spec;
    }
    export function getActionSpec(id: string) {
      const spec = readActionSpec(id);
      return spec;
    }
    export const resolved = getActionSpec('fixture.read');
  `);
  const derived = await deriveActionDtoSchemas({ repoRoot, inputSnapshot, onlyFamilies: ['fixture'] });
  const dto = derived.outputs.get(resolve(actions, 'fixtureActionDtos.ts'));
  assert.ok(dto, 'the metadata helper must select the canonical schema row');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const inputs = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'FixtureActionInputById').type;
  const input = inputs.members.find(member => member.name.text === 'fixture.read').type;
  assert.equal(input.members.find(member => member.name.text === 'value').type.kind, ts.SyntaxKind.StringKeyword);
  const results = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'FixtureActionResultById').type;
  assert.equal(results.members.find(member => member.name.text === 'fixture.read').type.kind, ts.SyntaxKind.BooleanKeyword);
});

test('filtered canonical Action families preserve their exact partition without executing source', t => {
  const root = mkdtempSync(resolve(tmpdir(), 'happier-action-partition-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'partition.ts'), `
    throw new Error('Catalog source must not execute');
    export const IDS = ['credentials.read', 'credentials.export', 'credentials.write'] as const;
    export const HOME = IDS.filter(id => id !== 'credentials.export');
    export const REMOTE = IDS.filter(id => !(HOME as readonly string[]).includes(id));
  `);
  writeFileSync(resolve(actions, 'actionIds.ts'), `
    import { HOME, REMOTE } from './partition.js';
    export const ACTION_ID_FAMILIES_V1 = { home: HOME, remote: REMOTE } as const;
  `);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  assert.deepEqual(readActionCatalog(root).families, {
    home: ['credentials.read', 'credentials.write'], remote: ['credentials.export'],
  });
});

test('canonical Action families resolve property-selected ids and named re-exports without executing source', t => {
  const root = mkdtempSync(resolve(tmpdir(), 'happier-action-reexport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  const owner = resolve(actions, 'codeIds.ts');
  writeFileSync(owner, `
    throw new Error('Catalog source must not execute');
    const IDS_BY_OPERATION = { hover: 'code.hover.get', definition: 'code.definition.get' } as const;
    export const IDS = [IDS_BY_OPERATION.hover, IDS_BY_OPERATION.definition] as const;
  `);
  writeFileSync(resolve(actions, 'codeFamily.ts'), "export { IDS as CODE_IDS } from './codeIds.js';");
  writeFileSync(resolve(actions, 'actionIds.ts'), `
    import { CODE_IDS as CODE } from './codeFamily.js';
    export const ACTION_ID_FAMILIES_V1 = { code: CODE } as const;
  `);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  const catalog = readActionCatalog(root);
  assert.deepEqual(catalog.families, { code: ['code.hover.get', 'code.definition.get'] });
  assert.deepEqual(catalog.familyOwners, { code: owner });
});

test('an explicit Action map producer invocation defaults to source writes and remote checks', () => {
  // The source checkout owns this generated input, whatever it is publishing: a local
  // artifact publication after a concurrent Protocol edit must regenerate, not fail.
  // Committed staleness is caught by the explicit CI `check:action-type-map` step.
  assert.equal(actionTypeMapGenerator.resolveAutomaticActionTypeMapMode({}), '--write');
  assert.equal(actionTypeMapGenerator.resolveAutomaticActionTypeMapMode({
    HAPPIER_WORKSPACE_BUNDLE_PUBLICATION_MODE: 'artifact',
  }), '--write');
  assert.equal(actionTypeMapGenerator.resolveAutomaticActionTypeMapMode({
    HAPPIER_DEV_TARGET_EXECUTION: '1',
  }), '--check');
});

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const GENERATOR_PATH = fileURLToPath(new URL('./generateActionTypeMap.mjs', import.meta.url));
const PACKAGE_ROOT = resolve(dirname(SCRIPT_PATH), '..');
const GENERATED_PATH = resolve(PACKAGE_ROOT, 'src/actions/actionTypeMap.generated.ts');

test('generated module validation rejects invalid syntax and private validator references', () => {
  assert.doesNotThrow(() => validateGeneratedModuleSyntax('export type Valid = { value: string };\n'));
  assert.doesNotThrow(() => validateGeneratedModuleSyntax("export type Diagnostic = 'ZodError' | '$ZodError' | 'z.ZodString' | 'zod/mini';\n"));
  assert.throws(
    () => validateGeneratedModuleSyntax("import type { Private } from '@happier-dev/protocol';\nexport type Invalid = Private;\n"),
    /private or absolute import/u,
  );
  assert.throws(
    () => validateGeneratedModuleSyntax('export type Invalid = z.ZodString;\n'),
    /validator-library implementation reference/u,
  );
  assert.throws(
    () => validateGeneratedModuleSyntax("import type { AnySchema } from 'zod/mini';\nexport type Invalid = AnySchema;\n"),
    /validator-library implementation reference/u,
  );
  for (const reference of ['ZodString', '$brand', 'z.infer<string>']) {
    assert.throws(
      () => validateGeneratedModuleSyntax(`export type Invalid = ${reference};\n`),
      /validator-library implementation reference/u,
    );
  }
  assert.throws(
    () => validateGeneratedModuleSyntax("export type Invalid = import('zod/mini').AnySchema;\n"),
    /private or absolute import/u,
  );
  assert.throws(
    () => validateGeneratedModuleSyntax('export type Invalid = {\n'),
    /not valid TypeScript/u,
  );
});

test('Action type map timing identifies declaration projection and publication phases', () => {
  const samples = [100, 125, 190, 260];
  const output = [];
  const phase = createActionTypeMapTimingReporter({
    now: () => samples.shift(),
    write: (line) => output.push(line),
  });

  phase('dto-declaration-projection');
  phase('publication-write');
  phase('publication-check');

  assert.deepEqual(output, [
    'action-type-map: phase=dto-declaration-projection deltaMs=25 totalMs=25\n',
    'action-type-map: phase=publication-write deltaMs=65 totalMs=90\n',
    'action-type-map: phase=publication-check deltaMs=70 totalMs=160\n',
  ]);
});

test('Action type map publication leaves identical output untouched and writes changed output', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');

  await writeFileIfChanged(outputPath, 'first\n');
  const knownOldDate = new Date('2000-01-01T00:00:00.000Z');
  utimesSync(outputPath, knownOldDate, knownOldDate);
  const beforeIdenticalWrite = statSync(outputPath);

  await writeFileIfChanged(outputPath, 'first\n');
  const afterIdenticalWrite = statSync(outputPath);
  assert.equal(afterIdenticalWrite.mtimeMs, beforeIdenticalWrite.mtimeMs);
  if (beforeIdenticalWrite.ino !== 0 && afterIdenticalWrite.ino !== 0) {
    assert.equal(afterIdenticalWrite.ino, beforeIdenticalWrite.ino);
  }

  await writeFileIfChanged(outputPath, 'second\n');
  assert.equal(readFileSync(outputPath, 'utf8'), 'second\n');
  assert.notEqual(statSync(outputPath).mtimeMs, beforeIdenticalWrite.mtimeMs);
});

test('Action map cache skips an unchanged compiler program and re-derives changed, deleted, or corrupt inputs', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-cache-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const configPath = resolve(directory, 'tsconfig.json');
  const generatorPath = resolve(directory, 'generator.mjs');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const cachePath = resolve(directory, 'action-map-cache.json');
  writeFileSync(sourcePath, 'export type Action = "first";\n');
  writeFileSync(configPath, '{}\n');
  writeFileSync(generatorPath, '// version one\n');
  let programs = 0;
  const derive = async () => {
    programs += 1;
    const program = ts.createProgram([sourcePath], { noEmit: true });
    const source = program.getSourceFile(sourcePath);
    assert.ok(source);
    const output = source.text;
    writeFileSync(outputPath, output);
    return { inputPaths: [sourcePath, configPath, generatorPath], output };
  };
  const run = () => runCachedActionTypeMap({ cachePath, outputPath, derive });

  await run();
  await run();
  assert.equal(programs, 1, 'unchanged second pass must not construct a Program');

  writeFileSync(sourcePath, 'export type Action = "second";\n');
  await run();
  assert.equal(programs, 2);

  writeFileSync(configPath, '{ "strict": true }\n');
  await run();
  assert.equal(programs, 3);

  writeFileSync(generatorPath, '// version two\n');
  await run();
  assert.equal(programs, 4);

  writeFileSync(outputPath, 'corrupt\n');
  await run();
  assert.equal(programs, 5);

  rmSync(outputPath);
  await run();
  assert.equal(programs, 6);

  rmSync(sourcePath);
  await assert.rejects(run);
  assert.equal(programs, 7, 'missing compiler input must never be admitted as current');
});

test('Action map cache from another root cannot conceal stale canonical family outputs', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-root-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const scratchRoot = resolve(directory, 'scratch');
  const canonicalRoot = resolve(directory, 'canonical');
  const cachePath = resolve(canonicalRoot, 'packages/plugin-sdk/node_modules/.cache/happier-action-type-map.json');
  const outputRelativePath = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const familyRelativePath = 'packages/plugin-sdk/src/actions/dtos/family.generated.ts';
  const index = "export type { Result } from './dtos/family.generated.js';\n";
  const stale = 'export type Result = { count: number };\n';
  const current = 'export type Result = { count: string };\n';
  for (const [root, family] of [[scratchRoot, stale], [canonicalRoot, current]]) {
    const sourcePath = resolve(root, 'family.ts');
    mkdirSync(root, { recursive: true });
    writeFileSync(sourcePath, family);
  }
  const generate = (root) => runCachedActionTypeMap({
    cachePath, outputPath: resolve(root, outputRelativePath), mode: '--write',
    derive: () => ({
      inputPaths: [resolve(root, 'family.ts')], output: index,
      outputs: new Map([
        [resolve(root, outputRelativePath), index],
        [resolve(root, familyRelativePath), readFileSync(resolve(root, 'family.ts'), 'utf8')],
      ]),
    }),
    publish: async ({ outputs }) => {
      for (const [path, output] of outputs) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, output);
      }
    },
  });
  await generate(scratchRoot);
  mkdirSync(dirname(resolve(canonicalRoot, familyRelativePath)), { recursive: true });
  writeFileSync(resolve(canonicalRoot, outputRelativePath), index);
  writeFileSync(resolve(canonicalRoot, familyRelativePath), stale);
  assert.equal(await generate(canonicalRoot), true, 'another root must derive and publish');
  assert.equal(readFileSync(resolve(canonicalRoot, familyRelativePath), 'utf8'), current);
  assert.equal(await generate(canonicalRoot), false, 'the same root must retain its cache hit');
  assert.equal(readFileSync(resolve(scratchRoot, familyRelativePath), 'utf8'), stale);
});

test('Action map cache and publication verify every family output, including missing or edited shards', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-shards-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'family.ts');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const familyPath = resolve(directory, 'family.generated.ts');
  const cachePath = resolve(directory, 'cache.json');
  writeFileSync(sourcePath, 'export type Result = { count: number };\n');
  let derivations = 0;
  const derive = () => {
    derivations += 1;
    const output = "export type { Result } from './family.generated.js';\n";
    return { inputPaths: [sourcePath], output,
      outputs: new Map([[outputPath, output], [familyPath, readFileSync(sourcePath, 'utf8')]]) };
  };
  const publish = async ({ outputs }) => {
    for (const [path, output] of outputs) writeFileSync(path, output);
  };
  const run = () => runCachedActionTypeMap({ cachePath, outputPath, derive, publish });
  await run();
  await run();
  assert.equal(derivations, 1);
  writeFileSync(familyPath, 'export type Result = unknown;\n');
  await run();
  assert.equal(derivations, 2, 'a current index must not conceal an edited family output');
  assert.equal(readFileSync(familyPath, 'utf8'), readFileSync(sourcePath, 'utf8'));
  rmSync(familyPath);
  await run();
  assert.equal(derivations, 3, 'a missing family output must be restored by the same producer');
  writeFileSync(sourcePath, 'export type Result = { count: string };\n');
  await assert.rejects(() => runCachedActionTypeMap({ cachePath, outputPath, derive,
    publish: async (prepared) => {
      await publish(prepared);
      writeFileSync(familyPath, 'corrupt\n');
    },
  }), /publication.*current/u);
  await run();
  assert.equal(readFileSync(familyPath, 'utf8'), readFileSync(sourcePath, 'utf8'));
});

test('the retained Action publisher checks and fences every prepared family output', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-publisher-shards-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const indexPath = resolve(directory, 'index.generated.ts');
  const dtoDirectory = resolve(directory, 'dtos');
  const familyPath = resolve(dtoDirectory, 'family.generated.ts');
  const retiredPath = resolve(dtoDirectory, 'retired.generated.ts');
  const foreignPath = resolve(dtoDirectory, 'foreign.generated.ts');
  const oldMarker = readFileSync(GENERATED_PATH, 'utf8').split(/\r?\n/u, 1)[0];
  const outputs = new Map([[indexPath, 'export type Index = string;\n'],
    [familyPath, oldMarker + '\nexport type Result = { count: number };\n']]);
  const prepared = { outputs, timing: () => {} };
  const context = { dtoDirectory, assertOwned: () => {}, assertInputsCurrent: () => {} };
  await assert.rejects(() => publishPreparedActionTypeMap('--check', prepared, context), error => {
    assert.equal(error.code, 'HAPPIER_ACTION_DTO_DRIFT');
    assert.match(error.message, /is missing output/);
    assert.ok(error.message.includes(indexPath));
    assert.ok(error.message.includes(familyPath));
    return true;
  });
  await publishPreparedActionTypeMap('--write', prepared, context);
  const foreignContents = '// Generated by a different producer.\nexport type Host = string;\n';
  writeFileSync(foreignPath, foreignContents);
  await publishPreparedActionTypeMap('--check', prepared, context);
  writeFileSync(retiredPath, oldMarker + '\r\nexport type Retired = string;\r\n');
  await assert.rejects(() => publishPreparedActionTypeMap('--check', prepared, context), error => {
    assert.equal(error.code, 'HAPPIER_ACTION_DTO_DRIFT');
    assert.deepEqual(error.outputs.map(({ kind, path }) => [kind, path]), [['has obsolete output', retiredPath]]);
    return true;
  });
  await publishPreparedActionTypeMap('--write', prepared, context);
  assert.ok(!existsSync(retiredPath));
  for (const [path, expected] of outputs) assert.equal(readFileSync(path, 'utf8'), expected);
  assert.equal(readFileSync(foreignPath, 'utf8'), foreignContents);
  await publishPreparedActionTypeMap('--check', prepared, context);
  writeFileSync(familyPath, 'corrupt\n');
  await assert.rejects(() => publishPreparedActionTypeMap('--check', prepared, context), /stale/u);
  let ownershipChecks = 0;
  await assert.rejects(() => publishPreparedActionTypeMap('--write', prepared, {
    assertOwned: () => { if (++ownershipChecks === 2) throw new Error('lost family lease'); },
    assertInputsCurrent: context.assertInputsCurrent,
  }), /lost family lease/u);
  assert.equal(readFileSync(familyPath, 'utf8'), 'corrupt\n', 'the family is not written after losing its lease');
});

test('a current Action map cache still reports and retires a reintroduced owned shard', async t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-retirement-cache-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cachePath = resolve(directory, 'cache.json');
  const outputPath = resolve(directory, 'index.generated.ts');
  const dtoDirectory = resolve(directory, 'dtos');
  const retiredPath = resolve(dtoDirectory, 'retired.generated.ts');
  const supportPath = resolve(dtoDirectory, 'support.generated.ts');
  const marker = readFileSync(GENERATED_PATH, 'utf8').split(/\r?\n/u, 1)[0];
  const output = 'export type Index = string;\n';
  const support = marker + '\nexport type Support = string;\n';
  const outputs = new Map([[outputPath, output], [supportPath, support]]);
  const run = mode => runCachedActionTypeMap({
    cachePath, outputPath, dtoDirectory, mode,
    derive: async () => ({ inputPaths: [], output, outputs, timing: () => {} }),
    publish: (prepared, context) => publishPreparedActionTypeMap(mode, prepared, {
      assertOwned: () => {}, ...context,
    }),
  });
  await run('--write');
  assert.equal(await run('--check'), false);
  writeFileSync(retiredPath, marker + '\nexport type Retired = string;\n');
  await assert.rejects(() => run('--check'), { code: 'HAPPIER_ACTION_DTO_DRIFT' });
  assert.equal(await run('--write'), true);
  assert.ok(!existsSync(retiredPath));
  assert.equal(readFileSync(supportPath, 'utf8'), support);
  assert.equal(await run('--check'), false);
});

test('Action check scans the captured input closure at the publication boundaries', async t => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-check-input-scans-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const outputs = new Map(['index', 'family', 'support'].map(name =>
    [resolve(directory, name + '.ts'), 'export {};']));
  for (const [path, content] of outputs) writeFileSync(path, content);
  const prepared = { outputs, timing: () => {} };
  let scans = 0;
  let invalidateAtEnd = false;
  const context = { assertOwned: () => {}, assertInputsCurrent: () => {
    scans++;
    if (invalidateAtEnd && scans === 2) throw new Error('Inputs changed during check');
  } };
  await publishPreparedActionTypeMap('--check', prepared, context);
  assert.equal(scans, 2, 'the full input scan should be independent of the number of outputs');
  scans = 0;
  invalidateAtEnd = true;
  await assert.rejects(() => publishPreparedActionTypeMap('--check', prepared, context), /Inputs changed during check/u);
});

test('Action map derives again after a projection failure and recovers on the next demand', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-failure-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const cachePath = resolve(directory, 'action-map-cache.json');
  writeFileSync(sourcePath, 'export type Action = "first";\n');
  let programs = 0;
  const derive = async () => {
    programs += 1;
    const text = readFileSync(sourcePath, 'utf8');
    if (text.includes('broken')) validateGeneratedModuleSyntax('export type Broken = z.ZodString;');
    return { inputPaths: [sourcePath], output: text };
  };
  const run = () => runCachedActionTypeMap({ cachePath, outputPath, derive });

  await run();
  assert.equal(programs, 1);

  writeFileSync(sourcePath, 'export type Action = "broken";\n');
  await assert.rejects(run, /validator-library/);
  assert.equal(programs, 2);

  // Each failed demand derives afresh; only successful output is cached.
  await assert.rejects(run, /validator-library/);
  assert.equal(programs, 3, 'an unchanged failing input set must re-derive');

  // Any input change re-derives.
  writeFileSync(sourcePath, 'export type Action = "fixed";\n');
  await run();
  assert.equal(programs, 4);
  assert.equal(readFileSync(outputPath, 'utf8'), 'export type Action = "fixed";\n');
});

test('Action map retries module-resolution and I/O failures, including new files in existing nested directories', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-failure-scope-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  mkdirSync(resolve(directory, 'existing'));
  let missingPath = resolve(directory, 'missing.ts');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const cachePath = resolve(directory, 'action-map-cache.json');
  writeFileSync(sourcePath, 'export type Action = "first";\n');
  let programs = 0;
  let ioFailure = false;
  const derive = async () => {
    programs += 1;
    if (ioFailure) throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    if (readFileSync(sourcePath, 'utf8').includes('import') && !existsSync(missingPath)) {
      const program = ts.createProgram([sourcePath], { noEmit: true });
      const diagnostic = ts.getPreEmitDiagnostics(program).find((entry) => entry.code === 2307);
      assert.ok(diagnostic, 'the compiler must report the unresolved import');
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    }
    return { inputPaths: [sourcePath], output: readFileSync(sourcePath, 'utf8') };
  };
  const run = () => runCachedActionTypeMap({ cachePath, outputPath, derive });

  await run();
  writeFileSync(sourcePath, 'import type { Missing } from "./missing";\n');
  await assert.rejects(run, /Cannot find module/);

  // The fix is a NEW file that no previously successful input set contained.
  writeFileSync(missingPath, 'export type Missing = string;\n');
  await run();
  assert.equal(programs, 3, 'a new file beside an input must recover on the next demand');

  missingPath = resolve(directory, 'existing/missing.ts');
  writeFileSync(sourcePath, 'import type { Missing } from "./existing/missing";\n');
  await assert.rejects(run, /Cannot find module/);
  writeFileSync(missingPath, 'export type Missing = string;\n');
  await run();
  assert.equal(programs, 5, 'a new nested file must recover without editing any recorded input');

  // A transient I/O failure is not a deterministic result of the inputs.
  writeFileSync(sourcePath, 'export type Action = "io";\n');
  ioFailure = true;
  await assert.rejects(run, /EMFILE/);
  ioFailure = false;
  await run();
  assert.equal(programs, 7, 'an I/O failure must not be memoized');
});

test('Action map never memoizes compiler diagnostics or unavailable-input errors without OS codes', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-diagnostics-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'generated.ts');
  const cachePath = resolve(directory, 'cache.json');
  writeFileSync(sourcePath, 'first');
  let failure;
  let programs = 0;
  const run = () => runCachedActionTypeMap({ cachePath, outputPath, derive: async () => {
    programs += 1;
    if (failure) throw failure;
    return { inputPaths: [sourcePath], output: readFileSync(sourcePath, 'utf8') };
  } });
  await run();
  for (const message of ['Generated Action type map does not compile: invalid dependency.', 'Action type map input is unavailable: config.json']) {
    writeFileSync(sourcePath, message);
    failure = new Error(message);
    await assert.rejects(run, { message });
    failure = undefined;
    await run();
  }
  assert.equal(programs, 5);
});

test('Action map compiler diagnostics can recover through an ambient declaration outside recorded input files', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-ambient-input-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const typeRoots = resolve(directory, 'types');
  mkdirSync(resolve(typeRoots, 'existing'), { recursive: true });
  writeFileSync(resolve(typeRoots, 'existing/index.d.ts'), 'interface Action { stable: string }');
  writeFileSync(sourcePath, 'export const result = ({} as Action).stable;');
  let programs = 0;
  let failedInputs;
  const run = () => runCachedActionTypeMap({
    cachePath: resolve(directory, 'cache.json'), outputPath: resolve(directory, 'generated.ts'),
    derive: () => {
      programs += 1;
      const program = ts.createProgram([sourcePath], { noEmit: true, typeRoots: [typeRoots] });
      const inputs = program.getSourceFiles().map((file) => [file.fileName, createHash('sha256').update(file.text).digest('hex')]);
      const diagnostics = ts.getPreEmitDiagnostics(program);
      if (diagnostics.length) {
        assert.equal(diagnostics[0].code, 2339, 'this is a property diagnostic, not a module-resolution or I/O error');
        failedInputs = inputs;
        throw Object.assign(new Error(ts.flattenDiagnosticMessageText(diagnostics[0].messageText, '\n')), { inputDigests: inputs });
      }
      return { inputPaths: inputs.map(([path]) => path), inputDigests: inputs, output: readFileSync(sourcePath, 'utf8') };
    },
  });
  await run();
  writeFileSync(sourcePath, 'export const result = ({} as Action).added;');
  await assert.rejects(run, /added/);
  mkdirSync(resolve(typeRoots, 'augmentation'));
  writeFileSync(resolve(typeRoots, 'augmentation/index.d.ts'), 'interface Action { added: string }');
  assert.ok(failedInputs.every(([path, expected]) => createHash('sha256').update(readFileSync(path)).digest('hex') === expected));
  await run();
  assert.equal(programs, 3, 'unchanged recorded files do not prove a compiler diagnostic is still current');
});

test('Action map successful cache hits bypass a busy workspace lock', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-fast-cache-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'generated.ts');
  const cachePath = resolve(directory, 'cache.json');
  const lockPath = resolve(directory, 'workspace.lock');
  writeFileSync(sourcePath, 'first');
  const derive = async () => {
    const output = readFileSync(sourcePath, 'utf8');
    return { inputPaths: [sourcePath], output };
  };
  const run = (withDerivationLock) => runCachedActionTypeMap({ cachePath, outputPath, derive, withDerivationLock });
  let admitted = false;
  await run(async (operation) => {
    admitted = true;
    return await withWorkspaceBundleLock(operation, { lockPath });
  });
  assert.equal(admitted, true, 'a cache miss must derive under the workspace lock');
  let lockEntered = false;
  await withWorkspaceBundleLock(async () => {
    const withDerivationLock = async (operation) => {
      lockEntered = true;
      return await withWorkspaceBundleLock(operation, { lockPath, timeoutMs: 0 });
    };
    assert.equal(await run(withDerivationLock), false);
  }, { lockPath });
  assert.equal(lockEntered, false, 'a successful cache hit must not wait behind a workspace builder');
});

test('Action map recovers after a dependency discovered by a failed derivation is repaired', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-new-dependency-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const dependencyPath = resolve(directory, 'new-dependency.ts');
  const outputPath = resolve(directory, 'generated.ts');
  const cachePath = resolve(directory, 'cache.json');
  writeFileSync(sourcePath, 'export type First = string;');
  const run = () => runCachedActionTypeMap({ cachePath, outputPath, derive: () => {
    const paths = existsSync(dependencyPath) ? [sourcePath, dependencyPath] : [sourcePath];
    const sources = paths.map((path) => [path, readFileSync(path, 'utf8')]);
    const output = sources.map(([, text]) => text).join('\n');
    validateGeneratedModuleSyntax(output);
    return { inputPaths: paths, output };
  } });
  await run();
  writeFileSync(sourcePath, 'export type Second = string;');
  writeFileSync(dependencyPath, 'export type Broken = z.ZodString;');
  await assert.rejects(run, /validator-library/);
  await assert.rejects(run, /validator-library/);
  writeFileSync(dependencyPath, 'export type Fixed = string;');
  await run();
  assert.match(readFileSync(outputPath, 'utf8'), /Fixed/);
});

test('Action map input edited during derivation leaves output untouched and re-derives next run', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-race-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const cachePath = resolve(directory, 'action-map-cache.json');
  writeFileSync(sourcePath, 'export type Action = "first";\n');
  let programs = 0;
  const derive = async ({ editDuringDerivation }) => {
    programs += 1;
    const source = ts.createProgram([sourcePath], { noEmit: true }).getSourceFile(sourcePath);
    assert.ok(source);
    if (editDuringDerivation) writeFileSync(sourcePath, 'export type Action = "second";\n');
    return {
      inputPaths: [sourcePath],
      inputDigests: [[sourcePath, createHash('sha256').update(source.text).digest('hex')]],
      output: source.text,
    };
  };

  writeFileSync(outputPath, 'previous current output');
  await assert.rejects(() => runCachedActionTypeMap({
    cachePath, outputPath, derive: () => derive({ editDuringDerivation: true }),
  }), /inputs changed/i);
  assert.equal(readFileSync(outputPath, 'utf8'), 'previous current output');
  assert.equal(existsSync(cachePath), false);
  await assert.rejects(() => runCachedActionTypeMap({
    cachePath, outputPath, mode: '--check',
    derive: () => derive({ editDuringDerivation: false }),
    publish: (prepared, context) => publishPreparedActionTypeMap('--check', {
      ...prepared, outputs: new Map([[outputPath, prepared.output]]), timing: () => {},
    }, { ...context, assertOwned: () => {} }),
  }), /stale/i);

  await runCachedActionTypeMap({ cachePath, outputPath, derive: () => derive({ editDuringDerivation: false }) });
  assert.equal(programs, 3);
  assert.equal(readFileSync(outputPath, 'utf8'), 'export type Action = "second";\n');
  assert.equal(existsSync(cachePath), true);
});

test('Action map rejects input drift before publishing any output shard', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-publication-race-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'source.ts');
  const outputPath = resolve(directory, 'generated.ts');
  const siblingPath = resolve(directory, 'sibling.ts');
  const cachePath = resolve(directory, 'cache.json');
  for (const mode of ['--write', '--check']) for (const stale of [true, false]) {
    if (existsSync(cachePath)) rmSync(cachePath);
    writeFileSync(sourcePath, 'first');
    writeFileSync(outputPath, 'previous');
    const run = () => runCachedActionTypeMap({
      cachePath, outputPath, mode,
      derive: () => ({ inputPaths: [sourcePath], inputDigests: [[sourcePath, createHash('sha256').update('first').digest('hex')]],
        output: 'first', outputs: new Map([[outputPath, 'first'], [siblingPath, 'same snapshot']]), stale, timing: () => {} }),
      publish: async (prepared, context) => {
        writeFileSync(sourcePath, 'second');
        await publishPreparedActionTypeMap(mode, prepared, { ...context, assertOwned: () => {} });
      },
    });
    await assert.rejects(run, /inputs changed/i);
    assert.equal(existsSync(cachePath), false);
    assert.equal(readFileSync(outputPath, 'utf8'), 'previous');
    assert.equal(existsSync(siblingPath), false);
  }
});

test('Action DTO publication proceeds while an older commit packet is still preparing', { skip: !hasFlock }, async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-commit-queue-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => promisify(execFile)('git', args, { cwd: directory });
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'generated.ts');
  const source = 'export type Action = string;\n';
  await git('init', '-q');
  writeFileSync(sourcePath, source);
  await git('add', '--', 'action.ts');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Action input');
  const head = (await git('rev-parse', 'HEAD')).stdout.trim();
  const planning = Promise.withResolvers();
  const finishPlan = Promise.withResolvers();
  const earlierWriter = withCommitLock({
    repo: directory,
    plan: async () => {
      planning.resolve();
      await finishPlan.promise;
      return { head };
    },
  }, () => {});
  await Promise.race([planning.promise, earlierWriter]);

  const phases = [];
  const publish = runActionTypeMapWithWorkspaceLock({
    mode: '--write', repoRoot: directory, lockPath: resolve(directory, 'dto.lock'), env: {},
    prepare: () => {
      phases.push('dto-declaration-projection');
      return {
        inputPaths: [sourcePath], inputDigests: [[sourcePath, createHash('sha256').update(source).digest('hex')]],
        outputs: new Map([[outputPath, source]]), timing: phase => phases.push(phase),
      };
    },
  });
  try {
    const finished = await Promise.race([publish.then(() => true), delay(3000, false, { ref: false })]);
    assert.ok(phases.includes('dto-declaration-projection'));
    assert.equal(finished, true, `publication waited for a preparing commit packet after ${phases.at(-1)}`);
    assert.equal(readFileSync(outputPath, 'utf8'), source);
    assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), head);
  } finally {
    finishPlan.resolve();
    await Promise.allSettled([publish, earlierWriter]);
  }
});

test('Action DTO publication waits for an active ref writer and then checks its new HEAD', { skip: !hasFlock }, async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-ref-lock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => promisify(execFile)('git', args, { cwd: directory });
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'generated.ts');
  const source = 'export type Action = string;\n';
  await git('init', '-q');
  const commit = async content => {
    writeFileSync(sourcePath, content);
    await git('add', '--', 'action.ts');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', content);
  };
  await commit(source);
  const holdingRef = Promise.withResolvers();
  const finishWriter = Promise.withResolvers();
  const writer = withCommitLock({ repo: directory }, async () => {
    holdingRef.resolve();
    await finishWriter.promise;
    await commit('export type Action = number;\n');
    writeFileSync(sourcePath, source);
  });
  await Promise.race([holdingRef.promise, writer]);

  const waitingForRef = Promise.withResolvers();
  const publish = runActionTypeMapWithWorkspaceLock({
    mode: '--write', repoRoot: directory, lockPath: resolve(directory, 'dto.lock'), env: {},
    prepare: () => ({
      inputPaths: [sourcePath], inputDigests: [[sourcePath, createHash('sha256').update(source).digest('hex')]],
      outputs: new Map([[outputPath, source]]),
      timing: phase => { if (phase === 'publication-waiting-for-ref') waitingForRef.resolve(true); },
    }),
  });
  const refused = assert.rejects(publish, /inputs differ from HEAD.*action\.ts/s);
  void refused.catch(() => {});
  try {
    assert.equal(await Promise.race([waitingForRef.promise, publish.then(() => false), delay(3000, false, { ref: false })]), true);
    assert.equal(existsSync(outputPath), false);
  } finally {
    finishWriter.resolve();
    await Promise.all([writer, refused]);
  }
  assert.equal(existsSync(outputPath), false);
});

test('Action DTO publication refuses stable pre-HEAD inputs in a primary checkout', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-shared-root-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => promisify(execFile)('git', args, { cwd: directory });
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'generated.ts');
  await git('init', '-q');
  const commit = async (content) => {
    writeFileSync(sourcePath, content);
    await git('add', '--', 'action.ts');
    await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', content);
  };
  await commit('older source');
  await commit('landed source');
  writeFileSync(sourcePath, 'older source');
  writeFileSync(outputPath, 'landed DTO');
  // The stale bytes can look completely settled to the compiler and to an index-based check.
  await git('add', '--', 'action.ts');
  const run = () => runActionTypeMapWithWorkspaceLock({
    mode: '--write', repoRoot: directory, lockPath: resolve(directory, 'dto.lock'), env: {},
    prepare: () => {
      const input = readFileSync(sourcePath, 'utf8');
      return {
        inputPaths: [sourcePath], inputDigests: [[sourcePath, createHash('sha256').update(input).digest('hex')]],
        outputs: new Map([[outputPath, input]]), timing: () => {},
      };
    },
  });
  await assert.rejects(run, /inputs differ from HEAD.*action\.ts/s);
  assert.equal(readFileSync(outputPath, 'utf8'), 'landed DTO');
  writeFileSync(sourcePath, 'landed source');
  await run();
  assert.equal(readFileSync(outputPath, 'utf8'), 'landed source');
});

test('Action DTO publication accepts only a current generated Protocol policy in a primary checkout', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-shared-policy-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => promisify(execFile)('git', args, { cwd: directory });
  const outputPath = resolve(directory, 'action-map.generated.ts');
  const generatorPath = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const policyPath = resolve(directory, EMBEDDED_FEATURE_POLICIES_OUTPUT);
  mkdirSync(resolve(directory, '.github/feature-policy'), { recursive: true });
  for (const phase of ['preview', 'production']) {
    writeFileSync(resolve(directory, '.github/feature-policy', phase + '.json'), '{"buildPolicy":{"allow":["example"]}}');
  }
  mkdirSync(dirname(resolve(directory, generatorPath)), { recursive: true });
  writeFileSync(resolve(directory, generatorPath), readFileSync(new URL('../../../' + generatorPath, import.meta.url)));
  await git('init', '-q');
  await git('add', '--', '.github/feature-policy', generatorPath);
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Protocol policy');
  await writeEmbeddedFeaturePolicies({ repoRoot: directory, env: {} });
  const run = () => runActionTypeMapWithWorkspaceLock({
    mode: '--write', repoRoot: directory, lockPath: resolve(directory, 'dto.lock'), env: {},
    prepare: () => {
      const input = readFileSync(policyPath, 'utf8');
      return {
        inputPaths: [policyPath], inputDigests: [[policyPath, createHash('sha256').update(input).digest('hex')]],
        outputs: new Map([[outputPath, input]]), timing: () => {},
      };
    },
  });
  await run();
  const current = readFileSync(outputPath, 'utf8');
  assert.equal(current, readFileSync(policyPath, 'utf8'));
  writeFileSync(policyPath, 'outdated generated policy');
  await assert.rejects(run, /compiler input is stale/);
  assert.equal(readFileSync(outputPath, 'utf8'), current);
  writeFileSync(resolve(directory, '.github/feature-policy/preview.json'), '{"buildPolicy":{"allow":["dirty"]}}');
  await writeEmbeddedFeaturePolicies({ repoRoot: directory, env: {} });
  await assert.rejects(run, /inputs differ from HEAD.*preview\.json/s);
  assert.equal(readFileSync(outputPath, 'utf8'), current);
});

for (const mode of ['--check', '--write']) {
  test(`injected Action map preparation receives the same input-currentness guard (${mode})`, async (t) => {
    const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-injected-guard-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const lockPath = resolve(directory, 'workspace.lock');
    const inputPath = resolve(directory, 'input.ts');
    writeFileSync(inputPath, 'export const value = 1;\n');
    const inputDigest = createHash('sha256').update(readFileSync(inputPath, 'utf8')).digest('hex');
    let observed;
    await runActionTypeMapWithWorkspaceLock({
      mode, repoRoot: directory, lockPath, env: {},
      prepare: () => ({ output: 'current', inputPaths: [inputPath], inputDigests: [[inputPath, inputDigest]] }),
      publish: (_mode, _prepared, context) => {
        context.assertOwned();
        observed = context.assertInputsCurrent;
        assert.equal(typeof observed, 'function');
        observed();
        writeFileSync(inputPath, 'export const value = 2;\n');
        assert.throws(() => observed(), /inputs changed/);
        return 'published';
      },
    });
    assert.equal(typeof observed, 'function');
  });
}

for (const mode of ['--write', '--check']) {
test(`Action DTO ${mode} publishes independently of a held CLI dist lock`, async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-check-lock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lockPath = resolve(directory, 'cli-dist-build.lock');
  const derivationLockPath = resolve(directory, 'plugin-sdk-action-type-map.lock');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const siblingPath = resolve(directory, 'dtos/family.generated.ts');
  mkdirSync(dirname(siblingPath), { recursive: true });
  writeFileSync(outputPath, mode === '--write' ? 'previous\n' : 'export type Current = string;\n');
  writeFileSync(siblingPath, 'export type Family = number;\n');
  const cancellation = new AbortController();
  await withWorkspaceBundleLock(async ({ heldLockValue, assertOwned }) => {
    const cliLease = readFileSync(lockPath, 'utf8');
    await assert.doesNotReject(() => runActionTypeMapWithWorkspaceLock({
      mode, repoRoot: directory, lockPath, derivationLockPath,
      env: mode === '--check' ? { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue } : {},
      // A publication wait is the defect; abort immediately if it happens.
      lockOptions: { signal: cancellation.signal, onWait: () => cancellation.abort() },
      prepare: () => {
        assert.equal(existsSync(derivationLockPath), true, 'DTO custody must not be borrowed from CLI dist');
        return { output: 'export type Current = string;\n',
        outputs: new Map([[outputPath, 'export type Current = string;\n'],
          [siblingPath, 'export type Family = number;\n']]), timing: () => {} };
      },
      publish: publishPreparedActionTypeMap,
    }));
    assertOwned();
    assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).token, JSON.parse(cliLease).token);
    assert.equal(readFileSync(outputPath, 'utf8'), 'export type Current = string;\n');
    assert.equal(readFileSync(siblingPath, 'utf8'), 'export type Family = number;\n');
  }, { lockPath });
});
}

for (const mode of ['--write', '--check']) {
  test(`Action map inherited ${mode} completes while an external contender waits for its parent`, async (t) => {
    const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-derive-lock-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const lockPath = resolve(directory, 'cli-dist-build.lock');
    const cancellation = new AbortController();
    const operations = [];
    let external;
    try {
      await withWorkspaceBundleLock(async ({ heldLockValue }) => {
        let externalWaited;
        const waitingForParent = new Promise((resolveWaited) => { externalWaited = resolveWaited; });
        external = runActionTypeMapWithWorkspaceLock({
          mode: '--write', repoRoot: directory, lockPath, env: {},
          lockOptions: { signal: cancellation.signal, onWait: externalWaited },
          prepare: () => ({ output: 'external' }),
          publish: async () => 'external-completed',
        });
        operations.push(external.catch(() => {}));
        await Promise.race([
          waitingForParent,
          external.then(() => assert.fail('external contender completed before waiting for its parent')),
        ]);

        let inheritedWaited;
        const blockedByContender = new Promise((resolveWaited) => {
          inheritedWaited = () => resolveWaited('blocked-by-parent-contender');
        });
        const inherited = runActionTypeMapWithWorkspaceLock({
          mode, repoRoot: directory, lockPath,
          env: { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue },
          lockOptions: { signal: cancellation.signal, onWait: inheritedWaited },
          prepare: () => ({ output: 'inherited' }),
          publish: async (_mode, _prepared, { assertOwned }) => {
            assertOwned();
            return 'inherited-completed';
          },
        });
        operations.push(inherited.catch(() => {}));
        // Real filesystem lock notifications distinguish settlement from the
        // parent -> child -> contender -> parent cycle, without a timing budget.
        assert.equal(await Promise.race([inherited, blockedByContender]), 'inherited-completed');
      }, { lockPath });
      assert.equal(await external, 'external-completed');
    } finally {
      cancellation.abort();
      await Promise.all(operations);
    }
  });
}

test('Action type map writers serialize on their output lease', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-lock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lockPath = resolve(directory, 'plugin-sdk.lock');
  let releaseFirst;
  let firstEntered;
  const firstEnteredPromise = new Promise((resolveEntered) => {
    firstEntered = resolveEntered;
  });
  const releaseFirstPromise = new Promise((resolveRelease) => {
    releaseFirst = resolveRelease;
  });
  let secondEntered = false;
  let secondWaited;
  const secondWaitedPromise = new Promise((resolveWaited) => {
    secondWaited = resolveWaited;
  });

  const first = runActionTypeMapWithWorkspaceLock({
    mode: '--write',
    lockPath,
    run: async () => {
      firstEntered();
      await releaseFirstPromise;
    },
  });
  await firstEnteredPromise;

  const second = runActionTypeMapWithWorkspaceLock({
    mode: '--write',
    lockPath,
    lockOptions: { onWait: secondWaited },
    run: async () => {
      secondEntered = true;
    },
  });
  await secondWaitedPromise;
  assert.equal(secondEntered, false);

  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(secondEntered, true);
});

test('colliding Action DTO publications retain custody until every module is published', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-prepare-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lockPath = resolve(directory, 'plugin-sdk-action-type-map.lock');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const siblingPath = resolve(directory, 'family.generated.ts');
  let releaseOwner;
  let ownerEntered;
  const entered = new Promise(resolve => { ownerEntered = resolve; });
  const release = new Promise(resolve => { releaseOwner = resolve; });
  const owner = runActionTypeMapWithWorkspaceLock({
    mode: '--write', repoRoot: directory, lockPath, env: {},
    prepare: () => ({ output: 'first', outputs: new Map([[outputPath, 'first'], [siblingPath, 'first family']]), timing: () => {} }),
    publish: async (mode, prepared, context) => {
      await publishPreparedActionTypeMap(mode, prepared, context);
      ownerEntered();
      await release;
    },
  });
  await entered;

  let prepared = false;
  let published = false;
  let waited;
  const waiting = new Promise((resolveWaited) => { waited = resolveWaited; });
  const contender = runActionTypeMapWithWorkspaceLock({
    mode: '--write',
    repoRoot: directory, lockPath, env: {},
    lockOptions: { onWait: waited },
    prepare: () => {
      prepared = true;
      return { output: 'second', outputs: new Map([[outputPath, 'second'], [siblingPath, 'second family']]), timing: () => {} };
    },
    publish: async (mode, snapshot, context) => {
      published = true;
      await publishPreparedActionTypeMap(mode, snapshot, context);
    },
  });

  try {
    await Promise.race([waiting, contender.then(() => assert.fail('colliding writer published before custody was released'))]);
    assert.equal(prepared, false);
    assert.equal(published, false);
    assert.equal(readFileSync(outputPath, 'utf8'), 'first');
    assert.equal(readFileSync(siblingPath, 'utf8'), 'first family');
  } finally {
    releaseOwner();
    await Promise.all([owner, contender]);
  }
  assert.equal(prepared, true);
  assert.equal(published, true);
  assert.equal(readFileSync(outputPath, 'utf8'), 'second');
  assert.equal(readFileSync(siblingPath, 'utf8'), 'second family');
});

test('Action type map retains its output lease through derivation', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-derivation-owner-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lockPath = resolve(directory, 'cli-dist-build.lock');
  let release;
  let entered;
  const enteredPromise = new Promise((done) => { entered = done; });
  const releasePromise = new Promise((done) => { release = done; });
  let secondPrepared = false;
  let waited;
  const waiting = new Promise((done) => { waited = done; });
  const first = runActionTypeMapWithWorkspaceLock({ mode: '--write', repoRoot: directory, lockPath, env: {},
    prepare: async () => { entered(); await releasePromise; return { output: 'first' }; },
    publish: () => {},
  });
  await enteredPromise;
  const second = runActionTypeMapWithWorkspaceLock({ mode: '--write', repoRoot: directory, lockPath, env: {},
    lockOptions: { onWait: waited },
    prepare: () => { secondPrepared = true; return { output: 'second' }; }, publish: () => {},
  });
  await waiting;
  const preparedBeforeRelease = secondPrepared;
  const publicationLockedEarly = existsSync(lockPath);
  release();
  await Promise.all([first, second]);
  assert.equal(preparedBeforeRelease, false);
  assert.equal(publicationLockedEarly, true);
  assert.equal(secondPrepared, true);
});

test('Action map concurrent processes reuse successful derivation and independently report failures', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-single-flight-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sourcePath = resolve(directory, 'action.ts');
  const outputPath = resolve(directory, 'actionTypeMap.generated.ts');
  const cachePath = resolve(directory, 'action-map-cache.json');
  const lockPath = resolve(directory, 'workspace.lock');
  const derivationsPath = resolve(directory, 'derivations');
  writeFileSync(sourcePath, 'first\n');
  await runCachedActionTypeMap({
    cachePath,
    outputPath,
    derive: async () => ({ inputPaths: [sourcePath], output: 'first\n' }),
  });
  const script = `
    import { appendFileSync, readFileSync } from 'node:fs';
    import { runActionTypeMapWithWorkspaceLock, runCachedActionTypeMap, validateGeneratedModuleSyntax } from ${JSON.stringify(new URL('./generateActionTypeMap.mjs', import.meta.url).href)};
    const paths = ${JSON.stringify({ sourcePath, outputPath, cachePath, lockPath, derivationsPath })};
    try {
      const result = await runCachedActionTypeMap({
        withDerivationLock: (operation) => runActionTypeMapWithWorkspaceLock({
          mode: '--write', lockPath: paths.lockPath, env: {},
          run: (_mode, context) => operation(context),
        }),
          cachePath: paths.cachePath, outputPath: paths.outputPath,
          derive: async () => {
            const output = readFileSync(paths.sourcePath, 'utf8');
            appendFileSync(paths.derivationsPath, output);
            await new Promise(resolve => setTimeout(resolve, 150));
            if (output === 'broken\\n') validateGeneratedModuleSyntax('export type Broken = z.ZodString;');
            return { inputPaths: [paths.sourcePath], output };
          },
      });
      console.log(JSON.stringify({ result }));
    } catch (error) { console.log(JSON.stringify({ error: error.message })); }
  `;
  const execFileAsync = promisify(execFile);
  const concurrent = async () => {
    const children = await Promise.all(Array.from({ length: 4 }, () => (
      execFileAsync(process.execPath, ['--input-type=module', '--eval', script])
    )));
    return children.map(({ stdout }) => JSON.parse(stdout));
  };

  writeFileSync(sourcePath, 'second\n');
  const successful = await concurrent();
  assert.equal(successful.filter(({ result }) => result === true).length, 1);
  assert.equal(successful.filter(({ result }) => result === false).length, 3);
  assert.equal(readFileSync(derivationsPath, 'utf8'), 'second\n');
  assert.equal(readFileSync(outputPath, 'utf8'), 'second\n');

  writeFileSync(sourcePath, 'broken\n');
  assert.deepEqual(await concurrent(), Array.from({ length: 4 }, () => ({ error: 'Generated Action type map contains a validator-library implementation reference.' })));
  assert.equal(readFileSync(derivationsPath, 'utf8'), 'second\n' + 'broken\n'.repeat(4));
  assert.equal(readFileSync(outputPath, 'utf8'), 'second\n');

  writeFileSync(sourcePath, 'fixed\n');
  const recovered = await concurrent();
  assert.equal(recovered.filter(({ result }) => result === true).length, 1);
  assert.equal(readFileSync(derivationsPath, 'utf8'), 'second\n' + 'broken\n'.repeat(4) + 'fixed\n');
  assert.equal(readFileSync(outputPath, 'utf8'), 'fixed\n');
});

test('Action type map publication receives the canonical lock ownership fence', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-type-map-fence-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lockPath = resolve(directory, 'plugin-sdk.lock');
  const successorRaw = JSON.stringify({
    pid: 42,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
    token: 'successor-owner',
    processInstanceFingerprint: 'successor-incarnation',
  });

  await assert.rejects(
    () => runActionTypeMapWithWorkspaceLock({
      mode: '--write',
      lockPath,
      run: async (_mode, { assertOwned }) => {
        writeFileSync(lockPath, successorRaw, 'utf8');
        assertOwned();
      },
    }),
    /lost workspace bundle lock ownership/i,
  );
  assert.equal(readFileSync(lockPath, 'utf8'), successorRaw);
});

test('Action map preparation inherits the verified lease from its workspace build owner', async (t) => {
  const directory = mkdtempSync(resolve(tmpdir(), 'happier-action-map-inherited-lock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const lockPath = resolve(directory, 'workspace.lock');
  const result = await withWorkspaceBundleLock(async ({ heldLockValue }) => (
    runActionTypeMapWithWorkspaceLock({
      mode: '--write',
      lockPath,
      env: { HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: heldLockValue },
      prepare: () => ({ output: 'prepared under inherited lease' }),
      publish: (_mode, prepared, { inherited, assertOwned }) => {
        assertOwned();
        return { inherited, output: prepared.output };
      },
    })
  ), { lockPath });
  assert.deepEqual(result, { inherited: true, output: 'prepared under inherited lease' });
});

test('generated Action projection is declaration-neutral and retains its public aliases', () => {
  const projection = actionTypeMapGenerator.projectActionDtoDeclarations();
  const source = projection.outputs.get('packages/plugin-sdk/src/actions/actionTypeMap.generated.ts');
  const importPaths = [...source.matchAll(/^import(?: type)? [^;]+ from '([^']+)';$/gmu)]
    .map((match) => match[1]);
  assert.ok(importPaths.length > 0);
  assert.ok(importPaths.every((path) => path.startsWith('./dtos/')));
  for (const output of projection.outputs.values()) validateGeneratedModuleSyntax(output);
  assert.doesNotMatch(
    source,
    /(?:['"]zod(?:\/[^'"]*)?['"]|\bz\.[A-Za-z_$]|\bZod[A-Za-z0-9_]*\b|\$(?:brand|Zod[A-Za-z0-9_]*))/u,
  );
  for (const name of [
    'PluginPolicyExpressionV2',
    'PluginJsonSchemaV2',
    'PluginAgentExternalSessionLinkDataArray',
    'PluginAgentExternalSessionLinkDataObject',
    'PluginAgentExternalSessionLinkDataValue',
    'JSONType',
    'PluginActionWorkflowAuthoredResultReferenceV1',
    'PluginActionWorkflowValueReferenceV1',
    'PluginActionWorkflowConditionV1',
    'PluginActionWorkflowStepV1',
    'PluginActionWorkflowFailurePolicyV1',
    'PluginActionWorkflowItemExecutionModeV1',
    'PluginActionWorkflowEvaluatorHistoryModeV1',
    'PluginActionWorkflowParallelBranchV1',
    'PluginActionWorkflowRepetitionV1',
    'PluginActionWorkflowBlockV1',
    'PluginActionInputById',
    'PluginActionResultById',
    'PluginInvocableActionId',
  ]) {
    assert.match(source, new RegExp(`export type ${name}\\b`, 'u'));
  }
  assert.match(source, /^export type PluginActionWorkflowBlockV1\b/mu);
  assert.doesNotMatch(
    source,
    /(?:^|\W)Workflow(?:AuthoredResultReference|ValueReference|Condition|Step|FailurePolicy|ItemExecutionMode|EvaluatorHistoryMode|ParallelBranch|Repetition|Block)(?:$|\W)/mu,
  );
  assert.doesNotMatch(source, /\bActionSurfaceBinding(?:Caller|Context|Transform)\b/u);
  assert.doesNotMatch(source, /\bActionCaller\b/u);
  assert.doesNotMatch(source, /\bsurfaceBindings\??:/u);
});

test('generated Action DTO signatures use the canonical SDK public declarations', () => {
  const { outputs } = actionTypeMapGenerator.projectActionDtoDeclarations();
  const family = outputs.get('packages/plugin-sdk/src/actions/dtos/automationEventsActionDtos.generated.ts');
  assert.match(family, /import type \{ JsonValue, PluginJsonValueV2 \} from '\.\.\/\.\.\/identity\.js';/u);
  for (const output of outputs.values()) {
    assert.doesNotMatch(output, /export type (?:JsonValue|PluginJsonValueV2)\s*=/u);
  }
  assert.ok(!outputs.has('packages/plugin-sdk/src/actions/dtos/strictJsonValue.generated.ts'));
  assert.ok(!outputs.has('packages/plugin-sdk/src/actions/dtos/jsonSchema.generated.ts'));
  const scmFamily = outputs.get('packages/plugin-sdk/src/actions/dtos/scmDiffSummaryActionDtos.generated.ts');
  assert.match(scmFamily, /import type \{ ScmComparisonSource \} from '\.\.\/\.\.\/scm\/comparisonSource\.js';/u);
  for (const output of outputs.values()) {
    assert.doesNotMatch(output, /export type ScmComparisonSource\s*=/u);
  }
  const presetFamily = 'packages/plugin-sdk/src/actions/dtos/machinePresetsActionDtos.generated.ts';
  const presetModules = new Set([presetFamily]);
  let usesPublicPresetType = false;
  for (const path of presetModules) {
    const source = outputs.get(path);
    for (const [, imports, specifier] of source.matchAll(/^import type \{ ([^}]+) \} from '([^']+)';$/gmu)) {
      const importedPath = posix.join(posix.dirname(path), specifier.replace(/\.js$/u, '.ts'));
      if (importedPath === 'packages/plugin-sdk/src/machineSetup.ts' && imports.split(', ').includes('MachinePresetItemV1')) {
        usesPublicPresetType = true;
      }
      if (outputs.has(importedPath)) presetModules.add(importedPath);
    }
  }
  assert.ok(usesPublicPresetType, 'The preset Action DTO family must reach the SDK-owned machine setup type');
  for (const output of outputs.values()) {
    assert.doesNotMatch(output, /export type MachinePresetItemV1\s*=/u);
  }
});

test('Action DTO failure causes retain the public errors type identity', () => {
  const repoRoot = resolve(tmpdir(), 'happier-failure-cause-dto-fixture');
  const protocolRoot = resolve(repoRoot, 'packages/protocol/src');
  const catalog = new Map([
    [resolve(protocolRoot, 'actions/actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { fixture: ['fixture.read'] };"],
    [resolve(protocolRoot, 'actions/pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {};'],
  ]);
  const { outputs } = actionTypeMapGenerator.projectActionDtoDeclarations({ repoRoot,
    declarations: new Map([
      [resolve(protocolRoot, 'actions/pluginActionDtos.ts'),
        "import type { ActionExecuteResult } from './pluginActionDtoSupport.js';\n"
          + 'export type PluginActionInputById = { "fixture.read": {} };\n'
          + 'export type PluginActionResultById = { "fixture.read": ActionExecuteResult };\n'],
      [resolve(protocolRoot, 'actions/pluginActionDtoSupport.ts'),
        'export type ActionFailureCauseV1 = Readonly<{ phase: string }>;\n'
          + 'export type ActionExecuteResult = { failureCause?: ActionFailureCauseV1 };\n'],
    ]),
    readSource: path => {
      const source = catalog.get(path);
      assert.ok(source !== undefined, `Unexpected source read: ${path}`);
      return source;
    },
  });
  const support = outputs.get('packages/plugin-sdk/src/actions/dtos/pluginActionDtoSupport.generated.ts');
  assert.match(support, /import type \{ ActionFailureCauseV1 \} from '\.\.\/\.\.\/errors\/index\.js';/u);
  assert.match(support, /export type \{ ActionFailureCauseV1 \} from '\.\.\/\.\.\/errors\/index\.js';/u);
  for (const output of outputs.values()) {
    assert.doesNotMatch(output, /export type ActionFailureCauseV1\s*=/u);
  }
});

test('Action DTO projection retains named public support roots with canonical generic parameters', () => {
  const repoRoot = resolve(tmpdir(), 'happier-named-support-fixture');
  const protocolRoot = resolve(repoRoot, 'packages/protocol/src');
  const sources = new Map([
    [resolve(protocolRoot, 'actions/actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { fixture: ['fixture.read'] };"],
    [resolve(protocolRoot, 'actions/pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {};'],
  ]);
  const payload = '{ observationId: string; sourceInstanceId: string; retainedRecordId: string; }';
  const outputs = actionTypeMapGenerator.projectActionDtoDeclarations({ repoRoot,
    declarations: new Map([
      [resolve(protocolRoot, 'actions/pluginActionDtos.ts'),
        `export type PluginActionInputById = { "fixture.read": ${payload} };\n`
          + `export type PluginActionResultById = { "fixture.read": ${payload} };\n`
          + "export type { Operand as PublicOperand, ActionFailureCauseV1 } from './pluginActionDtoSupport.js';\n"],
      [resolve(protocolRoot, 'actions/pluginActionDtoSupport.ts'), 'export type Operand<T extends { value: string }> = { selected: T };\n'],
    ]),
    readSource: path => {
      const source = sources.get(path);
      assert.ok(source !== undefined, `Unexpected source read: ${path}`);
      return source;
    },
  }).outputs;
  assert.ok(outputs.has('packages/plugin-sdk/src/actions/dtos/pluginActionDtoShapes.generated.ts'));
  const support = outputs.get('packages/plugin-sdk/src/actions/dtos/pluginActionDtoSupport.generated.ts');
  assert.ok(support, 'a named public root retains its canonical support module');
  assert.match(support, /export type Operand<T extends \{/u);
  assert.match(support, /selected: T/u);
  assert.doesNotMatch(support, /type PublicOperand/u);
  assert.match(support, /export type \{ ActionFailureCauseV1 \} from '\.\.\/\.\.\/errors\/index\.js';/u);
});

test('Action DTO projection scopes mapped keys without hiding external declarations', () => {
  const repoRoot = resolve(tmpdir(), 'happier-mapped-dto-fixture');
  const protocolRoot = resolve(repoRoot, 'packages/protocol/src');
  // Substitute only source-file reads; the catalog and declaration parsers stay real.
  const catalogSources = new Map([
    [resolve(protocolRoot, 'actions/actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { fixture: ['fixture.read'] };"],
    [resolve(protocolRoot, 'actions/pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {};'],
  ]);
  const project = (extra) => actionTypeMapGenerator.projectActionDtoDeclarations({
    repoRoot,
    declarations: new Map([[resolve(protocolRoot, 'actions/pluginActionDtos.ts'),
      'export type PluginActionInputById = { "fixture.read": {} };\n'
        + 'export type PluginActionResultById = { "fixture.read": {} };\n'
        + extra]]),
    readSource: (path) => {
      const source = catalogSources.get(path);
      assert.ok(source !== undefined, `Unexpected source read: ${path}`);
      return source;
    },
  }).outputs.get('packages/plugin-sdk/src/actions/actionTypeMap.generated.ts');

  const mapped = project('export type MappedDto<T> = { [K in keyof T]: T[K] };');
  assert.match(mapped, /export type MappedDto<T> =/u);
  assert.doesNotMatch(mapped, /import type \{[^}]*\bK\b/u);
  validateGeneratedModuleSyntax(mapped);

  const withExternalKey = project(
    'type K = { value: string };\n'
      + 'export type MappedDto<T> = { [K in keyof T]: T[K] } & { external: K };',
  );
  assert.match(withExternalKey, /type K = \{/u);
  assert.match(withExternalKey, /external: K/u);
  validateGeneratedModuleSyntax(withExternalKey);

  const withExternalConstraint = project(
    'type K = { value: string };\n'
      + 'export type MappedDto = { [K in keyof K]: K };',
  );
  assert.match(withExternalConstraint, /type K = \{/u);
  validateGeneratedModuleSyntax(withExternalConstraint);

  const abortable = project('export type AbortableDto = Readonly<{ signal?: AbortSignal }>;');
  assert.match(abortable, /signal\?: AbortSignal/u);
  validateGeneratedModuleSyntax(abortable);
});

test('generated Plugin Action projection does not publish the host Action census', () => {
  const { inputKeys, resultKeys, outputs } = actionTypeMapGenerator.projectActionDtoDeclarations();
  const { families, excluded } = readActionCatalog(process.cwd());
  const pluginCallableIds = Object.values(families).flat()
    .filter(id => !Object.hasOwn(excluded, id)).sort();
  assert.deepEqual(inputKeys, pluginCallableIds);
  assert.deepEqual(resultKeys, pluginCallableIds);
  const output = [...outputs.values()].join('\n');
  // The generated plugin map is an author capability projection, not a census
  // of every host Action. Publishing the canonical ActionId union here bypasses
  // the exact PluginInvocableActionId census and leaks host-only names that are
  // not invocable through PluginApi.actions.
  assert.doesNotMatch(output, /\bHostActionId\b/u);
  for (const internalActionId of Object.keys(excluded)) {
    assert.equal(output.includes(`readonly ${JSON.stringify(internalActionId)}:`), false,
      `${internalActionId} must not have a generated Action DTO row`);
  }
});

test('generated Plugin Action maps include Account requests admitted by the trusted-plugin surface', () => {
  const { inputKeys } = actionTypeMapGenerator.projectActionDtoDeclarations();
  assert.ok(inputKeys.includes('account.security.get'));
  for (const actionId of [
    'account.password.enroll',
    'account.password.change',
    'account.password.remove',
    'account.email.change.request',
    'account.apiTokens.create',
    'account.apiTokens.list',
    'account.apiTokens.revoke',
    'account.apiTokens.revokeAll',
  ]) {
    assert.ok(inputKeys.includes(actionId), `${actionId} is plugin-invocable`);
  }
});
