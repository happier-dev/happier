import { describe, expect, it, vi } from 'vitest';
import { parsePluginHostActionInvocation } from '@happier-dev/plugin-sdk/actions';
import { resolveTriageFailedCheckSession, runTriageCommentFix, runTriageFailedCheckFix } from './failedCheckFix.js';

const failure = {
    repository: 'forge/acme/widget',
    pullRequestNumber: 23,
    head: 'failed-head',
    checks: [
        { id: 'check-2', name: 'Checkout', link: 'https://example.test/run/2', excerpt: 'Expected one item' },
        { id: 'check-1', name: 'Compile', link: 'https://example.test/run/1' },
    ],
};

describe('Triage Fix for pull request comments', () => {
    const fix = {
        repository: 'forge/acme/widget', repositoryLabel: 'acme/widget', pullRequestNumber: 23, head: 'commented-head', words: 'Please fix these.',
        comments: [
            { id: 'thread-1', author: 'maya', text: 'Report bytes per file.', path: 'src/pump.ts', line: 42, link: 'https://example.test/pull/23#1' },
            { id: 'thread-2', author: 'lint', authorIsBot: true, text: 'Unused import.' },
        ],
    };

    it('sends the chosen comments in one message with their place, head and words, and a repeated press arrives once', async () => {
        const execute = vi.fn(async (_id: 'session.message.send', _raw: unknown) => ({ status: 'accepted' as const, localId: 'message-id' }));
        const target = { sessionId: 'maker', working: false };
        expect(await runTriageCommentFix({ fix, target, execute })).toEqual({ kind: 'sent' });
        expect(execute).toHaveBeenCalledTimes(1);
        const sent = execute.mock.calls[0]?.[1];
        expect(() => parsePluginHostActionInvocation('session.message.send', sent)).not.toThrow();
        expect(sent).toMatchObject({
            sessionId: 'maker',
            message: expect.stringMatching(/src\/pump\.ts:42[\s\S]*commented-head[\s\S]*Report bytes per file\.[\s\S]*Unused import\./),
            forgeEvidence: { v: 1, items: [
                { source: { kind: 'pullRequest', url: 'https://example.test/pull/23#1' }, author: { kind: 'person', label: 'maya' } },
                { author: { kind: 'bot', label: 'lint' } },
            ] },
        });
        expect(sent).toMatchObject({ message: expect.stringContaining('Please fix these.') });
        await runTriageCommentFix({ fix: { ...fix, comments: [...fix.comments].reverse() }, target, execute });
        const key = (call: number) => (execute.mock.calls[call]?.[1] as { idempotencyKey: string }).idempotencyKey;
        expect(key(1)).toBe(key(0));
        await runTriageCommentFix({ fix: { ...fix, words: 'Only the first one.' }, target, execute });
        expect(key(2)).not.toBe(key(0));
    });

    it('lets the person choose who fixes them while no Session is behind the pull request', async () => {
        const execute = vi.fn();
        expect(await runTriageCommentFix({ fix, target: null, execute })).toEqual({ kind: 'choiceNeeded', seed: 'Please fix these.' });
        expect(execute).not.toHaveBeenCalled();
    });
});

describe('Triage failed-check Fix', () => {
    it('prefers the bound Task attempt and refuses to guess from link order or partial coverage', () => {
        expect(resolveTriageFailedCheckSession({ taskAttemptSessionIds: ['task-session'], linkedSessionIds: ['a', 'b'] })).toBe('task-session');
        expect(resolveTriageFailedCheckSession({ taskAttemptSessionIds: [], linkedSessionIds: ['a'] })).toBe('a');
        expect(resolveTriageFailedCheckSession({ taskAttemptSessionIds: [], linkedSessionIds: ['b', 'a'] })).toBeNull();
        expect(resolveTriageFailedCheckSession({ taskAttemptSessionIds: [], linkedSessionIds: null })).toBeNull();
        expect(resolveTriageFailedCheckSession({ taskAttemptSessionIds: ['a', 'b'], linkedSessionIds: ['a'] })).toBeNull();
    });

    it('sends one ordinary message for several failures, and reuses the identity in any row order', async () => {
        const execute = vi.fn(async (_id: 'session.message.send', _raw: unknown) => ({
            status: 'accepted' as const,
            localId: 'message-id',
        }));
        const target = { sessionId: 'maker', working: true };
        expect(await runTriageFailedCheckFix({ failure, target, execute })).toEqual({ kind: 'atWork' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(() => parsePluginHostActionInvocation('session.message.send', execute.mock.calls[0]?.[1])).not.toThrow();
        expect(execute.mock.calls[0]?.[1]).toEqual({
            sessionId: 'maker',
            idempotencyKey: expect.any(String),
            forgeEvidence: { v: 1, items: [{ source: { kind: 'pullRequest', label: 'Failed pull request checks' }, author: { kind: 'unknown' },
                text: expect.stringContaining('Expected one item') }] },
            message: expect.stringMatching(/failed-head[\s\S]*Compile[\s\S]*run\/1[\s\S]*Checkout[\s\S]*run\/2[\s\S]*Expected one item/),
        });
        await runTriageFailedCheckFix({ failure: { ...failure, checks: [...failure.checks].reverse() }, target, execute });
        expect(execute.mock.calls[1]?.[1]).toEqual(execute.mock.calls[0]?.[1]);
        await runTriageFailedCheckFix({ failure: { ...failure, head: 'different-head' }, target, execute });
        expect(execute.mock.calls[2]?.[1]).not.toMatchObject({ idempotencyKey: (execute.mock.calls[0]?.[1] as { idempotencyKey: string }).idempotencyKey });
    });

    it('seeds the same check facts when the destination is missing or refuses this requester', async () => {
        const execute = vi.fn(async () => ({ status: 'rejected' as const, code: 'session_input_unauthorized' as const }));
        const noLink = await runTriageFailedCheckFix({ failure, target: null, execute });
        expect(noLink).toMatchObject({ kind: 'choiceNeeded', seed: expect.stringContaining('Expected one item') });
        expect(execute).not.toHaveBeenCalled();
        const refused = await runTriageFailedCheckFix({ failure, target: { sessionId: 'shared', working: false }, execute });
        expect(refused).toMatchObject({ ...noLink, reason: 'session_input_unauthorized' });
    });

    it('says the checks are with the Session when an earlier press sent them with less of their output', async () => {
        const execute = vi.fn(async () => ({ status: 'rejected' as const, code: 'session_input_idempotency_conflict' as const }));
        expect(await runTriageFailedCheckFix({ failure, target: { sessionId: 'shared', working: false }, execute })).toEqual({ kind: 'sent' });
        expect(await runTriageFailedCheckFix({ failure, target: { sessionId: 'shared', working: true }, execute })).toEqual({ kind: 'atWork' });
    });

    it('preserves the typed uncertain result without starting work elsewhere', async () => {
        const execute = vi.fn(async () => ({ status: 'outcomeUnknown' as const, localId: 'possibly-sent', code: 'receipt_unavailable' }));
        expect(await runTriageFailedCheckFix({ failure, target: { sessionId: 'maker', working: false }, execute }))
            .toEqual({ kind: 'failed', reason: 'receipt_unavailable', delivery: 'unknown' });
    });
});
