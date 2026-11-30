import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

import { getLeavingSessionsEntry, refreshLeavingSessions, resetLeavingSessionsResourceForTests, retainLeavingSessions, retireLeavingSessions } from './leavingSessionsResource';

function response(id: string, leavesAt: number): Response {
    return Response.json({
        rule: { retentionDays: 60, noticeDays: 7, floorAt: 0 },
        count: 1,
        newestLeavesAt: leavesAt,
        sessions: [{ id, leavesAt }],
        nextCursor: null,
    });
}

describe('leavingSessionsResource', () => {
    function useLeavingResponse(read: () => Promise<Response>): void {
        setRuntimeFetch(input => String(input).includes('/v2/sessions/leaving?')
            ? read()
            : Promise.resolve(Response.json({})));
    }

    beforeEach(async () => {
        resetLeavingSessionsResourceForTests();
        useLeavingResponse(async () => response('session-one', 123));
        await upsertAndActivateServer({ serverUrl: 'http://leaving.example.test' });
    });

    afterEach(() => {
        resetLeavingSessionsResourceForTests();
        resetRuntimeFetch();
    });

    it('shares the mounted read and projects the Home’s published date', async () => {
        const read = vi.fn(async () => response('session-one', 123));
        useLeavingResponse(read);
        const releaseOne = retainLeavingSessions();
        const releaseTwo = retainLeavingSessions();
        await vi.waitFor(() => expect(getLeavingSessionsEntry().data?.leavesAtById.get('session-one')).toBe(123));
        expect(read).toHaveBeenCalledTimes(1);
        releaseOne();
        releaseTwo();
    });

    it('drops the retired Account’s rows and keeps an in-flight response from republishing them', async () => {
        useLeavingResponse(async () => response('old-session', 123));
        await refreshLeavingSessions();
        expect(getLeavingSessionsEntry().data?.count).toBe(1);
        const pending = createDeferred<Response>();
        const started = createDeferred<void>();
        useLeavingResponse(() => {
            started.resolve();
            return pending.promise;
        });
        const oldRead = refreshLeavingSessions();
        await started.promise;
        retireLeavingSessions();
        useLeavingResponse(async () => response('next-session', 456));
        await refreshLeavingSessions();
        pending.resolve(response('late-old-session', 123));
        await oldRead;
        expect(getLeavingSessionsEntry().data?.sessions).toEqual([{ id: 'next-session', leavesAt: 456 }]);
    });
});
