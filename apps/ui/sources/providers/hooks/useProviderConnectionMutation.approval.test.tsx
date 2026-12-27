import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createProviderSettingsAccountHarness, createProviderConnectionViewFixture, installProviderConnectionsCatalogHttpBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { t } from '@/text';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const scopedAccount = createProviderSettingsAccountHarness();
const harness = scopedAccount.home;
installHomeGovernanceBoundaries(harness);
const navigation = createExpoRouterMock();
vi.doMock('expo-router', () => navigation.module);
const machineRpc = vi.fn<() => Promise<unknown>>(async () => { throw new Error('Unexpected Machine transport in Account approval test'); });
const providerHarness = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(providerHarness);
providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, () => machineRpc());
providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_PROBE, () => machineRpc());
// Socket transport is the boundary; scoped routing, Action admission and Inbox execution stay real.
await loadSyncSingletonForTests();
// Warm the real Action and in-place review graphs before the first press.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
const { useProviderConnectionMutation } = await import('./useProviderConnectionMutation');
const { useProviderEndpointConfiguration } = await import('./useProviderEndpointConfiguration');
const { useProviderGatewayConfiguration } = await import('./useProviderGatewayConfiguration');
const { mutateProviderConnection } = await import('@/providers/actions/client');
const { useProviderActionClient } = await import('@/providers/actions/useProviderActionClient');
const { useProviderConnectionModelsSection } = await import('@/components/settings/providers/models/useProviderConnectionModelsSection');

beforeEach(async () => {
    standardCleanup(); await scopedAccount.reset(); installHomeGovernanceBoundaries(harness);
    machineRpc.mockClear(); navigation.spies.push.mockClear();
});
afterEach(standardCleanup);

function connectionCatalog() {
    return ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [{ v: 1, id: 'pc_a', source: { kind: 'custom', template: buildCustomProviderTemplate({
            ...createCustomProviderDraft('openai-responses'), name: 'Approval source',
            baseUrl: 'https://models.example.test/v1', requiresApiKey: false,
        }) }, role: 'named', displayName: 'Approval source', displayNameMode: 'custom',
        revision: 1, createdAt: 1, updatedAt: 1 }],
    });
}

/** Stateful Home row transport; Account mutation, publication and receipt custody remain real. */
function installWritableCatalog(serverId: string, respondAfter?: PromiseLike<void>, catalog = connectionCatalog()) {
    return installProviderConnectionsCatalogHttpBoundary({ home: harness, serverId, catalog,
        reply: mutation => ({ respondAfter, body: { status: 'updated', revision: Number(mutation.expectedRevision) + 1, cursor: Number(mutation.expectedRevision) + 1 } }),
    });
}

describe('Provider mutation deferred approval', () => {
    it('keeps missing-key guidance through the real draft Action adapter', async () => {
        const { serverId } = await scopedAccount.restore({ accountId: 'account-keyless-draft', catalog: connectionCatalog(),
            machines: [createMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now() })] });
        const missingKey = createProviderErrorV1('provider_secret_missing', { connectionId: 'pc_draft', machineId: 'machine-a' });
        machineRpc.mockResolvedValueOnce({ status: 'error', error: missingKey });
        const hook = await renderHook(() => useProviderActionClient(serverId));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            let result: unknown;
            await act(async () => { result = await hook.getCurrent().probeProviderDraft({ serverId, machineId: 'machine-a',
                draftConnectionId: 'pc_draft', template: buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
                    name: 'Keyless draft', baseUrl: 'https://models.example.test/v1', requiresApiKey: true }), savedSecretId: null }); });
            expect(result).toEqual({ status: 'error', error: missingKey });
        } finally { await hook.unmount(); }
    });
    it.each(['connection', 'endpoint', 'gateway'] as const)('settles a designed %s Confirm without asking again', async kind => {
        const initialCatalog = connectionCatalog();
        if (kind === 'gateway') initialCatalog.connections[0] = ProviderConnectionsCatalogV1Schema.parse({
            ...initialCatalog, connections: [{ ...initialCatalog.connections[0],
                source: { kind: 'contribution', contributionKey: 'happier.provider.cliproxyapi/cliproxyapi' },
                deployment: { kind: 'managedLocal' },
            }],
        }).connections[0]!;
        const { serverId } = await scopedAccount.restore({ accountId: 'account-confirm', catalog: initialCatalog, machines: [], waivedActions: [] });
        const catalog = installWritableCatalog(serverId, undefined, initialCatalog);
        const source = initialCatalog.connections[0]!.source;
        const endpointTemplateId = source.kind === 'custom' ? source.template.endpointTemplates[0]!.id : '';
        const resolveTarget = () => null;
        const refresh = async () => {};
        const connection = createProviderConnectionViewFixture({ connectionId: 'pc_a' });
        const hook = await renderHook(() => {
            const mutation = useProviderConnectionMutation({ serverId, resolveTarget, refresh });
            return { mutation,
                endpoint: useProviderEndpointConfiguration({ connection, machineId: null, mutation, onChange: refresh }),
                gateway: useProviderGatewayConfiguration({ connection: catalog.catalog.connections[0]!, machineId: null, mutation }),
                ready: useProviderActionClient(serverId).ready };
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        let result: unknown;
        await act(async () => {
            const current = hook.getCurrent();
            result = kind === 'connection'
                ? await current.mutation.run({ action: 'delete', connectionId: 'pc_a' }, 'delete', { confirmed: true })
                : kind === 'endpoint'
                    ? await current.endpoint.patch({ scope: 'account', endpointTemplateId, publicHeaders: { 'x-policy': 'confirmed' } })
                    : await current.gateway.save({ gatewayPlacement: { kind: 'machine', machineId: 'machine-a' } });
        });
        expect(result).toEqual(kind === 'connection' ? expect.objectContaining({ status: 'success' }) : true);
        expect(catalog.writes).toBe(1);
        expect(confirm).not.toHaveBeenCalled();
        expect(harness.artifacts(serverId).list()).toEqual([]);
        expect(navigation.spies.push).not.toHaveBeenCalled();
    });

    /** The person's own press answers an Ask policy in the native review: no approval Artifact exists to follow. */
    async function pressWithNativeReview<T>(press: () => Promise<T>, decision: 'approve' | 'reject' | 'pending') {
        const { Modal } = await import('@/modal');
        let decide!: (approved: boolean) => void;
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementationOnce(decision === 'pending'
            ? () => new Promise<boolean>(resolve => { decide = resolve; }) : async () => decision === 'approve');
        return { confirm, decide: (approved: boolean) => decide(approved), start: async () => {
            let pending!: Promise<Readonly<{ value: T } | { failure: unknown }>>;
            await act(async () => {
                // Settled at once: a rejection is the outcome under test, never an unhandled one.
                pending = press().then(value => ({ value }), failure => ({ failure }));
                await Promise.resolve();
            });
            // Wrapped so awaiting `start` never awaits the press itself.
            return { done: pending };
        } };
    }

    it('settles a rejected native review as the person\'s decision, not a failure to present', async () => {
        const { serverId } = await scopedAccount.restore({ accountId: 'account-a', catalog: connectionCatalog(), machines: [] });
        const catalog = installWritableCatalog(serverId);
        await harness.requireUiApproval(serverId, 'providers.connections.delete');
        const resolveTarget = () => ({ machineId: 'machine-a', serverId });
        const hook = await renderHook(() => useProviderConnectionMutation({ serverId, resolveTarget, refresh: async () => {} }));
        const review = await pressWithNativeReview(async () => hook.getCurrent().run({ action: 'delete', connectionId: 'pc_a' }), 'reject');
        const { done } = await review.start();
        let execution: unknown;
        await act(async () => { const settled = await done; execution = 'value' in settled ? settled.value : undefined; });
        expect(review.confirm).toHaveBeenCalledOnce();
        expect(execution).toBeNull();
        expect(hook.getCurrent().error).toBeNull();
        expect(hook.getCurrent().isPending('delete:pc_a')).toBe(false);
        expect(catalog.writes).toBe(0);
        expect(harness.artifacts(serverId).list()).toEqual([]);
        expect(machineRpc).not.toHaveBeenCalled();
    });

    it.each([
        ['for every machine', { account: { apiKey: 'secret-a' } }, true],
        ['for one machine', { byMachineId: { 'machine-a': { apiKey: 'secret-a' } } }, true],
        ['nowhere', undefined, false],
    ] as const)('says before removing a provider whose key is saved %s whether that key stays', async (_where, bindings, stays) => {
        const saved = connectionCatalog();
        const { serverId } = await scopedAccount.restore({ accountId: 'account-a', machines: [], catalog: ProviderConnectionsCatalogV1Schema.parse({
            ...saved, ...(bindings ? { secretBindingsByConnectionId: { pc_a: bindings } } : {}) }) });
        await harness.requireUiApproval(serverId, 'providers.connections.delete');
        const hook = await renderHook(() => useProviderConnectionMutation({ serverId, resolveTarget: () => ({ machineId: 'machine-a', serverId }), refresh: async () => {} }));
        const review = await pressWithNativeReview(async () => hook.getCurrent().run({ action: 'delete', connectionId: 'pc_a' }), 'reject');
        const { done } = await review.start();
        await act(async () => { await done; });
        expect(review.confirm).toHaveBeenCalledOnce();
        const question = String(review.confirm.mock.calls[0]?.[1]);
        expect(question).toContain(t('settingsProviders.detail.deleteDescription'));
        expect(question.includes(t('settingsProviders.detail.deleteKeyStays'))).toBe(stays);
    });

    it('holds the mutation at its native review and runs it once after the person confirms', async () => {
        const { serverId } = await scopedAccount.restore({ accountId: 'account-a', catalog: connectionCatalog(), machines: [] });
        const catalog = installWritableCatalog(serverId);
        await harness.requireUiApproval(serverId, 'providers.connections.delete');
        const resolveTarget = () => ({ machineId: 'machine-a', serverId });
        const hook = await renderHook(() => useProviderConnectionMutation({ serverId, resolveTarget, refresh: async () => {} }));
        const review = await pressWithNativeReview(async () => hook.getCurrent().run({ action: 'delete', connectionId: 'pc_a' }), 'pending');
        const { done: execution } = await review.start();
        await waitForHomeGovernance(() => expect(review.confirm).toHaveBeenCalledOnce());
        expect(hook.getCurrent().isPending('delete:pc_a')).toBe(true);
        expect(catalog.writes).toBe(0);
        expect(harness.artifacts(serverId).list()).toEqual([]);
        await act(async () => { review.decide(true); await expect(execution).resolves.toMatchObject({ value: { status: 'success', action: 'delete' } }); });
        expect(hook.getCurrent().error).toBeNull();
        expect(hook.getCurrent().isPending('delete:pc_a')).toBe(false);
        expect(catalog.catalog.connections).toEqual([]);
        expect(catalog.writes).toBe(1);
        expect(review.confirm).toHaveBeenCalledOnce();
        expect(machineRpc).not.toHaveBeenCalled();
    });

    it('keeps a manual model draft and writes nothing when the person rejects its native review', async () => {
        const { serverId } = await scopedAccount.restore({ accountId: 'account-model-review', catalog: connectionCatalog(), machines: [] });
        const catalog = installWritableCatalog(serverId);
        await harness.requireUiApproval(serverId, 'providers.models.manual.add');
        const resolveCurrentTarget = () => null;
        const connection = createProviderConnectionViewFixture({ connectionId: 'pc_a', probeCapability: 'none' });
        const hook = await renderHook(() => useProviderConnectionModelsSection({ declarationContext: { kind: 'account' }, connectionId: 'pc_a', connection,
            enabled: true, machineId: null, serverId, resolveCurrentTarget }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().initialLoading).toBe(false));
        await act(async () => { hook.getCurrent().onManualModelTextChange('manual-review-model'); });
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        await act(async () => { hook.getCurrent().onSaveManualEditor(); });
        await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledOnce());
        await waitForHomeGovernance(() => expect(hook.getCurrent().savingManualModels).toBe(false));
        expect(hook.getCurrent()).toMatchObject({ pendingApproval: null, manualModelText: 'manual-review-model' });
        expect(harness.artifacts(serverId).list()).toEqual([]);
        expect(catalog.writes).toBe(0);
        expect(machineRpc).not.toHaveBeenCalled();
    });

    it.each(['saved probe', 'draft probe'] as const)(
        'settles a rejected native review of a %s without a machine effect', async kind => {
            const { serverId } = await scopedAccount.restore({ accountId: 'account-a', catalog: connectionCatalog() });
            await harness.requireUiApproval(serverId, 'providers.probe');
            const hook = await renderHook(() => useProviderActionClient(serverId));
            await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
            const client = hook.getCurrent();
            const press = () => kind === 'draft probe'
                ? client.probeProviderDraft({ serverId, machineId: 'machine-a', draftConnectionId: 'pc_draft',
                    template: buildCustomProviderTemplate({ ...createCustomProviderDraft('openai-responses'),
                        name: 'Draft approval source', baseUrl: 'https://models.example.test/v1', requiresApiKey: false }),
                    savedSecretId: null })
                : client.probeProviderConnection({ serverId, machineId: 'machine-a', connectionId: 'pc_a' });
            const review = await pressWithNativeReview(press, 'reject');
            let failure: unknown;
            const { done } = await review.start();
            await act(async () => { const settled = await done; failure = 'failure' in settled ? settled.failure : undefined; });
            expect(review.confirm).toHaveBeenCalledOnce();
            expect(failure).toBeDefined();
            expect(hook.getCurrent().pendingApproval).toBeNull();
            expect(harness.artifacts(serverId).list()).toEqual([]);
            expect(navigation.spies.push).not.toHaveBeenCalled();
            expect(machineRpc).not.toHaveBeenCalled();
        },
    );

    it('ends a pending native review on Account retirement even when the explicit caller signal stays live', async () => {
        const serverId = await harness.addHome({ name: 'Provider load approval', serverUrl: 'https://provider-load-approval.test', accountId: 'account-a' });
        await harness.requireUiApproval(serverId, 'providers.models.load');
        const hook = await renderHook(() => useProviderActionClient(serverId));
        await waitForHomeGovernance(() => expect(hook.getCurrent().ready).toBe(true));
        const caller = new AbortController();
        let settlement: unknown = 'pending';
        const review = await pressWithNativeReview(() => hook.getCurrent().loadProviderModel({ serverId, machineId: 'machine-a', connectionId: 'pc_a',
            modelId: 'model-a', signal: caller.signal,
        }).then(value => { settlement = { value }; }, failure => { settlement = { failure }; }), 'pending');
        let execution: Promise<unknown> | undefined;
        try {
            execution = (await review.start()).done;
            await waitForHomeGovernance(() => expect(review.confirm).toHaveBeenCalledOnce());
            expect(settlement).toBe('pending');
            await act(async () => { await harness.switchAccount(serverId, 'account-b'); });
            await flushHookEffects();
            expect(settlement).toMatchObject({ failure: { code: 'cancelled' } });
            expect(caller.signal.aborted).toBe(false);
            expect(harness.artifacts(serverId).list()).toEqual([]);
            expect(machineRpc).not.toHaveBeenCalled();
        } finally {
            review.decide(false);
            await act(async () => { caller.abort(); await execution; });
        }
    });

    it('retains a committed Account mutation with an unknown outcome when retirement aborts its receipt', async () => {
        const { serverId } = await scopedAccount.restore({ accountId: 'account-a', catalog: connectionCatalog(), machines: [],
            waivedActions: ['providers.connections.delete'] });
        let releaseResponse: () => void = () => {};
        const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
        const catalog = installWritableCatalog(serverId, responseGate);
        const capturedAccount = new AbortController();
        const settled = mutateProviderConnection({ serverId,
            request: { action: 'delete', connectionId: 'pc_a' },
        }, { scope: { serverId, accountId: 'account-a' }, signal: capturedAccount.signal,
            onApprovalPending: () => { throw new Error('The Account waived approval for this direct mutation'); },
        }).then(value => ({ value }), failure => ({ failure }));
        try {
            await waitForHomeGovernance(() => expect(catalog.writes).toBe(1));
            await harness.switchAccount(serverId, 'account-b');
            capturedAccount.abort();
            releaseResponse();
            await expect(settled).resolves.toMatchObject({ failure: {
                code: 'provider_catalog_outcome_unknown', details: { status: 'outcome_unknown' },
            } });
        } finally {
            releaseResponse();
            await settled;
        }
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(catalog.catalog.connections).toEqual([]);
        expect(catalog.writes).toBe(1);
        expect(machineRpc).not.toHaveBeenCalled();
    });

});
