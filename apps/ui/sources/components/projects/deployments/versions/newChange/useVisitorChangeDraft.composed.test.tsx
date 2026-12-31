import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, applyProjectAccountRowsFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { subscribePresentationNotices } from '@/components/sessions/presentation/presentationNotices';

// Navigation and Home transport are boundaries; Action policy and draft writes remain real.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const dialog = vi.hoisted(() => ({ confirm: vi.fn<() => Promise<boolean>>() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: dialog }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storageStore');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { useVisitorChangeDraft } = await import('./useVisitorChangeDraft');
const { openSessionAuthoringAction } = await import('@/sync/ops/actions/sessionAuthoringActions');

beforeEach(() => { dialog.confirm.mockReset().mockResolvedValue(false); });
afterEach(async () => {
    await standardCleanup();
    resetSessionDraftRepositoryForTests();
    await homes.reset();
});

async function prepareVisitor() {
    const serverUrl = 'https://visitor-authoring.test';
    const scope = { serverId: await homes.addHome({ name: 'Visitor authoring', serverUrl,
        accountId: 'visitor-author', currentAccount: true }), accountId: 'visitor-author' };
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl, generation: 1 });
    storage.getState().activateProfileScope(scope);
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        { id: 'website-checkout', serverId: scope.serverId, machineId: 'work-computer', rootPath: '/work/site',
            createdAtMs: 1, source: { sourceId: 'website', revision: 1 } },
    ] });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Account lifetime');
    return { scope, lifetime, input: { projectSourceId: 'website', environmentId: 'staging', purpose: 'versions' as const,
        page: { address: 'https://staging.example.test/pricing', path: '/pricing', title: 'Pricing' },
        versions: 2, wish: 'Make billing clearer' } };
}

it('admits a visitor draft through the authoring Action and carries a disabled refusal to the composer', async () => {
    const { scope, lifetime, input } = await prepareVisitor();
    const allowed = await renderHook(() => useVisitorChangeDraft(lifetime, input));
    await vi.waitFor(() => expect(allowed.getCurrent().status).toBe('ready'));
    const ready = allowed.getCurrent();
    if (ready.status !== 'ready' || typeof ready.params.draftId !== 'string') throw new Error('Expected an admitted draft');
    expect(readNewSessionDraftFromRepository({ scope, draftId: ready.params.draftId }))
        .toMatchObject({ input: input.wish, selectedPath: '/work/site' });
    await allowed.unmount();

    await homes.setActionPolicy(scope.serverId, 'session.authoring.open', 'ui', 'off');
    const refused = await renderHook(() => useVisitorChangeDraft(lifetime, {
        ...input, page: { address: 'https://staging.example.test/about', path: '/about', title: 'About' },
    }));
    await vi.waitFor(() => expect(refused.getCurrent()).toEqual({ status: 'unavailable', code: 'action_disabled' }));
});

it('keeps one admitted visitor draft when an unrelated render occurs during approval', async () => {
    const { scope, lifetime, input } = await prepareVisitor();
    await homes.requireUiApproval(scope.serverId, 'session.authoring.open');
    const answer = createDeferred<boolean>();
    dialog.confirm.mockImplementation(() => answer.promise);
    try {
        const hook = await renderHook(() => useVisitorChangeDraft(lifetime, { ...input, page: { ...input.page } }));
        await vi.waitFor(() => expect(dialog.confirm).toHaveBeenCalledTimes(1));
        expect(hook.getCurrent()).toEqual({ status: 'opening' });
        await hook.rerender();
        expect(dialog.confirm).toHaveBeenCalledTimes(1);
        await act(async () => { answer.resolve(true); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        const ready = hook.getCurrent();
        if (ready.status !== 'ready' || typeof ready.params.draftId !== 'string') throw new Error('Expected the admitted draft');
        expect(readNewSessionDraftFromRepository({ scope, draftId: ready.params.draftId }))
            .toMatchObject({ input: input.wish, selectedPath: '/work/site' });
        expect(dialog.confirm).toHaveBeenCalledTimes(1);
    } finally { answer.resolve(false); }
});

it('does not re-admit a refused visitor request on an unrelated render but admits a new page', async () => {
    const { scope, lifetime, input } = await prepareVisitor();
    await homes.setActionPolicy(scope.serverId, 'session.authoring.open', 'ui', 'off');
    const notices = vi.fn();
    onTestFinished(subscribePresentationNotices(notices));
    const hook = await renderHook((address: string) => useVisitorChangeDraft(lifetime,
        { ...input, page: { ...input.page, address } }), { initialProps: input.page.address });
    await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ status: 'unavailable', code: 'action_disabled' }));
    expect(notices).toHaveBeenCalledTimes(1);
    await hook.rerender();
    expect(notices).toHaveBeenCalledTimes(1);
    await hook.rerender('https://staging.example.test/about');
    await vi.waitFor(() => expect(notices).toHaveBeenCalledTimes(2));
    expect(hook.getCurrent()).toEqual({ status: 'unavailable', code: 'action_disabled' });
});

it('preserves the admitted typed refusal when the outcome presenter fails', async () => {
    const { scope, lifetime, input } = await prepareVisitor();
    await homes.setActionPolicy(scope.serverId, 'session.authoring.open', 'ui', 'off');
    onTestFinished(subscribePresentationNotices(() => { throw new Error('Private presenter failure'); }));
    await expect(openSessionAuthoringAction({ seed: { prompt: input.wish } }, lifetime))
        .resolves.toEqual({ kind: 'refused', errorCode: 'action_disabled' });
    const hook = await renderHook(() => useVisitorChangeDraft(lifetime, input));
    await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ status: 'unavailable', code: 'action_disabled' }));
});
