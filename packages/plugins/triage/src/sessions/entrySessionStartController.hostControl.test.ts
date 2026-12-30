import { describe, expect, it, vi } from 'vitest';
import { createTriageEntrySessionStartController, type TriageStartHostV1, type TriageEntrySessionStartRequestV1 } from './entrySessionStartController.js';
import { TriageRunConfiguredActionInputV1Schema } from '../actions/configuredActionRunProtocol.js';
import { applyTriageActionLaunchModeV1, TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { describeTriageEntrySessionPhaseV1 } from '../ui/header/sessionStartOutcome.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../internalTasks/identity.js';
import { INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1 } from '../internalTasks/configuration.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';

import { TESTKIT_SPAWN_REQUEST } from './testkit/entrySessionTestkit.test-support.js';

const request: TriageEntrySessionStartRequestV1 = {
    action: TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === 'fix')!,
    entryRef: testkitEntryRef(), display: { scopeLabel: 'example/repository', locator: { v: 1 } },
    sourceInstance: { source: testkitEntryRef().source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
    presentation: { label: 'Example issue' },
};
describe('Session start host-control preparation', () => {
    const taskEntry = {
        ...request,
        action: applyTriageActionLaunchModeV1(request.action, 'start')!,
        entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-created') },
        sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId },
        resolvedReferences: { status: 'resolved' },
        take: { expectedVersion: 4 },
    } as const;

    it('retries the same Crew member and claim after uncertain delivery', async () => {
        const sessionId = 'lead-session';
        const chosen = {
            ...taskEntry,
            action: { ...taskEntry.action, workspaceMode: 'reference_only' },
            settlement: { ...TESTKIT_SPAWN_REQUEST, directory: { kind: 'path', path: '/test/workspace' } },
            crew: { crewId: 'release-crew', crewRowId: 'check-imports' },
        } as const;
        const session = { v: 1, disposition: 'created', sessionId,
            sessionAddress: { serverId: 'crew-home', sessionId }, taskClaim: { attempt: { sessionId }, version: 5 } } as const;
        const pending = { ...session, type: 'openPending', delivery: 'outcomeUnknown', retryDelivery: true } as const;
        const executeAction = vi.fn()
            .mockResolvedValueOnce(pending)
            .mockResolvedValueOnce({ ...session, type: 'opened', delivery: 'accepted' });
        let keys = 0;
        const owner = createTriageEntrySessionStartController({ executeAction } as TriageStartHostV1, {
            mintCreationKey: () => `task-key-${++keys}`,
        });
        try {
            owner.getSnapshot().start(chosen);
            await vi.waitFor(() => expect(owner.getSnapshot().phase).toMatchObject({ kind: 'settled', result: pending }));
            const input = executeAction.mock.calls[0]?.[1];
            expect(input).toMatchObject({
                destination: { kind: 'crew', crewId: chosen.crew.crewId, crewRowId: chosen.crew.crewRowId },
                entryRef: chosen.entryRef, sourceInstanceId: chosen.sourceInstance.sourceInstanceId, take: chosen.take,
            });

            owner.getSnapshot().start(taskEntry);
            await vi.waitFor(() => expect(executeAction).toHaveBeenCalledTimes(2));
            expect(executeAction.mock.calls[1]?.[1]).toEqual({
                ...input, resume: { phase: 'openPending', sessionId, serverId: 'crew-home', disposition: 'created', taskClaim: session.taskClaim },
            });
        } finally { owner.dispose(); }
    });

    it.each([
        { source: 'internal', entry: taskEntry },
        { source: 'tracker', entry: { ...request, action: taskEntry.action, resolvedReferences: taskEntry.resolvedReferences } },
    ])('seeds the selected Agent in the $source Task Start draft when placement needs setup', async ({ entry }) => {
        const selectActionInput = vi.fn()
            .mockResolvedValueOnce({ kind: 'sessionPlacement', candidate: {
                serverId: 'server-a', machineId: 'machine-a', rootPath: '/test/workspace',
            } })
            .mockResolvedValueOnce({ kind: 'cancelled' });
        const executeAction = vi.fn();
        const owner = createTriageEntrySessionStartController({
            executeAction, selectActionInput, version: () => ({ methods: ['selectActionInput'] }),
        } as unknown as TriageStartHostV1);
        try {
            const agentTarget = TESTKIT_SPAWN_REQUEST.agentTarget;
            owner.getSnapshot().start({
                ...entry, action: { ...entry.action, workspaceMode: 'reference_only' },
                preference: { directory: '/test/workspace' }, resolvedAgentTarget: agentTarget,
            });
            await vi.waitFor(() => expect(selectActionInput).toHaveBeenCalledTimes(2));
            expect(selectActionInput.mock.calls[1]?.[0]).toMatchObject({
                hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                draft: { agentTarget },
            });
            expect(executeAction).not.toHaveBeenCalled();
        } finally { owner.dispose(); }
    });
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
