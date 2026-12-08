import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { getDiscussionRepository, clearDiscussionRepositoryRegistryForTests } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { useDiscussionTitleProjections } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import { useDiscussionWorkflowRun } from './useDiscussionWorkflowRun';
import { useOpenDiscussion } from './useOpenDiscussion';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';

const route = vi.hoisted(() => ({ push: vi.fn(), pathname: '/discussions', params: { serverId: 'home-a' } as Record<string, string | string[]> }));
const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => viewport,
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: route.push }, pathname: () => route.pathname, params: () => route.params }).module;
});

function createTestAccountLifetime(serverId: string, accountId: string): ServerAccountScopeLifetime {
    return {
        scope: { serverId, accountId },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };
}

describe('Discussions UI hot-path render & selector cost contracts', () => {
    afterEach(async () => {
        await standardCleanup();
        clearDiscussionRepositoryRegistryForTests();
        vi.restoreAllMocks();
    });

    it('keeps useDiscussionWorkflowRun at 0 re-renders when pane right/bottom/details state mutates', async () => {
        const accountLifetime = createTestAccountLifetime('home-a', 'acct-1');
        const discussion = { serverId: 'home-a', discussionId: 'disc-1' };
        let paneApi: AppPaneScopeApi | null = null;
        let workflowRunRenders = 0;

        function PaneDriver() {
            paneApi = useAppPaneScope('discussion');
            return null;
        }
        function Consumer() {
            workflowRunRenders += 1;
            useDiscussionWorkflowRun({ discussion, accountLifetime, paneScopeId: 'discussion' });
            return null;
        }

        await renderScreen(
            <AppPaneProvider>
                <PaneDriver />
                <Consumer />
            </AppPaneProvider>,
        );
        const baseline = workflowRunRenders;
        expect(paneApi).not.toBeNull();

        await act(async () => {
            paneApi!.openRight({ tabId: 'discussionParticipants' });
        });
        await act(async () => {
            paneApi!.setRightTabState('discussionParticipants', { scrollY: 120 });
        });
        await act(async () => {
            paneApi!.openBottom({ tabId: 'terminal' });
        });
        await act(async () => {
            paneApi!.closeRight();
        });

        expect(workflowRunRenders - baseline).toBe(0);
    });

    it('keeps useOpenDiscussion at 0 re-renders on unrelated details tab state patches and non-session pane mutations', async () => {
        let paneApi: AppPaneScopeApi | null = null;
        let openDiscussionRenders = 0;
        const address = { serverId: 'home-a' };

        function PaneDriver() {
            paneApi = useAppPaneScope('session:home-a:sess-1');
            return null;
        }
        function Consumer() {
            openDiscussionRenders += 1;
            useOpenDiscussion({
                address,
                anchor: { kind: 'session', sessionId: 'sess-1' },
                paneScopeId: 'session:home-a:sess-1',
            });
            return null;
        }

        await renderScreen(
            <AppPaneProvider>
                <PaneDriver />
                <Consumer />
            </AppPaneProvider>,
        );

        await act(async () => {
            paneApi!.openDetailsTab({
                key: 'file:README.md',
                kind: 'file',
                title: 'README.md',
                resource: { kind: 'file', path: 'README.md' },
            });
        });
        const settled = openDiscussionRenders;

        // Patching tab state inside the active tab or opening/closing right pane does not change activeTabKey.
        await act(async () => {
            paneApi!.patchDetailsTabState('file:README.md', { scrollTop: 320 });
        });
        await act(async () => {
            paneApi!.patchDetailsTabState('file:README.md', { scrollTop: 640 });
        });
        await act(async () => {
            paneApi!.openRight({ tabId: 'files' });
        });
        await act(async () => {
            paneApi!.closeRight();
        });

        expect(openDiscussionRenders - settled).toBe(0);
    });

    it('resolves Discussion titles in O(1) without scanning lists.active.items via Array.prototype.find on every read', async () => {
        const scope = { serverId: 'home-a', accountId: 'acct-1' };
        const accountLifetime = createTestAccountLifetime(scope.serverId, scope.accountId);
        const discussions: DiscussionOpenedSummaryV1[] = Array.from({ length: 100 }, (_, i) => ({
            id: `disc-${i}`,
            title: `Discussion ${i}`,
            ownerAccountId: scope.accountId,
            encryptionMode: 'plain',
            anchor: null,
            roundOutcomeV1: null,
            openCommentCount: null,
            access: 'owner',
            keyReadiness: true,
            dataEncryptionKey: null,
            creationLocalId: `create-${i}`,
            latestMessage: {
                id: `msg-${i}`,
                localId: `local-${i}`,
                seq: 1,
                authorAccountId: scope.accountId,
                accountActor: null,
                requesterAccountActor: null,
                producerV1: null,
                createdAt: 1000 + i,
            },
            messageSeq: 1,
            lastReadSeq: 1,
            unreadCount: 0,
            unreadMentionCount: 0,
            recentAuthorAccountIds: [scope.accountId],
            participantAccounts: [],
            participantSessionIds: [],
            archivedAt: null,
            capabilities: {
                postMessages: true,
                rename: true,
                archive: true,
                restore: false,
                askAgent: true,
                sendToSession: true,
                manageAccess: true,
                leave: false,
            },
        }));

        const client = createDiscussionClient({ scope, availability: 'available' });
        vi.spyOn(client, 'list').mockResolvedValue({
            kind: 'succeeded',
            value: { v: 1, serverId: scope.serverId, discussions, nextCursor: null, hasArchived: false, incomplete: false },
        });
        const repo = getDiscussionRepository({
            scope,
            address: { serverId: scope.serverId },
            client,
            accountLifetime,
        });
        await repo.refreshList('active');

        const addresses = Array.from({ length: 20 }, (_, i) => ({
            serverId: scope.serverId,
            discussionId: `disc-${80 + i}`,
        }));

        // Warm once, then verify repeated reads do NOT invoke Array.prototype.find on the active list.
        const findSpy = vi.spyOn(Array.prototype, 'find');
        const hook = await renderHook(() => useDiscussionTitleProjections(addresses));
        const findCallsOnFirstMount = findSpy.mock.calls.filter((call) => call.length > 0).length;
        // With WeakMap O(1) indexing, resolving 20 titles across 100 discussions should perform 0 list.find scans.
        expect(findCallsOnFirstMount).toBe(0);
        // Cleanup hook cleanly
        expect(hook.getCurrent().length).toBe(20);
    });
});
