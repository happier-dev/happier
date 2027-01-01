import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { PluginAvailabilityActionHttpPathsV1, PluginMachineMaterializationV1Schema,
    PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderWithAppProviders } from '@/dev/testkit/render/renderWithAppProviders';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadVitestPackageForNodeRequire } from '@/dev/vitestRnShim';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

// The computers' own answers are the transport boundary.
const machineRpc = vi.hoisted(() => vi.fn<(request: Pick<
    Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0],
    'method' | 'machineId' | 'serverId' | 'payload'
>) => unknown>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(async input => {
        const result = machineRpc(input);
        if (result === undefined) throw new Error('No daemon is reachable');
        return input.decodeResult ? input.decodeResult(result) : result;
    });
});

// The App package's own copy of the viewer, reduced to the letter and one press.
const viewer = vi.hoisted(() => ({ bytes: new TextEncoder().encode(`
const React = require("react");
const { defineUiSurface, usePluginHostApi } = require("@happier-dev/plugin-ui");
module.exports.renderSurface = defineUiSurface(function Letter() {
    const host = usePluginHostApi();
    const [answer, setAnswer] = React.useState("Couldn't check yet");
    return React.createElement("View", null, React.createElement("Text", null, "The letter itself"),
        React.createElement("Text", { testID: "check-again", onPress: async () => {
            try { await host.executeAction("check", {}); setAnswer("The computer answered"); }
            catch (error) { setAnswer("Refused: " + error.code); }
        } }, answer));
});`) }));
vi.mock('expo-asset', () => ({ Asset: { fromModule: () => ({
    localUri: 'file:///test-app/letter/entry.cjs.bundle', downloadAsync: async () => undefined,
}) } }));
vi.mock('expo-file-system', () => ({ File: class { exists = true; bytes = async () => viewer.bytes; } }));

beforeAll(() => loadVitestPackageForNodeRequire('@happier-dev/plugin-ui'));

const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
const enabledPluginFeatures = createRootLayoutFeaturesResponse({ features: { plugins: {
    enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } },
} } });

it.each(['the focused Home', 'another Home'] as const)('runs a press in a kept file on a computer of the Home that keeps it: %s', async where => {
    // The page loads this host on demand; loading its code isn't part of the press.
    await import('@/components/plugins/surfaces/PluginSurfaceHost');
    const { ArtifactBinaryBody } = await import('./ArtifactBinaryBody');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const { PluginProjectionV2Schema, DaemonPluginActionSchemasReadResponseSchema,
        DaemonPluginUiTargetedContributionsReadRequestSchema, DaemonPluginUiTargetedContributionsReadResponseSchema } =
        await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { DaemonPluginStructuredMessageActionExecuteRequestSchema } = await import('@happier-dev/protocol/plugins/actions/daemonInvocationV1');
    const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
    const pluginId = 'acme.kept-letter';
    const actionId = `${pluginId}/check`;
    const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0',
        displayName: 'Kept letter', runtime: { apiVersion: 1 }, contributes: {
            actions: [{ id: 'check', title: 'Check', scopes: ['global'], surfaces: ['ui'],
                placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' } }],
            openableContentViewers: [{ id: 'letter-viewer', destination: 'letter', extensions: ['.letter'],
                contentClasses: ['binary'], defaultForExtensions: true }],
            ui: { views: [{ id: 'letter', title: 'Letter', container: 'detailsTab', target: { kind: 'app' }, renderer: 'letter', instancePolicy: 'singleton' }],
                renderers: [{ id: 'letter', kind: 'reactNative', artifact: 'letter',
                    requiredHostMethods: ['context', 'statOpenableContent', 'readOpenableContent', 'executeAction'] }] },
        } });
    const relativePath = 'react-native/letter/entry.cjs.bundle';
    const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes: viewer.bytes }]);
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'letter', tier: 'reactNative', entry: relativePath, digest,
        files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(viewer.bytes), byteSize: viewer.bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
    const entriesById = projectPluginPortableUiDeclarationsV1(manifest, [graph]);
    const { installBundledPluginUiArtifactsForTests, installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
    const { ensureBundledPluginUiDeclarationsLoaded } = await import('@/sync/domains/plugins/availability/projection');
    const packageName = '@happier-dev/plugins-kept-letter';
    onTestFinished(installBundledPluginUiDeclarationsForTests([{ pluginId, pluginVersion: manifest.version, packageName,
        displayName: 'Kept letter', normalizedManifest: manifest, artifactGraphs: [graph], entriesById,
        declaredExecution: { daemonActions: true, contributionPoints: false } }]));
    onTestFinished(installBundledPluginUiArtifactsForTests([{ pluginId, releaseVersion: manifest.version, artifactId: graph.artifactId,
        tier: graph.tier, digest, artifactGraph: graph, files: [{ relativePath, asset: 1 }] }]));
    await ensureBundledPluginUiDeclarationsLoaded();
    const installed = (home: string) => {
        const serverIdentityId = `srv_kept_${home}`;
        const machineId = `${home}-computer`;
        const occurrenceId = `${home}-letter-installed`;
        const sourceCustody = { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'source_declaration' as const, packageName } };
        const executionOrigin = { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody } };
        const materialization = PluginMachineMaterializationV1Schema.parse({ pluginId, machineId, serverIdentityId, version: manifest.version,
            materializationId: occurrenceId, sourceClass: 'bundledFirstParty', portableRelease: false,
            enabled: true, trustState: 'trusted', observedAt: 1, uiArtifacts: [] });
        const wire = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: manifest.displayName, version: manifest.version, enabled: true,
                source: { kind: 'bundled', locator: packageName }, occurrenceId, sourceCustody, executionOrigin,
                declaresContributionPoints: false, declaresDaemonActions: true } },
            actionsById: { [actionId]: { id: 'check', pluginId, occurrenceId, executionOrigin, title: 'Check',
                scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' }, available: true } },
            familiesById: { pluginUi: { family: 'pluginUi', entriesById: Object.fromEntries(Object.entries(entriesById).map(([id, entry]) =>
                [id, { ...entry, occurrenceId, executionOrigin }])) } } });
        const census = { availabilityCursor: 1, inventoryComplete: true, releases: [],
            snapshots: [{ serverIdentityId, machineId, materializations: [materialization] }] };
        const publish = (scope: ServerAccountScope) => {
            replacePluginAccountAvailabilityProjection({ scope, snapshot: { ...census, materializations: [materialization], intentReads: [] } });
            account.home.answer(scope.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
                body: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [], nextCursor: null } });
            account.home.answer(scope.serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, { body: census });
        };
        const machine = (online: boolean) => createMachineFixture({ id: machineId, active: online, activeAt: online ? Date.now() : 0 });
        return { serverIdentityId, machineId, occurrenceId, sourceCustody, wire, publish, machine };
    };
    const focused = installed('focused');
    const other = installed('other');
    const keeper = where === 'another Home' ? other : focused;
    clearPluginAccountAvailabilityProjection();
    const { serverId: focusedServerId } = await account.restore({ accountId: 'focused-reader', machines: [focused.machine(true)],
        currentAccount: true, features: enabledPluginFeatures, serverIdentityId: focused.serverIdentityId });
    onTestFinished(() => account.reset());
    const otherServerId = await account.addHome({ name: 'Letters', serverUrl: 'https://letters.test', accountId: 'letter-owner',
        serverIdentityId: other.serverIdentityId, active: false, features: enabledPluginFeatures, machines: [other.machine(true)] });
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const scope = where === 'another Home' ? { serverId: resolveServerProfileScopeIdForIdentifier(otherServerId), accountId: 'letter-owner' }
        : { serverId: storage.getState().profileScope!.serverId, accountId: 'focused-reader' };
    const keeperServerId = where === 'another Home' ? otherServerId : focusedServerId;
    keeper.publish(scope);
    const presses: string[] = [];
    let off = false;
    machineRpc.mockImplementation(request => {
        const home = areServerProfileIdentifiersEquivalent(request.serverId, otherServerId) ? other : focused;
        if (request.machineId !== home.machineId || (off && home === keeper)) return undefined;
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection: home.wire };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
            const { readMode } = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
            return DaemonPluginUiTargetedContributionsReadResponseSchema.parse(readMode === 'sourceDeclarations'
                ? { status: 'sourceDeclarations', pluginId, sourceDeclarations: [] }
                : { status: 'current', targetedSurfaceMounts: [], targetedContributions: { points: [],
                    target: { pluginId, occurrenceId: home.occurrenceId, sourceCustody: home.sourceCustody } } });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return DaemonPluginActionSchemasReadResponseSchema.parse({ ok: true, inputSchema: { type: 'object' } });
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
            presses.push(DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload).machineId);
            return { ok: true, result: null };
        }
        return undefined;
    });
    const readBytes = vi.fn(async () => new Uint8Array([1]));
    const reference = { blobId: '4a294370-7575-4e56-9220-ea2c06025f39', sizeBytes: 1, sha256: 'a'.repeat(64), mime: 'application/octet-stream' };
    const open = () => renderWithAppProviders(<AppShellPluginUiProjectionProvider><PluginSurfaceFocusEligibilityProvider active>
        <ArtifactBinaryBody artifactId="kept-letter" bodyVersion={2} name="Spring.letter" reference={reference} readBytes={readBytes} scope={scope} />
    </PluginSurfaceFocusEligibilityProvider></AppShellPluginUiProjectionProvider>);
    let screen = await open();
    const shown = () => JSON.stringify(screen.tree.toJSON());
    const settle = (check: () => void | Promise<void>) => waitForHomeGovernance(async () => { await flushHookEffects(); await check(); });
    const press = async () => { await act(async () => { await screen.tree.root.findByProps({ testID: 'check-again' }).props.onPress(); }); };
    const answer = () => screen.tree.root.findByProps({ testID: 'check-again' }).props.children;
    try {
        await settle(() => expect(shown()).toContain('The letter itself'));
        await settle(async () => { await press(); expect(answer()).toBe('The computer answered'); });
        expect(new Set(presses)).toEqual(new Set([keeper.machineId]));
        // Its computer goes away: the letter stays, a press is refused, and works again once the computer is back.
        off = true;
        await act(async () => { await account.publishMachines(keeperServerId, [keeper.machine(false)]); });
        await screen.unmount();
        screen = await open();
        await settle(() => expect(shown()).toContain('The letter itself'));
        await press();
        expect(answer()).toMatch(/^Refused/);
        off = false;
        presses.length = 0;
        await act(async () => { await account.publishMachines(keeperServerId, [keeper.machine(true)]); });
        await settle(async () => { await press(); expect(answer()).toBe('The computer answered'); });
        expect(new Set(presses)).toEqual(new Set([keeper.machineId]));
    } finally { await screen.unmount(); }
});
