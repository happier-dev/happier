import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { getStorage } from '@/sync/domains/state/storageStore';

import { isSessionMachineAccessRemoved, isSessionMachineMissing, useSessionMachineAccessRemoved } from './sessionMachineAccessRemoved';

const serverId = 'server-a';
const initial = getStorage().getState();

/** B's computer list as the App holds it for that Home. */
function applyList(machineIds: readonly string[], status: 'idle' | 'loading' = 'idle') {
    getStorage().getState().applyMachines(machineIds.map(id => createMachineFixture({ id, storageMode: 'plain' })), true,
        { sourceServerId: serverId });
    getStorage().setState(state => ({ machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: status } }));
}

/** As the store holds it: the computer is named only in the person's own view, not in the shared part. */
function endedSession(recorder: 'home' | 'runner', reason: 'machine_access_withdrawn' | 'machine_deleted') {
    const shared = { path: '/repo', host: 'host', lifecycleState: 'stopped' as const,
        ...(recorder === 'runner' && reason === 'machine_access_withdrawn' ? { lifecycleStateReason: reason } : {}) };
    return createSessionFixture({ id: 'guest-session', serverId, active: false, metadataLayoutVersion: 1,
        ...(recorder === 'home' ? { lifecycleStateReason: reason } : {}),
        metadata: shared, ownerMetadataView: { ...shared, machineId: 'machine-a' } });
}

describe('isSessionMachineAccessRemoved', () => {
    beforeEach(() => { getStorage().setState(initial, true); });
    afterEach(() => { getStorage().setState(initial, true); });

    describe.each(['home', 'runner'] as const)('recorded by the %s', (recorder) => {
        it.each([
            ['access is gone', ['machine-b'], 'idle', true],
            ['access is back', ['machine-a', 'machine-b'], 'idle', false],
            ['the list is not settled', ['machine-a'], 'loading', true],
        ] as const)('decides from the list when %s', (_case, listed, status, removed) => {
            applyList(listed, status);
            const session = endedSession(recorder, 'machine_access_withdrawn');
            expect(isSessionMachineAccessRemoved({ session })).toBe(removed);
            expect(isSessionMachineAccessRemoved({ session: buildSessionListRenderableFromSession(session), serverId })).toBe(removed);
        });
    });

    it('calls the computer missing only when a settled list lacks it', () => {
        const running = { ...endedSession('home', 'machine_access_withdrawn'), active: true, lifecycleStateReason: undefined };
        applyList(['machine-b']);
        expect(isSessionMachineMissing({ session: running })).toBe(true);
        // Somebody else's Session names no computer to this reader.
        expect(isSessionMachineMissing({ session: { ...running, ownerMetadataView: null } })).toBe(false);
        applyList(['machine-b'], 'loading');
        expect(isSessionMachineMissing({ session: running })).toBe(false);
        applyList(['machine-a']);
        expect(isSessionMachineMissing({ session: running })).toBe(false);
    });

    it('is no withdrawal without a record, for a running Session or for a deleted computer', () => {
        applyList([]);
        const withdrawn = endedSession('home', 'machine_access_withdrawn');
        expect(isSessionMachineAccessRemoved({ session: { ...withdrawn, lifecycleStateReason: undefined } })).toBe(false);
        expect(isSessionMachineAccessRemoved({ session: { ...withdrawn, active: true } })).toBe(false);
        expect(isSessionMachineAccessRemoved({ session: endedSession('home', 'machine_deleted') })).toBe(false);
    });

    it('follows only this one fact: another computer never renders the reader again', async () => {
        applyList(['machine-b']);
        const session = endedSession('home', 'machine_access_withdrawn');
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useSessionMachineAccessRemoved(session, serverId); });
        expect(hook.getCurrent()).toBe(true);
        const settled = renders;
        await act(async () => { applyList(['machine-b', 'machine-c']); });
        expect(renders).toBe(settled);
        await act(async () => { applyList(['machine-a', 'machine-b', 'machine-c']); });
        expect(hook.getCurrent()).toBe(false);
        await hook.unmount();
    });
});
