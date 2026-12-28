/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { renderHook, act, createDeferred, standardCleanup } = await import('@/dev/testkit');
const { useSessionScmDraft } = await import('./useSessionScmDraft');
const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

const snapshot = { repo: { rootPath: '/repo' }, branch: { head: 'feature', detached: false } };

afterEach(async () => { standardCleanup(); await homes.reset(); });

describe('mounted Session SCM drafts', () => {
    it('publishes an admitted description result identity change while preserving equal draft projections', async () => {
        const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://scm-draft-identity.example.test', accountId: 'draft-account' });
        const hook = await renderHook(() => useSessionScmDraft({ sessionId: 'draft-session', serverId, snapshot }));
        await act(async () => hook.getCurrent().setPullRequest({ title: '', body: '', draft: false, base: 'dev',
            bodyDraft: { key: 'same-comparison', attempt: { bodyAtRequest: '', baselineResultId: null,
                baselineRevision: null, started: true, resultId: 'admitted-description' }, candidate: null } }));
        const previous = hook.getCurrent().draft;
        await act(async () => hook.getCurrent().setPullRequest(current => current?.bodyDraft?.attempt ? { ...current,
            bodyDraft: { ...current.bodyDraft, attempt: { ...current.bodyDraft.attempt } } } : current));
        expect(hook.getCurrent().draft).toBe(previous);
        await act(async () => hook.getCurrent().setPullRequest(current => current?.bodyDraft?.attempt ? { ...current,
            bodyDraft: { ...current.bodyDraft, attempt: { ...current.bodyDraft.attempt, resultId: 'reconciled-description' } } } : current));
        expect(hook.getCurrent().draft.pullRequest?.bodyDraft?.attempt?.resultId).toBe('reconciled-description');
    });
    it('keeps the pending description and late arrival across placements without losing intervening text', async () => {
        const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://scm-draft.example.test', accountId: 'draft-account' });
        const input = { sessionId: 'draft-session', serverId, snapshot };
        const sidebar = await renderHook(() => useSessionScmDraft(input));
        const key = JSON.stringify(['/repo', 'feature', 'dev']);
        await act(async () => sidebar.getCurrent().setPullRequest({ title: 'Describe the changes', body: '', draft: true, base: 'dev',
            bodyDraft: { key, attempt: { bodyAtRequest: '', baselineResultId: 'earlier-result', baselineRevision: 1, started: null }, candidate: null } }));
        const received = createDeferred<string>();
        const writeArrival = sidebar.getCurrent().setPullRequest;
        const pending = received.promise.then(candidate => writeArrival(current => current ? { ...current,
            bodyDraft: { key, attempt: null, candidate } } : null));
        await sidebar.unmount();
        const details = await renderHook(() => useSessionScmDraft(input));
        expect(details.getCurrent().draft.pullRequest?.bodyDraft?.attempt?.started).toBeNull();
        await act(async () => details.getCurrent().setPullRequest(current => current ? { ...current, body: 'My notes' } : null));
        await act(async () => { received.resolve('Generated description'); await pending; });
        expect(details.getCurrent().draft.pullRequest).toMatchObject({ title: 'Describe the changes', body: 'My notes', draft: true,
            bodyDraft: { key, attempt: null, candidate: 'Generated description' } });
        await details.unmount();
        const movedBack = await renderHook(() => useSessionScmDraft(input));
        expect(movedBack.getCurrent().draft.pullRequest?.bodyDraft?.candidate).toBe('Generated description');
        const otherSession = await renderHook(() => useSessionScmDraft({ ...input, sessionId: 'another-session' }));
        expect(otherSession.getCurrent().draft.pullRequest).toBeNull();
    });
    it('keeps pull request drafts across checkout changes, reload, late writes, and clearing', async () => {
        const serverId = await homes.addHome({ name: 'Draft Home', serverUrl: 'https://scm-draft-branches.example.test', accountId: 'draft-account' });
        const target = (head: string | null, rootPath = '/repo') => ({
            sessionId: 'draft-session', serverId,
            snapshot: { repo: { rootPath }, branch: { head, detached: head === null, headOid: 'a'.repeat(40) } },
        });
        const a = target('topic/a');
        const b = target('topic/b');
        const hook = await renderHook((input: ReturnType<typeof target>) => useSessionScmDraft(input), { initialProps: a });
        const read = () => hook.getCurrent().draft.pullRequest;
        const write = async (title: string) => {
            await act(async () => hook.getCurrent().setPullRequest({ title, body: title + ' body', draft: false, base: 'main' }));
        };
        await write('First');
        const writeA = hook.getCurrent().setPullRequest;
        const received = createDeferred<string>();
        const pending = received.promise.then(body => writeA(current => current ? { ...current, body } : null));
        await hook.rerender(b);
        expect.soft(read()).toBeNull();
        await write('Second');
        await act(async () => { received.resolve('Generated body'); await pending; });
        expect.soft(read()).toMatchObject({ title: 'Second', body: 'Second body' });
        await hook.rerender(a);
        expect.soft(read()).toMatchObject({ title: 'First', body: 'Generated body' });
        await hook.unmount();

        resetSessionDraftRepositoryForTests();
        const reopened = await renderHook((input: ReturnType<typeof target>) => useSessionScmDraft(input), { initialProps: b });
        const current = () => reopened.getCurrent().draft.pullRequest;
        expect.soft(current()?.title).toBe('Second');
        await reopened.rerender(a);
        expect.soft(current()?.title).toBe('First');
        const clearA = reopened.getCurrent().setPullRequest;
        await reopened.rerender(b);
        await act(async () => clearA(null));
        expect.soft(current()?.title).toBe('Second');
        await reopened.rerender(a);
        expect.soft(current()).toBeNull();

        for (const checkout of [target(null), target('topic/renamed'), target('topic/b', '/other-repo'), target('topic/' + 'long'.repeat(44), '/nested'.repeat(24))]) {
            await reopened.rerender(checkout);
            expect.soft(current()).toBeNull();
            await act(async () => reopened.getCurrent().setPullRequest({ title: 'New draft', body: '', draft: false, base: 'main' }));
            await reopened.rerender(b);
            expect.soft(current()?.title).toBe('Second');
            await reopened.rerender(checkout);
            expect.soft(current()?.title).toBe('New draft');
        }
    });
});
