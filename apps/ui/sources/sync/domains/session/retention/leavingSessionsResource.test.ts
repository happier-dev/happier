import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Platform } from 'react-native';

import { createDeferred, flushHookEffects } from '@/dev/testkit';
import { retentionFeatures } from '@/dev/testkit/fixtures/retentionFeatures';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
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
        resetServerFeaturesClientForTests();
        setRuntimeFetch(async input => String(input).includes('/v1/features')
            ? Response.json(retentionFeatures(Date.now(), 60))
            : response('session-one', 123));
        await upsertAndActivateServer({ serverUrl: 'http://leaving.example.test' });
        expect((await getServerFeaturesSnapshot()).status).toBe('ready');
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

    it('reuses the settled first page when the last consumer closes and reopens in the same foreground', async () => {
        const read = vi.fn(async () => response('session-one', 123));
        useLeavingResponse(read);
        const release = retainLeavingSessions();
        await vi.waitFor(() => expect(getLeavingSessionsEntry().data?.leavesAtById.get('session-one')).toBe(123));
        release();

        const releaseReopened = retainLeavingSessions();
        await flushHookEffects();
        expect(getLeavingSessionsEntry().data?.leavesAtById.get('session-one')).toBe(123);
        expect(read, 'first-page reads across close and reopen').toHaveBeenCalledTimes(1);
        releaseReopened();
    });

    it('waits for renewed demand after a foreground transition with no mounted consumers', async () => {
        const previousPlatform = Platform.OS;
        const documentBoundary = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        Platform.OS = 'web';
        vi.stubGlobal('document', documentBoundary);
        try {
            const read = vi.fn(async () => response('before-background', 123));
            useLeavingResponse(read);
            const release = retainLeavingSessions();
            await vi.waitFor(() => expect(getLeavingSessionsEntry().data?.leavesAtById.get('before-background')).toBe(123));
            release();

            read.mockImplementation(async () => response('after-background', 456));
            for (const visibilityState of ['hidden', 'visible']) {
                documentBoundary.visibilityState = visibilityState;
                documentBoundary.dispatchEvent(new Event('visibilitychange'));
            }
            await flushHookEffects();
            expect(read, 'first-page reads without demand').toHaveBeenCalledTimes(1);

            const releaseReopened = retainLeavingSessions();
            await vi.waitFor(() => expect(getLeavingSessionsEntry().data?.leavesAtById.get('after-background')).toBe(456));
            expect(read).toHaveBeenCalledTimes(2);
            releaseReopened();
        } finally {
            Platform.OS = previousPlatform;
            vi.unstubAllGlobals();
        }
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
