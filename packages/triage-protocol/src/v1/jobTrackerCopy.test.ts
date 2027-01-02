import { describe, expect, it, vi } from 'vitest';

import { mergeSavedJobTrackerCopy, projectSavedJobTrackerCopy, readSavedJobTrackerSource } from './jobTrackerCopy.js';

const destination = {
    source: { pluginId: 'happier.linear', localId: 'issues' },
    kindId: 'issue',
    sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d',
};
const entryRef = { source: destination.source, kindId: 'issue', collisionScope: 'workspace', entryId: 'opaque' };
const tasks = [
    { taskId: 'job', title: 'The job', about: entryRef, trackerCopyAttempt: destination, designation: 'SHOP-44' },
    { taskId: 'part-a', title: 'A', trackerCopyAttempt: { ...destination, refused: true as const } },
    { taskId: 'part-b', title: 'B', trackerCopyAttempt: destination },
];

describe('saved job tracker copy', () => {
    it('recovers the tracker from Tasks after their offer was replaced', () => {
        const { trackerCopyAttempt: _, ...root } = tasks[0];
        expect(readSavedJobTrackerSource([{ ...root, creationIntent: 'adopted' }]).source).toBeUndefined();
        expect(readSavedJobTrackerSource([{ ...root, creationIntent: 'tracker_copy' }]).source).toBe(entryRef);
        expect(readSavedJobTrackerSource(tasks).source).toMatchObject(destination);
        const second = { ...destination, sourceInstanceId: '23beeb3e-d5db-45c5-ab66-1915f6462011' };
        expect(readSavedJobTrackerSource([tasks[0], { ...tasks[2], trackerCopyAttempt: second }]).source).toMatchObject(second);
    });

    it('reopens an address refusal without offering to resend that Task', () => {
        const send = vi.fn();
        const result = projectSavedJobTrackerCopy({
            destination, job: 'The job', place: 'Linear', send,
            tasks: [tasks[1], { taskId: 'wrong-place', title: 'Wrong place',
                trackerCopyAttempt: { ...destination, refused: true, addressUnavailable: true } }],
        });
        expect(result.copy.news).toEqual([
            { kind: 'refused', reason: 'address', titles: ['Wrong place'] },
            { kind: 'refused', titles: ['A'], onSend: expect.any(Function) },
        ]);
        result.copy.news?.[1]?.kind === 'refused' && result.copy.news[1].onSend?.();
        expect(send).toHaveBeenCalledExactlyOnceWith(['part-a']);
    });

    it('uses the displayed number, carries a refusal, and keeps the unanswered part without a resend', () => {
        const send = vi.fn();
        const result = projectSavedJobTrackerCopy({
            destination, job: 'The job', place: 'Linear', tasks, send,
            press: { kind: 'settled', result: { kind: 'copied', jobTaskId: 'job', items: [
                { taskId: 'part-a', outcome: { kind: 'refused', reason: 'providerRefused' } },
                { taskId: 'part-b', outcome: { kind: 'unknown' } },
            ] } },
        });
        expect([...result.issues]).toEqual([
            ['job', { kind: 'made', number: 'SHOP-44' }],
            ['part-a', { kind: 'missing' }],
            ['part-b', { kind: 'unknown' }],
        ]);
        result.copy.news?.[0]?.kind === 'refused' && result.copy.news[0].onSend?.();
        expect(send).toHaveBeenCalledExactlyOnceWith(['part-a']);
        result.copy.news?.[1]?.kind === 'unknown' && result.copy.news[1].onSend?.();
        expect(send).toHaveBeenCalledTimes(1);
    });

    it.each([
        { failure: { class: 'permission', code: 'github_forbidden' }, reason: 'permission' },
        { failure: { class: 'rateLimit', code: 'github_rate_limited' }, reason: 'rateLimit' },
        { failure: { class: 'unknown', code: 'github_rejected' }, reason: undefined },
        { failure: undefined, reason: 'computer' },
    ] as const)('says why it was refused in words, never with a code ($reason)', ({ failure, reason }) => {
        const { copy } = projectSavedJobTrackerCopy({
            destination, job: 'The job', place: 'GitHub', tasks: [{ taskId: 'part-a', title: 'A' }],
            press: { kind: 'settled', result: { kind: 'copied', jobTaskId: 'job', items: [{ taskId: 'part-a', outcome: {
                kind: 'refused', reason: failure?.code ?? 'plugin_action_machine_required', ...(failure ? { failure } : {}),
            } }] } },
        });
        expect(copy.news).toEqual([{ kind: 'refused', titles: ['A'], ...(reason ? { reason } : {}) }]);
    });

    it('scopes an Action refusal or a lost response to the parts selected by the press', () => {
        const send = vi.fn();
        const neverSent = [
            { taskId: 'target', title: 'Target' },
            { taskId: 'local', title: 'Local' },
            { taskId: 'other', title: 'Other tracker', about: { ...entryRef, source: { pluginId: 'happier.github', localId: 'issues' } } },
        ];
        const input = { destination, job: 'The job', place: 'Linear', tasks: neverSent, send };
        const targets = ['target'];
        const result = mergeSavedJobTrackerCopy(undefined, { kind: 'refused', reason: 'denied' }, { jobTaskId: 'job', targets });
        const cases = [
            { press: { kind: 'settled', result }, kind: 'refused', issue: 'missing' },
            { press: { kind: 'unknown', targets }, kind: 'unknown', issue: 'unknown' },
        ] as const;
        for (const { press, kind, issue } of cases) {
            send.mockClear();
            const projection = projectSavedJobTrackerCopy({ ...input, press });
            expect([...projection.issues]).toEqual([['target', { kind: issue }]]);
            expect(projection.copy.news).toMatchObject([{ kind, titles: ['Target'] }]);
            const notice = projection.copy.news?.[0];
            if (notice?.kind !== kind) throw new Error('Expected the press outcome');
            notice.onSend?.();
            if (kind === 'refused') expect(send).toHaveBeenCalledExactlyOnceWith(targets);
            else expect(send).not.toHaveBeenCalled();
        }
    });

    it('keeps the previous progress and news while only the chosen part is sending', () => {
        const previous = { kind: 'copied' as const, jobTaskId: 'job', items: [
            { taskId: 'part-a', outcome: { kind: 'refused' as const, reason: 'providerRefused' } },
            { taskId: 'part-b', outcome: { kind: 'unknown' as const } },
        ] };
        const press = { kind: 'making' as const, targets: ['part-a'], previous };
        const result = projectSavedJobTrackerCopy({
            destination, job: 'The job', place: 'Linear', press,
            tasks: [tasks[0], { ...tasks[1], about: entryRef }, tasks[2]],
        });
        expect(result.copy).toMatchObject({
            pluginId: 'happier.linear', made: 1,
            news: [{ kind: 'refused', titles: ['A'], sending: true }, { kind: 'unknown', titles: ['B'] }],
        });
        expect([...result.issues]).toEqual([
            ['job', { kind: 'made', number: 'SHOP-44' }], ['part-a', { kind: 'making' }], ['part-b', { kind: 'unknown' }],
        ]);
    });

    it('keeps progress during a repeat even if the earlier response was lost', () => {
        const result = projectSavedJobTrackerCopy({
            destination, job: 'The job', place: 'Linear', tasks,
            press: { kind: 'making', repeat: true, targets: ['part-b'] },
        });
        expect(result.copy).toMatchObject({ made: 1, news: [
            { kind: 'refused', titles: ['A'] }, { kind: 'unknown', titles: ['B'], sending: true },
        ] });
        expect([...result.issues]).toEqual([
            ['job', { kind: 'made', number: 'SHOP-44' }], ['part-a', { kind: 'missing' }], ['part-b', { kind: 'making' }],
        ]);
    });

    it('shows the original place and only offers exact recovery for parts sent to the pressed destination', () => {
        const send = vi.fn();
        const pressedDestination = { ...destination, sourceInstanceId: '23beeb3e-d5db-45c5-ab66-1915f6462011' };
        const result = projectSavedJobTrackerCopy({
            destination: pressedDestination, job: 'The job', place: 'Other connection', send,
            tasks: [
                tasks[2],
                { taskId: 'part-c', title: 'C', trackerCopyAttempt: { ...pressedDestination, recoveryScope: 'workspace' } },
                { taskId: 'part-d', title: 'D', trackerCopyAttempt: pressedDestination },
            ],
            press: { kind: 'settled', result: { kind: 'copied', jobTaskId: 'job', items: [
                { taskId: 'part-b', outcome: { kind: 'alreadyCopying', place: 'First connection' } },
                { taskId: 'part-c', outcome: { kind: 'unknown' } },
            ] } },
        });
        expect(result.copy.made).toBe(0);
        const [unknown, alreadyCopying] = result.copy.news ?? [];
        expect(alreadyCopying).toEqual({ kind: 'alreadyCopying', place: 'First connection', titles: ['B'] });
        if (unknown?.kind !== 'unknown') throw new Error('Expected the unanswered notice for this destination');
        unknown.onSend?.();
        expect(unknown.titles).toEqual(['C', 'D']);
        expect(send).toHaveBeenCalledExactlyOnceWith(['part-c']);
    });

    it('offers the unanswered notice a web address from an issue made in this job', () => {
        const url = 'https://linear.app/happier/issue/SHOP-44';
        const result = projectSavedJobTrackerCopy({ destination, job: 'The job', place: 'Linear', tasks,
            press: { kind: 'settled', result: { kind: 'copied', jobTaskId: 'job', items: [
                { taskId: 'job', outcome: { kind: 'made', entryRef, number: 'SHOP-44', url } },
            ] } },
        });
        expect(result.copy.news).toMatchObject([{ kind: 'refused', titles: ['A'] }, { kind: 'unknown', titles: ['B'], url }]);
    });

    it('sends what was refused or never sent after reopening, and leaves an unanswered part to the person', () => {
        const send = vi.fn();
        const unsent = { creationIntent: 'tracker_copy' as const };
        const input = { destination, job: 'The job', place: 'Linear', send, tasks: [
            { ...tasks[0], ...unsent }, { ...tasks[1], ...unsent }, { ...tasks[2], ...unsent },
            { taskId: 'part-c', title: 'C', ...unsent }, { taskId: 'part-d', title: 'D', ...unsent }, { taskId: 'manual', title: 'By hand' },
        ] };
        const reopened = projectSavedJobTrackerCopy(input);
        expect(reopened.copy.news).toEqual([
            { kind: 'refused', titles: ['A'], onSend: expect.any(Function) },
            { kind: 'unsent', titles: ['C', 'D'], onSend: expect.any(Function) },
            { kind: 'unknown', titles: ['B'] },
        ]);
        expect(reopened.issues.get('part-c')).toEqual({ kind: 'missing' });
        expect(reopened.issues.get('manual')).toBeUndefined();
        const notice = reopened.copy.news?.[1];
        if (notice?.kind !== 'unsent') throw new Error('Expected the parts that were never sent');
        notice.onSend?.();
        expect(send).toHaveBeenCalledExactlyOnceWith(['part-c', 'part-d']);
        const refused = reopened.copy.news?.[0];
        if (refused?.kind !== 'refused') throw new Error('Expected the refused part');
        refused.onSend?.();
        expect(send).toHaveBeenLastCalledWith(['part-a']);
        // One of them has its attempt by now: both still belong to the press that is running.
        const sending = projectSavedJobTrackerCopy({ ...input, tasks: input.tasks.map(task => task.taskId === 'part-c' ? { ...task, trackerCopyAttempt: destination } : task),
            press: { kind: 'making', repeat: true, targets: ['part-c', 'part-d'] } });
        expect(sending.copy.news).toContainEqual({ kind: 'unsent', titles: ['C', 'D'], sending: true });
        const lost = projectSavedJobTrackerCopy({ ...input, press: { kind: 'unknown', targets: ['part-c', 'part-d'] } });
        expect(lost.issues.get('part-c')).toEqual({ kind: 'unknown' });
    });

    it('waits for live approval and restores the known refusal and unanswered part after reopening', () => {
        const input = { destination, job: 'The job', place: 'Linear', tasks };
        const waiting = projectSavedJobTrackerCopy({ ...input, press: { kind: 'waiting', targets: ['part-a', 'part-b'] } });
        expect(waiting.copy.news).toEqual([{ kind: 'waiting' }]);
        expect([...waiting.issues]).toEqual([['job', { kind: 'made', number: 'SHOP-44' }]]);
        const reopened = projectSavedJobTrackerCopy(input);
        expect(reopened.copy.made).toBe(1);
        expect(reopened.copy.news).toMatchObject([{ kind: 'refused', titles: ['A'] }, { kind: 'unknown', titles: ['B'] }]);
    });
});
