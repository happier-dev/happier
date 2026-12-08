import { randomUUID } from 'node:crypto';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

import { listDeploymentReceiptsInTx } from './deploymentReadService';

describe('settlement-ordered bounded deployment receipt history (R4 #22)', () => {
    const serverId = `srv_${'e'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-deployment-receipt-settlement-',
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('pages settled receipts newest-first by settledAt and id with bounded DB pages, out-of-order settlement, ties, and regression-window parity', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: 'Settlement order history',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: encodePlainMachineStoredContent({
                    host: 'Settlement order host',
                    platform: 'linux',
                    happyCliVersion: 'test',
                    homeDir: '/tmp',
                    happyHomeDir: '/tmp/happier',
                }),
                dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId: randomUUID(),
            },
        });
        const envArtifact = await createArtifact({
            actorUserId: owner.id,
            artifactId: randomUUID(),
            kind: 'v1:other:deployment-environment.v1',
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Settlement order' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!envArtifact.ok) throw new Error(envArtifact.error);

        const [environment, otherEnvironment] = await Promise.all([0, 1].map(() =>
            db.deploymentEnvironment.create({
                data: {
                    projectSourceId: source.source.id,
                    createdByAccountId: owner.id,
                    controllerMachineId: machine.id,
                    protection: 'nonProduction',
                    purpose: 'standard',
                    deployerMode: 'managers',
                    contentArtifactId: envArtifact.artifact.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            }),
        ));

        const [link, otherLink] = await Promise.all([environment, otherEnvironment].map(env =>
            db.deploymentTargetLink.create({
                data: {
                    environmentId: env.id,
                    createdByAccountId: owner.id,
                    role: 'runtime',
                    sourceKind: 'host',
                    hostTargetId: 'own-server',
                    targetKind: 'ownServer',
                    state: 'configured',
                    contentArtifactId: envArtifact.artifact.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                },
            }),
        ));

        const baseReceipt = {
            environmentId: environment.id,
            targetLinkId: link.id,
            requestedByAccountId: owner.id,
            contentArtifactId: envArtifact.artifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        };

        // 48 older succeeded deployments to force multi-page history when paging by requestedAt.
        const olderReceipts = Array.from({ length: 48 }, (_, index) => ({
            ...baseReceipt,
            id: `dep-older-${String(index).padStart(3, '0')}`,
            operation: 'deploy',
            state: 'succeeded',
            requestKey: randomUUID(),
            actionOperationId: randomUUID(),
            requestedAt: new Date(10_000 + index * 10),
            settledAt: new Date(10_005 + index * 10),
        }));

        // Out-of-order settlement + exact settledAt tie + unsettled + teardown + failed.
        const specialReceipts = [
            // Older requestedAt (20_000) that settled LAST (90_000) — must lead deploy settlements.
            {
                ...baseReceipt,
                id: 'dep-late-settle',
                operation: 'deploy',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(20_000),
                settledAt: new Date(90_000),
            },
            // Exact settledAt tie at 80_000 — id DESC must put dep-tie-b before dep-tie-a.
            {
                ...baseReceipt,
                id: 'dep-tie-a',
                operation: 'deploy',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(25_000),
                settledAt: new Date(80_000),
            },
            {
                ...baseReceipt,
                id: 'dep-tie-b',
                operation: 'deploy',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(24_000),
                settledAt: new Date(80_000),
            },
            // Newer requestedAt (30_000) that settled EARLIER (70_000).
            {
                ...baseReceipt,
                id: 'dep-early-settle',
                operation: 'deploy',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(30_000),
                settledAt: new Date(70_000),
            },
            // Succeeded teardown settled even later (95_000) — included in state='succeeded' list, filtered by regression consumer.
            {
                ...baseReceipt,
                id: 'dep-teardown-latest',
                operation: 'teardown',
                state: 'succeeded',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(29_000),
                settledAt: new Date(95_000),
            },
            // Failed receipt settled at 96_000 — excluded by state='succeeded'.
            {
                ...baseReceipt,
                id: 'dep-failed-latest',
                operation: 'deploy',
                state: 'failed',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(31_000),
                settledAt: new Date(96_000),
            },
            // Unsettled in-progress receipt — excluded by orderBy='settledAt' and invalid as settlement cursor.
            {
                ...baseReceipt,
                id: 'dep-unsettled-running',
                operation: 'deploy',
                state: 'running',
                requestKey: randomUUID(),
                actionOperationId: randomUUID(),
                requestedAt: new Date(99_000),
                settledAt: null,
            },
        ];

        const foreignReceiptId = 'dep-other-env';
        await db.deployment.createMany({
            data: [
                ...olderReceipts,
                ...specialReceipts,
                {
                    environmentId: otherEnvironment.id,
                    targetLinkId: otherLink.id,
                    requestedByAccountId: owner.id,
                    contentArtifactId: envArtifact.artifact.id,
                    contentHeaderVersion: 1,
                    contentBodyVersion: 1,
                    id: foreignReceiptId,
                    operation: 'deploy',
                    state: 'succeeded',
                    requestKey: randomUUID(),
                    actionOperationId: randomUUID(),
                    requestedAt: new Date(50_000),
                    settledAt: new Date(99_500),
                },
            ],
        });

        // 1. Baseline: full history paged by requestedAt and sorted in memory by settledAtMs (what regression.ts did).
        const fullRequestedOrder: Array<{ id: string; operation: string; settledAtMs?: number }> = [];
        let reqCursor: string | undefined;
        do {
            const page = await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
                serverId,
                environmentId: environment.id,
                state: 'succeeded',
                limit: 10,
                ...(reqCursor ? { cursor: reqCursor } : {}),
            }));
            expect(page.ok).toBe(true);
            if (!page.ok) throw new Error(page.error);
            fullRequestedOrder.push(...page.items);
            reqCursor = page.nextCursor ?? undefined;
        } while (reqCursor);
        const baselineWindows = fullRequestedOrder
            .filter((item): item is { id: string; operation: string; settledAtMs: number } =>
                item.operation !== 'teardown' && item.settledAtMs !== undefined)
            .sort((a, b) => (b.settledAtMs - a.settledAtMs) || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0))
            .slice(0, 2);

        // 2. Settlement-ordered bounded read: verify 1 bounded page selects the exact same qualifying windows.
        const returnedRowCounts: number[] = [];
        const findManyCalls: unknown[] = [];
        const stop = observePrismaRequests(db, {
            before: request => {
                if (request.model === 'Deployment' && request.action === 'findMany') findManyCalls.push(request.args);
            },
            after: (request, result) => {
                if (request.model === 'Deployment' && request.action === 'findMany') {
                    returnedRowCounts.push(Array.isArray(result) ? result.length : -1);
                }
            },
        });
        try {
            const firstBoundedPage = await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
                serverId,
                environmentId: environment.id,
                state: 'succeeded',
                orderBy: 'settledAt',
                limit: 3,
            }));
            expect(firstBoundedPage.ok).toBe(true);
            if (!firstBoundedPage.ok) throw new Error(firstBoundedPage.error);

            expect(findManyCalls).toHaveLength(1);
            expect(returnedRowCounts).toEqual([4]); // limit + 1 sentinel only, never full history.
            expect(firstBoundedPage.items.map(item => item.id)).toEqual([
                'dep-teardown-latest',
                'dep-late-settle',
                'dep-tie-b',
            ]);
            expect(firstBoundedPage.nextCursor).toBe('dep-tie-b');

            // Top two non-teardown deployments match baselineWindows identically with 1 bounded page.
            const boundedWindows = firstBoundedPage.items
                .filter((item): item is typeof item & { settledAtMs: number } =>
                    item.operation !== 'teardown' && item.settledAtMs !== undefined)
                .slice(0, 2);
            expect(boundedWindows.map(item => ({ id: item.id, settledAtMs: item.settledAtMs })))
                .toEqual(baselineWindows.map(item => ({ id: item.id, settledAtMs: item.settledAtMs })));

            // Continue across the exact settledAt=80_000 tie boundary (dep-tie-b -> dep-tie-a -> dep-early-settle).
            const secondBoundedPage = await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
                serverId,
                environmentId: environment.id,
                state: 'succeeded',
                orderBy: 'settledAt',
                limit: 2,
                cursor: firstBoundedPage.nextCursor!,
            }));
            expect(secondBoundedPage.ok).toBe(true);
            if (!secondBoundedPage.ok) throw new Error(secondBoundedPage.error);
            expect(secondBoundedPage.items.map(item => item.id)).toEqual(['dep-tie-a', 'dep-early-settle']);
            expect(secondBoundedPage.nextCursor).toBe('dep-early-settle');
        } finally {
            stop();
        }

        // 3. Full walk with orderBy='settledAt' (unfiltered by state) excludes unsettled rows and matches settled order with zero duplicates/skips.
        const walkedIds: string[] = [];
        let walkCursor: string | undefined;
        do {
            const page = await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
                serverId,
                environmentId: environment.id,
                orderBy: 'settledAt',
                limit: 15,
                ...(walkCursor ? { cursor: walkCursor } : {}),
            }));
            expect(page.ok).toBe(true);
            if (!page.ok) throw new Error(page.error);
            walkedIds.push(...page.items.map(item => item.id));
            walkCursor = page.nextCursor ?? undefined;
        } while (walkCursor);
        expect(walkedIds).not.toContain('dep-unsettled-running');
        expect(walkedIds).toHaveLength(54); // 48 older + 6 settled special receipts.
        expect(new Set(walkedIds).size).toBe(54);
        expect(walkedIds.slice(0, 6)).toEqual([
            'dep-failed-latest',
            'dep-teardown-latest',
            'dep-late-settle',
            'dep-tie-b',
            'dep-tie-a',
            'dep-early-settle',
        ]);

        // 4. Default orderBy ('requestedAt') remains intact and still leads with unsettled newest request.
        const defaultPage = await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
            serverId,
            environmentId: environment.id,
            limit: 2,
        }));
        expect(defaultPage.ok).toBe(true);
        if (!defaultPage.ok) throw new Error(defaultPage.error);
        expect(defaultPage.items.map(item => item.id)).toEqual(['dep-unsettled-running', 'dep-failed-latest']);

        // 5. Invalid cursors and conflicting parameters fail closed.
        expect(await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
            serverId,
            environmentId: environment.id,
            orderBy: 'settledAt',
            cursor: 'dep-unsettled-running',
        }))).toEqual({ ok: false, error: 'deployment_invalid' });

        expect(await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
            serverId,
            environmentId: environment.id,
            orderBy: 'settledAt',
            cursor: foreignReceiptId,
        }))).toEqual({ ok: false, error: 'deployment_invalid' });

        expect(await inReadSnapshot(tx => listDeploymentReceiptsInTx(tx, owner.id, {
            serverId,
            environmentId: environment.id,
            teardownRequestKey: randomUUID(),
            orderBy: 'settledAt',
        }))).toEqual({ ok: false, error: 'deployment_invalid' });
    });
});
