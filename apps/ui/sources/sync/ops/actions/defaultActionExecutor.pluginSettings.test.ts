import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { PluginHostApiProvider } from '@happier-dev/plugin-ui/advanced';
import { useTriageSessionPullRequestWatchDefaultsV1 } from '../../../../../../packages/plugins/triage/src/sessions/useSessionPullRequestControls';
import { createPackageAssetArchiveV1, PluginAccountAvailabilityIntentReadResponseV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { PluginAccountSettingsMutationRequestV1Schema, PluginAccountSettingsValuesV1Schema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { projectPluginSettingsContributionV2, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { normalizePluginUiDestinationBindingV1, PluginUiSurfaceContextV1Schema } from '@happier-dev/protocol/plugins/ui';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

// Only Home HTTP, device credentials and disconnected sockets are replaced.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { act, renderHook } = await import('@/dev/testkit/hooks/renderHook');
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const { createAppPageActionHostApi: createPluginSurfaceActionHostApi } = await import('@/dev/testkit/harness/appPluginPage');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { getActiveServerAccountScope, captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => {
    clearPluginAccountAvailabilityProjection();
    await disconnectActiveServerConnection();
    await homes.reset();
});

describe('Plugin Settings through the default Account Action host', () => {
    it('admits the Triage Watch offer reader through its real captured plugin host only on explicit demand', async () => {
        const serverUrl = 'https://triage-watch-defaults.test';
        const serverId = await homes.addHome({ name: 'Watch defaults Home', serverUrl, serverIdentityId: 'srv_watch_defaults',
            accountId: 'alice', currentAccount: true });
        const home = homes.findByServerUrl(serverUrl);
        if (!home?.token) throw new Error('Missing Watch defaults credential');
        await restoreConnectionToActiveServer({ token: home.token });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing captured Watch defaults Account');
        const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-channels/manifest');
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
        // Availability's selected release is the declaration boundary. Unlike
        // bundled Agent preferences, Channels has no bundled-Agent fallback.
        const archive = createPackageAssetArchiveV1({ manifest, files: manifest.contributes.resources.flatMap(resource =>
            resource.kind === 'asset' && 'path' in resource ? [{ path: resource.path, bytes: new TextEncoder().encode('{}') }] : []) });
        if (!archive) throw new Error('Missing Channels package asset fixture');
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: { availabilityCursor: 1,
            materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id,
                response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1, packageAssets: [],
                    hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                    intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'enabled',
                        writableCollections: [], revision: 'intent-1' },
                    release: { ref: { pluginId: manifest.id, version: manifest.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: archive.descriptor }, uiArtifacts: [] }) }],
        } });
        expect(readPluginAccountAvailability(lifetime.scope).readCurrentSettingsDeclaration({ pluginId: manifest.id }).kind)
            .toBe('available');
        let reads = 0;
        let values: Record<string, unknown> = {
            'pr-watch-default-mode': 'address',
            'pr-watch-stop-when-merged': false, 'pr-watch-archive-after-merge': true,
        };
        let respondAfter: Promise<void> | undefined;
        homes.answer(serverId, '/v1/account/plugin-settings/happier.channels', { select: () => {
            reads += 1;
            return { ...(respondAfter ? { respondAfter } : {}),
                body: { status: 'present', revision: 7, content: { t: 'plain', v: { v: 1, values } } } };
        } });
        const sourceCustody = { kind: 'development', registeredRootId: 'triage-offer-fixture-root' } as const;
        const surface = createPluginSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'scm-pull-request' }, container: 'detailsTab' },
            accountEncryptionMode: 'plain', accountScope: lifetime.scope,
            targetedContributions: { target: { pluginId: 'happier.triage', occurrenceId: 'triage-offer-current', sourceCustody }, points: [] } });
        const requestSurface = PluginUiSurfaceContextV1Schema.parse({ pluginId: 'happier.triage',
            contributionId: 'scm-pull-request', surfaceId: 'triage-offer:session-1', sessionId: 'session-1',
            platform: 'web', channel: 'internal' });
        let current = true;
        const outcomes: unknown[] = [];
        const executor = createDefaultActionExecutor();
        const boundary = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            actionAccountLifetime: lifetime, invocationSurface: 'plugin',
            callerSourceCustody: sourceCustody,
            callerBinding: { pluginId: 'happier.triage', contributionLocalId: 'scm-pull-request',
                occurrenceId: 'triage-offer-current', sourceCustody },
            hostAction: { execute: async (action, input, context) => {
                const outcome = await executor.execute(action, input, context);
                outcomes.push(outcome);
                return outcome;
            }, context: { serverId, expectedAccountId: 'alice' } },
            isCurrent: () => current && lifetime.isCurrent() });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface, requestSurface,
            handleRequest: async (request, options) => {
                const response = await boundary.handleRequest(request, options);
                outcomes.push(response);
                return response;
            },
            installedMethods: boundary.installedMethods });
        const hook = await renderHook(({ enabled }) => useTriageSessionPullRequestWatchDefaultsV1(enabled), {
            initialProps: { enabled: false },
            wrapper: ({ children }) => React.createElement(PluginHostApiProvider, { hostApi: adapter.api }, children),
        });
        try {
            expect(reads).toBe(0);
            await expect(hook.getCurrent()()).resolves.toEqual({ kind: 'unavailable' });
            await hook.rerender({ enabled: true });
            expect(reads).toBe(0);
            expect(lifetime.isCurrent()).toBe(true);
            expect(adapter.api.version().methods).toContain('executeAction');
            let result: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>>> | undefined;
            await act(async () => { result = await hook.getCurrent()(); });
            expect(result, JSON.stringify(outcomes)).toEqual({ kind: 'ready', policy: { mode: 'address' } });
            expect(reads).toBe(1);
            values = {};
            await act(async () => { result = await hook.getCurrent()(); });
            expect(result).toEqual({ kind: 'ready', policy: { mode: 'notify' } });
            expect(reads).toBe(2);

            const anchor = 'happier.channels/settings/account/pull-request-watch/fields/pr-watch-archive-after-merge';
            const archiveInput = { anchor, target: { kind: 'home', serverId } };
            const settingsContext = { serverId, expectedAccountId: 'alice', surface: 'ui' as const };
            const governance = homeGovernanceProjectionFixture({ viewer: { accountId: 'alice', homeRole: 'owner', status: 'active' } });
            let policy = governance.policy;
            homes.answer(serverId, '/v1/home/governance/get', { select: input => ({
                body: (input as { projection?: string }).projection === 'session_defaults'
                    ? { homeDefaults: policy.sessionDefaults } : { ...governance, policy },
            }) });
            homes.answer(serverId, '/v1/home/policy/set', { select: input => {
                const change = input as { expectedRevision: number; sessionDefaults: typeof policy.sessionDefaults };
                expect(change.expectedRevision).toBe(policy.revision);
                policy = { ...policy, revision: policy.revision + 1, sessionDefaults: change.sessionDefaults };
                return { body: policy };
            } });
            const save = await executor.execute('settings.set', { ...archiveInput, value: true }, settingsContext);
            expect(save, JSON.stringify(save)).toMatchObject({ ok: true, result: { revision: 2, value: true } });
            expect(await executor.execute('settings.get', { anchor }, settingsContext))
                .toMatchObject({ ok: true, result: { unset: true, effective: { source: 'home', value: true } } });
            expect(await executor.execute('settings.reset', { ...archiveInput, expectedRevision: 2 }, settingsContext))
                .toMatchObject({ ok: true, result: { revision: 3, unset: true } });
            expect(await executor.execute('settings.get', { anchor }, settingsContext))
                .toMatchObject({ ok: true, result: { unset: true, effective: { source: 'default', value: false } } });
            expect(reads).toBe(6);
            let release!: () => void;
            respondAfter = new Promise<void>(resolve => { release = resolve; });
            const cancellation = new AbortController();
            const cancelled = hook.getCurrent()({ signal: cancellation.signal });
            const cancelledResult = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
            await vi.waitFor(() => expect(reads).toBe(7));
            cancellation.abort();
            release();
            await cancelledResult;
            respondAfter = new Promise<void>(resolve => { release = resolve; });
            const pending = hook.getCurrent()();
            await vi.waitFor(() => expect(reads).toBe(8));
            // Retire the actual captured Account, not only an unbound facade's
            // synthetic mount-current flag. Mounts carry their AbortSignal above.
            await disconnectActiveServerConnection();
            expect(lifetime.isCurrent()).toBe(false);
            release();
            // The host's typed refusal passes through to the reader (0f3732b2847), not a bare `unavailable`.
            await expect(pending).resolves.toEqual({
                kind: 'unavailable', failure: { code: 'plugin_settings_unavailable', requestId: expect.any(String) },
            });
            // A retired Account's own typed cause (`stale_surface`) is carried the same way.
            await expect(hook.getCurrent()()).resolves.toEqual({
                kind: 'unavailable', failure: { code: 'stale_surface', requestId: expect.any(String) },
            });
            expect(reads).toBe(8);
        } finally { current = false; await hook.unmount(); adapter.dispose(); boundary.dispose?.(); }
    });

    it('reads and changes bundled Claude Account preferences without a selected machine or Account-installed release', async () => {
        const serverUrl = 'https://bundled-settings-actions.test';
        const serverId = await homes.addHome({ name: 'Bundled Settings Home', serverUrl, serverIdentityId: 'srv_bundled_settings',
            accountId: 'alice', currentAccount: true });
        const home = homes.findByServerUrl(serverUrl);
        if (!home?.token) throw new Error('Missing bundled Settings Home credential');
        await restoreConnectionToActiveServer({ token: home.token });
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected applied bundled Settings Account');
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
            intentReads: [], materializations: [], snapshots: [], inventoryComplete: true } });
        const pluginId = 'happier.agent.claude';
        const path = `/v1/account/plugin-settings/${pluginId}`;
        let revision = 7;
        let values: Record<string, unknown> = { claudeUnifiedTerminalEnabled: false, claudeRemoteAgentSdkEnabled: true,
            claudeUnifiedTerminalWorkspaceTrust: 'ask_every_time' };
        homes.answer(serverId, path, { select: () => ({ body: { status: 'present', revision,
            content: { t: 'plain', v: { v: 1, values } } } }) });
        homes.answer(serverId, `POST ${path}`, { select: input => {
            const write = PluginAccountSettingsMutationRequestV1Schema.parse(input);
            expect(write.expectedRevision).toBe(revision);
            if (write.content?.t !== 'plain') throw new Error('Plain Account Settings required');
            values = PluginAccountSettingsValuesV1Schema.parse(write.content.v).values;
            return { body: { status: 'updated', revision: ++revision } };
        } });
        const executor = createDefaultActionExecutor();
        const input = { pluginId, scope: { kind: 'account' }, target: { kind: 'account' }, localId: 'claudeUnifiedTerminalEnabled' };
        const context = { serverId, expectedAccountId: 'alice', surface: 'ui' as const };
        const read = await executor.execute('plugins.settings.get', input, context);
        expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: { data: { value: false, revision: '7' } } });
        const write = await executor.execute('plugins.settings.set', { ...input, value: true, expectedRevision: '7' }, context);
        expect(write, JSON.stringify(write)).toMatchObject({ ok: true, result: { data: { revision: '8' } } });
        expect(values).toEqual({ claudeUnifiedTerminalEnabled: true, claudeRemoteAgentSdkEnabled: true,
            claudeUnifiedTerminalWorkspaceTrust: 'ask_every_time' });
        await homes.requireUiApproval(serverId, 'plugins.settings.set');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { 'plugins.settings.set': { approvalRequiredSurfaces: ['ui'] } } },
        } } } });
        // The person's own press is reviewed where they are; nothing waits in the Inbox for them.
        const review = vi.fn(async () => true);
        const reviewed = await createDefaultActionExecutor({ presentUserActionConfirmation: review }).execute('plugins.settings.set', {
            ...input, localId: 'claudeRemoteDebugEnabled', value: true, expectedRevision: '8',
        }, context);
        expect(reviewed, JSON.stringify(reviewed)).toMatchObject({ ok: true, result: { data: { revision: '9' } } });
        expect(review).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId: 'plugins.settings.set' }));
        expect(values.claudeRemoteDebugEnabled).toBe(true);
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 2,
            intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                availabilityCursor: 2, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
                intent: { pluginId, desiredVersion: '9.0.0', enabled: true, offlineUiHosting: 'enabled', writableCollections: [], revision: 'selected-release' },
                release: null, packageAssets: [], uiArtifacts: [],
            }) }], materializations: [], snapshots: [], inventoryComplete: true } });
        expect(await executor.execute('plugins.settings.get', input, context))
            .toMatchObject({ ok: false, errorCode: 'plugin_settings_unavailable' });
    });

    it('reveals the retained Codex Me value after resetting a scoped override', async () => {
        const serverUrl = 'https://released-codex-settings.test';
        const serverId = await homes.addHome({ name: 'Released Codex Settings Home', serverUrl,
            serverIdentityId: 'srv_released_codex_settings', accountId: 'alice', currentAccount: true });
        const home = homes.findByServerUrl(serverUrl);
        if (!home?.token) throw new Error('Missing released Codex Settings Home credential');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 1,
            content: { t: 'plain', v: { codexReasoningSummaries: 'enabled' } },
        } });
        await restoreConnectionToActiveServer({ token: home.token });
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected applied Codex Settings Account');
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
            intentReads: [], materializations: [], snapshots: [], inventoryComplete: true } });
        const path = '/v1/account/plugin-settings/happier.agent.codex';
        let revision = 7;
        let values: Record<string, unknown> = { codexCodeModeEnabled: 'off' };
        homes.answer(serverId, path, { select: () => ({ body: { status: 'present', revision,
            content: { t: 'plain', v: { v: 1, values } } } }) });
        homes.answer(serverId, `POST ${path}`, { select: input => {
            const write = PluginAccountSettingsMutationRequestV1Schema.parse(input);
            expect(write.expectedRevision).toBe(revision);
            if (write.content?.t !== 'plain') throw new Error('Plain Account Settings required');
            values = PluginAccountSettingsValuesV1Schema.parse(write.content.v).values;
            return { body: { status: 'updated', revision: ++revision } };
        } });
        const executor = createDefaultActionExecutor();
        const input = { anchor: 'happier.agent.codex/settings/account/agent-settings/fields/codexReasoningSummaries' };
        const context = { serverId, expectedAccountId: 'alice', surface: 'ui' as const };
        const failure = { ok: false as const, effectAttempted: false as const,
            errorCode: 'credential_scope_denied', error: 'The requester cannot open this Account record.' };
        expect(await executor.execute('settings.get', input, {
            ...context, isPluginSettingsIntentCurrent: () => { throw createActionExecuteFailureError(failure); },
        })).toMatchObject(failure);
        const inherited = { unset: true, effective: { source: 'member', value: 'enabled' } };
        expect(await executor.execute('settings.get', input, context))
            .toMatchObject({ ok: true, result: { ...inherited, revision: 7 } });
        expect(await executor.execute('settings.set', { ...input, value: 'disabled', expectedRevision: 7 }, context))
            .toMatchObject({ ok: true, result: { value: 'disabled', revision: 8, effective: { source: 'member', value: 'disabled' } } });
        expect(await executor.execute('settings.reset', { ...input, expectedRevision: 8 }, context))
            .toMatchObject({ ok: true, result: { ...inherited, revision: 9 } });
        expect(values).toEqual({ codexCodeModeEnabled: 'off' });
        expect(await executor.execute('settings.get', input, context))
            .toMatchObject({ ok: true, result: { ...inherited, revision: 9 } });
    });

    it('keeps source Settings current across unrelated registry generations while admitting fresh declaration changes', async () => {
        const serverUrl = 'https://source-settings-actions.test';
        const pluginId = 'acme.source-settings';
        const machineId = 'source-machine';
        const identity = 'srv_source_settings';
        const serverId = await homes.addHome({ name: 'Source Settings Home', serverUrl, serverIdentityId: identity,
            accountId: 'alice', currentAccount: true });
        const origin = { serverIdentityId: identity, sourceRef: { machineId, pluginId,
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' } } };
        // The real page can use Administration's sole admitted source without
        // persisting an explicit preference.
        const settings = { machineAdministrationSelectionsV1: { v: 1, pluginExecutionOriginsByPluginId: {} } };
        homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: settings } } });
        homes.answer(serverId, '/v1/machines', { body: [createPlainMachineRowFixture({ id: machineId, accountId: 'alice' })] });
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: {
            machine: createPlainMachineRowFixture({ id: machineId, accountId: 'alice' }),
        } });
        const definition = PluginSettingsContributionV2Schema.parse({ id: 'preferences', title: 'Preferences', scope: 'account',
            target: { kind: 'agent', agent: 'source-agent' }, fields: [
                { id: 'enabled', title: 'Enabled', schema: { type: 'boolean' } },
                { id: 'reviewMode', title: 'Review mode', schema: { type: 'string', enum: ['off', 'on'] },
                    levels: { scope: 'agent', places: ['team'] } },
            ] });
        const projectedSettings = projectPluginSettingsContributionV2({ pluginId, definition });
        let projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {}, actionsById: {}, resourcesById: {},
            settingsById: { [projectedSettings.id]: projectedSettings }, diagnostics: [], installedPackagesById: {
                [pluginId]: { id: pluginId, displayName: 'Source Settings', version: '1.0.0', enabled: true,
                    source: { kind: 'localPath', locator: 'source-root' }, occurrenceId: 'source-occurrence',
                    executionOrigin: origin, sourceCustody: origin.sourceRef.sourceCustody },
            }, familiesById: { pluginUi: { family: 'pluginUi', entriesById: { home: {
                id: 'home', pluginId, occurrenceId: 'source-occurrence', executionOrigin: origin,
                contributionKind: 'surfacePlacement', descriptorId: 'home',
                binding: normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'home', rendererId: 'home',
                    container: 'appPage', target: { kind: 'app' } }),
                target: { kind: 'app' }, renderer: { kind: 'hostedHtml', contributionId: 'home',
                    source: artifactHtmlBundleFromBodyV1('<p>Settings</p>'), requiredHostMethods: ['context'] },
                display: {}, headerActions: [], availability: { state: 'available', reason: 'available', diagnostics: [] },
            } } } } });
        let transportReady = false;
        const home = homes.findByServerUrl(serverUrl);
        if (!home?.token) throw new Error('Missing source Settings Home credential');
        const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: identity, accountId: 'alice',
            credentials: { token: home.token }, request: homes.request, configureSocket: socket => {
                vi.mocked(socket.connect).mockImplementation(() => {
                    if (transportReady) { socket.connected = true; for (const listener of socket.listeners('connect')) listener(); }
                    return socket;
                });
                vi.spyOn(socket, 'timeout').mockReturnValue(socket);
                vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
                    if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
                    if (!payload || typeof payload !== 'object' || !('method' in payload)
                        || payload.method !== `${machineId}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)
                        throw new Error('Account Settings must not call a daemon storage method');
                    return { ok: true, result: { protocolVersion: 1, projection } };
                });
            } });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
        const { createPluginUiExecutionOriginCandidatePublication, unionPluginUiProjections, readPluginUiExecutionOriginCandidates } = await import('@/sync/domains/plugins/ui/projectionUnion');
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
        const { resolveFreshPluginMachineExecutionOrigin } = await import('@/sync/domains/machines/administration/usePluginExecutionOriginSelection');
        const { loadDaemonMergedProjectionInputs, readCachedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing source Settings Account lifetime');
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now());
        const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
        storage.setState({ profileScope: lifetime.scope, settingsScope: lifetime.scope, settings: settingsParse(settings), settingsVersion: 1,
            isDataReady: true,
            machineListStatusByServerId: { [connection.home.id]: 'idle' } });
        storage.getState().applyMachines([machine], true, {
            sourceServerId: connection.home.id, sourceAccountId: lifetime.scope.accountId,
        });
        const readModel = () => unionPluginUiProjections([{ machineId, serverId: connection.home.id, serverIdentityId: identity,
            phase: 'current', interactionEnabled: true, projection: normalizePluginUiProjection(projection) }]).pluginUiProjection;
        const model = readModel();
        let currentModel = model;
        const candidates = createPluginUiExecutionOriginCandidatePublication();
        candidates.publish(model, [], [pluginId]);
        const publishCurrentSource = () => {
            currentModel = readModel();
            candidates.publish(currentModel, [], [pluginId]);
        };
        const invalidateProjection = () => publishMachineContributionRegistryProjectionInvalidation({ machineId, serverId: connection.home.id }, 'authority');
        const unpublish = publishCommittedAppShellPluginUiProjection(() => currentModel,
            id => currentModel ? candidates.getSnapshot().get(id) ?? null : null);
        try {
            const reader = readPluginAccountAvailability(lifetime.scope);
            expect(reader.readCurrentSettingsDeclaration({ pluginId })).toMatchObject({ kind: 'unavailable' });
            expect(resolveFreshPluginMachineExecutionOrigin({ pluginId, origin: null, reader, classifyRelease: reader.classifyRelease,
                ...readPluginUiExecutionOriginCandidates({ projection: model, pluginId }) }), 'Fresh source must be admitted before exercising Settings')
                .toMatchObject({ origin });
            transportReady = true;
            const declarations = await loadDaemonMergedProjectionInputs({ sections: 'complete', machineId, serverId: connection.home.id, accountLifetime: lifetime });
            expect(declarations?.pluginProjectionById[pluginId]?.editableSettingsGroups[0]?.fields[0]?.key,
                JSON.stringify(readCachedDaemonMergedProjectionCacheEntry({ machineId, serverId: connection.home.id }))).toBe('enabled');
            let revision = 7;
            let values: Record<string, unknown> = { enabled: false, reviewMode: 'off', unrelated: 'retained' };
            let withdrawOnRead = false;
            let advanceUnrelatedGenerationOnRead = false;
            const path = `/v1/account/plugin-settings/${pluginId}`;
            homes.answer(serverId, path, { select: () => {
                if (withdrawOnRead) currentModel = null;
                if (advanceUnrelatedGenerationOnRead) {
                    advanceUnrelatedGenerationOnRead = false;
                    projection = { ...projection, generation: projection.generation + 1 };
                    publishCurrentSource();
                }
                return { body: { status: 'present', revision, content: { t: 'plain', v: { v: 1, values } } } };
            } });
            homes.answer(serverId, `POST ${path}`, { select: input => {
                const write = PluginAccountSettingsMutationRequestV1Schema.parse(input);
                expect(write.expectedRevision).toBe(revision);
                if (write.content?.t !== 'plain') throw new Error('Plain Account Settings required');
                values = PluginAccountSettingsValuesV1Schema.parse(write.content.v).values;
                revision++;
                return { body: { status: 'updated', revision } };
            } });
            const executor = createDefaultActionExecutor();
            const input = { pluginId, scope: { kind: 'account' }, target: { kind: 'account' }, localId: 'enabled' };
            const context = { serverId: connection.home.id, expectedAccountId: 'alice', surface: 'ui' as const };
            const workInput = { anchor: `${pluginId}/settings/account/preferences/fields/reviewMode` };
            const workRead = await executor.execute('settings.get', workInput, context);
            expect(workRead, JSON.stringify(workRead)).toMatchObject({ ok: true, result: {
                anchor: workInput.anchor, revision: 7, value: 'off', effective: { source: 'member', value: 'off' },
            } });
            expect(await executor.execute('settings.get', {
                anchor: `${pluginId}/settings/account/preferences/fields/enabled`,
            }, context)).toMatchObject({ ok: false, errorCode: 'setting_not_found' });

            // A neighboring plugin changes the registry observation, not this
            // source's occurrence, authority or editable declaration.
            projection = { ...projection, generation: projection.generation + 1 };
            invalidateProjection();
            const write = await executor.execute('plugins.settings.set', { ...input, value: true, expectedRevision: '7' }, context);
            expect(write, JSON.stringify(write))
                .toMatchObject({ ok: true, result: { data: { target: { kind: 'account' }, revision: '8' } } });
            expect(values).toEqual({ enabled: true, reviewMode: 'off', unrelated: 'retained' });
            expect(await executor.execute('plugins.settings.get', input, context)).toMatchObject({ ok: true, result: { data: { value: true } } });
            publishCurrentSource();
            advanceUnrelatedGenerationOnRead = true;
            expect(await executor.execute('plugins.settings.set', { ...input, value: false, expectedRevision: '8' }, context))
                .toMatchObject({ ok: true, result: { data: { revision: '9' } } });
            expect(values).toEqual({ enabled: false, reviewMode: 'off', unrelated: 'retained' });

            // A real source edit publishes a new occurrence and its schema
            // together. A stale selection cannot borrow that fresh declaration.
            const changedDefinition = PluginSettingsContributionV2Schema.parse({ ...definition,
                fields: [
                    { id: 'enabled', title: 'Mode', schema: { type: 'string', enum: ['stable', 'preview'] } },
                    definition.fields[1],
                ] });
            const changedSettings = projectPluginSettingsContributionV2({ pluginId, definition: changedDefinition });
            projection = { ...projection, generation: projection.generation + 1,
                installedPackagesById: { ...projection.installedPackagesById,
                    [pluginId]: { ...projection.installedPackagesById[pluginId]!, occurrenceId: 'replacement-occurrence' } },
                settingsById: { [changedSettings.id]: changedSettings },
                familiesById: { pluginUi: { family: 'pluginUi', entriesById: {
                    home: { ...projection.familiesById.pluginUi!.entriesById.home!, occurrenceId: 'replacement-occurrence' },
                } } },
            };
            invalidateProjection();
            expect(await executor.execute('plugins.settings.set', { ...input, value: 'preview', expectedRevision: '9' }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_unavailable' });
            expect(revision).toBe(9);
            publishCurrentSource();
            expect(await executor.execute('plugins.settings.set', { ...input, value: true, expectedRevision: '9' }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_invalid_value' });
            expect(revision).toBe(9);
            expect(await executor.execute('plugins.settings.set', { ...input, value: 'preview', expectedRevision: '9' }, context))
                .toMatchObject({ ok: true, result: { data: { revision: '10' } } });
            expect(values).toEqual({ enabled: 'preview', reviewMode: 'off', unrelated: 'retained' });
            const workWrite = await executor.execute('settings.set', { ...workInput, value: 'on', expectedRevision: 10 }, context);
            expect(workWrite, JSON.stringify(workWrite)).toMatchObject({ ok: true, result: { revision: 11, value: 'on' } });
            expect(values).toEqual({ enabled: 'preview', reviewMode: 'on', unrelated: 'retained' });
            expect(await executor.execute('settings.reset', { ...workInput, expectedRevision: 10 }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_revision_conflict' });
            const workReset = await executor.execute('settings.reset', { ...workInput, expectedRevision: 11 }, context);
            expect(workReset, JSON.stringify(workReset)).toMatchObject({ ok: true, result: { revision: 12, unset: true } });
            expect(values).toEqual({ enabled: 'preview', unrelated: 'retained' });

            projection = { ...projection, installedPackagesById: { ...projection.installedPackagesById,
                [pluginId]: { ...projection.installedPackagesById[pluginId]!, enabled: false } } };
            publishCurrentSource();
            expect(await executor.execute('plugins.settings.set', { ...input, value: 'stable', expectedRevision: '12' }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_unavailable' });
            expect(revision).toBe(12);
            values = { ...values, reviewMode: 'on' };
            expect(await executor.execute('settings.reset', { ...workInput, expectedRevision: 12 }, context))
                .toMatchObject({ ok: true, result: { revision: 13, unset: true } });
            expect(values).toEqual({ enabled: 'preview', unrelated: 'retained' });
            expect(await executor.execute('settings.reset', { ...workInput, expectedRevision: 13 }, context))
                .toMatchObject({ ok: true, result: { revision: 13, unset: true } });
            projection = { ...projection, installedPackagesById: { ...projection.installedPackagesById,
                [pluginId]: { ...projection.installedPackagesById[pluginId]!, enabled: true } } };
            publishCurrentSource();
            withdrawOnRead = true;
            expect(await executor.execute('plugins.settings.set', { ...input, value: 'stable', expectedRevision: '13' }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_target_not_current' });
            expect(await executor.execute('plugins.settings.set', { ...input, value: 'stable', expectedRevision: '13' }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_unavailable' });
            expect(revision).toBe(13);
        } finally { unpublish(); vi.useRealTimers(); await connection.dispose(); }
    });
    it.each([false, true])('preserves default approval or executes the user-waived MCP operation (waived=%s)', async waived => {
        const serverUrl = 'https://plugin-settings-actions.test';
        const serverId = await homes.addHome({ name: 'Plugin Settings Home', serverUrl, serverIdentityId: 'srv_settings',
            accountId: 'alice', currentAccount: true });
        homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
        homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: waived ? { 'plugins.settings.set': ['mcp'] } : {} },
        } } } });
        const home = homes.findByServerUrl(serverUrl);
        if (!home?.token) throw new Error('Missing Settings Home credential');
        await restoreConnectionToActiveServer({ token: home.token });
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected applied Settings Account runtime');
        const pluginId = 'acme.settings';
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            availabilityCursor: 42, hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
            intent: { pluginId, desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'enabled', writableCollections: [], revision: 'intent-1' },
            release: {
                ref: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Settings fixture',
                    engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {
                        settings: [PluginSettingsContributionV2Schema.parse({ id: 'preferences', title: 'Preferences', scope: 'account',
                            target: { kind: 'plugin' }, fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' } }] })],
                    } },
                collectionContracts: [], uiSlots: [],
                packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
            }, packageAssets: [], uiArtifacts: [],
        });
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 42,
            intentReads: [{ pluginId, response }], materializations: [], snapshots: [], inventoryComplete: true } });
        let revision = 7;
        let values: Record<string, unknown> = { enabled: false, unrelated: 'retained' };
        const path = `/v1/account/plugin-settings/${pluginId}`;
        homes.answer(serverId, path, { select: () => ({ body: { status: 'present', revision,
            content: { t: 'plain', v: { v: 1, values } } } }) });
        homes.answer(serverId, `POST ${path}`, { select: input => {
            const write = PluginAccountSettingsMutationRequestV1Schema.parse(input);
            expect(write.expectedRevision).toBe(revision);
            if (!write.content || write.content.t !== 'plain') throw new Error('Plain Account must not fabricate encrypted Settings');
            values = PluginAccountSettingsValuesV1Schema.parse(write.content.v).values;
            revision += 1;
            return { body: { status: 'updated', revision } };
        } });
        const input = { pluginId, scope: { kind: 'account' }, target: { kind: 'account' }, localId: 'enabled' };
        const context = { serverId, expectedAccountId: 'alice', surface: 'mcp' as const };
        const executor = createDefaultActionExecutor();
        const read = await executor.execute('plugins.settings.get', input, context);
        expect(read, JSON.stringify(read))
            .toMatchObject({ ok: true, result: { data: { value: false, revision: '7' } } });
        const result = await executor.execute('plugins.settings.set', { ...input, value: true, expectedRevision: '7' },
            { ...context, actionRequestId: 'settings-write-1' });
        if (waived) {
            expect(result).toMatchObject({ ok: true, result: { data: { revision: '8' } } });
            expect(values).toEqual({ enabled: true, unrelated: 'retained' });
            clearPluginAccountAvailabilityProjection();
            expect(await executor.execute('plugins.settings.set', { ...input, value: false, expectedRevision: '8' }, context))
                .toMatchObject({ ok: false, errorCode: 'plugin_settings_unavailable' });
            expect(revision).toBe(8);
        } else {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            expect(values).toEqual({ enabled: false, unrelated: 'retained' });
            expect(revision).toBe(7);
        }
    });
});
