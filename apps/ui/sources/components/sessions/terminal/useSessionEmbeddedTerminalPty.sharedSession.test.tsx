import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

import { useSessionEmbeddedTerminalPty } from './useSessionEmbeddedTerminalPty';

describe('the terminal of a Session without a folder this person may know', () => {
    let initialState: ReturnType<typeof storage.getState>;
    beforeEach(() => { initialState = storage.getState(); });
    afterEach(() => { standardCleanup(); storage.setState(initialState, true); });

    it.each([
        ['edit', 'terminal_shared_session_folder'],
        ['owner', 'terminal_missing_machine_target'],
    ] as const)('tells a person with %s access why it did not start', async (accessLevel, error) => {
        const serverId = getActiveServerSnapshot().serverId;
        storage.getState().applySessions([createSessionFixture({
            id: `terminal-${accessLevel}`, serverId, metadata: null,
            ...(accessLevel === 'owner' ? {} : { accessLevel }),
        })]);
        const hook = await renderHook(() => useSessionEmbeddedTerminalPty({
            sessionId: `terminal-${accessLevel}`, serverId, terminalKey: accessLevel,
            terminalMode: 'workspace_shell', terminalRef: { current: null },
        }));
        await expect.poll(() => hook.getCurrent().status).toBe('error');
        expect(hook.getCurrent().error).toBe(error);
    });

    it.each([
        ['machine_access_withdrawn', 'terminal_access_denied'],
        ['machine_deleted', 'terminal_rpc_target_unavailable'],
    ] as const)('starts no Shell and preserves the cause of an absent Machine after %s', async (lifecycleStateReason, error) => {
        const serverId = getActiveServerSnapshot().serverId;
        const id = 'ended-guest-session';
        const metadata = { path: '/repo', host: 'host', lifecycleState: 'stopped' as const };
        storage.getState().applySessions([createSessionFixture({
            id, serverId, active: false, lifecycleStateReason, metadataLayoutVersion: 1,
            metadata, ownerMetadataView: { ...metadata, machineId: 'absent-machine' },
        })]);
        storage.getState().applyMachines([], true, { sourceServerId: serverId });
        storage.setState(state => ({
            machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' },
        }));
        const hook = await renderHook(() => useSessionEmbeddedTerminalPty({
            sessionId: id, serverId, terminalKey: id, terminalMode: 'workspace_shell', terminalRef: { current: null },
        }));
        await expect.poll(() => hook.getCurrent().status).toBe('error');
        expect(hook.getCurrent().error).toBe(error);
        expect(hook.getCurrent().terminalId).toBeNull();
    });
});
