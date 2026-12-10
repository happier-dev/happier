import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import {
    beginHostedSandboxLeaseInTx,
    readSandboxWalletInTx,
    recordSandboxCreditEntryInTx,
    reserveHostedSandboxLease,
    settleHostedSandboxLeaseInTx,
} from './sandboxLedger';
import { validateManagedCreationBirthInTx } from '@/app/machines/managed/managedCreationBirth';

describe('W75 Server session & cloud sandbox birth SQL cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${'w'.repeat(32)}`;
    const providerRates = { fly: 0.1, daytona: 0.35, e2b: 0.4 };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w75-session-sandbox-',
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(async () => {
        await db.hostedSandboxLease.deleteMany();
        await db.sandboxCreditEntry.deleteMany();
    });

    it('reserveHostedSandboxLease avoids duplicate active HostedSandboxLease queries inside the Serializable TX', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const start = new Date('2026-04-01T00:00:00.000Z');
        await inTx((tx) => recordSandboxCreditEntryInTx(tx, {
            key: randomUUID(),
            accountId: account.id,
            kind: 'included',
            credits: 3000,
            createdAt: start,
        }));

        const leaseQueries: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === 'HostedSandboxLease' && req.action.startsWith('find')) {
                    leaseQueries.push(req.action);
                }
            },
        });
        try {
            const lease = await reserveHostedSandboxLease({
                funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
                accountId: account.id,
                managedMachineId: randomUUID(),
                provider: 'fly',
                resourceTier: 'large_4vcpu_8gb',
                now: start,
                maxLeaseSeconds: 3600,
                globalDailyLimitUsd: 10,
                providerRates,
            });
            expect(lease.status).toBe('reserved');
            expect(lease.reservedCredits).toBe(1000);
        } finally {
            stop();
        }
        // Must be at most 3 HostedSandboxLease reads: existing(findUnique) + activeLeases(findMany once) + settledTodayLeases(findMany).
        expect(leaseQueries.length).toBeLessThanOrEqual(3);
    });

    it('settleHostedSandboxLeaseInTx batches measured spend + split included/purchased debits into one SandboxCreditEntry insert', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const start = new Date('2026-04-01T00:00:00.000Z');
        await inTx(async (tx) => {
            await recordSandboxCreditEntryInTx(tx, {
                key: randomUUID(),
                accountId: account.id,
                kind: 'included',
                credits: 400,
                createdAt: start,
            });
            await recordSandboxCreditEntryInTx(tx, {
                key: randomUUID(),
                accountId: account.id,
                kind: 'purchased',
                credits: 2000,
                createdAt: start,
            });
        });

        const lease = await reserveHostedSandboxLease({
            funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
            accountId: account.id,
            managedMachineId: randomUUID(),
            provider: 'fly',
            resourceTier: 'large_4vcpu_8gb',
            now: start,
            maxLeaseSeconds: 3600,
            globalDailyLimitUsd: 10,
            providerRates,
        });
        await inTx((tx) => beginHostedSandboxLeaseInTx(tx, {
            leaseId: lease.id,
            fenceToken: lease.fenceToken,
            providerResourceId: 'fly-1',
            resource: { machineId: 'fly-1' },
            startedAt: start,
        }));

        const entryInserts: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === 'SandboxCreditEntry' && (req.action === 'createOne' || req.action === 'createMany')) {
                    entryInserts.push(req.action);
                }
            },
        });
        const end = new Date(start.getTime() + 3600_000);
        try {
            const settled = await inTx((tx) => settleHostedSandboxLeaseInTx(tx, {
                leaseId: lease.id,
                fenceToken: lease.fenceToken,
                endedAt: end,
                status: 'settled',
            }));
            expect(settled.status).toBe('settled');
            expect(settled.settledCredits).toBe(1000);
        } finally {
            stop();
        }
        // Single batched createMany for measured spend + included debit + purchased debit.
        expect(entryInserts).toHaveLength(1);
        const wallet = await inTx((tx) => readSandboxWalletInTx(tx, account.id, end));
        expect(wallet).toEqual({ availableIncluded: 0, availablePurchased: 1400 });
    });

    it('validateManagedCreationBirthInTx reads ManagedMachine once (not twice) for in-place sandbox session birth', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controllerMachineId = randomUUID();
        const installationId = randomUUID();
        const managedId = randomUUID();
        await db.machine.create({
            data: {
                id: controllerMachineId,
                accountId: account.id,
                installationId,
                active: true,
                metadata: '{}',
            },
        });
        await db.managedMachine.create({
            data: {
                id: managedId,
                homeId,
                custodianAccountId: account.id,
                controllerMachineId,
                controllerInstallationId: installationId,
                admittedActionRequestId: randomUUID(),
                desired: 'start',
                allocation: 'bound',
                creationState: 'active',
                wakeOnAcceptedMessage: false,
                launch: {},
                retention: { kind: 'until-delete' },
                admittedInput: {
                    enrollmentAccountId: account.id,
                    acquisitionMode: 'resource-bound',
                },
            },
        });

        const managedSelects: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === 'ManagedMachine' && req.action.startsWith('find')) {
                    managedSelects.push(req.action);
                }
            },
        });
        try {
            const admitted = await inTx((tx) => validateManagedCreationBirthInTx(tx, {
                accountId: account.id,
                birth: {
                    homeId,
                    managedId,
                    controller: { machineId: controllerMachineId, installationId },
                },
                executionMachineId: controllerMachineId,
                inPlace: {
                    machineId: controllerMachineId,
                    installationId,
                    custodianAccountId: account.id,
                },
            }));
            expect(admitted).not.toBe(false);
            if (admitted) expect(admitted.id).toBe(managedId);
        } finally {
            stop();
        }
        // In-place birth locks before reading, so ManagedMachine is fetched once rather than twice.
        expect(managedSelects).toHaveLength(1);
    });
});
