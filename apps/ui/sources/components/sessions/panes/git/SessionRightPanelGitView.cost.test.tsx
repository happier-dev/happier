import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { createScmCapabilities, type ScmWorkingSnapshot } from '@happier-dev/protocol/scm';
import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { installSessionDetailsPanelCommonModuleMocks } from '../sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from '../sessionPaneRuntimeTestHarness';

const gitPaneLayoutRenderSpy = vi.hoisted(() => vi.fn());
const pullRequestListSpy = vi.hoisted(() => vi.fn(async () => ({ success: true, pullRequests: [] })));
const logListSpy = vi.hoisted(() => vi.fn(async () => ({ success: true, entries: [] })));

vi.mock('@/components/workspaces/scm/GitPaneLayout', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/workspaces/scm/GitPaneLayout')>();
    const Original = actual.GitPaneLayout;
    return {
        ...actual,
        GitPaneLayout: (props: React.ComponentProps<typeof Original>) => {
            gitPaneLayoutRenderSpy(props);
            return React.createElement(Original, props);
        },
    };
});

vi.mock('@/sync/ops/sessionScm', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/sessionScm')>();
    return {
        ...actual,
        sessionScmPullRequestList: pullRequestListSpy,
        sessionScmLogList: logListSpy,
    };
});

vi.mock('@/sync/ops', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops')>();
    return {
        ...actual,
        sessionScmLogList: logListSpy,
    };
});

installSessionDetailsPanelCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});
await prepareSessionPaneRuntimeForTests();
const runtime = installSessionPaneRuntimeTestHarness();
const { SessionRightPanelGitView } = await import('./SessionRightPanelGitView');

function createSnapshot(overrides?: Partial<{ head: string; headOid: string; behind: number }>): ScmWorkingSnapshot {
    return {
        fetchedAt: 1,
        projectKey: 'm1:/repo',
        repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git', remotes: [], worktrees: [] },
        capabilities: createScmCapabilities({
            readStatus: true,
            readLog: true,
            readDiffFile: true,
            readPullRequestStatus: true,
            changeSetModel: 'index',
        }),
        branch: {
            head: overrides?.head ?? 'main',
            headOid: overrides?.headOid ?? 'aaa111',
            upstream: 'origin/main',
            ahead: 0,
            behind: overrides?.behind ?? 1,
            detached: false,
        },
        stashCount: 0,
        hasConflicts: false,
        entries: [],
        totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
    };
}

/** Ends when the pane drew nothing for two turns in a row, so its own late first reads don't count as redraws. */
async function settleFirstReads() {
    let drawn = -1;
    while (drawn !== gitPaneLayoutRenderSpy.mock.calls.length) {
        drawn = gitPaneLayoutRenderSpy.mock.calls.length;
        await flushHookEffects({ cycles: 3, turns: 3 });
    }
}

describe('SessionRightPanelGitView render & hidden-RPC cost', () => {
    beforeEach(() => {
        gitPaneLayoutRenderSpy.mockClear();
        pullRequestListSpy.mockClear();
        logListSpy.mockClear();
        storage.getState().applySessions([createSessionFixture({
            id: 's1',
            serverId: runtime.serverId,
            active: true,
            metadata: { machineId: 'm1', path: '/repo', host: 'test-machine' },
        })]);
        storage.getState().applyMachines([createMachineFixture({ id: 'm1', storageMode: 'plain', activeAt: Date.now() })], true, {
            sourceServerId: runtime.serverId,
        });
        storage.getState().applySettingsLocal({ scmGitPaneLayout: 'unified' });
        storage.getState().updateSessionProjectScmSnapshot('s1', createSnapshot(), runtime.serverId);
    });

    it('triggers 0 re-renders when opening, switching, or pinning Details tabs', async () => {
        const screen = await renderScreen(
            <runtime.Wrapper>
                <PluginSurfaceFocusEligibilityProvider active presentationActive>
                    <SessionRightPanelGitView sessionId="s1" serverId={runtime.serverId} scopeId="session:s1" />
                </PluginSurfaceFocusEligibilityProvider>
            </runtime.Wrapper>,
        );
        await settleFirstReads();
        const rendersAfterSettle = gitPaneLayoutRenderSpy.mock.calls.length;

        for (const file of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
            await act(async () => {
                runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab(file), { intent: 'pinned' });
            });
        }
        await act(async () => {
            runtime.pane.setActiveDetailsTab('file:a.ts');
        });
        await act(async () => {
            runtime.pane.closeDetailsTab('file:d.ts');
        });

        expect(gitPaneLayoutRenderSpy.mock.calls.length).toBe(rendersAfterSettle);
        await screen.unmount();
    });

    it('triggers 0 re-renders when editing the Pull Request draft, while still updating on commit message edits', async () => {
        const { writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const screen = await renderScreen(
            <runtime.Wrapper>
                <PluginSurfaceFocusEligibilityProvider active presentationActive>
                    <SessionRightPanelGitView sessionId="s1" serverId={runtime.serverId} scopeId="session:s1" />
                </PluginSurfaceFocusEligibilityProvider>
            </runtime.Wrapper>,
        );
        await settleFirstReads();
        const scope = runtime.accountScope;
        expect(scope).not.toBeNull();
        const rendersBeforePrEdits = gitPaneLayoutRenderSpy.mock.calls.length;

        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                writeExistingSessionDraft({
                    scope: scope!,
                    sessionId: 's1',
                    patch: {
                        scmPullRequestV1: {
                            key: JSON.stringify(['/repo', 'branch', 'main']),
                            value: { title: `PR draft title ${i}`, body: `Body iteration ${i}`, draft: false, base: 'main' },
                        },
                    },
                });
            });
        }

        expect(gitPaneLayoutRenderSpy.mock.calls.length).toBe(rendersBeforePrEdits);

        await act(async () => {
            writeExistingSessionDraft({
                scope: scope!,
                sessionId: 's1',
                patch: { scmCommitMessageV1: 'feat: commit message' },
            });
        });
        expect(gitPaneLayoutRenderSpy.mock.calls.length).toBeGreaterThan(rendersBeforePrEdits);
        await screen.unmount();
    });

    it('issues 0 PR discovery, commit-history, or incoming-commit RPCs while hidden, and catches up on reveal', async () => {
        const tree = (presented: boolean) => (
            <runtime.Wrapper>
                <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
                    <SessionRightPanelGitView sessionId="s1" serverId={runtime.serverId} scopeId="session:s1" />
                </PluginSurfaceFocusEligibilityProvider>
            </runtime.Wrapper>
        );
        const screen = await renderScreen(tree(true));
        await flushHookEffects();
        await screen.update(tree(false));
        await flushHookEffects();

        const prCallsBeforeHideUpdates = pullRequestListSpy.mock.calls.length;
        const logCallsBeforeHideUpdates = logListSpy.mock.calls.length;

        await act(async () => {
            storage.getState().updateSessionProjectScmSnapshot(
                's1',
                createSnapshot({ head: 'feat/perf', headOid: 'bbb222', behind: 2 }),
                runtime.serverId,
            );
        });
        await flushHookEffects();

        expect(pullRequestListSpy.mock.calls.length).toBe(prCallsBeforeHideUpdates);
        expect(logListSpy.mock.calls.length).toBe(logCallsBeforeHideUpdates);

        await screen.update(tree(true));
        await flushHookEffects();

        expect(pullRequestListSpy.mock.calls.length).toBeGreaterThan(prCallsBeforeHideUpdates);
        expect(logListSpy.mock.calls.length).toBeGreaterThan(logCallsBeforeHideUpdates);
        await screen.unmount();
    });
});
