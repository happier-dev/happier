import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { createOwnerRecipientCensusBoundary } from '@/dev/testkit/harness/ownerRecipientCensusBoundary';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareSavedSecretResourceCreateInContext } from '@/sync/ops/settings/savedSecretResourceOperations';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { recognizesOwnedSavedSecretIdV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, type ProtocolComposableSchema } from '@happier-dev/plugin-sdk/protocol';
import { DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1, DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1, databaseConnectionSharedLoginResourceIdV1, databasePreparedReadOnlySecretResourceIdV1 } from '@happier-dev/database-protocol';
import { SavedSecretResourceMaterialSelectionV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretCreateInputV1Schema, SharedSavedSecretDeleteInputV1Schema, SharedSavedSecretGrantsSetInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { InternalTaskEditInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    HOSTED_ANALYTICS_CHANGED_EVENT_V1,
    HOSTED_ANALYTICS_WATCH_EVENT_V1,
    HostedAnalyticsChangedV1Schema,
    HostedAnalyticsWatchV1Schema,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { buildQualifiedPluginContributionKey} from '@happier-dev/protocol/plugins/contribution-key';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { DaemonPluginStructuredMessageActionExecuteRequestSchema } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { createDeferred, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { machinePluginStructuredMessageActionExecute, resetMachineProjectionReadsForTests } from '@/sync/ops/machineContributionRegistryProjection';
import { createPluginSurfaceAccountActionServices } from './pluginSurfaceAccountActionServices';
import { readReviewedDatabaseLoginShare } from './reviewedDatabaseLoginShare';
import type { PluginAccountAvailabilityIntentReadResponseV1 } from '@happier-dev/protocol/plugins/availability';
import { readMountedAccountTargetedContributions } from './mountedAccountTargetedContributions';
import { createBoundPluginSurfaceController } from './boundPluginSurfaceController';
import { resolveManifestTargetedContributions, type TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { projectPluginUiTargetedContributionsV1 } from '@happier-dev/protocol/plugins/ui/targetedContributions';
import type { PluginUiTargetedContributionsV1 } from '@happier-dev/protocol/plugins/ui';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import {
    DaemonPluginTargetedSourceDeclarationV1Schema,
    DaemonPluginUiTargetedContributionsReadRequestSchema,
    DaemonPluginUiResourceReadRequestSchema,
    DaemonPluginUiTargetedSurfaceMountV1Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

// The Machine RPC is the physical boundary. Manifest parsing, declaration
// merging, targeted admission, observation and handle currentness stay real.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

const inputSchema = defineProtocolObject({ id: defineProtocolString() }, { policy: 'closed' });
const resultSchema = defineProtocolObject({ accepted: defineProtocolLiteral(true) }, { policy: 'closed' });

it.each([false, true])('admits the current GitHub source in the Account Triage Session relation view (Machine pending=%s)', async machinePending => {
    const { PLUGIN_MANIFEST, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } = await import('@happier-dev/plugins-triage/manifest');
    const { GITHUB_PLUGIN } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
    const { indexTriageAdmittedSourcesV1 } = await import('../../../../../../packages/plugins/triage/src/corpus/configuration/accountDataSources');
    const manifests = [PLUGIN_MANIFEST, GITHUB_PLUGIN.manifest].map(value => {
        const parsed = ingestPluginManifestV2(value);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        return parsed.manifest;
    });
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://triage-source-view.test', accountId: 'alice' }], route: () => undefined });
    let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected Account lifetime');
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: manifests.filter(manifest => machinePending || manifest.id === PLUGIN_MANIFEST.id).map(manifest => ({ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: manifest, collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } })),
        } });
        machineRpc.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
            return { status: 'sourceDeclarations', pluginId: PLUGIN_MANIFEST.id, sourceDeclarations: manifests.map(manifest => ({
                occurrenceId: `${manifest.id}:machine`, sourceCustody: { kind: 'development', registeredRootId: `/plugins/${manifest.id}` },
                manifest: { id: manifest.id, contributes: { actions: manifest.contributes.actions,
                    pluginContributionPoints: [], targetedPluginContributions: manifest.contributes.targetedPluginContributions,
                    ui: { renderers: manifest.contributes.ui.renderers } } },
            })) };
        });
        owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: PLUGIN_MANIFEST.id, occurrenceId: 'account-triage',
            accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true,
            isMachineAvailable: () => !machinePending,
            machine: { machineId: 'session-machine', serverId: lifetime.scope.serverId }, execute: async () => null });
        const observation = owner.services.targetedContributions.observeForSelf(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated() {} });
        try {
            const snapshot = await observation.readCurrent();
            expect(snapshot.contributions.map(row => row.contributor.pluginId)).toContain(GITHUB_PLUGIN.manifest.id);
            expect([...indexTriageAdmittedSourcesV1(snapshot.contributions).values()].map(row => row.contributor.pluginId)).toContain(GITHUB_PLUGIN.manifest.id);
            if (machinePending) expect(machineRpc).not.toHaveBeenCalled();
        } finally { observation.dispose(); }
    } finally { await owner?.dispose(); machineRpc.mockReset(); resetMachineProjectionReadsForTests(); await home.dispose(); }
});
const protocol = defineContributionProtocol({ id: 'external-source', version: 1, operations: {
    inspect: { required: true, input: { kind: 'protocolDefined', schema: inputSchema }, resultSchema,
        action: { surfaces: ['plugin'], dangerLevel: 'safe' } },
} });
const target = definePlugin({ id: 'example.account-target', version: '1.0.0',
    contributionPoints: { sources: protocol.point() } });
const source = definePlugin({ id: 'example.machine-source', version: '1.0.0', actions: {
    inspect: { title: 'Inspect', surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' },
        inputSchema, resultSchema, run: async () => ({ accepted: true as const }) },
}, contributesTo: { 'example.account-target': { sources: {
    personal: protocol.contribute({ operations: { inspect: protocol.operations.inspect.bind('inspect') } }),
} } } });

it('hydrates Account surface Actions only for the current Machine occurrence after re-enable', async () => {
    const home = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: 'https://surface-recovery.test', accountId: 'alice' }],
        route: () => undefined,
    });
    let unmount: (() => Promise<void>) | undefined;
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected Account lifetime');
        const parsed = ingestPluginManifestV2(target.manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        const manifest = parsed.manifest;
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: manifest.id, version: manifest.version }, normalizedManifest: manifest,
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }],
        } });
        const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(manifest.id);
        if (selected.kind !== 'available' || selected.sourceCustody.kind !== 'account_release') throw new Error('Expected Account target');
        const accountOrigin = { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
        const machineTarget = (occurrenceId: string) => ({
            pluginId: manifest.id, occurrenceId, sourceCustody: { kind: 'development', registeredRootId: 'surface-recovery' },
        } as const);
        let daemonOccurrence = 'before-disable';
        const callers: string[] = [];
        machineRpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                callers.push(...request.payload.callers.map((caller: { occurrenceId: string }) => caller.occurrenceId));
                return { protocolVersion: 1, projection: { v: 2, generation: 1 } };
            }
            const payload = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
            const response = payload.readMode === 'sourceDeclarations'
                ? { status: 'sourceDeclarations', pluginId: manifest.id, sourceDeclarations: [] }
                : { status: 'current', targetedContributions: { target: machineTarget(daemonOccurrence), points: [] }, targetedSurfaceMounts: [] };
            return request.decodeResult(response);
        });
        const { useMountedTargetedContributions } = await import('./mountedTargetedContributions');
        let disabled = false;
        let selectedOccurrence = daemonOccurrence;
        const mounted = await renderHook(() => useMountedTargetedContributions({
            accountLifetime: lifetime, accountExecutionOrigin: accountOrigin,
            machineId: 'machine-1', serverId: lifetime.scope.serverId, pluginId: manifest.id,
            mountedOccurrenceId: selected.custodyId, machineTarget: machineTarget(selectedOccurrence),
            enabled: true, disabledByAvailability: disabled,
        }));
        unmount = mounted.unmount;
        await vi.waitFor(() => expect(mounted.getCurrent().projectionInputs?.pluginProjectionV2?.generation).toBe(1));
        expect(mounted.getCurrent().phase).toBe('ready');
        expect(callers).toEqual(['before-disable']);

        disabled = true;
        await mounted.rerender();
        daemonOccurrence = 'after-enable';
        disabled = false;
        await mounted.rerender();
        await flushHookEffects({ cycles: 3, turns: 2 });
        expect(mounted.getCurrent().phase).toBe('loading');
        expect(callers).toEqual(['before-disable']);

        selectedOccurrence = daemonOccurrence;
        await mounted.rerender();
        await vi.waitFor(() => expect(mounted.getCurrent().projectionInputs?.pluginProjectionV2?.generation).toBe(1));
        expect(mounted.getCurrent().phase).toBe('ready');
        expect(callers).toEqual(['before-disable', 'after-enable']);
        expect(mounted.getCurrent().targetedContributions?.target.occurrenceId).toBe(selected.custodyId);
    } finally {
        await unmount?.();
        machineRpc.mockReset();
        resetMachineProjectionReadsForTests();
        await home.dispose();
    }
});

const readSetInput = defineProtocolObject({ sessionIds: defineProtocolArray(defineProtocolString()) }, { policy: 'closed' });
const readSetResult = defineProtocolObject({ accepted: defineProtocolArray(defineProtocolString()) }, { policy: 'closed' });
const readSetProtocol = defineContributionProtocol({ id: 'session-read-source', version: 1, operations: {
    readSessions: { required: true, input: { kind: 'protocolDefined', schema: readSetInput }, resultSchema: readSetResult,
        action: { surfaces: ['plugin'], dangerLevel: 'safe' } },
} });
const readSetTarget = definePlugin({ id: 'example.read-set-target', version: '1.0.0',
    contributionPoints: { sources: readSetProtocol.point() } });
const readSetSource = definePlugin({ id: 'example.read-set-source', version: '1.0.0', actions: {
    'read-sessions': { title: 'Read Sessions', surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' }, readOnly: true,
        sessionTarget: { field: 'sessionIds.*', cardinality: 'many' }, inputSchema: readSetInput, resultSchema: readSetResult,
        run: async input => ({ accepted: input.sessionIds }) },
}, contributesTo: { 'example.read-set-target': { sources: {
    personal: readSetProtocol.contribute({ operations: { readSessions: readSetProtocol.operations.readSessions.bind('read-sessions') } }),
} } } });

describe('mounted Account Growth History row reads', () => {
    it('sends exact IDs to the signed Home and continues to page through other rows', async () => {
        const selected = { kind: 'crawlPage', id: 'crawl/selected', value: { crawlId: 'crawl', page: { title: 'Selected page' } } };
        const paged = { kind: 'crawlPage', id: 'crawl/paged', value: { crawlId: 'crawl', page: { title: 'Paged result' } } };
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://placed-history.test', accountId: 'alice' }],
            route: request => {
                if (request.path !== '/v1/growth/sites/site%2Fone/rows') return undefined;
                if (request.accountId !== 'alice') return Response.json({ error: 'invalid_token' }, { status: 401 });
                if (request.method === 'POST' && request.headers.get('content-type') === 'application/json') {
                    expect(request.body).toEqual({ kind: 'crawlPage', ids: [selected.id, 'crawl/missing'] });
                    expect(request.url.search).toBe('');
                    return Response.json({ rows: [selected] });
                }
                if (request.method === 'GET') {
                    const query = request.url.searchParams;
                    if (query.get('kind') === 'crawlPage' && query.get('take') === '1'
                        && query.get('afterId') === 'crawl/earlier' && query.get('idPrefix') === 'crawl/') {
                        return Response.json({ rows: [paged] });
                    }
                }
                return Response.json({ error: 'invalid-params' }, { status: 400 });
            },
        });
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: 'happier.seo', occurrenceId: 'site-history',
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true, execute: async () => null });
            const placement = owner.services.growthPlacement;
            if (!placement?.listSiteRows) throw new Error('Expected mounted Growth History service');
            await expect(placement.listSiteRows('site/one', 'crawlPage', {
                take: 1, afterId: 'crawl/earlier', idPrefix: 'crawl/',
            })).resolves.toEqual([paged]);
            await expect(placement.listSiteRows('site/one', 'crawlPage', { ids: [selected.id, 'crawl/missing'] })).resolves.toEqual([selected]);
        } finally {
            await owner?.dispose();
            await home.dispose();
        }
    });
});

describe('Account Action targeted-contribution services', () => {
    it('ends native build observation when the Account invocation is disposed', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-native-observation.test', accountId: 'alice' }], route: () => undefined });
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: target.manifest.id, occurrenceId: 'native-build',
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true, execute: async () => null });
            const waiting = owner.services.machineProvisioners.waitForNativeObservation();
            const cancelled = expect(waiting).rejects.toMatchObject({ code: 'cancelled' });
            await owner.dispose();
            await cancelled;
        } finally { await owner?.dispose(); await home.dispose(); }
    });

    it('leases only privately bound managed credentials and zeros them when the Account invocation settles', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-bootstrap-lease.test', accountId: 'alice' }], route: () => undefined });
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        const bootstrap = new TextEncoder().encode('bootstrap-private-fixture');
        const guest = new TextEncoder().encode('guest-private-fixture');
        let admissions = 0;
        let current = true;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: target.manifest.id, occurrenceId: 'private-lease',
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => current,
                managedBootstrapCredential: { role: 'acquire', isCurrent: () => { admissions++; return current; },
                    readBootstrapCredential: async () => bootstrap, readGuestHostCredential: async () => guest },
                execute: async () => null });
            const service = owner.services.machineProvisioners;
            const lease = await service.materializeBootstrapCredential({ kind: 'bytes' });
            expect(lease).toMatchObject({ kind: 'bytes', bytes: new TextEncoder().encode('bootstrap-private-fixture') });
            const guestLease = await service.materializeGuestHostCredential();
            expect(guestLease.bytes).toBe(guest);
            expect(owner.redactDiagnosticText('bootstrap-private-fixture guest-private-fixture')).toBe('[REDACTED] [REDACTED]');
            expect(admissions).toBe(2);
            await expect(service.materializeBootstrapCredential({ kind: 'file' })).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
            await expect(service.materializeNativeCredentialHeaders({ bindingKey: 'other' }))
                .resolves.toEqual({ ok: false, code: 'native_credential_binding_unavailable' });
            current = false;
            await expect(service.materializeGuestHostCredential()).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
            expect(bootstrap.some(value => value !== 0)).toBe(true);
            await owner.dispose();
            expect(bootstrap).toEqual(new Uint8Array(bootstrap.length));
            expect(guest).toEqual(new Uint8Array(guest.length));
            expect(machineRpc).not.toHaveBeenCalled();
        } finally { await owner?.dispose(); machineRpc.mockReset(); await home.dispose(); }
    });

    it('joins pending private credential acquisition before finishing Account disposal', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-bootstrap-pending.test', accountId: 'alice' }], route: () => undefined });
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        const started = createDeferred<void>();
        const pending = createDeferred<Uint8Array>();
        const material = new Uint8Array([7, 8, 9]);
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: target.manifest.id, occurrenceId: 'pending-lease',
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true,
                managedBootstrapCredential: { role: 'bootstrap', isCurrent: () => true,
                    readBootstrapCredential: () => { started.resolve(); return pending.promise; } }, execute: async () => null });
            const acquisition = owner.services.machineProvisioners.materializeBootstrapCredential({ kind: 'bytes' });
            const rejected = expect(acquisition).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
            await started.promise;
            let disposed = false;
            const disposal = Promise.resolve(owner.dispose()).then(() => { disposed = true; });
            await Promise.resolve();
            expect(disposed).toBe(false);
            pending.resolve(material);
            await rejected;
            await disposal;
            expect(material).toEqual(new Uint8Array(3));
        } finally { pending.resolve(material); await owner?.dispose(); await home.dispose(); }
    });

    const trackerCopyAttemptId = 'c0a28707-f458-4075-a12f-8466abf45f43';
    it.each([
        { kind: 'refused', id: trackerCopyAttemptId },
        { kind: 'bind', id: trackerCopyAttemptId, entryRef: {
            source: { pluginId: 'example.tracker', localId: 'issues' }, kindId: 'issue', collisionScope: 'repo', entryId: '1',
        } },
    ] as const)('records Copy $kind after Stop while other Task edits stay canceled', async trackerCopy => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://stopped-copy.test', accountId: 'alice' }],
            route: () => undefined });
        const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-triage/manifest');
        const caller = new AbortController();
        const settlement = new AbortController();
        const execute = vi.fn(async (_action, value, options: { signal: AbortSignal; isCurrent(): boolean }) => {
            options.signal.throwIfAborted();
            if (!options.isCurrent()) throw new Error('The Account invocation retired');
            return { status: 'applied', todo: value };
        });
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        try {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected Account lifetime');
            owner = createPluginSurfaceAccountActionServices({
                surface: 'ui', pluginId: PLUGIN_MANIFEST.id, occurrenceId: 'copy-job',
                accountLifetime, signal: caller.signal, isCurrent: () => true, execute,
                ...{ taskEditSettlementSignal: settlement.signal },
            });
            const edit = owner.services.actions.execute;
            const receipt = InternalTaskEditInputSchema.parse({ taskId: 'task', expectedVersion: 1, trackerCopy });
            const titleEdit = InternalTaskEditInputSchema.parse({ taskId: 'task', fields: { title: 'Edited' } });
            caller.abort();
            await expect(edit('tasks.internal.edit', titleEdit)).rejects.toMatchObject({
                code: 'plugin_action_generation_retired',
            });
            await expect(edit('tasks.internal.edit', receipt)).resolves.toMatchObject({ status: 'applied', todo: receipt });
            settlement.abort();
            await expect(edit('tasks.internal.edit', receipt)).rejects.toMatchObject({ code: 'plugin_action_generation_retired' });
            expect(execute).toHaveBeenCalledTimes(1);
        } finally { await owner?.dispose(); await home.dispose(); }
    });

    it('exposes the shared HTTP service in a zero-Machine Account invocation', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://portable-account-http.test', accountId: 'alice' }],
            route: request => request.path === '/vendor/public' ? new Response('portable', { status: 200 }) : undefined });
        let service: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            service = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: target.manifest.id, occurrenceId: 'portable-http',
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true,
                execute: async () => null });
            expect(service.services.http).toBeDefined();
            const response = await service.services.http!.request({ url: 'https://portable-account-http.test/vendor/public', redirect: 'error' });
            expect(response.status).toBe(200);
            expect(new TextDecoder().decode(response.body)).toBe('portable');
            expect(machineRpc).not.toHaveBeenCalled();
        } finally { service?.dispose(); machineRpc.mockReset(); await home.dispose(); }
    });

    it('gives the existing login only to reviewed Teams with settled connection grants', async () => {
        let saved: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse> | undefined;
        let revision = 0;
        let teams: string[] = [];
        let damaged = false;
        const sourceId = 'original-database-login';
        const sourceRef = formatSharedSavedSecretRefV1(sourceId);
        const connectionString = 'postgresql://writer:db-password@database.test/checkout';
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://existing-database-login.test', accountId: 'alice' }],
            route: request => {
                if (request.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                    expect(saved).toBeUndefined();
                    saved = SharedSavedSecretCreateInputV1Schema.parse(request.body);
                    expect(saved).toMatchObject({ accountGrants: [], teamGrants: [], groupGrants: [] });
                    return Response.json({ resourceId: saved.resourceId, revision: ++revision });
                }
                if (request.path === '/v1/account/saved-secrets/resources/materials') {
                    const id = request.url.searchParams.get('resourceId');
                    if (id === sourceId) return Response.json({ resources: [{
                        resourceId: sourceId, encryptionMode: 'plain', recipientEnvelope: null,
                        storedContent: { t: 'plain', v: { v: 1, name: 'Original login', kind: 'other', value: connectionString } },
                        entry: { ref: sourceRef, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'alice',
                            encryptionMode: 'plain', name: 'Original login', kind: 'other', revision: 1, materialStatus: 'ready',
                            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    }] });
                    if (!saved) return Response.json({ resources: [] });
                    expect(id).toBe(saved.resourceId);
                    if (damaged) return Response.json({ resources: [{ entry: { materialStatus: 'resource_corrupt', relationship: 'owner',
                        repair: { kind: 'delete_resource', resourceId: saved.resourceId, expectedRevision: revision } } }] });
                    return Response.json({ resources: [{ resourceId: saved.resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                        storedContent: saved.storedContent, entry: { ref: 'happier:shared-secret:v1:' + saved.resourceId,
                            source: 'shared_resource', relationship: 'owner', ownerAccountId: 'alice', encryptionMode: 'plain',
                            name: saved.displayName, kind: saved.kind, revision, materialStatus: 'ready',
                            audience: { accounts: [], teams: teams.map(teamId => ({ kind: 'team', teamId, name: teamId })), groups: [] },
                            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] });
                }
                if (request.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.grants.set']) {
                    const grant = SharedSavedSecretGrantsSetInputV1Schema.parse(request.body);
                    expect(grant).toMatchObject({ resourceId: saved?.resourceId, expectedRevision: revision, accountGrants: [], groupGrants: [] });
                    teams = grant.teamGrants;
                    return Response.json({ resourceId: grant.resourceId, revision: ++revision });
                }
                return undefined;
            } });
        const services: ReturnType<typeof createPluginSurfaceAccountActionServices>[] = [];
        try {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected Account lifetime');
            const action = { pluginId: DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1.pluginId, localId: DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1.localId };
            const inputFor = (teamGrants: string[]) => ({ target: { ownerAccountId: 'alice', connectionId: 'existing-database' },
                id: DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1.secretId, purpose: DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_V1.purpose,
                audience: { teamGrants } });
            const bind = (teamGrants: string[]) => {
                const input = inputFor(teamGrants);
                const review = readReviewedDatabaseLoginShare(action, { action, input }, input, 'alice');
                const service = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: action.pluginId,
                    occurrenceId: 'database-account', accountLifetime, signal: new AbortController().signal, isCurrent: () => true,
                    reviewedDatabaseLoginShare: review, execute: async () => null });
                services.push(service);
                return service.services.secrets!.databaseLoginShare!;
            };
            const input = inputFor(['engineering']);
            expect(readReviewedDatabaseLoginShare(action, { action, input }, inputFor(['finance']), 'alice')).toBeUndefined();
            expect(readReviewedDatabaseLoginShare(action, { action, input }, input, 'machine-owner')).toBeUndefined();

            const initial = bind(['engineering', 'finance']);
            const login = { label: 'Database', sourceRef };
            const { ref } = await initial.prepare(login);
            expect(ref).toBe(formatSharedSavedSecretRefV1(databaseConnectionSharedLoginResourceIdV1('alice', 'existing-database')));
            expect(teams).toEqual([]);
            await expect(bind(['engineering']).prepare(login)).resolves.toEqual({ ref });
            await expect(initial.share({ ref, teamGrants: ['research'] })).rejects.toMatchObject({ code: 'plugin_secret_save_not_admitted' });
            await initial.share({ ref, teamGrants: ['engineering'] });
            expect(teams).toEqual(['engineering']);

            const extended = bind(['engineering', 'research']);
            await expect(extended.prepare({ ...login, sourceRef: ref })).resolves.toEqual({ ref });
            await extended.share({ ref, teamGrants: ['engineering', 'research'] });
            expect(teams).toEqual(['engineering', 'research']);
            damaged = true;
            await expect(extended.prepare({ ...login, sourceRef: ref })).rejects.toMatchObject({ code: 'resource_corrupt' });
            expect(revision).toBe(3);
        } finally {
            for (const service of services) service.dispose();
            await home.dispose();
        }
    });

    it.each([
        'publishes only settled Team grants',
        'reuses a private candidate and replaces a withdrawn password',
    ])('reviewed read-only login %s', async scenario => {
        let saved: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse> | undefined;
        let revision = 0;
        let teams: string[] = [];
        const catalogs = new Set([
            '/v1/account/entity-rows/mcp', '/v1/account/entity-rows/acp', '/v1/account/entity-rows/remote-hosts',
            '/v1/account/entity-rows/provider-connections', '/v1/account/entity-rows/connected-accounts/configurations',
            '/v1/account/entity-rows/connected-accounts/purposes', '/v1/account/entity-rows/prompt-library/registry-sources',
            '/v1/account/entity-rows/notification-channels',
        ]);
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://reviewed-database-login.test',
            serverIdentityId: 'srv_reviewed_database_login', accountId: 'alice' }],
            route: request => {
                if (request.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                    expect(saved).toBeUndefined();
                    saved = SharedSavedSecretCreateInputV1Schema.parse(request.body);
                    revision = 1;
                    return Response.json({ resourceId: saved.resourceId, revision });
                }
                if (request.path === '/v1/account/saved-secrets/resources/materials') {
                    if (!saved) return Response.json({ error: 'resource_not_found' }, { status: 404 });
                    expect(request.url.searchParams.get('resourceId')).toBe(saved.resourceId);
                    return Response.json({ resources: [{ resourceId: saved.resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                        storedContent: saved.storedContent, entry: { ref: 'happier:shared-secret:v1:' + saved.resourceId,
                            source: 'shared_resource', relationship: 'owner', ownerAccountId: 'alice', encryptionMode: 'plain', name: saved.displayName,
                            kind: saved.kind, revision, materialStatus: 'ready',
                            audience: { accounts: [], teams: teams.map(teamId => ({ kind: 'team', teamId, name: teamId })), groups: [] },
                            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] });
                }
                if (request.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.grants.set']) {
                    const grant = SharedSavedSecretGrantsSetInputV1Schema.parse(request.body);
                    expect(grant).toMatchObject({ resourceId: saved?.resourceId, expectedRevision: revision, accountGrants: [], groupGrants: [] });
                    teams = grant.teamGrants;
                    return Response.json({ resourceId: grant.resourceId, revision: ++revision });
                }
                if (request.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete']) {
                    const deletion = SharedSavedSecretDeleteInputV1Schema.parse(request.body);
                    expect(deletion).toMatchObject({ resourceId: saved?.resourceId, expectedRevision: revision, onlyIfUnshared: true });
                    expect(teams).toEqual([]);
                    saved = undefined;
                    return Response.json({ resourceId: deletion.resourceId });
                }
                if (request.path === PROFILE_ROWS_ROUTE_V1) {
                    return Response.json({ status: 'listed', rows: [], diagnostics: [], nextCursor: null, complete: true,
                        transferControl: { status: 'absent' }, referenceGuardRevision: 3 });
                }
                if (request.path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
                if (request.path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
                if (request.path === '/v1/machines/presets/list') return Response.json({ kind: 'listed', presets: [] });
                if (request.path === '/v1/machines/managed/actions/list') return Response.json({ machines: [] });
                if (catalogs.has(request.path)) return Response.json({ status: 'absent' });
                return undefined;
            } });
        const services: ReturnType<typeof createPluginSurfaceAccountActionServices>[] = [];
        try {
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected Account lifetime');
            const review = { target: { ownerAccountId: 'alice', connectionId: 'project-database' }, machineId: 'shared-machine',
                principals: ['analytics', 'finance'].map(teamId => ({ kind: 'team' as const, teamId })) };
            const bind = (stop?: true) => {
                const service = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1.pluginId,
                    occurrenceId: 'database-account', accountLifetime, signal: new AbortController().signal, isCurrent: () => true,
                    reviewedDatabaseReadOnlyShare: stop ? { ...review, principals: [], stop } : review, execute: async () => null });
                services.push(service);
                return service.services.secrets!.databaseReadOnlyShare!;
            };
            const writer = { connectionString: 'postgresql://writer:writer-private@database.test/checkout' };
            const initial = bind();
            const candidate = await initial.prepare(writer);
            expect(candidate).toMatchObject({
                ref: formatSharedSavedSecretRefV1(databasePreparedReadOnlySecretResourceIdV1('alice', 'project-database')),
                created: true,
            });
            expect(saved).toMatchObject({ teamGrants: [], accountGrants: [], groupGrants: [], encryptionMode: 'plain' });
            const stored = saved?.storedContent;
            if (stored?.t !== 'plain' || stored.v.v !== 1 || typeof stored.v.value !== 'string') throw new Error('Expected a private login');
            const login = new URL(stored.v.value);
            expect(login.username).toBe(candidate.username);
            expect(login.password).toMatch(/^[a-f0-9]{64}$/);
            expect(JSON.stringify(candidate)).not.toContain(login.password);
            expect(services[0]!.redactDiagnosticText(login.password)).toBe('[REDACTED]');
            await expect(bind().prepare(writer)).resolves.toEqual({ ...candidate, created: false });
            if (scenario === 'publishes only settled Team grants') {
                await expect(initial.share({ ref: candidate.ref, teamGrants: ['research'] })).rejects.toMatchObject({ code: 'plugin_secret_save_not_admitted' });
                await initial.share({ ref: candidate.ref, teamGrants: ['analytics'] });
                expect(teams).toEqual(['analytics']);
            } else {
                await expect(initial.finishWithdrawal({ ref: candidate.ref })).resolves.toBe(false);
                await expect(initial.provision({ ref: candidate.ref, retire: true })).rejects.toMatchObject({ code: 'plugin_secret_save_not_admitted' });
                await bind(true).withdraw({ ref: candidate.ref });
                await expect(initial.share({ ref: candidate.ref, teamGrants: ['analytics'] })).rejects.toMatchObject({ code: 'resource_changed' });
                expect(teams).toEqual([]);
                const requestCount = home.httpRequests.length;
                const recovered = await bind().prepare(writer).catch((error: unknown) => ({
                    error,
                    requests: home.httpRequests.slice(requestCount).map(({ method, path }) => [method, path]),
                }));
                expect(recovered).toEqual(candidate);
                const replacement = saved?.storedContent;
                if (replacement?.t !== 'plain' || replacement.v.v !== 1) throw new Error('Expected a replacement private login');
                expect(new URL(replacement.v.value).password).not.toBe(login.password);
                await expect(bind().prepare(writer)).resolves.toEqual({ ...candidate, created: false });
            }
        } finally { await Promise.all(services.map(service => service.dispose())); await home.dispose(); }
    });

    it.each([
        { kind: 'read-only', retry: 'same key' },
        { kind: 'read-only', retry: 'replacement key' },
        { kind: 'existing', retry: 'replacement key' },
    ] as const)('reopens the $kind login after a lost answer with the $retry', async ({ kind, retry }) => {
        const accountId = 'alice';
        const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
        const target = { ownerAccountId: accountId, connectionId: 'recovery-database' };
        const earlierSecret = new Uint8Array(32).fill(54);
        const replacementSecret = new Uint8Array(32).fill(55);
        const recovery = retry === 'replacement key' ? await createRotatedRecoveryAccountFixture({
            homeId, accountId, previousSecret: earlierSecret, currentSecret: replacementSecret,
        }) : undefined;
        const earlier = await Encryption.create(earlierSecret);
        const [ownerKey] = await earlier.readSavedSecretOwnerKeys();
        if (!ownerKey) throw new Error('Expected the original Account key');
        const legacyId = kind === 'read-only' ? databasePreparedReadOnlySecretResourceIdV1(accountId, target.connectionId)
            : databaseConnectionSharedLoginResourceIdV1(accountId, target.connectionId);
        const sourceId = 'original-recovery-database-login';
        const sourceRef = formatSharedSavedSecretRefV1(sourceId);
        const saved = new Map<string, ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>>();
        const queriedIds = new Set<string>();
        const writer = { connectionString: 'postgresql://writer:writer-private@database.test/checkout' };
        const prepare = async (afterRecovery: boolean, repeat = false) => {
            const rotated = afterRecovery ? recovery : undefined;
            const recipientCensus = createOwnerRecipientCensusBoundary({ homeId, accountId,
                recoverySecret: rotated ? replacementSecret : earlierSecret });
            const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://recovery-database.test',
                serverIdentityId: homeId, accountId, accountMode: 'e2ee',
                credentials: { token: createServedHomeAccountToken(accountId, true),
                    secret: encodeBase64(rotated ? replacementSecret : earlierSecret, 'base64url'),
                    ...(rotated ? { recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey } : {}) },
                ...(rotated ? { encryptionCurrentness: () => rotated.currentness } : {}) }],
                route: request => {
                    if (request.path + request.url.search === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH) {
                        return recipientCensus({ body: JSON.stringify(request.body) });
                    }
                    if (request.path === ACCOUNT_RECOVERY_HISTORY_PATH_V1 && rotated) return Response.json(rotated.historyResponse);
                    if (request.path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']) {
                        const created = SharedSavedSecretCreateInputV1Schema.parse(request.body);
                        expect(saved.has(created.resourceId)).toBe(false);
                        saved.set(created.resourceId, created);
                        return Response.json({ resourceId: created.resourceId, revision: 1 });
                    }
                    if (request.path === '/v1/account/saved-secrets/resources/envelope-census') {
                        const resourceId = request.url.searchParams.get('resourceId');
                        expect(saved.has(resourceId!)).toBe(true);
                        return Response.json({ resourceId, revision: 1, nextCursor: null, recipients: [{
                            account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
                            envelopeStatus: 'prepared', readiness: { status: 'available', contentPublicKey: encodeBase64(earlier.contentDataKey, 'base64'),
                                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(earlier.contentDataKey) },
                        }] });
                    }
                    if (request.path !== '/v1/account/saved-secrets/resources/materials') return undefined;
                    const query = Object.fromEntries([...new Set(request.url.searchParams.keys())].map(key => {
                        const values = request.url.searchParams.getAll(key);
                        return [key, values.length === 1 ? values[0] : values];
                    }));
                    const selection = SavedSecretResourceMaterialSelectionV1Schema.safeParse(query);
                    if (!selection.success) return Response.json({ error: 'invalid_params' }, { status: 400 });
                    const { resourceId, resourceIds, expectedRevision } = selection.data;
                    const ids = resourceIds ?? (resourceId ? [resourceId] : []);
                    for (const id of ids) queriedIds.add(id);
                    if (resourceId && expectedRevision !== undefined) {
                        if (!saved.has(resourceId)) return Response.json({ error: 'resource_not_found' }, { status: 404 });
                        if (expectedRevision !== 1) return Response.json({ error: 'resource_changed' }, { status: 409 });
                    }
                    return Response.json({ resources: ids.flatMap(id => {
                        const row = saved.get(id);
                        if (!row) return [];
                        const envelope = row.keyEnvelopes?.[0];
                        return [{ resourceId: id, encryptionMode: row.encryptionMode,
                            recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
                                recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
                            storedContent: row.storedContent,
                            entry: { ref: 'happier:shared-secret:v1:' + id, source: 'shared_resource', relationship: 'owner',
                                ownerAccountId: accountId, encryptionMode: row.encryptionMode, name: null, kind: row.kind,
                                revision: 1, materialStatus: 'ready', audience: { accounts: [], teams: [], groups: [] },
                                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }];
                    }) });
                } });
            const services: ReturnType<typeof createPluginSurfaceAccountActionServices>[] = [];
            try {
                const accountLifetime = captureActiveServerAccountScopeLifetime();
                if (!accountLifetime) throw new Error('Expected Account lifetime');
                if (!afterRecovery) {
                    const context = await captureLazyActionAccountContext(accountLifetime.scope.serverId);
                    try {
                        const legacy = await prepareSavedSecretResourceCreateInContext(context, 'e2ee', {
                            resourceId: legacyId, displayName: 'Earlier login', kind: 'other', value: writer.connectionString,
                            accountGrants: [], teamGrants: [], groupGrants: [],
                        });
                        saved.set(legacyId, legacy.input);
                        legacy.dispose();
                        if (kind === 'existing') {
                            const source = await prepareSavedSecretResourceCreateInContext(context, 'e2ee', {
                                resourceId: sourceId, displayName: 'Original login', kind: 'other', value: writer.connectionString,
                                accountGrants: [], teamGrants: [], groupGrants: [],
                            });
                            saved.set(sourceId, source.input);
                            source.dispose();
                        }
                    } finally { context.dispose(); }
                }
                const invoke = async () => {
                    const service = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1.pluginId,
                        occurrenceId: 'database-account', accountLifetime, signal: new AbortController().signal, isCurrent: () => true,
                        reviewedDatabaseReadOnlyShare: { target, machineId: 'shared-machine', principals: [{ kind: 'team', teamId: 'analytics' }] },
                        reviewedDatabaseLoginShare: { ...target, teams: ['analytics'] }, execute: async () => null });
                    services.push(service);
                    return kind === 'read-only' ? await service.services.secrets!.databaseReadOnlyShare!.prepare(writer)
                        : await service.services.secrets!.databaseLoginShare!.prepare({ label: 'Database', sourceRef });
                };
                const initial = await invoke();
                return { initial, repeated: repeat ? await invoke() : undefined };
            } finally { await Promise.all(services.map(service => service.dispose())); await home.dispose(); }
        };
        try {
            const { initial, repeated } = await prepare(false, retry === 'same key');
            const resourceId = [...saved.keys()].find(id => id !== legacyId && id !== sourceId);
            expect(resourceId).toBeDefined();
            expect(initial.ref).toBe(formatSharedSavedSecretRefV1(resourceId!));
            expect(queriedIds.has(legacyId)).toBe(false);
            expect(recognizesOwnedSavedSecretIdV1(ownerKey, resourceId!)).toBe(true);
            if ('created' in initial) expect(initial.created).toBe(true);
            const storedIds = [...saved.keys()];
            const reopened = repeated ?? (await prepare(true)).initial;
            expect(reopened).toEqual('created' in initial ? { ...initial, created: false } : initial);
            expect([...saved.keys()]).toEqual(storedIds);
            expect(saved.size).toBe(kind === 'read-only' ? 2 : 3);
        } finally { ownerKey.fill(0); }
    });

    it('opens one linked resource, redacts its echoes and refuses opaque redirects without another send', async () => {
        const value = 'private-"portable"\ncredential';
        const paths: string[] = [];
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://portable-account-secret.test', accountId: 'alice' }],
            route: request => {
                if (request.path === '/v1/account/saved-secrets/resources/materials') {
                    paths.push(`${request.path}${request.url.search}`);
                    return Response.json({ resources: [{ resourceId: 'selected', encryptionMode: 'plain', recipientEnvelope: null,
                        storedContent: { t: 'plain', v: { v: 1, name: 'Selected', kind: 'token', value } },
                        entry: { ref: 'happier:shared-secret:v1:selected', source: 'shared_resource', relationship: 'owner', name: 'Selected', kind: 'token',
                            revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] });
                }
                if (request.path === '/vendor/echo') return Response.json({ echoed: value });
                if (request.path === '/vendor/opaque') {
                    paths.push(request.path);
                    const response = new Response(null);
                    Object.defineProperties(response, { status: { value: 0 }, type: { value: 'opaqueredirect' } });
                    return response;
                }
                return undefined;
            } });
        let service: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            service = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: target.manifest.id, occurrenceId: 'portable-secret',
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true, execute: async () => null });
            const opened = await service.services.secrets!.readSavedSecret('happier:shared-secret:v1:selected');
            expect(opened).toBe(value);
            expect(paths).toEqual(['/v1/account/saved-secrets/resources/materials?resourceId=selected']);
            const response = await service.services.http!.request({ url: 'https://portable-account-secret.test/vendor/echo', redirect: 'error' });
            expect(JSON.parse(new TextDecoder().decode(response.body))).toEqual({ echoed: '[REDACTED]' });
            await expect(service.services.http!.request({ url: 'https://portable-account-secret.test/vendor/opaque', method: 'POST',
                redirect: 'follow', body: new TextEncoder().encode(JSON.stringify({ secret: opened })) }))
                .rejects.toMatchObject({ code: 'plugin_fetch_redirect_refused' });
            expect(paths.filter(path => path === '/vendor/opaque')).toHaveLength(1);
            expect(machineRpc).not.toHaveBeenCalled();
        } finally { service?.dispose(); machineRpc.mockReset(); await home.dispose(); }
    });

    it('projects the current mounted Account target without a Machine', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://mounted-account-target.test', accountId: 'alice' }], route: () => undefined });
        let unmount: (() => Promise<void>) | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected current Account lifetime');
            const intentReads = [target, source].map(plugin => {
                const parsed = ingestPluginManifestV2(plugin.manifest);
                if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
                return { pluginId: parsed.manifest.id, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false as const }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: parsed.manifest.id, desiredVersion: parsed.manifest.version, enabled: true,
                        offlineUiHosting: 'disabled' as const, writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: parsed.manifest.id, version: parsed.manifest.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: parsed.manifest,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                } satisfies PluginAccountAvailabilityIntentReadResponseV1 };
            });
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads,
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(target.manifest.id);
            if (selected.kind !== 'available' || (selected.sourceCustody.kind !== 'account_release'
                && selected.sourceCustody.kind !== 'bundled_first_party')) throw new Error('Expected current Account target');
            const accountOrigin = { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
            const { useMountedTargetedContributions } = await import('./mountedTargetedContributions');
            const mounted = await renderHook(() => useMountedTargetedContributions({
                accountLifetime: lifetime,
                machineId: null, serverId: lifetime.scope.serverId, pluginId: target.manifest.id,
                mountedOccurrenceId: selected.custodyId, enabled: true,
                accountExecutionOrigin: accountOrigin,
            }));
            unmount = mounted.unmount;
            await flushHookEffects({ cycles: 3, turns: 2 });
            expect(mounted.getCurrent()).toMatchObject({ phase: 'ready', targetedContributions: {
                target: { pluginId: target.manifest.id, occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody },
                points: [{ pointId: 'sources', protocols: [{ contributions: [{ contributor: { pluginId: source.manifest.id } }] }] }],
            } });
            expect(machineRpc).not.toHaveBeenCalled();
            await act(async () => replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 2, materializations: [], snapshots: [],
                intentReads: intentReads.map(row => row.pluginId !== source.manifest.id ? row : ({
                    ...row, response: { ...row.response, availabilityCursor: 2,
                        intent: { ...row.response.intent, enabled: false, revision: 'disabled' } },
                })),
            } }));
            await flushHookEffects({ cycles: 3, turns: 2 });
            expect(mounted.getCurrent()).toMatchObject({ phase: 'ready', targetedContributions: {
                points: [{ pointId: 'sources', protocols: [{ contributions: [] }] }],
            } });
            expect(machineRpc).not.toHaveBeenCalled();
        } finally {
            await unmount?.();
            machineRpc.mockReset();
            await home.dispose();
        }
    });

    it.each(['declarations', 'mounts', 'unavailable', 'points-free'] as const)('publishes Account rows before Machine %s and renders only changed rows on arrival', async (pendingStage) => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-first-target.test', accountId: 'alice' }], route: () => undefined });
        let unmount: (() => Promise<void>) | undefined;
        const pending = createDeferred<unknown>();
        try {
            resetMachineProjectionReadsForTests();
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            const portableSource = definePlugin({ id: 'example.zzz-account-source', version: '1.0.0', actions: {
                inspect: { title: 'Inspect', surfaces: ['plugin'], dangerLevel: 'safe',
                    execution: { target: 'account', account: { artifactId: 'source', exportName: 'activate' } },
                    inputSchema, resultSchema, run: async () => ({ accepted: true as const }) },
            }, contributesTo: { 'example.account-target': { sources: {
                personal: protocol.contribute({ operations: { inspect: protocol.operations.inspect.bind('inspect') } }),
            } } } });
            const machineOnlySource = definePlugin({ id: 'example.aaa-machine-source', version: '1.0.0', actions: {
                inspect: { title: 'Inspect', surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' },
                    inputSchema, resultSchema, run: async () => ({ accepted: true as const }) },
            }, contributesTo: { 'example.account-target': { sources: {
                personal: protocol.contribute({ operations: { inspect: protocol.operations.inspect.bind('inspect') } }),
            } } } });
            const manifests = [target, source, portableSource, machineOnlySource].map(plugin => {
                const parsed = ingestPluginManifestV2(plugin.manifest);
                if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
                return parsed.manifest;
            });
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: manifests.slice(0, 3).map(manifest => ({ pluginId: manifest.id, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: manifest.id, version: manifest.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                } })),
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(target.manifest.id);
            if (selected.kind !== 'available' || selected.sourceCustody.kind !== 'account_release') throw new Error('Expected Account target');
            const declarations = manifests.filter(manifest => manifest.id !== portableSource.manifest.id).map(manifest => DaemonPluginTargetedSourceDeclarationV1Schema.parse({
                occurrenceId: `${manifest.id}:machine`, sourceCustody: { kind: 'development', registeredRootId: `${manifest.id}-root` },
                manifest: { id: manifest.id, contributes: { actions: manifest.contributes.actions,
                    pluginContributionPoints: manifest.contributes.pluginContributionPoints,
                    targetedPluginContributions: manifest.contributes.targetedPluginContributions,
                    ui: { renderers: manifest.contributes.ui.renderers } } },
            }));
            const declarationReply = { status: 'sourceDeclarations', pluginId: target.manifest.id, sourceDeclarations: declarations };
            const mountReply = { status: 'current', targetedContributions: {
                target: { pluginId: target.manifest.id, occurrenceId: declarations[0]!.occurrenceId, sourceCustody: declarations[0]!.sourceCustody }, points: [],
            }, targetedSurfaceMounts: [] };
            machineRpc.mockImplementation(async (request: Readonly<{ method: string; payload: unknown; decodeResult?: (raw: unknown) => unknown }>) => {
                if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    if (pendingStage === 'points-free') await pending.promise;
                    throw new Error('Machine offline');
                }
                if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
                const payload = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
                const stage = payload.readMode === 'sourceDeclarations' ? 'declarations' : 'mounts';
                const response = stage === pendingStage || (pendingStage === 'unavailable' && stage === 'declarations')
                    ? await pending.promise : stage === 'declarations' ? declarationReply : mountReply;
                return request.decodeResult ? request.decodeResult(response) : response;
            });
            const { useMountedTargetedContributions } = await import('./mountedTargetedContributions');
            type Contribution = PluginUiTargetedContributionsV1['points'][number]['protocols'][number]['contributions'][number];
            const renders = new Map<string, number>();
            const Row = React.memo(({ contribution }: { contribution: Contribution }) => {
                const id = contribution.contributor.pluginId;
                renders.set(id, (renders.get(id) ?? 0) + 1);
                return React.createElement('account-source-row', { id });
            });
            let current: ReturnType<typeof useMountedTargetedContributions> | undefined;
            const emptyTargetedContributions = { target: { pluginId: target.manifest.id,
                occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody }, points: [] };
            // A hoisted function declaration does not keep the narrowed selection; read its facts once here.
            const { custodyId, sourceCustody } = selected;
            function Rows() {
                current = useMountedTargetedContributions({ accountLifetime: lifetime!,
                    machineId: 'machine-1', serverId: lifetime!.scope.serverId, pluginId: target.manifest.id,
                    mountedOccurrenceId: custodyId, enabled: true,
                    accountExecutionOrigin: { ...lifetime!.scope, custodyId, sourceCustody },
                    ...(pendingStage === 'unavailable' || pendingStage === 'points-free'
                        ? { machineTarget: mountReply.targetedContributions.target } : {}),
                    ...(pendingStage === 'points-free' ? { emptyTargetedContributions } : {}),
                });
                return React.createElement(React.Fragment, null, current.targetedContributions?.points.flatMap(point => point.protocols.flatMap(protocol =>
                    protocol.contributions.map(contribution => React.createElement(Row, { key: contribution.contributor.pluginId, contribution })))));
            }
            const screen = await renderScreen(React.createElement(Rows));
            unmount = screen.unmount;
            await flushHookEffects({ cycles: 3, turns: 2 });
            if (pendingStage === 'points-free') {
                expect(current?.phase).toBe('ready');
                expect(current?.targetedContributions).toEqual(emptyTargetedContributions);
                await act(async () => { pending.resolve(undefined); });
                await flushHookEffects({ cycles: 3, turns: 2 });
                expect(current?.phase).toBe('ready');
                expect(current?.projectionInputs).toBeNull();
                return;
            }
            expect(current?.targetedContributions?.points[0]?.protocols[0]?.contributions).toHaveLength(2);
            expect(renders.get(portableSource.manifest.id)).toBe(1);
            const accountEntry = current?.targetedContributions?.points[0]?.protocols[0]?.contributions.find(row => row.contributor.pluginId === portableSource.manifest.id);
            const before = new Map(renders);
            await act(async () => { pending.resolve(pendingStage === 'mounts' ? mountReply : declarationReply); });
            await flushHookEffects({ cycles: 3, turns: 2 });
            expect(current?.phase).toBe('ready');
            const merged = current?.targetedContributions?.points[0]?.protocols[0]?.contributions;
            if (pendingStage === 'unavailable') {
                expect(current?.projectionInputs).toBeNull();
                expect(merged).toHaveLength(2);
                expect(renders).toEqual(before);
                return;
            }
            expect(merged).toHaveLength(3);
            expect((renders.get(portableSource.manifest.id) ?? 0) - (before.get(portableSource.manifest.id) ?? 0)).toBe(0);
            expect((renders.get(source.manifest.id) ?? 0) - (before.get(source.manifest.id) ?? 0)).toBe(1);
            expect(merged?.find(row => row.contributor.pluginId === portableSource.manifest.id)).toBe(accountEntry);
            expect(merged?.find(row => row.contributor.pluginId === source.manifest.id)?.contributor.occurrenceId).toBe(declarations[1]!.occurrenceId);
            expect(renders.get(machineOnlySource.manifest.id)).toBe(1);
        } finally {
            await unmount?.();
            pending.resolve(undefined);
            machineRpc.mockReset(); resetMachineProjectionReadsForTests(); await home.dispose();
        }
    });

    it('retains an exact selected Machine child under the Account target and omits unavailable physical mounts', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-machine-child.test', accountId: 'alice' }], route: () => undefined });
        try {
            resetMachineProjectionReadsForTests();
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected current Account lifetime');
            const makeProtocol = <TInput extends JsonValue>(surfaceInput: ProtocolComposableSchema<TInput>) => defineContributionProtocol({ id: 'machine-detail', version: 1,
                operations: { inspect: { required: true, input: { kind: 'protocolDefined', schema: inputSchema }, resultSchema,
                    action: { surfaces: ['plugin'], dangerLevel: 'safe' } } },
                surfaces: { detail: { required: true, presentation: 'content', inputSchema: surfaceInput } },
            });
            const detailProtocol = makeProtocol(inputSchema);
            const accountParent = definePlugin({ id: 'example.detail-target', version: '1.0.0', contributionPoints: { sources: detailProtocol.point() },
                resources: { connections: { source: 'dynamic', kind: 'config', scope: 'global', contentType: 'application/json',
                    runtime: { read: () => '[]', observe: () => ({ dispose() {} }) } } } });
            const oldMachineInput = defineProtocolObject({ legacy: defineProtocolString() }, { policy: 'closed' });
            const machineParent = definePlugin({ id: accountParent.manifest.id, version: '0.9.0',
                contributionPoints: { sources: makeProtocol(oldMachineInput).point() } });
            const childPoint = defineContributionProtocol({ id: 'child-context', version: 1, operations: {},
                descriptor: defineProtocolObject({ label: defineProtocolString() }, { policy: 'closed' }),
            });
            const machineChild = definePlugin({ id: 'example.detail-source', version: '1.0.0',
                contributionPoints: { own: childPoint.point() },
                actions: { inspect: { title: 'Inspect', surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' },
                    inputSchema, resultSchema, run: async () => ({ accepted: true as const }) } },
                ui: { renderers: [{ id: 'detail', kind: 'declarative', root: { kind: 'text', text: 'Machine source detail' } }] },
                contributesTo: { [accountParent.manifest.id]: { sources: { provider: detailProtocol.contribute({
                    operations: { inspect: detailProtocol.operations.inspect.bind('inspect') }, surfaces: { detail: { renderer: 'detail' } },
                }) } } },
            });
            const parseManifest = (plugin: Readonly<{ manifest: unknown }>) => {
                const parsed = ingestPluginManifestV2(plugin.manifest);
                if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
                return parsed.manifest;
            };
            const parentManifest = parseManifest(accountParent);
            const childManifest = parseManifest(machineChild);
            const oldParentManifest = parseManifest(machineParent);
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: parentManifest.id, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: parentManifest.id, desiredVersion: parentManifest.version, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: parentManifest.id, version: parentManifest.version },
                        archiveDigestSha256: `sha256:${'c'.repeat(64)}`, normalizedManifest: parentManifest,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'d'.repeat(64)}`, resources: [] } },
                } }],
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(parentManifest.id);
            if (selected.kind !== 'available' || selected.sourceCustody.kind !== 'account_release') throw new Error('Expected selected Account release');
            const accountOrigin = { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
            const declarations = [oldParentManifest, childManifest].map((manifest, index) => DaemonPluginTargetedSourceDeclarationV1Schema.parse({
                occurrenceId: index === 0 ? 'machine-parent-current' : 'machine-child-current',
                sourceCustody: { kind: 'development', registeredRootId: `${manifest.id}-root` },
                manifest: { id: manifest.id, contributes: { actions: manifest.contributes.actions,
                    pluginContributionPoints: manifest.contributes.pluginContributionPoints,
                    targetedPluginContributions: manifest.contributes.targetedPluginContributions,
                    ui: { renderers: manifest.contributes.ui.renderers } } },
            }));
            const admitted = resolveManifestTargetedContributions(declarations);
            const project = (declaration: TargetedContributionManifestDeclaration) => projectPluginUiTargetedContributionsV1({
                target: { pluginId: declaration.manifest.id, occurrenceId: declaration.occurrenceId },
                snapshots: declaration.manifest.contributes.pluginContributionPoints.flatMap(point => point.protocols.map(protocol => {
                    const snapshot = admitted.read({ targetPluginId: declaration.manifest.id, pointId: point.id, protocol });
                    if (!snapshot) throw new Error('Expected genuine Machine admission');
                    return { point: { pointId: point.id, protocol: { id: protocol.id, version: protocol.version } }, snapshot };
                })),
                readSourceCustody: (pluginId, occurrenceId) => declarations.find(row => row.manifest.id === pluginId && row.occurrenceId === occurrenceId)?.sourceCustody,
            });
            const machineTarget = project(declarations[0]!);
            const childSnapshot = project(declarations[1]!);
            const publicSurface = machineTarget.points[0]!.protocols[0]!.contributions[0]!.surfaces[0]!;
            const rendererEntry = projectPluginPortableUiDeclarationsV1(childManifest)[`uiRenderer:${childManifest.id}:detail`];
            if (!rendererEntry) throw new Error('Expected canonical renderer facts');
            const executionOrigin = { serverIdentityId: 'srv_machine_child', materializationRef: {
                materializationId: 'machine-child-materialization', machineId: 'machine-1', pluginId: childManifest.id,
            } };
            const actualMount = DaemonPluginUiTargetedSurfaceMountV1Schema.parse({
                kind: 'targetedSurface', target: machineTarget.target, ...publicSurface,
                inputSchema: oldMachineInput.jsonSchema, rendererChain: [{ pluginId: childManifest.id, localId: 'detail' }],
                selectedRenderer: { identity: { pluginId: childManifest.id, localId: 'detail' },
                    renderer: rendererEntry.renderer, availability: rendererEntry.availability },
                executionOrigin, resourceCapability: { readable: true, dynamic: false }, contributorTargetedContributions: childSnapshot,
            });
            let includeMount = true;
            machineRpc.mockImplementation(async (request: Readonly<{ method: string; payload: unknown }>) => {
                if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
                const payload = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
                expect(payload.machineId).toBe('machine-1');
                expect(payload.pluginId).toBe(parentManifest.id);
                return payload.readMode === 'sourceDeclarations'
                    ? { status: 'sourceDeclarations', pluginId: parentManifest.id, sourceDeclarations: declarations }
                    : { status: 'current', targetedContributions: machineTarget, targetedSurfaceMounts: includeMount ? [actualMount] : [],
                        resourceDeclarationsByPluginId: { [parentManifest.id]: {
                            [`${parentManifest.id}/connections`]: { id: 'connections', pluginId: parentManifest.id,
                                occurrenceId: 'machine-parent-current', resourceKind: 'config', scope: 'global', contentType: 'application/json' },
                        } } };
            });
            const read = () => readMountedAccountTargetedContributions({ pluginId: parentManifest.id,
                origin: accountOrigin,
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true,
                machine: { machineId: 'machine-1', serverId: lifetime.scope.serverId },
            });
            const result = await read();
            expect(result.resourceDeclarationsByPluginId?.[parentManifest.id]).toMatchObject({
                [`${parentManifest.id}/connections`]: { scope: 'global', occurrenceId: 'machine-parent-current' },
            });
            expect(result.targetedContributions.target).toEqual({ pluginId: parentManifest.id,
                occurrenceId: selected.custodyId, sourceCustody: declarations[0]!.sourceCustody });
            expect(result.targetedSurfaceMounts).toHaveLength(1);
            expect(result.targetedSurfaceMounts[0]).toEqual({ ...actualMount,
                target: result.targetedContributions.target,
                inputSchema: inputSchema.jsonSchema,
            });
            expect(result.targetedSurfaceMounts[0]).not.toHaveProperty('accountExecutionOrigin');
            expect(result.targetedSurfaceMounts[0]?.contributorTargetedContributions).toEqual(childSnapshot);
            expect(childSnapshot.target).not.toEqual(result.targetedContributions.target);
            includeMount = false;
            resetMachineProjectionReadsForTests();
            const unavailable = await read();
            expect(unavailable.targetedContributions.points[0]?.protocols[0]?.contributions).toHaveLength(1);
            expect(unavailable.targetedSurfaceMounts).toEqual([]);
        } finally {
            machineRpc.mockReset(); resetMachineProjectionReadsForTests(); await home.dispose();
        }
    });

    it.each(['targeted', 'full describe'] as const)('publishes Machine Resource scopes for an Account page with operation-only contributors (%s)', async declarationSource => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-page-resources.test', accountId: 'alice' }], route: () => undefined });
        try {
            resetMachineProjectionReadsForTests();
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            const manifests = [target, source].map(plugin => {
                const parsed = ingestPluginManifestV2(plugin.manifest);
                if (!parsed.ok) throw new Error('Expected valid manifest');
                return parsed.manifest;
            });
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: manifests.map(manifest => ({ pluginId: manifest.id, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: manifest.id, version: manifest.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                } })),
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(target.manifest.id);
            if (selected.kind !== 'available' || selected.sourceCustody.kind !== 'account_release') throw new Error('Expected Account target');
            const declarations = manifests.map(manifest => DaemonPluginTargetedSourceDeclarationV1Schema.parse({
                occurrenceId: `${manifest.id}:machine`, sourceCustody: { kind: 'development', registeredRootId: `${manifest.id}-root` },
                manifest: { id: manifest.id, contributes: { actions: manifest.contributes.actions,
                    pluginContributionPoints: manifest.contributes.pluginContributionPoints,
                    targetedPluginContributions: manifest.contributes.targetedPluginContributions,
                    ui: { renderers: manifest.contributes.ui.renderers } } },
            }));
            const admitted = resolveManifestTargetedContributions(declarations);
            const machineTarget = projectPluginUiTargetedContributionsV1({
                target: { pluginId: target.manifest.id, occurrenceId: declarations[0]!.occurrenceId },
                snapshots: [{ point: { pointId: 'sources', protocol: { id: protocol.id, version: protocol.version } },
                    snapshot: admitted.read({ targetPluginId: target.manifest.id, pointId: 'sources', protocol })! }],
                readSourceCustody: (pluginId, occurrenceId) => declarations.find(row => row.manifest.id === pluginId && row.occurrenceId === occurrenceId)?.sourceCustody,
            });
            const resources = { [`${target.manifest.id}/connections`]: { id: 'connections', pluginId: target.manifest.id,
                occurrenceId: declarations[0]!.occurrenceId, resourceKind: 'config' as const, scope: 'global' as const, contentType: 'application/json' } };
            let targetedReads = 0;
            machineRpc.mockImplementation(async (request: Readonly<{ method: string; payload: unknown; decodeResult?: (raw: unknown) => unknown }>) => {
                if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                    // The daemon boundary rejects a containing Surface context;
                    // parsing, declaration resolution and mounted stores stay real.
                    const payload = DaemonPluginUiResourceReadRequestSchema.parse(request.payload);
                    if (!('expectedCallerOccurrenceId' in payload)) throw new Error('Expected a plugin Resource read');
                    expect(payload.expectedCallerOccurrenceId).toBe(declarations[0]!.occurrenceId);
                    return payload.context?.kind !== 'global'
                        ? { ok: false, reason: 'unavailable', code: 'plugin_resource_context_unavailable' }
                        : { ok: true, resource: { pluginId: target.manifest.id, localId: 'connections' },
                            kind: 'config', contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'W10=' };
                }
                if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
                const payload = DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.payload);
                if (payload.readMode === 'sourceDeclarations') {
                    const response = { status: 'sourceDeclarations', pluginId: target.manifest.id, sourceDeclarations: declarations };
                    // Preserve the real transport decoder: bypassing it hid the
                    // target-custody row refusal and left Account occurrences live.
                    return request.decodeResult ? request.decodeResult(response) : response;
                }
                targetedReads += 1;
                return { status: 'current', targetedContributions: machineTarget, targetedSurfaceMounts: [],
                    resourceDeclarationsByPluginId: { [target.manifest.id]: resources } };
            });
            const result = await readMountedAccountTargetedContributions({ pluginId: target.manifest.id,
                origin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
                accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true,
                machine: { machineId: 'machine-1', serverId: lifetime.scope.serverId } });
            expect(result.resourceDeclarationsByPluginId?.[target.manifest.id]).toEqual(resources);
            const controller = createBoundPluginSurfaceController({ facts: {
                pluginId: target.manifest.id, contributionId: 'settings', surfaceId: 'account-settings',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [],
                accountLifetime: lifetime, machineId: 'machine-1', serverId: lifetime.scope.serverId,
                occurrenceId: selected.custodyId, daemonOccurrenceId: declarations[0]!.occurrenceId,
                accountExecutionOrigin: { ...lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
                resourceCapability: { readable: true, dynamic: true },
                resourceContext: { kind: 'surface', mountInstanceKey: 'settings', launchInput: null, target: { kind: 'app' } },
                ...(declarationSource === 'targeted'
                    ? { resourceDeclarations: result.resourceDeclarationsByPluginId?.[target.manifest.id] }
                    : { pluginUiProjection: widgetProjectionOf([], { [target.manifest.id]: {
                        ...widgetInstalledPackage(target.manifest.id, 'Account target'), occurrenceId: declarations[0]!.occurrenceId,
                    } }, resources) }),
                interactionEnabled: true, daemonInteractionEnabled: true,
            } });
            try {
                const snapshot = await controller.resourceStore!.getEntry('connections').refresh();
                expect(snapshot.error).toBeUndefined();
                expect(new TextDecoder().decode(snapshot.value!.bytes)).toBe('[]');
            } finally { controller.dispose(); }
            expect(targetedReads).toBe(1);
            expect(result.targetedSurfaceMounts).toEqual([]);
            expect(result.targetedContributions.points[0]?.protocols[0]?.contributions[0]?.operations[0]?.contributor.occurrenceId)
                .toBe(declarations[1]!.occurrenceId);
        } finally { machineRpc.mockReset(); resetMachineProjectionReadsForTests(); await home.dispose(); }
    });

    it('returns the validated targeted Session read set through the Account Action service', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-targeted-read-set.test', accountId: 'alice' }],
            route: () => undefined });
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        try {
            resetMachineProjectionReadsForTests();
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected Account lifetime');
            const [targetManifest, sourceManifest] = [readSetTarget.manifest, readSetSource.manifest].map(value => {
                const parsed = ingestPluginManifestV2(value);
                if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
                return parsed.manifest;
            });
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: targetManifest!.id, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: targetManifest!.id, desiredVersion: targetManifest!.version, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: targetManifest!.id, version: targetManifest!.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: targetManifest!,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                } }],
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(readSetTarget.manifest.id);
            if (selected.kind !== 'available') throw new Error('Expected current Account execution');
            const { createSessionReadSetMachineFixture } = await import('../../../../../cli/src/plugins/testkit/sessionReadSetMachine');
            let handlerCalls = 0;
            const invokeMachine = createSessionReadSetMachineFixture({
                manifest: readSetSource.manifest, localId: 'read-sessions', occurrenceId: 'machine-source-current', serverId: lifetime.scope.serverId,
                resolveSessionReference: async ({ sessionId }) => sessionId === 'missing' || !sessionId ? { kind: 'none' }
                    : { kind: 'unique', address: { sessionId, serverId: sessionId === 'foreign' ? 'away' : lifetime.scope.serverId } },
                handler: async (input: unknown) => {
                    handlerCalls++;
                    return { accepted: readSetInput.parse(input).sessionIds };
                },
            });
            machineRpc.mockImplementation(async request => {
                if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                    const received = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
                    expect(received.qualifiedActionId).toBe(buildQualifiedPluginContributionKey({ pluginId: readSetSource.manifest.id, localId: 'read-sessions' }));
                    expect(received.expectedContributorOccurrenceId).toBe('machine-source-current');
                    request.onIssued?.();
                    return invokeMachine(received.input);
                }
                if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
                return { status: 'sourceDeclarations', pluginId: readSetTarget.manifest.id, sourceDeclarations: [{
                    occurrenceId: 'machine-source-current', sourceCustody: { kind: 'development', registeredRootId: 'machine-source-root' },
                    manifest: { id: sourceManifest!.id, contributes: { actions: sourceManifest!.contributes.actions,
                        pluginContributionPoints: [], targetedPluginContributions: sourceManifest!.contributes.targetedPluginContributions,
                        ui: { renderers: sourceManifest!.contributes.ui.renderers } } },
                }] };
            });
            owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: readSetTarget.manifest.id,
                occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody, accountLifetime: lifetime,
                signal: new AbortController().signal, isCurrent: () => true,
                machine: { machineId: 'machine-1', serverId: lifetime.scope.serverId },
                execute: async (action, value, options) => {
                    if (typeof action === 'string') throw new Error('Expected an admitted source Action');
                    const result = await machinePluginStructuredMessageActionExecute('machine-1', {
                        serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                        qualifiedActionId: buildQualifiedPluginContributionKey(action), input: PluginJsonValueV2Schema.parse(value),
                        expectedContributorOccurrenceId: options.expectedContributorOccurrenceId,
                        executionSurface: 'ui', signal: options.signal, isCurrent: options.isCurrent,
                        invocation: { kind: 'clientPluginAction', clientActionBinding: {
                            pluginId: readSetTarget.manifest.id, pluginVersion: readSetTarget.manifest.version,
                            contributionLocalId: 'request', occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody,
                        } },
                    });
                    if (!result.supported || !result.result.ok) throw new Error(`Machine Action transport refused: ${JSON.stringify(result)}`);
                    return result.result.result;
                },
            });
            const observation = owner.services.targetedContributions.observeForSelf(readSetTarget.contributionPoints.sources, { onInvalidated() {} });
            try {
                const snapshot = await observation.readCurrent();
                const operation = snapshot.contributions[0]!.operations.readSessions;
                const failures = ['foreign', 'missing'].map(sessionId => ({ sessionId,
                    result: { ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable',
                        ...(sessionId === 'missing' ? { details: { cause: 'session_not_found' } } : {}) } }));
                await expect(owner.services.actions.executeAdmittedTargetedOperation(operation, { sessionIds: ['healthy', 'foreign', 'missing'] }))
                    .resolves.toEqual({ kind: 'sessionReadSet', result: { accepted: ['healthy'] }, failures });
                await expect(owner.services.actions.executeAdmittedTargetedOperation(operation, { sessionIds: ['foreign', 'missing'] }))
                    .resolves.toEqual({ kind: 'sessionReadSet', result: null, failures });
                expect(handlerCalls).toBe(1);
            } finally { observation.dispose(); }
        } finally { await owner?.dispose(); machineRpc.mockReset(); resetMachineProjectionReadsForTests(); await home.dispose(); }
    });

    it('does not retire a current Machine operation when a separate declaration read is canceled', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://account-targeted-cancellation.test', accountId: 'alice' }],
            route: () => undefined });
        const executionStarted = createDeferred<void>();
        const releaseExecution = createDeferred<void>();
        const rpcStarted = createDeferred<void>();
        const releaseRpc = createDeferred<void>();
        const cancellation = new AbortController();
        let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
        let observation: ReturnType<ReturnType<typeof createPluginSurfaceAccountActionServices>['services']['targetedContributions']['observeForSelf']> | undefined;
        try {
            resetMachineProjectionReadsForTests();
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('The served Home must establish its Account lifetime');
            const parsedTarget = ingestPluginManifestV2(target.manifest);
            if (!parsedTarget.ok) throw new Error(JSON.stringify(parsedTarget.diagnostics));
            replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [{ pluginId: target.manifest.id, response: {
                    availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                    intent: { pluginId: target.manifest.id, desiredVersion: target.manifest.version, enabled: true,
                        offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                    release: { ref: { pluginId: target.manifest.id, version: target.manifest.version },
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: parsedTarget.manifest,
                        collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
                } }],
            } });
            const selected = readPluginAccountAvailability(lifetime.scope).readCurrentAccountExecution(target.manifest.id);
            if (selected.kind !== 'available') throw new Error('The current Account target must be selected');
            const invocation = { kind: 'clientPluginAction', clientActionBinding: {
                pluginId: target.manifest.id, pluginVersion: target.manifest.version,
                contributionLocalId: 'request', occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody,
            } } as const;
            const parsed = ingestPluginManifestV2(source.manifest);
            if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
            const response = { status: 'sourceDeclarations', pluginId: target.manifest.id, sourceDeclarations: [{
                occurrenceId: 'machine-source-current', sourceCustody: { kind: 'development', registeredRootId: 'machine-source-root' },
                manifest: { id: parsed.manifest.id, contributes: { actions: parsed.manifest.contributes.actions,
                    pluginContributionPoints: [], targetedPluginContributions: parsed.manifest.contributes.targetedPluginContributions,
                    ui: { renderers: parsed.manifest.contributes.ui.renderers } } },
            }] };
            let holdRpc = false;
            let executedRequest: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse> | undefined;
            machineRpc.mockImplementation(async (request: Readonly<{ method: string; payload: unknown; onIssued?: () => void }>) => {
                if (request.method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
                    // The real transport's final-currentness fence runs at
                    // physical issuance, before this boundary accepts an effect.
                    request.onIssued?.();
                    executedRequest = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
                    return { ok: true, result: { accepted: true } };
                }
                if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) throw new Error('Unexpected Machine RPC');
                if (holdRpc) { rpcStarted.resolve(); await releaseRpc.promise; }
                return response;
            });
            owner = createPluginSurfaceAccountActionServices({ surface: 'ui', pluginId: target.manifest.id,
                occurrenceId: selected.custodyId, sourceCustody: selected.sourceCustody, accountLifetime: lifetime,
                signal: new AbortController().signal, isCurrent: () => true,
                machine: { machineId: 'machine-1', serverId: lifetime.scope.serverId },
                // Hold the physical Action transport until the independent
                // observation has canceled, retaining its real issuance fence.
                execute: async (action, value, options) => {
                    executionStarted.resolve();
                    await releaseExecution.promise;
                    if (typeof action === 'string' || !options.expectedContributorOccurrenceId) throw new Error('Expected an admitted source Action');
                    const result = await machinePluginStructuredMessageActionExecute('machine-1', {
                        serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                        qualifiedActionId: buildQualifiedPluginContributionKey(action), input: PluginJsonValueV2Schema.parse(value),
                        expectedContributorOccurrenceId: options.expectedContributorOccurrenceId,
                        executionSurface: 'ui', signal: options.signal, isCurrent: options.isCurrent,
                        invocation,
                    });
                    if (!result.supported || !result.result.ok) throw new Error(`Machine Action transport refused: ${JSON.stringify(result)}`);
                    return result.result.result;
                },
            });
            const currentObservation = owner.services.targetedContributions.observeForSelf(target.contributionPoints.sources, { onInvalidated() {} });
            observation = currentObservation;
            const snapshot = await currentObservation.readCurrent();
            expect(snapshot.contributions).toHaveLength(1);
            const operation = snapshot.contributions[0]!.operations.inspect;
            expect(operation.identity.contributor.occurrenceId).toBe('machine-source-current');
            const executing = owner.services.actions.executeAdmittedTargetedOperation(operation, { id: 'personal' });
            // Attach rejection handling before driving the competing read.
            const completed = expect(executing).resolves.toEqual({ accepted: true });
            await executionStarted.promise;
            holdRpc = true;
            const canceledRead = currentObservation.readCurrent({ signal: cancellation.signal });
            const canceled = expect(canceledRead).rejects.toMatchObject({ code: 'plugin_targeted_contributions_aborted' });
            await rpcStarted.promise;
            cancellation.abort();
            await canceled;
            releaseRpc.resolve();
            await releaseRpc.promise;
            releaseExecution.resolve();
            await completed;
            expect(executedRequest).toMatchObject({ qualifiedActionId: buildQualifiedPluginContributionKey({ pluginId: source.manifest.id, localId: 'inspect' }),
                expectedContributorOccurrenceId: 'machine-source-current', invocation, input: { id: 'personal' } });
        } finally {
            cancellation.abort(); releaseRpc.resolve(); releaseExecution.resolve();
            observation?.dispose(); owner?.dispose(); machineRpc.mockReset();
            resetMachineProjectionReadsForTests();
            await home.dispose();
        }
    });
});

it('opens, delivers and closes a hosted Analytics watch through the Account Action host', async () => {
    const serverUrl = 'https://account-hosted-analytics-watch.test';
    const accountId = 'analytics-viewer';
    const token = createServedHomeAccountToken(accountId);
    const source = { serverId: 'deployment', environmentId: 'production' };
    const changed = vi.fn();
    const closed: Array<ReturnType<typeof HostedAnalyticsWatchV1Schema.parse>> = [];
    const opened = createDeferred<{
        demand: ReturnType<typeof HostedAnalyticsWatchV1Schema.parse>;
        notify(): void;
    }>();
    const boundary = installDisconnectedServerSocketBoundary(socket => {
        socket.id = 'hosted-analytics-watch-socket';
        configureConnectedServerSocketBoundary(socket);
        const emit = socket.emit.bind(socket);
        vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
            if (event === HOSTED_ANALYTICS_WATCH_EVENT_V1) {
                closed.push(HostedAnalyticsWatchV1Schema.parse(args[0]));
            }
            return emit(event, ...args);
        });
        vi.spyOn(socket, 'timeout').mockReturnValue(socket);
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
            if (event === HOSTED_ANALYTICS_WATCH_EVENT_V1) {
                const demand = HostedAnalyticsWatchV1Schema.parse(payload);
                opened.resolve({
                    demand,
                    notify() {
                        const notice = HostedAnalyticsChangedV1Schema.parse({ v: 1, subscriptionId: demand.subscriptionId });
                        for (const listener of socket.listeners(HOSTED_ANALYTICS_CHANGED_EVENT_V1)) listener(notice);
                    },
                });
            }
            return { ok: true };
        });
    }, { serverUrl, token });
    const home = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl, accountId, credentials: { token } }],
        route: request => request.path === '/v1/features' ? Response.json({ features: {} }) : undefined,
    });
    let owner: ReturnType<typeof createPluginSurfaceAccountActionServices> | undefined;
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the served Account lifetime');
        owner = createPluginSurfaceAccountActionServices({ surface: 'ui',
            pluginId: 'happier.analytics-views', occurrenceId: 'analytics-views-account',
            accountLifetime: lifetime, signal: new AbortController().signal, isCurrent: () => true,
            execute: async () => null,
        });
        const observation = await owner.services.actions.observe(DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, source, changed);
        try {
            const watch = await opened.promise;
            expect(watch.demand).toMatchObject({ ...source, active: true });
            await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
            watch.notify();
            expect(changed).toHaveBeenCalledTimes(2);
            await observation.dispose();
            expect(closed).toEqual([{ ...watch.demand, active: false }]);
            watch.notify();
            expect(changed).toHaveBeenCalledTimes(2);
        } finally {
            await observation.dispose();
        }
    } finally {
        await owner?.dispose();
        await home.dispose();
        boundary.dispose();
    }
});
