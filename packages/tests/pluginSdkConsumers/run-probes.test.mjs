import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import ts from 'typescript';

import { createApiSurfaceGenerationPlan } from '../../plugin-sdk/scripts/apiSurface.mjs';
import { pluginSdkPreparedScriptEnv } from '../../../scripts/workspaces/pluginSdkPreparedScriptEnv.mjs';
import { resolveTypeScriptCliInvocation } from '../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';
import * as probeHarness from './run-probes.mjs';

const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const { runCommand } = probeHarness;

function spawnResult({ status, signal, error }) {
  return {
    pid: 123,
    output: [null, '', ''],
    stdout: '',
    stderr: '',
    status,
    signal,
    ...(error ? { error } : {}),
  };
}

function readProbeSpecifiers(source) {
  const sourceFile = ts.createSourceFile(
    'packed-negative-probe.ts',
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const specifiers = new Set();
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.add(node.moduleSpecifier.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
      && node.name.text === 'removedSpecifiers'
      && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      for (const element of node.initializer.elements) {
        if (ts.isStringLiteral(element)) specifiers.add(element.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specifiers;
}

function createSyntheticInventory(authorSymbols = [['InventoryOnlyName', 'type']]) {
  return {
    schemaVersion: 1,
    entrypoints: [
      {
        specifier: '.',
        sourceModule: 'src/index.ts',
        visibility: 'author',
        realm: 'any',
        conditions: {
          types: './dist/index.d.ts',
          browser: './dist/index.browser.js',
          default: './dist/index.js',
        },
      },
    ],
    symbols: authorSymbols.map(([exportName, kind]) => ({
      specifier: '.',
      exportName,
      kind,
      sourceModule: 'src/contracts.ts',
      sourceExport: exportName,
      realm: 'any',
    })),
  };
}

async function writeSyntheticPackedSdk(
  fixtureRoot,
  contract,
  { authorDeclaration = 'export type InventoryOnlyName = string;\n' } = {},
) {
  await writeFile(join(fixtureRoot, 'package.json'), JSON.stringify({
    version: '0.0.0',
    private: true,
    type: 'module',
    exports: createApiSurfaceGenerationPlan(contract.inventory).packageExports,
  }));
  if (authorDeclaration !== null) {
    await mkdir(join(fixtureRoot, 'dist'), { recursive: true });
    await writeFile(join(fixtureRoot, 'dist/index.d.ts'), authorDeclaration);
  }
}

test('NodeNext consumer config fixes its source root for the repository TypeScript compiler', () => {
  assert.equal(
    typeof probeHarness.buildNodeNextTsconfig,
    'function',
    'packed NodeNext generation must expose its canonical tsconfig contract',
  );

  const config = probeHarness.buildNodeNextTsconfig();
  assert.equal(config.compilerOptions.rootDir, 'src');
  assert.deepEqual(config.compilerOptions.types, ['node']);
  assert.deepEqual(config.include, ['src/**/*.ts']);
});

test('installed NodeNext uses the scaffold source-checking policy', async () => {
  const scaffold = ts.createSourceFile(
    'scaffold.ts',
    await readFile(join(repoRoot, 'apps/cli/src/plugins/scaffold/scaffold.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const createConfig = scaffold.statements.find((node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'createTypeScriptConfig');
  const compilerOptions = [];
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(scaffold) === 'compilerOptions') {
      compilerOptions.push(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(createConfig);
  assert.equal(compilerOptions.length, 1);
  const policy = Object.fromEntries(compilerOptions[0].properties
    .filter((node) => ['strict', 'skipLibCheck'].includes(node.name.getText(scaffold)))
    .map((node) => [node.name.getText(scaffold), JSON.parse(node.initializer.getText(scaffold))]));

  const installed = probeHarness.buildNodeNextTsconfig().compilerOptions;
  assert.deepEqual({ strict: installed.strict, skipLibCheck: installed.skipLibCheck }, policy);
});

test('the installed surface rejects a missing declaration import hidden behind an exported object type', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-packed-declaration-import-'));
  const intact = join(root, 'intact');
  const broken = join(root, 'broken');
  const contract = { inventory: createSyntheticInventory() };
  try {
    await mkdir(intact);
    const declaration = [
      'import type { Payload } from "./payload.js";',
      'export type InventoryOnlyName = { result: Payload };',
      '',
    ].join('\n');
    await writeSyntheticPackedSdk(intact, contract, { authorDeclaration: declaration });
    await writeFile(join(intact, 'dist/payload.d.ts'), 'export type Payload = string;\n');
    await cp(intact, broken, { recursive: true });
    await writeFile(join(broken, 'dist/index.d.ts'), declaration.replace('./payload.js', './missing.js'));

    await assert.doesNotReject(probeHarness.classifyPackedNormalSurface(intact, contract));
    await assert.rejects(
      probeHarness.classifyPackedNormalSurface(broken, contract),
      /Unresolved installed declaration import.*missing\.js/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the generated installed probe rejects a public any type under scaffold options', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-packed-any-export-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installed = join(root, 'node_modules/@happier-dev/plugin-sdk');
  const contract = { inventory: createSyntheticInventory() };
  const consumer = join(root, 'src/index.ts');
  await mkdir(installed, { recursive: true });
  await mkdir(dirname(consumer), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  await writeSyntheticPackedSdk(installed, contract, {
    authorDeclaration: 'export type InventoryOnlyName = string;',
  });
  const surface = await probeHarness.classifyPackedNormalSurface(installed, contract);
  await writeFile(consumer, probeHarness.renderNormalSurfaceProbeSource(surface));

  const config = probeHarness.buildNodeNextTsconfig();
  const options = ts.convertCompilerOptionsFromJson({ ...config.compilerOptions, types: [] }, root).options;
  const diagnostics = () => ts.getPreEmitDiagnostics(ts.createProgram([consumer], options));
  assert.deepEqual(diagnostics(), []);
  await writeFile(join(installed, 'dist/index.d.ts'), 'export type InventoryOnlyName = any;');
  const errors = diagnostics();
  assert.equal(errors.length, 1);
  assert.match(ts.flattenDiagnosticMessageText(errors[0].messageText, '\n'), /Type 'false' does not satisfy the constraint 'true'/u);
});

test('normal-surface source generation compiles types, resolves values, and behavior-consumes representative values', () => {
  assert.equal(
    typeof probeHarness.renderNormalSurfaceProbeSource,
    'function',
    'the packed consumer must generate its source from the canonical SDK inventory',
  );

  const source = probeHarness.renderNormalSurfaceProbeSource({
    '.': [
      {
        name: 'ConstrainedGenericType',
        runtime: false,
        typeArguments: ['"a" | "b"'],
      },
      {
        name: 'GenericType',
        runtime: false,
        typeArguments: ['unknown'],
      },
      {
        name: 'OpaqueDescriptor',
        runtime: false,
        opaqueReason: 'The public contract intentionally leaves this descriptor opaque.',
      },
      { name: 'RootTypeOnly', runtime: false },
      { name: 'PluginError', runtime: true },
      { name: 'definePlugin', runtime: true },
    ],
    './actions': [
      { name: 'getActionSpec', runtime: true },
    ],
    './protocol': [
      { name: 'defineProtocolObject', runtime: true },
    ],
    './secrets': [
      { name: 'SecretStringV1Schema', runtime: true },
    ],
    './sessions/external': [
      { name: 'ExternalSessionAgentIdSchema', runtime: true },
    ],
    './ui/client': [
      { name: 'UiClientTypeOnly', runtime: false },
      { name: 'createPluginUiHostApiClient', runtime: true },
    ],
    './runtime': [
      {
        name: 'PluginConnectedAccountAuthenticationModeRuntime',
        runtime: false,
      },
    ],
    './testing': [
      { name: 'createPluginTestkit', runtime: true },
    ],
  });

  assert.match(
    source,
    /import type \{[^}]*RootTypeOnly[^}]*\} from "@happier-dev\/plugin-sdk";/u,
  );
  assert.match(
    source,
    /import \* as runtime0 from "@happier-dev\/plugin-sdk";/u,
  );
  assert.match(
    source,
    /import type \{ UiClientTypeOnly \} from "@happier-dev\/plugin-sdk\/ui\/client";/u,
  );
  assert.match(
    source,
    /__IsConcrete<RootTypeOnly>/u,
  );
  assert.match(
    source,
    /__IsConcrete<ConstrainedGenericType<"a" \| "b">>/u,
  );
  assert.match(
    source,
    /__IsConcrete<GenericType<unknown>>/u,
  );
  assert.match(
    source,
    /__IsUnknown<OpaqueDescriptor>/u,
    'intentionally opaque public descriptors must remain exactly unknown instead of weakening all type checks',
  );
  assert.doesNotMatch(
    source,
    /__IsConcrete<OpaqueDescriptor>/u,
  );
  assert.match(
    source,
    /satisfies PluginConnectedAccountAuthenticationModeRuntime/u,
    'the packed consumer must separately author a reusable Connected Account authentication mode',
  );
  assert.match(
    source,
    /__IsConcrete<typeof runtime0\.PluginError>/u,
  );
  assert.match(
    source,
    /new runtime0\.PluginError/u,
  );
  assert.match(
    source,
    /runtime0\.definePlugin\(\{/u,
    'the packed external consumer must invoke the final root definePlugin export',
  );
  assert.match(
    source,
    /__definedPlugin\d+\.manifest\.displayName !== "com\.example\.packed-consumer"/u,
    'the packed external consumer must exercise canonical manifest projection',
  );
  assert.match(
    source,
    /typeof __definedPlugin\d+\.activate !== "function"/u,
    'the packed external consumer must exercise the named activation ABI',
  );
  assert.match(
    source,
    /\.defineProtocolObject\(\{\}, \{ policy: "closed" \}\)/u,
    'the packed external consumer must compose an executable protocol schema',
  );
  assert.match(
    source,
    /\.getActionSpec\("session\.open"\)/u,
    'the packed external consumer must exercise the canonical ActionSpec lookup',
  );
  assert.match(
    source,
    /\.SecretStringV1Schema\.parse\(\{/u,
    'the packed external consumer must exercise the public secret schema',
  );
  assert.match(
    source,
    /\.ExternalSessionAgentIdSchema\.safeParse\(" packed-consumer-agent "\)/u,
    'the packed external consumer must exercise exact External Session Agent-id validation',
  );
  assert.match(
    source,
    /ui_host_bootstrap_missing/u,
  );
  assert.match(
    source,
    /createPluginTestkit\(/u,
    'the packed external consumer must exercise the public testkit constructor',
  );
  assert.doesNotMatch(
    source,
    /engines:\s*\{\s*happier:/u,
    'the packed external consumer must not synthesize engines.happier from toolchain metadata',
  );
  assert.doesNotMatch(
    source,
    /runtime0\.RootTypeOnly/u,
    'type-only declarations must not be required at runtime',
  );
  assert.match(source, /normal-surface:contract-ok/u);
  assert.doesNotMatch(source, /normal-surface:4:2/u);
  const genericSource = probeHarness.renderNormalSurfaceProbeSource({
    '.': [{ name: 'InventoryClassifiedRuntimeValue', runtime: true }],
  });
  assert.match(
    genericSource,
    /runtime0\.InventoryClassifiedRuntimeValue === undefined/u,
    'inventory-classified runtime values without bespoke behavior still require packed resolution',
  );

  assert.equal(
    typeof probeHarness.renderRuntimeBehaviorConsumer,
    'function',
    'the generated generic resolution guard must be directly testable',
  );
  const executeGenericResolutionGuard = new Function(
    'runtimeValue',
    probeHarness.renderRuntimeBehaviorConsumer(
      '@happier-dev/plugin-sdk:InventoryClassifiedRuntimeValue',
      'runtimeValue',
      0,
    ).join('\n'),
  );
  assert.doesNotThrow(() => executeGenericResolutionGuard(() => 'resolved'));
  assert.throws(
    () => executeGenericResolutionGuard(undefined),
    /Packed runtime export failed to resolve: @happier-dev\/plugin-sdk:InventoryClassifiedRuntimeValue/u,
  );
});

test('Re.Pack singleton probe checks excluded compiler runtime without widening the SDK record', () => {
  const source = probeHarness.renderNormalSurfaceProbeSource({
    './ui/build': [{
      name: 'createReactNativeRepackSharedModules',
      runtime: true,
    }],
  });

  assert.match(
    source,
    /\(__repackShared0 as Readonly<Record<string, unknown>>\)\["react\/compiler-runtime"\] !== undefined/u,
  );
  assert.doesNotMatch(
    source,
    /__repackShared0\["react\/compiler-runtime"\] !== undefined/u,
  );
});

test('canonical SDK inventory is the packed probe package-graph input', async () => {
  assert.equal(typeof probeHarness.readCanonicalAuthorSurfaceInventory, 'function');
  const contract = await probeHarness.readCanonicalAuthorSurfaceInventory();

  for (const entrypoint of contract.inventory.entrypoints) {
    if (entrypoint.visibility !== 'author') continue;
    assert.ok(
      contract.inventory.symbols.some((symbol) => symbol.specifier === entrypoint.specifier),
      `author path ${entrypoint.specifier} must name its retained public contracts`,
    );
  }
});

test('canonical SDK inventory reader preserves author fixture rows', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-contract-'));
  const fixturePath = join(fixtureRoot, 'api-surface.json');
  try {
    const expectedInventory = createSyntheticInventory();
    await writeFile(fixturePath, JSON.stringify(expectedInventory));
    const contract = await probeHarness.readCanonicalAuthorSurfaceInventory(fixturePath);
    assert.deepEqual(
      contract.inventory,
      expectedInventory,
    );
    assert.deepEqual(Object.keys(contract), ['inventory']);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('packed consumers read the package graph only from the canonical SDK inventory generator', async () => {
  const source = await readFile(new URL('./run-probes.mjs', import.meta.url), 'utf8');

  assert.match(
    source,
    /readCurrentApiSurfaceInventory/u,
    'the packed probe must consume the generated SDK inventory',
  );
  assert.doesNotMatch(
    source,
    /normalSurfaceContract\.ts/u,
    'the packed probe cannot consume a parallel source registry',
  );
});

test('packed negative consumer keeps the V1 context fixture harness off the normal testing path', () => {
  assert.equal(typeof probeHarness.renderNegativeTypeProbeSource, 'function');
  const source = probeHarness.renderNegativeTypeProbeSource();

  for (const name of [
    'createPluginContextV1Fixture',
    'PluginContextFixtureLogV1',
    'PluginContextFixtureOptionsV1',
    'PluginContextFixtureRecordsV1',
    'PluginContextFixtureServicesV1',
    'PluginContextFixtureV1',
  ]) {
    assert.match(
      source,
      new RegExp(`import type \\{ ${name} \\} from "@happier-dev/plugin-sdk/testing";`, 'u'),
    );
  }
});

test('packed negative consumer makes retired legacy runtime entrypoints explicit path tombstones', () => {
  assert.equal(typeof probeHarness.renderNegativeTypeProbeSource, 'function');
  const source = probeHarness.renderNegativeTypeProbeSource();

  for (const entrypoint of ['runtime', 'agent-runtime']) {
    assert.ok(
      source.includes(
        `from "@happier-dev/plugin-sdk/${entrypoint}";`,
      ),
      `${entrypoint} must remain an explicit packed path tombstone`,
    );
  }
});

test('packed negative consumer rejects retired symbols through their real retained entrypoints', () => {
  assert.equal(typeof probeHarness.renderNegativeTypeProbeSource, 'function');
  const source = probeHarness.renderNegativeTypeProbeSource();

  for (const [entrypoint, name] of [
    ['', 'PluginActivationApi'],
    ['agents/runtime', 'RuntimeCoreV1'],
    ['agents/runtime', 'AcpSessionRuntimeV1'],
    ['agents/runtime', 'AgentRuntimeV1'],
    ['agents/runtime', 'AgentSessionAuthService'],
    ['sessions/external', 'PluginExternalSessionCandidate'],
    ['sessions/external', 'PluginExternalSessionRef'],
    ['sessions/external', 'PluginExternalSessionsService'],
    ['sessions/external', 'PluginExternalTranscriptFollowEvent'],
    ['sessions/external', 'PluginExternalTranscriptFollowResult'],
    ['sessions/external', 'PluginExternalTranscriptItem'],
    ['sessions/external', 'PluginProjectsService'],
  ]) {
    assert.ok(
      source.includes(
        `import type { ${name} } from "@happier-dev/plugin-sdk${entrypoint ? `/${entrypoint}` : ''}";`,
      ),
      `${name} must remain an explicit packed negative import`,
    );
  }
});

test('packed negative consumer does not mislabel retained normal exports as retired', () => {
  assert.equal(typeof probeHarness.renderNegativeTypeProbeSource, 'function');
  const source = probeHarness.renderNegativeTypeProbeSource();

  for (const name of [
    'PluginLoopbackWebSocketClientSpec',
    'PluginLoopbackWebSocketHandshake',
    'PluginLoopbackWebSocketHeader',
    'PluginProtocolClientKind',
    'AgentAccountUsageService',
    'AgentConfigurationScalar',
    'AgentRuntimeRegistrationOptions',
    'AgentRuntimeSurfaces',
    'AgentSessionMcpTransport',
    'AgentTerminalLaunchRequest',
    'PluginUiArtifactPlatform',
    'PluginUiBuildConfig',
    'PluginUiBuildTarget',
  ]) {
    assert.equal(
      source.includes(`import type { ${name} }`),
      false,
      `${name} is retained through the current normal surface`,
    );
  }
});

test('packed negative consumers do not reject approved final author paths', () => {
  assert.equal(typeof probeHarness.renderNegativeRuntimeProbeSource, 'function');
  const typeSource = probeHarness.renderNegativeTypeProbeSource();
  const runtimeSource = probeHarness.renderNegativeRuntimeProbeSource();
  const typeSpecifiers = readProbeSpecifiers(typeSource);
  const runtimeSpecifiers = readProbeSpecifiers(runtimeSource);

  for (const subpath of [
    'agents',
    'events',
    'hooks',
    'mcp',
    'reviews',
    'scm',
    'sessions',
    'usage',
  ]) {
    const specifier = `@happier-dev/plugin-sdk/${subpath}`;
    assert.equal(typeSpecifiers.has(specifier), false, specifier);
    assert.equal(runtimeSpecifiers.has(specifier), false, specifier);
  }

  const retiredUsageSpecifier = '@happier-dev/plugin-sdk/experimental/usage';
  assert.ok(typeSpecifiers.has(retiredUsageSpecifier), retiredUsageSpecifier);
  assert.ok(runtimeSpecifiers.has(retiredUsageSpecifier), retiredUsageSpecifier);

  assert.equal(
    typeSpecifiers.has('@happier-dev/plugin-sdk/agents/runtime'),
    true,
    'the retained child entrypoint remains a valid negative-symbol probe source',
  );
  const injectedRetiredParent = `${typeSource}\nimport type { RemovedAgentsParent } from "@happier-dev/plugin-sdk/agents";\n`;
  assert.equal(
    readProbeSpecifiers(injectedRetiredParent).has('@happier-dev/plugin-sdk/agents'),
    true,
    'an exact retired parent import remains distinguishable from its retained child entrypoint',
  );

  for (const name of [
    'ReactNativeWebViteBuildPresetInput',
    'PluginTestkit',
    'PluginTestkitRegistration',
  ]) {
    assert.equal(
      typeSource.includes(`import type { ${name} }`),
      false,
      `${name} is an approved final author export`,
    );
  }
});

test('Vite consumer compiles against the retained UI render-surface contract', async () => {
  const source = await readFile(new URL('./run-probes.mjs', import.meta.url), 'utf8');
  assert.match(
    source,
    /import \{ defineBuildConfig \} from "@happier-dev\/plugin-sdk\/ui\/build";/u,
  );
  assert.match(
    source,
    /import type \{ RenderSurface \} from "@happier-dev\/plugin-sdk\/ui";/u,
  );
  assert.doesNotMatch(
    source,
    /import type \{ PluginUiSurfaceModule \} from "@happier-dev\/plugin-sdk\/ui";/u,
  );
  assert.doesNotMatch(source, /PluginUiRenderSurface/u);
  assert.doesNotMatch(source, /definePluginUiBuildConfig/u);
});

test('packed declaration classifier uses representative generic inputs and named opaque descriptors', () => {
  assert.deepEqual(
    [...probeHarness.PACKED_GENERIC_TYPE_ARGUMENTS],
    [
      ['.:PluginProtocolClientHandle', ["'jsonRpc'"]],
      ['.:PluginProtocolClientSpecByKind', ["'jsonRpc'"]],
      ['.:ReadonlyAuthorDeclaration', ['{ enabled: boolean }']],
      [
        '.:UiSurfaceAppPageDefinitionFor',
        [
          "Readonly<{ id: 'packed-app-page'; container: 'appPage'; target: { kind: 'app' } }>",
          'UiSurfaceRendererDefinition',
        ],
      ],
      [
        '.:UiSurfaceDetailedDefinitionFor',
        [
          "Readonly<{ id: 'packed-detail'; container: 'detailsPanel'; target: 'session' }>",
          'UiSurfaceRendererDefinition',
        ],
      ],
      ['./actions:WorkflowSelectionEdit', ["'set_default'", '{ agentId: string }', '{ workflowId: string }']],
      ['./contributions:PublicContributionProtocol', ['ContributionProtocol']],
      [
        './contributions:RequiredSurfaceRoles',
        ["Readonly<{ primary: ContributionSurfaceDefinition & Readonly<{ required: true }> }>"],
      ],
      [
        './protocol:ProtocolObjectProjection',
        ['Readonly<{ field: ProtocolComposableSchema<string, number> }>', "'input'"],
      ],
      ['./protocol:ProtocolSchemaInput', ['ProtocolComposableSchema<string, number>']],
      ['./protocol:ProtocolSchemaOutput', ['ProtocolComposableSchema<string, number>']],
    ],
    'generic declaration utilities need valid representative inputs; unknown fallback inputs do not prove closure',
  );
  assert.deepEqual(
    [...probeHarness.PACKED_OPAQUE_TYPE_EXPORTS],
    [
      [
        './browser:BrowserAvailabilityDescriptor',
        'Browser availability is intentionally opaque at the public SDK boundary.',
      ],
      [
        './manifest:PluginAvailabilityDescriptor',
        'Plugin availability is intentionally opaque at the public SDK boundary.',
      ],
    ],
    'only the two explicitly opaque availability descriptors may use unknown assertions',
  );
});

test('packed runtime consumers track the current manifest literal and Vite plugin tuple', () => {
  const testkitSource = probeHarness.renderRuntimeBehaviorConsumer(
    '@happier-dev/plugin-sdk/testing:createPluginTestkit',
    'createPluginTestkit',
    0,
  ).join('\n');
  assert.match(
    testkitSource,
    /runtime: \{ apiVersion: Number\(__publicToolchain0\.framework\.runtime\) as 1 \}/u,
    'the manifest API version must come from the generated public toolchain without widening its literal type',
  );
  assert.match(
    testkitSource,
    /PUBLIC_TOOLCHAIN_COMPATIBILITY_V1/u,
    'the probe must consume the generated public toolchain packet',
  );
  assert.doesNotMatch(testkitSource, /runtime: \{ apiVersion: 1 \}/u);
  assert.doesNotMatch(testkitSource, /framework\.runtime !== "1"/u);

  const viteSource = probeHarness.renderRuntimeBehaviorConsumer(
    '@happier-dev/plugin-sdk/ui/build:createReactNativeWebVitePlugins',
    'createReactNativeWebVitePlugins',
    0,
  ).join('\n');
  assert.match(viteSource, /__vitePlugins0\.length !== 2/u);
  assert.match(viteSource, /__vitePlugins0\[1\]\.name !== "happier-plugin-ui-package-instance"/u);
  assert.match(viteSource, /__vitePlugins0\[1\]\.enforce !== "post"/u);
  assert.doesNotMatch(viteSource, /__vitePlugins0\.length !== 1/u);
});

test('packed declaration classification distinguishes runtime values from type-only exports', async () => {
  assert.equal(typeof probeHarness.classifyPackedNormalSurface, 'function');
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-classifier-'));
  try {
    const expectedSymbols = [
      ['ConstrainedGenericType', 'type'],
      ['DefaultedGenericType', 'type'],
      ['GenericType', 'type'],
      ['PluginProtocolClientHandle', 'type'],
      ['PluginProtocolClientKind', 'type'],
      ['PluginProtocolClientSpecByKind', 'type'],
      ['RuntimeValue', 'value'],
      ['TypeOnly', 'type'],
      ['TypeOnlyDeclaredClass', 'type'],
    ];
    const inventoryPath = join(fixtureRoot, 'api-surface.json');
    await writeFile(inventoryPath, JSON.stringify(createSyntheticInventory(expectedSymbols)));
    const contract = await probeHarness.readCanonicalAuthorSurfaceInventory(inventoryPath);
    await writeSyntheticPackedSdk(fixtureRoot, contract, {
      authorDeclaration: [
        'export type ConstrainedGenericType<K extends "a" | "b"> = Readonly<{ kind: K }>;',
        'export type DefaultedGenericType<T extends { readonly value: string } = { readonly value: string }> = Readonly<{ value: T }>;',
        'export type GenericType<T> = Readonly<{ value: T }>;',
        "export type PluginProtocolClientKind = 'jsonRpc' | 'jsonStream';",
        'export type PluginProtocolClientSpecByKind<K extends PluginProtocolClientKind> = Readonly<{ kind: K }>;',
        'export interface PluginProtocolClientHandle<K extends PluginProtocolClientKind = PluginProtocolClientKind> {',
        '  readonly kind: K;',
        '}',
        'export type TypeOnly = Readonly<{ value: string }>;',
        "export type { TypeOnlyDeclaredClass } from './opaque.js';",
        'export declare const RuntimeValue: Readonly<{ value: string }>;',
        '',
      ].join('\n'),
    });
    await writeFile(
      join(fixtureRoot, 'dist', 'opaque.d.ts'),
      [
        'export declare abstract class TypeOnlyDeclaredClass<T = string> {',
        '  protected readonly opaque: T;',
        '}',
        '',
      ].join('\n'),
    );
    await writeFile(join(fixtureRoot, 'dist', 'opaque.js'), 'export {};\n');

    assert.deepEqual(
      await probeHarness.classifyPackedNormalSurface(fixtureRoot, contract),
      {
        '.': [
          {
            name: 'ConstrainedGenericType',
            runtime: false,
            typeArguments: ['"a" | "b"'],
          },
          {
            name: 'DefaultedGenericType',
            runtime: false,
          },
          {
            name: 'GenericType',
            runtime: false,
            typeArguments: ['unknown'],
          },
          {
            name: 'PluginProtocolClientHandle',
            runtime: false,
            typeArguments: ["'jsonRpc'"],
          },
          {
            name: 'PluginProtocolClientKind',
            runtime: false,
          },
          {
            name: 'PluginProtocolClientSpecByKind',
            runtime: false,
            typeArguments: ["'jsonRpc'"],
          },
          { name: 'RuntimeValue', runtime: true },
          { name: 'TypeOnly', runtime: false },
          { name: 'TypeOnlyDeclaredClass', runtime: false },
        ],
      },
    );
    await writeFile(join(fixtureRoot, 'dist/index.d.ts'), 'export type MissingExport = string;\n');
    await assert.rejects(
      probeHarness.classifyPackedNormalSurface(fixtureRoot, contract),
      /Packed normal surface mismatch for \.: missing ConstrainedGenericType/u,
    );
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('packed declaration classification requires the author declaration', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-author-declaration-'));
  const inventoryPath = join(fixtureRoot, 'api-surface.json');
  try {
    await writeFile(inventoryPath, JSON.stringify(createSyntheticInventory()));
    const contract = await probeHarness.readCanonicalAuthorSurfaceInventory(inventoryPath);
    await writeSyntheticPackedSdk(fixtureRoot, contract, { authorDeclaration: null });
    await assert.rejects(
      probeHarness.classifyPackedNormalSurface(fixtureRoot, contract),
      /Packed SDK declaration is missing for \./u,
    );
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('packed declaration classification rejects wrong author symbol kind', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-author-kind-'));
  const inventoryPath = join(fixtureRoot, 'api-surface.json');
  try {
    await writeFile(inventoryPath, JSON.stringify(createSyntheticInventory()));
    const contract = await probeHarness.readCanonicalAuthorSurfaceInventory(inventoryPath);
    await writeSyntheticPackedSdk(fixtureRoot, contract, {
      authorDeclaration: 'export declare const InventoryOnlyName: string;\n',
    });
    await assert.rejects(
      probeHarness.classifyPackedNormalSurface(fixtureRoot, contract),
      /Packed SDK export kind mismatch for \.:InventoryOnlyName: expected type, received value/u,
    );
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('packed package graph rejects extra entrypoints and wrong conditions before author probes', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-package-graph-'));
  const inventoryPath = join(fixtureRoot, 'api-surface.json');
  try {
    await writeFile(inventoryPath, JSON.stringify(createSyntheticInventory()));
    const contract = await probeHarness.readCanonicalAuthorSurfaceInventory(inventoryPath);
    const { packageExports: canonicalExports } = createApiSurfaceGenerationPlan(contract.inventory);

    await writeFile(join(fixtureRoot, 'package.json'), JSON.stringify({
      type: 'module',
      exports: {
        ...canonicalExports,
        './unexpected': {
          types: './dist/unexpected.d.ts',
          default: './dist/unexpected.js',
        },
      },
    }));
    await assert.rejects(
      probeHarness.classifyPackedNormalSurface(fixtureRoot, contract),
      /Packed SDK package export graph mismatch/u,
    );

    await writeFile(join(fixtureRoot, 'package.json'), JSON.stringify({
      type: 'module',
      exports: {
        ...canonicalExports,
        '.': {
          ...canonicalExports['.'],
          browser: {
            ...canonicalExports['.'].browser,
            default: './dist/wrong-index.js',
          },
        },
      },
    }));
    await assert.rejects(
      probeHarness.classifyPackedNormalSurface(fixtureRoot, contract),
      /Packed SDK package export graph mismatch/u,
    );
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('NodeNext source is generated by a classifier that exits before the compiler can start', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-detached-classifier-'));
  const inventoryPath = join(fixtureRoot, 'api-surface.json');
  const sourcePath = join(fixtureRoot, 'index.ts');
  try {
    await writeFile(inventoryPath, JSON.stringify(createSyntheticInventory()));
    const contract = await probeHarness.readCanonicalAuthorSurfaceInventory(inventoryPath);
    await writeSyntheticPackedSdk(fixtureRoot, contract);

    const result = spawnSync(process.execPath, [
      join(repoRoot, 'packages/tests/pluginSdkConsumers/writeNodeNextSurfaceProbe.mjs'),
      fixtureRoot,
      sourcePath,
      inventoryPath,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const source = await readFile(sourcePath, 'utf8');
    assert.match(source, /await import\("\.\/surface-0\.js"\)/u);
    assert.match(await readFile(join(fixtureRoot, 'surface-0.ts'), 'utf8'), /InventoryOnlyName/u);
    assert.match(source, /normal-surface:contract-ok/u);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('the NodeNext probe handles re-exports and generic constraints across public entrypoints', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-sdk-probe-entrypoints-'));
  const sdkRoot = join(fixtureRoot, 'node_modules/@happier-dev/plugin-sdk');
  const inventoryPath = join(fixtureRoot, 'api-surface.json');
  const sourcePath = join(fixtureRoot, 'src/index.ts');
  try {
    const inventory = createSyntheticInventory([['DeploymentTargetCreateInputV1', 'type'], ['JsonValue', 'type']]);
    inventory.entrypoints.push({
      ...inventory.entrypoints[0],
      specifier: './deployment-targets',
      sourceModule: 'src/other.ts',
      conditions: { types: './dist/other.d.ts', default: './dist/other.js' },
    });
    inventory.symbols.push(
      { ...inventory.symbols[0], specifier: './deployment-targets' },
      { ...inventory.symbols[0], specifier: './deployment-targets', exportName: 'TargetWithConfig' },
    );
    await mkdir(sdkRoot, { recursive: true });
    await mkdir(dirname(sourcePath), { recursive: true });
    await writeFile(inventoryPath, JSON.stringify(inventory));
    await writeSyntheticPackedSdk(sdkRoot, { inventory }, {
      authorDeclaration: 'export type DeploymentTargetCreateInputV1 = string;\nexport interface JsonValue { value: string }\n',
    });
    await writeFile(join(sdkRoot, 'dist/other.d.ts'), [
      'import type { JsonValue } from "./index.js";',
      'export type { DeploymentTargetCreateInputV1 } from "./index.js";',
      'export type TargetWithConfig<T extends JsonValue> = { config: T };',
    ].join('\n'));
    await writeFile(join(fixtureRoot, 'package.json'), JSON.stringify({ type: 'module' }));
    const tsconfig = probeHarness.buildNodeNextTsconfig();
    tsconfig.compilerOptions.types = [];
    await writeFile(join(fixtureRoot, 'tsconfig.json'), JSON.stringify(tsconfig));

    const result = spawnSync(process.execPath, [
      join(repoRoot, 'packages/tests/pluginSdkConsumers/writeNodeNextSurfaceProbe.mjs'),
      sdkRoot,
      sourcePath,
      inventoryPath,
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    probeHarness.runNodeNextTypecheck(fixtureRoot);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('NodeNext compile uses the repository native TypeScript invocation in the consumer cwd', () => {
  assert.equal(
    typeof probeHarness.runNodeNextTypecheck,
    'function',
    'packed NodeNext compilation must expose its canonical compiler boundary',
  );

  const consumerDir = join(repoRoot, '.project', 'tmp', 'plugin-sdk-consumer-test');
  const canonicalInvocation = resolveTypeScriptCliInvocation({
    repoRoot,
    workspaceDir: consumerDir,
    processExecPath: process.execPath,
  });
  let observed;

  probeHarness.runNodeNextTypecheck(consumerDir, {
    spawnSyncImpl(command, args, options) {
      observed = { command, args, options };
      return spawnResult({ status: 0, signal: null });
    },
  });

  assert.equal(observed.command, canonicalInvocation.command);
  assert.deepEqual(observed.args, [
    ...canonicalInvocation.argsPrefix,
    '-p',
    'tsconfig.json',
  ]);
  assert.equal(observed.options.cwd, consumerDir);
  assert.equal(observed.options.timeout, undefined);
  assert.equal(observed.options.encoding, 'utf8');
  assert.equal(observed.options.env.CI, '1');
  assert.equal(observed.options.env.npm_config_ignore_scripts, 'false');

  const compilerEntrypoint = observed.args[0].replaceAll('\\', '/');
  assert.match(compilerEntrypoint, /\/node_modules\/@typescript\/native\//u);
  assert.doesNotMatch(compilerEntrypoint, /\/node_modules\/typescript\/(?:bin|lib)\/tsc/u);
});

test('the installed JS classifier alone receives the prepared Node heap', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'plugin-sdk-classifier-heap-'));
  try {
    const preloadPath = join(fixtureRoot, 'observe-heap.mjs');
    await writeFile(preloadPath, [
      'import childProcess from "node:child_process";',
      'import { syncBuiltinESMExports } from "node:module";',
      'childProcess.spawnSync = (_command, args, options) => {',
      '  const success = { status: 0, signal: null, stdout: "", stderr: "" };',
      '  if (args.includes("install")) {',
      '    console.log("install heap", options.env.NODE_OPTIONS ?? "");',
      '    return success;',
      '  }',
      '  if (args[0]?.endsWith("writeNodeNextSurfaceProbe.mjs")) {',
      '    console.log("classifier heap", options.env.NODE_OPTIONS ?? "");',
      '    return success;',
      '  }',
      '  if (args.includes("tsconfig.json")) {',
      '    console.log("compile heap", options.env.NODE_OPTIONS ?? "");',
      '    process.exit(0);',
      '  }',
      '  throw new Error("Unexpected child: " + args[0]);',
      '};',
      'syncBuiltinESMExports();',
    ].join('\n'));
    const result = spawnSync(process.execPath, [
      '--import', preloadPath,
      join(repoRoot, 'packages/tests/pluginSdkConsumers/run-probes.mjs'),
      '--consumer=nodenext',
      `--tarball=${join(fixtureRoot, 'candidate.tgz')}`,
    ], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
    assert.equal(result.status, 0, result.stderr);
    const preparedHeap = pluginSdkPreparedScriptEnv({}).NODE_OPTIONS;
    assert.deepEqual(result.stdout.trimEnd().split('\n').map((line) => line.trimEnd()), [
      'install heap',
      `classifier heap ${preparedHeap}`,
      'compile heap',
    ]);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('SDK packing survives admission beyond the former six-minute phase timeout', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'plugin-sdk-pack-admission-'));
  try {
    const preloadPath = join(fixtureRoot, 'admission.mjs');
    // Child process spawning is the OS boundary; virtual elapsed time avoids a six-minute test.
    await writeFile(preloadPath, [
      'import childProcess from "node:child_process";',
      'import { syncBuiltinESMExports } from "node:module";',
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'childProcess.spawnSync = (_command, args, options) => {',
      '  const admissionElapsedMs = 360_001;',
      '  if (options.timeout > 0 && options.timeout <= admissionElapsedMs) {',
      '    return { status: null, signal: "SIGTERM", error: Object.assign(new Error("admission interrupted"), { code: "ETIMEDOUT" }) };',
      '  }',
      '  const destinationIndex = args.indexOf("--pack-destination");',
      '  if (destinationIndex < 0) throw new Error("Expected the real npm-pack entry point");',
      '  writeFileSync(join(args[destinationIndex + 1], "sdk.tgz"), "packed");',
      '  console.log(`admission-complete:${admissionElapsedMs}`);',
      '  return { status: 0, signal: null, stdout: "sdk.tgz", stderr: "" };',
      '};',
      'syncBuiltinESMExports();',
    ].join('\n'));
    const result = spawnSync(process.execPath, [
      '--import', preloadPath,
      join(repoRoot, 'packages/tests/pluginSdkConsumers/run-probes.mjs'),
      '--consumer=pack-admission-only',
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /admission-complete:360001/u);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('npm stages use the Windows-safe command shim without changing their arguments', () => {
  let observed;

  runCommand('npm', ['pack', '--silent'], {
    stage: 'npm-pack',
    platform: 'win32',
    comspec: 'C:\\Windows\\System32\\cmd.exe',
    env: { npm_execpath: '' },
    spawnSyncImpl(command, args, options) {
      observed = { command, args, options };
      return spawnResult({ status: 0, signal: null });
    },
  });

  assert.equal(observed.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(observed.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(observed.args[3], /npm\.cmd/u);
  assert.match(observed.args[3], /pack/u);
  assert.match(observed.args[3], /--silent/u);
  assert.equal(observed.options.windowsVerbatimArguments, true);
});

test('npm stages cannot inherit a prepack lifecycle-script bypass', () => {
  let observedEnv;

  runCommand('npm', ['pack'], {
    stage: 'npm-pack',
    env: {
      npm_config_ignore_scripts: 'true',
      NPM_CONFIG_IGNORE_SCRIPTS: 'true',
    },
    spawnSyncImpl(_command, _args, options) {
      observedEnv = options.env;
      return spawnResult({ status: 0, signal: null });
    },
  });

  assert.equal(observedEnv.npm_config_ignore_scripts, 'false');
  assert.deepEqual(
    Object.keys(observedEnv).filter((key) => key.toLowerCase() === 'npm_config_ignore_scripts'),
    ['npm_config_ignore_scripts'],
  );
});

test('failed commands report bounded stage and process outcome truth', () => {
  const timeoutError = Object.assign(new Error('credential-value-must-not-appear'), {
    code: 'ETIMEDOUT',
  });
  const cases = [
    {
      name: 'timeout',
      result: spawnResult({ status: null, signal: 'SIGTERM', error: timeoutError }),
      expected: {
        status: 'null',
        signal: 'SIGTERM',
        timedOut: 'true',
        error: 'ETIMEDOUT',
      },
    },
    {
      name: 'nonzero exit',
      result: spawnResult({ status: 7, signal: null }),
      expected: {
        status: '7',
        signal: 'null',
        timedOut: 'false',
        error: 'none',
      },
    },
    {
      name: 'signal termination',
      result: spawnResult({ status: null, signal: 'SIGKILL' }),
      expected: {
        status: 'null',
        signal: 'SIGKILL',
        timedOut: 'false',
        error: 'none',
      },
    },
  ];

  for (const fixture of cases) {
    assert.throws(
      () => runCommand('npm', ['pack'], {
        stage: 'npm-pack',
        spawnSyncImpl: () => fixture.result,
      }),
      (error) => {
        assert.equal(error instanceof Error, true, fixture.name);
        assert.match(error.message, /^Command failed at stage: npm-pack$/mu, fixture.name);
        assert.match(error.message, new RegExp(`^status: ${fixture.expected.status}$`, 'mu'), fixture.name);
        assert.match(error.message, new RegExp(`^signal: ${fixture.expected.signal}$`, 'mu'), fixture.name);
        assert.match(error.message, new RegExp(`^timedOut: ${fixture.expected.timedOut}$`, 'mu'), fixture.name);
        assert.match(error.message, new RegExp(`^error: ${fixture.expected.error}$`, 'mu'), fixture.name);
        assert.doesNotMatch(error.message, /credential-value-must-not-appear/u, fixture.name);
        return true;
      },
    );
  }
});
