import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';
import { inTxPostgresControlStatementMock, installDbModuleMock } from '@/app/api/testkit/dbMocks';

const transaction = vi.fn();
installDbModuleMock(() => ({
    db: {
        $transaction: transaction,
    },
}));

const { inTx } = await import('@/storage/inTx');
const { publishDeploymentChangesInTx } = await import('./deploymentPublication');
const {
    hasCurrentDeploymentDomainCaptureInTx,
    hasCurrentTemporaryDeploymentDomainInTx,
    isAcceptedDeploymentDomainTransitionInTx,
    readDeploymentDomainInTx,
    readDeploymentDomainOperationalDestinationsInTx,
} = await import('./deploymentDomainService');
const { setMachineConnectorSecretGrantInTx } = await import('./environmentSecretGrantRepository');

const SOURCE = {
    id: 'source-1',
    owner: { kind: 'account' as const, accountId: 'acc-1' },
    projectId: 'proj-1',
    name: 'demo',
    provider: 'github' as const,
    repositoryUrl: 'https://github.com/happier/demo',
    defaultBranch: 'main',
    revision: 1,
} as const;

describe('Flow #12 Deployments lifecycle W79 performance cost contracts', () => {
    it('#12A: publishDeploymentChangesInTx batches multi-recipient + activityChanged publication into 1 DB batch instead of 2*N per-account writes', async () => {
        const prevDbProvider = process.env.HAPPIER_DB_PROVIDER;
        process.env.HAPPIER_DB_PROVIDER = 'postgres';
        const queryRawCalls: string[] = [];
        try {
            const accountIds = Array.from({ length: 12 }, (_, idx) => `acc-${String(idx + 1).padStart(2, '0')}`);
            const mockTx = {
                ...inTxPostgresControlStatementMock,
                $queryRawUnsafe: vi.fn(async (sql: string, payloadJson?: string) => {
                    queryRawCalls.push(sql);
                    if (sql.includes('jsonb_to_recordset') && typeof payloadJson === 'string') {
                        const rows = JSON.parse(payloadJson) as Array<{ accountId: string; entityId: string; hint: unknown }>;
                        return rows.map((row, idx) => ({
                            accountId: row.accountId,
                            cursor: idx + 1,
                            entityId: row.entityId,
                            hint: row.hint,
                        }));
                    }
                    if (sql.includes('AccountChange')) {
                        return [{ cursor: 1, hint: null, artifactKind: null }];
                    }
                    return [];
                }),
                $executeRawUnsafe: vi.fn(async () => accountIds.length),
                account: {
                    findMany: vi.fn(async () => accountIds.map((id) => ({ id, seq: 10 }))),
                },
                accountChange: {
                    deleteMany: vi.fn(async () => ({ count: 0 })),
                    createMany: vi.fn(async () => ({ count: accountIds.length * 2 })),
                    upsert: vi.fn(async () => ({ hint: null })),
                },
            };

            transaction.mockImplementationOnce(async (fn: (tx: Tx) => Promise<void>) => await fn(mockTx as unknown as Tx));

            await inTx(async (tx) => {
                await publishDeploymentChangesInTx(
                    tx,
                    { source: SOURCE as never },
                    'env-1',
                    5,
                    'dep-1',
                    true,
                    accountIds,
                );
            });

            // BEFORE: markAccountsChanged looped per-account * 2 calls = 24 separate AccountChange CTEs.
            // AFTER: publishDeploymentChangesBatchInTx issues 1 batched CTE for all 12 accounts and both change entries.
            const publishQueries = queryRawCalls.filter((sql) => sql.includes('AccountChange'));
            expect(publishQueries).toHaveLength(1);
        } finally {
            if (prevDbProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
            else process.env.HAPPIER_DB_PROVIDER = prevDbProvider;
        }
    });

    it('#12B: readDeploymentDomainInTx omits unused targetLink join and domain capture/destination readers select narrow columns', async () => {
        const findFirstCalls: Array<Record<string, unknown>> = [];
        const findManyCalls: Array<Record<string, unknown>> = [];
        const tx = {
            deploymentEnvironment: {
                findUnique: vi.fn(async () => ({
                    id: 'env-1',
                    projectSourceId: 'source-1',
                    revision: 3,
                    deletedAt: null,
                })),
            },
            projectSource: {
                findMany: vi.fn(async () => [{
                    id: 'source-1',
                    revision: 1,
                    name: 'demo',
                    repository: null,
                    defaultRef: null,
                    subdir: null,
                    audience: [],
                    owner: { kind: 'account', accountId: 'acc-1' },
                    createdByAccountId: 'acc-1',
                    createdAt: new Date('2026-12-01T00:00:00Z'),
                    attachments: [],
                    deletedAt: null,
                }]),
            },
            deploymentDomain: {
                findFirst: vi.fn(async (args: Record<string, unknown>) => {
                    findFirstCalls.push(args);
                    return null;
                }),
                findMany: vi.fn(async (args: Record<string, unknown>) => {
                    findManyCalls.push(args);
                    return [];
                }),
            },
            serverIdentity: {
                findUnique: vi.fn(async () => ({ id: 'server-1' })),
            },
        } as unknown as Tx;

        await readDeploymentDomainInTx(
            tx,
            'acc-1',
            { serverId: 'server-1', environmentId: 'env-1', domainId: 'dom-1' } as never,
            {},
            { environmentId: 'env-1' } as never,
        );
        expect(findFirstCalls).toHaveLength(1);
        expect(findFirstCalls[0]).not.toHaveProperty('include');

        await hasCurrentDeploymentDomainCaptureInTx(tx, {
            environmentId: 'env-1',
            domainId: 'dom-1',
            expectedDomainRevision: 1,
            capture: {
                placement: {
                    environmentId: 'env-1',
                    targetLinkId: 'link-1',
                    machineId: 'm-1',
                    installationId: 'i-1',
                    actionOperationId: 'op-1',
                },
            } as never,
        });
        expect(findFirstCalls[1]?.select).toEqual({ state: true, capturedPlacements: true });

        const binding = {
            target: { kind: 'machine', machineId: 'm-1' },
            machineId: 'm-1',
            installationId: 'i-1',
            accountId: 'acc-1',
            serverIdentityId: 'server-1',
            requestId: 'req-1',
            requestEnvelopeDigest: 'digest-1',
        } as never;

        await hasCurrentTemporaryDeploymentDomainInTx(tx, binding, {
            kind: 'domainTemporary',
            actionId: 'deployments.domains.add',
            expectedDomainRevision: 1,
            input: { environmentId: 'env-1', domainId: 'dom-1' },
            providerPlacement: { workload: 'w-1' },
        } as never);
        expect(findFirstCalls[2]?.select).toEqual({ state: true, capturedPlacements: true });

        await isAcceptedDeploymentDomainTransitionInTx(tx, binding, {
            environmentId: 'env-1',
            domainId: 'dom-1',
            expectedDomainRevision: 1,
            observations: [],
            providerObservation: { placement: { workload: 'w-1' } },
        } as never);
        expect(findFirstCalls[3]?.select).toEqual({ state: true, capturedPlacements: true });

        await readDeploymentDomainOperationalDestinationsInTx(tx, {
            environmentId: 'env-1',
            domainIds: ['dom-1', 'dom-2'],
        });
        expect(findManyCalls).toHaveLength(1);
        expect(findManyCalls[0]?.select).toEqual({ id: true, capturedPlacements: true });
    });

    it('#12B: setMachineConnectorSecretGrantInTx deletes with a single deleteMany (no wide findUnique + delete)', async () => {
        const findUnique = vi.fn(async () => null);
        const del = vi.fn(async () => ({}));
        const deleteMany = vi.fn(async () => ({ count: 1 }));
        const tx = {
            machineSecretGrant: {
                findUnique,
                delete: del,
                deleteMany,
            },
        } as unknown as Tx;

        const result = await setMachineConnectorSecretGrantInTx(tx, {
            subject: {
                v: 1,
                kind: 'connectorToken',
                machineId: 'machine-1',
                installationId: 'install-1',
                provider: { kind: 'builtIn', id: 'vercel' },
                connectorId: 'conn-1',
            } as never,
            grant: null,
        });

        expect(result).toBeNull();
        expect(deleteMany).toHaveBeenCalledTimes(1);
        expect(findUnique).not.toHaveBeenCalled();
        expect(del).not.toHaveBeenCalled();
    });
});
