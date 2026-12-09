import { describe, expect, it } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine';

import { createFirstTurnAttachmentRuntime } from './firstTurnAttachment';

const request = {
    kind: 'resume', sessionId: 'session', cwd: '/repo', providerSessionId: 'original',
} as const;
const input = {
    inputIds: ['first'] as [string], input: { text: 'What did I ask you to remember?' },
    delivery: { kind: 'newTurn', turnId: 'turn' } as const,
};

describe('Session first-turn attachment', () => {
    it('gets the retained Cloud transport descriptor from the registered Codex Session runtime', () => {
        const runtime = createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '1.0.0' }, agent: { id: 'codex' }, signal: new AbortController().signal });
        expect(runtime.sessions.resolveRetainedSourceDescriptor('cloud')).toMatchObject({ v: 1, agentId: 'codex',
            agent: { backendMode: 'appServer', appServerTransport: 'cloud' } });
    });

    it.each(['completed', 'approval', 'missing executable'] as const)('carries the exact Codex command and settles a %s native turn', async outcome => {
        const signal = new AbortController().signal;
        const providerSessionId = '5db9d20b-19f9-41b8-a786-0f42369fd81d';
        const runtime = createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '1.0.0' }, agent: { id: 'codex' }, signal });
        let invocations = 0;
        const exec: Pick<ExecService, 'readEnvironment' | 'run'> = {
            readEnvironment: () => ({}),
            async run({ args, stdin }) {
                invocations += 1;
                expect(args).toEqual(['exec', '--cloud', '--json', '--skip-git-repo-check', 'resume', providerSessionId, '-']);
                expect(new TextDecoder().decode(stdin)).toBe(input.input.text);
                const events = [{ type: 'thread.started', thread_id: providerSessionId }, { type: 'turn.started' },
                    ...(outcome === 'completed' ? [{ type: 'item.completed', item: { type: 'agent_message', text: 'ROSE' } }, { type: 'turn.completed' }] : [])];
                return { termination: { observed: { kind: 'exit', exitCode: outcome === 'completed' ? 0 : 1 }, requestedBy: { kind: 'none' } },
                    stdout: new TextEncoder().encode(events.map(event => JSON.stringify(event)).join('\n')),
                    stderr: new TextEncoder().encode(outcome === 'approval' ? `Cloud thread ${providerSessionId} is waiting for approval or user input.` : ''),
                    stdoutTruncated: false, stderrTruncated: false };
            },
        };
        const context = {
            signal, session: { services: { firstTurnAttachment: (attachment: Parameters<typeof createFirstTurnAttachmentRuntime>[0]) => createFirstTurnAttachmentRuntime(attachment, signal) } },
            services: { exec: { ...exec, systemTools: { resolve: async () => {
                if (outcome === 'missing executable') throw new PluginError({ code: 'plugin_exec_system_tool_unavailable' });
                return { executable: {} };
            } } } },
        } as unknown as AgentSessionRuntimeContext;
        const session = await runtime.sessions.open({ ...request, providerSessionId,
            runtimeDescriptorV1: runtime.sessions.resolveRetainedSourceDescriptor('cloud') ?? undefined,
        }, context);
        expect(invocations).toBe(0);
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch(event => events.push(event));
        if (outcome === 'missing executable') {
            await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', retryable: false,
                diagnostic: { code: 'plugin_exec_system_tool_unavailable' } });
            expect(events).toMatchObject([{ kind: 'input-rejected', diagnostic: { code: 'plugin_exec_system_tool_unavailable' } }]);
            expect(invocations).toBe(0);
            return;
        }
        await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
        expect(invocations).toBe(1);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'provider-session-id', providerSessionId }));
        expect(events.at(-1)).toMatchObject(outcome === 'completed' ? { kind: 'turn-complete' }
            : { kind: 'turn-failed', diagnostic: { code: 'approval_context_unavailable' } });
        if (outcome === 'completed') expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', text: 'ROSE' }));
    });

    it('sends the follow-up to the original conversation before publishing exact identity or input custody', async () => {
        const events: AgentSessionRuntimeEvent[] = [];
        const runtime = createFirstTurnAttachmentRuntime({ request, async turn({ providerSessionId, text }) {
            expect(events).toEqual([]);
            expect(providerSessionId).toBe('original');
            expect(text).toBe(input.input.text);
            return { kind: 'completed', providerSessionId, messages: ['The saved marker is ROSE'] };
        } }, new AbortController().signal);
        runtime.watch(event => events.push(event));

        await expect(runtime.send(input)).resolves.toEqual({ status: 'admitted' });
        expect(events).toMatchObject([
            { kind: 'provider-session-id', providerSessionId: 'original' },
            { kind: 'input-accepted', inputIds: ['first'] },
            { kind: 'turn-start', turnId: 'turn' },
            { kind: 'transcript-message-committed', turnId: 'turn', text: 'The saved marker is ROSE' },
            { kind: 'turn-complete', turnId: 'turn' },
        ]);
    });

    it('keeps the typed refusal and reports unknown custody for an uncorrelated result', async () => {
        const events: AgentSessionRuntimeEvent[] = [];
        const diagnostic = { code: 'approval_context_unavailable', severity: 'error' } as const;
        const refused = createFirstTurnAttachmentRuntime({ request, async turn() {
            return { kind: 'refused', diagnostic };
        } }, new AbortController().signal);
        refused.watch(event => events.push(event));
        await expect(refused.send(input)).resolves.toEqual({ status: 'rejected', retryable: false, diagnostic });
        expect(events).toMatchObject([{ kind: 'input-rejected', diagnostic }]);

        events.length = 0;
        const uncorrelated = createFirstTurnAttachmentRuntime({ request, async turn() {
            return { kind: 'completed', providerSessionId: 'other', messages: ['Other conversation'] };
        } }, new AbortController().signal);
        uncorrelated.watch(event => events.push(event));
        await uncorrelated.send(input);
        expect(events).toMatchObject([{ kind: 'input-custody-unknown' }]);
    });
});
