import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { useWorkViewPreference } from './workViewPreference';

afterEach(() => standardCleanup());

describe('Session Work view preference', () => {
    it('follows the Session and Account when reopened, with the current default for Sessions without a choice', async () => {
        const scope = { serverId: 'work-home', accountId: 'work-account' };
        const first = await renderHook(() => useWorkViewPreference(scope, 'first-session', 'list'));
        expect(first.getCurrent()[0]).toBe('list');
        await act(async () => first.getCurrent()[1]('map'));
        await first.unmount();

        const reopened = await renderHook(() => useWorkViewPreference(scope, 'first-session', 'board'));
        const otherSession = await renderHook(() => useWorkViewPreference(scope, 'second-session', 'board'));
        const otherAccount = await renderHook(() => useWorkViewPreference({ ...scope, accountId: 'different' }, 'first-session', 'list'));
        expect(reopened.getCurrent()[0]).toBe('map');
        expect(otherSession.getCurrent()[0]).toBe('board');
        expect(otherAccount.getCurrent()[0]).toBe('list');
    });
});
