import assert from 'node:assert/strict';
import test from 'node:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { captureActionSchemaInputs, deriveActionDtoBindings, deriveActionDtoSchemas, readActionCatalog } from './deriveActionDtos.mjs';

test('plans Actions publish DTOs when a fixture spec declares no output', async () => {
  const repoRoot = process.cwd();
  const actions = resolve(repoRoot, 'packages/protocol/src/actions');
  const inputSnapshot = captureActionSchemaInputs(repoRoot);
  inputSnapshot.set(resolve(actions, 'actionIds.ts'), `
    export const ACTION_ID_FAMILIES_V1 = { fixture: ['fixture.open'] } as const;
  `);
  inputSnapshot.set(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  inputSnapshot.set(resolve(actions, 'specs/catalog.ts'), `
    import { z } from 'zod/mini';
    export const FIXTURE_ACTION_SPECS = [{ id: 'fixture.open', inputSchema: z.object({ target: z.string() }) }] as const;
  `);
  inputSnapshot.set(resolve(actions, 'actionSpecs.ts'), `
    import { FIXTURE_ACTION_SPECS } from './specs/catalog.js';
    export const ACTION_SPECS = [...FIXTURE_ACTION_SPECS] as const;
  `);
  const derived = await deriveActionDtoSchemas({ repoRoot, inputSnapshot, onlyFamilies: ['fixture'] });
  const dto = derived.outputs.get(resolve(actions, 'fixtureActionDtos.ts'));
  assert.ok(dto);
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const inputs = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'FixtureActionInputById').type;
  assert.equal(inputs.members[0].type.members.find(member => member.name.text === 'target').type.kind, ts.SyntaxKind.StringKeyword);
  const results = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'FixtureActionResultById').type;
  assert.equal(results.members[0].type.kind, ts.SyntaxKind.VoidKeyword);
});

test('Action DTOs derive concrete schema rows when a family maps exported id constants', () => {
  const repoRoot = process.cwd();
  const actions = resolve(repoRoot, 'packages/protocol/src/actions');
  const inputSnapshot = captureActionSchemaInputs(repoRoot);
  inputSnapshot.set(resolve(actions, 'specs/fixtureIds.ts'), `
    export const FIXTURE_OPEN_ID = 'fixture.open';
    export const FIXTURE_ACTION_IDS = [FIXTURE_OPEN_ID] as const;
  `);
  inputSnapshot.set(resolve(actions, 'specs/fixture.ts'), `
    import { z } from 'zod/mini';
    import { FIXTURE_ACTION_IDS } from './fixtureIds.js';
    const inputs = { 'fixture.open': z.object({ target: z.string() }) };
    const outputs = { 'fixture.open': z.object({ opened: z.boolean() }) };
    export const FIXTURE_ACTION_SPECS = FIXTURE_ACTION_IDS.map(id => ({
      id, inputSchema: inputs[id], outputSchema: outputs[id],
    }));
  `);
  inputSnapshot.set(resolve(actions, 'actionSpecs.ts'), `
    import { FIXTURE_ACTION_SPECS } from './specs/fixture.js';
    export const ACTION_SPECS = [...FIXTURE_ACTION_SPECS];
  `);
  const { declarations } = deriveActionDtoBindings({
    repoRoot, inputSnapshot, keys: ['fixture.open'],
    bindings: [
      ['actions/actionSpecs.ts', 'PluginActionInputById', 'FixtureInputs', true],
      ['actions/actionSpecs.ts', 'PluginActionResultById', 'FixtureResults', false],
    ],
  });
  const result = new Map(declarations);
  assert.match(result.get('FixtureInputs'), /target: string/u);
  assert.match(result.get('FixtureResults'), /opened: boolean/u);
});

test('an Action result longer than the compiler prints by default keeps its last field', () => {
  const repoRoot = process.cwd();
  const actions = resolve(repoRoot, 'packages/protocol/src/actions');
  const inputSnapshot = captureActionSchemaInputs(repoRoot);
  // Long field names pass the compiler's million characters with few fields.
  const fields = Array.from({ length: 3_000 }, (_, i) => `field${i}_${'x'.repeat(500)}: z.object({ value: z.string() }),`).join('\n');
  inputSnapshot.set(resolve(actions, 'specs/fixtureIds.ts'), `
    export const FIXTURE_ACTION_IDS = ['fixture.open'] as const;
  `);
  inputSnapshot.set(resolve(actions, 'specs/fixture.ts'), `
    import { z } from 'zod/mini';
    import { FIXTURE_ACTION_IDS } from './fixtureIds.js';
    const inputs = { 'fixture.open': z.object({ target: z.string() }) };
    const outputs = { 'fixture.open': z.object({ ${fields} last: z.object({ kept: z.boolean() }) }) };
    export const FIXTURE_ACTION_SPECS = FIXTURE_ACTION_IDS.map(id => ({
      id, inputSchema: inputs[id], outputSchema: outputs[id],
    }));
  `);
  inputSnapshot.set(resolve(actions, 'actionSpecs.ts'), `
    import { FIXTURE_ACTION_SPECS } from './specs/fixture.js';
    export const ACTION_SPECS = [...FIXTURE_ACTION_SPECS];
  `);
  const { declarations } = deriveActionDtoBindings({ repoRoot, inputSnapshot, keys: ['fixture.open'], bindings: [
    ['actions/actionSpecs.ts', 'PluginActionInputById', 'FixtureInputs', true],
    ['actions/actionSpecs.ts', 'PluginActionResultById', 'FixtureResults', false],
  ] });
  const result = new Map(declarations).get('FixtureResults');
  assert.match(result, /last: \{\s*kept: boolean/u);
  assert.equal(result.match(/value: string/gu).length, 3_000);
  assert.doesNotMatch(result, /\bany\b/u);
});

test('Action DTO support retains every authored public support export and aliased source name', async () => {
  const repoRoot = process.cwd();
  const sdkRoot = resolve(repoRoot, 'packages/plugin-sdk/src');
  const supportPath = resolve(sdkRoot, 'actions/dtos/pluginActionDtoSupport.generated.ts');
  const snapshot = captureActionSchemaInputs(repoRoot);
  const expected = new Set();
  for (const path of ts.sys.readDirectory(sdkRoot, ['.ts'], undefined, ['**/index.public.ts'])) {
    const text = readFileSync(path, 'utf8') + (path === resolve(sdkRoot, 'actions/index.public.ts')
      ? "\nexport type { AccountOperand as AliasedPublicAccountOperand } from './dtos/pluginActionDtoSupport.generated.js';\n" : '');
    snapshot.set(path, text);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
    for (const statement of source.statements) {
      if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier
        || !statement.exportClause || !ts.isNamedExports(statement.exportClause)
        || resolve(dirname(path), statement.moduleSpecifier.text.replace(/\.js$/u, '.ts')) !== supportPath) continue;
      for (const element of statement.exportClause.elements) expected.add((element.propertyName ?? element.name).text);
    }
  }
  assert.ok(expected.size > 0);
  const derived = await deriveActionDtoSchemas({ repoRoot, inputSnapshot: snapshot });
  const projected = projectActionDtoDeclarations({ repoRoot, declarations: derived.outputs,
    readSource: path => snapshot.get(resolve(path)) });
  const text = projected.outputs.get('packages/plugin-sdk/src/actions/dtos/pluginActionDtoSupport.generated.ts');
  assert.ok(text);
  const support = ts.createSourceFile('support.ts', text, ts.ScriptTarget.ES2022, true);
  const actual = new Set(support.statements.flatMap(statement => {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) return [statement.name.text];
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      return statement.exportClause.elements.map(element => element.name.text);
    }
    return [];
  }));
  assert.deepEqual([...expected].filter(name => !actual.has(name)), [], 'authored SDK public exports remain canonical support roots');
  assert.ok(!actual.has('AliasedPublicAccountOperand'), 'the canonical source name owns an aliased public export');
});

test('managed machine Action DTO maps retain every complete readonly result without aggregate printer truncation', () => {
  const catalog = readActionCatalog(process.cwd());
  const keys = catalog.families.managed_machines.filter(id => !Object.hasOwn(catalog.excluded, id));
  const derived = deriveActionDtoBindings({ repoRoot: process.cwd(), keys, bindings: [
    ['actions/actionSpecs.ts', 'PluginActionInputById', 'ManagedMachinesActionInputById', true],
    ['actions/actionSpecs.ts', 'PluginActionResultById', 'ManagedMachinesActionResultById', false],
  ] });
  const dto = derived.declarations.find(([name]) => name === 'ManagedMachinesActionResultById')?.[1];
  assert.ok(dto);
  const source = ts.createSourceFile('managed.ts', dto, ts.ScriptTarget.ES2022, true);
  assert.deepEqual(source.parseDiagnostics, []);
  const rows = source.statements[0].type.members;
  assert.deepEqual(rows.map(row => row.name.text).sort(), [...keys].sort());
  assert.ok(rows.every(row => row.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ReadonlyKeyword)));
  const retire = rows.find(row => row.name.text === 'machines.managed.retire');
  const retainedRoots = [];
  const visit = node => {
    if (ts.isPropertySignature(node) && node.name.getText(source) === 'retainedWorkflowRoot') retainedRoots.push(node);
    ts.forEachChild(node, visit);
  };
  visit(retire.type);
  assert.ok(retainedRoots.length > 0, 'the complete retained Workflow result must survive projection');
  assert.ok(retainedRoots.every(field => field.questionToken), 'retained transport remains optional');
});

test('Workflow Store adoption derives concrete input and receipt DTOs from the canonical Action schemas', () => {
  const derived = deriveActionDtoBindings({
    repoRoot: process.cwd(),
    keys: ['workflow.store.adopt'],
    bindings: [
      ['actions/actionSpecs.ts', 'PluginActionInputById', 'WorkflowStoreInputs', true],
      ['actions/actionSpecs.ts', 'PluginActionResultById', 'WorkflowStoreResults', false],
    ],
  });
  const input = derived.declarations.find(([name]) => name === 'WorkflowStoreInputs')?.[1];
  const result = derived.declarations.find(([name]) => name === 'WorkflowStoreResults')?.[1];
  assert.match(input, /\bsource: /u);
  assert.match(result, /\bdefinitionId: string\b/u);
});

test('Action DTO derivation retains native SCM refusal and per-file results', () => {
  const derived = deriveActionDtoBindings({
    repoRoot: process.cwd(),
    keys: ['scm.suggestion.apply'],
    bindings: [
      ['actions/actionSpecs.ts', 'PluginActionInputById', 'ScmSuggestionInputs', true],
      ['actions/actionSpecs.ts', 'PluginActionResultById', 'ScmSuggestionResults', false],
    ],
  });
  const dto = derived.declarations.find(([name]) => name === 'ScmSuggestionResults')?.[1];
  assert.match(dto, /errorCode: ['"]BACKEND_UNAVAILABLE['"]/u);
  assert.match(dto, /actionErrorCode: string/u);
  assert.match(dto, /files: /u);
});

test('real schema DTOs exclude authorization runtime attachments and retain deployment fields', () => {
  const derived = deriveActionDtoBindings({ repoRoot: process.cwd(), bindings: [
    ['workflows/workflowDefinitionV1.ts', 'WorkflowAcceptedAuthorizationV1'],
    ['deployments/deploymentTemplateInstantiationV1.ts', 'DeploymentTemplateInstantiateInputV1'],
  ] });
  const authorization = derived.declarations.map(([, text]) => text).join('\n');
  assert.doesNotMatch(authorization, /requesterAccountExecutor|requesterAccountProjection|requesterHttpProjection/u);
  assert.match(authorization, /externalActionExecutionAuthorization\?:/u);
  assert.match(authorization, /["']?v["']?: 1/u);
  assert.match(authorization, /["']?binding["']?:/u);
  const deployment = derived.declarations.find(([name]) => name === 'DeploymentTemplateInstantiateInputV1')[1];
  assert.match(deployment, /managedRetention\?:[^;]*'keep'[^;]*'until-delete'/u);
  assert.doesNotMatch(deployment, /managedRetention\??: any/u);
  assert.match(deployment, /generatedSecretAudience\?:/u);
});

test('picked DTO support preserves optional and readonly selected fields', t => {
  const root = mkdtempSync(resolve(tmpdir(), 'happier-dto-pick-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve(root, 'packages/protocol/src/payload.ts');
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, `
    type Host = Readonly<{ value?: string; excluded: () => void }>;
    export type Payload = { selected: Pick<Host, 'value'> };
  `);
  const result = deriveActionDtoBindings({ repoRoot: root, bindings: [['payload.ts', 'Payload']] });
  const dto = result.declarations.map(([, text]) => text).join('\n');
  assert.match(dto, /(?:readonly ["']?value["']?\?:|selected: Readonly<)/u);
  assert.match(dto, /["']?value["']?\?:/u);
  assert.doesNotMatch(dto, /excluded/u);
});

test('named nested Protocol object schemas produce identical Action DTO inputs and results', () => {
  const repoRoot = process.cwd();
  const protocol = resolve(repoRoot, 'packages/protocol/src');
  const path = resolve(protocol, 'actions/actionSpecs.ts');
  const inputSnapshot = captureActionSchemaInputs(repoRoot);
  const bindings = [
    ['actions/actionSpecs.ts', 'PluginActionInputById', 'FixtureInputs', true],
    ['actions/actionSpecs.ts', 'PluginActionResultById', 'FixtureResults', false],
  ];
  const derive = child => {
    inputSnapshot.set(path, `
      import { z } from 'zod/mini';
      import type { ProtocolComposableSchema, ProtocolJsonValue, ProtocolObjectProjection, ProtocolObjectSchema } from '../plugins/actions/protocolComposableSchema.js';
      const input = z.strictObject({ payload: z.custom<ProtocolObjectProjection<{ readonly child: ${child} }, 'input'>>() });
      const output = z.strictObject({ payload: z.custom<ProtocolObjectProjection<{ readonly child: ${child} }, 'output'>>() });
      export const ACTION_SPECS = [{ id: 'fixture.open', inputSchema: input, outputSchema: output }] as const;
    `);
    return deriveActionDtoBindings({ repoRoot, keys: ['fixture.open'], bindings, inputSnapshot });
  };
  const shape = `{
    readonly value: ProtocolComposableSchema<string, number>;
    readonly label: ProtocolComposableSchema<string | undefined, string | undefined>;
  }`;
  const baseline = derive(`ProtocolComposableSchema<
    ProtocolObjectProjection<${shape}, 'input'>, ProtocolObjectProjection<${shape}, 'output'>
  >`);
  const named = derive(`ProtocolObjectSchema<${shape}, { readonly policy: 'closed' }>`);
  assert.deepEqual(named.declarations, baseline.declarations);
  const dto = named.declarations.map(([, declaration]) => declaration).join('\n');
  assert.match(dto, /value: string/u);
  assert.match(dto, /value: number/u);
  assert.match(dto, /label\?: string/u);
  assert.doesNotMatch(dto, /ProtocolValidationError/u);

  const preserved = derive(`ProtocolObjectSchema<${shape}, {
    readonly policy: 'additive-open/preserve';
    readonly additionalProperties: ProtocolComposableSchema<boolean>;
  }>`);
  const preservedBaseline = derive(`ProtocolComposableSchema<
    ProtocolObjectProjection<${shape}, 'input'> & Readonly<Record<string, string | boolean>>,
    ProtocolObjectProjection<${shape}, 'output'> & Readonly<Record<string, string | number | boolean>>
  >`);
  assert.deepEqual(preserved.declarations, preservedBaseline.declarations);

  const jsonPreserved = derive(`ProtocolObjectSchema<${shape}, { readonly policy: 'additive-open/preserve' }>`);
  const jsonPreservedBaseline = derive(`ProtocolComposableSchema<
    ProtocolObjectProjection<${shape}, 'input'> & Readonly<Record<string, ProtocolJsonValue>>,
    ProtocolObjectProjection<${shape}, 'output'> & Readonly<Record<string, ProtocolJsonValue>>
  >`);
  assert.deepEqual(jsonPreserved.declarations, jsonPreservedBaseline.declarations);
});

test('Action DTO support omits private symbol keys and retains named wire fields', t => {
  const root = mkdtempSync(resolve(tmpdir(), 'happier-dto-private-symbol-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve(root, 'packages/protocol/src/payload.ts');
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, `
    const internalAdmission = Symbol('internalAdmission');
    const field = 'publicValue';
    export type Payload = { [field]: number; [internalAdmission]?: { secret: string } };
  `);
  const result = deriveActionDtoBindings({ repoRoot: root, bindings: [['payload.ts', 'Payload']] });
  const output = result.declarations.find(([name]) => name === 'Payload')?.[1];
  assert.ok(output);
  assert.match(output, /publicValue: number/u);
  assert.doesNotMatch(output, /internalAdmission|secret/u);
});

test('Action DTO derivation publishes only plugin-callable rows and omits host-only families', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-plugin-exposure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = {
    inventory: ['inventory.list', 'inventory.rebuild'], internal: ['internal.refresh']
  } as const;`);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), `export const PLUGIN_SURFACE_EXCLUSION_REASONS = {
    'inventory.rebuild': 'Host projection maintenance', 'internal.refresh': 'Host lifecycle'
  } as const;`);
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    const input = z.strictObject({ query: z.string() });
    const output = z.strictObject({ count: z.number() });
    const IDS = Object.freeze({ list: 'inventory.list', rebuild: 'inventory.rebuild' });
    const ID_MAP = new Map([['rebuild', IDS.rebuild]] as const);
    export const ACTION_SPECS = [
      { id: IDS.list, inputSchema: input, outputSchema: output },
      { id: ID_MAP.get('rebuild'), inputSchema: input, outputSchema: output },
      { id: 'internal.refresh', inputSchema: input, outputSchema: output }
    ];`);
  const derive = () => deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory', 'internal'] });
  const derived = await derive();
  assert.deepEqual([...derived.outputs.keys()], [resolve(actions, 'inventoryActionDtos.ts')]);
  const dto = ts.createSourceFile('dto.ts', derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts')),
    ts.ScriptTarget.ES2022, true);
  for (const kind of ['Input', 'Result']) {
    const rows = dto.statements.find(node => ts.isTypeAliasDeclaration(node)
      && node.name.text === `InventoryAction${kind}ById`).type.members;
    assert.deepEqual(rows.map(row => row.name.text), ['inventory.list']);
  }
  // Changing the existing exposure owner must restore the same typed Actions;
  // no generator-owned allowlist or permanently suppressed family is involved.
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  const exposed = await derive();
  assert.deepEqual([...exposed.outputs.keys()], [resolve(actions, 'inventoryActionDtos.ts'), resolve(actions, 'internalActionDtos.ts')]);
  const restored = ts.createSourceFile('dto.ts', exposed.outputs.get(resolve(actions, 'inventoryActionDtos.ts')),
    ts.ScriptTarget.ES2022, true);
  for (const kind of ['Input', 'Result']) {
    const rows = restored.statements.find(node => ts.isTypeAliasDeclaration(node)
      && node.name.text === `InventoryAction${kind}ById`).type.members;
    assert.deepEqual(rows.map(row => row.name.text), ['inventory.list', 'inventory.rebuild']);
  }
});

test('union ordering is canonical across complete and single-family derivation without moving fields', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-canonical-unions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { first: ['first.read'], second: ['second.read'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    const first = z.object({ zed: z.union([z.literal('z'), z.literal('a')]), alpha: z.string() });
    const second = z.object({ zed: z.union([z.literal('a'), z.literal('z')]), alpha: z.string() });
    export const ACTION_SPECS = [
      { id: 'first.read', inputSchema: first, outputSchema: first },
      { id: 'second.read', inputSchema: second, outputSchema: second }];`);
  const full = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['first', 'second'] });
  const repeated = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['first', 'second'] });
  const scoped = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['second'] });
  assert.deepEqual([...full.outputs], [...repeated.outputs], 'equal inputs must emit identical bytes');
  const second = scoped.outputs.get(resolve(actions, 'secondActionDtos.ts'));
  assert.equal(second, full.outputs.get(resolve(actions, 'secondActionDtos.ts')),
    'another family creating the same literal types first must not affect scoped output');
  assert.match(second, /zed: 'a' \| 'z';/u);
  const source = ts.createSourceFile('dto.ts', second, ts.ScriptTarget.ES2022, true);
  const input = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'SecondActionInputById').type.members[0].type;
  assert.deepEqual(input.members.map(member => member.name.text), ['zed', 'alpha'],
    'canonicalizing unions must retain the authored property order');
});

test('Action DTO derivation preserves the canonical catalog input projection', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-client-routing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.open', 'inventory.list'] } as const; export type ActionId = 'inventory.open' | 'inventory.list';");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    import type { ActionId } from './actionIds.js';
    import type { ClientRoutedActionId } from './clientRoutedActionIds.generated.js';
    export type WithClientRoutingInput<Id extends ActionId, Input> = Id extends ClientRoutedActionId ? Input & { clientId?: string } : Input;
    const input = z.strictObject({ name: z.string() });
    const result = z.strictObject({ status: z.literal('ready') });
    export const ACTION_SPECS = [
      { id: 'inventory.open', executionPlacement: 'client', inputSchema: input, outputSchema: result },
      { id: 'inventory.list', executionPlacement: 'machine', inputSchema: input, outputSchema: result }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] });
  const source = ts.createSourceFile('dto.ts', derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts')), ts.ScriptTarget.ES2022, true);
  const rows = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'InventoryActionInputById').type.members;
  const open = rows.find(row => row.name.text === 'inventory.open').type;
  const list = rows.find(row => row.name.text === 'inventory.list').type;
  const members = type => ts.isIntersectionTypeNode(type) ? type.types.flatMap(members)
    : ts.isTypeLiteralNode(type) ? [...type.members] : [];
  const selector = members(open).find(member => member.name.text === 'clientId');
  assert.ok(selector?.questionToken, 'the client-owned Action must retain its optional exact selector');
  const selectorTypes = ts.isUnionTypeNode(selector.type) ? selector.type.types : [selector.type];
  assert.ok(selectorTypes.some(type => type.kind === ts.SyntaxKind.StringKeyword));
  assert.ok(selectorTypes.every(type => type.kind === ts.SyntaxKind.StringKeyword || type.kind === ts.SyntaxKind.UndefinedKeyword));
  assert.equal(members(list).some(member => member.name.text === 'clientId'), false);
  const placement = derived.catalogOutputs.get(resolve(actions, 'clientRoutedActionIds.generated.ts'));
  assert.match(placement, /"inventory.open"/u);
  assert.doesNotMatch(placement, /"inventory.list"/u);
});
import { prepareActionTypeMap, projectActionDtoDeclarations } from './generateActionTypeMap.mjs';
import { resolveTypeScriptCliInvocation } from '../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';

test('Session target inspection derives contributed Action ids from the canonical string schema', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['session_targeting'] });
  const dto = derived.outputs.get(resolve('packages/protocol/src/actions/sessionTargetingActionDtos.ts'));
  assert.ok(dto, 'the target inspection family must produce its canonical DTO');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const input = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'SessionTargetingActionInputById').type.members
    .find(member => member.name.text === 'session.targets.resolve').type;
  assert.equal(input.members.find(member => member.name.text === 'actionId')?.type.kind, ts.SyntaxKind.StringKeyword,
    'the canonical refined string accepts qualified contributed ids as well as built-in Action ids');
});

test('literal Action rows derive the plugin surface input and output instead of host schemas', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-plugin-surface-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    const HostInput = z.strictObject({ query: z.string(), hostRevision: z.number() });
    const PluginInput = z.strictObject({ query: z.string() });
    const HostOutput = z.strictObject({ count: z.number(), privateReceipt: z.string() });
    const PluginOutput = z.strictObject({ count: z.number() });
    export const ACTION_SPECS = [{ id: 'inventory.list', inputSchema: HostInput, outputSchema: HostOutput,
      surfaceBindings: { plugin: { inputSchema: PluginInput, outputSchema: PluginOutput } } }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] });
  const dto = derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts'));
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  for (const [alias, field] of [['InventoryActionInputById', 'query'], ['InventoryActionResultById', 'count']]) {
    const row = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === alias)
      .type.members.find(member => member.name.text === 'inventory.list').type;
    assert.deepEqual(row.members.map(member => member.name.text), [field]);
  }
});

test('Session exchange public DTO excludes host-only observation revisions in every decision', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['session_control'] });
  const dto = [...derived.outputs.values()][0];
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const input = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'SessionControlActionInputById')
    .type.members.find(member => member.name.text === 'session.exchange.control').type;
  assert.equal(ts.isUnionTypeNode(input), true, 'control decisions retain their discriminated union');
  for (const arm of input.types) {
    assert.equal(arm.members.some(member => member.name.text === 'observedRevision'), false,
      'the strict plugin transport refuses the host-only observation operand');
  }
});

for (const dialect of ['zod', 'zod/mini']) test(`tuple-backed ${dialect} Action specs derive their keyed canonical input and output schemas`, async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-tuples-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  const specs = resolve(actions, 'specs');
  mkdirSync(specs, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { processes: ['processes.read', 'processes.stop'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { PROCESS_ACTION_SPECS } from './specs/processes.js';
    export const ACTION_SPECS = [...PROCESS_ACTION_SPECS];`);
  writeFileSync(resolve(specs, 'processes.ts'), `import { z } from '${dialect}';
    const INPUTS = { 'processes.read': z.object({ machineId: z.string() }), 'processes.stop': z.object({ processId: z.number() }) };
    const OUTPUTS = { 'processes.read': z.object({ count: z.number() }), 'processes.stop': z.object({ stopped: z.boolean() }) };
    const rows = [['processes.read', 'Read'], ['processes.stop', 'Stop']] as const;
    export const PROCESS_ACTION_SPECS = rows.map(([id, title]) => ({ id, title,
      inputSchema: INPUTS[id], outputSchema: OUTPUTS[id] }));`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['processes'] });
  const dto = derived.outputs.get(resolve(actions, 'processesActionDtos.ts'));
  assert.ok(dto, 'the declared family must produce its public DTOs');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const fieldType = (alias, action, field) => source.statements
    .find(node => ts.isTypeAliasDeclaration(node) && node.name.text === alias).type.members
    .find(member => member.name.text === action).type.members.find(member => member.name.text === field)?.type.kind;
  assert.equal(fieldType('ProcessesActionInputById', 'processes.read', 'machineId'), ts.SyntaxKind.StringKeyword);
  assert.equal(fieldType('ProcessesActionResultById', 'processes.read', 'count'), ts.SyntaxKind.NumberKeyword);
  assert.equal(fieldType('ProcessesActionInputById', 'processes.stop', 'processId'), ts.SyntaxKind.NumberKeyword);
  assert.equal(fieldType('ProcessesActionResultById', 'processes.stop', 'stopped'), ts.SyntaxKind.BooleanKeyword);
});

for (const dialect of ['zod', 'zod/mini']) test(`closed ${dialect} schema DTOs compile while empty-record contracts stay closed`, async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-closed-dto-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from '${dialect}';
    const closed = ${dialect === 'zod/mini' ? 'z.catchall(z.object({ v: z.literal(1), title: z.string() }), z.never())' : 'z.object({ v: z.literal(1), title: z.string() }).catchall(z.never())'};
    const empty = z.record(z.string(), z.never());
    const schema = z.object({ closed, empty });
    export const ACTION_SPECS = [{ id: 'inventory.list', inputSchema: schema, outputSchema: schema }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] });
  writeFileSync(resolve(root, 'dto.ts'), derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts')));
  writeFileSync(resolve(root, 'consumer.ts'), `import type { InventoryActionInputById, InventoryActionResultById } from './dto.js';
    const input: InventoryActionInputById['inventory.list'] = { closed: { v: 1, title: 'valid' }, empty: {} };
    const output: InventoryActionResultById['inventory.list'] = input;
    // @ts-expect-error A genuine empty-record operand must still reject every key.
    const nonempty: InventoryActionInputById['inventory.list']['empty'] = { unexpected: true };
    // @ts-expect-error A fresh closed operand must still reject unknown fields.
    const unknownField: InventoryActionInputById['inventory.list']['closed'] = { v: 1, title: 'valid', unexpected: true };
    void output; void nonempty; void unknownField;`);
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const compiled = spawnSync(invocation.command, [...invocation.argsPrefix, '--ignoreConfig', '--strict', '--skipLibCheck', '--noEmit',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--types', 'node', resolve(root, 'consumer.ts')], { encoding: 'utf8' });
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
});

for (const dialect of ['zod', 'zod/mini']) test(`optional ${dialect} catchall fields produce assignable DTO indexes`, async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-optional-catchall-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from '${dialect}';
    const shape = z.object({ reconnectCause: z.optional(z.enum(['listed_needs_reauth', 'stored_health_rejected'])) });
    const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
    const schema = ${dialect === 'zod/mini' ? 'z.catchall(shape, scalar)' : 'shape.catchall(scalar)'};
    export const ACTION_SPECS = [{ id: 'inventory.list', inputSchema: schema, outputSchema: schema }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] });
  writeFileSync(resolve(root, 'dto.ts'), derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts')));
  writeFileSync(resolve(root, 'consumer.ts'), `import type { InventoryActionInputById, InventoryActionResultById } from './dto.js';
    const absent: InventoryActionInputById['inventory.list'] = { attempts: 2 };
    const present: InventoryActionInputById['inventory.list'] = { reconnectCause: 'listed_needs_reauth', healthy: false };
    const output: InventoryActionResultById['inventory.list'] = present;
    type Canonical = Record<string, string | number | boolean | null> & {
      reconnectCause?: 'listed_needs_reauth' | 'stored_health_rejected';
    };
    const toCanonical = (value: InventoryActionResultById['inventory.list']): Canonical => value;
    const fromCanonical = (value: Canonical): InventoryActionResultById['inventory.list'] => value;
    // @ts-expect-error Known fields must retain their declared enum.
    const invalidCause: InventoryActionInputById['inventory.list'] = { reconnectCause: 'other' };
    // @ts-expect-error Catchall values must retain their scalar contract.
    const invalidExtra: InventoryActionResultById['inventory.list'] = { extra: [] };
    // @ts-expect-error An absent named field must not widen arbitrary extra values.
    const undefinedExtra: InventoryActionResultById['inventory.list'] = { extra: undefined };
    void absent; void output; void invalidCause; void invalidExtra;
    void toCanonical; void fromCanonical; void undefinedExtra;`);
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const compiled = spawnSync(invocation.command, [...invocation.argsPrefix, '--ignoreConfig', '--strict', '--skipLibCheck', '--noEmit',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--types', 'node', resolve(root, 'consumer.ts')], { encoding: 'utf8' });
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
});

test('namespace-imported Mini Action schemas retain concrete values in derived DTOs', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-mini-namespace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import * as z from 'zod/mini';
    export const ACTION_SPECS = [{ id: 'inventory.list',
      inputSchema: z.catchall(z.object({ label: z.string() }), z.never()),
      outputSchema: z.catchall(z.object({ label: z.string() }), z.never()) }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] });
  const dto = derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts'));
  assert.match(dto, /label: string/u);
});

test('frozen Action schema inputs preserve symlinked dependency resolution', async t => {
  const root = mkdtempSync(resolve(tmpdir(), 'schema-symlinked-actions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(resolve('node_modules'), resolve(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import * as z from 'zod/mini';
    export const ACTION_SPECS = [{ id: 'inventory.list',
      inputSchema: z.object({ label: z.string() }),
      outputSchema: z.object({ count: z.number() }) }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] });
  const dto = derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts'));
  assert.ok(dto, 'the symlinked dependency must retain concrete schema DTOs');
  assert.match(dto, /label: string/u);
  assert.match(dto, /count: number/u);
  assert.doesNotMatch(dto, /\b(?:any|unknown)\b/u);
});

test('multi-argument family factories derive imported canonical schema maps without metadata evaluation', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-family-factories-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = {
    registries: ['registries.sources.list'], skills: ['skills.create', 'skills.inspect']
  } as const;`);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { REGISTRY_ACTION_SPECS_V1 } from './registries.js';
    import { SKILL_ACTION_SPECS_V1 } from './skills.js';
    export const ACTION_SPECS = [...REGISTRY_ACTION_SPECS_V1, ...SKILL_ACTION_SPECS_V1];`);
  writeFileSync(resolve(actions, 'schemas.ts'), `import { z } from 'zod';
    export const INPUTS = { 'registries.sources.list': z.object({ kind: z.string().optional() }).strict(),
      'skills.create': z.object({ files: z.array(z.object({ path: z.string(), unixMode: z.number().optional() }).strict()) }).strict(),
      'skills.inspect': z.object({ skillId: z.string() }).strict() };
    export const OUTPUTS = { 'registries.sources.list': z.object({ revision: z.number() }).strict(),
      'skills.create': z.object({ skillId: z.string() }).strict(),
      'skills.inspect': z.object({ updatedAt: z.number() }).strict() };`);
  writeFileSync(resolve(actions, 'registries.ts'), `import { INPUTS as inputs, OUTPUTS as outputs } from './schemas.js';
    function registrySpec(id: keyof typeof inputs, title: string, options: { write?: boolean } = {}) {
      throw new Error('Runtime spec metadata must never execute during derivation');
      return { id, title, sideEffectClass: options.write ? 'write' : 'read', inputSchema: inputs[id], outputSchema: outputs[id] };
    }
    export const REGISTRY_ACTION_SPECS_V1 = [{ ...registrySpec('registries.sources.list', 'List sources') }];`);
  writeFileSync(resolve(actions, 'skills.ts'), `import { INPUTS as inputs, OUTPUTS as outputs } from './schemas.js';
    function skillSpec(id: keyof typeof inputs, title: string, read = false) {
      throw new Error('Runtime spec metadata must never execute during derivation');
      const spec = { id, title, sideEffectClass: read ? 'read' : 'write', inputSchema: inputs[id], outputSchema: outputs[id] };
      if (read) return spec;
      return { ...spec, approvalPresentation: { inputHints: { fields: [] } } };
    }
    function skillMetadata(id: keyof typeof inputs, title: string, read = false) {
      throw new Error('Runtime spec metadata must never execute during derivation');
      return { id, title, sideEffectClass: read ? 'read' : 'write' };
    }
    export const SKILL_ACTION_SPECS_V1 = [{ ...skillSpec('skills.create', 'Create skill', false) },
      { ...skillMetadata('skills.inspect', 'Inspect skill', true),
        inputSchema: inputs['skills.inspect'], outputSchema: outputs['skills.inspect'] }];`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['registries', 'skills'] });
  const registry = derived.outputs.get(resolve(actions, 'registriesActionDtos.ts'));
  const skill = derived.outputs.get(resolve(actions, 'skillsActionDtos.ts'));
  assert.ok(registry, 'the registry factory derives its canonical DTO');
  assert.ok(skill, 'the skills factory derives its canonical DTO');
  assert.match(registry, /kind\?: string/u);
  assert.match(registry, /revision: number/u);
  assert.match(skill, /path: string/u);
  assert.match(skill, /unixMode\?: number/u);
  assert.match(skill, /skillId: string/u);
  const source = ts.createSourceFile('dto.ts', skill, ts.ScriptTarget.ES2022, true);
  const inspectionField = (alias, field) => source.statements
    .find(node => ts.isTypeAliasDeclaration(node) && node.name.text === alias).type.members
    .find(member => member.name.text === 'skills.inspect').type.members.find(member => member.name.text === field)?.type.kind;
  assert.equal(inspectionField('SkillsActionInputById', 'skillId'), ts.SyntaxKind.StringKeyword);
  assert.equal(inspectionField('SkillsActionResultById', 'updatedAt'), ts.SyntaxKind.NumberKeyword);
});

test('retained registry install publishes a concrete current author input', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['prompt_library'] });
  const dto = derived.outputs.get(resolve('packages/protocol/src/actions/promptLibraryActionDtos.ts'));
  assert.ok(dto, 'the retained Action family must publish its canonical DTO');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const input = source.statements
    .find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'PromptLibraryActionInputById').type.members
    .find(member => member.name.text === 'prompt_registry.install').type;
  assert.equal(input.kind, ts.SyntaxKind.TypeLiteral);
  for (const name of ['machineId', 'sourceId', 'itemId']) {
    assert.equal(input.members.find(member => member.name.text === name)?.type.kind, ts.SyntaxKind.StringKeyword);
  }
  assert.equal(input.members.find(member => member.name.text === 'configuredSources'), undefined,
    'released source declarations are ingress-only, not current author authority');
});

test('Action DTO derivation retains the platform AbortSignal identity', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-abort-signal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { fixture: ['fixture.read'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    const input = z.custom<Readonly<{ signal?: AbortSignal }>>();
    export const ACTION_SPECS = [{ id: 'fixture.read', inputSchema: input, outputSchema: input }];`);
  const result = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['fixture'] });
  const dto = result.outputs.get(resolve(actions, 'fixtureActionDtos.ts'));
  assert.ok(dto);
  assert.match(dto, /signal\?: AbortSignal/u);
  assert.doesNotMatch(dto, /import type \{[^}]*\bAbortSignal\b/u);
});

test('Account operand mapped keys stay lexical in public support projections', t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-account-operand-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = deriveActionDtoBindings({ repoRoot: process.cwd(), bindings: [
    ['providers/providerActionsV1.ts', 'AccountOperand'],
    ['providers/providerActionsV1.ts', 'AccountCreationOperand'],
  ] });
  writeFileSync(resolve(root, 'dto.ts'), result.declarations.map(([, text]) => text).join('\n'));
  writeFileSync(resolve(root, 'consumer.ts'), `
    import type { AccountOperand, AccountCreationOperand } from './dto.js';
    const read: AccountOperand<{ machineId: string; connectionId: string }> = { connectionId: 'pc_a' };
    const create: AccountCreationOperand<{ machineId: string; connectionId: string; authoringReview: { revision: number } }>
      = { connectionId: 'pc_a' };
    // @ts-expect-error widening machine and review must not widen the required identity
    const missing: typeof create = {};
    // @ts-expect-error optional machine remains a string, not an arbitrary value
    const invalid: typeof read = { connectionId: 'pc_a', machineId: 42 };
  `);
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const compile = spawnSync(invocation.command, [...invocation.argsPrefix, '--ignoreConfig', '--strict', '--skipLibCheck',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--noEmit', resolve(root, 'consumer.ts')],
  { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stdout + compile.stderr);
});

test('family derivation uses captured inputs despite a subsequent schema edit', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-overlays-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { first: ['first.read'], second: ['second.read'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  const shared = resolve(actions, 'native.ts');
  const original = `import { z } from 'zod';
    export const NativeName = z.string();
    export const SecondInput = z.object({ second: z.number() }).strict();
    export const SecondOutput = z.object({ secondResult: z.literal('second') }).strict();`;
  writeFileSync(shared, original);
  writeFileSync(resolve(actions, 'first.ts'), `import { z } from 'zod';
    import { NativeName } from './native.js';
    export const FirstInput = z.object({ first: NativeName }).strict();
    export const FirstOutput = z.object({ firstResult: z.literal('first') }).strict();`);
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `
    import { z } from 'zod';
    import { FirstInput, FirstOutput } from './first.js';
    import { SecondInput, SecondOutput } from './native.js';
    const INPUTS = { 'first.read': FirstInput, 'second.read': SecondInput } as const;
    const OUTPUTS = { 'first.read': FirstOutput, 'second.read': SecondOutput } as const;
    type CanonicalActionSchemaDefinition<Id, Input, Output> = { id: Id; inputSchema: Input; outputSchema: Output };
    type Definition = { [Id in 'first.read' | 'second.read']: CanonicalActionSchemaDefinition<Id, (typeof INPUTS)[Id], (typeof OUTPUTS)[Id]> };`);
  const inputSnapshot = captureActionSchemaInputs(root);
  const edited = original.replace('z.string()', 'z.boolean()').replace('second: z.number()', 'second: z.string()');
  writeFileSync(shared, edited);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['first', 'second'], inputSnapshot });
  assert.equal(readFileSync(shared, 'utf8'), edited, 'derivation must preserve the concurrent source edit');
  const first = derived.outputs.get(resolve(actions, 'firstActionDtos.ts'));
  const second = derived.outputs.get(resolve(actions, 'secondActionDtos.ts'));
  const fieldType = (text, alias, action, field) => {
    const source = ts.createSourceFile('dto.ts', text, ts.ScriptTarget.ES2022, true);
    const declaration = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === alias);
    const row = declaration.type.members.find(member => member.name.text === action).type;
    return row.members.find(member => member.name.text === field)?.type;
  };
  assert.equal(fieldType(first, 'FirstActionInputById', 'first.read', 'first').kind, ts.SyntaxKind.StringKeyword);
  assert.equal(fieldType(first, 'FirstActionResultById', 'first.read', 'firstResult').literal.text, 'first');
  assert.equal(fieldType(first, 'FirstActionResultById', 'first.read', 'secondResult'), undefined);
  assert.equal(fieldType(second, 'SecondActionInputById', 'second.read', 'second').kind, ts.SyntaxKind.NumberKeyword);
  assert.equal(fieldType(second, 'SecondActionResultById', 'second.read', 'secondResult').literal.text, 'second');
  assert.equal(fieldType(second, 'SecondActionResultById', 'second.read', 'firstResult'), undefined);
});

test('family derivation preserves concrete fields from a typed shared schema factory', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-factory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { first: ['first.read'], second: ['second.read'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod';
    function family<const K extends string, S extends z.ZodType>(id: K, schema: S) {
      return Object.fromEntries([[id, schema]]) as { readonly [Id in K]: S };
    }
    const INPUTS = family('first.read', z.object({ target: z.string() }).strict());
    const OUTPUTS = family('first.read', z.object({ count: z.number() }).strict());
    const SECOND_INPUTS = { 'second.read': z.object({ other: z.boolean() }).strict() } as const;
    const SECOND_OUTPUTS = { 'second.read': z.object({ result: z.literal('second') }).strict() } as const;
    const SECOND_ID = 'second.read' as const;
    function spec(id: typeof SECOND_ID) { return { id, inputSchema: SECOND_INPUTS[id], outputSchema: SECOND_OUTPUTS[id] }; }
    export const ACTION_SPECS = [spec(SECOND_ID)];
    type CanonicalActionSchemaDefinition<Id, Input, Output> = { id: Id; inputSchema: Input; outputSchema: Output };
    type Definition = { [Id in keyof typeof INPUTS]: CanonicalActionSchemaDefinition<Id, (typeof INPUTS)[Id], (typeof OUTPUTS)[Id]> };`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['first', 'second'] });
  const text = derived.outputs.get(resolve(actions, 'firstActionDtos.ts'));
  assert.match(text, /target: string/u);
  assert.match(text, /count: number/u);
  assert.doesNotMatch(text, /unknown|Zod/u);
  const second = derived.outputs.get(resolve(actions, 'secondActionDtos.ts'));
  assert.match(second, /other: boolean/u);
  assert.match(second, /result: 'second'/u);
});

test('family derivation skips missing keys in an earlier literal schema map', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-factory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { first: ['first.read'], second: ['second.read'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod';
    function family<const K extends string, S extends z.ZodType>(id: K, schema: S) {
      return Object.fromEntries([[id, schema]]) as { readonly [Id in K]: S };
    }
    const INPUTS = family('first.read', z.object({ target: z.string() }).strict());
    const OUTPUTS = family('first.read', z.object({ count: z.number() }).strict());
    const SECOND_INPUTS = { 'second.read': z.object({ other: z.boolean() }).strict() } as const;
    const SECOND_OUTPUTS = { 'second.read': z.object({ result: z.literal('second') }).strict() } as const;
    type CanonicalActionSchemaDefinition<Id, Input, Output> = { id: Id; inputSchema: Input; outputSchema: Output };
    type LiteralDefinition = { [Id in keyof typeof SECOND_INPUTS]: CanonicalActionSchemaDefinition<Id, (typeof SECOND_INPUTS)[Id], (typeof SECOND_OUTPUTS)[Id]> };
    type Definition = { [Id in keyof typeof INPUTS]: CanonicalActionSchemaDefinition<Id, (typeof INPUTS)[Id], (typeof OUTPUTS)[Id]> };`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['first', 'second'] });
  const text = derived.outputs.get(resolve(actions, 'firstActionDtos.ts'));
  assert.match(text, /target: string/u);
  assert.match(text, /count: number/u);
  assert.doesNotMatch(text, /unknown|Zod/u);
  const second = derived.outputs.get(resolve(actions, 'secondActionDtos.ts'));
  assert.match(second, /other: boolean/u);
  assert.match(second, /result: 'second'/u);
});

test('external authors can type inline Workflow and Session birth triggers and cannot author invalid blocks', () => {
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const compiled = spawnSync(invocation.command, [...invocation.argsPrefix, '--noEmit', '-p',
    resolve('packages/plugin-sdk/fixtures/authoring-inference/tsconfig.workflowTriggers.json')], { encoding: 'utf8' });
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
});

test('explicit Action generation derives current LocalServices preview schemas instead of copying stale DTOs', async t => {
  const started = performance.now();
  const prepared = await prepareActionTypeMap();
  const placementPath = resolve('packages/protocol/src/actions/clientRoutedActionIds.generated.ts');
  const sdkSourcePrefix = resolve('packages/plugin-sdk/src') + sep;
  assert.ok(prepared.outputs.has(placementPath), 'the placement type is published by this one producer');
  assert.ok([...prepared.outputs.keys()].every(path => path.startsWith(sdkSourcePrefix) || path === placementPath),
    'only the consumed placement type may accompany SDK DTOs, never duplicate Protocol family copies');
  t.diagnostic(JSON.stringify({ coldGenerateMs: Math.round(performance.now() - started), parentMaxRssKiB: process.resourceUsage().maxRSS,
    familyMetrics: prepared.familyMetrics, inputs: prepared.inputKeys.length, results: prepared.resultKeys.length, modules: prepared.outputs.size }));
  const preview = [...prepared.outputs].find(([path]) => path.endsWith('/localServicesPreviewActionDtos.generated.ts'));
  assert.ok(preview, 'the canonical preview family is projected');
  assert.match(preview[1], /preview_registration_failed/u,
    'generate must include the failure admitted by the canonical preview schema');
  // Prove the complete candidate with the existing correspondence verifier
  // before publishing into this actively shared checkout. This is an ignored
  // compiler fixture, not a packaged or frozen release representation.
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'derived-action-correspondence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(resolve('packages/protocol/src'), resolve(root, 'packages/protocol/src'), { recursive: true });
  const sdk = resolve(root, 'packages/plugin-sdk');
  cpSync(resolve('packages/plugin-sdk/src'), resolve(sdk, 'src'), { recursive: true });
  writeFileSync(resolve(sdk, 'package.json'), '{"type":"module"}');
  const config = JSON.parse(readFileSync(resolve('packages/plugin-sdk/tsconfig.json'), 'utf8'));
  config.compilerOptions.incremental = false;
  delete config.compilerOptions.tsBuildInfoFile;
  writeFileSync(resolve(sdk, 'tsconfig.json'), JSON.stringify(config));
  for (const [path, text] of prepared.outputs) {
    const target = resolve(root, relative(process.cwd(), path));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const result = spawnSync(invocation.command, [...invocation.argsPrefix,
    '--ignoreConfig', '--strict', '--skipLibCheck', '--target', 'ES2022', '--extendedDiagnostics',
    '--module', 'ESNext', '--moduleResolution', 'Bundler', '--types', 'node', '--noEmit',
    resolve(root, 'packages/protocol/src/auth/tr46.d.ts'), resolve(root, 'packages/protocol/src/actions/pluginActionDtoCorrespondence.ts'),
  ], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(result.status, 0, JSON.stringify({ signal: result.signal, error: result.error?.message }) + '\n' + result.stdout + result.stderr);
  t.diagnostic(result.stdout);
  const sdkCompile = spawnSync(invocation.command, [...invocation.argsPrefix, '--noEmit', '-p', resolve(sdk, 'tsconfig.json')],
    { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(sdkCompile.status, 0, sdkCompile.stdout + sdkCompile.stderr);
  t.diagnostic('complete candidate correspondence and full SDK source compilation GREEN before publication');
});

test('schema edits regenerate family DTOs without any authored DTO input', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-dtos-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;`);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  const schemas = resolve(actions, 'actionSpecs.ts');
  writeFileSync(schemas, `
    import { z } from 'zod';
    type ProtocolComposableSchema<Input, Output> = { parse(input: Input): Output };
    type ProjectionValue<Schema, Projection extends 'input' | 'output'> =
      Schema extends ProtocolComposableSchema<infer Input, infer Output>
        ? Projection extends 'input' ? Input : Output : never;
    type ProtocolObjectProjection<Shape, Projection extends 'input' | 'output'> = {
      -readonly [Key in keyof Shape as undefined extends ProjectionValue<Shape[Key], Projection> ? never : Key]:
        Exclude<ProjectionValue<Shape[Key], Projection>, undefined>;
    } & {
      -readonly [Key in keyof Shape as undefined extends ProjectionValue<Shape[Key], Projection> ? Key : never]?:
        Exclude<ProjectionValue<Shape[Key], Projection>, undefined>;
    };
    const Input = z.object({ query: z.string().optional() }).strict();
    const OptionalPluginInput = z.object({ query: z.number() }).strict();
    const Output = z.object({ count: z.number(), status: z.enum(['ready']),
      projected: z.custom<ProtocolObjectProjection<{
        readonly value: ProtocolComposableSchema<string, number>;
        readonly label: ProtocolComposableSchema<string | undefined, string | undefined>;
      }, 'output'>>(), authored: z.custom<Readonly<{ kept: string }>>() }).strict();
    const INPUTS = { 'inventory.list': Input } as const;
    const OUTPUTS = { 'inventory.list': Output } as const;
    type CanonicalActionSchemaDefinition<Id, Input, Output, PluginInput> = {
      id: Id; inputSchema: Input; outputSchema: Output;
      surfaceBindings?: { plugin: { inputSchema: PluginInput } };
    };
    type Definition = { [Id in 'inventory.list']: CanonicalActionSchemaDefinition<Id, (typeof INPUTS)[Id], (typeof OUTPUTS)[Id], typeof OptionalPluginInput> };
  `);
  // A new family must enter generation solely through its canonical export.
  const familyDirectory = resolve(root, 'packages/protocol/src/sessions/organization');
  mkdirSync(familyDirectory, { recursive: true });
  const familyOwner = resolve(familyDirectory, 'newFamily.ts');
  writeFileSync(familyOwner, "export const NEW_ACTION_IDS = ['inventory.list'] as const;");
  writeFileSync(resolve(actions, 'actionIds.ts'), `import { NEW_ACTION_IDS } from '../sessions/organization/newFamily.js';
    export const ACTION_ID_FAMILIES_V1 = { fresh_family: NEW_ACTION_IDS } as const;`);
  const derive = async () => {
    const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['fresh_family'] });
    assert.deepEqual([...derived.outputs.keys()], [resolve(familyDirectory, 'freshFamilyActionDtos.ts')]);
    return [...derived.outputs.values()][0];
  };
  const initial = await derive();
  assert.match(initial, /count: number/u);
  assert.match(initial, /query\?: string/u);
  const source = ts.createSourceFile('dto.ts', initial, ts.ScriptTarget.ES2022, true);
  const resultMap = source.statements.find(node => ts.isTypeAliasDeclaration(node)
    && node.name.text === 'FreshFamilyActionResultById');
  const resultType = resultMap.type.members[0].type;
  const projected = resultType.members.find(member => member.name.getText(source) === 'projected').type;
  assert.equal(ts.isTypeLiteralNode(projected), true, projected.getText(source));
  assert.deepEqual(projected.members.map(member => ({
    name: member.name.getText(source),
    readonly: member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false,
    optional: member.questionToken !== undefined,
    type: member.type.getText(source),
  })), [
    { name: 'value', readonly: false, optional: false, type: 'number' },
    { name: 'label', readonly: false, optional: true, type: 'string' },
  ]);
  const authored = resultType.members.find(member => member.name.getText(source) === 'authored').type;
  const authoredReadonly = ts.isTypeReferenceNode(authored) && authored.typeName.getText(source) === 'Readonly'
    || ts.isTypeLiteralNode(authored)
      && authored.members[0].modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ReadonlyKeyword);
  assert.equal(authoredReadonly, true,
    'projection flattening must preserve unrelated authored readonly members');
  writeFileSync(schemas, readFileSync(schemas, 'utf8').replace('count: z.number()', 'count: z.string()').replace("['ready']", "['ready', 'failed']"));
  const refreshed = await derive();
  assert.match(refreshed, /count: string/u);
  assert.match(refreshed, /'ready' \| 'failed'|'failed' \| 'ready'/u);
  assert.doesNotMatch(refreshed, /z\.|zod|count: number/u);
  writeFileSync(schemas, readFileSync(schemas, 'utf8').replace(
    'typeof OptionalPluginInput> };',
    'typeof OptionalPluginInput> & Readonly<{ surfaceBindings: { plugin: { inputSchema: typeof OptionalPluginInput } } }> };',
  ));
  const bound = await derive();
  assert.match(bound, /query: number/u);
  assert.doesNotMatch(bound, /query\?: string/u);
});

test('Action schema derivation admits imported declarations without unrelated ambient packages', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-ambient-inputs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  const ambient = resolve(root, 'node_modules/@types/unrelated/index.d.ts');
  const imported = resolve(root, 'node_modules/explicit-schema/index.d.ts');
  for (const directory of [actions, dirname(ambient), dirname(imported)]) mkdirSync(directory, { recursive: true });
  writeFileSync(ambient, 'declare const unrelatedApplicationGlobal: unique symbol;\n');
  writeFileSync(imported, "import { z } from 'zod'; export declare const ImportedInput: z.ZodString;\n");
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { inventory: ['inventory.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `
    import { z } from 'zod';
    import { ImportedInput } from 'explicit-schema';
    export const ACTION_SPECS = [{ id: 'inventory.list', inputSchema: ImportedInput, outputSchema: z.number() }] as const;
  `);
  const derived = deriveActionDtoBindings({ repoRoot: root, keys: ['inventory.list'], bindings: [
    ['actions/actionSpecs.ts', 'PluginActionInputById', 'MeasuredInput', true],
    ['actions/actionSpecs.ts', 'PluginActionResultById', 'MeasuredResult', false],
  ] });
  const inputs = new Map(derived.inputDigests);
  assert.match(derived.declarations.map(([, text]) => text).join('\n'), /"inventory.list": string/u);
  assert.ok(inputs.has(imported), 'explicitly imported schema declarations remain derivation inputs');
  assert.ok(!inputs.has(ambient), 'unrelated ambient packages must not enter the Action derivation input identity');
});

test('Action families share one checker and refresh changed schema overlays and imports', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-shared-host-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = {
    first: ['first.read'], repeated: ['first.read']
  } as const;`);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  const imported = resolve(actions, 'schema.ts');
  writeFileSync(imported, "import { z } from 'zod'; export const Input = z.string();");
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `
    import { z } from 'zod';
    import { Input } from './schema.js';
    export const ACTION_SPECS = [
      { id: 'first.read', inputSchema: Input, outputSchema: z.number() },
      { id: 'second.read', inputSchema: Input, outputSchema: z.boolean() },
    ] as const;
  `);
  const derive = () => deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['first', 'repeated'] });
  const initial = await derive();
  assert.equal(initial.metrics.reduce((count, family) => count + family.programsCreated, 0), 1,
    'all families in one derivation must share one compiler program and checker');
  const output = family => initial.outputs.get(resolve(actions, `${family}ActionDtos.ts`));
  assert.match(output('first'), /"first.read": number/u);
  assert.match(output('repeated'), /"first.read": number/u);
  assert.doesNotMatch(output('repeated'), /"second.read"/u);
  assert.ok(initial.metrics[0].sourceFilesParsed > 0, 'the shared program must parse the canonical source closure');
  assert.equal(initial.metrics[1].sourceFilesParsed, 0, 'an identical overlay must not be parsed again');
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = {
    first: ['first.read'], repeated: ['first.read', 'second.read']
  } as const;`);
  const changed = await derive();
  const expanded = changed.outputs.get(resolve(actions, 'repeatedActionDtos.ts'));
  assert.match(expanded, /"first.read": number/u);
  assert.match(expanded, /"second.read": boolean/u);
  assert.equal(changed.metrics.reduce((count, family) => count + family.programsCreated, 0), 1,
    'changed family membership must still use one compiler program');
  assert.equal(changed.metrics[1].sourceFilesParsed, 0, 'changed family membership must not reparse the shared program');
  writeFileSync(imported, "import { z } from 'zod'; export const Input = z.boolean();");
  const refreshed = await derive();
  for (const text of refreshed.outputs.values()) {
    assert.match(text, /"(?:first|second).read": boolean/u);
    assert.doesNotMatch(text, /"(?:first|second).read": string/u);
  }
});

test('versioned imported Action spec owners supply generated DTO schemas', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-imported-action-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(resolve(actions, 'specs'), { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { widgets: ['widgets.catalog.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `
    import { WIDGET_INSTANCE_ACTION_SPECS_V1 as widgetSpecs } from './specs/widgets.js';
    export const ACTION_SPECS = [...widgetSpecs];
  `);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { z } from 'zod/mini';
    export const WIDGET_INSTANCE_ACTION_SPECS_V1 = [{
      id: 'widgets.catalog.list',
      inputSchema: z.strictObject({ query: z.optional(z.string()) }),
      outputSchema: z.strictObject({ count: z.number() }),
    }] as const;
  `);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const dto = [...derived.outputs.values()].join('\n');
  assert.match(dto, /query\?: string/u);
  assert.match(dto, /count: number/u);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { z } from 'zod/mini';
    const IDS = ['widgets.catalog.list'] as const;
    const INPUTS = { 'widgets.catalog.list': z.strictObject({ query: z.optional(z.string()) }) } as const;
    const OUTPUTS = { 'widgets.catalog.list': z.strictObject({ count: z.number() }) } as const;
    export const WIDGET_INSTANCE_ACTION_SPECS_V1 = IDS.map(id => ({
      id, inputSchema: INPUTS[id], outputSchema: OUTPUTS[id],
    } as const));
  `);
  const mapped = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const mappedDto = [...mapped.outputs.values()].join('\n');
  assert.match(mappedDto, /query\?: string/u);
  assert.match(mappedDto, /count: number/u);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { z } from 'zod/mini';
    const INPUTS = { 'widgets.catalog.list': z.strictObject({ query: z.optional(z.string()) }) } as const;
    const OUTPUTS = { 'widgets.catalog.list': z.strictObject({ count: z.number() }) } as const;
    function actionRow<Id extends keyof typeof INPUTS>(id: Id): {
      id: Id; inputSchema: (typeof INPUTS)[Id]; outputSchema: (typeof OUTPUTS)[Id];
    };
    function actionRow(id: keyof typeof INPUTS) {
      return { id, inputSchema: INPUTS[id], outputSchema: OUTPUTS[id] };
    }
    export const WIDGET_INSTANCE_ACTION_SPECS_V1 = Object.freeze([actionRow('widgets.catalog.list')]);
  `);
  const adapted = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const adaptedDto = [...adapted.outputs.values()].join('\n');
  assert.match(adaptedDto, /query\?: string/u);
  assert.match(adaptedDto, /count: number/u);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { z } from 'zod/mini';
    const INPUTS = { 'widgets.catalog.list': z.strictObject({ query: z.optional(z.string()) }) } as const;
    const OUTPUTS = { 'widgets.catalog.list': z.strictObject({ count: z.number() }) } as const;
    function actionRow<Id extends keyof typeof INPUTS>([title, id]: readonly [string, Id]) {
      return { id, title, inputSchema: INPUTS[id], outputSchema: OUTPUTS[id] };
    }
    export const WIDGET_INSTANCE_ACTION_SPECS_V1 = Object.freeze([actionRow(['Read widgets', 'widgets.catalog.list'])]);
  `);
  const tupleAdapted = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const tupleAdaptedDto = [...tupleAdapted.outputs.values()].join('\n');
  assert.match(tupleAdaptedDto, /query\?: string/u);
  assert.match(tupleAdaptedDto, /count: number/u);
  writeFileSync(resolve(actions, 'specs/widgetIds.ts'), `
    const IDS_BY_OPERATION = { list: 'widgets.catalog.list' } as const;
    export const WIDGET_IDS = Object.freeze([...Object.values(IDS_BY_OPERATION)]);
  `);
  writeFileSync(resolve(actions, 'actionIds.ts'), `
    import { WIDGET_IDS } from './specs/widgetIds.js';
    export const ACTION_ID_FAMILIES_V1 = { widgets: WIDGET_IDS } as const;
  `);
  const catalogValues = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const valuesDto = [...catalogValues.outputs.values()].join('\n');
  assert.match(valuesDto, /query\?: string/u);
  assert.match(valuesDto, /count: number/u);
  writeFileSync(resolve(actions, 'widgetSchemas.ts'), `
    import { z } from 'zod/mini';
    export const Input = z.strictObject({ query: z.optional(z.string()) });
    export const Output = z.strictObject({ count: z.number() });
  `);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import * as schemas from '../widgetSchemas.js';
    export const WIDGET_INSTANCE_ACTION_SPECS_V1 = [{
      id: 'widgets.catalog.list', inputSchema: schemas.Input, outputSchema: schemas.Output,
    }] as const;
  `);
  const namespaced = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const namespaceDto = [...namespaced.outputs.values()].join('\n');
  assert.match(namespaceDto, /query\?: string/u);
  assert.match(namespaceDto, /count: number/u);
});

test('nested imported Action spec owners supply generated DTO schemas', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-nested-imported-action-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(resolve(actions, 'specs'), { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { widgets: ['widgets.catalog.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `
    import { WIDGET_ACTION_SPECS } from './specs/widgets.js';
    export const ACTION_SPECS = [...WIDGET_ACTION_SPECS];
  `);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { WIDGET_CATALOG_ACTION_SPECS } from './widgetCatalog.js';
    export const WIDGET_ACTION_SPECS = [...WIDGET_CATALOG_ACTION_SPECS] as const;
  `);
  writeFileSync(resolve(actions, 'specs/widgetCatalog.ts'), `
    import { z } from 'zod';
    export const WIDGET_CATALOG_ACTION_SPECS = [{
      id: 'widgets.catalog.list',
      inputSchema: z.object({ query: z.string().optional() }).strict(),
      outputSchema: z.object({ count: z.number() }).strict(),
    }] as const;
  `);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const dto = [...derived.outputs.values()].join('\n');
  assert.match(dto, /query\?: string/u);
  assert.match(dto, /count: number/u);
  // The owner can also be a function that makes its rows when they are first needed.
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { widgetCatalogActionSpecsV1 } from './widgetCatalog.js';
    export const WIDGET_ACTION_SPECS = widgetCatalogActionSpecsV1();
  `);
  writeFileSync(resolve(actions, 'specs/widgetCatalog.ts'), `
    import { z } from 'zod';
    const row = <T,>(spec: T): object => spec as object;
    export function widgetCatalogActionSpecsV1() {
      return [{ ...row({
        id: 'widgets.catalog.list',
        inputSchema: z.object({ query: z.string().optional() }).strict(),
        outputSchema: z.object({ count: z.number() }).strict(),
      }) }] as const;
    }
  `);
  const made = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const madeDto = [...made.outputs.values()].join('\n');
  assert.match(madeDto, /query\?: string/u);
  assert.match(madeDto, /count: number/u);
});

test('tuple-mapped imported Action spec owners supply generated DTO schemas', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-tuple-mapped-action-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(resolve(actions, 'specs'), { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), "export const ACTION_ID_FAMILIES_V1 = { widgets: ['widgets.catalog.list'] } as const;");
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `
    import { WIDGET_ACTION_SPECS } from './specs/widgets.js';
    export const ACTION_SPECS = [...WIDGET_ACTION_SPECS];
  `);
  writeFileSync(resolve(actions, 'specs/widgets.ts'), `
    import { z } from 'zod';
    const INPUTS = { 'widgets.catalog.list': z.object({ query: z.string().optional() }).strict() } as const;
    const OUTPUTS = { 'widgets.catalog.list': z.object({ count: z.number() }).strict() } as const;
    const specs = [['widgets.catalog.list', 'List widgets']] as const;
    export const WIDGET_ACTION_SPECS = specs.map(([id, title]) => ({
      id, title, inputSchema: INPUTS[id], outputSchema: OUTPUTS[id],
    }));
  `);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['widgets'] });
  const dto = [...derived.outputs.values()].join('\n');
  assert.match(dto, /query\?: string/u);
  assert.match(dto, /count: number/u);
});

test('deferred canonical Team credential maps supply concrete input and result DTOs', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['teams'] });
  const dto = derived.outputs.get(resolve('packages/protocol/src/teams/teamsActionDtos.ts'));
  assert.equal(typeof dto, 'string');
  const source = ts.createSourceFile('dto.ts', dto, ts.ScriptTarget.ES2022, true);
  const actionRow = alias => {
    const declaration = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === alias);
    assert.ok(declaration && ts.isTypeLiteralNode(declaration.type));
    const row = declaration.type.members.find(member => member.name.text === 'teams.credentials.list');
    assert.ok(row && ts.isTypeLiteralNode(row.type));
    return row.type;
  };
  const input = actionRow('TeamsActionInputById');
  assert.equal(input.members.find(member => member.name.text === 'teamId').type.kind, ts.SyntaxKind.StringKeyword);
  assert.ok(input.members.find(member => member.name.text === 'limit').questionToken);
  const output = actionRow('TeamsActionResultById');
  const resources = output.members.find(member => member.name.text === 'resources');
  assert.ok(resources && ts.isArrayTypeNode(resources.type));
  assert.notEqual(resources.type.elementType.kind, ts.SyntaxKind.UnknownKeyword);
  assert.notEqual(output.members.find(member => member.name.text === 'viewer').type.kind, ts.SyntaxKind.UnknownKeyword);
  const cursor = output.members.find(member => member.name.text === 'nextCursor');
  assert.ok(ts.isUnionTypeNode(cursor.type));
  assert.ok(cursor.type.types.some(type => type.kind === ts.SyntaxKind.StringKeyword));
  assert.ok(cursor.type.types.some(type => ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword));
});

for (const dialect of ['zod', 'zod/mini']) test(`composer effect support derives the ${dialect} schema output instead of its authored alias`, t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-composer-effect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve(root, 'packages/protocol/src/plugins/contributions/ui');
  mkdirSync(source, { recursive: true });
  writeFileSync(resolve(source, 'v2.ts'), `import { z } from '${dialect}';
    export const PluginDeclarativeComposerApplyEffectV1Schema = z.strictObject({
      kind: z.literal('composerApply'), text: z.string(), cursor: ${dialect === 'zod/mini' ? 'z._default(z.number(), 0)' : 'z.number().default(0)'}
    });
    export type PluginDeclarativeComposerApplyEffectV1 = { authoredAliasOnly: true };`);
  const result = deriveActionDtoBindings({ repoRoot: root, bindings: [
    ['plugins/contributions/ui/v2.ts', 'PluginDeclarativeComposerApplyEffectV1'],
  ] });
  const declaration = result.declarations.find(([name]) => name === 'PluginDeclarativeComposerApplyEffectV1')?.[1];
  assert.ok(declaration);
  assert.match(declaration, /kind: ["']composerApply["']/u);
  assert.match(declaration, /text: string/u);
  assert.match(declaration, /cursor: number/u, 'output owns the defaulted required cursor, not optional input');
  assert.doesNotMatch(declaration, /authoredAliasOnly|zod|Zod|_zod/u);
});

test('public support roots preserve canonical mutable projections and recursive readonly interfaces', t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-support-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = deriveActionDtoBindings({ repoRoot: process.cwd(), bindings: [
    ...['PluginAgentExternalSessionLinkDataArray', 'PluginAgentExternalSessionLinkDataObject', 'PluginAgentExternalSessionLinkDataValue']
      .map(name => ['plugins/contributions/agentExternalSessions.ts', name]),
    ['plugins/contributions/publicTypes.ts', 'PluginContributionReferenceV2', 'PluginContributionReference'],
    ['plugins/ui/semanticCommands.ts', 'PluginUiSemanticOpenSurfaceCommandV1'],
    ...['EntityDragItemV1', 'EntityDragScopeV1', 'EntityDragKindV1', 'EntityDropAdmissionV1', 'EntityDropEffectV1', 'EntityDropPreviewV1', 'EntityDropReasonV1', 'EntityDropOutcomeV1']
      .map(name => ['plugins/ui/entityDragDrop.ts', name]),
    ...['PluginUiReadEntityDragItemRequestV1', 'PluginUiUpdateEntityDragDropRequestV1', 'PluginUiUpdateEntityDragDropResultV1', 'PluginUiWatchEntityDragDropRequestV1', 'PluginUiEntityDragDropStateV1', 'PluginUiEntityDropDestinationV1']
      .map(name => ['plugins/ui/entityDragDropHost.ts', name]),
    ...['PluginUiWidgetAreaRequestV1', 'PluginUiWidgetAreaResultV1', 'PluginUiWidgetAreaOperationV1']
      .map(name => ['plugins/ui/widgetArea.ts', name]),
  ] });
  writeFileSync(resolve(root, 'dto.ts'), `import type { JsonValue } from '${resolve('packages/protocol/src/json/strictJsonValue.js')}';\n`
    + `import type { PluginUiJsonValueV1 } from '${resolve('packages/protocol/src/plugins/contributions/ui/json.js')}';\n`
    + `import type { PluginJsonValueV2, PluginJsonSchemaV2 as PluginJsonSchema } from '${resolve('packages/protocol/src/plugins/contributions/jsonSchema.js')}';\n`
    + `import type { PluginInvocableActionId } from '${resolve('packages/plugin-sdk/src/actions/actionTypeMap.generated.js')}';\n`
    + result.declarations.map(([, text]) => text).join('\n'));
  writeFileSync(resolve(root, 'consumer.ts'), `
    import type * as Dto from './dto.js';
    import type * as Canonical from '${resolve('packages/protocol/src/plugins/contributions/agentExternalSessions.js')}';
    import type { PluginContributionReferenceV2 } from '${resolve('packages/protocol/src/plugins/contributions/publicTypes.js')}';
    import type { PluginUiSemanticOpenSurfaceCommandV1 } from '${resolve('packages/protocol/src/plugins/ui/semanticCommands.js')}';
    import type * as Drag from '${resolve('packages/protocol/src/plugins/ui/entityDragDrop.js')}';
    import type * as HostedDrag from '${resolve('packages/protocol/src/plugins/ui/entityDragDropHost.js')}';
    import type * as WidgetArea from '${resolve('packages/protocol/src/plugins/ui/widgetArea.js')}';
    import { expectTypeOf } from 'vitest';
    type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
    type Assert<T extends true> = T;
    // Neutral DTOs preserve the exact readonly/optional field grammar, not
    // the private mapped-type identity of the canonical schema projection.
    expectTypeOf<Dto.PluginContributionReference>().branded.toEqualTypeOf<PluginContributionReferenceV2>();
    type OptionalProjection = Assert<Equal<Dto.PluginUiSemanticOpenSurfaceCommandV1, PluginUiSemanticOpenSurfaceCommandV1>>;
    type ReadonlyProjection = Assert<Equal<Dto.PluginAgentExternalSessionLinkDataArray, Canonical.PluginAgentExternalSessionLinkDataArray>>;
    expectTypeOf<Dto.EntityDragItemV1>().branded.toEqualTypeOf<Drag.EntityDragItemV1>();
    expectTypeOf<Dto.EntityDragScopeV1>().branded.toEqualTypeOf<Drag.EntityDragScopeV1>();
    expectTypeOf<Dto.EntityDropAdmissionV1>().branded.toEqualTypeOf<Drag.EntityDropAdmissionV1>();
    type KindProjection = Assert<Equal<Dto.EntityDragKindV1, Drag.EntityDragKindV1>>;
    expectTypeOf<Dto.PluginUiUpdateEntityDragDropRequestV1>().branded.toEqualTypeOf<HostedDrag.PluginUiUpdateEntityDragDropRequestV1>();
    expectTypeOf<Dto.PluginUiEntityDragDropStateV1>().branded.toEqualTypeOf<HostedDrag.PluginUiEntityDragDropStateV1>();
    expectTypeOf<Dto.PluginUiWidgetAreaRequestV1>().branded.toEqualTypeOf<WidgetArea.PluginUiWidgetAreaRequestV1>();
    expectTypeOf<Dto.PluginUiWidgetAreaResultV1>().branded.toEqualTypeOf<WidgetArea.PluginUiWidgetAreaResultV1>();
    declare const canonical: Canonical.PluginAgentExternalSessionLinkDataArray;
    declare const dto: Dto.PluginAgentExternalSessionLinkDataArray;
    const forward: Dto.PluginAgentExternalSessionLinkDataArray = canonical;
    const reverse: Canonical.PluginAgentExternalSessionLinkDataArray = dto;
    const authored: Dto.PluginAgentExternalSessionLinkDataObject = { nested: [{ answer: 42 }] as const };
    // @ts-expect-error recursive JSON does not admit a callable value
    const invalid: Dto.PluginAgentExternalSessionLinkDataValue = () => 42;
  `);
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const compile = spawnSync(invocation.command, [...invocation.argsPrefix, '--ignoreConfig', '--strict', '--skipLibCheck',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--types', 'node', '--noEmit',
    resolve('packages/protocol/src/auth/tr46.d.ts'), resolve(root, 'consumer.ts')],
  { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stdout + compile.stderr
    + (result.declarations.find(([name]) => name === 'PluginContributionReference')?.[1] ?? ''));
});

test('public support roots preserve requested re-export aliases and explicit projection names', t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-action-alias-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = deriveActionDtoBindings({ repoRoot: process.cwd(), bindings: [
    ['actions/actionInputHintsRuntime.ts', 'ActionInputFieldHint'],
    ['actions/actionInputHintsRuntime.ts', 'ActionInputHints'],
    ['actions/actionInputHintsRuntime.ts', 'ActionInputOption', 'ProjectedOption'],
  ] });
  for (const name of ['ActionInputFieldHint', 'ActionInputHints', 'ProjectedOption']) {
    assert.ok(result.declarations.some(([candidate]) => candidate === name), `missing exported DTO ${name}`);
  }
  writeFileSync(resolve(root, 'dto.ts'), `import type { JsonValue } from '${resolve('packages/protocol/src/json/strictJsonValue.js')}';\n`
    + result.declarations.map(([, text]) => text).join('\n'));
  writeFileSync(resolve(root, 'consumer.ts'), `
    import type * as Dto from './dto.js';
    import type * as Canonical from '${resolve('packages/protocol/src/actions/actionInputHintsRuntime.js')}';
    declare const field: Canonical.ActionInputFieldHint;
    declare const hints: Dto.ActionInputHints;
    declare const option: Dto.ProjectedOption;
    const forward: Dto.ActionInputFieldHint = field;
    const reverse: Canonical.ActionInputHints = hints;
    const projected: Canonical.ActionInputOption = option;
  `);
  const invocation = resolveTypeScriptCliInvocation({ repoRoot: process.cwd(), workspaceDir: process.cwd() });
  const compile = spawnSync(invocation.command, [...invocation.argsPrefix, '--ignoreConfig', '--strict', '--skipLibCheck',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--types', 'node', '--noEmit', resolve(root, 'consumer.ts')],
  { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stdout + compile.stderr);
});

test('code intelligence Action results expand family-local schema aliases before support projection', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['code_intelligence'] });
  const dto = [...derived.outputs.values()].join('\n');
  assert.doesNotMatch(dto, /ActionSchema\d+Value/u,
    'virtual row aliases cannot be resolved by the separate support compiler program');
  const source = ts.createSourceFile('code.ts', dto, ts.ScriptTarget.ES2022, true);
  const result = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'CodeIntelligenceActionResultById');
  for (const id of ['code.hover.get', 'code.definition.get', 'code.references.list', 'code.symbols.list', 'code.diagnostics.list']) {
    const row = result.type.members.find(member => member.name.text === id);
    assert.ok(row && ts.isUnionTypeNode(row.type), `${id} must retain its concrete result union`);
    assert.ok(row.type.types.some(arm => ts.isTypeLiteralNode(arm)
      && arm.members.some(member => member.name.text === 'status' && member.type.literal?.text === 'ok')));
  }
});

test('real messaging Action DTOs preserve concrete identity string input contracts', async () => {
  const derived = await deriveActionDtoSchemas({ repoRoot: process.cwd(), onlyFamilies: ['messaging'] });
  const dto = derived.outputs.get(resolve('packages/protocol/src/actions/messagingActionDtos.ts'));
  assert.ok(dto, 'the real messaging owner must publish its Action DTO');
  const source = ts.createSourceFile('messaging.ts', dto, ts.ScriptTarget.ES2022, true);
  const alias = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'MessagingActionInputById');
  const input = alias.type.members.find(member => member.name.text === 'session.message.send').type;
  assert.ok(ts.isUnionTypeNode(input));
  for (const arm of input.types) {
    const identity = arm.members.find(member => member.name.text === 'idempotencyKey');
    assert.equal(identity?.type.kind, ts.SyntaxKind.StringKeyword, 'each real Session input arm retains its string idempotency contract');
  }
});

test('CanonicalActionSchemaDefinition with typeof id resolves its exact Action id and never hijacks unrelated keys', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-typeof-id-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = {
    availability: ['availability.intent.read'],
    inventory: ['inventory.list'],
  } as const;`);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    const AVAILABILITY_READ_ID = 'availability.intent.read' as const;
    const AvailabilityInput = z.strictObject({ availabilityOnly: z.string() });
    const AvailabilityOutput = z.strictObject({ availabilityMarker: z.boolean() });
    const InventoryInput = z.strictObject({ inventoryQuery: z.string() });
    const InventoryOutput = z.strictObject({ inventoryCount: z.number() });
    type CanonicalActionSchemaDefinition<TId, TIn, TOut> = { readonly id: TId; readonly inputSchema: TIn; readonly outputSchema: TOut };
    export type CanonicalActionSpecDefinition =
      | CanonicalActionSchemaDefinition<typeof AVAILABILITY_READ_ID, typeof AvailabilityInput, typeof AvailabilityOutput>;
    export const ACTION_SPECS = [
      { id: 'inventory.list', inputSchema: InventoryInput, outputSchema: InventoryOutput },
    ] as const;`);
  const derived = await deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['availability', 'inventory'] });
  const availabilityDto = derived.outputs.get(resolve(actions, 'availabilityActionDtos.ts'));
  const inventoryDto = derived.outputs.get(resolve(actions, 'inventoryActionDtos.ts'));
  assert.ok(availabilityDto, 'typeof id Action must derive its own DTO');
  assert.ok(inventoryDto, 'unrelated Action family must derive its own DTO');
  assert.match(availabilityDto, /availabilityOnly: string/u);
  assert.match(availabilityDto, /availabilityMarker: boolean/u);
  assert.match(inventoryDto, /inventoryQuery: string/u);
  assert.match(inventoryDto, /inventoryCount: number/u);
  assert.doesNotMatch(inventoryDto, /availabilityOnly|availabilityMarker/u,
    'typeof id CanonicalActionSchemaDefinition must never hijack unrelated Action keys');
});

test('CanonicalActionSchemaDefinition with unresolved non-literal id fails closed instead of wildcard-matching', async t => {
  const cache = resolve('packages/plugin-sdk/node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const root = mkdtempSync(resolve(cache, 'schema-unresolved-id-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const actions = resolve(root, 'packages/protocol/src/actions');
  mkdirSync(actions, { recursive: true });
  writeFileSync(resolve(actions, 'actionIds.ts'), `export const ACTION_ID_FAMILIES_V1 = {
    inventory: ['inventory.list'],
  } as const;`);
  writeFileSync(resolve(actions, 'pluginActionSurface.ts'), 'export const PLUGIN_SURFACE_EXCLUSION_REASONS = {} as const;');
  const writeSpecs = idTypeExpr => writeFileSync(resolve(actions, 'actionSpecs.ts'), `import { z } from 'zod/mini';
    const DYNAMIC_ID = ('dyn.' + 'id') as string;
    type UnresolvedAliasId = string;
    const HijackInput = z.strictObject({ hijacked: z.boolean() });
    const HijackOutput = z.strictObject({ hijackedResult: z.boolean() });
    const InventoryInput = z.strictObject({ inventoryQuery: z.string() });
    const InventoryOutput = z.strictObject({ inventoryCount: z.number() });
    type CanonicalActionSchemaDefinition<TId, TIn, TOut> = { readonly id: TId; readonly inputSchema: TIn; readonly outputSchema: TOut };
    export type CanonicalActionSpecDefinition =
      | CanonicalActionSchemaDefinition<${idTypeExpr}, typeof HijackInput, typeof HijackOutput>;
    export const ACTION_SPECS = [
      { id: 'inventory.list', inputSchema: InventoryInput, outputSchema: InventoryOutput },
    ] as const;`);
  writeSpecs('typeof DYNAMIC_ID');
  await assert.rejects(
    () => deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] }),
    /Unresolved|Unsupported/u,
    'unresolvable typeof id must fail closed instead of wildcard-matching unrelated keys',
  );
  writeSpecs('UnresolvedAliasId');
  await assert.rejects(
    () => deriveActionDtoSchemas({ repoRoot: root, onlyFamilies: ['inventory'] }),
    /Unresolved|Unsupported/u,
    'unresolved non-literal type reference id with non-indexed schemas must fail closed',
  );
});
