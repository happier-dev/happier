import { describe, expect, it, vi } from 'vitest';

import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import { testkitLocator } from '../../corpus/testkit/observations.test-support.js';
import { createTriageTaskChangeRequestV1, readTriageTaskChangeRequestOfferV1 } from './taskChangeRequest.js';

const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task', 'owner') };
const attempt = { sessionId: 'original' };
const entry = {
    entryRef, display: { locator: testkitLocator(), scopeLabel: 'Tasks' },
    presentation: { label: 'The Task' }, sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: '00000000-0000-4000-8000-000000000033' },
};
const offer = { attempt, version: 12, entry, anchorTask: entryRef };
const delivery = { v: 1, type: 'linked', sessionId: 'original', disposition: 'existing', finalOpen: 'suppressed' };

function boundary(result: unknown = { ...delivery, delivery: 'accepted' }, options?: { gone?: boolean; archived?: boolean; postFails?: boolean }) {
    const start = vi.fn(async (_input: unknown) => result);
    const post = vi.fn(async (_input: unknown) => { if (options?.postFails) throw new Error('offline'); });
    const openNewSession = vi.fn(async (_seed: unknown) => {});
    const host = {
        executeAction: async (action: unknown, input: unknown) => action === 'discussion.post' ? post(input) : start(input),
        readSession: async () => options?.gone ? null : { lifecycle: options?.archived ? 'archived' as const : 'active' as const },
        version: () => ({ methods: ['openNewSession'] }),
        openNewSession,
        selectActionInput: async () => ({ kind: 'cancelled' as const }),
    };
    return { start, post, openNewSession, host };
}

describe('asking for a change on the returned Task edition', () => {
    it('sends the shown edition to its Session and records one marked comment for repeated presses', async () => {
        const { host, start, post } = boundary();
        const send = createTriageTaskChangeRequestV1(host, offer);
        const first = send('Keep the title');
        const second = send('Keep the title');
        await expect(first).resolves.toMatchObject({ kind: 'sent' });
        await expect(second).resolves.toMatchObject({ kind: 'sent' });
        expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            take: { expectedVersion: 12, replaceAttempt: attempt },
            destination: { kind: 'existing', sessionId: 'original' },
            delivery: expect.objectContaining({ kind: 'send', text: 'Keep the title' }),
        }));
        expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            anchorTask: entryRef,
            content: { v: 1, parts: [{ t: 'text', text: 'Keep the title' }], taskChangeRequest: true },
        }));
    });

    it.each([
        [{ v: 1, type: 'linkPending', sessionId: 'original', disposition: 'existing', takeRefusal: 'task_version_conflict' }, 'changed'],
        [{ ...delivery, delivery: 'rejected' }, 'refused'],
        [{ ...delivery, delivery: 'outcomeUnknown' }, 'uncertain'],
    ] as const)('records no Activity when delivery has no acceptance (%j)', async (result, kind) => {
        const { host, start, post } = boundary(result);
        const send = createTriageTaskChangeRequestV1(host, offer);
        await expect(send('Change it')).resolves.toMatchObject({ kind });
        if (kind === 'uncertain') await expect(send('Change it')).resolves.toMatchObject({ kind });
        expect(start).toHaveBeenCalledTimes(1);
        expect(post).not.toHaveBeenCalled();
    });

    it('keeps acceptance when the Activity write fails', async () => {
        const { host, start, post } = boundary(undefined, { postFails: true });
        const send = createTriageTaskChangeRequestV1(host, offer);
        for (let press = 0; press < 2; press++) {
            await expect(send('Change it')).resolves.toMatchObject({ kind: 'sent', activityFailure: expect.anything() });
        }
        expect(start).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledTimes(1);
    });

    it.each(['gone', 'archived', 'run'] as const)('opens the New Session composer with the words and Task for %s', async mode => {
        const { host, start, post, openNewSession } = boundary(undefined, { gone: mode === 'gone', archived: mode === 'archived' });
        await expect(createTriageTaskChangeRequestV1(host, {
            ...offer, attempt: mode === 'run' ? { ...attempt, runId: 'old-run' } : attempt,
        })('Change it')).resolves.toEqual({ kind: 'composerOpened' });
        expect(openNewSession.mock.lastCall?.[0]).toMatchObject({
            prompt: 'Change it',
            postCreateAction: expect.objectContaining({ input: expect.objectContaining({ entryRef }) }),
            attachments: [expect.objectContaining({ value: expect.objectContaining({ value: expect.objectContaining({ entryRef }) }) })],
        });
        expect(start).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['session_input_archived', 'session_access_forbidden', 'session_input_unauthorized'] as const)(
        'opens the composer with the version from giving back a Take after %s', async code => {
            const { finalOpen: _finalOpen, ...linked } = delivery;
            const { host, start, post, openNewSession } = boundary({
                ...linked, type: 'openPending', delivery: 'rejected', takeExpectedVersion: 14,
                deliveryResult: { status: 'rejected', code },
            });
            await expect(createTriageTaskChangeRequestV1(host, offer)('Change it')).resolves.toEqual({ kind: 'composerOpened' });
            expect(start).toHaveBeenCalledTimes(1);
            expect(post).not.toHaveBeenCalled();
            expect(openNewSession.mock.lastCall?.[0]).toMatchObject({
                prompt: 'Change it',
                postCreateAction: expect.objectContaining({ input: expect.objectContaining({
                    entryRef, take: { expectedVersion: 14, replaceAttempt: attempt },
                }) }),
            });
        });

    it('offers the current agent return to editors, withholds it from readers and historical editions', () => {
        const returned = { by: attempt };
        expect(readTriageTaskChangeRequestOfferV1(true, true, returned, 12)).toEqual({ attempt, version: 12 });
        expect(readTriageTaskChangeRequestOfferV1(false, true, returned, 12)).toBeNull();
        expect(readTriageTaskChangeRequestOfferV1(true, false, returned, 13)).toBeNull();
        expect(readTriageTaskChangeRequestOfferV1(true, true, undefined, 12)).toBeNull();
    });
});
