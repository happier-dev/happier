import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { readWorkspacePackages, resolveWorkspaceSource } from '../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs';

const packaged = vi.hoisted(() => ({
    bytes: new Map<number, Uint8Array>(),
    hostModules: new Set<string>(),
    machineRpc: vi.fn(),
    readTriageDeclarationBytes: vi.fn(async () => {}),
}));

// Substitute packaged asset I/O and compile both executable entries with the production compiler.
vi.mock('./generatedBundledPluginUiArtifacts', async () => {
    const { join } = await import('node:path');
    const { compileUniversalPluginUiCommonJs } = await import('../../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
    const { packageNameOfSpecifier } = await import('../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/triage/src/manifest');
    const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
        PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
    const { normalizePluginAccountCollectionContractV1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
    const { projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const root = resolve(process.cwd(), '../..');
    const packages = await readWorkspacePackages(root);
    const projectRoot = join(root, 'packages/plugins/triage');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const collectionContracts = manifest.contributes.accountCollections.map(contribution => {
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
        return { pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
    });
    const moduleEntries = [
        { asset: 1, artifactId: 'triage-account-runtime', entryPath: 'src/accountRuntime.ts' },
        { asset: 2, artifactId: 'triage-mounted-ui-action-native', entryPath: 'src/actions/mountedUi.ts' },
    ];
    const artifacts = await Promise.all(moduleEntries.map(async ({ asset, artifactId, entryPath }) => {
        const { bytes, esbuildVersion, externalSpecifiers } = await compileUniversalPluginUiCommonJs({
            projectRoot, artifactId, entryPath: join(projectRoot, entryPath),
            requestedExports: ['activate'], exportConditions: ['happier-source'],
            resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
                ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
        });
        packaged.bytes.set(asset, bytes);
        for (const specifier of externalSpecifiers) packaged.hostModules.add(specifier);
        const relativePath = `react-native/${artifactId}/entry.cjs.bundle`;
        const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative',
            entry: relativePath, digest, files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes),
                byteSize: bytes.byteLength }], builtWith: { bundler: 'esbuild', version: esbuildVersion },
            executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
        return { pluginId: manifest.id, releaseVersion: manifest.version, artifactId, tier: 'reactNative',
            digest, artifactGraph, files: [{ relativePath, asset }] };
    }));
    const artifactGraphs = artifacts.map(artifact => artifact.artifactGraph);
    const declaration = { pluginId: manifest.id, pluginVersion: manifest.version, displayName: manifest.displayName,
        packageName: '@happier-dev/plugins-triage', normalizedManifest: manifest, artifactGraphs, collectionContracts,
        entriesById: projectPluginPortableUiDeclarationsV1(manifest, artifactGraphs),
        declaredExecution: { daemonActions: true, contributionPoints: true } };
    const firstPaint = await projectBundledPluginUiFirstPaintDeclaration(declaration);
    return { BUNDLED_PLUGIN_UI_APP_ARTIFACTS: artifacts, BUNDLED_PLUGIN_BRAND_MARKS: [],
        BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{ ...firstPaint, async loadDeclaration() {
            await packaged.readTriageDeclarationBytes();
            return declaration;
        } }],
    };
});
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///test-app/${asset}.bundle`, downloadAsync: async () => undefined,
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    bytes = async () => packaged.bytes.get(Number(this.uri.match(/(\d+)\.bundle$/u)?.[1]))!;
} }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(async input => {
        const reply = packaged.machineRpc(input);
        if (reply !== undefined) return reply;
        throw new Error('No Machine is selected');
    });
});

// Expo is the native HTTP leaf; keep the same real Account request harness.
vi.mock('expo/fetch', async () => (await import('@/dev/testkit/mocks/expoFetch'))
    .createExpoFetchModuleMock((input, init) => account.home.request(input, init)));

const account = createProviderSettingsAccountHarness();
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('./projection');
const { resolvePluginUiClientActionRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
const { readPluginUiAccountExecutableOrigin } = await import('@/components/plugins/reactNative/executableModuleHost');
const { createPluginUiProjectedActionResolver } = await import('@/sync/domains/plugins/ui/projection');
const { BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');

async function bridgePackagedHostModules(specifiers: readonly string[]) {
    // Load the real Vitest namespaces for the artifact's call-time Node requires.
    const packages = await readWorkspacePackages(resolve(process.cwd(), '../..'));
    const require = createRequire(import.meta.url);
    await Promise.all(specifiers
        .filter(specifier => /^@happier-dev\/(?:plugin-sdk|plugin-ui|protocol)(?:\/|$)/u.test(specifier))
        .map(async specifier => {
            const bridge = await loadVitestModuleForNodeRequire(pathToFileURL(require.resolve(specifier)),
                () => import(pathToFileURL(resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] })).href));
            onTestFinished(bridge.dispose);
        }));
}

afterEach(async () => {
    clearPluginAccountAvailabilityProjection();
    await account.reset();
});

it('opens Investigate on first use while the bundled Account declaration supersedes the Machine Action', async () => {
    const machineId = 'investigation-machine';
    const serverIdentityId = 'srv_triage_investigate_first_use';
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    const { replaceMachineAdministrationTargetPreferencesFixture } = await import('@/dev/testkit/fixtures/machineAdministrationFixture');
    const { pluginArtifactTransferDaemonState } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState,
        presenceProtocolVersion: 1 });
    await account.restore({ currentAccount: true, serverIdentityId, machines: [machine],
        features: createRootLayoutFeaturesResponse({ features: { machines: { enabled: true }, plugins: { enabled: true,
            ui: { enabled: true, reactNativeBundles: { enabled: true } } } } }) });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    await publishMachineInventoryForTest(scope, [machine]);
    replaceMachineAdministrationTargetPreferencesFixture(scope, { [`plugin.runOn:${declaration.pluginId}`]: { serverIdentityId, machineId } });
    const bundle = await declaration.loadDeclaration!();
    packaged.readTriageDeclarationBytes.mockClear();
    const { pluginId, pluginVersion, packageName } = declaration;
    const { TRIAGE_NATIVE_FAILURE_ACTION_LOCAL_ID_V1: actionId } = await import('../../../../../../../packages/plugins/triage/src/actions/nativeFailureProtocol');
    const { DEPLOYMENT_FIX_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/triage-protocol/v1');
    const actions = bundle.normalizedManifest!.contributes.actions;
    const action = actions.find(row => row.id === actionId)!;
    if (action.execution.target !== 'client') throw new Error('Expected the native Triage Action');
    const occurrenceId = 'triage-machine-occurrence';
    const sourceCustody = { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName } } as const;
    const executionOrigin = { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody } };
    const { PluginProjectionV2Schema, DaemonPluginActionSchemasReadResponseSchema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { resolvePluginUiClientExecutablePlatform, usePluginUiProjectionCurrentness } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
    const { derivePluginReactNativeBundleCacheKey } = await import('@/components/plugins/reactNative/bundleCache');
    const platform = resolvePluginUiClientExecutablePlatform();
    const entry = action.execution.client;
    const artifactGraph = bundle.artifactGraphs!.find(graph => graph.artifactId === entry.artifactId)!;
    const artifactDigest = artifactGraph.digest;
    // The native module registers every Action declared for its artifact in one activation.
    const moduleActions = actions.filter(row => row.execution.target === 'client' && row.execution.client.artifactId === entry.artifactId);
    const actionsById = Object.fromEntries(moduleActions.map(({ inputSchema, resultSchema, ...row }) => [`${pluginId}/${row.id}`, {
        ...row, pluginId, occurrenceId, executionOrigin, available: true,
        authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
            resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
    }]));
    const entriesById = Object.fromEntries(moduleActions.map(row => {
        const id = `reactNativeBundle:${pluginId}:${row.id}`;
        return [id, { id, pluginId, contributionKind: 'reactNativeBundle', contributionId: row.id,
            occurrenceId, executionOrigin, generatedOwnerKind: 'clientContribution', artifactGraph,
            entry: { artifactId: entry.artifactId, exportName: entry.exportName }, artifactSelectionOwner: 'daemonProjection',
            runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' }, cacheIdentity: { artifactDigest },
                cacheKey: derivePluginReactNativeBundleCacheKey({ pluginId, contributionId: row.id, artifactId: entry.artifactId, artifactDigest, platform }) },
        }];
    }));
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Triage', version: pluginVersion, enabled: true,
            source: { kind: 'bundled', locator: packageName }, occurrenceId, sourceCustody, executionOrigin } },
        actionsById, familiesById: { pluginUi: { family: 'pluginUi', entriesById } },
    });
    const availability = readPluginAccountAvailability(scope);
    const readCurrentAction = () => createPluginUiProjectedActionResolver(readCurrentAppShellPluginUiProjection({ scope,
        declarationsOnly: true })?.actionsById)({ pluginId, localId: actionId });
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, snapshots: [], materializations: [],
        intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
            hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [], intent: { pluginId,
                desiredVersion: null, enabled: true, offlineUiHosting: 'disabled', writableCollections: declaration.collectionContracts,
                revision: 'first-use-investigation' } }) }] } });
    account.home.answer(account.serverId, `GET /v1/account/plugin-storage/${encodeURIComponent(pluginId)}`, { body: { status: 'absent' } });
    const { subscribeCommittedAppShellPluginUiExecutionOriginCandidates } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    function PresentedMachineCatalog() {
        usePluginUiProjectionCurrentness({ machineId, serverId: scope.serverId });
        React.useEffect(() => subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {}), []);
        return null;
    }
    packaged.machineRpc.mockImplementation(async request => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            const oldAction = readCurrentAction()!;
            const replacedRegistration = resolvePluginUiClientActionRegistration({ action: oldAction, platform });
            // Hold the Machine schema response while the real Account owner publishes its declaration.
            await act(async () => { await availability.ensureCurrentAccountExecution(pluginId); });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(readPluginUiAccountExecutableOrigin(readCurrentAction())).not.toBeNull();
                expect(replacedRegistration?.registration.lifecycle.signal.aborted).toBe(true);
            });
            return DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: action.inputSchema, outputSchema: action.resultSchema });
        }
        throw new Error(`Unexpected Machine method ${request.method}`);
    });
    const { createAccountNoticeInvestigation } = await import('@/hooks/inbox/accountNoticeInvestigation');
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const subject = { kind: 'deploymentReceipt', serverId: scope.serverId, environmentId: 'environment', deploymentId: 'failed-receipt' } as const;
    await bridgePackagedHostModules([...packaged.hostModules]);
    const screen = await renderMountedCurrentUiContext(<PresentedMachineCatalog />, { withAppShellActions: true });
    try {
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(packaged.machineRpc).toHaveBeenCalledWith(expect.objectContaining({
                method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            }));
            const action = readCurrentAction();
            expect(action?.occurrenceId).toBe(occurrenceId);
            expect(action && resolvePluginUiClientActionRegistration({ action, platform })).toBeTruthy();
        });
        expect(packaged.readTriageDeclarationBytes).not.toHaveBeenCalled();
        const investigation = createAccountNoticeInvestigation({ scope, isCurrent: () => true,
            execute: createFrontDoorActionExecute(), binding: { pluginId, action: actionId } });
        const result = await investigation.readAgentActions(subject, true);
        expect(packaged.readTriageDeclarationBytes).toHaveBeenCalledTimes(1);
        expect(result).toEqual(expect.arrayContaining([expect.objectContaining({ actionId: DEPLOYMENT_FIX_DEPLOY_ACTION_ID_V1 })]));
    } finally {
        await screen.unmount();
    }
});
