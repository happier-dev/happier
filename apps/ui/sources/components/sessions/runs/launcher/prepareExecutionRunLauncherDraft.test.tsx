import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { deleteSessionDraft, executionRunLauncherDraftFieldPath, getSessionDraftSnapshot, readSessionLauncherDraftPreviewFromDraft, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { resolveSessionComposerSend } from '@/sync/domains/input/slashCommands/resolveSessionComposerSend';
import { executeSessionComposerResolution } from '@/sync/domains/input/slashCommands/executeSessionComposerResolution';
import { reviewQaStartSeed } from '@/components/reviews/reviewQaStartSeed';
import { readRetainedRunQaWords, useExecutionRunLauncherDraft } from './useExecutionRunLauncherDraft';
import { prepareExecutionRunLauncherDraft } from './prepareExecutionRunLauncherDraft';
import { useOpenExecutionRunLauncherDraft } from './useOpenExecutionRunLauncherDraft';
// The sheet is loaded at the first press; here it loads with the file, so no wait depends on how busy the computer is.
import './reviewExecutionRunLaunchSelection';
import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storageStore';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const scope = { serverId: 'seed-home', accountId: 'seed-account' };
afterEach(async () => { await standardCleanup(); resetSessionDraftRepositoryForTests(); });

/** The signed-in Account every start of this file belongs to. */
function activateAccount() {
    const previousScope = storage.getState().profileScope;
    const previousRuntime = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerSnapshot({ ...previousRuntime, serverId: scope.serverId }, true);
    storage.setState({ profileScope: scope });
    vi.mocked(Modal.show).mockClear();
    vi.mocked(Modal.hide).mockClear();
    return () => {
        storage.setState({ profileScope: previousScope });
        publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable);
    };
}

/** What the Session's Run QA sheet opens with, read through the form's own draft. */
async function readRunQaSteps(sessionId: string) {
    const form = await renderHook(() => useExecutionRunLauncherDraft({ lifetime: { scope, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) }, sessionId, draftKey: 'run-qa', createDefaultInput: () => ({}) }));
    const steps = form.getCurrent().actionInput.steps;
    await form.unmount();
    return steps;
}

it.each([undefined, 'Check keyboard focus.'])('hands /qa to the Run QA sheet and leaves every other unsent start alone (existing Review: %s)', async existingReviewText => {
    const sessionId = 's1';
    const address = { kind: 'session' as const, sessionId };
    const write = (patch: Parameters<typeof writeExistingSessionDraft>[0]['patch']) =>
        writeExistingSessionDraft({ scope, sessionId, patch });
    const input = '/qa Save and reload.';
    write({ text: input, executionRunLauncher: { key: 'plan', patch: { text: 'Keep my plan draft' } } });
    if (existingReviewText) write({ executionRunLauncher: { key: 'review', patch: { text: existingReviewText } } });
    const deletions: Promise<boolean>[] = [];
    const restore = activateAccount();
    const hook = await renderHook(() => useOpenExecutionRunLauncherDraft());
    const action = { execute: vi.fn() };
    expect(await executeSessionComposerResolution({
        resolved: resolveSessionComposerSend({ input, executionRunsEnabled: true, sessionId }),
        sessionId, accountScope: scope, agentId: 'claude', permissionMode: 'default',
        actionExecutor: action,
        setMessage: text => write({ text }),
        clearDraft: () => write({ text: '' }),
        clearSemanticDraftValues: () => {
            // The Session composer starts the repository deletion without awaiting storage.
            deletions.push(Promise.resolve().then(() => deleteSessionDraft({ scope, address })));
        },
        openExecutionRunDraft: hook.getCurrent(),
        trackMessageSent: vi.fn(), navigateToRuns: vi.fn(), modalAlert: vi.fn(),
    })).toBe(true);
    await Promise.all(deletions);
    try {
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
        expect(vi.mocked(Modal.show).mock.calls[0]?.[0]).toMatchObject({ props: { sessionId, serverId: scope.serverId } });
    } finally { await hook.unmount(); restore(); }
    expect(await readRunQaSteps(sessionId)).toEqual([expect.objectContaining({ kind: 'try', instructions: 'Save and reload.' })]);
    const draft = getSessionDraftSnapshot(scope, address)?.document;
    expect(getSessionDraftDocumentField(draft ?? null, executionRunLauncherDraftFieldPath('review', 'text'))?.value).toBe(existingReviewText);
    expect(readSessionLauncherDraftPreviewFromDraft(draft, 'plan')).toBe('Keep my plan draft');
    expect(getSessionDraftDocumentField(draft ?? null, { kind: 'composer', field: 'text' })?.value ?? '').toBe('');
});

it('opens Run QA from a Session as the sheet, and keeps what was filled in when it is opened again', async () => {
    const sessionId = 's1';
    const restore = activateAccount();
    const paneScopeId = createSessionPaneScopeId(sessionId, scope.serverId, null);
    const hook = await renderHook(() => ({ open: useOpenExecutionRunLauncherDraft(), pane: useAppPaneScope(paneScopeId) }),
        { wrapper: ({ children }) => <AppPaneProvider>{children}</AppPaneProvider> });
    const open = (start: Readonly<{ instructions?: string; address?: string }> = {}) =>
        act(async () => hook.getCurrent().open(reviewQaStartSeed({ scope, sessionId, ...start })));
    try {
        await open({ instructions: 'Save and reload.' });
        expect(Modal.show).toHaveBeenCalledOnce();
        expect(hook.getCurrent().pane.scopeState?.details?.tabs ?? []).toEqual([]);
        await open();
        expect(await readRunQaSteps(sessionId)).toEqual([expect.objectContaining({ kind: 'try', instructions: 'Save and reload.' })]);
        await open({ instructions: 'Then sign out.', address: 'https://example.test/qa' });
        expect(await readRunQaSteps(sessionId)).toEqual([expect.objectContaining({ kind: 'try',
            instructions: 'Save and reload.\n\nThen sign out.',
            tryIt: expect.objectContaining({ app: { url: 'https://example.test/qa' }, targets: [expect.objectContaining({ kind: 'browser' })] }) })]);
        // What is still unsent there is what Work lists.
        expect(readRetainedRunQaWords(getSessionDraftSnapshot(scope, { kind: 'session', sessionId })?.document ?? null))
            .toBe('Save and reload. Then sign out.');
    } finally { await hook.unmount(); restore(); }
});

it.each(['Session', 'Project'] as const)('opens Run QA for a %s of another connected Home with that Home\'s own Account', async owner => {
    const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://connected-run-qa.test',
        serverIdentityId: 'srv_connected_run_qa', accountId: 'connected-account' });
    const resolution = await resolveServerCredentialAccountScope(connection.home.id);
    const connected = resolution.kind === 'bound' ? captureServerCredentialAccountScopeLifetime(resolution) : null;
    if (!connected) throw new Error('Expected the connected Home Account');
    const restore = activateAccount();
    const hook = await renderHook(() => useOpenExecutionRunLauncherDraft(), { wrapper: ({ children }) => <AppPaneProvider>{children}</AppPaneProvider> });
    try {
        await act(async () => hook.getCurrent()(reviewQaStartSeed({ scope: connected.scope,
            ...(owner === 'Session' ? { sessionId: 's1' } : { sessionId: null, workspace: { machineId: 'm1', cwd: '/repo' } }) })));
        expect(Modal.show).toHaveBeenCalledOnce();
        expect(vi.mocked(Modal.show).mock.lastCall![0].props).toMatchObject({ serverId: connected.scope.serverId, sessionId: owner === 'Session' ? 's1' : null });
    } finally { await hook.unmount(); restore(); await connection.dispose(); }
});

it('opens a Review and Try it draft with separate reviewer and tester steps', async () => {
    const sessionId = 's1';
    const hook = await renderHook(() => ({
        open: useOpenExecutionRunLauncherDraft(),
        draft: useExecutionRunLauncherDraft({
            lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            sessionId, draftKey: 'review', createDefaultInput: () => ({}),
        }),
    }), { wrapper: ({ children }) => <AppPaneProvider>{children}</AppPaneProvider> });

    await act(async () => hook.getCurrent().open(reviewQaStartSeed({ scope, sessionId, includeReview: true })));
    expect(hook.getCurrent().draft.actionInput.steps).toEqual([
        expect.objectContaining({ kind: 'review', reviewers: [] }),
        expect.objectContaining({ kind: 'try', reviewers: [] }),
    ]);
});

it('opens the existing draft with complete nondefault Action input and text outside the pane resource', async () => {
    const input = buildExecutionRunActionDraftInputForUi({ actionId: 'review.start', sessionId: 's1',
        instructions: 'Check the selected comparison', extra: { reviewers: [{ kind: 'engine', engineId: 'codex' }, { kind: 'engine', engineId: 'claude' }], roleId: 'second_opinion',
            permissionMode: 'workspace_write', modelId: 'chosen-model', changeType: 'committed', base: 'main' } });
    const tab = prepareExecutionRunLauncherDraft({ scope, sessionId: 's1', actionId: 'review.start', input });
    const hook = await renderHook(() => useExecutionRunLauncherDraft({ lifetime: { scope, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) }, sessionId: 's1', draftKey: 'review:second_opinion', createDefaultInput: () => ({}) }));
    expect(hook.getCurrent().actionInput).toEqual(input);
    expect(readSessionLauncherDraftPreviewFromDraft(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })?.document, 'review:second_opinion')).toBe(input.instructions);
    expect(tab.resource).toEqual({ kind: 'executionRunLauncher', intent: 'review', roleId: 'second_opinion' });
    expect(getSessionDraftSnapshot({ ...scope, accountId: 'other' }, { kind: 'session', sessionId: 's1' })).toBeNull();
});

it('retains the scoped Run Start in the shared Details owner before its renderer mounts', async () => {
    const scopeId = createSessionPaneScopeId('s1', scope.serverId, null);
    const hook = await renderHook(() => ({
        open: useOpenExecutionRunLauncherDraft(),
        pane: useAppPaneScope(scopeId),
        startScopeId: useAppPaneContext(value => value.detailsStartScopeId),
    }), { wrapper: ({ children }) => <AppPaneProvider>{children}</AppPaneProvider> });
    const input = buildExecutionRunActionDraftInputForUi({ actionId: 'subagents.plan.start', sessionId: 's1', instructions: 'Plan the change' });
    await act(async () => hook.getCurrent().open({ scope, sessionId: 's1', actionId: 'subagents.plan.start', input }));
    const details = hook.getCurrent().pane.scopeState?.details;
    expect(hook.getCurrent().startScopeId).toBe(scopeId);
    expect(details?.tabs.find(tab => tab.key === details.activeTabKey)?.resource).toEqual({
        kind: 'executionRunLauncher', intent: 'plan',
    });
    expect(readSessionLauncherDraftPreviewFromDraft(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })?.document, 'plan')).toBe('Plan the change');
    expect(getSessionDraftSnapshot({ ...scope, accountId: 'other' }, { kind: 'session', sessionId: 's1' })).toBeNull();
});

it('opens the form without touching a kept draft when nothing was prefilled', async () => {
    const input = buildExecutionRunActionDraftInputForUi({ actionId: 'review.start', sessionId: 's1',
        instructions: 'Keep what I typed', extra: { modelId: 'chosen-model' } });
    prepareExecutionRunLauncherDraft({ scope, sessionId: 's1', actionId: 'review.start', input });
    const kept = getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })?.document;
    const tab = prepareExecutionRunLauncherDraft({ scope, sessionId: 's1', actionId: 'review.start' });
    expect(tab.resource).toEqual({ kind: 'executionRunLauncher', intent: 'review' });
    expect(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })?.document).toEqual(kept);
});

it('opens global Review authoring in the existing modal and closes it when its Account retires', async () => {
    const restore = activateAccount();
    const hook = await renderHook(() => useOpenExecutionRunLauncherDraft());
    const input = buildExecutionRunActionDraftInputForUi({ actionId: 'review.start', sessionId: null,
        extra: { target: { kind: 'detached' } } });
    try {
        await act(async () => hook.getCurrent()(reviewQaStartSeed({ scope, sessionId: null,
            exploreApp: { machineId: 'qa-machine', cwd: '/checkout/ledger' }, address: 'http://localhost:5173',
            instructions: 'Start with payments.' })));
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({
            props: { sessionId: null, serverId: scope.serverId, workspace: { machineId: 'qa-machine', cwd: '/checkout/ledger' },
                draft: { ...input, scope: 'repository', cwd: '/checkout/ledger', instructions: 'Start with payments.',
                    // The request holds only the person's words, so what they change is what the tester gets.
                    steps: [expect.objectContaining({ kind: 'try', instructions: '',
                        tryIt: expect.objectContaining({ app: { url: 'http://localhost:5173' }, exploreApp: true }) })] } },
        });
        expect(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 's1' })).toBeNull();
        publishAppliedActiveServerRuntimeAvailability(false);
        expect(Modal.hide).toHaveBeenCalledWith('modal-id');
    } finally {
        await hook.unmount();
        restore();
    }
});
