import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    buildProjectAccountRowPhysicalKeyV1,
    PROJECT_ACCOUNT_ROWS_ROUTE_V1,
    ProjectAccountRowMutationRequestV1Schema,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const announce = vi.hoisted(() => vi.fn());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'ios' }, { AccessibilityInfo: { announceForAccessibility: announce } },
));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useProjectSessionDefaults, useProjectSessionDefaultsEditor } = await import('./useProjectSessionDefaults');

afterEach(async () => {
    standardCleanup();
    announce.mockClear();
    await homes.reset();
});

it('announces a saved model once after Project defaults settle', async () => {
    const accountId = 'account-owner';
    const serverId = await homes.addHome({
        name: 'Project defaults Home', serverUrl: 'https://project-defaults.test', accountId,
        currentAccount: true, accountEncryptionMode: 'plain',
    });
    const projectRef = { serverId, projectKey: 'project-app' };
    const agentTargetKey = 'agent:happier.agent.muse/muse';
    const current = { modelByAgentTargetKey: { [agentTargetKey]: {
        v: 2 as const, updatedAt: 1, ref: { source: 'native' as const, agentTargetKey, modelId: 'meta/muse-spark-1.2-contributor' },
    } } };
    const next = { modelByAgentTargetKey: { [agentTargetKey]: {
        v: 2 as const, updatedAt: 2, ref: { source: 'native' as const, agentTargetKey, modelId: 'meta/muse-spark-1.3-contributor' },
    } } };
    const key = { kind: 'project-session-defaults', ...projectRef };
    const settings = { coordinationHelperQuietReport: { afterMinutes: null } };
    const persisted = { ...next, settings };
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, {
        body: { status: 'present', row: { key, revision: 24, content: { t: 'plain', v: { key, value: { ...current, settings } } } } },
    });
    const row = { revision: 25, defaults: persisted };
    const receipt = vi.fn();
    const hook = await renderHook(() => useProjectSessionDefaultsEditor({ scope: 'personal-project', read: {
        projectTeamId: null, scope: { serverId, accountId }, input: { projectRef }, status: 'ready', error: null,
        data: { context: {}, personalDefaultsRow: { revision: 24, defaults: current }, sourceDefaultsRow: null,
            source: null, canManageSource: false, repairRequired: false },
        refresh: async () => {},
        applyPersonalDefaultsReceipt: receipt,
        applySourceReceipt: () => {},
    } }));
    const path = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`;
    homes.answer(serverId, `POST ${path}`, { status: 503, body: {} });
    await act(async () => { await hook.getCurrent().save(current); });
    expect(homes.requestsFor(path)).toHaveLength(0);
    await act(async () => { await expect(hook.getCurrent().save(next)).rejects.toThrow(); });
    expect(homes.requestsFor(path)).toHaveLength(1);
    expect(announce).not.toHaveBeenCalled();
    homes.answer(serverId, `POST ${path}`, { select: input => {
        const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations;
        if (!mutation) throw new Error('Missing the Project defaults mutation');
        expect(mutation).toMatchObject({ key: { kind: 'project-session-defaults', ...projectRef },
            expectedRevision: 24, content: { t: 'plain', v: { value: persisted } } });
        expect(announce).not.toHaveBeenCalled();
        return { body: { status: 'updated', rows: [{ key: mutation.key, content: mutation.content, revision: 25 }], cursor: 25 } };
    } });
    await act(async () => { await hook.getCurrent().save(next); });
    expect(receipt).toHaveBeenCalledExactlyOnceWith(row);
    expect(announce).toHaveBeenCalledExactlyOnceWith(expect.any(String));
});

it('saves the local checkout choice on the personal Project row', async () => {
    const accountId = 'account-checkout';
    const serverId = await homes.addHome({ name: 'Checkout Home', serverUrl: 'https://checkout-defaults.test',
        accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const projectRef = { serverId, projectKey: 'project-checkout' };
    const next = { preferredLocalCheckout: 'own_worktree' as const };
    const key = { kind: 'project-session-defaults', ...projectRef };
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, {
        body: { status: 'present', row: { key, revision: 1, content: { t: 'plain', v: { key, value: {} } } } },
    });
    const receipt = vi.fn();
    const hook = await renderHook(() => useProjectSessionDefaultsEditor({ scope: 'personal-project', read: {
        projectTeamId: null, scope: { serverId, accountId }, input: { projectRef }, status: 'ready', error: null,
        data: { context: {}, personalDefaultsRow: { revision: 1, defaults: {} }, sourceDefaultsRow: null,
            source: null, canManageSource: false, repairRequired: false },
        refresh: async () => {}, applyPersonalDefaultsReceipt: receipt, applySourceReceipt: () => {},
    } }));
    const path = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`;
    homes.answer(serverId, `POST ${path}`, { select: input => {
        const [mutation] = ProjectAccountRowMutationRequestV1Schema.parse(input).mutations;
        expect(mutation).toMatchObject({ key: { kind: 'project-session-defaults', ...projectRef },
            content: { t: 'plain', v: { value: next } } });
        return { body: { status: 'updated', rows: [{ key: mutation!.key, content: mutation!.content, revision: 2 }], cursor: 2 } };
    } });
    await act(async () => { await hook.getCurrent().save(next); });
    expect(receipt).toHaveBeenCalledExactlyOnceWith({ revision: 2, defaults: next });
    await hook.unmount();
});

it('skips target scanning on unrelated Home events via matchesWake while refreshing on matching project defaults row changes', async () => {
    const accountId = 'account-defaults-wake';
    const serverId = await homes.addHome({
        name: 'Defaults Wake Home', serverUrl: 'https://project-defaults-wake.test', accountId,
        currentAccount: true, accountEncryptionMode: 'plain',
    });
    const projectRef = { serverId, projectKey: 'project-wake' };
    let reads = 0;
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, {
        select: () => {
            reads += 1;
            return { body: { rows: [], cursor: 1 } };
        },
    });
    homes.answer(serverId, `GET ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}`, {
        select: () => {
            reads += 1;
            return { body: { rows: [], cursor: 1 } };
        },
    });
    const hook = await renderHook(() => useProjectSessionDefaults({ projectRef, demanded: true }));
    try {
        await waitForHomeGovernance(() => {
            expect(['ready', 'error']).toContain(hook.getCurrent().status);
        });
        const baselineReads = reads;
        const equivSpy = vi.spyOn(serverProfiles, 'areServerProfileIdentifiersEquivalent');
        try {
            await act(async () => {
                for (let i = 0; i < 5; i++) {
                    publishHomeAccountChange(serverId, [`session-${i}`], { feedPageConsumed: true, changeKinds: ['session'] });
                    publishHomeAccountChange(serverId, [`machine-${i}`], { feedPageConsumed: true, changeKinds: ['machine'] });
                    publishHomeAccountChange(serverId, [`artifact-${i}`], { feedPageConsumed: true, changeKinds: ['artifact'] });
                }
            });
            expect(equivSpy).toHaveBeenCalledTimes(0);
            expect(reads).toBe(baselineReads);

            const rowKey = buildProjectAccountRowPhysicalKeyV1({
                kind: 'project-session-defaults',
                serverId: serverProfiles.resolveServerProfileScopeIdForIdentifier(serverId),
                projectKey: projectRef.projectKey,
            });
            await act(async () => {
                publishHomeAccountChange(serverId, [rowKey], { feedPageConsumed: true, changeKinds: ['account'] });
            });
            expect(equivSpy.mock.calls.length).toBeGreaterThan(0);
        } finally {
            equivSpy.mockRestore();
        }
    } finally {
        await hook.unmount();
    }
});
