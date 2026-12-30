import tweetnacl from 'tweetnacl';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
    createAccountScopedCryptoMaterialSnapshotV1, normalizePluginAccountCollectionContractV1,
    PluginAccountCollectionContributionV1Schema, type PluginContributionIdentityV1 } from '@happier-dev/protocol';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { TRIAGE_ISSUE_NOTIFICATION_CATEGORY_ID_V1, TRIAGE_ISSUE_CHECKPOINT_COLLECTION_V1 } from '@happier-dev/triage-sources/runtime';
import { createHttpCollectionBoundary } from './accountPluginDataStorage.testkit';
import { describe, expect, it, vi } from 'vitest';
import { createTriageIssueEventSourceAdapterV1, TriageIssueEventSourceConfigV1Schema } from '@happier-dev/triage-sources/runtime';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { logger } from '@/ui/logger';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createStablePluginConnectedAccountsHost } from '../invocation/services/connectedAccounts';
import type { PluginConnectedAccountBindingScope } from '../invocation/services/types';
import { createUnavailablePluginServices } from '../invocation/services/unavailable';
import { createAccountPluginDataStorageHost } from './accountPluginDataStorage';
import { runSentryIssueObserver } from '../../../../../../packages/plugins/sentry/src/source/issueObserver';
import { scanSentrySource } from '../../../../../../packages/plugins/sentry/src/source/operations';
import { encodeSentryInstanceConfiguration } from '../../../../../../packages/plugins/sentry/src/instances/sentryInstanceConfiguration';
import { SENTRY_ACTION_IDS, SENTRY_CONNECTED_ACCOUNT_PURPOSE, SENTRY_SCOPE_SEPARATOR } from '../../../../../../packages/plugins/sentry/src/sentryContracts';
import { projectAccountNoticeInboxItemV1, readAccountNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { createStablePluginNotificationsService } from '../invocation/services/notifications';
import recorded from '../../../../../../packages/plugins/sentry/src/fixtures/issuesListPage2.json' with { type: 'json' };

const PLUGIN_ID = 'happier.sentry';
const SOURCE_INSTANCE_ID = '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05';
const instance = {
    v: 1,
    instance: { source: { pluginId: PLUGIN_ID, localId: 'sentry-issues' }, sourceInstanceId: SOURCE_INSTANCE_ID },
    binding: { purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE, account: { service: { pluginId: PLUGIN_ID, localId: 'sentry-account' }, accountId: 'account-1' } },
    localInstanceKey: `https://us.sentry.io${SENTRY_SCOPE_SEPARATOR}7701`,
    configuration: { v: 1, token: encodeSentryInstanceConfiguration({ v: 1, organizationId: '7701',
        projectScope: { kind: 'allAccessible' }, environmentScope: { kind: 'all' } }) },
} as const;
const source = TriageIssueEventSourceConfigV1Schema.parse({
    v: 1, instance, checkPeriodMs: 120_000, investigation: { mode: 'inbox' },
});
const definition = {
    automationId: 'automation-1', triggerId: 'trigger-1', triggerRevision: 1,
    eventRef: { pluginId: PLUGIN_ID, localId: 'issue-transition' }, sourceInstanceId: SOURCE_INSTANCE_ID,
    sourceSelectorId: '00000000-0000-4000-8000-000000000001', sourceContractVersion: 1, sourceConfig: source,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
        pluginId: PLUGIN_ID, machineId: 'machine-1', materializationId: 'materialization-1',
    } }, filter: null, maximumObservationAgeMs: null,
} satisfies PluginCheckpointedEventSourceDefinitionV1;


it('reuses the saved Sentry Account for observation without a background purpose default', async () => {
    const controller = new AbortController();
    const signal = controller.signal;
    const account = instance.binding.account;
    const purpose = { consumer: { pluginId: PLUGIN_ID, localId: SENTRY_ACTION_IDS.scan }, purpose: instance.binding.purpose };
    const owner = createConnectedAccountPurposeBindingOwner({
        credentialOwnerAccountId: 'watch-owner',
        store: { read: async () => ({ v: 1, bindings: [] }), update: async () => { throw new Error('Read-only fixture'); },
            subscribe: () => ({ dispose() {} }) },
        selectTarget: async () => { throw new Error('Read-only fixture'); },
        resolveTarget: async target => target.kind === 'account' ? { account: target.account, displayName: 'Watch account' } : null,
        projectTargetAccounts: async () => { throw new Error('Sentry scan must use its exact Account'); },
        assertTargetAccountMaterializable: async ({ target, account: requested }) => {
            expect(target).toEqual({ kind: 'account', account });
            expect(requested).toEqual(account);
        },
        materializeAccount: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-token' } }),
    });
    const selection = owner.activatePurposeBindings({
        subject: { kind: 'operation', operationId: 'foreground-scan', consumer: purpose.consumer, isCurrent: () => !signal.aborted },
        purposes: [purpose], bindings: [{ purpose, target: { kind: 'account', account } }],
    });
    const plugin = { id: PLUGIN_ID, version: '0.0.0' };
    const scope: PluginConnectedAccountBindingScope = {
        purpose: instance.binding.purpose, operations: ['use'], materializationKinds: ['httpHeaders'], serviceRefs: [account.service],
    };
    const host = createStablePluginConnectedAccountsHost(owner, {
        diagnosticLocation: { homeId: 'watch-home', machineId: 'watch-machine' },
        registerRawForRedaction() {},
        registerExactForRedaction() {},
    });
    const foreground = host.bind({
        plugin, contribution: { id: purpose.consumer.localId, qualifiedId: `${PLUGIN_ID}/actions/${SENTRY_ACTION_IDS.scan}` },
        surface: 'plugin', occurrenceId: 'watch-fixture', correlationId: 'foreground', signal, isOccurrenceCurrent: () => true,
    }, [scope], { exactPurposeBindingSubjectId: selection.subjectId });
    const contribution = { id: 'issue-observer', qualifiedId: `${PLUGIN_ID}/backgroundServices/issue-observer` };
    const backgroundSeed = {
        plugin, contribution, surface: 'background', occurrenceId: 'watch-fixture', correlationId: 'observer',
        signal, isOccurrenceCurrent: () => true,
    } as const;
    const background = host.bind(backgroundSeed, [scope]);
    const withoutGrant = host.bind(backgroundSeed, []);
    const http = createPluginHttpFixture({ request: async input => ({
        status: 200, finalUrl: input.url, headers: recorded.headers, body: new TextEncoder().encode('[]'),
    }) });
    const warnings = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
        const scan = { v: 1, instance, page: { kind: 'initial', limit: 100 } } as const;
        const scanWith = (connectedAccounts: typeof foreground) => scanSentrySource(scan, {
            signal, services: { connectedAccounts, http },
        });
        await expect(scanWith(foreground)).resolves.toMatchObject({ kind: 'complete', evidence: { kind: 'walkFinished' } });
        await expect(scanWith(background)).resolves.toMatchObject({
            kind: 'failed', failure: { code: 'plugin_connected_account_binding_out_of_scope' },
        });
        const refusals = warnings.mock.calls.filter(([message]) => message === '[connected-account-materialization-failed]');
        expect(refusals).toEqual([[
            '[connected-account-materialization-failed]',
            expect.objectContaining({
                correlationId: 'observer', contributionId: contribution.qualifiedId, surface: 'background',
                homeId: 'watch-home', machineId: 'watch-machine', requesterAccountPresent: false,
                purpose: instance.binding.purpose, allowedServices: [account.service], requestedService: account.service,
                requestedAccountDigest: expect.stringMatching(/^[0-9a-f]{64}$/), exactPurposeBindingSubjectId: null,
                bindingScope: 'account', bindingStage: 'listed_purpose_resolution',
            }),
        ]]);
        expect(JSON.stringify(refusals)).not.toMatch(/fixture-token|account-1/);
        await expect(scanWith(withoutGrant)).resolves.toMatchObject({
            kind: 'failed', failure: { code: 'plugin_connected_account_purpose_undeclared' },
        });

        // The catalog and Action transport are fixture boundaries. Each scan
        // still runs the real provider and Connected Accounts materializer.
        const statuses: unknown[] = [];
        const observed = Promise.withResolvers<void>();
        const running = runSentryIssueObserver({
            ...backgroundSeed,
            materialization: definition.observationTransport.watcherMaterializationRef,
            services: {
                http, connectedAccounts: background,
                storage: { account: { collection: () => ({}) } },
                events: { host: { subscribe: () => ({ dispose() {} }) } },
                actions: { execute: async (action: string | PluginContributionIdentityV1, raw: unknown) => {
                    if (action === 'automation.event.sources.list') {
                        return (raw as { knownRevision?: string }).knownRevision === '1'
                            ? { kind: 'unchanged', revision: '1' }
                            : { kind: 'page', revision: '1', definitions: [definition], nextCursor: null };
                    }
                    if (action === 'automation.event.source.status.report') {
                        if ((raw as { kind?: string }).kind === 'source') {
                            statuses.push(raw);
                            observed.resolve();
                        }
                        return {};
                    }
                    if (typeof action !== 'string' && action.pluginId === PLUGIN_ID && action.localId === SENTRY_ACTION_IDS.scan) {
                        const invocation = ActionInvokeInputSchema.parse({ action, input: raw });
                        return scanSentrySource(invocation.input, { signal, services: { http, connectedAccounts: foreground } });
                    }
                    return { kind: 'read', status: 'complete', instances: [{ v: 1, lifecycle: 'active', configured: instance }] };
                } },
            },
        } as unknown as BackgroundServiceContext);
        try {
            await Promise.race([running, observed.promise]);
            expect(statuses).toContainEqual(expect.objectContaining({ state: 'observing' }));
        } finally {
            controller.abort();
            await running;
        }
    } finally {
        warnings.mockRestore();
        selection.dispose();
        host.retire();
    }
});

describe('issue observer through real Account storage', () => {
    it.each(['plain', 'e2ee'] as const)('settles 257 %s checkpoints with set reads, quiet repeats and one genuine transition', async mode => {
        const collectionDefinition = TRIAGE_ISSUE_CHECKPOINT_COLLECTION_V1;
        const boundary = createHttpCollectionBoundary(collectionDefinition.indexes, mode);
        const machineKey = new Uint8Array(32).fill(7);
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
            material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey });
        const host = createAccountPluginDataStorageHost({
            contracts: [normalizePluginAccountCollectionContractV1({ pluginId: PLUGIN_ID,
                contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(collectionDefinition.id, collectionDefinition)) })],
            readCredentials: async () => ({ token: 'storage-fixture', encryption: mode === 'plain' ? null : {
                type: 'dataKey' as const, machineKey, publicKey } }),
            isCurrentAccount: () => true,
            resolveAccountScopeKey: () => 'triage-storage-fixture',
            resolveBaseUrl: () => 'https://triage-storage.example.test',
            resolveAccountEncryptionCurrentness: async () => mode === 'plain'
                ? { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const } }
                : { mode, version: 1, signingKeyFingerprint: null, updatedAt: 1,
                    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
                    recipientEnvelopeReadiness: { status: 'available' as const } },
            http: boundary.http,
        });
        const signal = new AbortController().signal;
        const account = host.bind({ pluginId: PLUGIN_ID, occurrenceId: 'storage-fixture', signal, isOccurrenceCurrent: () => true });
        if (!account) throw new Error('Expected Account storage binding.');
        const nativeRows = Array.from({ length: 257 }, (_, index) => ({
            ...recorded.body[0]!, id: String(5501001 + index), shortId: 'EXAMPLE-PROJECT-' + index,
            permalink: 'https://example-org.sentry.io/issues/' + (5501001 + index) + '/', status: 'resolved',
        }));
        let configuredSourceState: 'current' | 'removed' | 'changed' = 'current';
        let sourceReads = 0;
        let scanRequests = 0;
        const notices: string[] = [];
        // Only native HTTP, the Account HTTP transport and the cross-plugin
        // configured-source/notice boundaries are supplied. The scanner, codecs,
        // crypto, CAS, query encoding and batch measurement remain production code.
        const context = { surface: 'background', signal, materialization: definition.observationTransport.watcherMaterializationRef,
            plugin: { id: PLUGIN_ID, version: '0.0.0' },
            contribution: { id: 'issue-observer', qualifiedId: PLUGIN_ID + '/backgroundServices/issue-observer' },
            services: { storage: { account },
                http: createPluginHttpFixture({ request: async input => {
                    scanRequests++;
                    const url = new URL(input.url);
                    const offset = Number(url.searchParams.get('cursor')?.split(':')[1] ?? 0);
                    const cursor = '1754000000000:' + (offset + 100) + ':0';
                    url.searchParams.set('cursor', cursor);
                    return { status: 200, finalUrl: input.url,
                        headers: { link: '<' + url.href + '>; rel="next"; results="' + (offset + 100 < nativeRows.length) + '"; cursor="' + cursor + '"' },
                        body: new TextEncoder().encode(JSON.stringify(nativeRows.slice(offset, offset + 100))) };
                } }),
                connectedAccounts: {
                    listAccounts: async () => ({ status: 'complete', accounts: [{ account: instance.binding.account,
                        state: 'connected', connectedAccountOrigins: ['https://us.sentry.io'], connectedAccountBases: ['https://us.sentry.io'] }] }),
                    materializeListedAccount: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-token' } }),
                },
                actions: { execute: async () => {
                    sourceReads++;
                    return { kind: 'read', status: 'complete',
                        instances: configuredSourceState === 'removed' ? [] : [{ v: 1, lifecycle: 'active',
                            configured: configuredSourceState === 'changed'
                                ? { ...instance, localInstanceKey: `${instance.localInstanceKey}-changed` } : instance }] };
                } },
                notifications: { send: async (input: { clientRequestId: string }) => {
                    notices.push(input.clientRequestId);
                    return { deliveries: [], replayed: false, notice: { artifactId: 'notice-1', opened: true, changed: true } };
                } },
            },
        } as unknown as BackgroundServiceContext;
        const adapter = createTriageIssueEventSourceAdapterV1({ pluginId: PLUGIN_ID,
            sourceLocalId: 'sentry-issues', displayName: 'Sentry', scanLimit: 100, scan: scanSentrySource });
        const input = { context, definition, definitions: [definition], source, isCurrent: async () => true };
        const baseline = await adapter.observe(input);
        expect(baseline.complete).toBe(true);
        expect(baseline.observations).toHaveLength(0);
        expect(boundary.capturedReadPaths).toHaveLength(2);
        expect(boundary.capturedMutationRequests).toHaveLength(0);
        if (!baseline.checkpoint) throw new Error('Expected resolved baseline checkpoint.');
        const sourceReadsBeforeSave = sourceReads;
        await adapter.save({ ...input, checkpoint: baseline.checkpoint });
        expect(boundary.retainedRowCount()).toBe(257);
        expect(boundary.capturedMutationRequests).toHaveLength(3);
        // The cycle read its source once, before the scan (210f791dfd0). Collection CAS
        // and request admission remain authoritative for each actual batch.
        expect(sourceReads - sourceReadsBeforeSave).toBe(0);
        for (let repeat = 0; repeat < 3; repeat++) {
            boundary.capturedReadPaths.length = 0;
            const unchanged = await adapter.observe(input);
            expect(unchanged.complete).toBe(true);
            expect(unchanged.observations).toHaveLength(0);
            expect(unchanged.checkpoint).toBeUndefined();
            expect(boundary.capturedReadPaths).toHaveLength(2);
            expect(boundary.capturedMutationRequests).toHaveLength(3);
        }
        nativeRows[256] = { ...nativeRows[256]!, status: 'unresolved' };
        const changed = await adapter.observe(input);
        expect(changed.observations).toHaveLength(1);
        expect(boundary.capturedMutationRequests).toHaveLength(4);
        expect(notices).toHaveLength(0);
        if (!changed.checkpoint) throw new Error('Expected transition checkpoint.');
        const retry = await adapter.observe(input);
        expect(retry.observations).toHaveLength(1);
        expect(retry.observations[0]).toMatchObject({ occurrenceId: changed.observations[0]!.occurrenceId,
            occurredAt: changed.observations[0]!.occurredAt, observedDelta: 0 });
        expect(boundary.capturedMutationRequests).toHaveLength(4);
        for (const unavailableSource of ['removed', 'changed'] as const) {
            configuredSourceState = unavailableSource;
            const scansBeforeNextCycle = scanRequests;
            const readsBeforeNextCycle = boundary.capturedReadPaths.length;
            expect(await adapter.observe(input)).toMatchObject({ observations: [], complete: false, nextEligibleAt: null });
            expect(scanRequests).toBe(scansBeforeNextCycle);
            expect(boundary.capturedReadPaths).toHaveLength(readsBeforeNextCycle);
            expect(notices).toHaveLength(0);
            expect(boundary.capturedMutationRequests).toHaveLength(4);
        }
        configuredSourceState = 'current';
        await adapter.save({ ...input, checkpoint: changed.checkpoint });
        expect(notices).toEqual([changed.observations[0]!.occurrenceId]);
        expect(boundary.capturedMutationRequests).toHaveLength(5);
        expect((await adapter.observe(input)).observations).toHaveLength(0);
        expect(boundary.capturedMutationRequests).toHaveLength(5);
        // Reusing a stale revision cannot advance the effective cursor.
        const collection = account.collection(collectionDefinition);
        const row = (await collection.query({ index: 'by-source', prefix: [SOURCE_INSTANCE_ID], order: 'asc', limit: 1 })).rows[0]!;
        expect(await collection.batch([{ kind: 'put', value: row.value, expectedRevision: 'absent' }]))
            .toMatchObject({ status: 'conflict' });
    });
});

it.each([
    { firstLabel: 'Checkout alerts', otherLabel: 'Payments alerts' },
    { firstLabel: undefined, otherLabel: undefined },
])('keeps separate Inbox notices for two watched sources ($firstLabel, $otherLabel)', async ({ firstLabel, otherLabel }) => {
    const otherInstance = { ...instance,
        instance: { ...instance.instance, sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e06' },
        binding: { ...instance.binding, account: { ...instance.binding.account, accountId: 'account-2' } },
    };
    const definitions = [
        definition,
        { ...definition, automationId: 'automation-2', triggerId: 'trigger-2',
            sourceSelectorId: '00000000-0000-4000-8000-000000000002',
            sourceConfig: { ...source, checkPeriodMs: 60_000 } },
        { ...definition, automationId: 'automation-3', triggerId: 'trigger-3',
            sourceSelectorId: '00000000-0000-4000-8000-000000000003',
            sourceInstanceId: otherInstance.instance.sourceInstanceId, sourceConfig: { ...source, instance: otherInstance } },
    ];
    // The catalog's saved definition can predate a display-only source edit.
    const configuredInstances = [
        { ...instance, ...(firstLabel && { locator: { v: 1 as const, displayLabel: firstLabel } }) },
        { ...otherInstance, ...(otherLabel && { locator: { v: 1 as const, displayLabel: otherLabel } }) },
    ];
    const controller = new AbortController();
    const signal = controller.signal;
    const home = createPlainAccountArtifactHttpBoundary();
    const store = createAccountArtifactStore({ credentials: home.credentials, getAccountEncryptionMode: async () => 'plain' });
    const checkpoint = TRIAGE_ISSUE_CHECKPOINT_COLLECTION_V1;
    const collectionBoundary = createHttpCollectionBoundary(checkpoint.indexes, 'plain');
    const storage = createAccountPluginDataStorageHost({
        contracts: [normalizePluginAccountCollectionContractV1({ pluginId: PLUGIN_ID,
            contribution: PluginAccountCollectionContributionV1Schema.parse(projectPluginAccountCollectionDeclaration(checkpoint.id, checkpoint)) })],
        readCredentials: async () => home.credentials,
        isCurrentAccount: () => true,
        resolveAccountScopeKey: () => 'watch-storage-fixture',
        resolveBaseUrl: () => 'https://watch-storage.example.test',
        resolveAccountEncryptionCurrentness: async () => ({ mode: 'plain', version: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }),
        http: collectionBoundary.http,
    }).bind({ pluginId: PLUGIN_ID, occurrenceId: 'watch-storage', signal, isOccurrenceCurrent: () => !signal.aborted });
    const seed = { plugin: { id: PLUGIN_ID, version: '0.0.0' },
        contribution: { id: 'issue-observer', qualifiedId: PLUGIN_ID + '/backgroundServices/issue-observer' },
        surface: 'background', occurrenceId: 'watch-storage', correlationId: 'watch-storage', signal,
        isOccurrenceCurrent: () => !signal.aborted } as const;
    const notifications = createStablePluginNotificationsService(seed, {
        categories: [{ pluginId: PLUGIN_ID, definition: { id: TRIAGE_ISSUE_NOTIFICATION_CATEGORY_ID_V1,
            kind: 'plugin', title: 'Watched issues', eventIds: [] } }],
        channels: [], async activateChannel() {}, readChannel: () => null,
        resolveNoticeArtifacts: async () => ({ accountId: 'owner', store }),
    });
    let firstSourceResolved = false;
    const scans: string[] = [];
    const scanServices: Parameters<typeof scanSentrySource>[1]['services'] = {
        connectedAccounts: {
            ...createUnavailablePluginServices().connectedAccounts,
            listAccounts: async () => ({ status: 'complete', accounts: configuredInstances.map(({ binding }) => ({
                account: binding.account, displayName: binding.account.accountId, state: 'connected',
                connectedAccountOrigins: ['https://us.sentry.io'], connectedAccountBases: ['https://us.sentry.io'],
            })) }),
            materializeListedAccount: async ({ account }) =>
                ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-' + account.accountId } }),
        },
        http: createPluginHttpFixture({ request: async input => {
            const credential = new Headers(input.headers).get('authorization');
            if (credential === null) throw new Error('Expected the watched source credentials');
            scans.push(credential);
            return { status: 200, finalUrl: input.url, headers: recorded.headers,
                body: new TextEncoder().encode(JSON.stringify([{ ...recorded.body[0],
                    status: firstSourceResolved && credential === 'Bearer fixture-account-1' ? 'resolved' : 'unresolved' }])) };
        } }),
    };
    const context = { ...seed, materialization: definition.observationTransport.watcherMaterializationRef,
        services: { storage: { account: storage }, notifications, events: { host: { subscribe: () => ({ dispose() {} }) } },
            actions: { execute: async (action: string | PluginContributionIdentityV1, raw: unknown) => {
                if (action === 'automation.event.sources.list') return { kind: 'page', revision: '1', definitions, nextCursor: null };
                if (action === 'automation.event.source.status.report') return {};
                if (action === 'automation.event.admit') return {
                    results: (raw as { definitions: readonly unknown[] }).definitions.map(() => ({ kind: 'observed', checkpointSafe: true })),
                };
                if (typeof action === 'object' && action.localId === SENTRY_ACTION_IDS.scan) {
                    const invocation = ActionInvokeInputSchema.parse({ action, input: raw });
                    return scanSentrySource(invocation.input, { signal, services: scanServices });
                }
                if (typeof action === 'object' && action.localId === TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1.localId) {
                    return { kind: 'read', status: 'complete', instances: configuredInstances.map(configured =>
                        ({ v: 1, lifecycle: 'active', configured })) };
                }
                throw new Error('Unexpected observer Action');
            } },
        },
    } as unknown as BackgroundServiceContext;
    const readNotices = () => Promise.all([...home.rows.keys()].map(async id => {
        const artifact = await store.read(id, { includeSharedAudience: false });
        return { id, notice: artifact && readAccountNoticeArtifactV1(artifact) };
    }));
    const projectInboxRow = ({ id, notice }: Awaited<ReturnType<typeof readNotices>>[number]) => notice
        && projectAccountNoticeInboxItemV1({ artifactId: id, serverId: 'watch-home', createdAt: 0,
            header: notice, pageRoute: '/inbox', pluginDisplayName: 'Sentry' });
    vi.useFakeTimers();
    const running = runSentryIssueObserver(context);
    try {
        await vi.advanceTimersByTimeAsync(0);
        expect(scans.sort()).toEqual(['Bearer fixture-account-1', 'Bearer fixture-account-2']);
        const opened = await readNotices();
        expect(opened).toHaveLength(2);
        const first = opened.find(row => row.notice?.investigation?.entry.sourceInstanceId === SOURCE_INSTANCE_ID);
        const other = opened.find(row => row.notice?.investigation?.entry.sourceInstanceId === otherInstance.instance.sourceInstanceId);
        expect(first?.notice).toMatchObject({ healthPhase: 'open', status: 'open', resolved: false });
        expect(other?.notice).toMatchObject({ healthPhase: 'open', status: 'open', resolved: false,
            investigation: { entry: { entryRef: first?.notice?.investigation?.entry.entryRef } } });

        if (!first || !other) throw new Error('Expected both watched issue notices');
        const readByline = (row: ReturnType<typeof projectInboxRow>) =>
            row && ('sourceLabel' in row ? row.sourceLabel : row.source.displayName);
        expect([readByline(projectInboxRow(first)), readByline(projectInboxRow(other))])
            .toEqual([firstLabel ?? 'Sentry', otherLabel ?? 'Sentry']);

        firstSourceResolved = true;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(scans.filter(credential => credential === 'Bearer fixture-account-1')).toHaveLength(2);
        expect(scans.filter(credential => credential === 'Bearer fixture-account-2')).toHaveLength(1);
        const recovered = await readNotices();
        expect(recovered).toHaveLength(2);
        expect(recovered).toEqual(expect.arrayContaining([
            { id: first?.id, notice: expect.objectContaining({ healthPhase: 'recovered', status: 'open', resolved: false }) },
            other,
        ]));

        expect(recovered.map(projectInboxRow)).toContainEqual(projectInboxRow(other));

        await vi.advanceTimersByTimeAsync(60_000);
        expect(scans.filter(credential => credential === 'Bearer fixture-account-1')).toHaveLength(3);
        expect(scans.filter(credential => credential === 'Bearer fixture-account-2')).toHaveLength(2);
        expect(await readNotices()).toEqual(recovered);
    } finally {
        controller.abort();
        await running;
        vi.useRealTimers();
        vi.restoreAllMocks();
    }
});
