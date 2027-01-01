import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import { TriageStartEntrySessionInputV1Schema } from '../../actions/entrySessionProtocol.js';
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

function boundary(result: unknown = { ...delivery, delivery: 'accepted' }, options?: {
    gone?: boolean; archived?: boolean; postFails?: boolean;
    withdrawal?: unknown; transition?: unknown | ((input: unknown) => Promise<unknown>);
}) {
    const start = vi.fn(async (_input: unknown) => result);
    const post = vi.fn(async (_input: unknown) => { if (options?.postFails) throw new Error('offline'); });
    const openNewSession = vi.fn(async (_seed: unknown) => {});
    const withdraw = vi.fn(async () => options?.withdrawal ?? { outcome: 'removed' });
    const transition = vi.fn(async (input: unknown) => typeof options?.transition === 'function'
        ? options.transition(input) : options?.transition ?? { status: 'applied', todo: { version: 13 } });
    const host = {
        executeAction: async (action: unknown, input: unknown) => action === 'discussion.post' ? post(input)
            : action === 'session.pending.withdraw' ? withdraw(input)
                : action === 'tasks.internal.transition' ? transition(input) : start(input),
        readSession: async () => options?.gone ? null : { lifecycle: options?.archived ? 'archived' as const : 'active' as const },
        version: () => ({ methods: ['openNewSession'] }),
        openNewSession,
        selectActionInput: async () => ({ kind: 'cancelled' as const }),
        watchSession: async () => ({ dispose() {} }),
    };
    return { start, post, withdraw, transition, openNewSession, host };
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
            take: { expectedVersion: 12, replaceAttempt: attempt, requestChanges: true },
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

    it('retries the same returned result after a newer Task version is shown', async () => {
        const { host, start, post } = boundary();
        start.mockResolvedValueOnce({ v: 1, type: 'linkPending', sessionId: 'original', disposition: 'existing',
            takeRefusal: 'task_version_conflict' });
        const send = createTriageTaskChangeRequestV1(host, { ...offer, kind: 'returned' });
        await expect(send('Change it')).resolves.toMatchObject({ kind: 'changed' });
        expect(post).not.toHaveBeenCalled();
        await expect(send('Change it', 13)).resolves.toMatchObject({ kind: 'sent' });
        const first = TriageStartEntrySessionInputV1Schema.parse(start.mock.calls[0]?.[0]);
        const repeated = TriageStartEntrySessionInputV1Schema.parse(start.mock.calls[1]?.[0]);
        expect(repeated.delivery).toEqual(first.delivery);
        expect(repeated.take).toMatchObject({ expectedVersion: 13 });
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('says nothing was sent, and lets the person send again, when the App never started the send', async () => {
        const { host, start, post } = boundary();
        // The App's own refusal, before any computer or Home was asked: registration/actionHandlerInvocation.ts.
        const error = new PluginError({ code: 'plugin_action_machine_required', message: 'Add or connect a machine to use this here.' });
        start.mockRejectedValueOnce(Object.assign(error, { actionHandlerInvocation: 'notStarted' }));
        const send = createTriageTaskChangeRequestV1(host, { ...offer, kind: 'returned' });
        await expect(send('Change it')).resolves.toMatchObject({
            kind: 'refused', reason: 'plugin_action_machine_required', message: 'Add or connect a machine to use this here.',
        });
        expect(post).not.toHaveBeenCalled();
        await expect(send('Change it', 13)).resolves.toMatchObject({ kind: 'sent' });
        const first = TriageStartEntrySessionInputV1Schema.parse(start.mock.calls[0]?.[0]);
        const repeated = TriageStartEntrySessionInputV1Schema.parse(start.mock.calls[1]?.[0]);
        expect(repeated.delivery).toEqual(first.delivery);
        expect(repeated.take).toMatchObject({ expectedVersion: 13 });
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('stays unclear when the send began and its answer was lost', async () => {
        const { host, start } = boundary();
        start.mockRejectedValueOnce(new PluginError({ code: 'timeout' }));
        await expect(createTriageTaskChangeRequestV1(host, offer)('Change it')).resolves.toMatchObject({ kind: 'uncertain' });
    });

    it('replays the original delivery and records one Activity comment after an unknown result', async () => {
        const { host, start, post } = boundary();
        start.mockResolvedValueOnce({ ...delivery, delivery: 'outcomeUnknown' });
        const send = createTriageTaskChangeRequestV1(host, { ...offer, kind: 'returned' });
        const unknown = await send('Keep the title');
        if (unknown.kind !== 'uncertain' || unknown.confirm === undefined) throw new Error('Expected to be able to retry');
        const signal = new AbortController().signal;
        await expect(unknown.retry('Another version', signal)).resolves.toMatchObject({ kind: 'sent' });
        const first = TriageStartEntrySessionInputV1Schema.parse(start.mock.calls[0]?.[0]);
        const repeated = TriageStartEntrySessionInputV1Schema.parse(start.mock.calls[1]?.[0]);
        expect(first.delivery?.text).toBe('Keep the title');
        expect(repeated.delivery).toEqual(first.delivery);
        expect(post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            content: { v: 1, parts: [{ t: 'text', text: 'Keep the title' }], taskChangeRequest: true },
        }));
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

    it('does not offer Undo for a returned Task', async () => {
        const { host } = boundary({ ...delivery, delivery: 'accepted', deliveryResult: { status: 'accepted', localId: 'message-1' },
            taskClaim: { attempt, version: 12, beforeTake: { takeKey: 'task', state: 'ready_for_review' } } });
        await expect(createTriageTaskChangeRequestV1(host, offer)('Change it')).resolves.toEqual({ kind: 'sent' });
    });

    it('withdraws a waiting agent message before releasing the open Task', async () => {
        const { host, withdraw, transition } = boundary({ ...delivery, delivery: 'accepted', deliveryResult: { status: 'accepted', localId: 'message-1' },
            taskClaim: { attempt, version: 14, beforeTake: { takeKey: 'task', state: 'unstarted' } } });
        const result = await createTriageTaskChangeRequestV1(host, { ...offer, kind: 'finished', recipient: 'agent', taskId: 'task' })('Change it');
        expect(result).toMatchObject({ kind: 'sent', undo: expect.any(Function) });
        if (result.kind !== 'sent' || result.undo === undefined) throw new Error('Expected Undo');
        await expect(result.undo()).resolves.toEqual({ kind: 'undone' });
        expect(withdraw).toHaveBeenCalledExactlyOnceWith({ sessionId: 'original', localId: 'message-1' });
        expect(transition).toHaveBeenNthCalledWith(2, expect.objectContaining({
            taskId: 'task', expectedVersion: 14, state: 'unstarted',
            claim: { kind: 'release', attemptBinding: attempt, beforeTake: { takeKey: 'task', state: 'unstarted' } },
        }));
    });

    it.each([
        [{ outcome: 'already_delivered' }, 'too_late'],
        [{ outcome: 'delivery_unknown' }, 'uncertain'],
    ] as const)('does not restore the Task when withdrawal answers %s', async (withdrawal, kind) => {
        const { host, transition } = boundary({ ...delivery, delivery: 'accepted', taskClaim: { attempt, version: 14, beforeTake: { takeKey: 'task', state: 'unstarted' } } }, { withdrawal });
        const result = await createTriageTaskChangeRequestV1(host, { ...offer, kind: 'finished', recipient: 'agent', taskId: 'task' })('Change it');
        if (result.kind !== 'sent' || result.undo === undefined) throw new Error('Expected Undo');
        await expect(result.undo()).resolves.toMatchObject({ kind });
        expect(transition).toHaveBeenCalledTimes(1);
    });

    it('reports a refused give-back when the Task changed after the message was sent', async () => {
        const { host, withdraw, transition } = boundary({ ...delivery, delivery: 'accepted', taskClaim: { attempt, version: 14, beforeTake: { takeKey: 'task', state: 'unstarted' } } }, {
            transition: vi.fn().mockResolvedValueOnce({ status: 'applied', todo: { version: 13 } })
                .mockResolvedValueOnce({ status: 'refused', reason: 'task_version_conflict' }),
        });
        const result = await createTriageTaskChangeRequestV1(host, { ...offer, kind: 'finished', recipient: 'agent', taskId: 'task' })('Change it');
        if (result.kind !== 'sent' || result.undo === undefined) throw new Error('Expected Undo');
        await expect(result.undo()).resolves.toEqual({ kind: 'refused', reason: 'task_version_conflict' });
        expect(withdraw).toHaveBeenCalledTimes(1);
        expect(transition).toHaveBeenCalledTimes(2);
    });

    it('does not claim Undo when the delivery answer is lost', async () => {
        const { host, withdraw } = boundary({ ...delivery, delivery: 'outcomeUnknown', taskClaim: { attempt, version: 12, beforeTake: { takeKey: 'task', state: 'ready_for_review' } } });
        const result = await createTriageTaskChangeRequestV1(host, { ...offer, kind: 'finished', recipient: 'agent', taskId: 'task' })('Change it');
        expect(result).toMatchObject({ kind: 'uncertain' });
        expect(withdraw).not.toHaveBeenCalled();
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
                    entryRef, take: { expectedVersion: 14, replaceAttempt: attempt, requestChanges: true },
                }) }),
            });
        });

    it('offers the current agent return and a finished Task to the right recipient', () => {
        const returned = { by: attempt };
        expect(readTriageTaskChangeRequestOfferV1(true, true, returned, 12)).toEqual({
            kind: 'returned', recipient: 'agent', attempt, version: 12,
        });
        expect(readTriageTaskChangeRequestOfferV1(true, false, returned, 13, {
            taskId: 'task', ownerAccountId: 'owner', completedAt: 11,
        })).toEqual({
            kind: 'finished', recipient: 'agent', attempt, version: 13, taskId: 'task', ownerAccountId: 'owner', completedAt: 11,
        });
        expect(readTriageTaskChangeRequestOfferV1(true, false, undefined, 13, {
            taskId: 'task', ownerAccountId: 'owner', completedAt: 11,
        })).toEqual({
            kind: 'finished', recipient: 'person', version: 13, taskId: 'task', ownerAccountId: 'owner', completedAt: 11,
        });
        expect(readTriageTaskChangeRequestOfferV1(false, true, returned, 12)).toBeNull();
        expect(readTriageTaskChangeRequestOfferV1(true, false, returned, 13)).toBeNull();
        expect(readTriageTaskChangeRequestOfferV1(true, true, undefined, 12)).toBeNull();
    });

    it('reopens a finished person Task, posts marked words, and Undo completes it again', async () => {
        const { host, transition, post } = boundary(undefined);
        const person = { ...offer, kind: 'finished' as const, recipient: 'person' as const,
            taskId: 'task', ownerAccountId: 'owner', completedAt: 11 };
        const result = await createTriageTaskChangeRequestV1(host, person)('Please revisit this');
        expect(result).toMatchObject({ kind: 'sent', undo: expect.any(Function) });
        expect(transition).toHaveBeenNthCalledWith(1, expect.objectContaining({
            taskId: 'task', ownerAccountId: 'owner', expectedVersion: 12, state: 'unstarted', requestChanges: true,
        }));
        expect(post).toHaveBeenCalledWith(expect.objectContaining({
            content: { v: 1, parts: [{ t: 'text', text: 'Please revisit this' }], taskChangeRequest: true },
        }));
        if (result.kind !== 'sent' || result.undo === undefined) throw new Error('Expected Undo');
        await expect(result.undo()).resolves.toEqual({ kind: 'undone' });
        expect(transition).toHaveBeenNthCalledWith(2, expect.objectContaining({
            taskId: 'task', ownerAccountId: 'owner', expectedVersion: 13, state: 'completed',
        }));
    });

    it('keeps person words when the marked comment cannot be written', async () => {
        const { host } = boundary(undefined, { postFails: true });
        const person = { ...offer, kind: 'finished' as const, recipient: 'person' as const, taskId: 'task', completedAt: 11 };
        await expect(createTriageTaskChangeRequestV1(host, person)('Please revisit this')).resolves.toMatchObject({
            kind: 'sent', activityFailure: expect.anything(), undo: expect.any(Function),
        });
    });

    it('retries a lost give-back reply after the waiting message was withdrawn', async () => {
        const transition = vi.fn()
            .mockResolvedValueOnce({ status: 'applied', todo: { version: 13 } })
            .mockResolvedValueOnce({ status: 'outcomeUnknown' })
            .mockResolvedValueOnce({ status: 'applied' });
        const { host, withdraw } = boundary({ ...delivery, delivery: 'accepted', deliveryResult: { status: 'accepted', localId: 'message-1' },
            taskClaim: { attempt, version: 14, beforeTake: { takeKey: 'task', state: 'unstarted' } } }, { transition });
        const result = await createTriageTaskChangeRequestV1(host, { ...offer, kind: 'finished', recipient: 'agent', taskId: 'task' })('Change it');
        if (result.kind !== 'sent' || result.undo === undefined) throw new Error('Expected Undo');
        await expect(result.undo()).resolves.toEqual({ kind: 'uncertain' });
        await expect(result.undo()).resolves.toEqual({ kind: 'undone' });
        expect(withdraw).toHaveBeenCalledTimes(1);
        expect(transition).toHaveBeenCalledTimes(3);
    });
});
