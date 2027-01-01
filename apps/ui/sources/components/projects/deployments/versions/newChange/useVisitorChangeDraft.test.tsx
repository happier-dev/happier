import { afterEach, expect, it, vi } from 'vitest';

import { createNewSessionComposerDocumentOwner } from '@/components/sessions/composer/newSessionComposerDocumentOwner';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { resolveCurrentUiContextAttachmentSeed } from '@/components/sessions/new/attachments/currentUiContextAttachmentSeed';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { listNewSessionDraftProjections, resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { useVisitorChangeDraft, useVisitorChangeDrafts, type VisitorChangeDraftInput } from './useVisitorChangeDraft';

const scope = { serverId: 'visitor-home', accountId: 'visitor-account' };
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const input: VisitorChangeDraftInput = {
    projectSourceId: 'website', environmentId: 'staging', purpose: 'versions',
    page: { address: 'https://staging.example.test/pricing', path: '/pricing', title: 'Pricing' },
    versions: 2, wish: 'Make billing clearer',
};
let home: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;

async function setup(activeScope = scope) {
    const serverUrl = `https://${activeScope.serverId}`;
    await homes.addHome({ name: 'Visitor authoring', serverUrl, accountId: activeScope.accountId, currentAccount: true });
    home = await activateStorageAccountScope(activeScope);
    publishAppliedActiveServerSnapshot({ serverId: activeScope.serverId, serverUrl, generation: 1 });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        { id: 'target', serverId: activeScope.serverId, machineId: 'work-computer', rootPath: '/work/site',
            createdAtMs: 1, source: { sourceId: 'website', revision: 1 } },
        { id: 'other', serverId: activeScope.serverId, machineId: 'other-computer', rootPath: '/work/other',
            createdAtMs: 1, source: { sourceId: 'different-source', revision: 1 } },
    ] });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account lifetime');
    return lifetime;
}

afterEach(async () => {
    await standardCleanup();
    home?.dispose();
    resetSessionDraftRepositoryForTests();
    await homes.reset();
});

it('reopens the edited Project draft for the same page in the wizard and updates its version instructions', async () => {
    const wizardScope = { ...scope, accountId: 'wizard-visitor-account' };
    const lifetime = await setup(wizardScope);
    const wizard = await renderHook(useVisitorChangeDrafts, { initialProps: lifetime });
    const mountComposer = (accountLifetime: ServerAccountScopeLifetime, task: VisitorChangeDraftInput) =>
        renderHook(() => useVisitorChangeDraft(accountLifetime, task, wizard.getCurrent()));
    const hook = await mountComposer(lifetime, input);
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    const ready = hook.getCurrent();
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready' || typeof ready.params.draftId !== 'string') throw new Error('Expected the seeded draft');
    const draftId = ready.params.draftId;
    expect(ready.params).toMatchObject({ machineId: 'work-computer', spawnServerId: scope.serverId, draftAfterSend: 'open' });
    const read = () => readNewSessionDraftFromRepository({ scope: wizardScope, draftId });
    expect(read()).toMatchObject({ input: input.wish, selectedPath: '/work/site',
        authoringOrigin: { workspace: { workspaceId: 'target' } } });
    const seed = read()?.composerAttachmentSeeds?.[0];
    expect(seed && resolveCurrentUiContextAttachmentSeed(seed)).toMatchObject({
        presentation: { label: 'Pricing' }, value: { detail: { address: input.page?.address } },
    });
    const instructions = read()?.instructionsDraft?.markdown ?? '';
    const visitorTest = instructions.match(/`visitorTest`[^`]*`(\{[^\n]+?\})`/)?.[1];
    expect(visitorTest && JSON.parse(visitorTest)).toEqual({
        key: expect.any(String),
        environment: { serverId: scope.serverId, projectSourceId: input.projectSourceId, environmentId: input.environmentId },
        pageAddress: input.page!.address,
    });
    expect(instructions).toContain('alternative designs');
    expect(instructions).toContain('original is separate');
    expect(instructions).toContain('wait for the person to choose Build these');
    expect(instructions).toContain('2 designs');
    expect(read()?.instructionsDraft?.markdown).toContain('happier.design/actions/panel/start');
    const editor = createNewSessionComposerDocumentOwner({ scope: wizardScope, ref: { kind: 'newSession', instanceId: draftId } });
    editor.replaceDocument({ ...editor.read().document, text: 'Keep my edited prompt' });
    await hook.unmount();

    const otherPage = await mountComposer(lifetime, {
        ...input, page: { address: 'https://staging.example.test/about', path: '/about', title: 'About' },
    });
    await vi.waitFor(() => expect(otherPage.getCurrent().status).toBe('ready'));
    const otherPageDraft = otherPage.getCurrent();
    if (otherPageDraft.status !== 'ready' || typeof otherPageDraft.params.draftId !== 'string') throw new Error('Expected the other page draft');
    expect(otherPageDraft.params.draftId).not.toBe(draftId);
    await otherPage.unmount();

    const reopened = await mountComposer(lifetime, { ...input, versions: 4 });
    expect(reopened.getCurrent()).toMatchObject({ status: 'ready', params: { draftId } });
    expect(editor.read().document.text).toBe('Keep my edited prompt');
    expect(read()?.instructionsDraft?.markdown).toContain('4 designs');
    expect(read()?.composerAttachmentSeeds).toHaveLength(1);
    await reopened.unmount();

    home?.dispose();
    const otherScope = { ...scope, accountId: 'other-visitor-account' };
    const otherLifetime = await setup(otherScope);
    const staleHolder = await mountComposer(otherLifetime, input);
    expect(staleHolder.getCurrent()).toEqual({ status: 'unavailable', code: 'host_retired' });
    await staleHolder.unmount();
    const absentHolder = await renderHook(() => useVisitorChangeDraft(otherLifetime, input, null));
    expect(absentHolder.getCurrent()).toEqual({ status: 'unavailable', code: 'host_retired' });
    await absentHolder.unmount();

    await wizard.rerender(otherLifetime);
    const otherAccount = await mountComposer(otherLifetime, input);
    await vi.waitFor(() => expect(otherAccount.getCurrent().status).toBe('ready'));
    const otherDraft = otherAccount.getCurrent();
    if (otherDraft.status !== 'ready' || typeof otherDraft.params.draftId !== 'string') throw new Error('Expected the other Account draft');
    expect(otherDraft.params.draftId).not.toBe(draftId);
    expect(readNewSessionDraftFromRepository({ scope: otherScope, draftId: otherDraft.params.draftId })?.input).toBe(input.wish);
});

it.each(['flag', 'value'] as const)('seeds a %s task without a page or rollout effect', async (purpose) => {
    const lifetime = await setup();
    const hook = await renderHook(() => useVisitorChangeDraft(lifetime, { ...input, purpose, page: null, versions: null }));
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    const ready = hook.getCurrent();
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready' || typeof ready.params.draftId !== 'string') throw new Error('Expected the seeded draft');
    const draft = readNewSessionDraftFromRepository({ scope, draftId: ready.params.draftId });
    expect(draft?.input).toBe(input.wish);
    expect(draft?.composerAttachmentSeeds ?? []).toHaveLength(0);
    expect(draft?.postCreateAction).toBeUndefined();
    for (const instruction of ['staging', 'variant(key, original)', 'deployment.version.save', 'pull request', 'the opened expectedRevision, omitting serving']) {
        expect(draft?.instructionsDraft?.markdown).toContain(instruction);
    }
});

it('refuses to open after the Account lifetime ends', async () => {
    const lifetime = await setup();
    home?.dispose();
    const hook = await renderHook(() => useVisitorChangeDraft(lifetime, input));
    await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ status: 'unavailable', code: 'host_retired' }));
});

it('keeps an untouched page seed and its instructions out of Drafts, then keeps a real edit', async () => {
    const lifetime = await setup();
    const hook = await renderHook<ReturnType<typeof useVisitorChangeDraft>, VisitorChangeDraftInput | null>(
        next => useVisitorChangeDraft(lifetime, next), { initialProps: input });
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    const ready = hook.getCurrent();
    if (ready.status !== 'ready' || typeof ready.params.draftId !== 'string') throw new Error('Expected the seeded draft');
    const draftId = ready.params.draftId;
    await hook.rerender({ ...input, versions: 3 });
    expect(listNewSessionDraftProjections(scope)).toHaveLength(0);
    expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ input: input.wish,
        instructionsDraft: { markdown: expect.stringContaining('3 designs') } });

    const editor = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } });
    editor.replaceDocument({ ...editor.read().document, text: 'Keep my edited prompt' });
    await hook.rerender(null);
    expect(listNewSessionDraftProjections(scope).map(draft => draft.draftId)).toEqual([draftId]);
});

it('rewrites the same draft when the visitor delivery choice changes', async () => {
    const lifetime = await setup();
    const hook = await renderHook((next: VisitorChangeDraftInput) => useVisitorChangeDraft(lifetime, next), { initialProps: input });
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    const ready = hook.getCurrent();
    if (ready.status !== 'ready' || typeof ready.params.draftId !== 'string') throw new Error('Expected the seeded draft');
    const draftId = ready.params.draftId;
    const markdown = () => readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft?.markdown;
    expect(markdown()).toContain('Happier’s script');
    await hook.rerender({ ...input, reach: 'page' });
    expect(hook.getCurrent()).toMatchObject({ params: { draftId } });
    expect(markdown()).toContain('"reach":"page"');
    await hook.rerender({ ...input, reach: 'release' });
    expect(markdown()).toContain('"reach":"release"');
});
