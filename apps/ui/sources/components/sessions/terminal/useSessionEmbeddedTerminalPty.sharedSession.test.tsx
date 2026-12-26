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
});
