import { describe, expect, it, vi } from 'vitest';

import { createAgentSessionTurnInvariant } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';

describe('createAgentSessionTurnInvariant', () => {
    it('maps an adopted Agent\'s provider-started turn onto the Session turn the crashed runner admitted, once', () => {
        const pending = ['admitted-turn'];
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1', takeAdoptedTurnId: () => pending.shift() ?? null });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });
        // Every backend surfaces the adopted answer as its own provider turn.
        expect(observe({ kind: 'turn-start', turnId: 'backend-turn', startedBy: 'provider' }))
            .toMatchObject({ status: 'accepted', event: { kind: 'turn-start', turnId: 'admitted-turn' } });
        expect(observe({ kind: 'message-delta', turnId: 'backend-turn', channel: 'assistant', text: 'rest of the answer' }))
            .toMatchObject({ status: 'accepted', event: { turnId: 'admitted-turn' } });
        expect(observe({ kind: 'turn-complete', turnId: 'backend-turn' }))
            .toMatchObject({ status: 'accepted', event: { kind: 'turn-complete', turnId: 'admitted-turn' } });
        // Single use: a later provider turn keeps its own id.
        expect(observe({ kind: 'turn-start', turnId: 'later', startedBy: 'provider' }))
            .toMatchObject({ status: 'accepted', event: { turnId: 'later' } });
    });

    it('admits a registered continuation from its original tool after a newer foreground turn', () => {
        const original = Object.freeze({ permission: 'read-only' });
        let current: Readonly<{ permission: string }> = original;
        const captureToolContext = vi.fn(() => current);
        const invariant = createAgentSessionTurnInvariant({
            sessionId: 'session-1', providerContinuations: { captureToolContext },
        });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });
        const tool = { kind: 'tool-call', toolCallId: 'background', toolName: 'Bash', input: {} };
        expect(observe({ kind: 'turn-start', turnId: 'first', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({ ...tool, turnId: 'first' }).status).toBe('accepted');
        expect(observe({ kind: 'turn-complete', turnId: 'first' }).status).toBe('accepted');
        current = Object.freeze({ permission: 'yolo' });
        expect(observe({ kind: 'turn-start', turnId: 'second', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({ kind: 'turn-complete', turnId: 'second' }).status).toBe('accepted');
        const registration = { kind: 'provider-continuation-registered', continuationId: 'task',
            parentTurnId: 'first', parentToolCallId: 'background' };
        expect(observe(registration).status).toBe('accepted');
        expect(observe(registration).status).toBe('rejected');
        expect(observe({ kind: 'provider-tool-contexts-released', parentTurnId: 'first', toolCallIds: ['background'] }).status).toBe('accepted');
        const start = { kind: 'turn-start', startedBy: 'provider', turnId: 'continuation',
            causedByTurnId: 'first', continuationId: 'task' };
        expect(observe(start)).toMatchObject({ status: 'accepted', providerContinuationContext: original });
        expect(observe({ kind: 'turn-complete', turnId: 'continuation' }).status).toBe('accepted');
        const reused = observe({ ...start, turnId: 'reused' });
        expect(reused.status).toBe('accepted');
        expect(reused).not.toHaveProperty('providerContinuationContext');
        expect(observe({ ...registration, continuationId: 'released-tool' }).status).toBe('rejected');
        expect(captureToolContext).toHaveBeenCalledTimes(1);
    });

    it.each(['missing', 'released', 'sidechain', 'unadvertised'] as const)(
        'does not grant continuation ownership for a %s tool witness', (source) => {
            const captureToolContext = vi.fn(() => ({ permission: 'default' }));
            const invariant = createAgentSessionTurnInvariant({
                sessionId: 'session-1',
                ...(source === 'unadvertised' ? {} : { providerContinuations: { captureToolContext } }),
            });
            let sequence = 0;
            const observe = (event: Record<string, unknown>) => invariant.observe({
                sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
            });
            observe({ kind: 'turn-start', turnId: 'first', startedBy: 'provider' });
            if (source !== 'missing') {
                observe({ kind: 'tool-call', turnId: 'first', toolCallId: 'background', toolName: 'Bash', input: {},
                    ...(source === 'sidechain' ? { sidechainId: 'child' } : {}) });
            }
            observe({ kind: 'turn-complete', turnId: 'first' });
            const registration = { kind: 'provider-continuation-registered', continuationId: 'task',
                parentTurnId: 'first', parentToolCallId: 'background' };
            if (source === 'released') {
                expect(observe(registration).status).toBe('accepted');
                expect(observe({ kind: 'provider-continuation-released', continuationId: 'task' }).status).toBe('accepted');
            } else {
                expect(observe(registration).status).toBe('rejected');
            }
            // The Agent's answer still reaches the person; it only has no person's rights.
            const start = observe({ kind: 'turn-start', startedBy: 'provider', turnId: 'continuation',
                causedByTurnId: 'first', continuationId: 'task' });
            expect(start.status).toBe('accepted');
            expect(start).not.toHaveProperty('providerContinuationContext');
            if (source === 'unadvertised' || source === 'sidechain') expect(captureToolContext).not.toHaveBeenCalled();
        },
    );

    it('accepts delayed usage without reopening a completed turn or changing its attribution', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });
        const usage = { kind: 'usage-observed', turnId: 'first', observationId: 'late-usage',
            source: 'acp-prompt-usage', scope: 'turn_delta',
            tokens: { input: 22040, output: 41, total: 22081, cacheRead: 640, cacheWrite: 0, reasoning: 35 } };
        expect(observe({ kind: 'turn-start', turnId: 'first', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({ kind: 'turn-complete', turnId: 'first' }).status).toBe('accepted');
        expect(observe(usage)).toMatchObject({ status: 'accepted', event: { turnId: 'first' } });
        expect(invariant.read()).toMatchObject({ activeTurnId: null, knownTurnCount: 0 });
        for (const turnId of ['second', 'third']) {
            expect(observe({ kind: 'turn-start', turnId, startedBy: 'provider' }).status).toBe('accepted');
            expect(observe(usage)).toMatchObject({ status: 'accepted', event: { turnId: 'first' } });
            expect(invariant.read()).toMatchObject({ activeTurnId: turnId, knownTurnCount: 1 });
            expect(observe({ kind: 'turn-complete', turnId }).status).toBe('accepted');
        }
        expect(observe({ ...usage, sessionId: 'other' })).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_event_session_mismatch' },
        });
        expect(observe({ kind: 'runtime-ended', cause: 'providerEnded', retryable: false }).status).toBe('accepted');
        expect(observe(usage)).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_event_after_runtime_end' },
        });
    });

    it('admits skill evidence only for its current active turn', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });
        const skillUse = (turnId: string) => ({
            kind: 'skill-usage', turnId, skills: [{ name: 'happier:review' }],
        });
        expect(observe(skillUse('unknown'))).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_turn_unknown' },
        });
        expect(observe({ kind: 'turn-start', turnId: 'turn-1', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe(skillUse('turn-1')).status).toBe('accepted');
        expect(observe(skillUse('other'))).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_turn_unknown' },
        });
        expect(observe({ kind: 'turn-complete', turnId: 'turn-1' }).status).toBe('accepted');
        expect(observe(skillUse('turn-1'))).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' },
        });
        expect(observe({ kind: 'turn-start', turnId: 'turn-2', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe(skillUse('turn-1'))).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' },
        });
        expect(observe(skillUse('turn-2')).status).toBe('accepted');
        expect(invariant.read()).toMatchObject({ activeTurnId: 'turn-2', knownTurnCount: 1 });
    });

    it.each([
        { kind: 'tool-call', toolCallId: 'root-call', toolName: 'SubAgent', input: {} },
        { kind: 'tool-progress', toolCallId: 'root-call', progress: {} },
        { kind: 'tool-result', toolCallId: 'root-call', output: {} },
        { kind: 'message-delta', channel: 'assistant', text: 'child output' },
        { kind: 'file-edit', editId: 'edit-1', path: 'child.ts' },
        { kind: 'transcript-message-committed', messageId: 'message-1', role: 'assistant', text: 'child output' },
    ])('admits session-scoped $kind without changing foreground turn authority', (output) => {
        for (const scope of [{}, { sidechainId: 'child-1' }, { sidechainId: 'child-1', turnId: 'turn-1' }]) {
            const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
            let sequence = 0;
            const observe = (event: Record<string, unknown>) => invariant.observe({
                sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
            });
            expect(observe({ kind: 'turn-start', turnId: 'turn-1', startedBy: 'provider' }).status).toBe('accepted');
            expect(observe({ kind: 'turn-complete', turnId: 'turn-1' }).status).toBe('accepted');
            expect(observe({ ...output, ...scope }).status).toBe('accepted');
            expect(invariant.read()).toMatchObject({ activeTurnId: null, knownTurnCount: 0 });
            expect(observe({ kind: 'turn-start', turnId: 'turn-2', startedBy: 'provider', agentTurnId: 'native-2' }).status).toBe('accepted');
            expect(observe({ ...output, ...scope }).status).toBe('accepted');
            expect(invariant.read()).toMatchObject({ activeTurnId: 'turn-2', knownTurnCount: 1 });
            expect(observe({ ...output, turnId: 'turn-1' })).toMatchObject({
                status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' },
            });
            expect(observe({ ...output, ...scope, sessionId: 'other' })).toMatchObject({
                status: 'rejected', diagnostic: { code: 'agent_runtime_event_session_mismatch' },
            });
            expect(observe({ kind: 'turn-complete', turnId: 'turn-2', agentTurnId: 'native-2' }).status).toBe('accepted');
            expect(observe({ kind: 'runtime-ended', cause: 'providerEnded', retryable: false }).status).toBe('accepted');
            expect(observe({ ...output, ...scope })).toMatchObject({
                status: 'rejected', diagnostic: { code: 'agent_runtime_event_after_runtime_end' },
            });
        }
    });

    it('rejects malformed, cross-session, and stale events without mutating accepted state', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });

        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
            unknown: true,
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_invalid' } });
        expect(invariant.observe({
            sequence: 1,
            sessionId: 'other-session',
            emittedAtMs: 1,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_session_mismatch' } });
        expect(invariant.read()).toMatchObject({
            providerSessionId: null,
            lastAcceptedSequence: null,
        });

        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'runtime-ended',
            cause: 'providerEnded',
            retryable: false,
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_sequence_stale' } });
        expect(invariant.read()).toMatchObject({
            providerSessionId: 'provider-1',
            runtimeEnded: false,
            lastAcceptedSequence: 2,
        });
    });

    it('checks the first explicit resume identity, then accepts provider rekeys and dedupes identical replays', () => {
        const invariant = createAgentSessionTurnInvariant({
            sessionId: 'session-1',
            expectedProviderSessionId: 'provider-1',
        });

        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'provider-session-id',
            providerSessionId: 'other-provider',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_provider_session_conflict' } });
        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
        })).toMatchObject({ status: 'ignored' });
        expect(invariant.observe({
            sequence: 4,
            sessionId: 'session-1',
            emittedAtMs: 4,
            kind: 'provider-session-id',
            providerSessionId: 'provider-2',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.read().providerSessionId).toBe('provider-2');
    });

    it('accepts the new identity of a resumed conversation only when the Agent names the one it replaces', () => {
        const moved = (replacesProviderSessionId: string) => createAgentSessionTurnInvariant({
            sessionId: 'session-1', expectedProviderSessionId: 'provider-1',
        }).observe({ sequence: 1, sessionId: 'session-1', emittedAtMs: 1, kind: 'provider-session-id',
            providerSessionId: 'provider-2', replacesProviderSessionId });
        expect(moved('provider-1')).toMatchObject({ status: 'accepted' });
        expect(moved('unrelated')).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_provider_session_conflict' } });
    });

    it('dedupes the provider session id on the matched PAIR, so a later log-path republish is not swallowed', () => {
        // A runtime publishes its provider id as soon as it knows it, and the
        // path of that session's log only once the conversation materializes —
        // Claude's SDK path can only ever deliver the path as a SAME-ID
        // republish. An id-keyed dedupe here suppresses the event before the
        // pair-aware metadata subscriber downstream ever sees it, so the path
        // never reaches Session metadata and a successor Agent is offered no
        // log to read.
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        const nativeSessionLogPath = '/Users/dev/.claude/projects/x.jsonl';

        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
        })).toMatchObject({ status: 'accepted' });

        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
            nativeSessionLogPath,
        })).toMatchObject({ status: 'accepted' });

        // Control: the pair really is the key — republishing the SAME pair is
        // still redundant and must stay suppressed.
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'provider-session-id',
            providerSessionId: 'provider-1',
            nativeSessionLogPath,
        })).toMatchObject({ status: 'ignored' });
    });

    it('requires accepted host delivery before start and enforces exact terminal finality', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });

        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'turn-start',
            turnId: 'turn-1',
            startedBy: 'host',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_start_without_acceptance' } });
        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'input-accepted',
            inputIds: ['input-1'],
            delivery: { kind: 'newTurn', turnId: 'turn-1' },
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'turn-start',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            startedBy: 'host',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 4,
            sessionId: 'session-1',
            emittedAtMs: 4,
            kind: 'turn-complete',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 5,
            sessionId: 'session-1',
            emittedAtMs: 5,
            kind: 'turn-failed',
            turnId: 'turn-1',
            diagnostic: { code: 'duplicate', severity: 'error' },
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_duplicate_terminal' } });
        expect(invariant.observe({
            sequence: 6,
            sessionId: 'session-1',
            emittedAtMs: 6,
            kind: 'message-delta',
            turnId: 'turn-1',
            channel: 'assistant',
            text: 'late',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' } });
        expect(invariant.read()).toMatchObject({ activeTurnId: null, knownTurnCount: 0 });
    });

    it('admits only the unresolved tool result after its owning turn terminates', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });

        expect(observe({ kind: 'turn-start', turnId: 'turn-1', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({
            kind: 'tool-call', turnId: 'turn-1', toolCallId: 'call-1', toolName: 'action_execute', input: {},
        }).status).toBe('accepted');
        expect(observe({ kind: 'turn-complete', turnId: 'turn-1' }).status).toBe('accepted');
        expect(observe({ kind: 'turn-start', turnId: 'turn-2', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({
            kind: 'tool-result', turnId: 'turn-1', toolCallId: 'unknown-call', output: {},
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' } });
        expect(observe({
            kind: 'tool-result', turnId: 'turn-1', toolCallId: 'call-1', output: { ok: true },
        }).status).toBe('accepted');
        expect(observe({
            kind: 'tool-result', turnId: 'turn-1', toolCallId: 'call-1', output: { ok: true },
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' } });
        expect(observe({
            kind: 'message-delta', turnId: 'turn-1', channel: 'assistant', text: 'late',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' } });
    });

    it('admits the result of a helper whose launch was only confirmed after the turn ended', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        }).status;

        observe({ kind: 'turn-start', turnId: 'turn-1', startedBy: 'provider' });
        observe({ kind: 'tool-call', turnId: 'turn-1', toolCallId: 'helper', toolName: 'Agent', input: {} });
        observe({ kind: 'turn-complete', turnId: 'turn-1' });

        const result = { kind: 'tool-result', turnId: 'turn-1', toolCallId: 'helper' };
        expect(observe({ ...result, output: { status: 'async_launched' } })).toBe('accepted');
        expect(observe({ ...result, output: { status: 'completed' } })).toBe('accepted');
        expect(observe({ ...result, output: { status: 'completed' } })).toBe('rejected');
    });

    it('reserves a terminal turn id until its retained tool result arrives', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });

        expect(observe({ kind: 'turn-start', turnId: 'turn-1', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({
            kind: 'tool-call', turnId: 'turn-1', toolCallId: 'call-1', toolName: 'action_execute', input: {},
        }).status).toBe('accepted');
        expect(observe({ kind: 'turn-complete', turnId: 'turn-1' }).status).toBe('accepted');
        expect(observe({ kind: 'turn-start', turnId: 'turn-2', startedBy: 'provider' }).status).toBe('accepted');
        expect(observe({ kind: 'turn-complete', turnId: 'turn-2' }).status).toBe('accepted');

        expect(observe({
            kind: 'input-accepted', inputIds: ['replacement-input'],
            delivery: { kind: 'newTurn', turnId: 'turn-1' },
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_reused' } });
        expect(observe({
            kind: 'turn-start', turnId: 'turn-1', startedBy: 'provider',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_reused' } });
        expect(observe({
            kind: 'tool-result', turnId: 'turn-1', toolCallId: 'call-1', output: { ok: true },
        }).status).toBe('accepted');
    });

    it.each(['turn-complete', 'turn-cancelled'] as const)('accepts one exact rollback boundary after %s', (terminalKind) => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });

        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'input-accepted',
            inputIds: ['input-1'],
            delivery: { kind: 'newTurn', turnId: 'turn-1' },
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'turn-start',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            startedBy: 'host',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: terminalKind,
            ...(terminalKind === 'turn-cancelled' ? { cause: 'user' as const } : {}),
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 4,
            sessionId: 'session-1',
            emittedAtMs: 4,
            kind: 'turn-rollback-boundary',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            providerCheckpoint: 'agent-turn-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 5,
            sessionId: 'session-1',
            emittedAtMs: 5,
            kind: 'turn-rollback-boundary',
            turnId: 'turn-1',
            agentTurnId: 'other-agent-turn',
            providerCheckpoint: 'other-agent-turn',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_agent_turn_conflict' } });
        expect(invariant.observe({
            sequence: 6,
            sessionId: 'session-1',
            emittedAtMs: 6,
            kind: 'turn-rollback-boundary',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            providerCheckpoint: 'agent-turn-1',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_reused' } });
        expect(invariant.observe({
            sequence: 7,
            sessionId: 'session-1',
            emittedAtMs: 7,
            kind: 'message-delta',
            turnId: 'turn-1',
            channel: 'assistant',
            text: 'still late',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_not_active' } });
    });

    it.each([
        {
            name: 'a cancelled Claude turn',
            providerCheckpoint: { kind: 'claude_sdk_user_message_id', userMessageId: '0da62061-a5e3-46f6-b948-4a8645c1f007' },
            terminal: { kind: 'turn-cancelled', cause: 'user' },
        },
        {
            name: 'a failed OpenCode turn',
            providerCheckpoint: { kind: 'opencode_incoming_message_id', messageId: 'msg_accepted_input' },
            terminal: { kind: 'turn-failed', diagnostic: { code: 'opencode_session_retry', severity: 'error' } },
        },
    ])('settles $name after its rollback boundary and admits the next input', ({ providerCheckpoint, terminal }) => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Record<string, unknown>) => invariant.observe({
            sessionId: 'session-1', emittedAtMs: 1, sequence: ++sequence, ...event,
        });
        const firstTurn = { turnId: 'turn-1', agentTurnId: 'agent-turn-1' };
        expect(observe({
            kind: 'input-accepted', inputIds: ['input-1'], delivery: { kind: 'newTurn', turnId: firstTurn.turnId },
        }).status).toBe('accepted');
        expect(observe({ kind: 'turn-start', startedBy: 'host', ...firstTurn }).status).toBe('accepted');
        expect(observe({
            kind: 'turn-rollback-boundary', ...firstTurn, inputId: 'input-1', providerCheckpoint,
        }).status).toBe('accepted');
        const firstTerminal = { ...terminal, ...firstTurn };
        expect(observe(firstTerminal)).toMatchObject({ status: 'accepted' });

        expect(observe({
            kind: 'input-accepted', inputIds: ['input-2'], delivery: { kind: 'newTurn', turnId: 'turn-2' },
        }).status).toBe('accepted');
        expect(observe({
            kind: 'turn-start', startedBy: 'host', turnId: 'turn-2', agentTurnId: 'agent-turn-2',
        }).status).toBe('accepted');
        expect(observe(firstTerminal)).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_duplicate_terminal' },
        });
        expect(invariant.read().activeTurnId).toBe('turn-2');
        expect(observe({ kind: 'turn-complete', turnId: 'turn-2', agentTurnId: 'agent-turn-2' }).status).toBe('accepted');
    });

    it('rejects a rollback boundary observed after a failed turn', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });

        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'input-accepted',
            inputIds: ['input-1'],
            delivery: { kind: 'newTurn', turnId: 'turn-1' },
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'turn-start',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            startedBy: 'host',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'turn-failed',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            diagnostic: { code: 'provider_failed', severity: 'error' },
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 4,
            sessionId: 'session-1',
            emittedAtMs: 4,
            kind: 'turn-rollback-boundary',
            turnId: 'turn-1',
            agentTurnId: 'agent-turn-1',
            providerCheckpoint: 'agent-turn-1',
        })).toMatchObject({
            status: 'rejected',
            diagnostic: { code: 'agent_runtime_rollback_boundary_terminal_conflict' },
        });
    });

    it('orders a provider successor after its predecessor terminal', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'turn-start',
            turnId: 'turn-1',
            startedBy: 'provider',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 2,
            sessionId: 'session-1',
            emittedAtMs: 2,
            kind: 'turn-start',
            turnId: 'turn-2',
            startedBy: 'provider',
            causedByTurnId: 'turn-1',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_turn_already_active' } });
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'turn-complete',
            turnId: 'turn-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 4,
            sessionId: 'session-1',
            emittedAtMs: 4,
            kind: 'turn-start',
            turnId: 'turn-2',
            startedBy: 'provider',
            causedByTurnId: 'turn-1',
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.read().activeTurnId).toBe('turn-2');
    });

    it.each(['pending', 'active'] as const)('accepts runtime-ended with a %s turn and rejects every post-end event', (state) => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        expect(invariant.observe({
            sequence: 1,
            sessionId: 'session-1',
            emittedAtMs: 1,
            kind: 'input-accepted',
            inputIds: ['input-1'],
            delivery: { kind: 'newTurn', turnId: 'turn-1' },
        })).toMatchObject({ status: 'accepted' });
        if (state === 'active') {
            expect(invariant.observe({
                sequence: 2, sessionId: 'session-1', emittedAtMs: 2,
                kind: 'turn-start', turnId: 'turn-1', startedBy: 'host',
            })).toMatchObject({ status: 'accepted' });
        }
        expect(invariant.observe({
            sequence: 3,
            sessionId: 'session-1',
            emittedAtMs: 3,
            kind: 'runtime-ended',
            cause: 'connectionLost',
            retryable: true,
        })).toMatchObject({ status: 'accepted' });
        expect(invariant.observe({
            sequence: 5,
            sessionId: 'session-1',
            emittedAtMs: 5,
            kind: 'provider-session-id',
            providerSessionId: 'late-provider',
        })).toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_runtime_event_after_runtime_end' } });
        expect(invariant.read()).toMatchObject({
            runtimeEnded: true, providerSessionId: null, activeTurnId: null,
            knownTurnCount: 0, pendingAcceptedTurnCount: 0,
        });

        const failedBeforeCustody = createAgentSessionTurnInvariant({ sessionId: 'session-2' });
        expect(failedBeforeCustody.observe({
            sequence: 1,
            sessionId: 'session-2',
            emittedAtMs: 1,
            kind: 'input-delivery-failed',
            inputIds: ['input-2'],
            delivery: { kind: 'newTurn', turnId: 'turn-2' },
            issue: { code: 'delivery_failed', severity: 'error' },
            duplicateRisk: 'unknown',
        })).toMatchObject({ status: 'accepted' });
        expect(failedBeforeCustody.observe({
            sequence: 2,
            sessionId: 'session-2',
            emittedAtMs: 2,
            kind: 'runtime-ended',
            cause: 'providerEnded',
            retryable: false,
        })).toMatchObject({ status: 'accepted' });
    });

    it('does not turn replay capacity into a lifetime turn limit', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        for (let index = 0; index < 1_100; index += 1) {
            const turnId = `turn-${index}`;
            sequence += 1;
            expect(invariant.observe({
                sequence,
                sessionId: 'session-1',
                emittedAtMs: sequence,
                kind: 'turn-start',
                turnId,
                startedBy: 'provider',
                ...(index === 0 ? {} : { causedByTurnId: `turn-${index - 1}` }),
            })).toMatchObject({ status: 'accepted' });
            sequence += 1;
            expect(invariant.observe({
                sequence,
                sessionId: 'session-1',
                emittedAtMs: sequence,
                kind: 'turn-complete',
                turnId,
            })).toMatchObject({ status: 'accepted' });
            expect(invariant.read()).toMatchObject({ knownTurnCount: 0, activeTurnId: null });
        }
    });

    it('follows the running answer into the native turn that continues it', () => {
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'session-1' });
        let sequence = 0;
        const observe = (event: Readonly<Record<string, unknown>>) => invariant.observe({
            sequence: ++sequence, sessionId: 'session-1', emittedAtMs: sequence, turnId: 'turn-1', ...event,
        });
        const start = { kind: 'turn-start', startedBy: 'provider', agentTurnId: 'native-1' };
        expect(observe(start)).toMatchObject({ status: 'accepted' });
        expect(observe({ kind: 'turn-agent-id-observed', agentTurnId: 'native-2' })).toMatchObject({ status: 'accepted' });
        expect(observe({ kind: 'turn-complete', agentTurnId: 'native-1' })).toMatchObject({
            status: 'rejected', diagnostic: { code: 'agent_runtime_agent_turn_conflict' },
        });
        expect(observe({ kind: 'turn-complete', agentTurnId: 'native-2' })).toMatchObject({ status: 'accepted' });
        expect(observe({ kind: 'turn-rollback-boundary', agentTurnId: 'native-2', providerCheckpoint: 'native-2' }))
            .toMatchObject({ status: 'accepted' });
    });
});
