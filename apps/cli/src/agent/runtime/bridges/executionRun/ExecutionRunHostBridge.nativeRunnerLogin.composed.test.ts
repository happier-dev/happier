import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { resolveAgentCliManagedCommandPathForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import axios from 'axios';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse, formatSharedSavedSecretRefV1, ProviderConnectionIdSchema, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ExecutionRunStartRequestBaseSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { buildAcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { resolveProviderModelCompatibility } from '@/providers/catalog/compatibility';
import { resolveProviderConnectionForMachine } from '@/providers/registry/resolve';
import { readProviderSettingsForCli } from '@/providers/settings/read';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { reloadConfiguration } from '@/configuration';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { resolveExecutionRunRuntimeBackendTarget } from './backendTargets';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { applyExecutionRunChildSelection } from '../../../../../../ui/sources/components/sessions/runs/launcher/executionRunChildChoice';
import { ROBOREV_PLUGIN } from '../../../../../../../packages/plugins/review-panels/src/manifest';
import { CLAWPATCH_PLUGIN } from '../../../../../../../packages/plugins/review-slices/src/manifest';
import { GIT_PLUGIN } from '../../../../../../../packages/plugins/scm-git/src/manifest';
import { runWithRealGitScmRuntime } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import selectedNativeReview from '../../../../../../../packages/plugins/review-panels/src/agent/reviews/fixtures/selected-review.json';
import '@/agent/runtime/registry/engineRegistry/runtimeCore';

let homeDirectory: string;
let savedSecretOwner: string;
const originalHome = process.env.HAPPIER_HOME_DIR;

beforeAll(async () => {
  // The process logger captures its file at import time. Keep that file in the
  // worker's Home so a buffered write cannot recreate this fixture during teardown.
  homeDirectory = await mkdtemp(join(tmpdir(), 'happier-native-review-home-'));
  process.env.HAPPIER_HOME_DIR = homeDirectory;
  reloadConfiguration();
  savedSecretOwner = resolveAccountSettingsScopeKeyForToken('native-review-fixture');
});

const transport = vi.hoisted(() => ({ materialize: vi.fn(), release: vi.fn() }));
// Only daemon transport and physical persisted credentials are substituted.
// UI input projection, host selection, catalog hooks and registered adapters run real.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: transport.materialize,
  releaseExecutionRunConnectedServices: transport.release,
}));
vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => ({ token: 'native-review-fixture', encryption: null }),
}));

afterAll(async () => {
  await pluginReloadController.shutdown();
  if (originalHome === undefined) delete process.env.HAPPIER_HOME_DIR;
  else process.env.HAPPIER_HOME_DIR = originalHome;
  reloadConfiguration();
  await rm(homeDirectory, { recursive: true, force: true });
});

const providerModelId = 'liquid/lfm-3-1.7b:free';
const providerConnectionId = ProviderConnectionIdSchema.parse('pc_native_review_openrouter');
const selectedCredential = 'selected-native-review-fixture';
const machineId = 'fixture-machine';
const savedSecretId = 'native-review-secret';
const savedSecretRef = formatSharedSavedSecretRefV1(savedSecretId);
const savedSecretContent = sealSavedSecretResourceStoredContentV1({ resourceId: savedSecretId, mode: 'plain',
  content: { v: 1, name: 'Native review fixture', kind: 'apiKey', value: selectedCredential } });

async function createSavedProviderSnapshot(
  fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>>,
): Promise<ActiveAccountSettingsSnapshot> {
  const snapshot: ActiveAccountSettingsSnapshot = {
    source: 'network', settingsVersion: 1, loadedAtMs: 1,
    scopeKey: savedSecretOwner, settingsSecretsReadKeys: [],
    settings: accountSettingsParse({}),
    savedSecretCatalogState: 'ready',
    savedSecretResources: [{ resourceId: savedSecretId, ownerAccountId: savedSecretOwner, relationship: 'owner', displayName: 'Native review fixture',
      kind: 'apiKey', revision: 1, materialStatus: 'ready', encryptionMode: 'plain', capabilities: { use: true }, storedContent: savedSecretContent }],
    providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: {
      ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
      connections: [{ v: 1, id: providerConnectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.openrouter/openrouter' },
        role: 'named', displayName: 'OpenRouter fixture', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
      manualModelsByConnectionId: { [providerConnectionId]: [{ id: providerModelId, addedAt: 1 }] },
      secretBindingsByConnectionId: { [providerConnectionId]: { account: { apiKey: savedSecretRef } } },
    } },
  };
  const registry = fixture.registry.contributes;
  const settings = readProviderSettingsForCli(snapshot).settings;
  const resolved = resolveProviderConnectionForMachine({ connectionId: providerConnectionId, machineId, providerSettings: settings, registry,
    dnsEvidenceByEndpointUrl: new Map([['https://openrouter.ai/api/v1', ['1.1.1.1']], ['https://openrouter.ai/api', ['1.1.1.1']]]) });
  if (resolved.status !== 'resolved') throw new Error(`Fixture Provider connection: ${resolved.status}`);
  const granted = { ...settings, accountGrants: [{ v: 1 as const, connectionId: providerConnectionId,
    connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }] };
  await fixture.registry.acquireAgentCatalogEntry('codex');
  const adapter = readLeasedAgentProviderBindingAdapter({ lease: fixture.lease, agentId: 'codex' });
  if (!adapter) throw new Error('Expected the registered Codex Provider adapter');
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const compatibility = resolveProviderModelCompatibility({ record: resolved.record, providerSettings: granted,
    agentTargetKey, support: adapter.support, adapterVersion: adapter.adapter.adapterVersion,
    model: { id: providerModelId, name: providerModelId } });
  if (compatibility.result.status !== 'experimental') throw new Error(`Fixture Provider compatibility: ${compatibility.result.status}`);
  return { ...snapshot, providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(granted).catalog } };
}

it.each([
  { engineId: 'roborev', plugin: ROBOREV_PLUGIN, runner: 'codex', login: 'imported Review new round' },
  { engineId: 'roborev', plugin: ROBOREV_PLUGIN, runner: 'codex', login: 'explicit Machine' },
  { engineId: 'roborev', plugin: ROBOREV_PLUGIN, runner: 'claude', login: 'explicit Machine' },
  { engineId: 'clawpatch', plugin: CLAWPATCH_PLUGIN, runner: 'codex', login: 'explicit Machine' },
  { engineId: 'clawpatch', plugin: CLAWPATCH_PLUGIN, runner: 'claude', login: 'explicit Machine' },
  { engineId: 'roborev', plugin: ROBOREV_PLUGIN, runner: 'codex', login: 'saved Provider' },
  { engineId: 'clawpatch', plugin: CLAWPATCH_PLUGIN, runner: 'codex', login: 'missing executable' },
  ...(process.platform !== 'win32' ? [
    { engineId: 'clawpatch', plugin: CLAWPATCH_PLUGIN, runner: 'claude', login: 'required launch arguments' } as const,
  ] : []),
] as const)('runs $login $runner login through the registered $engineId host path', async ({ engineId, plugin, runner, login }) => runWithRealGitScmRuntime(async () => {
  const usesSavedProvider = login === 'saved Provider';
  const usesManagedCodex = runner === 'codex' && login !== 'missing executable';
  const modelId = usesSavedProvider ? providerModelId : 'machine-login-model';
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-native-review-login-' });
  onTestFinished(() => rm(repository.rootPath, { recursive: true, force: true }));
  await writeFile(join(repository.rootPath, repository.trackedPath), 'reviewable change\n');
  const machineHome = join(repository.rootPath, 'machine-home');
  const codexHome = join(machineHome, '.codex');
  const claudeHome = join(machineHome, '.claude');
  const bin = join(repository.rootPath, 'fixture-bin');
  await Promise.all([mkdir(codexHome, { recursive: true }), mkdir(claudeHome, { recursive: true }), mkdir(bin)]);
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ fixtureLogin: 'machine-codex' }));
  await writeFile(join(claudeHome, 'settings.json'), JSON.stringify({ fixtureLogin: 'machine-claude' }));
  const callsPath = join(bin, 'calls.jsonl');
  const scriptPath = join(bin, 'native-review.cjs');
  const runnerBin = join(repository.rootPath, 'selected runner bin');
  await mkdir(runnerBin);
  const windows = process.platform === 'win32';
  const knownRunnerPath = login === 'required launch arguments'
    ? join(runnerBin, 'claude.js')
    : join(runnerBin, windows ? `${runner}.exe` : runner);
  const expectedRunnerVersion = windows ? process.version : 'selected-runner';
  if (login === 'required launch arguments') {
    await writeFile(knownRunnerPath, 'process.exitCode = 25;');
    vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', process.execPath);
  } else if (!usesManagedCodex && login !== 'missing executable') {
    if (windows) await copyFile(process.execPath, knownRunnerPath);
    else writeExecutableShimSync({ dir: runnerBin, fileName: runner, contents: '#!/bin/sh\nprintf "selected-runner\\n"\n' });
  }
  vi.stubEnv(resolveAgentCliOverrideEnvKey(runner), usesManagedCodex ? undefined : knownRunnerPath);
  const nativeReview = structuredClone(selectedNativeReview);
  const startsFromImport = login === 'imported Review new round';
  if (!startsFromImport) nativeReview.structured_output.findings = [];
  // Physical external executables replace vendors, preserving the real Exec
  // resolver, spawn, environment inheritance and finite lifecycle beneath the host.
  await writeFile(scriptPath, `const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const readLogin = (root, file) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).fixtureLogin; } catch { return null; } };
// Native clawpatch isolates Claude by default; its documented host mode is required to consume Machine login.
const usesHostClaude = ${JSON.stringify(engineId)} !== 'clawpatch' || args[args.indexOf('--provider') + 1] !== 'claude' || process.env.CLAWPATCH_CLAUDE_AUTH_CONTEXT === 'host';
const call = { args, home: process.env.HOME, codexHome: process.env.CODEX_HOME,
  claudeHome: process.env.CLAUDE_CONFIG_DIR, codexLogin: readLogin(process.env.CODEX_HOME, 'auth.json'),
  claudeLogin: usesHostClaude ? readLogin(process.env.CLAUDE_CONFIG_DIR, 'settings.json') : null,
  hasWorkloadIdentityMarker: Object.hasOwn(process.env, 'OPENAI_FEDERATION_RULE_ID'),
  hasSelectedCredential: process.env.HAPPIER_CODEX_PROVIDER_API_KEY === ${JSON.stringify(selectedCredential)},
  hasAmbientCredential: ['OPENAI_API_KEY', 'AI_GATEWAY_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'].some(key => Boolean(process.env[key])) };
const output = value => process.stdout.write(JSON.stringify(value));
if (args[0] === 'review') {
  call.guidance = fs.readFileSync(args.includes('--prompt-file') ? args[args.indexOf('--prompt-file') + 1] : path.join(process.env.ROBOREV_DATA_DIR, 'config.toml'), 'utf8');
  const engine = ${JSON.stringify(engineId)};
  const runner = ${JSON.stringify(runner)};
  let command = runner;
  if (engine === 'roborev') {
    const config = fs.readFileSync(path.join(process.env.ROBOREV_DATA_DIR, 'config.toml'), 'utf8');
    const key = runner === 'codex' ? 'codex_cmd' : 'claude_code_cmd';
    const setting = config.split('\\n').find(line => line.startsWith(key + ' = '));
    if (setting) command = JSON.parse(setting.slice(key.length + 3));
  } else if (runner === 'claude') command = process.env.CLAWPATCH_CLAUDE_BIN ?? runner;
  const nestedArgs = ${usesManagedCodex && windows} ? ['-p', 'process.execPath'] : ['--version'];
  const nested = spawnSync(command, nestedArgs, { encoding: 'utf8' });
  call.nestedRunner = nested.stdout?.trim();
  if (nested.error || nested.status !== 0 || (!${usesManagedCodex} && call.nestedRunner !== ${JSON.stringify(expectedRunnerVersion)})) {
    console.error(nested.error?.message ?? 'unexpected nested executable');
    process.exit(23);
  }
}
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(call) + '\\n');
if (args.includes('--version')) process.stdout.write(${JSON.stringify(engineId === 'roborev' ? '0.75.0' : '0.8.4')});
else if (${JSON.stringify(engineId)} === 'roborev') {
  if (args[0] === 'job' && args[1] === 'list') output([{ id: 3 }]);
  else if (args[0] === 'job' && args[1] === 'show') output(${JSON.stringify(nativeReview)});
} else {
  const state = args[args.indexOf('--state-dir') + 1];
  if (args[0] === 'init') { fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'project.json'), '{}'); output({ initialized: true }); }
  else if (args[0] === 'map') { fs.mkdirSync(path.join(state, 'features'), { recursive: true }); fs.writeFileSync(path.join(state, 'features', 'slice.json'), JSON.stringify({ schemaVersion: 1, featureId: 'slice', status: 'pending', analysisHistory: [] })); output({ features: 1 }); }
  else if (args[0] === 'review') { fs.mkdirSync(path.join(state, 'runs'), { recursive: true }); fs.writeFileSync(path.join(state, 'runs', 'native-login.json'), JSON.stringify({ schemaVersion: 1, runId: 'native-login', status: 'completed', claimedFeatureIds: ['slice'], findingIds: [], errors: [] })); output({ run: 'native-login', reviewed: 1, findings: 0 }); }
  else process.exitCode = 23;
}
`);
  writeExecutableShimSync({ dir: bin, fileName: process.platform === 'win32' ? `${engineId}.cmd` : engineId,
    contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${scriptPath.replace(/'/g, `'\\''`)}' "$@"\n` });
  if (engineId === 'clawpatch') {
    const dependency = CLAWPATCH_PLUGIN.manifest.contributes?.managedDependencies?.find(item => item.id === 'review-executable');
    const source = dependency?.sources.find(item => item.kind === 'managedJavaScriptPackage');
    if (!dependency || source?.kind !== 'managedJavaScriptPackage') throw new Error('Expected pinned native package declaration');
    // Seed only the physical installed-package boundary, as the canonical
    // managedJavaScriptPackage adapter tests do; no installer or package download.
    const packageRoot = join(homeDirectory, 'tools', 'providers', source.installId, 'current', 'workspace', 'node_modules', source.packageName);
    await mkdir(packageRoot, { recursive: true });
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: source.packageName, version: source.version,
      bin: { [dependency.executable]: 'native-review.cjs' } }));
    await writeFile(join(packageRoot, 'native-review.cjs'), await readFile(scriptPath));
    vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', process.execPath);
  }
  const originalPath = `${bin}${delimiter}${process.env.PATH ?? ''}`;
  vi.stubEnv('PATH', originalPath);
  vi.stubEnv('HOME', machineHome);
  vi.stubEnv('USERPROFILE', machineHome);
  vi.stubEnv('CODEX_HOME', codexHome);
  vi.stubEnv('CLAUDE_CONFIG_DIR', claudeHome);
  for (const key of ['OPENAI_API_KEY', 'AI_GATEWAY_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) vi.stubEnv(key, undefined);
  if (usesSavedProvider) {
    vi.stubEnv('OPENAI_FEDERATION_RULE_ID', 'ambient-workload-identity-marker');
    vi.stubEnv('HAPPIER_CODEX_PROVIDER_API_KEY', 'ambient-provider-credential');
  }
  transport.materialize.mockReset().mockRejectedValue(new Error('Explicit Machine login must not acquire an Account'));
  transport.release.mockReset();
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => { throw new Error('Unexpected fixture Home request'); }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    // The launch reads the selected Saved Secret from the Home again before using it.
    if (usesSavedProvider && new URL(String(url)).pathname === SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1) return { status: 200, data: { resources: [{
      resourceId: savedSecretId, encryptionMode: 'plain', recipientEnvelope: null, storedContent: savedSecretContent,
      entry: { ref: savedSecretRef, source: 'shared_resource', relationship: 'owner', name: 'Native review fixture', kind: 'apiKey',
        ownerAccountId: savedSecretOwner, revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
    }] } };
    throw new Error('Unexpected fixture Home request');
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    const availability = absentAccountPluginAvailabilityHttpResponse(String(url), body);
    if (availability) return availability;
    throw new Error('Unexpected fixture Home request');
  });
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    happyHomeDir: homeDirectory,
    runtimeOptions: { pluginIds: [plugin.manifest.id, GIT_PLUGIN.manifest.id, `happier.agent.${runner}`, ...(usesSavedProvider ? ['happier.provider.openrouter'] : [])], agentIsolation: {
      requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'fixture-home',
        hostAccountAgent: { accountId: 'fixture-account', custodianAccountId: 'fixture-account',
          machineId, installationId: 'fixture-installation' } }),
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
    } },
    plugins: [
      { manifest: plugin.manifest, replaceExisting: true, files: { '.happier-plugin-build/daemon.js': 'export function activate() {}',
        'resources/review-prompt.md': await readFile(new URL(`../../../../../../../packages/plugins/${engineId === 'roborev' ? 'review-panels' : 'review-slices'}/resources/review-prompt.md`, import.meta.url), 'utf8'),
      }, instantiateCommittedModule: () => ({ activate: plugin.activate }) },
      { manifest: GIT_PLUGIN.manifest, replaceExisting: true, files: { '.happier-plugin-build/daemon.js': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: GIT_PLUGIN.activate }) },
    ] });
  let bridge: ExecutionRunHostBridge | undefined;
  try {
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
    const identity = { pluginId: plugin.manifest.id, localId: engineId };
    const backendTarget = resolveExecutionRunRuntimeBackendTarget({ kind: 'agent', identity }, engineRegistry.contributions);
    if (!backendTarget) throw new Error('Native review target was not admitted');
    const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog({
      resolveAgentIdentity: id => engineRegistry.contributions.agentDefinitionsById.get(id)?.identity ?? null,
    });
    const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: `happier.agent.${runner}`, localId: runner } };
    let managedRunnerPath: string | undefined;
    if (usesManagedCodex) {
      const runtimeSpec = (await engineRegistry.resolveForAgentTarget(runnerAgentTarget))?.agent.runtimeSpec;
      if (!runtimeSpec) throw new Error('Expected the admitted Codex CLI declaration');
      managedRunnerPath = resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv: process.env });
      await mkdir(dirname(managedRunnerPath), { recursive: true });
      const pathRunner = join(bin, basename(managedRunnerPath));
      if (windows) {
        await Promise.all([copyFile(process.execPath, managedRunnerPath), copyFile(process.execPath, pathRunner)]);
      } else {
        for (const command of [managedRunnerPath, pathRunner]) {
          writeExecutableShimSync({ dir: dirname(command), fileName: basename(command), contents: '#!/bin/sh\nprintf "%s\\n" "$0"\n' });
        }
      }
      vi.stubEnv('HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON', JSON.stringify({ codex: 'managed-first' }));
    }
    const selection = ReviewStartInputSchema.parse(applyExecutionRunChildSelection({ instructions: 'Review the tracked file change',
      scope: engineId === 'roborev' ? 'changes' : 'repository', changeType: 'uncommitted', base: { kind: 'none' },
      reviewers: [{ kind: 'engine', engineId, runnerAgentTarget }],
      engines: { [engineId]: engineId === 'roborev' ? { panel: 'none', reasoning: 'low' } : {} },
    }, { agentTargetKey: `agent:happier.agent.${runner}/${runner}`, providerConnectionId: usesSavedProvider ? providerConnectionId : null, modelId }));
    const reviewer = selection.reviewers[0];
    if (reviewer?.kind !== 'engine') throw new Error('Native reviewer selection missing');
    const sourceCustody = fixture.registry.readPluginSourceCustody?.(identity.pluginId);
    if (!sourceCustody) throw new Error('Native review source was not admitted');
    const providerSnapshot = usesSavedProvider ? await createSavedProviderSnapshot(fixture) : undefined;
    if (providerSnapshot) {
      setActiveAccountSettingsSnapshot(providerSnapshot);
      onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
    }
    const reviewRecords = createInMemoryReviewRecordPortV1();
    const captured = startsFromImport ? await runWithScmAccountScope('fixture-account', () => captureScmComparison({
      cwd: repository.rootPath, source: { kind: 'workingTree' },
    })) : undefined;
    const imported = captured ? await reviewRecords.start({
      reviewId: 'imported-review', title: 'Imported Review', subjectKind: 'comparison', sourceKind: 'direct',
      reviewerIds: ['reviewer-1'], comparisonId: captured.comparison.id, startedAt: 1,
    }) : undefined;
    const savedDocument = structuredClone(selectedNativeReview);
    savedDocument.structured_output.findings[0]!.problem = 'A finding from the imported report.';
    bridge = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: repository.rootPath,
      happyHomeDir: homeDirectory, machineId, runtimeAccountId: 'fixture-account', resolveAccountSettings: async () => ({}),
      ...(providerSnapshot ? { resolveProvidersFeatureEnabled: () => true, resolveAccountSettingsSnapshot: async () => providerSnapshot } : {}),
      ...(imported ? { reviewComments: createReviewRunCommentService({
        cwd: repository.rootPath, scope: { workspace: { machineId, path: repository.rootPath } },
        reviewRecords, execute: async actionId => {
          if (actionId === 'reviews.comments.list') return { items: [] };
          throw new Error('Review comment service is outside this fixture');
        },
      }) } : {}),
      sendAcp: async () => {}, resolveExecutionRunProfileCatalog: () => ({ profileCatalog, engineRegistry }) });
    const reviewerRole = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } });
    if (!reviewerRole) throw new Error('Missing fixture Reviewer role');
    const started = await bridge.start({ sessionId: null, intent: 'review', backendTarget, admittedAccountId: 'fixture-account',
      runnerAgentTarget: reviewer.runnerAgentTarget, modelSelection: reviewer.modelSelection,
      sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({ updatedAt: 1,
        overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'high', updatedAt: 1 } } }),
      // This Review uses its selected saved Provider and explicitly opts out of Connected Account defaults.
      connectedServices: ExecutionRunStartRequestBaseSchema.shape.connectedServices.parse(usesSavedProvider ? null : reviewer.connectedServices),
      instructions: selection.instructions,
      profileId: `${identity.pluginId}/review`, profileSourceCustody: sourceCustody,
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming',
      roleId: reviewerRole.roleId, resolvedRole: reviewerRole,
      intentInput: imported && captured ? { ...selection, comparisonId: captured.comparison.id,
        savedReviewDocument: JSON.stringify(savedDocument), reviewRound: imported.reviewRound,
        reviewReviewerId: 'reviewer-1', reviewRoundSettlement: 'execution' } : selection });
    await bridge.waitForTerminal(started.runId);
    if (imported && captured) {
      expect(bridge.getStructuredMeta(started.runId)).toMatchObject({ kind: 'review_findings.v2',
        payload: { findings: [{ title: 'A finding from the imported report.' }] } });
      await writeFile(join(repository.rootPath, repository.trackedPath), 'the second round sees this change\n');
      const action = await runWithScmAccountScope('fixture-account', () =>
        bridge!.applyAction(started.runId, { actionId: 'review.new_round', input: {} }, { agentStartContext: {
          initiator: 'user', caller: { kind: 'host' }, baseline: { machineId, directory: repository.rootPath },
          ledSubtreeSessionIds: [], workDepthLimit: 0, roles: { [reviewerRole.roleId]: reviewerRole },
          callerPermissionCeiling: 'read_only',
        } }));
      expect(action, JSON.stringify(action)).toMatchObject({ ok: true, result: { runId: expect.any(String),
        comparisonId: expect.any(String), reviewRound: { roundOrdinal: 2 } } });
      if (!action.ok || typeof action.result !== 'object' || action.result === null
        || !('runId' in action.result) || typeof action.result.runId !== 'string') throw new Error('Missing new Run');
      expect(action.result).not.toMatchObject({ comparisonId: captured.comparison.id });
      await bridge.waitForTerminal(action.result.runId);
      expect(bridge.getStructuredMeta(action.result.runId)).toMatchObject({ kind: 'review_findings.v2',
        payload: { findings: [{ title: nativeReview.structured_output.findings[0]!.problem }] } });
      const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { args: string[] });
      expect(calls.filter(call => call.args[0] === 'review')).toHaveLength(1);
      return;
    }
    const calls = (await readFile(callsPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as {
      args: string[]; guidance?: string; nestedRunner?: string; home: string; codexHome: string; claudeHome: string; codexLogin: string; claudeLogin: string; hasAmbientCredential: boolean;
    });
    const run = bridge.getPublic(started.runId);
    expect(process.env.PATH).toBe(originalPath);
    if (login === 'missing executable' || login === 'required launch arguments') {
      expect(run).toMatchObject({ status: 'failed', error: { code: 'agent_cli_missing' } });
      if (login === 'required launch arguments') {
        expect(run?.error?.failureCause).toMatchObject({ nativeErrorReason: 'runner_launch_arguments_required' });
      }
      expect(calls).toEqual([]);
      return;
    }
    expect(run, JSON.stringify({ run, calls })).toMatchObject({ status: 'succeeded' });
    const review = calls.find(call => call.args[0] === 'review');
    if (managedRunnerPath) expect(review?.nestedRunner).toBe(managedRunnerPath);
    // The tool gets the Role's instructions with the person's own words, as every other reviewer does.
    expect(review?.guidance).toContain('Dedupe against supplied prior-round findings.');
    expect(review?.guidance).toContain('Review the tracked file change');
    if (usesSavedProvider) {
      expect(review?.args).toEqual(expect.arrayContaining(['--agent', 'codex', '--model', providerModelId]));
      expect(review).toMatchObject({ hasSelectedCredential: true });
      expect(review).toMatchObject({ hasWorkloadIdentityMarker: false });
    } else {
      expect(review).toMatchObject({ home: machineHome, codexHome, claudeHome,
        codexLogin: 'machine-codex', claudeLogin: 'machine-claude', hasAmbientCredential: false });
    }
    expect(review?.args).toEqual(expect.arrayContaining([engineId === 'roborev' ? '--agent' : '--provider',
      engineId === 'roborev' && runner === 'claude' ? 'claude-code' : runner, '--model', modelId]));
    const effortFlag = engineId === 'roborev' ? '--reasoning' : '--reasoning-effort';
    expect(review?.args.slice(review.args.indexOf(effortFlag), review.args.indexOf(effortFlag) + 2)).toEqual([effortFlag, 'high']);
    expect(transport.materialize).not.toHaveBeenCalled();
    expect(vi.mocked(axios.get).mock.calls.map(([url]) => new URL(String(url)).pathname)
      .filter(path => path.includes('/connect/') || path.endsWith('/account/settings'))).toEqual([]);
  } finally { await bridge?.dispose(); await fixture.dispose(); }
}));
