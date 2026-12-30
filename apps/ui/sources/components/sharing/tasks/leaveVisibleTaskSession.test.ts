import { afterEach, expect, it, vi } from 'vitest';
import { INTERNAL_TASK_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { TaskResourceMutateRequestV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { SessionAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { leaveVisibleTaskSession } from './leaveVisibleTaskSession';

// The real Actions run behind the Vitest substitute for Metro's lazy loader.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const homeUrl = 'https://leave-task.test';
const actor = 'artifact-account';
const attempt = { sessionId: 'sam-worker', runId: 'second-run' };
const nora = { kind: 'account', accountId: 'nora', firstName: 'Nora', lastName: null, username: 'nora', avatarUrl: null };
const roster = SessionAccessGrantsListResponseV1Schema.parse({
    visibility: 'complete',
    owner: { kind: 'account', accountId: actor, firstName: 'Sam', lastName: null, username: 'sam', avatarUrl: null },
    effectiveAccess: {
        v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: {
            readTranscript: true, submitAgentInput: true, editSessionRecords: true, approveRuntimePermissions: true,
            manageAccess: true, managePermissionDelegation: true, managePublicLink: true, archiveSession: true,
            renameSession: true, assignResponsibility: true, stopSession: true, deleteSession: true,
        },
    },
    primaryTeamId: null,
    grants: [{
        grant: { subject: { kind: 'account', accountId: 'nora' }, accessLevel: 'view', canApprovePermissions: false },
        principal: nora,
        allowedTransitions: { accessLevels: ['view', 'edit', 'admin'], canChangePermissionDelegation: true, canRemove: true },
    }],
});

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

async function openTask(denyRoster = false) {
    let task = TaskResourceV1Schema.parse({
        ownerAccountId: 'nora', taskId: 'task-7', access: 'edit',
        encryptionMode: 'plain', encryptedDataKey: null, version: 8,
        content: { t: 'plain', v: {
            id: 'task-7', title: 'Reconcile figures', done: false, state: 'started', createdAt: 1, updatedAt: 2,
            owner: actor, attemptBinding: attempt, claimedAt: 2,
            assignee: { kind: 'session', sessionId: attempt.sessionId },
        } },
    });
    let inspectedSession: string | undefined;
    const sessionMutations: string[] = [];
    home = await createPlainArtifactHomeFixture(homeUrl, {
        serverFeatures: createRootLayoutFeaturesResponse(),
        handleRequest: async (path, init) => {
            const { pathname } = new URL(path, homeUrl);
            if (pathname === '/v1/tasks/nora/task-7') {
                if (init?.method === 'PUT') {
                    const mutation = TaskResourceMutateRequestV1Schema.parse(JSON.parse(String(init.body)));
                    expect(mutation.expectedVersion).toBe(task.version);
                    task = { ...task, content: mutation.content, version: task.version + 1 };
                }
                return Response.json(task);
            }
            if (pathname === '/v1/kv/bulk') return Response.json({ values: [] });
            if (pathname === '/v2/sessions/access-grants/list') {
                inspectedSession = JSON.parse(String(init?.body)).sessionId;
                return denyRoster
                    ? Response.json({ error: 'session_access_forbidden' }, { status: 403 })
                    : Response.json(roster);
            }
            if (pathname.startsWith('/v2/sessions/') && init?.method === 'POST') sessionMutations.push(pathname);
            return null;
        },
    });
    return {
        taskRef: { scope: { serverId: home.home.id, accountId: actor }, ownerAccountId: 'nora', taskId: 'task-7' },
        reopenTask: () => task,
        inspectedSession: () => inspectedSession,
        sessionMutations,
    };
}

it('releases the exact claim, keeps Sam Responsible and reports Nora\'s continuing Session grant', async () => {
    const task = await openTask();
    const result = await leaveVisibleTaskSession({ taskRef: task.taskRef, version: 8, attemptBinding: attempt, availability: 'available' });

    expect(result).toMatchObject({
        kind: 'released',
        release: { status: 'applied', todo: { owner: actor, state: 'unstarted' } },
        session: { serverId: task.taskRef.scope.serverId, sessionId: attempt.sessionId },
        access: { kind: 'listed', roster },
    });
    const { scope, ownerAccountId, taskId } = task.taskRef;
    const reopened = await createFrontDoorActionExecute()(INTERNAL_TASK_READ_ACTION_ID_V1, { ownerAccountId, taskId }, {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
    });
    expect(reopened).toMatchObject({ ok: true, result: { status: 'applied', todo: {
        version: 9, state: 'unstarted', owner: actor,
    } } });
    expect(reopened).toMatchObject({ result: { todo: expect.not.objectContaining({ attemptBinding: expect.anything() }) } });
    expect(task.inspectedSession()).toBe(attempt.sessionId);
    expect(task.sessionMutations).toEqual([]);
});

it('refuses to release a different run on that Session and keeps its claim', async () => {
    const task = await openTask();
    await expect(leaveVisibleTaskSession({
        taskRef: task.taskRef, version: 8, attemptBinding: { ...attempt, runId: 'first-run' }, availability: 'available',
    })).resolves.toMatchObject({ kind: 'actionFailed', failure: { ok: false, errorCode: 'task_claim_lost' } });

    expect(task.reopenTask()).toMatchObject({ version: 8, content: { v: { attemptBinding: attempt } } });
    expect(task.inspectedSession()).toBeUndefined();
});

it('preserves the acknowledged release when the Session owner refuses its access read', async () => {
    const task = await openTask(true);
    await expect(leaveVisibleTaskSession({
        taskRef: task.taskRef, version: 8, attemptBinding: attempt, availability: 'available',
    })).resolves.toMatchObject({
        kind: 'released',
        release: { status: 'applied' },
        access: { kind: 'unavailable', reason: 'session_access_forbidden' },
    });
    expect(task.reopenTask().version).toBe(9);
});
