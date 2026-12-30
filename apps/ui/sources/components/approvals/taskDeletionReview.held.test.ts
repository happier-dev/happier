import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { TaskAccessGrantsListResponseV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { canSkipHeldTaskDeletionQuestion } from './taskDeletionReview';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { preparePluginActionConfirmation } = await import('../plugins/surfaces/pluginSurfaceFeedback');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');

const action = PluginProjectedActionV2Schema.parse({
    pluginId: 'happier.triage', id: TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1, occurrenceId: 'current',
    scopes: ['global'], surfaces: ['ui'],
    execution: { target: 'account', account: { artifactId: 'actions', exportName: 'activate' }, invokingUi: true },
    title: 'Delete Task', confirmation: { title: 'Delete Task?' }, dangerLevel: 'destructive', available: true,
});
const preview = { children: 0, released: [] };
const unstarted = { state: 'unstarted' };

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => { await homes.reset(); });

describe('the Task deletion question', () => {
    it.each(['lone', 'sub-tasks', 'shared', 'begun', 'linked to a Session', 'without Undo'] as const)(
        'applies the existing Task question to a %s deletion',
        async kind => {
            const serverUrl = 'https://held-task-question.test';
            const serverId = await homes.addHome({ name: 'Task Home', serverUrl, accountId: 'owner', currentAccount: true });
            const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
            if (!credentials) throw new Error('Expected test Account credentials');
            await restoreConnectionToActiveServer(credentials);
            const address = { ownerAccountId: 'owner', taskId: 'task' };
            homes.answer(serverId, 'GET /v1/tasks/owner/task', { body: TaskResourceV1Schema.parse({
                ...address, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
                content: { t: 'plain', v: { id: 'task', title: 'Repair the sign', done: false, createdAt: 1, updatedAt: 1,
                    ...(kind === 'linked to a Session' ? { linkedSessions: { worker: { title: 'Repair the sign', linkedAt: 1 } } } : {}),
                    state: kind === 'begun' ? 'started' : 'unstarted' } },
            }) });
            homes.answer(serverId, 'GET /v1/tasks/owner/task/grants', { body: TaskAccessGrantsListResponseV1Schema.parse({
                ...address, access: 'owner', grants: kind === 'shared' ? [{
                    principal: { kind: 'team', teamId: 'team' }, accessLevel: 'view',
                    createdByAccountId: 'owner', createdAt: 1, display: { name: 'Team' },
                }] : [],
            }) });
            homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
            const answer = await preparePluginActionConfirmation({
                isCurrent: () => true, accountScope: { serverId, accountId: 'owner' },
                ...(kind === 'without Undo' ? {} : { heldWithUndo: true }),
            }, { action, input: { v: 1, ...address, expected: {
                children: kind === 'sub-tasks' ? 1 : 0, revision: 'reviewed',
                released: kind === 'lone' ? [{ taskId: 'waiter', title: 'Waiter' }] : [],
            } } });
            expect(answer).toMatchObject({ skipQuestion: kind === 'lone' });
            expect(answer?.title).toContain('Repair the sign');
            if (kind === 'without Undo') expect(answer?.message).toMatch(/can.t be undone/i);
            else expect(answer?.message).not.toMatch(/can.t be undone/i);
        },
    );

    it.each([
        { review: { ...preview, group: true as const }, task: unstarted },
        { review: preview, task: { ...unstarted, assignee: { kind: 'session' } } },
        { review: preview, task: { ...unstarted, attemptBinding: {} } },
    ])('asks before removing groups and Tasks bound to running work (%#)', async ({ review, task }) => {
        await expect(canSkipHeldTaskDeletionQuestion(review, task, async () => true)).resolves.toBe(false);
    });
});
