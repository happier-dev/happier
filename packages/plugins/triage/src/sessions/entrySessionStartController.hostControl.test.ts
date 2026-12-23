import { describe, expect, it, vi } from 'vitest';
import { createTriageEntrySessionStartController, type TriageStartHostV1, type TriageEntrySessionStartRequestV1 } from './entrySessionStartController.js';
import { TriageRunConfiguredActionInputV1Schema } from '../actions/configuredActionRunProtocol.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { describeTriageEntrySessionPhaseV1 } from '../ui/header/sessionStartOutcome.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';

const request: TriageEntrySessionStartRequestV1 = {
    action: TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'fix')!,
    entryRef: testkitEntryRef(), display: { scopeLabel: 'example/repository', locator: { v: 1 } },
    sourceInstance: { source: testkitEntryRef().source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
    presentation: { label: 'Example issue' },
};
describe('Session start host-control preparation', () => {
    it.each(['explicit Stop', 'ordinary exit', 'another Home'] as const)(
        'discloses only a person-Stop hold on the picked Session (%s)', async (outcome) => {
            const session = { sessionId: 'session-a', serverId: 'home-a' };
            const readSession = vi.fn<NonNullable<TriageStartHostV1['readSession']>>().mockResolvedValue({
                ...session, serverId: outcome === 'another Home' ? 'home-b' : session.serverId,
                lifecycle: 'inactive', runtime: 'unknown', operational: 'idle', workStatus: { state: 'idle' },
                ...(outcome === 'ordinary exit' ? {} : { hasExplicitStopHold: true }),
            });
            const owner = createTriageEntrySessionStartController({ readSession } as TriageStartHostV1);
            try {
                const prepared = await owner.getSnapshot().prepareAction({
                    ...request, destinationChoice: 'existingSession',
                }, { signal: new AbortController().signal }, session);
                const parsed = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
                expect(parsed.handoff.sessionChoice).toEqual({
                    kind: 'existing', session: { selector: 'sessions', addresses: [session] },
                });
                expect(describeTriageEntrySessionPhaseV1(owner.getSnapshot().phase)).toBeNull();
                if (outcome === 'explicit Stop') {
                    expect(parsed).toHaveProperty('recipientStopNotice', 'Stopped by a person');
                } else {
                    expect(parsed).not.toHaveProperty('recipientStopNotice');
                }
            } finally { owner.dispose(); }
        });
    it('presents a person-stopped Send receipt as attention with the original cause', () => {
        const session = { sessionId: 'session-a', serverId: 'home-a' };
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        try {
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: {
                kind: 'sendResult', session, result: { status: 'failed', code: 'resume_failed',
                    localId: 'native-receipt', admissionResult: { status: 'accepted', localId: 'native-receipt' },
                    errorDetail: { kind: 'launch_error', code: 'held_by_person', message: 'Explicit Stop hold' } },
            } } });
            expect(describeTriageEntrySessionPhaseV1(owner.getSnapshot().phase, { sessionName: 'Release checks' })).toMatchObject({
                tone: 'attention', label: 'Release checks is stopped by a person.',
                failure: { codes: expect.arrayContaining(['held_by_person']) },
            });
        } finally { owner.dispose(); }
    });
    it('replaces physical outcomes when automation starts a different run', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: { kind: 'entryExecution', status: 'seeded' }, status: 'seeded' } });
            owner.getSnapshot().start({ ...request, action: { ...request.action,
                target: { kind: 'agent', delivery: 'send', promptInvocationId: null } } });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'instructionMissing' });
            expect(owner.getSnapshot().configuredResult).toBeNull();
        } finally { owner.dispose(); }
    });
    it('allows a fresh physical preparation after a settled host refusal', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'error', code: 'denied', message: 'Permission denied', retryable: false });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'dispatch' });
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).not.toBeNull();
        } finally { owner.dispose(); }
    });
    it('preserves known outcomes and refuses another start after the outer response is lost', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        const known = { v: 1, handoff: { kind: 'entryExecution', status: 'seeded' }, status: 'seeded' } as const;
        try {
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'success', result: known });
            await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            owner.getSnapshot().settleAction({ status: 'outcomeUnknown', code: 'timeout', message: 'Lost outer response' });
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'handoffOutcomeUnknown' });
            expect(owner.getSnapshot().configuredResult).toEqual(known);
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).toBeNull();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'priorHandoffOutcomeUnknown' });
        } finally { owner.dispose(); }
    });
    it('forgets an uncertain configured request when explicitly reset', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        const session = { serverId: 'home-a', sessionId: 'session-a' };
        const options = { signal: new AbortController().signal };
        try {
            expect(await owner.getSnapshot().prepareAction(request, options, session)).not.toBeNull();
            owner.getSnapshot().settleAction({ status: 'success', result: {
                v: 1, handoff: { kind: 'uncertain', phase: 'send', session },
            } });
            expect(owner.getSnapshot().configuredResult?.handoff.kind).toBe('uncertain');

            owner.getSnapshot().reset();
            expect(owner.getSnapshot().phase.kind).toBe('idle');
            expect(await owner.getSnapshot().prepareAction(request, options, session)).not.toBeNull();
            expect(owner.getSnapshot().configuredResult).toBeNull();
            owner.getSnapshot().settleAction({ status: 'idle' });
            expect(owner.dispose(() => {})).toBe(false);
        } finally { owner.dispose(); }
    });
    it('reports an aborted prepared gesture as unknown instead of saying nothing started', async () => {
        const owner = createTriageEntrySessionStartController({} as TriageStartHostV1);
        const lifetime = new AbortController();
        try {
            await owner.getSnapshot().prepareAction(request, { signal: lifetime.signal });
            lifetime.abort();
            expect(owner.getSnapshot().phase).toMatchObject({ kind: 'unavailable', reason: 'handoffOutcomeUnknown' });
            expect(await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal })).toBeNull();
        } finally { owner.dispose(); }
    });
    it('prepares one configured run and consumes its recovery without a raw start invocation', async () => {
        const executeAction = vi.fn(async () => { throw Error('A host press alone executes the prepared Action'); });
        const owner = createTriageEntrySessionStartController({ executeAction } as unknown as TriageStartHostV1);
        try {
            const prepared = await owner.getSnapshot().prepareAction(request, { signal: new AbortController().signal });
            const parsed = TriageRunConfiguredActionInputV1Schema.parse(prepared?.input);
            expect(parsed.handoff.context).toEqual({ kind: 'entries', entries: [{ entryRef: request.entryRef,
                sourceInstanceId: request.sourceInstance.sourceInstanceId }], destination: 'single' });
            expect(executeAction).not.toHaveBeenCalled();
            owner.getSnapshot().settleAction({ status: 'success', result: { v: 1, handoff: { kind: 'entryExecution', status: 'seeded' }, status: 'seeded' } });
            expect(owner.getSnapshot().authoringResult).toBe('seeded');
            expect(describeTriageEntrySessionPhaseV1(owner.getSnapshot().phase)).toBeNull();
            expect(owner.getSnapshot().phase.kind).toBe('handoffSettled');
        } finally { owner.dispose(); }
    });
    it('settles cancelled destination selection without invoking or retaining a busy phase', async () => {
        const executeAction = vi.fn(async (id: unknown) => {
            if (id === 'session.list') return { sessions: [{ id: 'session-a', serverId: 'home-a', updatedAt: 1 }], hasNext: false };
            throw Error('Cancelled preparation cannot invoke');
        });
        const selectActionInput = vi.fn(async () => ({ kind: 'cancelled' }));
        const owner = createTriageEntrySessionStartController({ executeAction,
            readSession: async () => ({ sessionId: 'session-a', serverId: 'home-a' }),
            selectActionInput,
        } as unknown as TriageStartHostV1);
        try {
            expect(await owner.getSnapshot().prepareAction({ ...request, destinationChoice: 'existingSession',
                action: { ...request.action, workspaceMode: 'reference_only' } },
                { signal: new AbortController().signal })).toBeNull();
            expect(selectActionInput).toHaveBeenCalledTimes(1);
            expect(owner.getSnapshot().phase.kind).toBe('idle');
            expect(executeAction.mock.calls.every(([id]) => id === 'session.list')).toBe(true);
        } finally { owner.dispose(); }
    });
});
