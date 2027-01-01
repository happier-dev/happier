import { describe, expect, it } from 'vitest';

import { resolveSessionComposerSend, sendsSessionComposerMessage } from './resolveSessionComposerSend';

describe('resolveSessionComposerSend', () => {
    it('recognizes Plan-first text without taking over escaping, longer words or existing commands', () => {
        const resolve = (input: string) => resolveSessionComposerSend({ input, executionRunsEnabled: true, goalControlsAvailable: true });
        expect(resolve('/swarm prepare the winter sale')).toEqual({ kind: 'planFirst', text: 'prepare the winter sale' });
        expect(resolve('  /crew\tplan the rest  ')).toEqual({ kind: 'planFirst', text: 'plan the rest' });
        expect(resolve('/swarm  ')).toEqual({ kind: 'noop' });
        expect(resolve('//crew x')).toEqual({ kind: 'send', text: '/crew x' });
        expect(resolve('/crewmate x')).toEqual({ kind: 'send', text: '/crewmate x' });
        expect(resolve('/goal')).toEqual({ kind: 'goal', command: 'open' });
    });

    it('preserves both declared and advertised Agent commands', () => {
        expect(resolveSessionComposerSend({ input: '/swarm native', executionRunsEnabled: false, agentId: 'antigravity' }))
            .toEqual({ kind: 'send', text: '/swarm native' });
        expect(resolveSessionComposerSend({ input: '/crew native', executionRunsEnabled: false, agentCommands: [{ command: 'crew' }] }))
            .toEqual({ kind: 'send', text: '/crew native' });
    });

    it('leaves a same-name saved prompt in charge of its token', () => {
        expect(resolveSessionComposerSend({
            input: '/crew notes',
            executionRunsEnabled: true,
            promptInvocationsV1: {
                v: 1,
                entries: [{
                    id: 'crew-template', token: '/crew', title: 'Crew notes',
                    target: { kind: 'doc', artifactId: 'crew-doc' },
                    behavior: 'insert', allowArgs: true, availableIn: 'global',
                }],
            },
        })).toMatchObject({ kind: 'template', invocationId: 'crew-template', rest: 'notes' });
    });

    it('combines approval redirection only with input that sends to the main conversation', () => {
        const promptInvocationsV1 = { v: 1 as const, entries: [{
            id: 'template', token: '/draft', title: 'Draft', target: { kind: 'doc' as const, artifactId: 'draft' },
            behavior: 'insert' as const, allowArgs: false, availableIn: 'global' as const,
        }] };
        const read = (input: string) => sendsSessionComposerMessage(resolveSessionComposerSend({
            input, executionRunsEnabled: true, goalControlsAvailable: true, promptInvocationsV1,
        }));

        expect(['/btw What is still running?', '/goal pause', '/compact', '/draft'].map(read))
            .toEqual([false, false, false, false]);
        expect(['Change the command', '//btw send this as text'].map(read)).toEqual([true, true]);
    });

    it('uses the continuation prompt only for blank input, preserving authored text and commands', () => {
        for (const input of ['', ' \n\t ']) {
            expect(resolveSessionComposerSend({ input, executionRunsEnabled: true, emptyInputFallback: 'Continue' }))
                .toEqual({ kind: 'send', text: 'Continue' });
            expect(resolveSessionComposerSend({ input, executionRunsEnabled: true }))
                .toEqual({ kind: 'send', text: input });
        }
        expect(resolveSessionComposerSend({ input: '  do this instead  ', executionRunsEnabled: true, emptyInputFallback: 'Continue' }))
            .toEqual({ kind: 'send', text: '  do this instead  ' });
        expect(resolveSessionComposerSend({ input: '//', executionRunsEnabled: true, emptyInputFallback: 'Continue' }))
            .toEqual({ kind: 'noop' });
    });

    it('preserves the selected invocation target Home through composer admission', () => {
        const promptInvocationsV1 = { v: 1 as const, entries: [{ id: 'foreign', token: '/foreign', title: 'Foreign',
            target: { kind: 'doc' as const, artifactId: 'same-id', serverId: 'bravo' },
            behavior: 'insert' as const, allowArgs: false, availableIn: 'global' as const }] };
        expect(resolveSessionComposerSend({ input: '/foreign', executionRunsEnabled: true, promptInvocationsV1 }))
            .toMatchObject({ kind: 'template', targetArtifactId: 'same-id', targetServerId: 'bravo' });
    });
    it('admits session-only invocations only for an addressed session', () => {
        const promptInvocationsV1 = { v: 1 as const, entries: [{ id: 'local', token: '/local', title: 'Local', target: { kind: 'doc' as const, artifactId: 'doc' }, behavior: 'insert' as const, allowArgs: false, availableIn: 'session_only' as const }] };
        expect(resolveSessionComposerSend({ input: '/local', executionRunsEnabled: true, promptInvocationsV1, sessionId: null })).toEqual({ kind: 'send', text: '/local' });
        expect(resolveSessionComposerSend({ input: '/local', executionRunsEnabled: true, promptInvocationsV1, sessionId: 'session' })).toMatchObject({ kind: 'template', invocationId: 'local' });
    });
    it('passes through normal input unchanged', () => {
        expect(resolveSessionComposerSend({ input: 'hello', executionRunsEnabled: true })).toEqual({
            kind: 'send',
            text: 'hello',
        });
    });

    it.each(['\n', '\t'])('routes a side question separated by %j away from the main conversation', (separator) => {
        const input = `/btw${separator}What is still running?`;
        const resolve = (text: string) => resolveSessionComposerSend({ input: text, executionRunsEnabled: true });
        const question = resolve(input);
        expect(question).toMatchObject({ kind: 'action', rest: 'What is still running?' });
        expect(sendsSessionComposerMessage(question)).toBe(false);
        expect(resolve(`/${input}`)).toEqual({ kind: 'send', text: input });
    });

    it('treats // as an escape hatch that sends a slash command through unchanged', () => {
        expect(resolveSessionComposerSend({ input: '//h.review do it', executionRunsEnabled: true })).toEqual({
            kind: 'send',
            text: '/h.review do it',
        });
    });

    it('returns noop for empty // escape', () => {
        expect(resolveSessionComposerSend({ input: '//', executionRunsEnabled: true })).toEqual({ kind: 'noop' });
        expect(resolveSessionComposerSend({ input: '   //   ', executionRunsEnabled: true })).toEqual({ kind: 'noop' });
    });

    it('does not intercept /clear (it should be forwarded to the daemon as a normal message)', () => {
        expect(resolveSessionComposerSend({ input: '/clear', executionRunsEnabled: true })).toEqual({
            kind: 'send',
            text: '/clear',
        });
    });

    it('intercepts /goal complete as a client-side goal status command', () => {
        expect(resolveSessionComposerSend({
            input: '/goal complete',
            executionRunsEnabled: true,
            goalControlsAvailable: true,
        })).toEqual({
            kind: 'goal',
            command: 'complete',
        });
    });

    it('keeps an addressed /goal set out of the conversation when Goal controls are unavailable', () => {
        expect(resolveSessionComposerSend({
            input: '/goal set Verify the checkout',
            sessionId: 'session',
            executionRunsEnabled: true,
            goalControlsAvailable: false,
        })).toEqual({ kind: 'goal', command: 'set', objective: 'Verify the checkout' });
    });

    it('passes /goal through to the Agent when local goal controls are unavailable', () => {
        expect(resolveSessionComposerSend({
            input: '/goal clear',
            executionRunsEnabled: true,
            goalControlsAvailable: false,
        })).toEqual({
            kind: 'send',
            text: '/goal clear',
        });
    });

    it('fails closed when a caller omits goal-control availability', () => {
        expect(resolveSessionComposerSend({ input: '/goal clear', executionRunsEnabled: true })).toEqual({
            kind: 'send',
            text: '/goal clear',
        });
    });

    it('intercepts configured template tokens', () => {
        const resolved = resolveSessionComposerSend({
            input: '/foo bar',
            executionRunsEnabled: true,
            promptInvocationsV1: {
                v: 1,
                entries: [
                    {
                        id: 't1',
                        token: '/foo',
                        title: 'Foo template',
                        target: { kind: 'doc', artifactId: 'a1' },
                        behavior: 'insert',
                        allowArgs: true,
                        availableIn: 'global',
                    },
                ],
            },
        });

        expect(resolved).toEqual({
            kind: 'template',
            invocationId: 't1',
            token: '/foo',
            title: 'Foo template',
            targetArtifactId: 'a1',
            behavior: 'insert',
            allowArgs: true,
            rest: 'bar',
        });
    });

    it('preserves insert-on-send behavior for configured template tokens', () => {
        const resolved = resolveSessionComposerSend({
            input: '/foo',
            executionRunsEnabled: true,
            promptInvocationsV1: {
                v: 1,
                entries: [
                    {
                        id: 't1',
                        token: '/foo',
                        title: 'Foo template',
                        target: { kind: 'doc', artifactId: 'a1' },
                        behavior: 'insert_on_send',
                        allowArgs: false,
                        availableIn: 'global',
                    },
                ],
            },
        });

        expect(resolved).toMatchObject({
            kind: 'template',
            invocationId: 't1',
            behavior: 'insert_on_send',
        });
    });

    it('does not intercept templates with args when allowArgs=false', () => {
        const resolved = resolveSessionComposerSend({
            input: '/foo bar',
            executionRunsEnabled: true,
            promptInvocationsV1: {
                v: 1,
                entries: [
                    {
                        id: 't1',
                        token: '/foo',
                        title: 'Foo template',
                        target: { kind: 'doc', artifactId: 'a1' },
                        behavior: 'insert',
                        allowArgs: false,
                        availableIn: 'global',
                    },
                ],
            },
        });

        expect(resolved).toEqual({
            kind: 'send',
            text: '/foo bar',
        });
    });

    it('expands built-in prompt tokens before user template invocations', () => {
        const resolved = resolveSessionComposerSend({
            input: '/happier-diagnose daemon is stuck',
            executionRunsEnabled: true,
            promptInvocationsV1: {
                v: 1,
                entries: [
                    {
                        id: 't1',
                        token: '/happier-diagnose',
                        title: 'Shadow template',
                        target: { kind: 'doc', artifactId: 'a1' },
                        behavior: 'insert',
                        allowArgs: true,
                        availableIn: 'global',
                    },
                ],
            },
        });

        expect(resolved.kind).toBe('send');
        expect(resolved.kind === 'send' ? resolved.text : '').toContain('# Happier Diagnose');
        expect(resolved.kind === 'send' ? resolved.text : '').toContain('daemon is stuck');
    });

    it('intercepts /h.review into a review.start action when enabled', () => {
        expect(resolveSessionComposerSend({ input: '/h.review review this', executionRunsEnabled: true })).toEqual({
            kind: 'action',
            actionId: 'review.start',
            rest: 'review this',
        });
    });

    it('intercepts /review into a review.start action when enabled', () => {
        expect(resolveSessionComposerSend({ input: '/review review this', executionRunsEnabled: true })).toEqual({
            kind: 'action',
            actionId: 'review.start',
            rest: 'review this',
        });
    });

    it('intercepts /h.voice.reset as a client-only action', () => {
        expect(resolveSessionComposerSend({ input: '/h.voice.reset', executionRunsEnabled: true })).toEqual({
            kind: 'action',
            actionId: 'ui.voice_global.reset',
            rest: '',
        });
    });

    it('intercepts /h.runs as a client-only action', () => {
        expect(resolveSessionComposerSend({ input: '/h.runs', executionRunsEnabled: true })).toEqual({
            kind: 'action',
            actionId: 'execution.run.list',
            rest: '',
        });
    });

    it('does not intercept /h.review when disabled (passes through as a normal message)', () => {
        expect(resolveSessionComposerSend({ input: '/h.review review this', executionRunsEnabled: false })).toEqual({
            kind: 'send',
            text: '/h.review review this',
        });
    });

    it('does not intercept /review when disabled (passes through as a normal message)', () => {
        expect(resolveSessionComposerSend({ input: '/review review this', executionRunsEnabled: false })).toEqual({
            kind: 'send',
            text: '/review review this',
        });
    });
});
