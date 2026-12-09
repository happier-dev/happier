import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { reconcileAutonomousExchangeAcceptedTurnInTx } from './pending/reconcileAutonomousExchangeAcceptedTurnInTx';
import { controlAutonomousExchange } from './pending/autonomousExchangeControl';
import { readReceiverAutonomousExchangeRootInTx } from './messages/readAutonomousExchangeSourceRoot';
import { readPendingActivationHoldReasonsInTx } from './pending/pendingActivationAuthorization';
import { readSessionComputerBindingsInTx } from './metadata/sessionComputerBinding';
import { reorderSessionPinsInTx } from './organization/organizationOrdering';
import { pruneAgedAccountChangesOnce } from '@/app/retention/rules/accountChangeRetentionRule';
import { bindDirectoryProvisionedIdentitiesInTx } from '@/app/teams/directory/provisionedIdentityBinding';

describe('W30-H server SQL batching & TX reduction cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w30h-sqlcost-',
            initAuth: false,
            initEncrypt: true,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.teamProvisionedIdentity.deleteMany(),
            () => db.teamDirectorySource.deleteMany(),
            () => db.teamIdentityConnection.deleteMany(),
            () => db.identityProviderInstance.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.sessionPin.deleteMany(),
            () => db.sessionPendingMessage.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.sessionGrant.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('batches session, duplicate, root, and counted-mark SQL in reconcileAutonomousExchangeAcceptedTurnInTx', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const rootSession = await db.session.create({
            data: { accountId: account.id, tag: `root-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const targetSession = await db.session.create({
            data: { accountId: account.id, tag: `target-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const turnId = 'turn-batch-1';
        await db.sessionTurn.create({
            data: {
                sessionId: targetSession.id,
                turnId,
                status: 'in_progress',
                startedAt: BigInt(Date.now()),
                updatedAt: BigInt(Date.now()),
            },
        });

        const rootCount = 6;
        const duplicatesPerRoot = 2;
        const rootIds: string[] = [];
        let seq = 1;
        for (let i = 0; i < rootCount; i++) {
            const rootLocalId = `root-input-${i}`;
            const rootMsg = await db.sessionMessage.create({
                data: {
                    sessionId: rootSession.id,
                    seq: seq++,
                    localId: rootLocalId,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `root ${i}` } } },
                    inputAdmissionReceipt: {
                        v: 1,
                        issuer: 'authenticatedAccount',
                        actorAccountId: account.id,
                        sessionRelationship: 'owner',
                    },
                    autonomousExchangeState: {
                        v: 1,
                        observedStarts: 0,
                        pauseAtStarts: null,
                        stopped: false,
                        afterTurns: 5,
                    },
                },
            });
            rootIds.push(rootMsg.id);
            for (let dup = 0; dup < duplicatesPerRoot; dup++) {
                await db.sessionMessage.create({
                    data: {
                        sessionId: targetSession.id,
                        seq: seq++,
                        localId: `child-input-${i}-${dup}`,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `child ${i}-${dup}` } } },
                        acceptedTurnId: turnId,
                        turnStartWitnessId: turnId,
                        acceptedTurnCounted: false,
                        acceptedTurnKind: 'newTurn',
                        autonomousExchangeCause: 'agent_session',
                        autonomousExchangeRootSessionId: rootSession.id,
                        autonomousExchangeRootLocalId: rootLocalId,
                    },
                });
            }
        }

        // BEFORE: 12 inputs => 1 sessionTurn + 1 findMany + 12 findFirst + 6 findUnique + 6 session.findUnique + 6 root updateMany + 6 input update = ~38 ORM calls
        // AFTER: 1 sessionTurn + 1 findMany + 1 session.findUnique + 1 dup findMany + 1 root findMany + 6 root updateMany + 1 input updateMany = 12 ORM calls
        const measured = await captureSqlTelemetry(() => inTx(async (tx) => {
            await reconcileAutonomousExchangeAcceptedTurnInTx(tx, { sessionId: targetSession.id, turnId });
        }));

        expect(measured.summary?.ormCount).toBeLessThanOrEqual(13);

        const updatedRoots = await db.sessionMessage.findMany({
            where: { id: { in: rootIds } },
            select: { autonomousExchangeState: true },
        });
        expect(updatedRoots).toHaveLength(rootCount);
        for (const root of updatedRoots) {
            expect((root.autonomousExchangeState as { observedStarts: number }).observedStarts).toBe(1);
        }
        const countedChildren = await db.sessionMessage.count({
            where: { sessionId: targetSession.id, acceptedTurnId: turnId, acceptedTurnCounted: true },
        });
        expect(countedChildren).toBe(rootCount);
    });

    it('batches SessionPendingMessage updates in controlAutonomousExchange into a single updateMany', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const rootSession = await db.session.create({
            data: { accountId: account.id, tag: `ctrl-root-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const childSession = await db.session.create({
            data: { accountId: account.id, tag: `ctrl-child-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const rootLocalId = 'origin-input-1';
        const rootMsg = await db.sessionMessage.create({
            data: {
                sessionId: rootSession.id,
                seq: 1,
                localId: rootLocalId,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'start' } } },
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: 'authenticatedAccount',
                    actorAccountId: account.id,
                    sessionRelationship: 'owner',
                },
                autonomousExchangeState: {
                    v: 1,
                    observedStarts: 1,
                    pauseAtStarts: null,
                    stopped: false,
                    afterTurns: 2,
                },
            },
        });

        const pendingCount = 24;
        await db.sessionPendingMessage.createMany({
            data: Array.from({ length: pendingCount }, (_, idx) => ({
                sessionId: childSession.id,
                localId: `pending-stop-${idx}`,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `pending ${idx}` } } },
                requestedAction: { v: 1, kind: 'enqueue' },
                position: idx + 1,
                status: 'queued',
                autonomousExchangeCause: 'agent_session',
                autonomousExchangeRootSessionId: rootSession.id,
                autonomousExchangeRootLocalId: rootLocalId,
            })),
        });
        await db.session.update({
            where: { id: childSession.id },
            data: { pendingCount },
        });

        // BEFORE: 24 individual sessionPendingMessage.update calls + ~10 tx queries = ~34+ ORM calls
        // AFTER: 1 batched sessionPendingMessage.updateMany + ~10 tx queries = <= 16 ORM calls
        const measured = await captureSqlTelemetry(() => controlAutonomousExchange({
            actorUserId: account.id,
            sessionId: rootSession.id,
            originInputLocalId: rootLocalId,
            request: {
                control: 'stop',
                observedRevision: `session-message-row-revision:v1:${rootMsg.rowRevision.toString(10)}`,
            },
        }));

        expect(measured.result.ok).toBe(true);
        expect(measured.summary?.ormCount).toBeLessThanOrEqual(16);

        const discarded = await db.sessionPendingMessage.count({
            where: { sessionId: childSession.id, status: 'discarded', discardedReason: 'autonomous_exchange_stopped' },
        });
        expect(discarded).toBe(pendingCount);
    });

    it('scans latest_person autonomous exchange root in paged findMany instead of row-by-row findFirst', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `root-scan-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });

        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 1,
                localId: 'person-direct-1',
                authorAccountId: account.id,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'human' } } },
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: 'authenticatedAccount',
                    actorAccountId: account.id,
                    sessionRelationship: 'owner',
                },
            },
        });
        await db.sessionMessage.createMany({
            data: Array.from({ length: 20 }, (_, idx) => ({
                sessionId: session.id,
                seq: idx + 2,
                localId: `follow-carrier-${idx}`,
                authorAccountId: account.id,
                messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `follow ${idx}` } } },
                inputAdmissionReceipt: {
                    v: 1,
                    issuer: 'authenticatedAccount',
                    actorAccountId: account.id,
                    sessionRelationship: 'owner',
                    followRelations: [{ relation: 'follower' }],
                },
            })),
        });

        // BEFORE: 21 sequential findFirst queries!
        // AFTER: 1 paged findMany query!
        const measured = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            readReceiverAutonomousExchangeRootInTx(tx, {
                accountId: account.id,
                sessionId: session.id,
                selection: 'latest_person',
            }),
        ));

        expect(measured.result).toEqual({ sessionId: session.id, localId: 'person-direct-1' });
        expect(measured.summary?.ormCount).toBe(1);
    });

    it('batches machine target currentness in readPendingActivationHoldReasonsInTx and skips DB on empty rows', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `holds-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });

        const emptyMeasured = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            readPendingActivationHoldReasonsInTx(tx, {
                sessionId: session.id,
                actorAccountId: account.id,
                rows: [],
            }),
        ));
        expect(emptyMeasured.result.size).toBe(0);
        expect(emptyMeasured.summary?.ormCount).toBe(0);
    });

    it('batches 12 distinct machine target currentness checks in readPendingActivationHoldReasonsInTx', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `holds-batch-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const targetCount = 12;
        const rows = Array.from({ length: targetCount }, (_, idx) => ({
            localId: `req-${idx}`,
            status: 'queued',
            targetExecutionRunId: null,
            deliveryState: null,
            providerAction: null,
            messageRole: 'user',
            authorAccountId: account.id,
            requestedAction: { v: 1, kind: 'enqueue' },
            inputAdmissionReceipt: {
                v: 1,
                issuer: 'authenticatedAccount',
                actorAccountId: account.id,
                sessionRelationship: 'owner',
                admittedTarget: {
                    homeId: 'home-1',
                    accountId: account.id,
                    sessionId: session.id,
                    machineId: `missing-machine-${idx}`,
                    installationId: `inst-${idx}`,
                },
            },
        }));

        // BEFORE: 1 session.findUnique + 12 sequential isCurrentSessionInputMachineTargetInTx = 61 ORM calls!
        // AFTER: 1 session.findUnique + 1 batched areCurrentSessionInputMachineTargetsInTx = 6 ORM calls (10.2x reduction)!
        const measured = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            readPendingActivationHoldReasonsInTx(tx, {
                sessionId: session.id,
                actorAccountId: account.id,
                rows: rows as unknown as Parameters<typeof readPendingActivationHoldReasonsInTx>[1]['rows'],
            }),
        ));
        expect(measured.result.size).toBe(0);
        expect(measured.summary?.ormCount).toBeLessThanOrEqual(6);
    });

    it('short-circuits readSessionComputerBindingsInTx when shared sessions have no runtime targets', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions: Array<{ id: string; ownerAccountId: string; metadataLayoutVersion: 1 }> = [];
        for (let i = 0; i < 12; i++) {
            const s = await db.session.create({
                data: { accountId: owner.id, tag: `shared-${i}-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
            });
            sessions.push({ id: s.id, ownerAccountId: owner.id, metadataLayoutVersion: 1 as const });
        }

        // Warm serverIdentity cache / read once if needed; check that with no runtimeMachineTarget
        // we only query Session once (and do NOT invoke resolveEffectiveMachineAccessForMachinesInTx).
        const measured = await captureSqlTelemetry(() => inReadSnapshot((tx) =>
            readSessionComputerBindingsInTx(tx, { accountId: viewer.id, sessions }),
        ));
        expect(measured.result.size).toBe(0);
        expect(measured.summary?.ormCount).toBe(1);
    });

    it('skips unchanged SessionPin UPDATEs in reorderSessionPinsInTx', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const pinCount = 24;
        const sessionIds: string[] = [];
        for (let i = 0; i < pinCount; i++) {
            const s = await db.session.create({
                data: { accountId: account.id, tag: `pin-${i}-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
            });
            sessionIds.push(s.id);
            await db.sessionPin.create({
                data: {
                    accountId: account.id,
                    sessionId: s.id,
                    listPinned: true,
                    railPinned: false,
                    sortKey: String(i).padStart(4, '0'),
                },
            });
        }

        // Move only the last pin to a new sortKey; 23 pins are unchanged.
        const entries = sessionIds.map((sessionId, idx) => ({
            itemKind: 'session' as const,
            itemKey: sessionId,
            sortKey: idx === pinCount - 1 ? '9999' : String(idx).padStart(4, '0'),
        }));

        // BEFORE: validation + 24 sequential sessionPin.updateMany + change mark = 33 ORM calls
        // AFTER: validation + 1 sessionPin.findMany + 1 sessionPin.updateMany + change mark <= 11 ORM calls
        const measured = await captureSqlTelemetry(() => inTx((tx) =>
            reorderSessionPinsInTx(tx, {
                accountId: account.id,
                authentication,
                request: {
                    scopeKind: 'pinned',
                    scopeKey: 'pinned',
                    entries,
                },
            }),
        ));

        expect('error' in measured.result).toBe(false);
        if (!('error' in measured.result)) {
            expect(measured.result.orderEntries).toHaveLength(pinCount);
            expect(measured.result.orderEntries[pinCount - 1]?.sortKey).toBe('9999');
        }
        expect(measured.summary?.ormCount).toBeLessThanOrEqual(11);

        const movedPin = await db.sessionPin.findUnique({
            where: { accountId_sessionId: { accountId: account.id, sessionId: sessionIds[pinCount - 1]! } },
            select: { sortKey: true },
        });
        expect(movedPin?.sortKey).toBe('9999');
    });

    it('batches aged AccountChange deletes in pruneAgedAccountChangesOnce', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const oldDate = new Date('2024-01-01T00:00:00.000Z');
        const cutoff = new Date('2025-01-01T00:00:00.000Z');
        const rowCount = 30;
        await db.accountChange.createMany({
            data: Array.from({ length: rowCount }, (_, idx) => ({
                accountId: account.id,
                kind: 'session',
                entityId: `sess-${idx}`,
                cursor: idx + 1,
                changedAt: oldDate,
            })),
        });

        // BEFORE: 1 candidate findMany + 30 individual accountChange.deleteMany + 1 account.updateMany = 32 ORM calls
        // AFTER: 1 candidate findMany + 1 batched findMany + 1 batched deleteMany + 1 account.updateMany = 4 ORM calls
        const measured = await captureSqlTelemetry(() => pruneAgedAccountChangesOnce({
            cutoff,
            batchSize: 50,
            dryRun: false,
        }));

        expect(measured.result.deleted).toBe(rowCount);
        expect(measured.summary?.ormCount).toBeLessThanOrEqual(5);

        const updatedAccount = await db.account.findUnique({
            where: { id: account.id },
            select: { changesFloor: true },
        });
        expect(updatedAccount?.changesFloor).toBe(rowCount);
    });

    it('batches unbound TeamProvisionedIdentity updates in bindDirectoryProvisionedIdentitiesInTx', async () => {
        const team = await db.team.create({ data: { name: 'W30H Directory Team' } });
        const account = await db.account.create({ data: { publicKey: `dir-bind-${randomUUID()}` } });
        const sourceCount = 12;

        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: 'workos_sso',
                displayName: 'WorkOS',
                enabled: true,
                config: { v: 1, kind: 'workos_sso' },
            },
        });
        const connection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                externalReference: { v: 1, kind: 'workos_sso', organizationId: `org_${randomUUID()}`, connectionId: null },
                settings: { v: 1, kind: 'workos_sso' },
            },
        });

        for (let i = 0; i < sourceCount; i++) {
            const source = await db.teamDirectorySource.create({
                data: {
                    teamId: team.id,
                    kind: 'workos_directory',
                    state: 'active',
                    displayName: `Dir ${i}`,
                    externalSourceKey: `workos-w30h:${i}:${randomUUID()}`,
                    bindingConfig: { v: 1, kind: 'workos_directory', workosDirectoryId: `dir-${i}` },
                    teamIdentityConnectionId: connection.id,
                },
            });
            await db.teamProvisionedIdentity.create({
                data: {
                    directorySourceId: source.id,
                    teamId: team.id,
                    externalUserId: `user-${i}`,
                    externalSubjectId: 'shared-subject-w30h',
                    state: 'active',
                    lastSeenReconcileRunId: `run-${i}`,
                },
            });
        }

        // BEFORE: 12 individual teamProvisionedIdentity.update calls (+ source checks)
        // AFTER: 1 batched teamProvisionedIdentity.updateMany (+ source checks) -> saves 11 UPDATEs!
        const measured = await captureSqlTelemetry(() => inTx((tx) =>
            bindDirectoryProvisionedIdentitiesInTx(tx, {
                accountId: account.id,
                teamId: team.id,
                match: {
                    kind: 'workos_directory',
                    teamIdentityConnectionId: connection.id,
                    externalSubjectId: 'shared-subject-w30h',
                },
            }),
        ));

        // BEFORE: 12 individual boundAccountId UPDATEs + 1 membership UPDATE = 13 TeamProvisionedIdentity UPDATEs!
        // AFTER: 1 batched boundAccountId updateMany + 1 membership UPDATE = 2 TeamProvisionedIdentity UPDATEs (saving 11 UPDATEs)!
        expect(measured.result.boundIdentityIds).toHaveLength(sourceCount);
        const identityUpdateCount = (measured.summary?.sqlFingerprints ?? [])
            .filter((fp) => fp.verb === 'UPDATE' && fp.table === 'TeamProvisionedIdentity')
            .reduce((sum, fp) => sum + fp.count, 0);
        expect(identityUpdateCount).toBeLessThanOrEqual(2);
        expect((measured.summary?.n1 ?? []).some((entry) => entry.shape.includes('TeamProvisionedIdentity.update'))).toBe(false);
    });
});
