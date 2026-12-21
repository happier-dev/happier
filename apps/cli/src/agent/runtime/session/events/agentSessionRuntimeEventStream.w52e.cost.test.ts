import { describe, expect, it, vi } from 'vitest';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';

import {
    createAgentSessionRuntimeEventStream,
    parseAgentSessionRuntimeEventFast,
} from '@happier-dev/agent-session-host/agentSessionRuntimeEventStream';
import { createAgentSessionTurnInvariant } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';

describe('W52-E Pillar 4 cost contracts: zero-Zod fast paths for high-frequency turn runtime events', () => {
    it('admits tool-call, tool-progress, tool-result, turn-progress, file-edit, and message-delta with 0 AgentSessionRuntimeEventSchema.safeParse calls', async () => {
        const stream = createAgentSessionRuntimeEventStream();
        const invariant = createAgentSessionTurnInvariant({ sessionId: 'sess-w52e-stream' });
        let accepted = 0;
        stream.watch((event) => {
            const obs = invariant.observe(event);
            expect(obs.status).toBe('accepted');
            accepted += 1;
        });

        let seq = 1;
        await stream.publish({
            sequence: seq++,
            sessionId: 'sess-w52e-stream',
            emittedAtMs: 1000,
            kind: 'input-accepted',
            inputIds: ['in-1'],
            delivery: { kind: 'newTurn', turnId: 'turn-1' },
        });
        await stream.publish({
            sequence: seq++,
            sessionId: 'sess-w52e-stream',
            turnId: 'turn-1',
            emittedAtMs: 1001,
            kind: 'turn-start',
            startedBy: 'host',
        });

        const safeParseSpy = vi.spyOn(AgentSessionRuntimeEventSchema, 'safeParse');
        try {
            for (let i = 0; i < 20; i += 1) {
                const callId = `call-${i}`;
                expect(stream.admit({
                    sequence: seq++,
                    sessionId: 'sess-w52e-stream',
                    turnId: 'turn-1',
                    emittedAtMs: 2000 + seq,
                    kind: 'tool-call',
                    toolCallId: callId,
                    toolName: 'Bash',
                    input: { command: `echo ${i}`, nested: [1, true, null] },
                }).status).toBe('accepted');
                expect(stream.admit({
                    sequence: seq++,
                    sessionId: 'sess-w52e-stream',
                    turnId: 'turn-1',
                    emittedAtMs: 2000 + seq,
                    kind: 'tool-progress',
                    toolCallId: callId,
                    progress: { status: 'running', line: i },
                }).status).toBe('accepted');
                expect(stream.admit({
                    sequence: seq++,
                    sessionId: 'sess-w52e-stream',
                    turnId: 'turn-1',
                    emittedAtMs: 2000 + seq,
                    kind: 'tool-result',
                    toolCallId: callId,
                    output: { stdout: `ok-${i}`, exit_code: 0 },
                    isError: false,
                }).status).toBe('accepted');
                expect(stream.admit({
                    sequence: seq++,
                    sessionId: 'sess-w52e-stream',
                    turnId: 'turn-1',
                    emittedAtMs: 2000 + seq,
                    kind: 'turn-progress',
                }).status).toBe('accepted');
                expect(stream.admit({
                    sequence: seq++,
                    sessionId: 'sess-w52e-stream',
                    turnId: 'turn-1',
                    emittedAtMs: 2000 + seq,
                    kind: 'file-edit',
                    editId: `edit-${i}`,
                    path: `src/file_${i}.ts`,
                    diff: '+hello',
                }).status).toBe('accepted');
                expect(stream.admit({
                    sequence: seq++,
                    sessionId: 'sess-w52e-stream',
                    turnId: 'turn-1',
                    emittedAtMs: 2000 + seq,
                    kind: 'message-delta',
                    messageId: 'msg-1',
                    channel: 'assistant',
                    text: `tok-${i}`,
                    phase: 'partial_answer',
                }).status).toBe('accepted');
            }
            await stream.whenIdle();

            expect(accepted).toBe(2 + 20 * 6);
            expect(safeParseSpy).toHaveBeenCalledTimes(0);
        } finally {
            safeParseSpy.mockRestore();
        }
    });

    it('matches AgentSessionRuntimeEventSchema rejection semantics on every malformed fast-path event kind', () => {
        const invalidCases: unknown[] = [
            // Extra key on tool-call
            { sequence: 1, sessionId: 's1', turnId: 't1', emittedAtMs: 1, kind: 'tool-call', toolCallId: 'c1', toolName: 'Bash', input: {}, extra: 1 },
            // Missing input on tool-call (undefined is not strict JSON)
            { sequence: 1, sessionId: 's1', turnId: 't1', emittedAtMs: 1, kind: 'tool-call', toolCallId: 'c1', toolName: 'Bash' },
            // Untrimmed toolName on tool-call
            { sequence: 1, sessionId: 's1', turnId: 't1', emittedAtMs: 1, kind: 'tool-call', toolCallId: 'c1', toolName: ' Bash ' , input: {} },
            // Non-finite number inside strict JSON payload
            { sequence: 1, sessionId: 's1', turnId: 't1', emittedAtMs: 1, kind: 'tool-progress', toolCallId: 'c1', progress: { bad: Number.NaN } },
            // Extra key on tool-result
            { sequence: 1, sessionId: 's1', turnId: 't1', emittedAtMs: 1, kind: 'tool-result', toolCallId: 'c1', output: 'ok', isError: 'yes' },
            // Missing required turnId on turn-progress
            { sequence: 1, sessionId: 's1', emittedAtMs: 1, kind: 'turn-progress' },
            // Non-string path on file-edit
            { sequence: 1, sessionId: 's1', turnId: 't1', emittedAtMs: 1, kind: 'file-edit', editId: 'e1', path: 123 },
            // Unicode NBSP padding on hostId
            { sequence: 1, sessionId: '\u00A0s1', turnId: 't1', emittedAtMs: 1, kind: 'message-delta', channel: 'assistant', text: 'hi' },
        ];

        for (const candidate of invalidCases) {
            expect(AgentSessionRuntimeEventSchema.safeParse(candidate).success).toBe(false);
            expect(parseAgentSessionRuntimeEventFast(candidate).success).toBe(false);
        }
    });
});
