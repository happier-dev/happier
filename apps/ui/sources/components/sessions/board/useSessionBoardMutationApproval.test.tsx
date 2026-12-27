import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAgentApprovalRequest, decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

// Only the network, the Socket transport and native rendering are replaced; approvals settle through the real Inbox decision.
vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useSessionBoardMutationApproval } = await import('./sessionBoardMutationApproval');

const ACTION_ID = 'session.board.item.remove' as const;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

describe('waiting Board approvals', () => {
    const retire = async () => { standardCleanup(); await connection?.dispose(); connection = null; };
    beforeEach(async () => { await retire(); await homes.reset(); installDisconnectedServerSocketBoundary(); });
    afterEach(retire);

    it('keeps two items waiting at once and settles each one on its own', async () => {
        const serverUrl = 'https://board-approvals.example';
        const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId: 'alice' });
        for (const path of ['/v2/sessions/active', '/v2/sessions', '/v2/session-organization']) {
            homes.answer(serverId, `GET ${path}`, { select: async () => {
                const response = createEmptyAccountBootstrapHttpResponse(path)!;
                return { status: response.status, body: await response.json() };
            } });
        }
        homes.answer(serverId, '/v1/machines?includeRevoked=true', { body: [] });
        connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
            credentials: { token: homes.findByServerUrl(serverUrl)!.token! }, request: homes.request });
        installHomeGovernanceBoundaries(homes);

        const hook = await renderHook(() => useSessionBoardMutationApproval({
            address: { serverId, sessionId: 'session-one' }, onExecuted: () => {},
        }));
        const failed = { 'note-1': vi.fn(), 'note-2': vi.fn() };
        const artifacts: string[] = [];
        for (const itemId of ['note-1', 'note-2'] as const) {
            const expectedInput = { sessionId: 'session-one', itemId, expectedItemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' };
            const artifactId = await createAgentApprovalRequest({ serverId, actionId: ACTION_ID, actionInput: expectedInput,
                actionRequestId: `remove-${itemId}`, defaultSessionId: 'session-one' });
            artifacts.push(artifactId);
            act(() => hook.getCurrent().request({ actionId: ACTION_ID, expectedInput,
                approval: { kind: 'approval_request_created', artifactId, actionId: ACTION_ID },
                onSucceeded: () => {}, onFailed: failed[itemId] }));
        }
        expect(failed['note-2']).not.toHaveBeenCalled();
        expect(hook.getCurrent()).toMatchObject({ pending: true, targetIds: ['note-1', 'note-2'] });

        await decideApprovalAsInbox(serverId, artifacts[0]!, 'reject');
        await waitForHomeGovernance(() => expect(failed['note-1']).toHaveBeenCalledOnce());
        expect(failed['note-2']).not.toHaveBeenCalled();
        expect(hook.getCurrent()).toMatchObject({ pending: true, targetIds: ['note-2'] });

        await decideApprovalAsInbox(serverId, artifacts[1]!, 'reject');
        await waitForHomeGovernance(() => expect(failed['note-2']).toHaveBeenCalledOnce());
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ pending: false, targetIds: [] }));
        await hook.unmount();
    });
});
