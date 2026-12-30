import { describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectActionOperationListSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { readDeploymentActivityPageV1, type DeploymentActivityReadOwnersV1 } from './deploymentActivityPage.js';

const scope = { serverId: 'home', accountId: 'account-owner' };
const environment = createDeploymentEnvironmentHeaderV1();
const receipt = (id: string, at: number) => ({ ...createDeploymentReceiptHeaderV1({ id,
    environmentId: environment.id, requestedAtMs: at, actionOperationId: `operation-${id}` }), machineIds: ['machine-a'] });
const operation = (operationId: string, createdAt: number): ActionOperationSnapshotV1 => ({
    version: 1, operationId, revision: 1, actionId: 'machines.reboot', state: 'succeeded',
    scope: { accountId: scope.accountId, machineId: 'machine-a' }, title: 'Restart Machine',
    createdAt, startedAt: createdAt, settledAt: createdAt + 1, cancellation: 'unsupported',
});
const noReceiptHeader = async () => null;
function owners() {
    return {
        listEnvironments: vi.fn(async () => ({ items: [environment], nextCursor: null })),
        readReceiptHeader: noReceiptHeader,
        listReceipts: vi.fn<DeploymentActivityReadOwnersV1['listReceipts']>(async (_environmentId, cursor) => ({
            items: cursor ? [receipt('old', 10)] : [receipt('new', 30)], nextCursor: cursor ? null : 'older',
        })),
        listReceiptHeadersBatch: vi.fn<DeploymentActivityReadOwnersV1['listReceiptHeadersBatch']>(async () => [{
            environmentId: environment.id, items: [receipt('new', 30), receipt('old', 10)], nextCursor: null,
        }]),
        openReceipts: vi.fn<DeploymentActivityReadOwnersV1['openReceipts']>(async headers => ({
            items: headers.map(header => ({ ...header, machineIds: ['machine-a'] })),
        })),
        listOperations: vi.fn<DeploymentActivityReadOwnersV1['listOperations']>(async () => ({ items: [operation('restart', 20)], nextCursor: null })),
    } satisfies DeploymentActivityReadOwnersV1;
}
describe('deployment Activity history read', () => {
    it('reopens Environment History with completed restores between the release receipts', async () => {
        const source = owners();
        const restore = (operationId: string, createdAt: number, result: ActionOperationSnapshotV1['result']): ActionOperationSnapshotV1 => ({
            ...operation(operationId, createdAt), actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
            domainRef: { kind: 'deploymentEnvironment', serverId: scope.serverId, environmentId: environment.id },
            result,
        });
        const retained = [
            restore('prepare', 50, { kind: 'prepared', operationId: 'prepare', evidence: {} }),
            restore('foreign', 45, { kind: 'restored', verified: true, nextAction: 'none', evidence: {} }),
            restore('sqlite', 40, { kind: 'restored', verified: true, nextAction: 'none', evidence: {} }),
            { ...restore('postgresql', 20, { kind: 'restored', verified: false, nextAction: 'installAmcheckAndRunIntegrityCheck',
                integrity: { kind: 'unavailable', reason: 'amcheck_extension_missing', nextAction: 'installAmcheckAndRunIntegrityCheck' },
                evidence: {} }), settledAt: 60 },
        ];
        source.listOperations.mockImplementation(async (_id, _cursor, filters) => ({
            items: retained.filter(row => filters?.createdAtToMs === undefined || row.createdAt < filters.createdAtToMs)
                .map(projectActionOperationListSnapshotV1),
            nextCursor: null,
        }));
        const read = (cursor?: NonNullable<Awaited<ReturnType<typeof readDeploymentActivityPageV1>>['nextCursor']>) => {
            const input = {
                scope, owners: source, machineIds: ['machine-a'], query: { environmentId: environment.id, limit: 2, cursor },
                history: { readOperation: async (_id: string, operationId: string) => retained.find(row =>
                    row.operationId === (operationId === 'foreign' ? 'sqlite' : operationId)) ?? null },
            };
            return readDeploymentActivityPageV1(input);
        };
        const first = await read();
        expect(first.items.map(item => item.id)).toEqual(['operation:machine-a:sqlite', 'receipt:new']);
        expect(first.unavailableSources).toEqual([{ kind: 'machine', id: 'machine-a', code: 'action_operation_correspondence_mismatch' }]);
        expect(first.nextCursor).toEqual({ requestedAtMs: 30, id: 'receipt:new' });
        const second = await read(first.nextCursor!);
        expect(second.items.map(item => item.id)).toEqual(['operation:machine-a:postgresql', 'receipt:old']);
        expect(second.nextCursor).toBeNull();
    });
    it('keeps an unreadable receipt header in its original page slot', async () => {
        const source = owners();
        const other = createDeploymentEnvironmentHeaderV1({ id: 'other-env' });
        const headers = Array.from({ length: 31 }, (_, index) => ({
            ...receipt(`dep-${index + 1}`, 100 - index),
            environmentId: index % 2 === 0 ? environment.id : other.id,
        }));
        source.listEnvironments.mockResolvedValue({ items: [environment, other], nextCursor: null });
        source.listReceiptHeadersBatch.mockImplementation(async (ids, filters) => ids.map(environmentId => ({
            environmentId,
            items: headers.filter(row => row.environmentId === environmentId
                && (filters?.requestedAtToMs === undefined || row.requestedAtMs < filters.requestedAtToMs)),
            nextCursor: null,
        })));
        source.openReceipts.mockImplementation(async rows => ({
            items: rows.filter(row => row.id !== 'dep-1').map(row => ({ ...row, machineIds: ['machine-a'] })),
            ...(rows.some(row => row.id === 'dep-1') ? { coverage: 'partial' as const } : {}),
        }));
        const read = (cursor?: NonNullable<Awaited<ReturnType<typeof readDeploymentActivityPageV1>>['nextCursor']>) =>
            readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'], query: { limit: 30, cursor } });

        const first = await read();
        expect(first.items.map(item => item.id)).toEqual(headers.slice(0, 30).map(row => `receipt:${row.id}`));
        expect(first.coverage).toBe('partial');
        expect(first.nextCursor).toEqual({ requestedAtMs: 71, id: 'receipt:dep-30' });
        expect(source.openReceipts.mock.calls.map(([rows]) => rows.length)).toEqual([30]);
        expect(source.listReceipts).not.toHaveBeenCalled();

        const second = await read(first.nextCursor!);
        expect(second.items.map(item => item.id)).toEqual(['receipt:dep-31', 'operation:machine-a:restart']);
        expect(second.nextCursor).toBeNull();
    });

    it.each(['head', 'continuation', 'exact Environment'] as const)(
        'reports one placement gap and keeps later Machine matches in the %s read',
        async path => {
            const source = owners();
            const retained = (id: string, requestedAtMs: number) => createDeploymentReceiptHeaderV1({
                id, requestedAtMs, environmentId: environment.id, contentArtifactId: null,
            });
            const rows = [retained('retained-1', 40), retained('retained-2', 30), receipt('match', 20)];
            const nonMatch = { ...receipt('other-machine', 50), machineIds: ['machine-b'] };
            source.listReceiptHeadersBatch.mockResolvedValue([{
                environmentId: environment.id,
                items: path === 'continuation' ? [nonMatch] : rows,
                nextCursor: path === 'continuation' ? 'older' : null,
            }]);
            source.openReceipts.mockImplementation(async headers => ({
                items: headers.map(header => header.id === nonMatch.id ? nonMatch
                    : header.id === 'match' ? receipt('match', 20) : header),
            }));
            source.listReceipts.mockResolvedValue({ items: rows, nextCursor: null });
            const read = (machineId?: string) => readDeploymentActivityPageV1({
                scope, owners: source, machineIds: ['machine-a'],
                query: { limit: 10, kind: 'receipt', machineId,
                    environmentId: path === 'exact Environment' ? environment.id : undefined },
            });

            const all = await read();
            expect(all.items.map(item => item.id)).toEqual([
                ...(path === 'continuation' ? ['receipt:other-machine'] : []),
                'receipt:retained-1', 'receipt:retained-2', 'receipt:match',
            ]);
            expect(all.coverage).toBe('complete');
            const filtered = await read('machine-a');
            expect(filtered.items.map(item => item.id)).toEqual(['receipt:match']);
            expect(filtered.coverage).toBe('partial');
            expect(filtered.unavailableSources).toEqual([{
                kind: 'environment', id: environment.id, code: 'deployment_content_unavailable',
            }]);
            expect(filtered.nextCursor).toBeNull();
        },
    );

    it('merges owner history into stable pages without draining receipt history for the first page', async () => {
        const source = owners();
        const first = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'], query: { limit: 1 } });
        expect(first.items.map(item => item.id)).toEqual(['receipt:new']);
        expect(source.listReceiptHeadersBatch).toHaveBeenCalledTimes(1);
        expect(source.listReceipts).not.toHaveBeenCalled();
        const second = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 1, cursor: first.nextCursor! } });
        expect(second.items.map(item => item.id)).toEqual(['operation:machine-a:restart']);
        const third = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 1, cursor: second.nextCursor! } });
        expect(third.items.map(item => item.id)).toEqual(['receipt:old']);
        expect(third.nextCursor).toBeNull();
    });
    it.each([undefined, 'receipt'] as const)('keeps 32 deploys once across Activity pages for kind %s', async kind => {
        const headers = Array.from({ length: 32 }, (_, index) => receipt(`deploy-${index}`, 1000 - 10 * index));
        const snapshots = headers.map((header, index) => ({
            ...operation(header.actionOperationId, index === 1 ? 745 : header.requestedAtMs - 1),
            actionId: 'deployments.deploy',
            domainRef: { kind: 'deployment' as const, serverId: 'public-home-id',
                environmentId: environment.id, deploymentId: header.id },
        })).sort((a, b) => b.createdAt - a.createdAt);
        const pageByTime = (end?: number, cursor?: string, limit = 10) => {
            const remaining = headers.slice(cursor ? headers.findIndex(row => row.id === cursor) + 1 : 0)
                .filter(row => end === undefined || row.requestedAtMs < end);
            const items = remaining.slice(0, limit);
            return { items, nextCursor: remaining.length > limit ? items.at(-1)!.id : null };
        };
        const source = {
            ...owners(),
            readReceiptHeader: async (_environmentId: string, deploymentId: string) =>
                headers.find(row => row.id === deploymentId) ?? null,
        };
        source.listReceiptHeadersBatch.mockImplementation(async (_ids, filters) =>
            [{ environmentId: environment.id, ...pageByTime(filters?.requestedAtToMs, undefined, filters?.limitPerEnvironment) }]);
        source.listReceipts.mockImplementation(async (_id, cursor, filters) => pageByTime(filters?.requestedAtToMs, cursor));
        source.listOperations.mockImplementation(async (_id, cursor, filters) => {
            const remaining = snapshots.slice(cursor ? snapshots.findIndex(row => row.operationId === cursor) + 1 : 0)
                .filter(row => filters?.createdAtToMs === undefined || row.createdAt < filters.createdAtToMs);
            const items = remaining.slice(0, 7);
            return { items, nextCursor: remaining.length > 7 ? items.at(-1)!.operationId : null };
        });
        source.openReceipts.mockImplementation(async rows => ({
            items: rows.filter(row => row.id !== 'deploy-23'),
            coverage: rows.some(row => row.id === 'deploy-23') ? 'partial' : 'complete',
        }));
        const read = (cursor?: NonNullable<Awaited<ReturnType<typeof readDeploymentActivityPageV1>>['nextCursor']>) =>
            readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'], query: { limit: 25, kind, cursor } });

        const first = await read();
        expect(first.nextCursor).not.toBeNull();
        const head = first.items.map(row => row.id);
        const older = await read(first.nextCursor!);
        expect(first.items.map(row => row.id)).toEqual(head);
        const expected = headers.map(row => `receipt:${row.id}`);
        expect(older.items.map(row => row.id)).toEqual(expected.slice(25));
        expect(head).toEqual(expected.slice(0, 25));
        expect(older.nextCursor).toBeNull();
        expect(first.coverage).toBe('partial');
    });

    it('starts continuation at the cursor time without dropping same-timestamp rows', async () => {
        const source = owners();
        const newer = Array.from({ length: 10 }, (_, index) => receipt(`new-${index}`, 30 + index));
        source.listReceiptHeadersBatch.mockImplementation(async (_environmentIds, filters) => [{
            environmentId: environment.id,
            items: filters?.requestedAtToMs === 21 ? [receipt('a', 20)] : newer,
            nextCursor: filters?.requestedAtToMs === 21 ? null : 'older',
        }]);
        source.listOperations.mockImplementation(async (_machineId, cursor, filters) =>
            cursor || filters?.createdAtToMs === 21
                ? { items: [operation('a', 20)], nextCursor: null }
                : { items: newer.map(row => operation(row.id, row.requestedAtMs)), nextCursor: 'older' });

        const receipts = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { kind: 'receipt', limit: 1, cursor: { requestedAtMs: 20, id: 'receipt:b' } } });
        expect(receipts.items.map(item => item.id)).toEqual(['receipt:a']);
        expect(source.listReceiptHeadersBatch).toHaveBeenCalledTimes(1);

        const operations = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { kind: 'operation', limit: 1, cursor: { requestedAtMs: 20, id: 'operation:machine-a:b' } } });
        expect(operations.items.map(item => item.id)).toEqual(['operation:machine-a:a']);
        expect(source.listOperations).toHaveBeenCalledTimes(1);
        expect(source.listReceiptHeadersBatch.mock.lastCall?.[1]?.requestedAtToMs).toBeUndefined();
    });
    it('uses historical receipt placement and exact domain references for Project, Environment and Machine filters', async () => {
        const source = owners();
        source.listOperations.mockResolvedValue({ items: [operation('restart', 20), {
            ...operation('operation-new', 40), actionId: 'deployments.deploy',
            domainRef: { kind: 'deployment', serverId: 'home', environmentId: environment.id, deploymentId: 'new' },
        }, { ...operation('foreign', 50), scope: { accountId: 'another-account', machineId: 'machine-a' } }], nextCursor: null });
        const page = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a', 'machine-b'],
            query: { limit: 10, projectSourceId: environment.projectSourceId, environmentId: environment.id, machineId: 'machine-a' } });
        expect(page.items.map(item => item.id)).toEqual(['receipt:new', 'receipt:old']);
        expect(source.listOperations).toHaveBeenCalledTimes(1);
    });
    it('reports failed sources while retaining readable history and never classifies Inbox attention', async () => {
        const source = owners();
        source.listOperations.mockRejectedValue(Object.assign(new Error('Disconnected'), { code: 'machine_rpc_unavailable' }));
        const page = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'], query: { limit: 10 } });
        expect(page.items).toHaveLength(2);
        expect(page.unavailableSources).toEqual([{ kind: 'machine', id: 'machine-a', code: 'machine_rpc_unavailable' }]);
        expect(page.coverage).toBe('partial');
    });
    it('keeps independent deploy operations even when they reference an existing deployment', async () => {
        const source = owners();
        source.listOperations.mockResolvedValue({ items: [{ ...operation('backup', 40), actionId: 'deployments.backups.run',
            domainRef: { kind: 'deployment', serverId: 'home', environmentId: environment.id, deploymentId: 'new' } }], nextCursor: null });
        const page = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 10, environmentId: environment.id } });
        expect(page.items.map(item => item.id)).toEqual(['operation:machine-a:backup', 'receipt:new', 'receipt:old']);
    });
    it('does no reads for a cancelled demand', async () => {
        const source = owners();
        const abort = new AbortController();
        abort.abort();
        await expect(readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 10 }, signal: abort.signal })).rejects.toThrow();
        expect(source.listEnvironments).not.toHaveBeenCalled();
        expect(source.listOperations).not.toHaveBeenCalled();
    });
    it('passes requester and time selection to each history owner before paging and selects one item kind', async () => {
        const filters = { actorAccountId: scope.accountId, requestedAtFromMs: 10, requestedAtToMs: 30 };
        const source = owners();
        const page = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 1, kind: 'operation', ...filters } });
        expect(page.items.map(item => item.id)).toEqual(['operation:machine-a:restart']);
        expect(source.listReceiptHeadersBatch).toHaveBeenCalledWith([environment.id], { ...filters, limitPerEnvironment: 1 });
        expect(source.listOperations).toHaveBeenCalledWith('machine-a', undefined, {
            actorAccountId: scope.accountId, createdAtFromMs: 10, createdAtToMs: 30,
        });
        const receiptsOnly = owners();
        const receipts = await readDeploymentActivityPageV1({ scope, owners: receiptsOnly, machineIds: ['machine-a'],
            query: { limit: 1, kind: 'receipt' } });
        expect(receipts.items.map(item => item.id)).toEqual(['receipt:new']);
        expect(receiptsOnly.listOperations).not.toHaveBeenCalled();
    });
    it('keeps operation-only pages independent of unseen receipt pages and retains independent operations', async () => {
        const source = owners();
        const deploymentRef = { kind: 'deployment' as const, serverId: 'home', environmentId: environment.id, deploymentId: 'old' };
        source.listOperations.mockResolvedValue({ items: [
            { ...operation('older-root', 50), actionId: 'deployments.teardown', domainRef: deploymentRef },
            { ...operation('backup', 40), actionId: 'deployments.backups.run', domainRef: deploymentRef },
            { ...operation('unadmitted-root', 30), actionId: 'deployments.deploy', state: 'failed' },
            { ...operation('template-root', 20), actionId: 'deployments.templates.instantiate', domainRef: deploymentRef },
        ], nextCursor: null });
        const page = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 10, kind: 'operation' } });
        expect(page.items.map(item => item.id)).toEqual([
            'operation:machine-a:older-root', 'operation:machine-a:backup',
            'operation:machine-a:unadmitted-root', 'operation:machine-a:template-root',
        ]);
        expect(source.listReceiptHeadersBatch).toHaveBeenCalledTimes(1);
        expect(page.nextCursor).toBeNull();
    });
    it.each([undefined, 'operation'] as const)('keeps a repeated teardown with its own operation and requester visible for kind %s', async kind => {
        const source = owners();
        source.listReceiptHeadersBatch.mockResolvedValue([{
            environmentId: environment.id,
            items: [{ ...receipt('reused-teardown', 10),
                actionOperationId: 'original-teardown', requestedByAccountId: 'original-requester' }],
            nextCursor: null,
        }]);
        source.listOperations.mockResolvedValue({ items: [{ ...operation('repeated-teardown', 40),
            actionId: 'deployments.teardown', domainRef: { kind: 'deployment', serverId: 'home',
                environmentId: environment.id, deploymentId: 'reused-teardown' } }], nextCursor: null });
        const page = await readDeploymentActivityPageV1({ scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 10, ...(kind ? { kind } : {}) } });
        expect(page.items.map(item => item.id)).toEqual(kind === 'operation'
            ? ['operation:machine-a:repeated-teardown']
            : ['operation:machine-a:repeated-teardown', 'receipt:reused-teardown']);
        expect(source.listReceiptHeadersBatch).toHaveBeenCalledTimes(1);
        expect(page.nextCursor).toBeNull();
    });
    it('starts machine operation reads in parallel with environment discovery and applies receipt and environment filters after both settle', async () => {
        const source = owners();
        let releaseEnvironments!: (page: { items: typeof environment[]; nextCursor: null }) => void;
        const pendingEnvironments = new Promise<{ items: typeof environment[]; nextCursor: null }>(resolve => {
            releaseEnvironments = resolve;
        });
        source.listEnvironments.mockImplementation(() => pendingEnvironments);
        source.listOperations.mockResolvedValue({
            items: [
                { ...operation('operation-new', 40), actionId: 'deployments.deploy',
                    domainRef: { kind: 'deployment', serverId: 'home', environmentId: environment.id, deploymentId: 'new' } },
                { ...operation('other-env-op', 35), actionId: 'deployments.backups.run',
                    domainRef: { kind: 'deployment', serverId: 'home', environmentId: 'other-env', deploymentId: 'x' } },
                { ...operation('backup', 25), actionId: 'deployments.backups.run',
                    domainRef: { kind: 'deployment', serverId: 'home', environmentId: environment.id, deploymentId: 'new' } },
            ],
            nextCursor: null,
        });
        const pending = readDeploymentActivityPageV1({
            scope, owners: source, machineIds: ['machine-a'],
            query: { limit: 10, environmentId: environment.id },
        });
        await Promise.resolve();
        expect(source.listEnvironments).toHaveBeenCalledTimes(1);
        expect(source.listOperations).toHaveBeenCalledTimes(1);
        releaseEnvironments({ items: [environment], nextCursor: null });
        const page = await pending;
        expect(page.items.map(item => item.id)).toEqual(['receipt:new', 'operation:machine-a:backup', 'receipt:old']);
    });
    it('suppresses receipt-backed operations using currentDeployments without opening receipt artifacts on operation-only reads', async () => {
        const environments = Array.from({ length: 50 }, (_, index) =>
            createDeploymentEnvironmentHeaderV1({ id: `env-op-${index}`, projectSourceId: `src-op-${index}` }),
        );
        const currentDeployments = environments.slice(0, 10).map((env, index) => {
            const at = 2_000 + index * 10;
            return createDeploymentReceiptHeaderV1({
                id: `dep-op-${index}`,
                environmentId: env.id,
                requestedAtMs: at,
                startedAtMs: at + 1,
                settledAtMs: at + 2,
                actionOperationId: `op-backed-${index}`,
            });
        });
        const openReceipts = vi.fn(async () => ({ items: [] }));
        const listReceipts = vi.fn<DeploymentActivityReadOwnersV1['listReceipts']>(async () => ({ items: [], nextCursor: null }));
        const source = {
            listEnvironments: vi.fn(async () => ({ items: environments, currentDeployments, nextCursor: null })),
            readReceiptHeader: noReceiptHeader,
            listReceipts,
            listReceiptHeadersBatch: vi.fn(async () => []),
            openReceipts,
            listOperations: vi.fn<DeploymentActivityReadOwnersV1['listOperations']>(async () => ({
                items: [
                    operation('op-backed-0', 2_500),
                    operation('op-standalone', 2_400),
                ],
                nextCursor: null,
            })),
        };

        const page = await readDeploymentActivityPageV1({
            scope,
            owners: source,
            machineIds: ['machine-a'],
            query: { limit: 30, kind: 'operation' },
        });
        expect(listReceipts).toHaveBeenCalledTimes(0);
        expect(openReceipts).toHaveBeenCalledTimes(0);
        expect(page.items.map((item) => item.id)).toEqual(['operation:machine-a:op-standalone']);
    });
    it('reads full multi-deployment history per Environment via 1 batched header call and opens only the visible page', async () => {
        const environments = Array.from({ length: 100 }, (_, index) =>
            createDeploymentEnvironmentHeaderV1({ id: `env-batch-${index}`, projectSourceId: `src-batch-${index}` }),
        );
        // Each of the top 20 Environments has 2 deployments (newer + older) to prove older history is preserved.
        const allReceiptsByEnv = new Map<string, ReturnType<typeof createDeploymentReceiptHeaderV1>[]>();
        for (let index = 0; index < 20; index++) {
            const env = environments[index]!;
            const olderAt = 1_000 + index * 20;
            const newerAt = olderAt + 10;
            allReceiptsByEnv.set(env.id, [
                createDeploymentReceiptHeaderV1({
                    id: `dep-${index}-new`,
                    environmentId: env.id,
                    requestedAtMs: newerAt,
                    startedAtMs: newerAt + 1,
                    settledAtMs: newerAt + 2,
                    actionOperationId: `op-${index}-new`,
                }),
                createDeploymentReceiptHeaderV1({
                    id: `dep-${index}-old`,
                    environmentId: env.id,
                    requestedAtMs: olderAt,
                    startedAtMs: olderAt + 1,
                    settledAtMs: olderAt + 2,
                    actionOperationId: `op-${index}-old`,
                }),
            ]);
        }
        const currentDeployments = [...allReceiptsByEnv.values()].map((rows) => rows[0]!);
        const listReceiptHeadersBatch = vi.fn(async (environmentIds: readonly string[], filters?: { requestedAtToMs?: number; limitPerEnvironment?: number }) =>
            environmentIds.map((environmentId) => {
                const rows = (allReceiptsByEnv.get(environmentId) ?? []).filter(
                    (row) => filters?.requestedAtToMs === undefined || row.requestedAtMs < filters.requestedAtToMs,
                );
                const limit = filters?.limitPerEnvironment ?? 100;
                return {
                    environmentId,
                    items: rows.slice(0, limit),
                    nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
                };
            }),
        );
        const openReceipts = vi.fn(async (headers: readonly ReturnType<typeof createDeploymentReceiptHeaderV1>[]) => ({
            items: headers.map((header) => ({ ...header, machineIds: ['machine-a'] })),
        }));
        const listReceipts = vi.fn<DeploymentActivityReadOwnersV1['listReceipts']>(async () => ({
            items: [],
            nextCursor: null,
        }));
        const source = {
            listEnvironments: vi.fn(async () => ({ items: environments, currentDeployments, nextCursor: null })),
            readReceiptHeader: noReceiptHeader,
            listReceipts,
            listReceiptHeadersBatch,
            openReceipts,
            listOperations: vi.fn<DeploymentActivityReadOwnersV1['listOperations']>(async () => ({
                items: [
                    // Operations corresponding to BOTH a current receipt AND an older historical receipt must be suppressed.
                    operation('op-19-new', 1_390),
                    operation('op-19-old', 1_380),
                    operation('op-standalone', 1_385),
                ],
                nextCursor: null,
            })),
        };

        const first = await readDeploymentActivityPageV1({
            scope,
            owners: source,
            machineIds: ['machine-a'],
            query: { limit: 30 },
        });
        expect(listReceipts).toHaveBeenCalledTimes(0);
        expect(listReceiptHeadersBatch).toHaveBeenCalledTimes(1);
        expect(openReceipts).toHaveBeenCalledTimes(1);
        expect(openReceipts.mock.calls[0]?.[0]).toHaveLength(30);
        expect(first.items).toHaveLength(30);
        // Both newer AND older receipts of env-batch-19 appear, and their backing operations are suppressed.
        expect(first.items.slice(0, 3).map((item) => item.id)).toEqual([
            'receipt:dep-19-new',
            'operation:machine-a:op-standalone',
            'receipt:dep-19-old',
        ]);
        expect(first.nextCursor).not.toBeNull();

        const second = await readDeploymentActivityPageV1({
            scope,
            owners: source,
            machineIds: ['machine-a'],
            query: { limit: 30, cursor: first.nextCursor! },
        });
        expect(listReceipts).toHaveBeenCalledTimes(0);
        expect(listReceiptHeadersBatch).toHaveBeenCalledTimes(2);
        expect(openReceipts).toHaveBeenCalledTimes(2);
        // Remaining 11 receipts (40 total + 1 standalone op = 41 rows; page 1 had 30 -> page 2 has 11).
        expect(second.items).toHaveLength(11);
        expect(second.items.at(-1)?.id).toBe('receipt:dep-0-old');
        expect(second.nextCursor).toBeNull();
    });
    it('stops paging environments once query.environmentId is found instead of draining later pages', async () => {
        const other = createDeploymentEnvironmentHeaderV1({ id: 'env-other', projectSourceId: 'src-other' });
        const listEnvironments = vi.fn(async (cursor?: string) => cursor
            ? { items: [other], nextCursor: null }
            : { items: [environment], nextCursor: 'page-2' });
        const source = {
            ...owners(),
            listEnvironments,
        };
        const page = await readDeploymentActivityPageV1({
            scope,
            owners: source,
            machineIds: ['machine-a'],
            query: { limit: 10, environmentId: environment.id },
        });
        expect(listEnvironments).toHaveBeenCalledTimes(1);
        expect(source.listReceiptHeadersBatch).not.toHaveBeenCalled();
        expect(page.items.map(item => item.id)).toEqual(['receipt:new', 'receipt:old']);
    });
    it('stops operation cursor pagination per machine once remaining timestamps fall below the limit-th collected item', async () => {
        const machineAOps = [
            [operation('a-1', 100), operation('a-2', 90)],
            [operation('a-3', 80), operation('a-4', 70)],
            [operation('a-5', 60), operation('a-6', 50)],
        ];
        const machineBOps = [
            [{ ...operation('b-1', 95), scope: { accountId: scope.accountId, machineId: 'machine-b' } },
             { ...operation('b-2', 85), scope: { accountId: scope.accountId, machineId: 'machine-b' } }],
            [{ ...operation('b-3', 75), scope: { accountId: scope.accountId, machineId: 'machine-b' } },
             { ...operation('b-4', 65), scope: { accountId: scope.accountId, machineId: 'machine-b' } }],
        ];
        const listOperations = vi.fn<DeploymentActivityReadOwnersV1['listOperations']>(async (machineId, cursor) => {
            const pages = machineId === 'machine-a' ? machineAOps : machineBOps;
            const index = cursor ? Number(cursor) : 0;
            return {
                items: pages[index] ?? [],
                nextCursor: index + 1 < pages.length ? String(index + 1) : null,
            };
        });
        const source = {
            ...owners(),
            listEnvironments: vi.fn(async () => ({ items: [], nextCursor: null })),
            listOperations,
        };
        const page = await readDeploymentActivityPageV1({
            scope,
            owners: source,
            machineIds: ['machine-a', 'machine-b'],
            query: { limit: 2, kind: 'operation' },
        });
        expect(page.items.map(item => item.id)).toEqual(['operation:machine-a:a-1', 'operation:machine-b:b-1']);
        expect(page.nextCursor).toEqual({ requestedAtMs: 95, id: 'operation:machine-b:b-1' });
        // Page 1 of machine-a ends at 90 (< 95, the 2nd item) and page 1 of machine-b ends at 85 (< 95).
        // Neither machine should drain page 2 or page 3.
        expect(listOperations).toHaveBeenCalledTimes(2);
    });
    it('continues unfinished batched receipt sources when Machine filtering empties the head batch (31-row sparse match and truly empty)', async () => {
        const receiptsById = new Map<string, ReturnType<typeof receipt>>();
        const allHeaders = Array.from({ length: 31 }, (_, index) => {
            const rank = 30 - index; // 30 (newest) down to 0 (oldest)
            const id = `dep-${rank}`;
            const header = createDeploymentReceiptHeaderV1({
                id,
                environmentId: environment.id,
                requestedAtMs: 1_000 + rank * 10,
                startedAtMs: 1_001 + rank * 10,
                settledAtMs: 1_002 + rank * 10,
                actionOperationId: `op-${id}`,
            });
            receiptsById.set(id, { ...header, machineIds: [rank === 0 ? 'machine-a' : 'machine-b'] });
            return header;
        });

        const makeOwners = (overrideMachine?: string) => {
            const listReceiptHeadersBatch = vi.fn(async (environmentIds: readonly string[], filters?: { limitPerEnvironment?: number }) =>
                environmentIds.map((environmentId) => {
                    const limit = filters?.limitPerEnvironment ?? 30;
                    const slice = environmentId === environment.id ? allHeaders.slice(0, limit) : [];
                    return {
                        environmentId,
                        items: slice,
                        nextCursor: environmentId === environment.id && allHeaders.length > limit ? slice.at(-1)!.id : null,
                    };
                }),
            );
            const openReceipts = vi.fn(async (headers: readonly ReturnType<typeof createDeploymentReceiptHeaderV1>[]) => ({
                items: headers.map((header) => ({
                    ...receiptsById.get(header.id)!,
                    ...(overrideMachine ? { machineIds: [overrideMachine] } : {}),
                })),
            }));
            const listReceipts = vi.fn<DeploymentActivityReadOwnersV1['listReceipts']>(async (_environmentId, cursor) => {
                const startIndex = cursor ? allHeaders.findIndex((h) => h.id === cursor) + 1 : 0;
                const slice = allHeaders.slice(startIndex, startIndex + 30);
                return {
                    items: slice.map((header) => ({
                        ...receiptsById.get(header.id)!,
                        ...(overrideMachine ? { machineIds: [overrideMachine] } : {}),
                    })),
                    nextCursor: startIndex + slice.length < allHeaders.length ? slice.at(-1)!.id : null,
                };
            });
            return {
                listEnvironments: vi.fn(async () => ({ items: [environment], nextCursor: null })),
                listReceiptHeadersBatch,
                openReceipts,
                readReceiptHeader: noReceiptHeader,
                listReceipts,
                listOperations: vi.fn<DeploymentActivityReadOwnersV1['listOperations']>(async () => ({ items: [], nextCursor: null })),
            };
        };

        // 30 newer receipts belong to machine-b; the 31st (oldest) belongs to machine-a.
        const sparseOwners = makeOwners();
        const sparsePage = await readDeploymentActivityPageV1({
            scope,
            owners: sparseOwners,
            machineIds: ['machine-a'],
            query: { limit: 30, kind: 'receipt', machineId: 'machine-a' },
        });
        expect(sparsePage.items.map((item) => item.id)).toEqual(['receipt:dep-0']);
        expect(sparsePage.nextCursor).toBeNull();
        expect(sparsePage.coverage).toBe('complete');
        expect(sparseOwners.listReceiptHeadersBatch).toHaveBeenCalledTimes(1);
        expect(sparseOwners.listReceipts).toHaveBeenCalledTimes(1);
        expect(sparseOwners.listReceipts).toHaveBeenCalledWith(environment.id, 'dep-1', expect.any(Object));
        expect(sparseOwners.listOperations).not.toHaveBeenCalled();

        // Truly empty filtered result: all 31 receipts belong to machine-b.
        const emptyOwners = makeOwners('machine-b');
        const emptyPage = await readDeploymentActivityPageV1({
            scope,
            owners: emptyOwners,
            machineIds: ['machine-a'],
            query: { limit: 30, kind: 'receipt', machineId: 'machine-a' },
        });
        expect(emptyPage.items).toEqual([]);
        expect(emptyPage.nextCursor).toBeNull();
        expect(emptyPage.coverage).toBe('complete');
        expect(emptyOwners.listReceipts).toHaveBeenCalledTimes(1);
    });
    it('continues an unfinished Environment whose unread range can outrank an already-matched receipt, then stops at the page edge', async () => {
        const env1 = createDeploymentEnvironmentHeaderV1({ id: 'env-1', projectSourceId: 'src-1' });
        const env2 = createDeploymentEnvironmentHeaderV1({ id: 'env-2', projectSourceId: 'src-2' });
        const mk = (envId: string, id: string, at: number, machineId: string) => ({
            ...createDeploymentReceiptHeaderV1({
                id,
                environmentId: envId,
                requestedAtMs: at,
                startedAtMs: at + 1,
                settledAtMs: at + 2,
                actionOperationId: `op-${id}`,
            }),
            machineIds: [machineId],
        });
        const env1All = [
            mk(env1.id, 'e1-300', 300, 'machine-b'),
            mk(env1.id, 'e1-250', 250, 'machine-a'),
            mk(env1.id, 'e1-100', 100, 'machine-a'),
        ];
        const env2All = [
            mk(env2.id, 'e2-200', 200, 'machine-a'),
        ];
        const byId = new Map([...env1All, ...env2All].map((r) => [r.id, r]));

        const listReceiptHeadersBatch = vi.fn(async () => [
            { environmentId: env1.id, items: [env1All[0]!], nextCursor: env1All[0]!.id },
            { environmentId: env2.id, items: [env2All[0]!], nextCursor: null },
        ]);
        const openReceipts = vi.fn(async (headers: readonly ReturnType<typeof createDeploymentReceiptHeaderV1>[]) => ({
            items: headers.map((h) => byId.get(h.id)!),
        }));
        const listReceipts = vi.fn<DeploymentActivityReadOwnersV1['listReceipts']>(async (environmentId, cursor) => {
            const rows = environmentId === env1.id ? env1All : env2All;
            const start = cursor ? rows.findIndex((r) => r.id === cursor) + 1 : 0;
            const slice = rows.slice(start, start + 1);
            return {
                items: slice,
                nextCursor: start + slice.length < rows.length ? slice.at(-1)!.id : null,
            };
        });
        const source = {
            listEnvironments: vi.fn(async () => ({ items: [env1, env2], nextCursor: null })),
            listReceiptHeadersBatch,
            openReceipts,
            readReceiptHeader: noReceiptHeader,
            listReceipts,
            listOperations: vi.fn<DeploymentActivityReadOwnersV1['listOperations']>(async () => ({
                items: [operation('op-e1-250', 250)],
                nextCursor: null,
            })),
        };

        const page = await readDeploymentActivityPageV1({
            scope,
            owners: source,
            machineIds: ['machine-a'],
            query: { limit: 1, machineId: 'machine-a' },
        });
        // env1's continuation (e1-250 @ 250) outranks env2's already-matched e2-200 @ 200,
        // suppresses its backing operation op-e1-250, and stops before draining e1-100 @ 100.
        expect(page.items.map((item) => item.id)).toEqual(['receipt:e1-250']);
        expect(page.nextCursor).toEqual({ requestedAtMs: 250, id: 'receipt:e1-250' });
        expect(page.coverage).toBe('complete');
        expect(listReceipts).toHaveBeenCalledTimes(1);
        expect(listReceipts).toHaveBeenCalledWith(env1.id, 'e1-300', expect.any(Object));
    });
});
