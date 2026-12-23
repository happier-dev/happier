import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectAccountRowMutationRequestV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createDefaultWorkspaceContentPolicyV1, type HandoffWorkspaceActionV1, type SessionHandoffWorkspaceEndpointsHandbackV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

// The Machine network adapter is the boundary: it delivers the source daemon's after-capture
// handback exactly as the socket continuation would (producer: createTrackedSessionHandoffCoordinator).
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
afterEach(() => { resetRuntimeFetch(); machineRpc.mockReset(); });

const HOME_ID = 'srv_handoff_endpoints';

/** One Home with the requester's own SOURCE Machine; `extra` answers any further boundary path. */
async function prepareHome(extra: (path: string, init?: RequestInit) => Promise<Response | null> = async () => null) {
    const serverUrl = 'https://handoff-endpoints.example.test';
    const profile = await upsertServerProfile({ serverUrl, name: 'Endpoints Home' });
    await setServerProfileIdentityForUrl(serverUrl, HOME_ID);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profile.id }, { token })).toBe(true);
    setRuntimeFetch(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, id => (
            id === 'source-1' ? createPlainMachineRowFixture({ id, accountId: 'owner' }) : null));
        const response = await extra(path, init);
        if (response) return response;
        throw new Error(`Unexpected boundary: ${path}`);
    });
    return profile;
}

const keepSynced = { kind: 'create_relationship', mode: 'keep_synced', flushBeforeCommit: true,
    contentPolicy: createDefaultWorkspaceContentPolicyV1() } as const satisfies HandoffWorkspaceActionV1;

describe('App half of a kept-synced Session Handoff', () => {
    it('commits the captured pair to the issuing Account once and re-enters the same operation with the settled ids', async () => {
        const rows = new Map<string, ProjectAccountRowV1>();
        const mutations: { kind: string; id?: string }[][] = [];
        const profile = await prepareHome(async (path, init) => {
            if (path.endsWith('/project-rows/list')) return Response.json({ status: 'listed', coverage: 'complete', rows: [...rows.values()] });
            if (path.endsWith('/project-rows/mutate')) {
                const request = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                for (const mutation of request.mutations) {
                    const previous = rows.get(JSON.stringify(mutation.key));
                    if ((previous?.revision ?? 'absent') !== mutation.expectedRevision) return Response.json({ status: 'conflict', key: mutation.key, revision: previous?.revision ?? -1 });
                }
                mutations.push(request.mutations.map(({ key }) => ({ kind: key.kind, ...('id' in key ? { id: key.id } : {}) })));
                const changed = request.mutations.map(mutation => ({ key: mutation.key,
                    revision: (rows.get(JSON.stringify(mutation.key))?.revision ?? -1) + 1, content: mutation.content }));
                for (const row of changed) rows.set(JSON.stringify(row.key), row);
                return Response.json({ status: 'updated', rows: changed, cursor: mutations.length });
            }
            return null;
        });
        const handback: SessionHandoffWorkspaceEndpointsHandbackV1 = { kind: 'session_handoff_workspace_endpoints_v1', serverId: HOME_ID,
            sourceMachineId: 'source-1', sourceRootPath: '/work/repository',
            sourceWorkspaceRefId: 'source-ref', targetMachineId: 'target-1', targetRootPath: '/members/owner/repository', targetWorkspaceRefId: 'target-ref' };
        const settlements: unknown[] = [];
        machineRpc.mockImplementationOnce(async request => {
            // The daemon may redeliver after a reconnect; the second settlement must not write again.
            settlements.push(await request.onContinuation(handback), await request.onContinuation(handback));
            return { ok: true, handoffId: request.requestId,
                status: { handoffId: request.requestId, status: 'completed', phase: 'finalizing', recoveryActions: [] }, workspace: { kind: 'none' } };
        });
        const { startSessionHandoff } = await import('./sessionHandoffs');
        const result = await startSessionHandoff({ sourceMachineId: 'source-1', sessionId: 'session-1', targetMachineId: 'target-1',
            serverId: profile.id, actionRequestId: 'keep-synced-handoff', workspaceAction: keepSynced });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { handoffId: 'keep-synced-handoff' } });
        expect(settlements).toEqual([
            { sourceWorkspaceRefId: 'source-ref', targetWorkspaceRefId: 'target-ref' },
            { sourceWorkspaceRefId: 'source-ref', targetWorkspaceRefId: 'target-ref' },
        ]);
        expect(mutations).toEqual([[
            { kind: 'workspace-ref', id: 'source-ref' }, { kind: 'workspace-ref', id: 'target-ref' }, { kind: 'relationship-graph' },
        ]]);
    });

    it.each([
        ['a one-time copy', { kind: 'copy_once', contentPolicy: createDefaultWorkspaceContentPolicyV1() }],
        ['a plain Handoff', { kind: 'none' }],
        ['no Workspace choice', undefined],
    ] as const)('issues %s without the kept-synced continuation, so its ordinary retry is unchanged', async (_label, workspaceAction) => {
        machineRpc.mockImplementationOnce(async request => ({ ok: true, handoffId: request.requestId,
            status: { handoffId: request.requestId, status: 'completed', phase: 'finalizing', recoveryActions: [] }, workspace: { kind: 'none' } }));
        const profile = await prepareHome();
        const { startSessionHandoff } = await import('./sessionHandoffs');
        const result = await startSessionHandoff({ sourceMachineId: 'source-1', sessionId: 'session-1', targetMachineId: 'target-1',
            serverId: profile.id, actionRequestId: 'ordinary-handoff', ...(workspaceAction ? { workspaceAction } : {}) });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { handoffId: 'ordinary-handoff' } });
        expect(machineRpc).toHaveBeenCalledTimes(1);
        expect(machineRpc.mock.calls[0]?.[0]).not.toHaveProperty('onContinuation');
    });

    it.each([
        ['source', { sourceMachineId: 'other-source' }],
        ['target', { targetMachineId: 'other-target' }],
    ] as const)('refuses a handback naming another %s Machine before writing any Project row', async (_side, change) => {
        const mutations: unknown[] = [];
        const profile = await prepareHome(async path => {
            if (path.endsWith('/project-rows/list')) return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            if (path.endsWith('/project-rows/mutate')) { mutations.push(path); return Response.json({ status: 'updated', rows: [], cursor: 1 }); }
            return null;
        });
        const handback: SessionHandoffWorkspaceEndpointsHandbackV1 = { kind: 'session_handoff_workspace_endpoints_v1', serverId: HOME_ID,
            sourceMachineId: 'source-1', sourceRootPath: '/work/repository', sourceWorkspaceRefId: 'source-ref',
            targetMachineId: 'target-1', targetRootPath: '/members/owner/repository', targetWorkspaceRefId: 'target-ref', ...change };
        let refusal: unknown;
        machineRpc.mockImplementationOnce(async request => {
            refusal = await request.onContinuation(handback).catch((error: unknown) => error);
            return { ok: true, handoffId: request.requestId,
                status: { handoffId: request.requestId, status: 'completed', phase: 'finalizing', recoveryActions: [] }, workspace: { kind: 'none' } };
        });
        const { startSessionHandoff } = await import('./sessionHandoffs');
        await startSessionHandoff({ sourceMachineId: 'source-1', sessionId: 'session-1', targetMachineId: 'target-1',
            serverId: profile.id, actionRequestId: 'mismatched-handoff', workspaceAction: keepSynced });
        expect(readRpcErrorCode(refusal)).toBe('workspace_ref_not_ready');
        expect(mutations).toEqual([]);
    });
});
