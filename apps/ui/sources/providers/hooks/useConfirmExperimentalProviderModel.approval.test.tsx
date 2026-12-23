import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { createProviderSettingsAccountHarness, installProviderConnectionsCatalogHttpBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { createUiApprovalRequest, decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';

const account = createProviderSettingsAccountHarness();
const navigation = createExpoRouterMock();
const confirmSpy = vi.fn<() => Promise<boolean>>();
vi.doMock('expo-router', () => navigation.module);
vi.doMock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: confirmSpy },
}).module);
// Machine transport is a system boundary; the Account, Action and Artifact owners stay real.
const machineRpc = vi.fn(async () => { throw new Error('Unexpected machine effect'); });
vi.doMock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
await loadSyncSingletonForTests();
const { useConfirmExperimentalProviderModel } = await import('./useConfirmExperimentalProviderModel');
const { useApprovalArtifact } = await import('@/components/approvals/useApprovalArtifact');
const { isApprovalReplayRouteUnavailable } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
const { approvalArtifactBodyMatchesHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');

const confirmation = { kind: 'confirm-experimental', connectionId: ProviderConnectionIdSchema.parse('pc_experimental'), expectedConnectionRevision: 3,
    agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'deepseek-v4-flash',
    compatibilityFingerprint: 'compatibility:v1:experimental', providerName: 'DeepSeek', modelName: 'V4 Flash' } as const;
const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [{ v: 1, id: confirmation.connectionId, source: { kind: 'contribution',
        contributionKey: 'happier.provider.deepseek/deepseek' }, role: 'named', displayName: 'DeepSeek',
        displayNameMode: 'custom', revision: 3, createdAt: 1, updatedAt: 1 }],
});

beforeEach(async () => {
    standardCleanup(); await account.reset(); navigation.spies.push.mockClear(); machineRpc.mockClear(); confirmSpy.mockReset();
});
afterEach(async () => { standardCleanup(); await account.reset(); });

describe('experimental model confirmation and approval', () => {
    // a4a360ea3cc routes a person's saved UI Ask to the native Action confirmation.
    it.each([
        { accepted: false, machineId: null },
        { accepted: true, machineId: 'machine-a' },
    ])('settles the saved UI Ask in place (accepted: $accepted)', async ({ accepted, machineId }) => {
        const { serverId } = await account.restore({ catalog, machines: [] });
        const row = installProviderConnectionsCatalogHttpBoundary({ home: account.home, serverId, catalog });
        await account.home.requireUiApproval(serverId, 'providers.models.experimental.confirm');
        const decision = createDeferred<boolean>();
        confirmSpy.mockReturnValueOnce(decision.promise);
        const refresh = vi.fn(async () => {});
        const commit = vi.fn();
        const hook = await renderHook(() => useConfirmExperimentalProviderModel({ enabled: true,
            machineId, serverId, agentTargetKey: confirmation.agentTargetKey, refresh }));
        let operation!: Promise<boolean>;
        await act(async () => { operation = hook.getCurrent().confirm(confirmation, commit); });
        await waitForHomeGovernance(() => expect({ confirmations: confirmSpy.mock.calls.length, error: hook.getCurrent().error })
            .toEqual({ confirmations: 1, error: null }));
        expect(hook.getCurrent().pending).toBe(true);
        expect(hook.getCurrent().pendingModelName).toBe(confirmation.modelName);
        expect(commit).not.toHaveBeenCalled();
        expect(row.writes).toBe(0);

        await act(async () => {
            decision.resolve(accepted);
            await expect(operation).resolves.toBe(accepted);
        });
        expect(hook.getCurrent().pendingModelName).toBeNull();
        expect(hook.getCurrent().pending).toBe(false);
        expect(hook.getCurrent().pendingApproval).toBeNull();
        // Keeping the current model is a choice: the picker must not report a Provider problem.
        expect(hook.getCurrent().error).toBeNull();
        expect(confirmSpy).toHaveBeenCalledOnce();
        expect(account.home.artifacts(serverId).list()).toHaveLength(0);
        expect(navigation.spies.push).not.toHaveBeenCalled();
        expect(commit).toHaveBeenCalledTimes(accepted ? 1 : 0);
        expect(refresh).toHaveBeenCalledTimes(accepted ? 1 : 0);
        expect(row.writes).toBe(accepted ? 1 : 0);
        expect(row.catalog.experimentalBindingConfirmations).toEqual(accepted ? [expect.objectContaining({
            connectionId: confirmation.connectionId, agentTargetKey: confirmation.agentTargetKey,
            modelId: confirmation.modelId, compatibilityFingerprint: confirmation.compatibilityFingerprint,
        })] : []);
        expect(machineRpc).not.toHaveBeenCalled();
    });

    it('creates exactly one readable Artifact for an explicit proposal on a Machine-less Home', async () => {
        const { serverId } = await account.restore({ catalog, machines: [] });
        const { kind: _kind, modelName: _modelName, providerName: _providerName, ...actionInput } = confirmation;
        const artifactId = await createUiApprovalRequest({ serverId, actionId: 'providers.models.experimental.confirm',
            actionInput: { action: 'confirmExperimental', ...actionInput }, actionRequestId: 'experimental-model-proposal' });
        expect(account.home.artifacts(serverId).list()).toEqual([expect.objectContaining({ id: artifactId })]);
        const reader = await renderHook(() => useApprovalArtifact({ artifactId, serverId }));
        await waitForHomeGovernance(() => expect(reader.getCurrent().artifact?.body).toBeTruthy());
        const artifact = reader.getCurrent().artifact!;
        if (typeof artifact.body !== 'string') throw new Error('Expected the decoded approval body');
        const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
        expect(parsed?.family).toBe('built_in');
        if (parsed?.family !== 'built_in') throw new Error('Expected built-in approval');
        expect(parsed.request).toMatchObject({ actionId: 'providers.models.experimental.confirm', approval: { flow: 'deferred' } });
        expect(isApprovalReplayRouteUnavailable(parsed.request)).toBe(false);
        expect(reader.getCurrent().homeUnavailable).toBe(false);
        expect(reader.getCurrent().error).toBe(false);
        await expect(decideApprovalAsInbox(serverId, artifactId, 'reject')).resolves.toMatchObject({ ok: true });
        expect(machineRpc).not.toHaveBeenCalled();
    });
});
