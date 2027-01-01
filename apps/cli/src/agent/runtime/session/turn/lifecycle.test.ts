import { describe, expect, it, vi } from 'vitest';

import {
    AgentSessionRuntimeEventV1Schema,
    type AgentSessionRuntimeEventV1,
} from '@happier-dev/protocol/runtime/agentSessionV1';
import { SessionTurnMutationV1Schema, type SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { createAgentSessionTurnInvariant } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';
import { createRuntimeTranscriptProjector } from '../transcripts/projectRuntimeTranscriptEvent';
import { createSessionTurnLifecycle } from './lifecycle';
import { projectCodexAppServerToolEventsFromNotification } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/projection/toolEvents';
import { createRuntimeFailureTranscriptProjector } from '../transcripts/runtimeFailureTranscript';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import {
    matchesAutomationSessionLifecycleFilter,
    projectAutomationSessionLifecycleLaunchProfileId,
} from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { logger } from '@/ui/logger';
import { SessionTurnPublicationRejectedError } from '@/api/session/client/transport/mutations/deliverSessionTurnMutation';

let nextRuntimeEventSequence = 0;

function canonicalRuntimeEvent(input: Readonly<Record<string, unknown>>): AgentSessionRuntimeEventV1 {
    return AgentSessionRuntimeEventV1Schema.parse({
        sequence: ++nextRuntimeEventSequence,
        ...input,
        ...(input.kind === 'turn-start' && input.startedBy === undefined
            ? { startedBy: 'host' }
            : {}),
    });
}

describe('createSessionTurnLifecycle', () => {
    it('publishes the failed turn when recovery preparation throws', async () => {
        const sessionId = 'failed-preparation-session';
        const turnId = 'failed-turn';
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); } },
            prepareTurnFailure: () => { throw new Error('recovery preparation failed'); },
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId, turnId, emittedAtMs: 100 }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-failed', sessionId, turnId, emittedAtMs: 200,
            diagnostic: { code: 'provider_error', severity: 'error' },
        }));
        await lifecycle.drainHomeLifecycle();

        expect(lifecycle.hasActiveTurn()).toBe(false);
        expect(mutations).toEqual([
            expect.objectContaining({ action: 'begin', turnId }),
            expect.objectContaining({ action: 'fail', turnId }),
        ]);
        lifecycle.dispose();
    });

    it('stops an active turn when Home refuses concurrent run admission', async () => {
        const onTurnAdmissionRejected = vi.fn();
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'limited-session',
                enqueueSessionTurnMutation: vi.fn(async () => {}),
                awaitTurnPublication: async () => { throw new SessionTurnPublicationRejectedError({ code: 'concurrent_interactive_runs_limit' }); },
            },
            onTurnAdmissionRejected,
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'limited-session',
            turnId: 'limited-turn', emittedAtMs: 100 }));
        await lifecycle.drainAcceptedLifecycle();
        expect(onTurnAdmissionRejected).toHaveBeenCalledWith(expect.objectContaining({
            turnId: 'limited-turn', error: expect.objectContaining({
                failureCause: expect.objectContaining({ code: 'concurrent_interactive_runs_limit' }),
            }),
        }));
        lifecycle.dispose();
    });
    it.each([
        { name: 'the Agent announces it', agentEvents: [{ kind: 'turn-start' }, { kind: 'turn-complete' }], expected: ['begin', 'complete'] },
        { name: 'the Agent announces it with its own id', agentEvents: [{ kind: 'turn-start', agentTurnId: 'native-1' }, { kind: 'turn-complete' }],
            expected: ['begin', 'begin', 'complete'] },
        { name: 'the Agent refuses the message', agentEvents: [], expected: ['begin', 'cancel'] },
        { name: 'the Agent ends before it announced the turn', agentEvents: [{ kind: 'runtime-ended', cause: 'processExited', retryable: false }], expected: ['begin', 'fail'] },
    ])('records a handed-over turn once and ends it once when $name', async ({ agentEvents, expected }) => {
        const mutations: SessionTurnMutationV1[] = [];
        const sessionId = 'handed-over-session';
        const lifecycle = createSessionTurnLifecycle({ session: {
            sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); },
        } });
        const end = lifecycle.beginHandedOverTurn('turn-1');
        expect(lifecycle.hasActiveTurn('turn-1')).toBe(true);
        for (const event of agentEvents) lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ sessionId, emittedAtMs: 1,
            ...(event.kind === 'runtime-ended' ? {} : { turnId: 'turn-1' }), ...event }));
        end();
        await lifecycle.drainAcceptedLifecycle();
        expect(lifecycle.hasActiveTurn()).toBe(false);
        expect(mutations.map(mutation => mutation.action)).toEqual(expected);
        expect(new Set(mutations.map(mutation => 'turnId' in mutation && mutation.turnId))).toEqual(new Set(['turn-1']));
        lifecycle.dispose();
    });
    it('publishes the accepted starting input after a handover in the same millisecond', async () => {
        const sessionId = 'handed-over-session';
        const turnId = 'turn-1';
        const inputId = 'accepted-input';
        const emittedAtMs = 100;
        const mutations: SessionTurnMutationV1[] = [];
        let startingInput: { inputId: string; turnId: string } | null = null;
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
            readStartingInput: () => startingInput,
        });
        const now = vi.spyOn(Date, 'now').mockReturnValue(emittedAtMs);
        try {
            lifecycle.beginHandedOverTurn(turnId);
        } finally {
            now.mockRestore();
        }
        await lifecycle.drainHomeLifecycle();
        expect(mutations).toEqual([expect.objectContaining({ action: 'begin', turnId, observedAt: emittedAtMs })]);
        expect(mutations[0]).not.toHaveProperty('startingInputId');

        startingInput = { inputId, turnId };
        const announcement = canonicalRuntimeEvent({ kind: 'turn-start', sessionId, turnId, emittedAtMs, startingInputId: inputId });
        lifecycle.observeRuntimeEvent(announcement);
        lifecycle.observeRuntimeEvent(announcement);
        await lifecycle.drainHomeLifecycle();

        const [handover, begin, retry] = mutations;
        expect(begin).toMatchObject({ action: 'begin', turnId, startingInputId: inputId, observedAt: emittedAtMs });
        expect(begin?.mutationId).not.toBe(handover?.mutationId);
        expect(retry).toEqual(begin);
        lifecycle.dispose();
    });

    it('tells a finished turn the provider answered from one the Agent finished by itself', async () => {
        const sessionId = 'provider-answer-session';
        const ends: unknown[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: () => {} },
            onAcceptedTurnLifecycle: input => { if (input.event === 'assistant_message_end') ends.push(input); },
        });
        const observe = (event: Readonly<Record<string, unknown>>) => {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ sessionId, emittedAtMs: 1, ...event }));
        };
        const tokens = (output: number) => ({ input: 3, output, reasoning: null, cacheRead: 0, cacheWrite: 0, total: 3 + output });
        const usage = (turnId: string, output: number, scope = 'turn_delta') => observe({ kind: 'usage-observed',
            observationId: `${turnId}-${output}-${scope}`, source: 'fixture', scope, turnId, tokens: tokens(output) });

        observe({ kind: 'turn-start', turnId: 'answered' });
        usage('answered', 12);
        observe({ kind: 'turn-complete', turnId: 'answered' });
        // A local command: its output, an empty model row and the running total are not an answer.
        observe({ kind: 'turn-start', turnId: 'local-command' });
        observe({ kind: 'transcript-message-committed', messageId: 'local-output', role: 'assistant', text: 'cleared', turnId: 'local-command' });
        usage('answered', 14);
        usage('local-command', 0);
        usage('local-command', 26, 'session_cumulative');
        observe({ kind: 'turn-complete', turnId: 'local-command' });
        await lifecycle.drainAcceptedLifecycle();

        expect(ends).toEqual([
            { event: 'assistant_message_end', turnId: 'answered', terminalStatus: 'completed', providerAnswered: true },
            { event: 'assistant_message_end', turnId: 'local-command', terminalStatus: 'completed' },
        ]);
        lifecycle.dispose();
    });

    it('reports tool activity on the matching completed turn and resets it for the next turn', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const sessionId = 'tool-evidence-session';
        const lifecycle = createSessionTurnLifecycle({ session: {
            sessionId,
            enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); },
        } });
        const observe = (event: Readonly<Record<string, unknown>>) => {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ sessionId, emittedAtMs: 1, ...event }));
        };

        observe({ kind: 'turn-start', turnId: 'tool-turn' });
        observe({ kind: 'tool-call', turnId: 'tool-turn', toolCallId: 'call-1', toolName: 'read', input: {} });
        observe({ kind: 'turn-complete', turnId: 'tool-turn' });
        observe({ kind: 'turn-start', turnId: 'next-turn' });
        observe({ kind: 'tool-result', turnId: 'tool-turn', toolCallId: 'call-1', output: {} });
        observe({ kind: 'turn-complete', turnId: 'next-turn' });
        await lifecycle.drainAcceptedLifecycle();

        expect(mutations.filter(mutation => mutation.action === 'complete')).toMatchObject([
            { turnId: 'tool-turn', transcriptAnchors: { toolsRan: true } },
            { turnId: 'next-turn', transcriptAnchors: { toolsRan: false } },
        ]);
    });

    it.each([
        { kind: 'turn-complete', action: 'complete' },
        { kind: 'turn-failed', action: 'fail', diagnostic: { code: 'provider_error', severity: 'error' } },
        { kind: 'turn-cancelled', action: 'cancel', cause: 'user' },
    ])('stamps the selected launch profile on begin and $kind without exposing its id', async ({ action, ...terminal }) => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({ session: {
            sessionId: 'profile-session', getMetadataSnapshot: () => ({ profileId: 'selected-profile' }),
            enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); },
        } });
        try {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'profile-session', turnId: 'profile-turn', emittedAtMs: 1 }));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ ...terminal, sessionId: 'profile-session', turnId: 'profile-turn', emittedAtMs: 2 }));
            await lifecycle.drainAcceptedLifecycle();
            expect(mutations.filter(mutation => mutation.action === 'begin' || mutation.action === action)).toEqual([
                expect.objectContaining({ action: 'begin', automationLifecycleFacts: { launchProfileId: projectAutomationSessionLifecycleLaunchProfileId('selected-profile') } }),
                expect.objectContaining({ action, automationLifecycleFacts: { launchProfileId: projectAutomationSessionLifecycleLaunchProfileId('selected-profile') } }),
            ]);
            expect(JSON.stringify(mutations)).not.toContain('selected-profile');
        } finally { lifecycle.dispose(); }
    });

    it.each([
        { reason: 'machine_unavailable', code: 'permission_denied', preview: 'This operation is not permitted.' },
        { reason: 'grant_missing', code: 'credential_unavailable', preview: 'The selected credential is unavailable.' },
        { reason: 'resource_changed', code: 'resource_changed', issueCode: 'team_credential', preview: 'Choose it again for a new Session.' },
    ])('publishes the retained Home refusal for $reason instead of a native sign-in error', async ({ reason, code, issueCode, preview }) => {
        const mutations: SessionTurnMutationV1[] = [];
        const sessionId = 'lent-account-session';
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); } },
            readTeamCredentialFailureEvidence: async () => ({ denial: null, managedGatewayFailure: { code: 'resource_unavailable',
                actionCause: { phase: 'session.connected_account_grant', errorClass: 'Error', errorCode: code,
                    httpStatus: null, nativeErrorReason: reason } } }),
        });
        try {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId, turnId: 'after-restart', emittedAtMs: 1 }));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-failed', sessionId, turnId: 'after-restart', emittedAtMs: 2,
                diagnostic: { code: 'invalid_api_key', severity: 'error' } }));
            await lifecycle.drainAcceptedLifecycle();
            expect(mutations.find(mutation => mutation.action === 'fail')).toMatchObject({ issue: {
                code: issueCode ?? code, sanitizedPreview: expect.stringContaining(preview),
                failureCause: { actionCause: { errorCode: code, nativeErrorReason: reason } },
            } });
        } finally { lifecycle.dispose(); }
    });

    it.each(['native child', 'sidechain with a turn ID', 'session-scoped tool'] as const)(
        'keeps %s transcript results out of foreground automation facts', async scope => {
            const sessionId = 'tool-scope-session';
            const mutations: SessionTurnMutationV1[] = [];
            const transcript: Record<string, unknown>[] = [];
            const lifecycle = createSessionTurnLifecycle({ session: {
                sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); },
            } });
            const invariant = createAgentSessionTurnInvariant({ sessionId });
            const project = createRuntimeTranscriptProjector();
            const transcriptSession = {
                sessionId,
                enqueueAgentMessageCommitted: async (_provider: string, body: Record<string, unknown>) => {
                    transcript.push(body);
                    return { persisted: true, delivered: true };
                },
            };
            const observe = async (event: Record<string, unknown>) => {
                const observed = invariant.observe(canonicalRuntimeEvent({ sessionId, emittedAtMs: 1, ...event }));
                expect(observed.status).toBe('accepted');
                if (observed.status !== 'accepted') throw new Error('Rejected runtime event');
                lifecycle.observeRuntimeEvent(observed.event);
                await project({ session: transcriptSession, provider: 'codex', event: observed.event });
            };
            const run = async (identity: { turnId?: string; sidechainId?: string }, toolCallId: string,
                command: string, stdout: string, exitCode: number) => {
                await observe({ ...identity, kind: 'tool-call', toolName: 'Bash', toolCallId, input: { command } });
                await observe({ ...identity, kind: 'tool-result', toolCallId,
                    output: { stdout, exitCode }, isError: exitCode !== 0 });
            };
            const workingTreeChanges = async (identity: { turnId?: string; sidechainId?: string }, id: string) => {
                await run(identity, id + '-pr', 'gh pr create --fill', 'https://github.com/team/repo/pull/42', 0);
                await run(identity, id + '-commit', 'git commit -m work', '[main 456abcd] work', 0);
            };
            try {
                for (const turnId of ['child-failed', 'foreground-failed', 'foreground-changed']) {
                    const child = scope === 'session-scoped tool' ? {} : {
                        sidechainId: 'native-child', ...(scope === 'sidechain with a turn ID' ? { turnId } : {}),
                    };
                    await observe({ kind: 'turn-start', turnId, startedBy: 'provider' });
                    if (turnId === 'child-failed') {
                        await run({ turnId }, 'foreground-pass', 'pytest', '1 passed in 0.02s', 0);
                        await run(child, 'child-fail', 'pytest', '1 failed in 0.02s', 1);
                        await workingTreeChanges(child, 'child');
                    } else if (turnId === 'foreground-failed') {
                        await run({ turnId }, 'foreground-fail', 'pytest', '1 failed in 0.02s', 1);
                        await run(child, 'child-pass', 'pytest', '1 passed in 0.02s', 0);
                    } else {
                        await workingTreeChanges({ turnId }, 'foreground');
                    }
                    await observe({ kind: 'turn-complete', turnId });
                }
                await lifecycle.drainAcceptedLifecycle();
                const outcomes = mutations.filter(mutation => mutation.action === 'complete');
                expect.soft(outcomes.map(mutation => mutation.automationLifecycleFacts)).toEqual([
                    undefined, { testsFailed: true }, { prAction: 'opened' },
                ]);
                expect(outcomes.filter(mutation => matchesAutomationSessionLifecycleFilter(
                    { v: 1, all: [{ field: '/testsFailed', op: 'eq', value: true }] }, mutation.automationLifecycleFacts,
                )).map(mutation => mutation.turnId)).toEqual(['foreground-failed']);
                expect(transcript.filter(row => row.type === 'tool-result' && String(row.callId).startsWith('child-')))
                    .toEqual(['child-fail', 'child-pr', 'child-commit', 'child-pass'].map(callId => expect.objectContaining({
                        callId, output: expect.objectContaining({ stdout: expect.any(String) }),
                        ...(scope === 'session-scoped tool' ? {} : { sidechainId: 'native-child' }),
                    })));
            } finally { lifecycle.dispose(); }
        },
    );

    it('reports how full the context is and what the Agent did to a pull request when the turn ends', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const sessionId = 'turn-facts-session';
        const lifecycle = createSessionTurnLifecycle({ session: {
            sessionId,
            enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); },
        } });
        const observe = (event: Readonly<Record<string, unknown>>) => {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ sessionId, emittedAtMs: 1, ...event }));
        };
        const context = (usedTokens: number) => observe({
            kind: 'usage-observed', observationId: `usage-${usedTokens}`, source: 'provider', scope: 'session_cumulative',
            context: { v: 1, modelId: null, usedTokens, windowTokens: 200_000, totalProcessedTokens: null, baselineTokens: null,
                isAutoCompactEnabled: null, categories: null, observedAtMs: 1, source: 'provider_live' },
        });
        let call = 0;
        const run = (turnId: string, command: string, isError = false) => {
            const toolCallId = `call-${++call}`;
            observe({ kind: 'tool-call', turnId, toolCallId, toolName: 'Bash', input: { command } });
            observe({ kind: 'tool-result', turnId, toolCallId, output: 'done', ...(isError ? { isError } : {}) });
        };
        const turn = (turnId: string, work: () => void) => {
            observe({ kind: 'turn-start', turnId });
            work();
            observe({ kind: 'turn-complete', turnId });
        };

        turn('opened', () => {
            context(100_000);
            context(170_000);
            run('opened', 'git push && GH_PAGER= gh pr create --title "gh pr merge && more" --body "$(cat <<\'EOF\'\ngh pr merge 4\nEOF\n)"');
        });
        turn('refused', () => run('refused', 'gh pr merge 12 --squash', true));
        turn('short-circuited', () => run('short-circuited', 'true || gh pr merge 42'));
        turn('existing-pr', () => run('existing-pr', 'gh pr view --json url || gh pr create --fill'));
        turn('opened-and-merged', () => {
            run('opened-and-merged', 'gh pr create --fill');
            run('opened-and-merged', 'gh pr merge 12 --squash');
        });
        turn('opened-and-merged-in-one-call', () => {
            run('opened-and-merged-in-one-call', 'gh pr create --fill && gh pr merge 12 --squash');
        });
        turn('merged', () => {
            run('merged', 'gh pr edit 12 --add-label ready');
            run('merged', 'cd repo; gh -R team/repo pr merge 12');
            run('merged', 'gh pr view 12');
        });
        turn('tool', () => {
            observe({ kind: 'tool-call', turnId: 'tool', toolCallId: 'mcp', toolName: 'mcp__github__update_pull_request', input: { pullNumber: 1 } });
            observe({ kind: 'tool-result', turnId: 'tool', toolCallId: 'mcp', output: {} });
        });
        await lifecycle.drainAcceptedLifecycle();
        lifecycle.dispose();

        expect(mutations.filter(mutation => mutation.action === 'begin').every(mutation =>
            !('automationLifecycleFacts' in mutation))).toBe(true);
        expect(mutations.flatMap(mutation => mutation.action === 'complete'
            ? [[mutation.turnId, mutation.automationLifecycleFacts]] : [])).toEqual([
            ['opened', { contextUsagePercent: 85, prAction: 'opened' }],
            ['refused', { contextUsagePercent: 85 }],
            ['short-circuited', { contextUsagePercent: 85 }],
            ['existing-pr', { contextUsagePercent: 85 }],
            ['opened-and-merged', expect.objectContaining({ contextUsagePercent: 85, prAction: 'merged' })],
            ['opened-and-merged-in-one-call', expect.objectContaining({ contextUsagePercent: 85, prAction: 'merged' })],
            ['merged', { contextUsagePercent: 85, prAction: 'merged', prActions: ['merged', 'updated'] }],
            ['tool', { contextUsagePercent: 85, prAction: 'updated' }],
        ]);
        for (const turnId of ['opened-and-merged', 'opened-and-merged-in-one-call']) {
            const combined = mutations.find(mutation => mutation.action === 'complete' && mutation.turnId === turnId);
            const terminal = SessionTurnMutationV1Schema.parse(combined);
            if (terminal.action !== 'complete') throw new Error('Expected a complete turn mutation');
            for (const action of ['opened', 'merged'] as const) {
                expect.soft(matchesAutomationSessionLifecycleFilter(
                    { v: 1, all: [{ field: '/prAction', op: 'eq', value: action }] },
                    terminal.automationLifecycleFacts,
                ), `${turnId}: ${action}`).toBe(true);
            }
        }
    });

    const pullRequestA = 'https://github.com/team/repo/pull/41';
    const pullRequestB = 'https://github.com/team/repo/pull/42';
    const openA = { command: 'gh pr create --fill', stdout: pullRequestA };
    const editA = { command: `gh pr edit ${pullRequestA} --add-label ready` };
    const editB = { command: `gh pr edit ${pullRequestB} --add-label ready` };
    const mergeA = { command: `gh pr merge ${pullRequestA} --squash` };
    const openThenMerge = 'gh pr create --fill && gh pr merge 41 --squash';
    type PullRequestStep = {
        command: string;
        stdout?: string;
        stderr?: string;
        exitCode?: number;
        isError?: boolean;
    };

    it.each<{ scenario: string; steps: PullRequestStep[]; actions: string[] }>([
        { scenario: 'opening A then editing B', steps: [openA, editB], actions: ['opened', 'updated'] },
        { scenario: 'editing B then opening A', steps: [editB, openA], actions: ['opened', 'updated'] },
        { scenario: 'opening A then editing A', steps: [openA, editA], actions: ['opened'] },
        { scenario: 'editing A with a reported address then opening A', steps: [
            { command: 'gh pr edit 41 --add-label ready', stdout: pullRequestA }, openA,
        ], actions: ['opened'] },
        { scenario: 'opening A then editing an unknown PR', steps: [openA, { command: 'gh pr edit 41 --add-label ready' }], actions: ['opened', 'updated'] },
        { scenario: 'merging A then editing A', steps: [mergeA, editA], actions: ['merged'] },
        { scenario: 'merging A then editing B', steps: [mergeA, editB], actions: ['merged', 'updated'] },
        { scenario: 'opening and merging A and editing B', steps: [openA, mergeA, editB], actions: ['opened', 'merged', 'updated'] },
        { scenario: 'opening A before the merge fails', steps: [{
            command: openThenMerge, stdout: pullRequestA, stderr: 'Pull request is not mergeable', exitCode: 1, isError: true,
        }], actions: ['opened'] },
        { scenario: 'creating a PR that already exists', steps: [{
            command: openThenMerge, stdout: pullRequestA, stderr: 'a pull request for this branch already exists', exitCode: 1, isError: true,
        }], actions: [] },
        { scenario: 'a failed chain with no observed PR', steps: [{
            command: openThenMerge, stderr: 'Network error', exitCode: 1,
        }], actions: [] },
    ])('publishes the observed PR actions after $scenario', async ({ steps, actions }) => {
        const sessionId = 'pull-request-facts-session';
        const turnId = 'pull-request-facts-turn';
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({ session: {
            sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); },
        } });
        let at = 0;
        const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ sessionId, turnId, emittedAtMs: ++at, ...event }));
        try {
            observe({ kind: 'turn-start' });
            for (const [index, { command, stdout = '', stderr = '', exitCode = 0, isError }] of steps.entries()) {
                const toolCallId = `pr-step-${index}`;
                observe({ kind: 'tool-call', toolName: 'Bash', toolCallId, input: { command } });
                observe({ kind: 'tool-result', toolCallId, output: { stdout, stderr, exitCode }, isError });
            }
            observe({ kind: 'turn-complete' });
            await lifecycle.drainAcceptedLifecycle();
        } finally {
            lifecycle.dispose();
        }

        const terminal = mutations.find(mutation => mutation.action === 'complete');
        expect(terminal?.automationLifecycleFacts).toEqual(actions.length === 0 ? undefined : {
            prAction: actions.includes('merged') ? 'merged' : actions[0],
            ...(actions.length > 1 ? { prActions: actions } : {}),
        });
        for (const action of ['opened', 'merged', 'updated'] as const) {
            expect(matchesAutomationSessionLifecycleFilter(
                { v: 1, all: [{ field: '/prAction', op: 'eq', value: action }] },
                terminal?.automationLifecycleFacts,
            )).toBe(actions.includes(action));
        }
    });

    it.each([
        ['git push && gh pr create --fill && echo ok', 'done', 'opened'],
        ['gh pr create --fill 2>&1 | tail -5', 'https://github.com/team/repo/pull/42\nok', 'opened'],
        ['glab mr create --fill\nprintf done', { stdout: 'https://gitlab.example/team/repo/-/merge_requests/42' }, 'opened'],
        ['cd app && git push && gh pr create --fill 2>&1 | tail -5', 'https://github.com/team/repo/pull/42', 'opened'],
        ['gh pr create --fill 2>&1 | tail -5', 'a pull request for branch "x" into branch "main" already exists:\nhttps://github.com/team/repo/pull/42', undefined],
        ['gh pr create --fill; echo ok', 'done', undefined],
        ['false && gh pr create; gh pr view 42 --json url', '{"url":"https://github.com/team/repo/pull/42"}', undefined],
        ['gh pr create --fill 2>/dev/null; gh pr view 42 --json url --jq .url', 'https://github.com/team/repo/pull/42', undefined],
        ['false && gh pr create; echo https://github.com/team/repo/pull/42', 'https://github.com/team/repo/pull/42', undefined],
        ['gh pr create --body "After https://github.com/team/repo/pull/41" | tail -5', 'https://github.com/team/repo/pull/42', 'opened'],
        ['gh pr create --fill |& tail -5', 'https://github.com/team/repo/pull/42', 'opened'],
        ['gh pr create --fill | tail -5', 'https://github.com/team/repo/issues/42', undefined],
        ['gh pr merge 42; echo ok', 'https://github.com/team/repo/pull/42', undefined],
        ['gh pr edit 42 --add-label ready\necho ok', 'https://github.com/team/repo/pull/42', undefined],
        ['true || gh pr merge 42', 'done', undefined],
        ['false && gh pr merge 42 || true', 'done', undefined],
        ['if false; then gh pr merge 42; fi', 'done', undefined],
        ['case x in y) gh pr merge 42;; esac', 'done', undefined],
        ['for n in 42; do gh pr merge "$n"; done', 'done', undefined],
        ['function update { gh pr merge 42; }', 'done', undefined],
        ['(gh pr merge 42)', 'done', undefined],
        ['gh pr create --fill & echo ok', 'https://github.com/team/repo/pull/42', undefined],
        ['gh.exe pr merge 42', 'done', 'merged'],
        ['glab.exe mr merge 42', 'done', 'merged'],
        ['gh.exe pr merge 42 --auto', 'done', undefined],
        ['gh pr merge 42 --auto', 'done', undefined],
        ['echo done # && gh pr merge 42', 'done', undefined],
        ['git push && gh pr create | tail -5', 'remote: https://github.com/team/repo/pull/42', undefined],
        ['gh pr merge 42 --disable-auto', 'done', undefined],
        ['gh pr create --dry-run', 'done', undefined],
        ['false && gh pr create --fill; cat previous-pr-url.txt', 'https://github.com/team/repo/pull/42', undefined],
        ['gh pr create --fill; cat previous-pr-url.txt', 'https://github.com/team/repo/pull/42', undefined],
        ['gh help pr merge', 'Usage: gh pr merge [flags]', undefined],
        ['gh help pr create', 'Usage: gh pr create [flags]', undefined],
        ['gh pr merge --help', 'Usage: gh pr merge [flags]', undefined],
        ['gh pr edit 42 && gh pr merge -h', 'Usage: gh pr merge [flags]', 'updated'],
        ['gh pr create --fill && gh pr merge 42 --auto', 'done', 'opened'],
        ['gh pr edit 42 --add-label ready && gh pr merge 42 && echo ok', 'done', 'merged'],
        ['cd repo; gh -R team/repo pr merge 42', 'done', 'merged'],
    ] as const)('uses the shell outcome for a PR command %s', async (command, output, prAction) => {
        const sessionId = 'pull-request-session';
        const turnId = 'pull-request-turn';
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
        });
        let at = 0;
        const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ sessionId, turnId, emittedAtMs: ++at, ...event }));
        observe({ kind: 'turn-start' });
        observe({ kind: 'tool-call', toolName: 'Bash', toolCallId: 'pr-command', input: { command } });
        observe({ kind: 'tool-result', toolCallId: 'pr-command', output });
        observe({ kind: 'turn-complete' });
        await lifecycle.drainAcceptedLifecycle();
        lifecycle.dispose();

        const terminal = mutations.find(mutation => mutation.action === 'complete');
        expect(terminal).toBeDefined();
        expect(terminal?.automationLifecycleFacts?.prAction).toBe(prAction);
        expect(matchesAutomationSessionLifecycleFilter(
            { v: 1, all: [{ field: '/prAction', op: 'eq', value: 'merged' }] },
            terminal?.automationLifecycleFacts,
        )).toBe(prAction === 'merged');
    });

    it('reports failed tests from the last attributable outcome of each test command', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'tests-session', enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
        });
        let at = 0;
        const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ sessionId: 'tests-session', emittedAtMs: at += 1, ...event }));
        const turn = (turnId: string, ...runs: readonly (readonly [command: string, output: unknown, isError?: boolean])[]) => {
            observe({ kind: 'turn-start', turnId });
            for (const [index, [command, output, isError]] of runs.entries()) {
                const toolCallId = `${turnId}-${index}`;
                observe({ kind: 'tool-call', turnId, toolCallId, toolName: 'Bash', input: { command } });
                observe({ kind: 'tool-result', turnId, toolCallId, output, ...(isError ? { isError } : {}) });
            }
            observe({ kind: 'turn-complete', turnId });
        };
        turn('piped', ['cd app && pnpm --dir web exec vitest run a.test.ts 2>&1 | tail -5', ' Test Files  1 failed (1)\n      Tests  2 failed | 5 passed (7)']);
        turn('structured', ['go test ./...', { stdout: '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.1s', exitCode: 1 }, true]);
        turn('cut off', ['npm test 2>&1 | tail -20', { stdout: '✖ failing tests:\n\ntest at sum.test.mjs:2:1\n✖ adds (3.05ms)\n  AssertionError [ERR_ASSERTION]: 2 !== 4', stderr: '' }]);
        turn('repaired', ['npm test', 'Tests:       1 failed, 5 passed, 6 total', true], ['npm test', 'Tests:       6 passed, 6 total']);
        turn('passed', ['python -m pytest -q', '12 passed, 0 failed in 0.10s']);
        turn('passing-failure-count', ['pytest -s', { stdout: '1 failed\n1 passed in 0.01s', exitCode: 0 }]);
        turn('failed test chain', ['npm test && pnpm test', {
            stdout: 'Tests:       1 failed, 5 passed, 6 total', exitCode: 1,
        }, true]);
        turn('passing-diagnostic', ['pytest -s', 'FAIL: expected diagnostic\n1 passed in 0.01s']);
        turn('printed text', ['false && pytest; echo "1 failed"', '1 failed']);
        turn('printed text, structured', ['false && pytest; echo "1 failed"', { stdout: '1 failed\n', exitCode: 0 }]);
        turn('old summary', ['false && pnpm test; cat previous.txt', '1 failed']);
        turn('unattributed summary', ['pnpm test; cat previous.txt', '1 failed']);
        turn('failure before skipped rerun', ['pytest', '1 failed', true], ['false && pnpm test; echo done', 'done']);
        turn('failure before a commented rerun', ['pytest', '1 failed', true], ['echo done # && pnpm test', 'done']);
        turn('build diagnostic', ['pnpm build && pnpm test; echo done', '1 failed\ndone']);
        turn('failure before a chain succeeds', ['pytest', '1 failed', true], ['cd app && pnpm test', '']);
        turn('failure before an echoed status', ['pytest', '1 failed', true], ['pnpm test; echo done', 'done']);
        turn('failure before a different test passes', ['pytest', '1 failed', true], ['pnpm test; echo done', 'Tests  6 passed (6)\ndone']);
        turn('first runner failure', ['pnpm test; echo done', 'Tests  1 failed | 5 passed (6)\ndone']);
        turn('skipped branch', ['true || pnpm test; cat previous.log', '1 failed']);
        turn('skipped rerun', ['pytest', '1 failed'], ['true || pnpm test', '']);
        turn('built first', ['pnpm build && pnpm test; echo "tests failed"', 'Tests  2 failed | 5 passed (7)\ntests failed']);
        turn('runner help', ['pytest --help | tail -5', 'For example:\n1 failed']);
        turn('script help', ['npm test --help', 'For example:\n1 failed']);
        turn('failure before help', ['pytest', '1 failed'], ['pytest --help', 'Usage: pytest [options]']);
        const runningCommands = [
            'pytest -q',
            'python -m pytest -q',
            'python -I -m pytest',
            'python3 -X dev -m pytest',
            'time -p pytest',
            'TIMEFORMAT=short time pytest',
            'timeout -s TERM 20s pytest',
            'env -u PYTEST_ADDOPTS pytest',
            'env NODE_ENV=test npx jest',
            'env -u CI FOO_BAR=1 pytest',
            './node_modules/.bin/vitest run sample.test.ts',
            'pnpm --dir web exec vitest run sample.test.ts',
            'npm exec --package vitest -- vitest run',
            'npx --yes jest',
            'bunx vitest run',
            'yarn jest',
            'bun test',
            'uv run --with pytest pytest -q',
            'uv run --env-file .env pytest',
            'npm --cache .npm-cache test',
            'pnpm dlx vitest run',
            'yarn dlx --package vitest vitest run',
            'yarn workspaces foreach --all run test',
            'bun x vitest run',
            'npm exec -- cross-env NODE_ENV=test vitest run',
            'poetry run pytest',
            'bundle exec rspec',
            'playwright test',
            'node --require ./test-setup.cjs --test sample.test.cjs',
            'npm run test:unit',
            'go test ./...',
            'cargo test --workspace',
            './gradlew -q test',
            'mvn clean test',
            'make build test',
        ];
        for (const command of runningCommands) {
            turn(`fails: ${command}`, [command, '1 failed', true]);
            turn(`passes: ${command}`, [command, '1 failed', true], [command, '1 passed']);
        }

        const discovery = [
            ['pytest --fixtures', 'cache -- .../_pytest/cacheprovider.py:558'],
            ['pnpm exec playwright test --list', 'Listing tests:\n  sample.spec.ts:1:1 \u203a sample\nTotal: 1 test in 1 file'],
            ['pnpm exec jest --listTests', '/src/sample.test.js'],
            ['pytest --collect-only', '1 test collected in 0.01s'],
            ['pnpm exec vitest list', 'sample.test.ts > sample'],
        ] as const;
        for (const [command, stdout] of discovery) {
            turn(`failure before ${command}`, ['pytest -q', '1 failed', true], [command, { stdout, exitCode: 0 }]);
            turn(command, [command, { stdout, exitCode: 0 }]);
        }
        const nonRunningCommands = [
            'node scripts/build.mjs --test',
            'go run ./cmd/report test',
            'cargo build --profile test',
            'pytest --version',
            'pnpm add test',
            'pnpm install test',
            'pnpm run build --mode test',
            'npm run build -- test',
            'npm run build -- pytest',
            'uv pip install pytest',
            'node --version --test',
        ];
        for (const command of nonRunningCommands) {
            turn(`failure before ${command}`, ['pytest -q', '1 failed', true], [command, 'done']);
            turn(command, [command, '1 failed']);
        }
        const runnerFailures = [
            ['npx mocha', '  5 passing (12ms)\n  1 failing'],
            ['bundle exec rspec', '5 examples, 1 failure'],
            ['cargo test', 'test result: FAILED. 3 passed; 1 failed; 0 ignored; finished in 0.01s'],
            ['mvn test', 'Tests run: 5, Failures: 1, Errors: 0, Skipped: 0'],
            ['dotnet test', 'Failed!  - Failed:     1, Passed:     4, Skipped:     0, Total:     5'],
        ] as const;
        for (const [command, printed] of runnerFailures) {
            turn(`reported by ${command}`, [command, { stdout: printed, exitCode: 1 }]);
            turn(`reported without a status by ${command}`, [command, printed]);
        }
        turn('summary without a status', ['npm test', 'Tests:       1 failed, 5 passed, 6 total']);
        turn('structured pass without a status', ['pytest -s', { stdout: '1 failed\n1 passed in 0.01s' }]);
        turn('many lines', ['npm test', `${'\n'.repeat(100_000)}6 passed`]);
        turn('denied', ['npm run test:unit', 'The user refused this command', true]);
        turn('refused rerun', ['npm test', '1 failed', true], ['npm test', 'The user refused this command', true]);
        turn('read', ['cat vitest.log', '2 failed | 5 passed'], ['npm install vitest', '1 failed']);
        await lifecycle.drainAcceptedLifecycle();
        lifecycle.dispose();

        const terminal = mutations.filter(mutation => mutation.action === 'complete');
        for (const command of [...discovery.map(([command]) => command), ...nonRunningCommands]) {
            expect.soft(terminal.find(mutation => mutation.turnId === command)?.automationLifecycleFacts?.testsFailed).toBeUndefined();
        }
        for (const command of runningCommands) {
            expect.soft(terminal.find(mutation => mutation.turnId === `fails: ${command}`)?.automationLifecycleFacts?.testsFailed,
                command).toBe(true);
            expect.soft(terminal.find(mutation => mutation.turnId === `passes: ${command}`)?.automationLifecycleFacts?.testsFailed,
                command).toBeUndefined();
        }
        const expected = ['piped', 'structured', 'cut off', 'failed test chain', 'failure before skipped rerun', 'failure before a commented rerun', 'failure before a chain succeeds', 'failure before an echoed status', 'failure before a different test passes', 'first runner failure', 'skipped rerun', 'built first', 'failure before help', ...runningCommands.map(command => `fails: ${command}`), ...[...discovery.map(([command]) => command), ...nonRunningCommands].map(command => `failure before ${command}`),
            ...runnerFailures.flatMap(([command]) => [`reported by ${command}`, `reported without a status by ${command}`]),
            'summary without a status', 'refused rerun'];
        expect.soft(terminal.filter(mutation => mutation.automationLifecycleFacts?.testsFailed).map(mutation => mutation.turnId))
            .toEqual(expected);
        expect(terminal.filter(mutation => matchesAutomationSessionLifecycleFilter(
            { v: 1, all: [{ field: '/testsFailed', op: 'eq', value: true }] },
            mutation.automationLifecycleFacts,
        )).map(mutation => mutation.turnId)).toEqual(expected);
    });

    it.each([
        { retryDirectory: '/folder-a', joined: false, suffix: '', failed: false },
        { retryDirectory: '/folder-b', joined: false, suffix: '', failed: true },
        { retryDirectory: '/folder-a', joined: true, suffix: '', failed: false },
        { retryDirectory: '/folder-a', joined: true, suffix: '; git status', failed: false },
        { retryDirectory: '/folder-b', joined: true, suffix: '; git status', failed: true },
    ])('matches a Tests fail trigger after a Codex retry ($retryDirectory, joined=$joined, suffix=$suffix)', async ({ retryDirectory, joined, suffix, failed }) => {
        const sessionId = 'tests-session';
        const turnId = 'test-turn';
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
        });
        let at = 0;
        const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ sessionId, turnId, emittedAtMs: ++at, ...event }));
        observe({ kind: 'turn-start' });
        for (const [id, cwd, exitCode, aggregatedOutput] of [
            ['first', '/folder-a', 1, joined ? 'Tests  1 failed (1)\nTests  1 passed (1)' : 'Tests  1 failed (1)'],
            ['retry', retryDirectory, 0, 'Tests  1 passed (1)'],
        ] as const) {
            for (const event of projectCodexAppServerToolEventsFromNotification({
                method: 'item/completed',
                notificationParams: { item: { id, type: 'commandExecution',
                    command: joined && id === 'first' ? 'vitest run example.test.ts; vitest run other.test.ts' + suffix : 'vitest run example.test.ts',
                    cwd, exitCode, aggregatedOutput } },
            })) {
                if (event.type === 'tool-call') {
                    observe({ kind: event.type, toolCallId: event.callId, toolName: event.name, input: event.input });
                } else if (event.type === 'tool-result') {
                    observe({ kind: event.type, toolCallId: event.callId, output: event.output, isError: event.isError });
                }
            }
        }
        observe({ kind: 'turn-complete' });
        await lifecycle.drainAcceptedLifecycle();
        lifecycle.dispose();

        const terminal = mutations.find(mutation => mutation.action === 'complete');
        expect(terminal).toBeDefined();
        expect(matchesAutomationSessionLifecycleFilter(
            { v: 1, all: [{ field: '/testsFailed', op: 'eq', value: true }] },
            terminal?.automationLifecycleFacts,
        )).toBe(failed);
    });

    it.each([
        { name: 'ordered joined tests: first conditional runner fails', calls: [
            ['vitest run a.test.ts && vitest run b.test.ts', 'Tests  1 failed (1)', 1],
        ], failed: true },
        { name: 'ordered joined tests: second conditional runner fails', calls: [
            ['vitest run a.test.ts && vitest run b.test.ts', 'Tests  1 passed (1)\nTests  1 failed (1)', 1],
        ], failed: true },
        { name: 'conditional follow-ups: a failed runner prevents build and push', calls: [
            ['vitest run a.test.ts && pnpm run build && git push', 'Tests  1 failed (1)', 1],
        ], failed: true },
        { name: 'conditional follow-ups: both tests pass on retry before type check fails', calls: [
            ['vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck', 'Tests  1 passed (1)\nTests  1 failed (1)', 1],
            ['vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck', 'Tests  1 passed (1)\nTests  1 passed (1)\nerror TS2304: Cannot find name', 1],
        ], failed: false },
        { name: 'conditional follow-ups: a type check fails after both tests pass', calls: [
            ['vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck', 'Tests  1 passed (1)\nTests  1 passed (1)\nerror TS2304: Cannot find name', 1],
        ], failed: false },
        { name: 'conditional follow-ups: a complete successful retry clears the first failure', calls: [
            ['vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck', 'Tests  1 failed (1)', 1],
            ['vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck', 'Tests  1 passed (1)\nTests  1 passed (1)', 0],
        ], failed: false },
        { name: 'ordered joined tests: all conditional runners pass on retry', calls: [
            ['vitest run a.test.ts', 'Tests  1 failed (1)', 1],
            ['vitest run b.test.ts', 'Tests  1 failed (1)', 1],
            ['vitest run a.test.ts && vitest run b.test.ts', 'Tests  1 passed (1)\nTests  1 passed (1)', 0],
        ], failed: false },
        { name: 'ordered joined tests: first launcher directory fails', calls: [
            ['pnpm --dir x exec vitest run a.test.ts && pnpm --dir y exec vitest run b.test.ts', 'Tests  1 failed (1)', 1],
        ], failed: true },
        { name: 'ordered joined tests: first runner fails after changing directory', calls: [
            ['cd x && vitest run a.test.ts && vitest run b.test.ts', 'Tests  1 failed (1)', 1],
        ], failed: true },
        { name: 'ordered joined tests: second sequential runner fails', calls: [
            ['vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 passed (1)\nTests  1 failed (1)', 1],
        ], failed: true },
        { name: 'ordered joined tests: runner order lets a later standalone retry clear the second conditional failure', calls: [
            ['vitest run a.test.ts', 'Tests  1 failed (1)', 1],
            ['vitest run a.test.ts && vitest run b.test.ts', 'Tests  1 passed (1)\nTests  1 failed (1)', 1],
            ['vitest run b.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'ordered joined tests: a standalone retry clears the first runner in its launcher directory', calls: [
            ['pnpm --dir x exec vitest run a.test.ts && pnpm --dir y exec vitest run b.test.ts', 'Tests  1 failed (1)', 1],
            ['pnpm --dir x exec vitest run a.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'ordered joined tests: the first sequential failure survives the second runner passing', calls: [
            ['vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 failed (1)\nTests  1 passed (1)', 0],
            ['vitest run b.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'ordered joined tests: a standalone retry clears the first sequential failure in the same directory', calls: [
            ['cd x && vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 failed (1)\nTests  1 passed (1)', 0],
            ['cd x && vitest run a.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'ordered joined tests: a standalone retry in a different directory leaves the sequential failure', calls: [
            ['cd x && vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 failed (1)\nTests  1 passed (1)', 0],
            ['cd y && vitest run a.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'ordered joined tests: a partial report proves a failure that a standalone retry cannot clear', calls: [
            ['vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 failed (1)', 0],
            ['vitest run a.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'ordered joined tests: a complete passing retry clears the unattributed failure', calls: [
            ['vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 failed (1)', 0],
            ['vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 passed (1)\nTests  1 passed (1)', 0],
        ], failed: false },
        { name: 'joined tests: conditional commit retains a failure', calls: [
            ['pnpm test && git commit -m work', 'Tests  1 failed | 2 passed (3)', 1],
        ], failed: true },
        { name: 'joined tests: sequential commit retains a failure despite exit zero', calls: [
            ['pnpm test; git commit -m work', 'Tests  1 failed | 2 passed (3)\n[main abc1234] work', 0],
        ], failed: true },
        { name: 'joined tests: passing conditional retry clears a failure', calls: [
            ['pnpm test', 'Tests  1 failed | 2 passed (3)', 1],
            ['pnpm test && git commit -m work', 'Tests  3 passed (3)\n[main abc1234] work', 0],
        ], failed: false },
        { name: 'joined tests: passing sequential retry clears a failure', calls: [
            ['pnpm test', 'Tests  1 failed | 2 passed (3)', 1],
            ['pnpm test; git commit -m work', 'Tests  3 passed (3)\n[main abc1234] work', 0],
        ], failed: false },
        { name: 'joined tests: standalone retries clear a failing chain', calls: [
            ['vitest run a.test.ts && pytest b_test.py', 'Tests  1 passed (1)\n1 failed in 0.02s', 1],
            ['vitest run a.test.ts', 'Tests  1 passed (1)', 0],
            ['pytest b_test.py', '1 passed in 0.02s', 0],
        ], failed: false },
        { name: 'joined tests: standalone failure selects the trigger', calls: [
            ['pnpm test', 'Tests  1 failed | 2 passed (3)', 1],
        ], failed: true },
        { name: 'joined tests: standalone passing retry clears the trigger', calls: [
            ['pnpm test', 'Tests  1 failed | 2 passed (3)', 1],
            ['pnpm test', 'Tests  3 passed (3)', 0],
        ], failed: false },
        { name: 'joined tests: sequential git status leaves an attributable failure', calls: [
            ['pnpm test; git status', 'Tests  1 failed | 2 passed (3)\nOn branch main', 0],
        ], failed: true },
        { name: 'joined tests: conditional git status leaves an attributable failure', calls: [
            ['pnpm test && git status', 'Tests  1 failed | 2 passed (3)', 1],
        ], failed: true },
        ...[
            'tsc --noEmit', 'git push', 'gh pr create --fill',
            'pnpm exec tsc --noEmit', 'npx tsc --noEmit', 'pnpm.cmd exec tsc.cmd --noEmit',
            'git diff --check', 'git commit -m probe && git push',
        ].map(followUp => ({
            name: `joined tests: a failed runner prevents ${followUp}`,
            calls: [[`vitest run example.test.ts && ${followUp}`, 'Tests  1 failed (1)', 1]] as const,
            failed: true,
        })),
        { name: 'joined tests: a failing launched type check after passing tests is neutral', calls: [
            ['vitest run example.test.ts && pnpm exec tsc --noEmit', 'Tests  1 passed (1)\nexample.ts:1: error TS2322', 1],
        ], failed: false },
        { name: 'joined tests: a launched type check adds no failure without a test summary', calls: [
            ['vitest run example.test.ts && pnpm exec tsc --noEmit', 'command exited', 1],
        ], failed: false },
        { name: 'joined tests: an arbitrary command after passing tests can replay a failure', calls: [
            ['vitest run example.test.ts && printf "Tests  1 failed (1)\\n" && false', 'Tests  1 passed (1)\nTests  1 failed (1)', 1],
        ], failed: false },
        { name: 'joined tests: replayed failure is neutral', calls: [
            ['pnpm test; cat previous.log', 'Tests  1 failed | 2 passed (3)', 0],
        ], failed: false },
        { name: 'joined tests: replayed success is neutral', calls: [
            ['pnpm test', 'Tests  1 failed | 2 passed (3)', 1],
            ['pnpm test; cat previous.log', 'Tests  3 passed (3)', 0],
        ], failed: true },
        { name: 'joined tests: one of two distinct failures is still outstanding after a retry', calls: [
            ['vitest run a.test.ts; pytest b_test.py', 'Tests  1 failed (1)\n1 failed in 0.02s', 1],
            ['pytest b_test.py', '1 passed in 0.02s', 0],
        ], failed: true },
        { name: 'joined tests: independent passing retries clear both distinct failures', calls: [
            ['vitest run a.test.ts; pytest b_test.py', 'Tests  1 failed (1)\n1 failed in 0.02s', 1],
            ['pytest b_test.py', '1 passed in 0.02s', 0],
            ['vitest run a.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'joined tests: same-format output does not clear a prior failure', calls: [
            ['vitest run a.test.ts', 'Tests  1 failed (1)', 1],
            ['vitest run a.test.ts; vitest run b.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'a Windows test executable', calls: [
            ['pytest.exe', '1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'a Windows Python launcher', calls: [
            ['python.exe -m pytest', '1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'a Windows relative test executable path', calls: [
            [String.raw`.\.venv\Scripts\pytest.exe`, '1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'a quoted Windows Python executable path', calls: [
            [String.raw`"C:\Program Files\Python\python.exe" -m pytest`, '1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'a Windows package manager shim', calls: [
            ['pnpm.cmd exec vitest.cmd', 'Tests  1 failed | 2 passed (3)', 1],
        ], failed: true },
        { name: 'Windows test help', calls: [
            ['pytest.exe --help', '1 failed in 0.02s', 1],
        ], failed: false },
        { name: 'Windows test collection', calls: [
            ['pytest.exe --collect-only', '1 test collected in 0.02s', 0],
        ], failed: false },
        { name: 'a similarly named Windows executable', calls: [
            [String.raw`.\tools\not-pytest.exe`, '1 failed in 0.02s', 1],
        ], failed: false },
        { name: 'Go listing', calls: [
            ['go test ./...', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.1s', 1],
            ['go test -list .', 'TestSum\nok  example.com/sum  0.003s', 0],
        ], failed: true },
        { name: 'Cargo compile only', calls: [
            ['cargo test', 'test result: FAILED. 0 passed; 1 failed; 0 ignored', 101],
            ['cargo test --no-run', 'Finished test profile [unoptimized + debuginfo] target(s) in 0.01s', 0],
        ], failed: true },
        { name: 'pytest setup only', calls: [
            ['pytest -q', '1 failed, 2 passed in 0.10s', 1],
            ['pytest --setup-only', 'SETUP S tmp_path_factory\nTEARDOWN S tmp_path_factory\nno tests ran in 0.01s', 0],
        ], failed: true },
        { name: 'pytest version query', calls: [
            ['pytest -q', '1 failed, 2 passed in 0.10s', 1],
            ['pytest --version', 'pytest 8.3.4', 0],
        ], failed: true },
        { name: 'Node selects no tests', calls: [
            ['node --test sample.test.cjs', '# tests 1\n# pass 0\n# fail 1', 1],
            ['node --test --test-name-pattern=missing sample.test.cjs', '# tests 0\n# pass 0\n# fail 0', 0],
        ], failed: true },
        { name: 'failed tests then a successful build', calls: [
            ['pnpm test; pnpm build', 'Tests  1 failed | 2 passed (3)\nbuild complete', 0],
        ], failed: true },
        { name: 'failed tests then a build without a test summary', calls: [
            ['pnpm test; pnpm build', 'build complete', 0],
        ], failed: false },
        { name: 'a replayed summary before a failed prerequisite', calls: [
            ['cat old.log; pnpm build && node --test', '# pass 2\n# fail 1\nbuild failed', 1],
        ], failed: false },
        { name: 'a replayed summary in a failed prerequisite chain', calls: [
            ['cat old.log && pnpm build && node --test', '# pass 2\n# fail 1\nbuild failed', 1],
        ], failed: false },
        { name: 'Go tests fail before a conditional git status', calls: [
            ['go test ./... && git status', '--- FAIL: TestSum (0.00s)\n    sum_test.go:3: wrong sum\nFAIL\nFAIL\texample.com/sum\t0.071s\nFAIL', 1],
        ], failed: true },
        { name: 'Cargo tests fail before a conditional git status', calls: [
            ['cargo test --offline && git status', 'running 1 test\ntest sum ... FAILED\n\ntest result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n\nerror: test failed, to rerun pass `--lib`', 101],
        ], failed: true },
        { name: 'a Cargo suite fails before another suite passes', calls: [
            ['cargo test --offline --no-fail-fast && git status', 'running 1 test\ntest result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\nerror: test failed, to rerun pass `--lib`\nrunning 1 test\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\nrunning 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\nerror: 1 target failed:', 101],
        ], failed: true },
        { name: 'a verbose Go rerun passes before git status fails', calls: [
            ['go test ./...', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.071s', 1],
            ['go test -v ./... && git status', '=== RUN   TestSum\n--- PASS: TestSum (0.00s)\nPASS\nok  \texample.com/sum\t0.022s\nfatal: not a git repository (or any of the parent directories): .git', 128],
        ], failed: false },
        { name: 'a verbose Go rerun of the same suite', calls: [
            ['go test ./...', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.1s', 1],
            ['go test -v ./...', '=== RUN   TestSum\n--- PASS: TestSum (0.00s)\nPASS\nok  \texample.com/sum\t0.003s', undefined],
        ], failed: false },
        { name: 'a verbose Go rerun that still fails in another package', calls: [
            ['go test ./...', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.1s', 1],
            ['go test -v ./...', '=== RUN   TestSum\n--- PASS: TestSum (0.00s)\nPASS\nok  \texample.com/sum\t0.003s\nFAIL\texample.com/sum/other\t0.1s', 1],
        ], failed: true },
        { name: 'an install and a type check then failed tests', calls: [
            ['pnpm install && pnpm typecheck && pnpm test', 'Tests  1 failed | 2 passed (3)', 1],
        ], failed: true },
        { name: 'sequential directory setup then failed tests', calls: [
            ['cd tests; pytest', '1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'newline setup then failed tests', calls: [
            ['pnpm lint\npytest', 'lint complete\n1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'sequential final test fails after the same test passes', calls: [
            ['pytest; pytest', '1 passed in 0.02s\n1 failed in 0.02s', 1],
        ], failed: true },
        { name: 'sequential final test passes after the same test fails', calls: [
            ['pytest', '1 failed in 0.02s', 1],
            ['pytest; pytest', '1 failed in 0.02s\n1 passed in 0.02s', 0],
        ], failed: false },
        { name: 'sequential setup then a successful retry', calls: [
            ['pytest -q', '1 failed in 0.02s', 1],
            ['pnpm lint; pytest -q', 'lint complete\n1 passed in 0.02s', 0],
        ], failed: false },
        { name: 'sequential setup followed by a skipped retry', calls: [
            ['pytest -q', '1 failed in 0.02s', 1],
            ['echo ready; pnpm lint && pytest -q', 'ready\nlint failed', 1],
        ], failed: true },
        { name: 'lint then failed tests', calls: [
            ['pnpm lint && pnpm test', 'Tests: 1 failed, 2 passed, 3 total', 1],
        ], failed: true },
        { name: 'failed lint prevents tests from running', calls: [
            ['pnpm lint && pnpm test', '1 error and 2 warnings', 1],
        ], failed: false },
        { name: 'a different passing test after a failure', calls: [
            ['pytest a_test.py', '1 failed in 0.10s', 1],
            ['pytest b_test.py', '1 passed in 0.10s', 0],
        ], failed: true },
        { name: 'a passing prefix of a failed test command', calls: [
            ['pytest a_test.py b_test.py', '1 failed, 1 passed in 0.10s', 1],
            ['pytest a_test.py', '1 passed in 0.10s', 0],
        ], failed: true },
        { name: 'one of two failing test commands passes on retry', calls: [
            ['pytest a_test.py', '1 failed in 0.10s', 1],
            ['pytest b_test.py', '1 failed in 0.10s', 1],
            ['pytest b_test.py', '1 passed in 0.10s', 0],
        ], failed: true },
        { name: 'both failing test commands pass on retry', calls: [
            ['pytest a_test.py', '1 failed in 0.10s', 1],
            ['pytest b_test.py', '1 failed in 0.10s', 1],
            ['pytest b_test.py', '1 passed in 0.10s', 0],
            ['pytest a_test.py', '1 passed in 0.10s', 0],
        ], failed: false },
        { name: 'default Vitest does not clear a different config even with a file selector', calls: [
            ['vitest run a.test.ts --config vitest.integration.config.ts', 'Tests  1 failed (1)', 1],
            ['vitest run', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'default Vitest does not clear a different root', calls: [
            ['vitest run --root apps/ui', 'Tests  1 failed (1)', 1],
            ['vitest run', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'Vitest clears a failure on an identical configured rerun', calls: [
            ['vitest run --config vitest.integration.config.ts', 'Tests  1 failed (1)', 1],
            ['vitest run --config vitest.integration.config.ts', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'a broader Vitest run passes after two files failed', calls: [
            ['vitest run a.test.ts', 'Tests  1 failed (1)', 1],
            ['vitest run b.test.ts', 'Tests  1 failed (1)', 1],
            ['vitest run', 'Tests  2 passed (2)', 0],
        ], failed: false },
        { name: 'a narrower Vitest run passes after the full run failed', calls: [
            ['vitest run', 'Tests  1 failed | 1 passed (2)', 1],
            ['vitest run a.test.ts', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'a broader Vitest run passes in the same directory', calls: [
            ['cd app && vitest run a.test.ts', 'Tests  1 failed (1)', 1],
            ['cd app && vitest run', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'a broader Vitest run passes in a different directory', calls: [
            ['cd app && vitest run a.test.ts', 'Tests  1 failed (1)', 1],
            ['cd tools && vitest run', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'a broader Vitest run passes after a chained run in another directory failed', calls: [
            ['pytest b_test.py && cd app && vitest run a.test.ts', '1 passed in 0.02s\nTests  1 failed (1)', 1],
            ['vitest run', 'Tests  1 passed (1)', 0],
        ], failed: true },
        { name: 'bare pytest passes after an outside file failed in the same folder', calls: [
            ['cd app && pytest ../other/test_other.py', '1 failed in 0.10s', 1],
            ['cd app && pytest', '1 passed in 0.10s', 0],
        ], failed: true },
        { name: 'bare pytest passes after a contained file failed in the same folder', calls: [
            ['cd app && pytest tests/test_local.py', '1 failed in 0.10s', 1],
            ['cd app && pytest', '1 passed in 0.10s', 0],
        ], failed: false },
        { name: 'bare pytest passes after a quoted outside file failed', calls: [
            ['cd app && pytest "../other/test file.py"', '1 failed in 0.10s', 1],
            ['cd app && pytest', '1 passed in 0.10s', 0],
        ], failed: true },
        { name: 'bare pytest passes after a quoted contained file failed', calls: [
            ['cd app && pytest "tests/test file.py"', '1 failed in 0.10s', 1],
            ['cd app && pytest', '1 passed in 0.10s', 0],
        ], failed: false },
        { name: 'pnpm test passes after pnpm test a failed', calls: [
            ['pnpm test a', 'Tests  1 failed (1)', 1],
            ['pnpm test', 'Tests  1 passed (1)', 0],
        ], failed: false },
        { name: 'go test ./... passes after go test ./pkg failed', calls: [
            ['go test ./pkg', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/pkg\t0.1s', 1],
            ['go test ./...', 'ok  example.com/pkg  0.003s', undefined],
        ], failed: false },
        { name: 'successful rerun with a summary', calls: [
            ['pytest -q', '1 failed, 2 passed in 0.10s', 1],
            ['pytest -q', '3 passed in 0.10s', 0],
        ], failed: false },
        { name: 'successful rerun without a recognized summary', calls: [
            ['go test ./...', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.1s', 1],
            ['go test ./...', 'ok  example.com/sum  0.003s', 0],
        ], failed: false },
        { name: 'successful rerun from an Agent that marks only errors', calls: [
            ['go test ./...', '--- FAIL: TestSum (0.00s)\nFAIL\texample.com/sum\t0.1s', 1],
            ['go test ./...', 'ok  example.com/sum  0.003s', undefined],
        ], failed: false },
    ] as const)('matches a Tests fail trigger after $name', async ({ calls, failed }) => {
        const sessionId = 'tests-session';
        const turnId = 'test-turn';
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
        });
        let at = 0;
        const observe = (event: Record<string, unknown>) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ sessionId, turnId, emittedAtMs: ++at, ...event }));
        observe({ kind: 'turn-start' });
        for (const [index, [command, stdout, exitCode]] of calls.entries()) {
            const toolCallId = `test-${index}`;
            observe({ kind: 'tool-call', toolName: 'Bash', toolCallId, input: { command } });
            observe({ kind: 'tool-result', toolCallId, output: exitCode === undefined ? stdout : { stdout, exitCode }, isError: (exitCode ?? 0) !== 0 });
        }
        observe({ kind: 'turn-complete' });
        await lifecycle.drainAcceptedLifecycle();
        lifecycle.dispose();

        const terminal = mutations.find(mutation => mutation.action === 'complete');
        expect(terminal).toBeDefined();
        expect.soft(terminal?.automationLifecycleFacts?.testsFailed).toBe(failed ? true : undefined);
        expect(matchesAutomationSessionLifecycleFilter(
            { v: 1, all: [{ field: '/testsFailed', op: 'eq', value: true }] },
            terminal?.automationLifecycleFacts,
        )).toBe(failed);
    });

    it.each([
        { length: 'short', optionCount: 36 },
        { length: 'long', optionCount: 50_000 },
    ])('classifies a $length Node command with repeated options in under a second', async ({ optionCount }) => {
        const sessionId = 'node-options-session';
        const turnId = 'node-options-turn';
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
        });
        let at = 0;
        const observe = (event: Readonly<Record<string, unknown>>) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ sessionId, turnId, emittedAtMs: ++at, ...event }));
        try {
            observe({ kind: 'turn-start' });
            const command = `node ${'--require '.repeat(optionCount)}entry.js --test-only`;
            const startedAt = performance.now();
            observe({ kind: 'tool-call', toolName: 'Bash', toolCallId: 'node-command', input: { command } });
            expect(performance.now() - startedAt).toBeLessThan(1_000);
            observe({ kind: 'tool-result', toolCallId: 'node-command', output: '1 failed', isError: true });
            observe({ kind: 'turn-complete' });
            await lifecycle.drainAcceptedLifecycle();
            expect(mutations.find(mutation => mutation.action === 'complete')?.automationLifecycleFacts?.testsFailed).toBeUndefined();
        } finally {
            lifecycle.dispose();
        }
    });

    it('leaves a quiet native turn active without scheduling silence diagnostics', async () => {
        vi.useFakeTimers();
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'quiet-session', enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
        });
        try {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
                kind: 'turn-start', sessionId: 'quiet-session', turnId: 'quiet-turn', emittedAtMs: 1,
            }));
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(15 * 60_000);
            expect(lifecycle.hasActiveTurn()).toBe(true);
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
                kind: 'turn-complete', sessionId: 'quiet-session', turnId: 'quiet-turn', emittedAtMs: 15 * 60_000,
            }));
            await lifecycle.drainAcceptedLifecycle();
            expect(lifecycle.hasActiveTurn()).toBe(false);
            expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'complete']);
        } finally { lifecycle.dispose(); vi.useRealTimers(); }
    });

    it('projects exact-turn retries, clears on real progress and Stop, and suppresses unchanged facts', async () => {
        const progress: unknown[] = [];
        const mutations: SessionTurnMutationV1[] = [];
        const options = {
            session: { sessionId: 'retry-session', enqueueSessionTurnMutation: (mutation: SessionTurnMutationV1) => { mutations.push(mutation); } },
            onTurnProgressChanged: (input: unknown) => { progress.push(input); },
        };
        const lifecycle = createSessionTurnLifecycle(options);
        const send = (input: Readonly<Record<string, unknown>>) => lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            sessionId: 'retry-session', turnId: 'retry-turn', emittedAtMs: 100, ...input,
        }));
        send({ kind: 'turn-start' });
        const retry = { attempt: 1, reason: 'connection_failed' };
        send({ kind: 'turn-progress', retry });
        send({ kind: 'turn-progress', retry });
        send({ kind: 'turn-progress', retry: { ...retry, attempt: 2 }, emittedAtMs: 101 });
        send({ kind: 'turn-progress', turnId: 'foreign-turn' });
        send({ kind: 'turn-progress', sessionId: 'foreign-session' });
        send({ kind: 'turn-agent-id-observed', agentTurnId: 'next-native-attempt' });
        expect(progress).toEqual([
            { progress: null, observedAt: 100 },
            { progress: { turnId: 'retry-turn', phase: 'retrying', ...retry }, observedAt: 100 },
            { progress: { turnId: 'retry-turn', phase: 'retrying', ...retry, attempt: 2 }, observedAt: 101 },
        ]);
        send({ kind: 'turn-progress', emittedAtMs: 102 });
        for (let i = 0; i < 100; i++) send({ kind: 'turn-progress', emittedAtMs: 103 + i });
        expect(progress).toHaveLength(4);
        expect(progress[3]).toEqual({ progress: null, observedAt: 102 });
        send({ kind: 'turn-progress', retry, emittedAtMs: 203 });
        send({ kind: 'turn-cancelled', cause: 'user', emittedAtMs: 204 });
        send({ kind: 'turn-cancelled', cause: 'user', emittedAtMs: 205 });
        send({ kind: 'turn-progress', retry, emittedAtMs: 206 });
        expect(lifecycle.hasActiveTurn()).toBe(false);
        expect(progress.slice(-2)).toEqual([
            { progress: { turnId: 'retry-turn', phase: 'retrying', ...retry }, observedAt: 203 },
            { progress: null, observedAt: 204 },
        ]);
        await lifecycle.drainAcceptedLifecycle();
        expect(mutations.filter(mutation => mutation.action === 'cancel')).toHaveLength(1);
        expect(mutations.filter(mutation => mutation.action === 'touch_active')).toHaveLength(0);
    });

    it('retains a native carrier close through the failed turn without inventing a Team denial', async () => {
        const { createSessionBrokerApplicationEvidence } = await import('@/providers/broker/sessionBrokerApplicationEvidence');
        const evidence = createSessionBrokerApplicationEvidence({ sessionId: 'carrier-session', pid: process.pid,
            readActiveTurnId: () => 'carrier-turn', isCurrent: () => true });
        let nativeReads = 0;
        const carrierFailure = { closingSide: 'initiator', closingStage: 'local_http_head' } as const;
        evidence.observeCarrierFailure(async () => { nativeReads++; return carrierFailure; });
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'carrier-session',
            enqueueSessionTurnMutation: async mutation => { mutations.push(SessionTurnMutationV1Schema.parse(mutation)); } },
            readTeamCredentialFailureEvidence: turnId => evidence.readFailureEvidence(turnId),
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'carrier-session', turnId: 'carrier-turn', emittedAtMs: 1 }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-failed', sessionId: 'carrier-session', turnId: 'carrier-turn', emittedAtMs: 2,
            diagnostic: { code: 'codex_app_server_turn_failed', severity: 'error', message: 'Native transport closed' } }));
        await lifecycle.drainAcceptedLifecycle();
        const failed = mutations.find(mutation => mutation.action === 'fail');
        expect(failed).toMatchObject({ issue: { source: 'agent_session_error', failureCause: { carrierFailure } } });
        if (!failed || failed.action !== 'fail') throw new Error('Missing failure mutation');
        expect(failed.issue.teamCredential).toBeUndefined();
        expect(nativeReads).toBe(1);
    });

    it.each([false, true])('records payload-free enrichment outcomes without extra evidence reads or mutation writes (logging failed=%s)', async loggingFailed => {
        const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => { if (loggingFailed) throw new Error('File logging unavailable'); });
        let reads = 0;
        const mutations: SessionTurnMutationV1[] = [];
        try {
            for (const scenario of ['applied', 'evidence_absent', 'read_failed', 'cancellation', 'non_team_failure'] as const) {
                const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'logged-session',
                    enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
                    ...(scenario === 'non_team_failure' ? {} : { readTeamCredentialFailureEvidence: async () => {
                        reads++;
                        if (scenario === 'read_failed') throw new Error('secret evidence read payload');
                        return { denial: scenario === 'applied' ? { v: 1 as const, resourceId: 'private-resource', reasonCode: 'resource_forbidden' as const } : null };
                    } }),
                });
                lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'logged-session', turnId: scenario, emittedAtMs: 1 }));
                lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ sessionId: 'logged-session', turnId: scenario, emittedAtMs: 2,
                    ...(scenario === 'cancellation' ? { kind: 'turn-cancelled', cause: 'user' } : {
                        kind: 'turn-failed', diagnostic: { code: 'codex_app_server_turn_failed', severity: 'error', message: 'private native payload' },
                    }) }));
                await lifecycle.drainAcceptedLifecycle();
            }
            const context = { stage: 'failure_enrichment', sessionId: 'logged-session', pid: process.pid };
            expect(log.mock.calls.filter(([, record]) => record && typeof record === 'object'
                && 'stage' in record && record.stage === 'failure_enrichment').map(([, record]) => record)).toEqual([
                { ...context, turnId: 'applied', outcome: 'applied' },
                { ...context, turnId: 'evidence_absent', outcome: 'skipped', reason: 'evidence_absent' },
                { ...context, turnId: 'read_failed', outcome: 'skipped', reason: 'evidence_absent' },
            ]);
            expect(reads).toBe(3); // One per eligible failure; no cancellation or diagnostic probes.
            expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'fail', 'begin', 'fail', 'begin', 'fail', 'begin', 'cancel', 'begin', 'fail']);
        } finally { log.mockRestore(); }
    });

    it.each(['accepted', 'mutation_failed', 'marker_failed', 'no_publisher', 'logger_failed'] as const)(
        'records exact begin/terminal publication with %s custody', async scenario => {
            const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => { if (scenario === 'logger_failed') throw new Error('File logging unavailable'); });
            let writes = 0;
            let markers = 0;
            try {
                const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'logged-session',
                    ...(scenario === 'no_publisher' ? {} : { enqueueSessionTurnMutation: async () => {
                        writes++;
                        if (scenario === 'mutation_failed') throw new Error('secret persistence payload');
                    } }),
                }, onAcceptedTurnLifecycle: async marker => {
                    markers++;
                    if (scenario === 'marker_failed' && marker.event !== 'task_started') throw new Error('secret marker payload');
                } });
                lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'logged-session', turnId: 'logged-turn', emittedAtMs: 1 }));
                lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: 'logged-session', turnId: 'logged-turn', emittedAtMs: 2 }));
                await lifecycle.drainAcceptedLifecycle();
                const context = { stage: 'turn_publication', sessionId: 'logged-session', turnId: 'logged-turn', pid: process.pid };
                const records = log.mock.calls.filter(([, record]) => record && typeof record === 'object'
                    && 'stage' in record && record.stage === 'turn_publication').map(([, record]) => record);
                expect(records).toEqual(scenario === 'mutation_failed' ? [
                    { ...context, action: 'begin', outcome: 'failed', reason: 'mutation_failed' },
                ] : scenario === 'marker_failed' ? [
                    { ...context, action: 'complete', outcome: 'failed', reason: 'marker_failed' },
                ] : []);
                expect(writes).toBe(scenario === 'no_publisher' ? 0 : scenario === 'mutation_failed' ? 1 : 2);
                expect(markers).toBe(scenario === 'no_publisher' ? 0 : scenario === 'mutation_failed' ? 1 : 2);
            } finally { log.mockRestore(); }
        },
    );

    it('writes no investigation records for successful turns', async () => {
        const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
        const mutations: SessionTurnMutationV1[] = [];
        try {
            const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'quiet-session',
                enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
                onAcceptedTurnLifecycle: async () => {},
            });
            for (let turn = 0; turn < 100; turn++) {
                lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'quiet-session', turnId: `turn-${turn}`, emittedAtMs: turn * 2 }));
                lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: 'quiet-session', turnId: `turn-${turn}`, emittedAtMs: turn * 2 + 1 }));
            }
            await lifecycle.drainAcceptedLifecycle();
            expect(mutations).toHaveLength(200);
            expect(log.mock.calls.filter(([label]) => label === '[provider-broker-application]')).toHaveLength(0);
        } finally { log.mockRestore(); }
    });

    it('publishes the accepted Turn to Home after a marker refusal without retrying the begin', async () => {
        vi.useFakeTimers();
        const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
        const mutations: SessionTurnMutationV1[] = [];
        const markerEvents: string[] = [];
        const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'retry-session',
            enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
            onAcceptedTurnLifecycle: async ({ event, turnId }) => {
                markerEvents.push(`${event}:${turnId}`);
                if (event === 'task_started') throw new Error('private marker failure');
            },
        });
        try {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'retry-session', turnId: 'retry-turn', emittedAtMs: 1 }));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: 'retry-session', turnId: 'retry-turn', emittedAtMs: 2 }));
            await vi.advanceTimersByTimeAsync(500);
            expect(vi.getTimerCount()).toBe(0);
            await lifecycle.drainAcceptedLifecycle();
            expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'complete']);
            expect(markerEvents).toEqual(['task_started:retry-turn', 'assistant_message_end:retry-turn']);
            expect(log.mock.calls.filter(([label]) => label === '[provider-broker-application]')).toEqual([
                ['[provider-broker-application]', { stage: 'turn_publication', sessionId: 'retry-session', turnId: 'retry-turn',
                    pid: process.pid, action: 'begin', outcome: 'failed', reason: 'marker_failed' }],
            ]);
        } finally {
            lifecycle.retireAcceptedLifecyclePublication();
            await vi.advanceTimersByTimeAsync(50);
            await lifecycle.drainAcceptedLifecycle();
            log.mockRestore();
            vi.useRealTimers();
        }
    });

    it('publishes Home completion while the daemon start marker is pending', async () => {
        const sessionId = 'session-1';
        const turnId = 'turn-1';
        const daemonEvents: string[] = [];
        const homeEvents: string[] = [];
        let releaseMarker!: () => void;
        const marker = new Promise<void>(resolve => { releaseMarker = resolve; });
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, enqueueSessionTurnMutation: async mutation => { homeEvents.push(mutation.action); } },
            onAcceptedTurnLifecycle: async ({ event }) => {
                daemonEvents.push(event);
                if (event === 'task_started') await marker;
            },
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId, turnId, emittedAtMs: 1 }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId, turnId, emittedAtMs: 2 }));
        try {
            await vi.waitFor(() => expect(homeEvents).toEqual(['begin', 'complete']));
            lifecycle.retireAcceptedLifecyclePublication();
            await lifecycle.drainHomeLifecycle();
            expect(daemonEvents).toEqual(['task_started']);
        } finally {
            releaseMarker();
            await lifecycle.drainAcceptedLifecycle();
            lifecycle.dispose();
        }
        expect(homeEvents).toEqual(['begin', 'complete']);
        expect(daemonEvents).toEqual(['task_started', 'assistant_message_end']);
    });

    it.each(['accepted', 'unavailable'] as const)('keeps confirmed open usable when local mutation custody is %s', async custody => {
        const mutations: unknown[] = [];
        const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'confirmed-session',
            enqueueSessionTurnMutation: async mutation => {
                mutations.push(mutation);
                if (custody === 'unavailable') throw new Error('fixture local custody unavailable');
            },
        } });
        await expect(lifecycle.confirmSessionOpened()).resolves.toBeUndefined();
        expect(mutations.map(mutation => SessionTurnMutationV1Schema.parse(mutation))).toEqual([
            expect.objectContaining({ action: 'session_opened', sessionId: 'confirmed-session' }),
        ]);
        expect(lifecycle.hasActiveTurn()).toBe(false);
    });

    it.each([
        { code: 'provider_runtime_ended', source: 'stream_error' },
        { code: 'usage_limit', source: 'usage_limit' },
    ])('publishes one correlated admitted Send issue for $source to status and History', async ({ code, source }) => {
        const sessionId = 'signed-send-session';
        const turnId = 'signed-send-turn';
        const requestId = '69e42a63-a91e-4923-a2a3-5554b4bffb43';
        const statusIssues: unknown[] = [];
        const historyIssues: unknown[] = [];
        const failed = canonicalRuntimeEvent({
            kind: 'turn-failed', sessionId, turnId, emittedAtMs: 200,
            diagnostic: { code, severity: 'error', details: { v: 1, source } },
        });
        if (failed.kind !== 'turn-failed') throw new Error('Expected canonical turn failure');
        const projectHistory = createRuntimeFailureTranscriptProjector({
            provider: 'claude', providerName: 'Claude',
            session: { sessionId, async enqueueAgentMessageCommitted(_provider, _body, { meta }) {
                if (meta?.runtimeIssueV1) historyIssues.push(meta.runtimeIssueV1);
                return { persisted: true, delivered: true };
            } },
        });
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId, async enqueueSessionTurnMutation(rawMutation) {
                const mutation = SessionTurnMutationV1Schema.parse(rawMutation);
                if (mutation.action !== 'fail') return;
                await projectHistory(failed, { issue: mutation.issue });
                statusIssues.push(projectRuntimeIssueForServer(mutation.issue));
            } },
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start', sessionId, turnId, emittedAtMs: 100,
            startingInputId: `action-request:${requestId}`,
        }));
        lifecycle.observeRuntimeEvent(failed);
        lifecycle.observeRuntimeEvent(failed);
        await lifecycle.drainAcceptedLifecycle();

        expect(statusIssues).toEqual([expect.objectContaining({
            source, failureCause: expect.objectContaining({ requestId }),
        })]);
        // The existing diagnostic row and terminal marker carry the same issue.
        expect(historyIssues).toEqual([statusIssues[0], statusIssues[0]]);
    });

    it('publishes the exact accepted failure issue once per turn to the recovery observer', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const accepted = vi.fn(async (_event: unknown, _issue: unknown) => {});
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'accepted-issues', async enqueueSessionTurnMutation(mutation) { mutations.push(mutation); } },
            agentId: 'claude', onAcceptedTurnFailure: accepted,
        });
        for (const [turnId, emittedAtMs] of [['first-turn', 1000], ['second-turn', 3000]] as const) {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'accepted-issues', turnId, emittedAtMs }));
            const failed = canonicalRuntimeEvent({ kind: 'turn-failed', sessionId: 'accepted-issues', turnId, emittedAtMs: emittedAtMs + 10,
                diagnostic: { code: 'usage_limit', severity: 'error', message: 'Usage limit reached' } });
            lifecycle.observeRuntimeEvent(failed);
            lifecycle.observeRuntimeEvent(failed);
        }
        await lifecycle.drainAcceptedLifecycle();
        const failed = mutations.filter((mutation) => mutation.action === 'fail');
        expect(accepted).toHaveBeenCalledTimes(2);
        expect(accepted.mock.calls[0]?.[1]).toBe(failed[0]?.issue);
        expect(accepted.mock.calls[1]?.[1]).toBe(failed[1]?.issue);
        expect(accepted.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ occurredAt: 1010 }));
    });

    it.each(['turn-cancelled', 'turn-complete'] as const)(
        'settles the exact yielded question turn as waiting after %s', async kind => {
            const mutations: SessionTurnMutationV1[] = [];
            const markers: unknown[] = [];
            const factsChanged = vi.fn();
            const session = {
                sessionId: 'question-session',
                async enqueueSessionTurnMutation(mutation: SessionTurnMutationV1) { mutations.push(mutation); },
                readQuestionWaitTurnId() { return this.sessionId === 'question-session' ? 'question-turn' : null; },
            };
            const lifecycle = createSessionTurnLifecycle({ session,
                onTurnFactsChanged: factsChanged,
                readTurnFacts: () => ({ initiator: 'user', workDepth: 0 }),
                onAcceptedTurnLifecycle: async marker => { markers.push(marker); },
            });
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: session.sessionId,
                emittedAtMs: 100, turnId: 'question-turn' }));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind, sessionId: session.sessionId,
                emittedAtMs: 200, turnId: 'question-turn', ...(kind === 'turn-cancelled' ? { cause: 'user' } : {}) }));
            // A later duplicate terminal must not publish a conflicting outcome.
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: session.sessionId,
                emittedAtMs: 210, turnId: 'question-turn' }));
            await lifecycle.drainAcceptedLifecycle();
            expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'wait']);
            expect(markers).toEqual([
                { event: 'task_started', turnId: 'question-turn' },
                { event: 'assistant_message_end', turnId: 'question-turn' },
            ]);
            expect(lifecycle.hasActiveTurn()).toBe(false);
            expect(factsChanged).toHaveBeenLastCalledWith({ turnId: 'question-turn', facts: null });
        },
    );

    it('keeps later completion, explicit Stop and failures distinct from a question wait', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        let questionWaitTurnId: string | null = 'question-turn';
        const session = Object.assign({ sessionId: 'question-session',
            async enqueueSessionTurnMutation(mutation: SessionTurnMutationV1) { mutations.push(mutation); },
        }, { readQuestionWaitTurnId: () => questionWaitTurnId });
        const lifecycle = createSessionTurnLifecycle({ session });
        for (const [turnId, terminal] of [
            ['answer-turn', 'turn-complete'], ['stopped-turn', 'turn-cancelled'], ['failed-turn', 'turn-failed'],
        ] as const) {
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: session.sessionId,
                emittedAtMs: 100, turnId }));
            if (terminal === 'turn-cancelled') questionWaitTurnId = null; // Explicit Stop withdraws the owner's intent.
            if (terminal === 'turn-failed') questionWaitTurnId = turnId;
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: terminal, sessionId: session.sessionId,
                emittedAtMs: 200, turnId,
                ...(terminal === 'turn-cancelled' ? { cause: 'user' } : {}),
                ...(terminal === 'turn-failed' ? { diagnostic: { code: 'session_error', severity: 'error' } } : {}),
            }));
        }
        await lifecycle.drainAcceptedLifecycle();
        expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'complete', 'begin', 'cancel', 'begin', 'fail']);
    });

    it.each([false, true])('retains the receiver-bound persistence port with marker publication=%s', async markers => {
        // Home mutation persistence is the system boundary; its connection
        // method uses its receiver, as the real ApiSessionClient does.
        const persistence = {
            sessionId: 'receiver-session',
            mutations: [] as SessionTurnMutationV1[],
            async enqueueSessionTurnMutation(mutation: SessionTurnMutationV1) {
                this.mutations.push(mutation);
            },
        };
        const lifecycle = createSessionTurnLifecycle({ session: persistence,
            ...(markers ? { onAcceptedTurnLifecycle: async () => {} } : {}),
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: persistence.sessionId,
            emittedAtMs: 100, turnId: 'receiver-turn' }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: persistence.sessionId,
            emittedAtMs: 200, turnId: 'receiver-turn' }));
        await lifecycle.drainAcceptedLifecycle();
        expect(persistence.mutations).toEqual(expect.arrayContaining([
            expect.objectContaining({ action: 'begin', sessionId: persistence.sessionId, turnId: 'receiver-turn' }),
            expect.objectContaining({ action: 'complete', sessionId: persistence.sessionId, turnId: 'receiver-turn' }),
        ]));
    });

    it('persists qualified quota attribution and the current Agent from a canonical diagnostic', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({ agentId: 'agy',
            session: { sessionId: 'quota-session', enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'quota-session', emittedAtMs: 100, turnId: 'quota-turn' }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-failed', sessionId: 'quota-session', emittedAtMs: 200, turnId: 'quota-turn',
            diagnostic: { code: 'provider_usage_limit', severity: 'error', message: 'Usage Limit Reached', details: { v: 1, source: 'usage_limit', runtimeAuthClassification: {
                kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'happier.agent.antigravity/antigravity-account', profileId: 'selected-profile', groupId: 'selected-pool',
                resetsAtMs: null, retryAfterMs: null, quotaScope: 'account', planType: null, rateLimits: null, source: 'stable_provider_message',
            } } },
        }));
        await lifecycle.drainAcceptedLifecycle();
        expect(mutations.find(mutation => mutation.action === 'fail')).toMatchObject({ issue: { agentId: 'agy', source: 'usage_limit', usageLimit: {
            connectedService: { serviceId: 'happier.agent.antigravity/antigravity-account', profileId: 'selected-profile', groupId: 'selected-pool' },
        } } });
    });

    it('retains the startup auth cause through host failure publication', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            agentId: 'codex',
            session: { sessionId: 'startup-session', enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
        });
        const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', provider: 'codex', occurredAt: 100,
            error: { code: 'codex_refresh_free_auth_unsupported', details: { reason: 'workspace_incompatible',
                failureCause: { phase: 'authentication', failureReason: 'unknown', reason: 'workspace_incompatible' } } },
        });
        expect(issue.failureCause).toMatchObject({ reason: 'workspace_incompatible' });
        await lifecycle.failTurn({ allocateWhenIdle: true, issue, occurredAt: 100 });
        expect(mutations.find(mutation => mutation.action === 'fail')).toMatchObject({ issue });
    });

    it('orders startup begin before failure persistence without daemon marker callbacks', async () => {
        let releaseBegin!: () => void;
        const begin = new Promise<void>(resolve => { releaseBegin = resolve; });
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'startup-session', enqueueSessionTurnMutation: async mutation => {
                // Persistence is the system boundary. A failed write cannot settle
                // a turn until its begin exists in the durable projection.
                if (mutation.action === 'begin') await begin;
                mutations.push(mutation);
            } },
        });
        const failure = lifecycle.failTurn({ allocateWhenIdle: true,
            issue: classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: new Error('Spawn failed') }),
        });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(mutations).toEqual([]);
        } finally {
            releaseBegin();
            await failure;
        }
        expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'fail']);
        expect(lifecycle.hasActiveTurn()).toBe(false);
    });

    it('awaits startup failure persistence before draining without daemon marker callbacks', async () => {
        let releasePersistence!: () => void;
        const persistence = new Promise<void>((resolve) => { releasePersistence = resolve; });
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                // Durable mutation persistence is the system boundary.
                enqueueSessionTurnMutation: async (mutation) => {
                    if (mutation.action === 'fail') await persistence;
                    mutations.push(mutation);
                },
            },
        });
        let drained = false;
        const failure = lifecycle.failTurn({
            allocateWhenIdle: true,
            issue: classifyPrimarySessionRuntimeIssue({
                cause: 'session_error', error: { code: 'daemon_plugin_catalog_unavailable' },
            }),
        }).then(() => { drained = true; });
        try {
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(drained).toBe(false);
            releasePersistence();
            await failure;
            expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'fail']);
        } finally {
            releasePersistence();
            await failure;
        }
    });

    it('freezes host turn facts into begin before later inputs change the host snapshot', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        let facts = { initiator: 'agent_session' as const, workDepth: 5 };
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'session-1', enqueueSessionTurnMutation: async (mutation) => { mutations.push(mutation); } },
            readTurnFacts: () => facts,
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 100, turnId: 'turn-1' }));
        facts = { initiator: 'agent_session', workDepth: 9 };
        await lifecycle.drainAcceptedLifecycle();
        expect(mutations[0]).toMatchObject({ action: 'begin', initiator: 'agent_session', workDepth: 5 });
    });

    it.each(['agent_session', 'user', 'host'] as const)('binds only the exact native input that caused a canonical turn start (%s)', async initiator => {
        const mutations: SessionTurnMutationV1[] = [];
        let activeInput: { inputId: string; turnId: string } | null = {
            inputId: 'accepted-follow-up', turnId: 'turn-2',
        };
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'session-1', enqueueSessionTurnMutation: async mutation => { mutations.push(mutation); } },
            readStartingInput: () => activeInput,
            readTurnFacts: () => ({ initiator, workDepth: 1 }),
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1',
            emittedAtMs: 100, turnId: 'human-turn' }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId: 'session-1',
            emittedAtMs: 110, turnId: 'human-turn' }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1',
            emittedAtMs: 120, turnId: 'turn-2' }));
        activeInput = null;
        await lifecycle.drainAcceptedLifecycle();
        expect(mutations.filter(mutation => mutation.action === 'begin')).toEqual([
            expect.not.objectContaining({ startingInputId: 'accepted-follow-up' }),
            expect.objectContaining({ action: 'begin', turnId: 'turn-2', startingInputId: 'accepted-follow-up', initiator }),
        ]);
    });

    it('persists the workflow invocation identity with the host frozen depth', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: { sessionId: 'session-1', enqueueSessionTurnMutation: async (mutation) => { mutations.push(mutation); } },
            readTurnFacts: () => ({ initiator: 'workflow', workDepth: 3, workflowInvocation: { runId: 'run-1', invocationRecordId: 'invocation-1' } }),
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 100, turnId: 'turn-1' }));
        await lifecycle.drainAcceptedLifecycle();
        expect(mutations[0]).toMatchObject({ action: 'begin', initiator: 'workflow', workDepth: 3, workflowInvocation: { runId: 'run-1', invocationRecordId: 'invocation-1' } });
    });

    it('retains exact marker custody when server begin persistence rejects', async () => {
        const onAcceptedTurnLifecycle = vi.fn();
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: async (mutation) => {
                    if (mutation.action === 'begin') throw new Error('outbox unavailable');
                },
            },
            onAcceptedTurnLifecycle,
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 200,
            turnId: 'turn-1',
        }));
        await lifecycle.drainAcceptedLifecycle();

        expect(onAcceptedTurnLifecycle).toHaveBeenCalledTimes(1);
        expect(onAcceptedTurnLifecycle).toHaveBeenCalledWith({
            event: 'task_started',
            turnId: 'turn-1',
        });
    });

    it('serializes exact begin before accepted matching terminal publication', async () => {
        let releaseBeginNotification!: () => void;
        const beginNotificationReleased = new Promise<void>((resolve) => {
            releaseBeginNotification = resolve;
        });
        const observed: string[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: async () => undefined,
            },
            onAcceptedTurnLifecycle: async (input) => {
                observed.push(`${input.event}:${input.turnId}`);
                if (input.event === 'task_started') await beginNotificationReleased;
            },
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 200,
            turnId: 'turn-1',
        }));
        await vi.waitFor(() => expect(observed).toEqual(['task_started:turn-1']));

        releaseBeginNotification();
        await vi.waitFor(() => {
            expect(observed).toEqual([
                'task_started:turn-1',
                'assistant_message_end:turn-1',
            ]);
        });
    });

    it('publishes a terminal admission override as failed without duplicating a follow-up mutation', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const onAcceptedTurnLifecycle = vi.fn();
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: async (mutation) => {
                    mutations.push(mutation);
                    return mutation.action === 'complete'
                        ? { terminalStatusOverride: 'failed' as const }
                        : undefined;
                },
            },
            onAcceptedTurnLifecycle,
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-admission-failed',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 200,
            turnId: 'turn-admission-failed',
        }));
        await lifecycle.drainAcceptedLifecycle();

        expect(onAcceptedTurnLifecycle).toHaveBeenLastCalledWith({
            event: 'assistant_message_end',
            turnId: 'turn-admission-failed',
            terminalStatus: 'failed',
        });
        expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'complete']);
    });

    it('keeps a Home begin and completion queued at retirement', async () => {
        let releasePublishedBegin!: () => void;
        const publishedBegin = new Promise<void>((resolve) => {
            releasePublishedBegin = resolve;
        });
        const homeEvents: string[] = [];
        const daemonEvents: string[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: async mutation => {
                    if ('turnId' in mutation) homeEvents.push(`${mutation.action}:${mutation.turnId}`);
                    if (mutation.action === 'begin' && mutation.turnId === 'turn-1') await publishedBegin;
                },
            },
            onAcceptedTurnLifecycle: async ({ event, turnId }) => {
                daemonEvents.push(`${event}:${turnId}`);
            },
        });

        const sessionId = 'session-1';
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId, emittedAtMs: 100, turnId: 'turn-1' }));
        try {
            await vi.waitFor(() => expect(homeEvents).toEqual(['begin:turn-1']));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId, emittedAtMs: 101, turnId: 'turn-1' }));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-start', sessionId, emittedAtMs: 102, turnId: 'turn-2' }));
            lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({ kind: 'turn-complete', sessionId, emittedAtMs: 103, turnId: 'turn-2' }));
            lifecycle.retireAcceptedLifecyclePublication();
        } finally {
            releasePublishedBegin();
            await lifecycle.drainAcceptedLifecycle();
        }
        expect(homeEvents).toEqual(['begin:turn-1', 'complete:turn-1', 'begin:turn-2', 'complete:turn-2']);
        expect(daemonEvents).not.toContain('task_started:turn-2');
    });

    it('still tells Home of a begin whose local publication was rejected, and lets cleanup drain', async () => {
        const onAcceptedTurnLifecycle = vi.fn(async () => {
            throw new Error('daemon is quiescing');
        });
        const enqueueSessionTurnMutation = vi.fn(async () => undefined);
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation,
            },
            onAcceptedTurnLifecycle,
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));

        await vi.waitFor(() => expect(onAcceptedTurnLifecycle).toHaveBeenCalled());
        lifecycle.retireAcceptedLifecyclePublication();
        await lifecycle.drainAcceptedLifecycle();

        expect(enqueueSessionTurnMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'begin', turnId: 'turn-1' }));
    });

    it('authors no broad terminal when runtime-ended has no active exact turn', () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: (mutation) => {
                    mutations.push(mutation);
                },
            },
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'runtime-ended',
            sessionId: 'session-1',
            emittedAtMs: 100,
            cause: 'providerEnded',
            retryable: false,
        }));

        expect(mutations).toEqual([]);
    });

    it('fails the exact active turn when the runtime ends without a turn terminal', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: (mutation) => {
                    mutations.push(mutation);
                },
            },
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'runtime-ended',
            sessionId: 'session-1',
            emittedAtMs: 200,
            cause: 'providerEnded',
            retryable: false,
        }));

        await lifecycle.drainAcceptedLifecycle();
        expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'fail']);
        expect(mutations[1]).toMatchObject({
            action: 'fail', turnId: 'turn-1', observedAt: 200,
            issue: { code: 'provider_runtime_ended' },
        });
        expect(lifecycle.hasActiveTurn()).toBe(false);
    });

    it('ignores late lifecycle evidence for a turn after its exact terminal event', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: async (mutation) => {
                    mutations.push(mutation);
                },
            },
        });
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start', sessionId: 'session-1', emittedAtMs: 100, turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete', sessionId: 'session-1', emittedAtMs: 200, turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-agent-id-observed', sessionId: 'session-1', emittedAtMs: 300,
            turnId: 'turn-1', agentTurnId: 'late-provider-turn',
        }));
        await lifecycle.drainAcceptedLifecycle();

        expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'complete']);
    });

    it('[p03redesign.F1] keeps an active turn live without durable writes: N active minutes add no turn mutation', async () => {
        // Each durable turn mutation is one server receipt row and one push to every viewer.
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            agentId: 'claude',
            session: { sessionId: 'session-1', enqueueSessionTurnMutation: (mutation) => { mutations.push(mutation); } },
        });
        const send = (kind: 'turn-start' | 'turn-progress' | 'turn-complete', emittedAtMs: number) => lifecycle.observeRuntimeEvent(
            canonicalRuntimeEvent({ kind, sessionId: 'session-1', emittedAtMs, turnId: 'turn-1', agentTurnId: 'provider-turn-1' }));
        send('turn-progress', 90);
        send('turn-start', 100);
        const minutes = 10;
        for (let minute = 0; minute <= minutes; minute += 1) send('turn-progress', 250 + minute * 60_000);
        send('turn-complete', 250 + (minutes + 1) * 60_000);
        await lifecycle.drainAcceptedLifecycle();
        // Started and ended are the only state changes; liveness stays with presence.
        expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'complete']);
    });

    it('clears terminal turn state when a terminal mutation write throws synchronously', () => {
        const lifecycle = createSessionTurnLifecycle({
            agentId: 'claude',
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: (mutation) => {
                    if (mutation.action === 'complete') throw new Error('outbox unavailable');
                },
            },
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));

        expect(() => lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 200,
            turnId: 'turn-1',
        }))).not.toThrow();

        expect(lifecycle.hasActiveTurn()).toBe(false);
    });

    it('clears terminal turn state when a terminal mutation write rejects asynchronously', async () => {
        const enqueueSessionTurnMutation = vi.fn(async (mutation: SessionTurnMutationV1) => {
            if (mutation.action === 'complete') throw new Error('outbox unavailable');
        });
        const lifecycle = createSessionTurnLifecycle({
            agentId: 'claude',
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation,
            },
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 200,
            turnId: 'turn-1',
        }));
        await lifecycle.drainAcceptedLifecycle();

        expect(enqueueSessionTurnMutation).toHaveBeenCalledTimes(2);
        expect(lifecycle.hasActiveTurn()).toBe(false);
    });

    it('leaves canonical rollback-boundary persistence to the native session owner', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            agentId: 'codex',
            session: {
                sessionId: 'session-1',
                enqueueSessionTurnMutation: (mutation) => {
                    mutations.push(mutation);
                },
            },
        });

        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-start',
            sessionId: 'session-1',
            emittedAtMs: 100,
            turnId: 'turn-1',
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-rollback-boundary',
            sessionId: 'session-1',
            emittedAtMs: 120,
            turnId: 'turn-1',
            agentTurnId: 'provider-turn-1',
            providerCheckpoint: { kind: 'codex_checkpoint', turn: 1 },
        }));
        lifecycle.observeRuntimeEvent(canonicalRuntimeEvent({
            kind: 'turn-complete',
            sessionId: 'session-1',
            emittedAtMs: 130,
            turnId: 'turn-1',
            agentTurnId: 'provider-turn-1',
        }));
        await lifecycle.drainAcceptedLifecycle();

        expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'complete']);
    });
});
