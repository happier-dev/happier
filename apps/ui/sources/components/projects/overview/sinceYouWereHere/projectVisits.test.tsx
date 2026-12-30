import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { storage } from '@/sync/domains/state/storage';

import { describeVisit, useLastProjectVisit } from './projectVisits';

const project = { serverId: 'home-a', projectKey: 'shop' };
const at = (day: number, hour: number) => new Date(2026, 2, day, hour).getTime();

/** One look at the Overview; what stood beside the title, in words. */
async function look(when: number, target = project) {
    vi.setSystemTime(when);
    const hook = await renderHook(() => useLastProjectVisit(target, true));
    await act(async () => {});
    const last = hook.getCurrent();
    await hook.unmount();
    return last === null ? null : describeVisit(last, when);
}

describe('the last visit of a Project’s Overview', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        getPersistenceStorage().clearAll();
        storage.getState().activateProfileScope({ serverId: 'home-a', accountId: 'nora' });
    });
    afterEach(() => { vi.useRealTimers(); });

    it('says nothing on a first visit, then when the person was here before', async () => {
        expect(await look(at(20, 19))).toBeNull();
        expect(await look(at(23, 9))).toBe('Friday evening');
        // Opening a result and coming back doesn't end the visit.
        expect(await look(at(23, 10))).toBe('Friday evening');
        expect(await look(at(23, 14))).toBe('This morning');
        expect(await look(at(23 + 8, 9))).toMatch(/23/);
    });

    it('counts the hours after midnight as the evening they belong to', async () => {
        await look(at(21, 1));
        expect(await look(at(21, 9))).toBe('Friday evening');
    });

    it('keeps Projects and Accounts apart', async () => {
        await look(at(20, 19));
        expect(await look(at(23, 9), { ...project, projectKey: 'office' })).toBeNull();
        storage.getState().activateProfileScope({ serverId: 'home-a', accountId: 'sam' });
        expect(await look(at(23, 9))).toBeNull();
    });
});
