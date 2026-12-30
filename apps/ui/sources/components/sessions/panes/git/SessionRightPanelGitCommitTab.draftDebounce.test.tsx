import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import {
    ServerCredentialAccountScopeBindingProvider,
    useServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createThemeFixture } from '@/dev/testkit/fixtures/themeFixtures';
import { readSessionScmDraft } from '@/dev/testkit/sessionDraftRepositoryTestkit';
import { installSessionGitPaneCommonModuleMocks } from './sessionGitPaneTestHelpers';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from '../sessionPaneRuntimeTestHarness';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const gitCommitTabTheme = createThemeFixture();

vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});

installSessionGitPaneCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            FlatList: 'FlatList',
            ScrollView: 'ScrollView',
            Pressable: 'Pressable',
            Platform: {
                select: (value: any) => value?.default ?? null,
                OS: 'web',
            },
            AppState: {
                currentState: 'active',
                addEventListener: () => ({ remove: () => {} }),
            },
        });
    },
});
await prepareSessionPaneRuntimeForTests();
const runtime = installSessionPaneRuntimeTestHarness();

describe('SessionRightPanelGitCommitTab (draft debounce)', () => {
    async function renderDraft({ sessionId = 's1', bindingAvailable = true } = {}) {
        const scope = runtime.accountScope;
        if (!scope) throw new Error('Expected the hydrated pane Account');
        const { useSessionScmCommitMessageDraft } = await import('@/hooks/session/sourceControl/useSessionScmDraft');
        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const onCommit = vi.fn();
        const writeDraft = (sessionId: string, value: string) => {
            writeExistingSessionDraft({ scope, sessionId, patch: { scmCommitMessageV1: value } });
        };
        let available = false;
        const { SessionRightPanelGitCommitTab } = await import('./SessionRightPanelGitCommitTab');

        function Controller({ sessionId }: { sessionId: string }) {
            const draft = useSessionScmCommitMessageDraft({ sessionId, serverId: runtime.serverId });
            available = draft.available;
            return (
                <SessionRightPanelGitCommitTab
                    theme={gitCommitTabTheme}
                    sessionId={sessionId}
                    serverId={runtime.serverId}
                    sessionPath="/workspace"
                    backendLabel="Git"
                    commitActionLabel="Commit"
                    scmSnapshot={null}
                    hasConflicts={false}
                    scmOperationBusy={false}
                    scmOperationStatus={null}
                    hasGlobalOperationInFlight={false}
                    inFlightScmOperation={null}
                    commitAllowed={true}
                    commitBlockedMessage={null}
                    changedFilesViewMode="repository"
                    sessionAttribution={{ confidence: 'unknown', reason: 'unavailable' }}
                    sessionCheckpointOverlap="unknown"

                    allRepositoryChangedFiles={[]}
                    sessionAttributedFiles={[]}
                    repositoryOnlyFiles={[]}

                    repositorySelectedCount={0}
                    onSelectAll={() => {}}
                    onSelectNone={() => {}}
                    disableSelectAll={true}
                    disableSelectNone={true}
                    onFilePress={() => {}}
                    onFilePressPinned={() => {}}
                    onToggleSelectionForFile={() => {}}
                    renderFileActions={() => null}
                    renderFileTrailingActions={() => null}
                    commitDraftMessage={draft.available ? draft.commitMessage : null}
                    onCommitDraftMessageChange={draft.setCommitMessage}
                    onCommitFromMessage={onCommit}
                    commitMessageGeneratorEnabled={false}
                    onGenerateCommitMessageSuggestion={async () => ({ ok: true, message: '' })}
                    scmStatusFiles={null}
                    showCommitComposer={true}
                />
            );
        }
        function Frame({ sessionId, bindingAvailable }: { sessionId: string; bindingAvailable: boolean }) {
            const state = useServerCredentialAccountScopeBinding(runtime.serverId);
            return (
                <ServerCredentialAccountScopeBindingProvider
                    serverId={runtime.serverId}
                    state={bindingAvailable ? state : { resolution: { kind: 'resolving' }, binding: null }}
                >
                    <Controller sessionId={sessionId} />
                </ServerCredentialAccountScopeBindingProvider>
            );
        }
        const pane = (sessionId: string, bindingAvailable = true) => (
            <runtime.Wrapper><Frame sessionId={sessionId} bindingAvailable={bindingAvailable} /></runtime.Wrapper>
        );
        const screen = await renderScreen(pane(sessionId, bindingAvailable));
        await flushHookEffects({ cycles: 3 });
        expect(available).toBe(bindingAvailable);
        return { scope, writeDraft, onCommit, screen, pane, isAvailable: () => available };
    }

    it.each([
        { startBound: false, scenario: 'before the Account binds' },
        { startBound: true, scenario: 'while the binding is interrupted' },
    ])('keeps entered text $scenario', async ({ startBound }) => {
        const sessionId = startBound ? 'interrupted' : 'unbound';
        const { scope, writeDraft, screen, pane, isAvailable } = await renderDraft({ sessionId, bindingAvailable: startBound });
        const saved = startBound ? 'Saved draft' : '';
        const value = () => screen.findByTestId('scm-commit-message')?.props.value;

        vi.useFakeTimers();
        try {
            if (startBound) {
                await act(async () => { writeDraft(sessionId, saved); });
                expect(value()).toBe(saved);
                await screen.update(pane(sessionId, false));
                expect(isAvailable()).toBe(false);
                expect(value()).toBe(saved);
            }

            act(() => { screen.changeTextByTestId('scm-commit-message', 'Editing draft'); });
            await act(async () => { vi.advanceTimersByTime(350); });
            expect(readSessionScmDraft(scope, sessionId).commitMessage).toBe(saved);
            expect(value()).toBe('Editing draft');

            await screen.update(pane(sessionId));
            expect(isAvailable()).toBe(true);
            expect(value()).toBe('Editing draft');
            act(() => { screen.changeTextByTestId('scm-commit-message', 'Edited draft'); });
            await act(async () => { vi.advanceTimersByTime(350); });
            expect(readSessionScmDraft(scope, sessionId).commitMessage).toBe('Edited draft');
        } finally {
            vi.useRealTimers();
        }
    });

    it('protects pending typing, follows the saved draft, and keeps edits with their session', async () => {
        const { scope, writeDraft, onCommit, screen, pane } = await renderDraft();

        vi.useFakeTimers();
        try {
            act(() => {
                screen.changeTextByTestId('scm-commit-message', 'h');
                screen.changeTextByTestId('scm-commit-message', 'he');
                screen.changeTextByTestId('scm-commit-message', 'hel');
            });
            expect(readSessionScmDraft(scope, 's1').commitMessage).toBe('');
            await act(async () => { writeDraft('s1', 'Incoming draft'); });
            expect(screen.findByTestId('scm-commit-message')?.props.value).toBe('hel');

            await act(async () => { vi.advanceTimersByTime(350); });
            expect(readSessionScmDraft(scope, 's1').commitMessage).toBe('hel');
            await act(async () => { writeDraft('s1', 'Revised draft'); });
            expect(screen.findByTestId('scm-commit-message')?.props.value).toBe('Revised draft');
            await screen.pressByTestIdAsync('scm-commit-submit');
            expect(onCommit).toHaveBeenCalledWith('Revised draft');

            await act(async () => { writeDraft('s2', 'Other draft'); });
            act(() => { screen.changeTextByTestId('scm-commit-message', 'Pending draft'); });
            await screen.update(pane('s2'));
            expect(screen.findByTestId('scm-commit-message')?.props.value).toBe('Other draft');
            await act(async () => { vi.advanceTimersByTime(350); });
            expect(readSessionScmDraft(scope, 's1').commitMessage).toBe('Pending draft');
            expect(readSessionScmDraft(scope, 's2').commitMessage).toBe('Other draft');
        } finally {
            vi.useRealTimers();
        }
        await screen.unmount();
        const remounted = await renderScreen(pane('s1'));
        await flushHookEffects({ cycles: 3 });
        expect(remounted.findByTestId('scm-commit-message')?.props.value).toBe('Pending draft');
    });
});
