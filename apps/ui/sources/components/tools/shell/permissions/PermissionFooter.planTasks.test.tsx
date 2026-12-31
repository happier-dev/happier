import { afterEach, expect, it, vi } from 'vitest';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';

import { createDeferred, createSessionFixture, createTestSessionTranscriptSource, makeToolCall, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { KvItem } from '@/sync/api/account/apiKv';
import { t } from '@/text';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
// Vitest substitutes Metro's lazy loader. The mounted Action and Task writer run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { renderToolPermissionFooter } = await import('./renderToolPermissionFooter');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { storage } = await import('@/sync/domains/state/storage');

afterEach(async () => {
    await standardCleanup();
    await homes.reset();
});

it('shows the plan as closed and lets the person open the saved Tasks after Start is refused without a replacement', async () => {
    await homes.reset();
    await loadSyncSingletonForTests();
    const serverUrl = 'https://plan-permission-footer.test';
    const serverId = await homes.addHome({ name: 'Plan Home', serverUrl, accountId: 'owner', currentAccount: true });
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);

    const rows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows });
    const saveReply = createDeferred<void>();
    const answerKv = async (_body: unknown, { url, init }: { url: string; init?: RequestInit }) => {
        const response = await kv.handleFetch(url, init);
        if (!response) throw new Error('Expected KV route');
        for (const key of rows.keys()) {
            if (key === 'todo.index') continue;
            const path = `/v1/tasks/owner/${encodeURIComponent(key.slice('todo.'.length))}`;
            homes.answer(serverId, `GET ${path}`, { status: 404,
                body: { statusCode: 404, error: 'Not Found', message: `Route GET:${path} not found` } });
        }
        if (init?.method === 'POST' && new URL(url).pathname === '/v1/kv') await saveReply.promise;
        return { status: response.status, body: await response.json() };
    };
    homes.answer(serverId, 'GET /v1/tasks', { status: 404,
        body: { statusCode: 404, error: 'Not Found', message: 'Route GET:/v1/tasks not found' } });
    homes.answer(serverId, 'GET /v1/kv', { select: answerKv });
    homes.answer(serverId, 'POST /v1/kv/bulk', { select: answerKv });
    homes.answer(serverId, 'POST /v1/kv', { select: answerKv });

    const sessionId = 'plan-session';
    const requestId = 'plan-request';
    const input = {
        plan: 'Prepare and verify the project.',
        tasks: [{ id: 'prepare', title: 'Prepare the project' }, { id: 'verify', title: 'Verify the project' }],
    };
    const nativeChoices = {
        requirementId: 'plan-offer', source: 'native-test', choices: [
            { id: 'approve', label: 'Approve', decision: 'approved', scope: 'once', response: { approved: true } },
        ],
    } satisfies NativePermissionChoicesV1;
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'running', input, permission: {
        id: requestId, status: 'pending', kind: 'permission', turnId: 'plan-turn', nativeChoices,
    } });
    const navigate = vi.fn();
    const source = createTestSessionTranscriptSource({
        serverId, sessionId, navigate, interaction: { canSendMessages: true, canApprovePermissions: true },
        agentState: { requests: { [requestId]: { kind: 'permission', tool: tool.name, arguments: input,
            createdAt: 1, turnId: 'plan-turn', nativeChoices } } },
        actions: {
            respondToPermission: async () => {
                throw Object.assign(new Error('The plan request was replaced'), { code: 'permission_request_not_found' });
            },
            answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {},
        },
    });
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId })]);
    const screen = await renderWithSessionTranscriptSource(<>{renderToolPermissionFooter({
        tool, toolName: tool.name, sessionId, serverId, metadata: null, showPrompt: true, canApprovePermissions: true,
    })}</>, { ...source, kind: 'app' });

    try {
        await screen.pressByTestIdAsync('permission-footer.choice.approve');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('session.planOutput.savingTasks', { count: 2 })));
    } finally {
        saveReply.resolve();
    }

    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('session.planOutput.savedFromEarlier')));
    expect(screen.getTextContent()).toContain(t('session.planOutput.tasksSaved', { count: 2 }));
    expect(screen.getTextContent()).toContain(t('session.planOutput.closed'));
    expect(screen.getTextContent()).not.toContain(t('session.planOutput.overtaken'));
    expect(screen.findHostByTestId('permission-footer.choice.approve')).toBeNull();
    await screen.pressByTestIdAsync('plan-task-save-open');
    expect(navigate).toHaveBeenCalled();
});
