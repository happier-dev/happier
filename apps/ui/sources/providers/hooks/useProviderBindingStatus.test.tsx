import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createProviderErrorV1} from '@happier-dev/protocol/providers/errors';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { presentSessionProviderBinding } from '@/providers/session/presentation';
import { composeProviderSettingsV1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1,
    ProviderConnectionsCatalogV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { projectSessionModelSelectionV2ToV1, SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { setProviderExperimentalConfirmationV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { hasProviderExperimentalConfirmation } from '@happier-dev/protocol/providers/settings/v1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getProviderCatalogSnapshot, readProviderCatalogConnection } from '@/sync/store/settings/providerCatalogSnapshot';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readAccountAgentProviderRequirements, readAccountProviderDeclarations,
    type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { DaemonProviderBindingStatusResponseV1Schema } from '@happier-dev/protocol/rpc';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

const describeProviderBindingStatus = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: Readonly<{ payload: unknown }>) => describeProviderBindingStatus(request.payload, request),
}));
const account = createProviderSettingsAccountHarness();
let serverId = '';
// Machine-targeted Actions admit only Machines the requester's Home lists (an unlisted one is access loss).
const machines = ['machine-a', 'machine-b'].map(id => createMachineFixture({ id, activeAt: Date.now() }));

const { useProviderBindingStatus } = await import('./useProviderBindingStatus');

describe('useProviderBindingStatus', () => {
    beforeEach(async () => {
        describeProviderBindingStatus.mockReset();
        serverId = (await account.restore({ machines })).serverId;
    });
    afterEach(async () => {
        standardCleanup();
        await account.reset();
    });

    const launchBinding = {
        v: 1 as const, connectionId: ProviderConnectionIdSchema.parse('pc_launch'), contributionKey: null, connectionRevision: 1,
        protocol: 'openai-responses' as const, materialization: 'engineConfig' as const,
        compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
        displaySnapshot: { providerName: 'Gateway', connectionName: 'Launch', connectionRole: 'named' as const,
            connectionDisplayNameMode: 'custom' as const },
    };
    const selection = {
        v: 1 as const, updatedAt: 2,
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: launchBinding.connectionId, modelId: 'next' },
    };
    function useBindingPresentation() {
        const result = useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId, selection, launchBinding });
        return { ...result, banner: presentSessionProviderBinding({ binding: launchBinding, status: result.status, error: result.error }).banner };
    }

    it('keeps the banner absent throughout a successful current read on the Session Home', async () => {
        serverId = await account.addHome({ name: 'Session Home', serverUrl: 'https://provider-binding-peer.test',
            serverIdentityId: 'srv_binding_peer', accountId: 'peer-session', currentAccount: true, active: false, machines });
        describeProviderBindingStatus.mockResolvedValue({ status: 'current' });
        const banners: unknown[] = [];
        const rendered = await renderHook(() => {
            const result = useBindingPresentation();
            banners.push(result.banner);
            return result;
        });
        expect(rendered.getCurrent().banner).toBeNull();
        await waitForHomeGovernance(() => expect(rendered.getCurrent().loading).toBe(false));
        expect(rendered.getCurrent()).toMatchObject({ status: { status: 'current' }, error: null, loading: false, banner: null });
        expect(banners.every(banner => banner === null)).toBe(true);
        expect(describeProviderBindingStatus).toHaveBeenLastCalledWith(
            { machineId: 'machine-a', agentTargetKey: selection.ref.agentTargetKey, selection, launchBinding },
            expect.objectContaining({ serverId: 'srv_binding_peer', accountId: 'peer-session', machineId: 'machine-a', method: 'daemon.providers.binding.status' }),
        );
    });

    it('presents a typed daemon deadline as unanswered and clears it after a successful retry', async () => {
        describeProviderBindingStatus.mockResolvedValueOnce({
            error: 'RPC request timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE,
        }).mockResolvedValueOnce({ status: 'current' });
        const rendered = await renderHook(useBindingPresentation);
        expect(rendered.getCurrent()).toMatchObject({ loading: false,
            error: { code: 'agent_timeout', retryable: true, action: 'retry' },
            banner: { kind: 'status-error', action: 'retry', errorPresentation: {
                titleKey: 'settingsProviders.errors.machineTimeoutTitle',
            } },
        });
        await act(async () => { await rendered.getCurrent().refresh(); });
        expect(rendered.getCurrent()).toMatchObject({ status: { status: 'current' }, error: null, banner: null });
    });

    it.each([false, true])('retains the typed failure until retry settles (persistent failure: %s)', async persistent => {
        const failure = createProviderErrorV1('provider_catalog_unavailable', { connectionId: 'pc_launch', machineId: 'machine-a' });
        let settle!: () => void;
        const retry = new Promise<{ status: 'current' }>((resolve, reject) => {
            settle = () => persistent ? reject(failure) : resolve({ status: 'current' });
        });
        // Only the Machine Action transport is mocked; Action dispatch, error parsing,
        // mounted read custody and banner presentation all run their production logic.
        describeProviderBindingStatus.mockRejectedValueOnce(failure).mockReturnValueOnce(retry);
        const rendered = await renderHook(useBindingPresentation);
        expect(rendered.getCurrent()).toMatchObject({ status: null, error: failure, loading: false,
            banner: { kind: 'status-error', action: 'retry' } });
        let refresh!: Promise<void>;
        await act(async () => { refresh = rendered.getCurrent().refresh(); });
        expect(rendered.getCurrent()).toMatchObject({ error: failure, loading: true,
            banner: { kind: 'status-error', action: 'retry' } });
        await act(async () => { settle(); await refresh; });
        expect(rendered.getCurrent()).toMatchObject(persistent
            ? { status: null, error: failure, loading: false, banner: { kind: 'status-error', action: 'retry' } }
            : { status: { status: 'current' }, error: null, loading: false, banner: null });
    });

    it('offers Retry for a settled catalog failure and clears it after a current binding read', async () => {
        const failure = createProviderErrorV1('provider_catalog_unavailable', { connectionId: 'pc_launch', machineId: 'machine-a' });
        describeProviderBindingStatus.mockResolvedValueOnce({ status: 'incompatible', error: failure })
            .mockResolvedValueOnce({ status: 'current' });
        const rendered = await renderHook(useBindingPresentation);
        expect(rendered.getCurrent()).toMatchObject({ status: { status: 'incompatible', error: failure }, loading: false,
            banner: { kind: 'status-error', action: 'retry' } });
        await act(async () => { await rendered.getCurrent().refresh(); });
        expect(rendered.getCurrent()).toMatchObject({ status: { status: 'current' }, error: null, loading: false, banner: null });
    });

    it.each([false, true])('rechecks attention after a completed turn without hiding an unresolved binding failure (persistent: %s)', async persistent => {
        const failure = createProviderErrorV1('provider_catalog_unavailable', { connectionId: 'pc_launch', machineId: 'machine-a' });
        let settle!: () => void;
        const recoveredRead = new Promise<unknown>(resolve => {
            settle = () => resolve(persistent ? { status: 'incompatible', error: failure } : { status: 'current' });
        });
        describeProviderBindingStatus.mockResolvedValueOnce({ status: 'incompatible', error: failure })
            .mockReturnValueOnce(recoveredRead);
        const rendered = await renderHook(({ completedTurnObservedAt }: { completedTurnObservedAt: number | null }) => {
            const result = useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId,
                selection, launchBinding, completedTurnObservedAt });
            return { ...result, banner: presentSessionProviderBinding({ binding: launchBinding, status: result.status, error: result.error }).banner };
        }, { initialProps: { completedTurnObservedAt: 99 as number | null } });
        expect(rendered.getCurrent()).toMatchObject({ loading: false, banner: { kind: 'status-error', action: 'retry' } });
        await rendered.rerender({ completedTurnObservedAt: null });
        expect(rendered.getCurrent()).toMatchObject({ loading: false, banner: { kind: 'status-error', action: 'retry' } });
        await rendered.rerender({ completedTurnObservedAt: 100 });
        expect(rendered.getCurrent()).toMatchObject({ loading: true, banner: { kind: 'status-error', action: 'retry' } });
        await act(async () => { settle(); });
        expect(rendered.getCurrent()).toMatchObject(persistent
            ? { loading: false, banner: { kind: 'status-error', action: 'retry' } }
            : { loading: false, status: { status: 'current' }, banner: null });
        await rendered.rerender({ completedTurnObservedAt: 100 });
        expect(rendered.getCurrent().loading).toBe(false);
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(2);
    });

    it('rechecks a current binding once per pushed binding refusal and retains current until the read settles', async () => {
        let settle!: () => void;
        const changedRead = new Promise<unknown>(resolve => {
            settle = () => resolve({ status: 'changed', nextBindingSecurityFingerprint: 'binding-security:v1:next' });
        });
        describeProviderBindingStatus.mockResolvedValueOnce({ status: 'current' }).mockReturnValueOnce(changedRead);
        const rendered = await renderHook(({ bindingRefusalObservedAt }: { bindingRefusalObservedAt: number | null }) =>
            useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId,
                selection, launchBinding, bindingRefusalObservedAt }),
        { initialProps: { bindingRefusalObservedAt: null as number | null } });
        expect(rendered.getCurrent().status).toEqual({ status: 'current' });
        const initialReads = describeProviderBindingStatus.mock.calls.length;
        await rendered.rerender({ bindingRefusalObservedAt: 100 });
        expect(rendered.getCurrent()).toMatchObject({ status: { status: 'current' }, loading: true });
        expect(describeProviderBindingStatus.mock.calls.length - initialReads).toBe(1);
        await rendered.rerender({ bindingRefusalObservedAt: 100 });
        expect(describeProviderBindingStatus.mock.calls.length - initialReads).toBe(1);
        await act(async () => { settle(); });
        expect(rendered.getCurrent()).toMatchObject({ loading: false,
            status: { status: 'changed', nextBindingSecurityFingerprint: 'binding-security:v1:next' } });
        await rendered.rerender({ bindingRefusalObservedAt: 100 });
        expect(describeProviderBindingStatus.mock.calls.length - initialReads).toBe(1);
    });

    it('names a computer that goes offline while the Session is open and clears it when the computer returns', async () => {
        const offline = createProviderErrorV1('machine_offline', { connectionId: 'pc_launch', machineId: 'machine-a' });
        describeProviderBindingStatus.mockResolvedValueOnce({ status: 'current' }).mockRejectedValueOnce(offline)
            .mockResolvedValueOnce({ status: 'current' });
        const rendered = await renderHook(({ machineReachable }: { machineReachable: boolean | null }) => {
            const result = useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId, selection, launchBinding, machineReachable });
            return { ...result, banner: presentSessionProviderBinding({ binding: launchBinding, status: result.status, error: result.error }).banner };
        }, { initialProps: { machineReachable: null as boolean | null } });
        await waitForHomeGovernance(() => expect(rendered.getCurrent().status).toEqual({ status: 'current' }));

        await rendered.rerender({ machineReachable: true });
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(1);

        await rendered.rerender({ machineReachable: false });
        await waitForHomeGovernance(() => expect(rendered.getCurrent().banner).toMatchObject({ kind: 'status-error',
            errorPresentation: { titleKey: 'settingsProviders.errors.machineOfflineTitle' } }));

        await rendered.rerender({ machineReachable: true });
        await waitForHomeGovernance(() => expect(rendered.getCurrent()).toMatchObject({ status: { status: 'current' }, banner: null }));
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(3);
    });

    it('does no binding RPC work for healthy completed turns', async () => {
        describeProviderBindingStatus.mockResolvedValue({ status: 'current' });
        const rendered = await renderHook(({ completedTurnObservedAt }: { completedTurnObservedAt: number | null }) =>
            useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId,
                selection, launchBinding, completedTurnObservedAt }),
        { initialProps: { completedTurnObservedAt: null as number | null } });
        expect(rendered.getCurrent().status).toEqual({ status: 'current' });
        const reads = describeProviderBindingStatus.mock.calls.length;
        for (let turn = 1; turn <= 3; turn += 1) {
            await rendered.rerender({ completedTurnObservedAt: turn });
        }
        expect(describeProviderBindingStatus.mock.calls.length - reads).toBe(0);
    });

    it.each(['agent', 'provider'] as const)('observes selected %s declaration changes without reading for unrelated projection changes', async family => {
        const declaration = readAccountProviderDeclarations({ kind: 'account' })[0]!;
        const providerBinding = { ...launchBinding, contributionKey: declaration.contributionKey };
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            agentsById: { codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                providerRequirements: readAccountAgentProviderRequirements(selection.ref.agentTargetKey, { kind: 'account' }) } },
            familiesById: { providers: { family: 'providers', entriesById: {
                [declaration.contributionKey]: { id: declaration.contributionKey, pluginId: declaration.contributionKey.split('/')[0],
                    provenance: declaration.provenance, sourceKind: 'path', definition: declaration.definition },
            } } },
        });
        describeProviderBindingStatus.mockResolvedValue({ status: 'current' });
        const rendered = await renderHook(({ declarationContext }: { declarationContext: ProviderDeclarationContext }) =>
            useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId,
                selection, launchBinding: providerBinding, declarationContext }),
        { initialProps: { declarationContext: { kind: 'machine', projection } } });
        const reads = describeProviderBindingStatus.mock.calls.length;
        await rendered.rerender({ declarationContext: { kind: 'machine', projection: { ...projection, generation: 2 } } });
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(reads);
        const unavailable = DaemonProviderBindingStatusResponseV1Schema.parse({ status: 'contribution_unavailable',
            error: createProviderErrorV1('provider_contribution_unavailable', { connectionId: launchBinding.connectionId }) });
        describeProviderBindingStatus.mockResolvedValue(unavailable);
        await rendered.rerender({ declarationContext: { kind: 'machine', projection: family === 'agent'
            ? { ...projection, agentsById: {} }
            : { ...projection, familiesById: {} } } });
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(reads + 1);
        expect(rendered.getCurrent().status).toEqual(unavailable);
    });

    it('rereads selected grant changes from Home push, but not unrelated catalog changes', async () => {
        let catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: ['pc_launch', 'pc_other'].map(id => ({ v: 1, id,
                source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' }, role: 'named',
                displayName: id, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 })),
            accountGrants: [{ v: 1, connectionId: 'pc_launch', connectionSecurityFingerprint: 'connection-security:v1:a', confirmedAt: 1 }],
        });
        serverId = (await account.restore({ catalog, machines })).serverId;
        const scope = { serverId, accountId: 'account-a' };
        describeProviderBindingStatus.mockResolvedValue({ status: 'current' });
        const rendered = await renderHook(useBindingPresentation);
        await act(async () => {
            await vi.waitFor(() => expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision: 1 }));
        });
        const selected = readProviderCatalogConnection(scope, 'pc_launch');
        const reads = describeProviderBindingStatus.mock.calls.length;
        const row = account.readCatalogRow();
        if (!row) throw new Error('Expected catalog HTTP boundary');
        const push = async (revision: number) => {
            row.revision = revision;
            row.content = { t: 'plain', v: catalog };
            await act(async () => {
                publishHomeAccountChange(serverId, [PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1], { source: 'socket', changeKinds: ['account'] });
                await vi.waitFor(() => expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision }));
            });
        };
        catalog = { ...catalog, connections: catalog.connections.map(connection => connection.id === 'pc_other'
            ? { ...connection, displayName: 'Renamed elsewhere', revision: 2 } : connection) };
        await push(2);
        expect(readProviderCatalogConnection(scope, 'pc_launch')).toBe(selected);
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(reads);
        const disabled = DaemonProviderBindingStatusResponseV1Schema.parse({ status: 'disabled',
            error: createProviderErrorV1('provider_connection_disabled', { connectionId: launchBinding.connectionId }) });
        describeProviderBindingStatus.mockResolvedValue(disabled);
        catalog = { ...catalog, accountGrants: [] };
        await push(3);
        expect(readProviderCatalogConnection(scope, 'pc_launch')).toBe(selected);
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(reads + 1);
        expect(rendered.getCurrent().status).toEqual(disabled);
        expect(rendered.getCurrent().banner).not.toBeNull();
    });

    const qualifiedClaude = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' });
    it.each([
        ['model', qualifiedClaude, 'backend:claude'],
        ['model', 'backend:claude', qualifiedClaude],
        ['connection', qualifiedClaude, qualifiedClaude],
    ] as const)('rereads %s confirmation changes for selection %s and approval %s', async (scopeKind, agentTargetKey, approvalAgentTargetKey) => {
        const { connectionId, compatibilityFingerprint } = launchBinding;
        const { modelId } = selection.ref;
        const selected = projectSessionModelSelectionV2ToV1(SessionModelSelectionV2Schema.parse({
            v: 2, updatedAt: 2, ref: { source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId },
        }));
        let catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' },
                role: 'named', displayName: 'Launch', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const confirm = (key: string, fingerprint: string) => {
            catalog = splitProviderSettingsV1(setProviderExperimentalConfirmationV1(composeProviderSettingsV1(catalog, {}), {
                connectionId, agentTargetKey: key, modelId: scopeKind === 'connection' ? null : modelId,
                compatibilityFingerprint: fingerprint, confirmedAt: 2,
            })).catalog;
        };
        // The connection-wide writer keeps confirmations for other offers on the same connection.
        if (scopeKind === 'connection') confirm(agentTargetKey, 'compatibility:v1:other');
        serverId = (await account.restore({ catalog, machines })).serverId;
        const scope = { serverId, accountId: 'account-a' };
        const incompatible = DaemonProviderBindingStatusResponseV1Schema.parse({ status: 'incompatible',
            error: createProviderErrorV1('provider_compatibility_unverified', { connectionId }) });
        describeProviderBindingStatus.mockImplementation(async () => hasProviderExperimentalConfirmation({
            providerSettings: catalog, connectionId, agentTargetKey, modelId, compatibilityFingerprint,
            confirmationScope: scopeKind === 'connection' ? { kind: 'connection' } : { kind: 'model', modelId },
        }) ? { status: 'current' } : incompatible);
        const rendered = await renderHook(() => {
            const result = useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId, selection: selected, launchBinding });
            return { ...result, banner: presentSessionProviderBinding({ binding: launchBinding, status: result.status, error: result.error }).banner };
        });
        await act(async () => {
            await vi.waitFor(() => expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision: 1 }));
        });
        expect(rendered.getCurrent().banner).toMatchObject({ kind: 'incompatible' });
        const reads = describeProviderBindingStatus.mock.calls.length;
        const row = account.readCatalogRow();
        if (!row) throw new Error('Expected catalog HTTP boundary');
        const publish = async (revision: number) => {
            row.revision = revision;
            row.content = { t: 'plain', v: catalog };
            await act(async () => {
                publishHomeAccountChange(serverId, [PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1], { source: 'socket', changeKinds: ['account'] });
                await vi.waitFor(() => expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision }));
            });
        };
        confirm('agent:acme.agent/claude', compatibilityFingerprint);
        await publish(2);
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(reads);
        confirm(approvalAgentTargetKey, compatibilityFingerprint);
        await publish(3);
        expect(rendered.getCurrent()).toMatchObject({ status: { status: 'current' }, banner: null });
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(reads + 1);
    });

    it('clears a successful binding status immediately when its machine scope changes', async () => {
        let resolveB!: (value: unknown) => void;
        describeProviderBindingStatus
            .mockResolvedValueOnce({ status: 'current' })
            .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }));
        const value: { current: ReturnType<typeof useProviderBindingStatus> | null } = { current: null };
        const selection = {
            v: 1 as const, updatedAt: 2,
            ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_launch'), modelId: 'next' },
        };
        const launchBinding = {
            v: 1 as const, connectionId: ProviderConnectionIdSchema.parse('pc_launch'), contributionKey: null, connectionRevision: 1,
            protocol: 'openai-responses' as const, materialization: 'engineConfig' as const,
            compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
            displaySnapshot: { providerName: 'Gateway', connectionName: 'Launch', connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const },
        };
        function Harness(props: { machineId: string }) {
            value.current = useProviderBindingStatus({
                enabled: true, machineId: props.machineId, serverId, selection, launchBinding,
            });
            return React.createElement('View');
        }
        const screen = await renderScreen(<Harness machineId="machine-a" />);
        await act(async () => {});
        expect(value.current?.status).toEqual({ status: 'current' });
        await screen.update(<Harness machineId="machine-b" />);
        expect(value.current?.status).toBeNull();
        await act(async () => resolveB({ status: 'current' }));
    });

    it('clears Account A, rejects its late status, and starts one Account B read when routing ids stay equal', async () => {
        let resolveA!: (value: unknown) => void;
        let resolveB!: (value: unknown) => void;
        describeProviderBindingStatus
            .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }))
            .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }));
        const value: { current: ReturnType<typeof useProviderBindingStatus> | null } = { current: null };
        const selection = {
            v: 1 as const,
            updatedAt: 2,
            ref: {
                agentTargetKey: 'agent:happier.agent.codex/codex',
                providerConnectionId: ProviderConnectionIdSchema.parse('pc_launch'),
                modelId: 'next',
            },
        };
        const launchBinding = {
            v: 1 as const,
            connectionId: ProviderConnectionIdSchema.parse('pc_launch'),
            contributionKey: null,
            connectionRevision: 1,
            protocol: 'openai-responses' as const,
            materialization: 'engineConfig' as const,
            compatibilityFingerprint: 'compatibility:v1:a',
            bindingSecurityFingerprint: 'binding-security:v1:a',
            displaySnapshot: {
                providerName: 'Gateway', connectionName: 'Launch', connectionRole: 'named' as const,
                connectionDisplayNameMode: 'custom' as const,
            },
        };
        function Harness() {
            value.current = useProviderBindingStatus({
                enabled: true, machineId: 'machine-a', serverId, selection, launchBinding,
            });
            return React.createElement('View');
        }
        const screen = await renderScreen(<Harness />);
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(1);

        await act(async () => {
            await account.restore({ accountId: 'account-b', machines });
            await screen.update(<Harness />);
        });

        expect(value.current?.status).toBeNull();
        await act(async () => {});
        expect(describeProviderBindingStatus).toHaveBeenCalledTimes(2);

        await act(async () => {
            resolveA({ status: 'changed', nextBindingSecurityFingerprint: 'binding-security:v1:stale' });
        });
        expect(value.current?.status).toBeNull();

        await act(async () => {
            resolveB({ status: 'current' });
        });
        expect(value.current?.status).toEqual({ status: 'current' });
    });

    it('does not call the daemon without one exact provider-bound launch tuple', async () => {
        function Harness() {
            useProviderBindingStatus({ enabled: true, machineId: 'machine-a', serverId, selection: null, launchBinding: null });
            return React.createElement('View');
        }
        await renderScreen(<Harness />);
        await act(async () => {});
        expect(describeProviderBindingStatus).not.toHaveBeenCalled();
    });

    it('a host hidden and shown again renders only when its binding status really changed', async () => {
        // A phone Session switch hides one Session and shows another: each show re-reads through `active`.
        const listeners = new Set<() => void>();
        let active = true;
        const activity = { get: () => active, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
        const setActive = (next: boolean) => { active = next; for (const listener of [...listeners]) listener(); };
        const renders = { unbound: 0, switched: 0 };
        function Unbound() {
            renders.unbound += 1;
            useProviderBindingStatus({ enabled: true, active: activity, machineId: 'machine-a', serverId, selection: null, launchBinding: null });
            return React.createElement('View');
        }
        function Switched() {
            renders.switched += 1;
            useProviderBindingStatus({ enabled: true, active: activity, machineId: 'machine-a', serverId, launchBinding,
                selection: { ...selection, ref: { ...selection.ref, providerConnectionId: ProviderConnectionIdSchema.parse('pc_next') } } });
            return React.createElement('View');
        }
        await renderScreen(<><Unbound /><Switched /></>);
        // The first show also settles the client's own readiness; count the switch-backs after it.
        await act(async () => { setActive(false); });
        await act(async () => { setActive(true); });
        const settled = { ...renders };
        for (let switchBack = 0; switchBack < 3; switchBack += 1) {
            await act(async () => { setActive(false); });
            await act(async () => { setActive(true); });
        }
        expect({ unbound: renders.unbound - settled.unbound, switched: renders.switched - settled.switched })
            .toEqual({ unbound: 0, switched: 0 });
        expect(describeProviderBindingStatus).not.toHaveBeenCalled();
    });

    it('classifies a connection switch as changed without sending an invalid launch tuple', async () => {
        const value: { current: ReturnType<typeof useProviderBindingStatus> | null } = { current: null };
        function Harness() {
            value.current = useProviderBindingStatus({
                enabled: true, machineId: 'machine-a', serverId,
                selection: {
                    v: 1, updatedAt: 2,
                    ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_next'), modelId: 'next' },
                },
                launchBinding: {
                    v: 1, connectionId: ProviderConnectionIdSchema.parse('pc_launch'), contributionKey: null, connectionRevision: 1,
                    protocol: 'openai-responses', materialization: 'engineConfig',
                    compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
                    displaySnapshot: {
                        providerName: 'Gateway', connectionName: 'Launch', connectionRole: 'named', connectionDisplayNameMode: 'custom',
                    },
                },
            });
            return React.createElement('View');
        }
        await renderScreen(<Harness />);
        await act(async () => {});
        expect(value.current?.status).toEqual({ status: 'selection_changed' });
        expect(describeProviderBindingStatus).not.toHaveBeenCalled();
    });

    it('classifies an exact same-connection launch-model change as restart-required presentation', async () => {
        const value: { current: ReturnType<typeof useProviderBindingStatus> | null } = { current: null };
        function Harness() {
            value.current = useProviderBindingStatus({
                enabled: true,
                machineId: 'machine-a',
                serverId,
                selection: {
                    v: 1,
                    updatedAt: 2,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: ProviderConnectionIdSchema.parse('pc_launch'),
                        modelId: 'next',
                    },
                },
                launchBinding: {
                    v: 1,
                    connectionId: ProviderConnectionIdSchema.parse('pc_launch'),
                    contributionKey: null,
                    connectionRevision: 1,
                    model: { id: 'old', name: 'Old' },
                    protocol: 'openai-responses',
                    materialization: 'engineConfig',
                    compatibilityFingerprint: 'compatibility:v1:a',
                    bindingSecurityFingerprint: 'binding-security:v1:a',
                    displaySnapshot: {
                        providerName: 'Gateway',
                        connectionName: 'Launch',
                        connectionRole: 'named',
                        connectionDisplayNameMode: 'custom',
                    },
                },
            });
            return React.createElement('View');
        }

        await renderScreen(<Harness />);
        await act(async () => {});

        expect(value.current?.status).toEqual({ status: 'selection_changed' });
        expect(describeProviderBindingStatus).not.toHaveBeenCalled();
    });

    it('classifies an explicit provider-to-native reset as changed without sending an invalid launch tuple', async () => {
        const value: { current: ReturnType<typeof useProviderBindingStatus> | null } = { current: null };
        function Harness() {
            value.current = useProviderBindingStatus({
                enabled: true,
                machineId: 'machine-a',
                serverId,
                selection: null,
                selectionIntentPresent: true,
                launchBinding: {
                    v: 1, connectionId: ProviderConnectionIdSchema.parse('pc_launch'), contributionKey: null, connectionRevision: 1,
                    protocol: 'openai-responses', materialization: 'engineConfig',
                    compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
                    displaySnapshot: {
                        providerName: 'Gateway', connectionName: 'Launch', connectionRole: 'named', connectionDisplayNameMode: 'custom',
                    },
                },
            });
            return React.createElement('View');
        }
        await renderScreen(<Harness />);
        await act(async () => {});
        expect(value.current?.status).toEqual({ status: 'selection_changed' });
        expect(describeProviderBindingStatus).not.toHaveBeenCalled();
    });

    it('projects daemon transport failures as typed state instead of erasing them', async () => {
        describeProviderBindingStatus.mockRejectedValueOnce(new Error('offline'));
        const value: { current: ReturnType<typeof useProviderBindingStatus> | null } = { current: null };
        function Harness() {
            value.current = useProviderBindingStatus({
                enabled: true,
                machineId: 'machine-a',
                serverId,
                selectionIntentPresent: true,
                selection: {
                    v: 1, updatedAt: 2,
                    ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_launch'), modelId: 'next' },
                },
                launchBinding: {
                    v: 1, connectionId: ProviderConnectionIdSchema.parse('pc_launch'), contributionKey: null, connectionRevision: 1,
                    protocol: 'openai-responses', materialization: 'engineConfig',
                    compatibilityFingerprint: 'compatibility:v1:a', bindingSecurityFingerprint: 'binding-security:v1:a',
                    displaySnapshot: {
                        providerName: 'Gateway', connectionName: 'Launch', connectionRole: 'named', connectionDisplayNameMode: 'custom',
                    },
                },
            });
            return React.createElement('View');
        }
        await renderScreen(<Harness />);
        await act(async () => {});
        expect(value.current).toMatchObject({
            status: null,
            loading: false,
            error: createProviderErrorV1('machine_offline', {
                connectionId: 'pc_launch',
                machineId: 'machine-a',
            }),
        });
    });
});
