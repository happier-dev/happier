// Load the Account fixture before modules that depend on its platform boundaries.
import { accountChangeWake, changesResponse, prepareAccountChangeWakeSchedulingHarness, profileResponseGate } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

describe('sync AccountChange catch-up projection · Account wake scheduling', () => {
    it('coalesces wakes received after a changes response into one trailing canonical catch-up', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { loadChangesCursor } = await import('./domains/state/persistence');
        const observed: Array<readonly string[] | undefined> = [];
        const dispose = subscribeHomeAccountChange(({ entityIds }) => observed.push(entityIds));
        const profileStarted = createDeferred<void>();
        const releaseProfile = createDeferred<void>();
        profileResponseGate.mockImplementationOnce(async () => {
            profileStarted.resolve();
            await releaseProfile.promise;
        });
        changesResponse.mockResolvedValue({ changes: [], nextCursor: '1' }).mockResolvedValueOnce({
            changes: [{ cursor: 1, kind: 'account', entityId: 'self', changedAt: 1, hint: null }], nextCursor: '1',
        });
        const firstResume = harness.resumeSync('manual');
        try {
            await profileStarted.promise;
            // The page arrived; its real profile materialization still owns the resume slot.
            await Promise.all([1, 2, 3].map(id => harness.handleUpdate(accountChangeWake(`account-change-${id}`))));
            expect(changesResponse).toHaveBeenCalledOnce();
            releaseProfile.resolve();
            await firstResume;
            await waitForHomeGovernance(() => {
                expect(changesResponse).toHaveBeenCalledTimes(2);
                expect(harness.resumeInFlight).toBeNull();
            });
            expect(changesResponse.mock.calls.map(([request]) => new URL(request.url).searchParams.get('after'))).toEqual(['0', '1']);
            expect(loadChangesCursor(harness.getChangesCursorScope())).toBe('1');
            expect(observed).toEqual([['self']]);
        } finally {
            releaseProfile.resolve();
            dispose();
        }
    });

    it('drops a queued AccountChange wake when its server/account lifetime resets', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { loadChangesCursor } = await import('./domains/state/persistence');
        const scope = harness.getChangesCursorScope();
        const cursorBefore = loadChangesCursor(scope);
        const changesStarted = createDeferred<void>();
        const releaseChanges = createDeferred<void>();
        changesResponse.mockImplementationOnce(async () => {
            changesStarted.resolve();
            await releaseChanges.promise;
            return { changes: [], nextCursor: '1' };
        });
        const firstResume = harness.resumeSync('manual');
        try {
            await changesStarted.promise;
            await harness.handleUpdate(accountChangeWake('account-change-before-reset'));
            harness.disconnectServer();
            releaseChanges.resolve();
            await firstResume;
            await waitForHomeGovernance(() => expect(harness.resumeInFlight).toBeNull());
            expect(changesResponse).toHaveBeenCalledOnce();
            expect(loadChangesCursor(scope)).toBe(cursorBefore);
        } finally {
            releaseChanges.resolve();
        }
    });
});
