import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const rpc = vi.hoisted(() => ({ call: vi.fn() }));
// Only remote Machine IO is replaced; the facade, policy, Artifact and hook stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => rpc.call(request),
}));
await import('@/sync/ops/actions/defaultActionExecutor');
const { useFileBlame } = await import('@/sync/domains/session/changes/hooks/useFileBlame');

const result = { success: true, commits: [], ranges: [{ startLine: 1, lineCount: 1, commitIndex: null }] };
let serverId: string;
const input = () => ({ scope: { serverId, accountId: 'acct', machineId: 'machine', rootPath: '/repo' },
    path: 'a.ts', content: { text: 'saved\n', hash: 'a'.repeat(64) }, enabled: true, readBlame: true,
    labels: { uncommitted: 'Uncommitted', turn: (turnId: string) => turnId } });

beforeEach(async () => {
    await homes.reset(); rpc.call.mockReset().mockResolvedValue(result);
    const profileId = await homes.addHome({ name: 'Blame Home', serverUrl: 'https://blame-admission.test',
        serverIdentityId: 'srv_blame_admission', accountId: 'acct', currentAccount: true, active: false });
    serverId = resolveServerProfileScopeIdForIdentifier(profileId);
});
afterEach(async () => { standardCleanup(); await homes.reset(); });

describe('Show blame Action admission', () => {
    it('reads saved-file blame by default without creating an approval', async () => {
        const hook = await renderHook(() => useFileBlame(input()));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ loading: false,
            runs: [{ kind: 'uncommitted', startLine: 1, lineCount: 1 }] }));
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(rpc.call).toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.SCM_BLAME_FILE,
            machineId: 'machine', accountId: 'acct', payload: expect.objectContaining({ path: 'a.ts', expectedHash: 'a'.repeat(64) }) }));
    });

    it('asks the server that holds the folder, never the same path on the computer in between', async () => {
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId, workspaceId: 'checkout', managedId: 'guest',
            controller: { machineId: 'machine', installationId: 'installed' }, rootPath: '/repo' };
        const hook = await renderHook(() => useFileBlame({ ...input(), scope: { ...input().scope, workspace } }));
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ loading: false, runs: [{ kind: 'uncommitted' }] }));
        expect(rpc.call).toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.SCM_BLAME_FILE, machineId: 'machine',
            payload: expect.objectContaining({ kind: 'targeted_action_rpc', target: workspace, input: expect.objectContaining({ path: 'a.ts' }) }) }));
    });

    // An Ask from the person's own File page confirms in place (no Inbox Artifact); the Machine read then
    // delivers the admitted confirmation's result to the page that is still waiting for it.
    it('withdraws a superseded Ask blame and delivers only the newest confirmed read', async () => {
        await homes.requireUiApproval(serverId, 'scm.blame.get');
        const superseded = holdNativeConfirmation();
        const hook = await renderHook(useFileBlame, { initialProps: input() });
        await waitForHomeGovernance(() => expect(superseded.presented).toHaveLength(1));
        expect(hook.getCurrent()).toMatchObject({ loading: true, runs: [] });
        expect(rpc.call).not.toHaveBeenCalled();
        const newest = holdNativeConfirmation();
        await hook.rerender({ ...input(), content: { text: 'new saved\n', hash: 'b'.repeat(64) } });
        await waitForHomeGovernance(() => expect(newest.presented).toHaveLength(1));
        superseded.settle(true);
        newest.settle(true);
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ loading: false,
            runs: [{ kind: 'uncommitted', lineCount: 1 }] }));
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(rpc.call.mock.calls.map(([request]) => request.payload.expectedHash)).toEqual(['b'.repeat(64)]);
    });

    it.each(['reject', 'hide'] as const)('settles a %s of pending Show blame without reading the file', async decision => {
        await homes.requireUiApproval(serverId, 'scm.blame.get');
        const confirmation = holdNativeConfirmation();
        const hook = await renderHook(useFileBlame, { initialProps: input() });
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        if (decision === 'hide') await hook.rerender({ ...input(), enabled: false });
        else confirmation.settle(false);
        await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
        // A withdrawn card may still be answered afterwards; the abandoned read stays unread.
        if (decision === 'hide') confirmation.settle(true);
        expect(hook.getCurrent().runs).toEqual([]);
        if (decision === 'reject') expect(hook.getCurrent().errorCode).toBe('COMMAND_CANCELLED');
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(rpc.call).not.toHaveBeenCalled();
    });

    it('starts only on an active File page and retains its pending read while Inbox navigation covers it', async () => {
        const hook = await renderHook((props: { active: boolean }) => useFileBlame({ ...input(), active: props.active }),
            { initialProps: { active: false } });
        await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
        expect(rpc.call).not.toHaveBeenCalled();
        await homes.requireUiApproval(serverId, 'scm.blame.get');
        const confirmation = holdNativeConfirmation();
        await hook.rerender({ active: true });
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        // pushRetainingCurrent keeps the File page mounted but selects Inbox.
        await hook.rerender({ active: false });
        confirmation.settle(true);
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ loading: false,
            runs: [{ kind: 'uncommitted', lineCount: 1 }] }));
        await hook.rerender({ active: true });
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(confirmation.presented).toHaveLength(1);
        expect(rpc.call.mock.calls.map(([request]) => request.payload.expectedHash)).toEqual(['a'.repeat(64)]);
    });
});
