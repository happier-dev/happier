import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { AutomationDefinitionCreateRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { PlansConfigV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createAutomation } from '@/app/automations/automationCrudService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerStoredContentPublicShareRoutes } from '@/app/api/routes/share/registerStoredContentPublicShareRoutes';
import { mutateProfileRowsInTx } from '@/app/account/profiles/profileRows';
import {
    removeRevokedPolarReferralCredits,
    schedulePlayReferralCredits,
} from '@/app/billing/customerReferralRewards';
import {
    endCollectionSharingInTx,
    publishCollectionSharingRowsChangedInTx,
    readCollectionRecipientKeysInTx,
} from '@/app/plugins/data/collections/sharingStorage';
import { reconcileAutonomousExchangeAcceptedTurnInTx } from '@/app/session/pending/reconcileAutonomousExchangeAcceptedTurnInTx';
import { setHomeMonitor } from '@/app/workers/homeMonitorPlacement';
import { startHomeMonitorWorker } from '@/app/workers/homeMonitorWorker';
import { db } from '@/storage/db';
import { inTx, TransactionReplayRequiredError } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}



describe('W88 Server Wire, Actions & SQL Deep Pass #6 cost contracts (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w88-server-wire-actions-p6-',
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
            },
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    beforeEach(async () => {
        harness.resetEnv();
        process.env.HAPPIER_SQL_TELEMETRY = '1';
        process.env.HAPPIER_SQL_TELEMETRY_FINGERPRINTS = '1';
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST = 'none';
        await harness.resetDbTables([
            () => db.customerReferralReward.deleteMany(),
            () => db.publicShareGuestGrant.deleteMany(),
            () => db.publicShareAccessLog.deleteMany(),
            () => db.publicSessionShare.deleteMany(),
            () => db.discussionMessage.deleteMany(),
            () => db.discussion.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.pluginCollectionKeyEnvelope.deleteMany(),
            () => db.pluginCollectionGrant.deleteMany(),
            () => db.pluginCollectionRow.deleteMany(),
            () => db.pluginCollectionContract.deleteMany(),
            () => db.savedSecretResourceKeyEnvelope.deleteMany(),
            () => db.savedSecretAccountGrant.deleteMany(),
            () => db.savedSecretTeamGrant.deleteMany(),
            () => db.savedSecretGroupGrant.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.userKVStore.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('W2: sharingStorage coalesces N shared row publications into O(1) AccountChange writes and preserves all rowIds', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' }, select: { id: true } });
        const recipients = await Promise.all(
            Array.from({ length: 4 }, () =>
                db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' }, select: { id: true } }),
            ),
        );
        const pluginId = `example.w88.sharing.${randomUUID().slice(0, 8)}`;
        const collectionId = 'items';
        const contractDigest = `digest-${randomUUID()}`;
        const contract = await db.pluginCollectionContract.create({
            data: {
                pluginId,
                collectionId,
                schemaVersion: 1,
                contractDigest,
                normalizedSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
                indexes: [],
                relations: [],
                privacyProjection: {},
            },
            select: { id: true },
        });

        const rowCount = 16;
        const rowDbIds: string[] = [];
        const rowIds: string[] = [];
        for (let i = 0; i < rowCount; i += 1) {
            const rowId = `row-${String(i).padStart(3, '0')}`;
            const created = await db.pluginCollectionRow.create({
                data: {
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowId,
                    schemaVersion: 1,
                    revision: i + 1,
                    contractId: contract.id,
                    contractDigest,
                    contentEnvelope: { t: 'plain', v: { id: rowId } },
                },
                select: { id: true },
            });
            rowDbIds.push(created.id);
            rowIds.push(rowId);
        }
        await db.pluginCollectionGrant.createMany({
            data: rowDbIds.flatMap((rowDbId) =>
                recipients.map((recipient) => ({
                    rowDbId,
                    principalKind: 'account',
                    accountId: recipient.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                })),
            ),
        });

        const publishMeasured = await captureSqlTelemetry(() =>
            inTx((tx) =>
                publishCollectionSharingRowsChangedInTx(tx, {
                    accountId: owner.id,
                    pluginId,
                    collectionId,
                    rowIds,
                }),
            ),
        );
        const pubAccountUpdates = countTableVerb(publishMeasured.summary!, 'UPDATE', 'Account');
        const pubDiag = `W2 publish rows=${rowCount} recipients=4 accountUpdates=${pubAccountUpdates} sql=${publishMeasured.summary!.sqlCount}`;
        expect(pubAccountUpdates, pubDiag).toBeLessThanOrEqual(4);

        const changes = await db.accountChange.findMany({
            where: { accountId: { in: recipients.map((r) => r.id) }, kind: 'pluginDomain' },
            select: { accountId: true, hint: true },
        });
        expect(changes).toHaveLength(4);
        for (const change of changes) {
            const hint = change.hint as { rowIds?: string[]; revision?: number };
            expect(hint.revision).toBe(rowCount);
            expect(hint.rowIds).toEqual(expect.arrayContaining(rowIds));
            expect(hint.rowIds).toHaveLength(rowCount);
        }

        const endMeasured = await captureSqlTelemetry(() =>
            inTx((tx) => endCollectionSharingInTx(tx, rowDbIds)),
        );
        const endAccountUpdates = countTableVerb(endMeasured.summary!, 'UPDATE', 'Account');
        const endDiag = `W2 end rows=${rowCount} recipients=4 accountUpdates=${endAccountUpdates} sql=${endMeasured.summary!.sqlCount}`;
        expect(endAccountUpdates, endDiag).toBeLessThanOrEqual(4);
        expect(await db.pluginCollectionGrant.count({ where: { rowDbId: { in: rowDbIds } } })).toBe(0);

        // W2b: readCollectionRecipientKeysInTx uses narrow select without Promise.all in tx
        const selectSamples: unknown[] = [];
        const stopObs = observePrismaRequests(db, {
            before: (req) => {
                if (req.model === 'PluginCollectionKeyEnvelope' && req.action === 'findMany') {
                    selectSamples.push(req.args);
                }
            },
        });
        try {
            await inTx((tx) =>
                readCollectionRecipientKeysInTx(tx, {
                    ownerAccountId: owner.id,
                    actorAccountId: recipients[0]!.id,
                    pluginId,
                    collectionId,
                    rowIds: rowIds.slice(0, 4),
                }),
            );
        } finally {
            stopObs();
        }
        expect(selectSamples).toHaveLength(1);
        expect((selectSamples[0] as { select?: unknown }).select).toBeDefined();
        expect((selectSamples[0] as { include?: unknown }).include).toBeUndefined();
    });

    it('W3: mutateProfileRowsInTx batch-preloads N profile rows & artifacts without per-mutation Account/KV N+1s', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const profileCount = 12;
        const seeded: Array<{ id: string; artifactId: string }> = [];

        for (let i = 0; i < profileCount; i += 1) {
            const profileId = randomUUID();
            const artifactId = randomUUID();
            const payload = {
                kind: 'launch-profile.v1' as const,
                profile: {
                    v: 2 as const,
                    id: profileId,
                    name: `Profile ${i}`,
                    extraEnvironmentVariables: [],
                    defaultPermissionModeByTargetKey: {},
                    defaultPersistenceModeByTargetKey: {},
                    compatibilityByTargetKey: {},
                    createdAt: 1,
                    updatedAt: 1,
                },
                secretBindings: {},
            };
            const createdArt = await createArtifact({
                actorUserId: account.id,
                artifactId,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({
                    kind: 'launch-profile.v1',
                    profileId,
                    name: `Profile ${i}`,
                    title: `Profile ${i}`,
                })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(payload) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!createdArt.ok) throw new Error(createdArt.error);
            seeded.push({ id: profileId, artifactId });
        }

        // Initial import of all 12 profiles
        const initialImport = await inTx((tx) =>
            mutateProfileRowsInTx(tx, {
                accountId: account.id,
                mutations: seeded.map(({ id, artifactId }) => ({
                    id,
                    operation: 'import' as const,
                    expectedRevision: 'absent' as const,
                    artifactRevision: { artifactId, headerVersion: 1, bodyVersion: 1 },
                    referencedSavedSecretIds: [],
                    content: {
                        t: 'plain' as const,
                        v: ProfileRecordV1Schema.parse({
                            v: 1,
                            id,
                            enabled: true,
                            promptStack: [],
                            skillSeeds: [],
                            secretBindings: {},
                            definition: { kind: 'artifact', artifactId },
                        }),
                    },
                })),
            }),
        );
        expect(initialImport.status).toBe('updated');
        if (initialImport.status !== 'updated') return;

        // Now measure batch update of all 12 artifact-backed profiles
        const { result, summary } = await captureSqlTelemetry(() =>
            inTx((tx) =>
                mutateProfileRowsInTx(tx, {
                    accountId: account.id,
                    expectedReferenceGuardRevision: initialImport.referenceGuardRevision,
                    mutations: seeded.map(({ id, artifactId }, idx) => ({
                        id,
                        operation: 'update' as const,
                        expectedRevision: initialImport.rows[idx]!.revision,
                        artifactRevision: { artifactId, headerVersion: 1, bodyVersion: 1 },
                        referencedSavedSecretIds: [],
                        content: {
                            t: 'plain' as const,
                            v: ProfileRecordV1Schema.parse({
                                v: 1,
                                id,
                                enabled: false,
                                promptStack: [],
                                skillSeeds: [],
                                secretBindings: {},
                                definition: { kind: 'artifact', artifactId },
                            }),
                        },
                    })),
                }),
            ),
        );

        expect(result.status).toBe('updated');
        const accountSelects = countTableVerb(summary!, 'SELECT', 'Account');
        const kvSelects = countTableVerb(summary!, 'SELECT', 'UserKVStore');
        const artifactSelects = countTableVerb(summary!, 'SELECT', 'Artifact');
        const diag = `W3 profiles=${profileCount} accountSel=${accountSelects} kvSel=${kvSelects} artSel=${artifactSelects} sql=${summary!.sqlCount}`;
        expect(accountSelects, diag).toBeLessThanOrEqual(4);
        expect(kvSelects, diag).toBeLessThanOrEqual(4);
        expect(artifactSelects, diag).toBeLessThanOrEqual(3);
    });

    it('W4: reconcileAutonomousExchangeAcceptedTurnInTx batches N root SessionMessage CAS updates into 1 SQL UPDATE', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const rootSession = await db.session.create({
            data: { accountId: account.id, tag: `root-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const targetSession = await db.session.create({
            data: { accountId: account.id, tag: `target-${randomUUID()}`, metadata: '{}', encryptionMode: 'plain' },
        });
        const turnId = 'turn-w88-batch-1';
        await db.sessionTurn.create({
            data: {
                sessionId: targetSession.id,
                turnId,
                status: 'in_progress',
                startedAt: BigInt(Date.now()),
                updatedAt: BigInt(Date.now()),
            },
        });

        const rootCount = 12;
        const rootIds: string[] = [];
        let seq = 1;
        for (let i = 0; i < rootCount; i += 1) {
            const rootLocalId = `root-w88-${i}`;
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
            await db.sessionMessage.create({
                data: {
                    sessionId: targetSession.id,
                    seq: seq++,
                    localId: `child-w88-${i}`,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `child ${i}` } } },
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

        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => reconcileAutonomousExchangeAcceptedTurnInTx(tx, { sessionId: targetSession.id, turnId })),
        );

        const messageUpdates = countTableVerb(summary!, 'UPDATE', 'SessionMessage');
        const diag = `W4 roots=${rootCount} msgUpdates=${messageUpdates} sql=${summary!.sqlCount}`;
        // 1 batched CASE UPDATE for all 12 roots + 1 updateMany for acceptedTurnCounted = 2
        expect(messageUpdates, diag).toBeLessThanOrEqual(2);

        const updatedRoots = await db.sessionMessage.findMany({
            where: { id: { in: rootIds } },
            select: { autonomousExchangeState: true, rowRevision: true },
        });
        expect(updatedRoots).toHaveLength(rootCount);
        for (const root of updatedRoots) {
            expect((root.autonomousExchangeState as { observedStarts: number }).observedStarts).toBe(1);
            expect(root.rowRevision).toBe(BigInt(1));
        }

        // CAS conflict parity: stale rowRevision throws TransactionReplayRequiredError
        const turnId2 = 'turn-w88-cas';
        await db.sessionTurn.create({
            data: {
                sessionId: targetSession.id,
                turnId: turnId2,
                status: 'in_progress',
                startedAt: BigInt(Date.now()),
                updatedAt: BigInt(Date.now()),
            },
        });
        for (let i = 0; i < 2; i += 1) {
            await db.sessionMessage.create({
                data: {
                    sessionId: targetSession.id,
                    seq: seq++,
                    localId: `child-cas-${i}`,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `cas ${i}` } } },
                    acceptedTurnId: turnId2,
                    turnStartWitnessId: turnId2,
                    acceptedTurnCounted: false,
                    acceptedTurnKind: 'newTurn',
                    autonomousExchangeCause: 'agent_session',
                    autonomousExchangeRootSessionId: rootSession.id,
                    autonomousExchangeRootLocalId: `root-w88-${i}`,
                },
            });
        }
        await inTx(async (tx) => {
            // Inject a concurrent rowRevision bump by intercepting $executeRaw
            const origExec = tx.$executeRaw.bind(tx);
            const bumpedTx = new Proxy(tx, {
                get(target, prop, receiver) {
                    if (prop === '$executeRaw') {
                        return async (...args: Parameters<typeof origExec>) => {
                            await origExec`UPDATE "SessionMessage" SET "rowRevision" = "rowRevision" + 1 WHERE "id" = ${rootIds[0]!}`;
                            return await origExec(...args);
                        };
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
            await expect(
                reconcileAutonomousExchangeAcceptedTurnInTx(bumpedTx, { sessionId: targetSession.id, turnId: turnId2 }),
            ).rejects.toBeInstanceOf(TransactionReplayRequiredError);
        });
    });

    it('W5: homeMonitorWorker batches K due monitor deadline claims into 1 SQL UPDATE', async () => {
        const MONITOR_COUNT = 16;
        vi.stubEnv('HAPPIER_HOME_MONITOR_CONCURRENCY', String(MONITOR_COUNT));
        const now = Date.now();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: '{}' },
        });
        const automation = await createAutomation({
            accountId: account.id,
            input: AutomationDefinitionCreateRequestSchema.parse({
                automationId: randomUUID(),
                name: 'W88 Bulk monitors',
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.example.jobs', localId: 'investigate' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'eventPayload' } } },
                },
                assignments: [{ machineId: machine.id }],
                triggers: [],
            }),
        });

        const triggerIds: string[] = [];
        for (let i = 0; i < MONITOR_COUNT; i += 1) {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            triggerIds.push(triggerId);
            const placed = await setHomeMonitor({
                accountId: account.id,
                now: new Date(now - (MONITOR_COUNT - i)),
                input: {
                    placement: 'server',
                    automationId: automation.id,
                    triggerId,
                    expectedRevision: null,
                    definition: {
                        kind: 'http',
                        target: { endpoint: `https://example.com/w88-${i}`, expectStatus: 200 },
                        intervalSeconds: 60,
                        timeoutMs: 30_000,
                        consecutiveFailuresBeforeAlerting: 2,
                    },
                },
            });
            expect(placed).toMatchObject({ ok: true });
        }

        // First warmup pass settles previousStatus='up' on all 16 monitors (steady-state healthy).
        const warmup = startHomeMonitorWorker({
            now: () => now,
            arm: () => () => {},
            http: async () => 200,
        });
        try {
            await warmup.settled();
        } finally {
            await warmup.stop();
        }

        // Now measure the steady-state due wave at now + 60_000 (all 16 monitors due simultaneously)
        const nextWaveNow = now + 60_000;
        let probes = 0;
        const { summary } = await captureSqlTelemetry(async () => {
            const worker = startHomeMonitorWorker({
                now: () => nextWaveNow,
                arm: () => () => {},
                http: async () => {
                    probes += 1;
                    return 200;
                },
            });
            try {
                await worker.settled();
            } finally {
                await worker.stop();
            }
        });
        vi.unstubAllEnvs();

        expect(probes).toBe(MONITOR_COUNT);
        const triggerUpdates = countTableVerb(summary!, 'UPDATE', 'AutomationTrigger');
        const diag = `W5 monitors=${MONITOR_COUNT} triggerUpdates=${triggerUpdates} sql=${summary!.sqlCount}`;
        expect(triggerUpdates, diag).toBeLessThanOrEqual(2);

        const rows = await db.automationTrigger.findMany({
            where: { id: { in: triggerIds } },
            select: { scheduledAt: true },
        });
        expect(rows).toHaveLength(MONITOR_COUNT);
        for (const row of rows) {
            expect(row.scheduledAt?.getTime()).toBe(nextWaveNow + 60_000);
        }
    });

    it('W6: public-share read routes use read-only snapshot for GET comments and select-pruned queries for access-log/content', async () => {
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', 'https://home.example.test');
        vi.stubEnv('HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH', '1');
        vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN', '');
        vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER', '1');

        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' }, select: { id: true } });
        const artifactId = randomUUID();
        const createdArt = await createArtifact({
            actorUserId: owner.id,
            artifactId,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'text', title: 'W88 Share' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'hello world' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!createdArt.ok) throw new Error(createdArt.error);

        const lookupId = randomUUID();
        const tokenHash = new Uint8Array(createHash('sha256').update(lookupId, 'utf8').digest());
        const guestSecret = randomBytes(32).toString('base64url');
        const share = await db.publicSessionShare.create({
            data: {
                artifactId,
                createdByUserId: owner.id,
                tokenHash,
                keyDerivation: 'fragment_v1',
                commentMode: 'open',
                commentVisibility: 'everyone',
            },
            select: { id: true },
        });
        await db.publicShareAccessLog.create({
            data: {
                publicShareId: share.id,
                ipAddress: '127.0.0.1',
                userAgent: 'w88-test',
            },
        });

        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: `share-sess-${randomUUID()}`,
                metadata: JSON.stringify({ v: 1 }),
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
                encryptionMode: 'plain',
            },
            select: { id: true },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 1,
                localId: 'msg-1',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'shared message' } } },
            },
        });
        const sessLookupId = randomUUID();
        await db.publicSessionShare.create({
            data: {
                sessionId: session.id,
                createdByUserId: owner.id,
                tokenHash: new Uint8Array(createHash('sha256').update(sessLookupId, 'utf8').digest()),
                keyDerivation: 'fragment_v1',
            },
        });

        await withAuthenticatedTestApp(registerStoredContentPublicShareRoutes, async (app) => {
            // Establish guest grant via the real artifact content endpoint (also checks artifact narrow select!)
            const observedArgs: Record<string, unknown[]> = {};
            const stopObs = observePrismaRequests(db, {
                before: (req) => {
                    const key = `${req.model}.${req.action}`;
                    (observedArgs[key] ??= []).push(req.args);
                },
            });
            try {
                const artContentRes = await app.inject({
                    method: 'GET',
                    url: `/v1/public-shares/${lookupId}/content`,
                    headers: {
                        host: 'home.example.test',
                        'x-public-share-guest-secret': guestSecret,
                    },
                });
                expect(artContentRes.statusCode, artContentRes.body).toBe(200);

                const logRes = await app.inject({
                    method: 'GET',
                    url: `/v1/public-shares/${share.id}/access-log`,
                    headers: { 'x-test-user-id': owner.id },
                });
                expect(logRes.statusCode, logRes.body).toBe(200);
                expect(logRes.json().accessLog).toHaveLength(2);

                const contentRes = await app.inject({
                    method: 'GET',
                    url: `/v1/public-shares/${sessLookupId}/content`,
                    headers: { host: 'home.example.test' },
                });
                expect(contentRes.statusCode, contentRes.body).toBe(200);
                expect(contentRes.json().content.messages).toHaveLength(1);
            } finally {
                stopObs();
            }

            // W6a: GET /v1/public-shares/:lookupId/comments must NOT open a write-mode Serializable tx (BEGIN IMMEDIATE)
            const commentsTelemetry = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'GET',
                    url: `/v1/public-shares/${lookupId}/comments`,
                    headers: {
                        host: 'home.example.test',
                        'x-public-share-guest-secret': guestSecret,
                    },
                }),
            );
            expect(commentsTelemetry.result.statusCode, commentsTelemetry.result.body).toBe(200);
            expect(commentsTelemetry.result.json()).toMatchObject({ comments: [] });
            const hasWriteTx = (commentsTelemetry.summary?.sqlFingerprints ?? []).some((fp) =>
                /BEGIN\s+IMMEDIATE/i.test(fp.fingerprint),
            );
            expect(hasWriteTx, `W6a GET comments opened write tx: ${JSON.stringify(commentsTelemetry.summary?.sqlFingerprints)}`).toBe(false);

            const artFind = observedArgs['Artifact.findFirst']?.[0] as { select?: Record<string, unknown> } | undefined;
            const msgFind = observedArgs['SessionMessage.findMany']?.[0] as { select?: Record<string, unknown> } | undefined;
            const logFind = observedArgs['PublicShareAccessLog.findMany']?.[0] as { select?: Record<string, unknown> } | undefined;
            expect(artFind?.select, 'W6b Artifact.findFirst must use narrow select').toBeDefined();
            expect(msgFind?.select, 'W6b SessionMessage.findMany must use narrow select').toBeDefined();
            expect(logFind?.select, 'W6b PublicShareAccessLog.findMany must use narrow select').toBeDefined();
        });
        vi.unstubAllEnvs();
    });

    it('W7: deliverPlayReferralRewards & removeRevokedPolarReferralCredits run independent provider HTTP calls concurrently', async () => {
        const playProductId = 'max:monthly';
        const dayMs = 86_400_000;
        const now = new Date();
        const paidEndsAt = new Date(now.getTime() + 10 * dayMs);
        const config = PlansConfigV1Schema.parse({
            v: 1,
            graceDays: 0,
            teams: null,
            supporter: null,
            plans: [{
                id: 'max',
                name: 'Max',
                limits: {
                    sessionRetentionDays: 90,
                    subagentRetentionDays: 30,
                    toolOutputRetentionDays: 30,
                    pinnedSessions: 100,
                    artifactStorageBytes: 1_000_000_000,
                },
                prices: [{
                    interval: 'month',
                    amountMinor: 4_900,
                    currency: 'usd',
                    polarProductId: '11111111-1111-4111-8111-111111111102',
                    storeProductIds: { appStore: 'dev.happier.app.max.monthly', playStore: playProductId },
                }],
            }],
        });

        const referrerCount = 12;
        const referrerIds: string[] = [];
        for (let i = 0; i < referrerCount; i += 1) {
            const referrer = await db.account.create({
                data: {
                    id: randomUUID(),
                    encryptionMode: 'plain',
                    plan: 'max',
                    planSource: 'play',
                    planEndsAt: paidEndsAt,
                    planRenews: true,
                },
                select: { id: true },
            });
            referrerIds.push(referrer.id);
            await db.customerReferralReward.create({
                data: {
                    firstOrderId: `order-play-${i}-${randomUUID()}`,
                    renewalOrderId: `renewal-play-${i}-${randomUUID()}`,
                    referrerId: referrer.id,
                    friendAmountMinor: 1_900,
                    state: 'qualified',
                    earnedAt: new Date(now.getTime() - dayMs),
                },
            });
        }

        let playInFlight = 0;
        let playPeak = 0;
        const revenueCat = {
            readSubscriber: async (_id: string) => {
                playInFlight += 1;
                playPeak = Math.max(playPeak, playInFlight);
                await new Promise((r) => setTimeout(r, 15));
                playInFlight -= 1;
                return {
                    entitlements: { max: { product_identifier: playProductId } },
                    subscriptions: {
                        [playProductId]: {
                            purchase_date: new Date(paidEndsAt.getTime() - 30 * dayMs).toISOString(),
                            expires_date: paidEndsAt.toISOString(),
                            store: 'play_store',
                            is_sandbox: false,
                        },
                    },
                    non_subscriptions: {},
                };
            },
            deferPlaySubscription: async (_id: string, productId: string, expiryMs: number) => {
                playInFlight += 1;
                playPeak = Math.max(playPeak, playInFlight);
                await new Promise((r) => setTimeout(r, 15));
                playInFlight -= 1;
                return {
                    entitlements: { max: { product_identifier: productId } },
                    subscriptions: {
                        [productId]: {
                            purchase_date: new Date(paidEndsAt.getTime() - 30 * dayMs).toISOString(),
                            expires_date: new Date(expiryMs).toISOString(),
                            store: 'play_store',
                            is_sandbox: false,
                        },
                    },
                    non_subscriptions: {},
                };
            },
        };

        await schedulePlayReferralCredits(revenueCat, config, new Map(referrerIds.map((id) => [id, null])), now);
        expect(playPeak, `W7a Play referral peakInFlight=${playPeak}`).toBeGreaterThanOrEqual(4);
        const appliedCount = await db.customerReferralReward.count({
            where: { referrerId: { in: referrerIds }, state: 'applied' },
        });
        expect(appliedCount).toBe(referrerCount);

        // W7b: removeRevokedPolarReferralCredits concurrency
        const revokedOrderId = `revoked-order-${randomUUID()}`;
        for (let i = 0; i < 8; i += 1) {
            await db.customerReferralReward.create({
                data: {
                    firstOrderId: `first-polar-${i}-${randomUUID()}`,
                    renewalOrderId: revokedOrderId,
                    referrerId: referrerIds[i]!,
                    friendAmountMinor: 1_900,
                    state: 'revoked',
                    polarDiscountId: `disc-${i}`,
                    earnedAt: new Date(now.getTime() - dayMs),
                },
            });
        }
        let polarInFlight = 0;
        let polarPeak = 0;
        const clearedSubIds: string[] = [];
        const polar = {
            listSubscriptionsForRef: async (refId: string) => {
                polarInFlight += 1;
                polarPeak = Math.max(polarPeak, polarInFlight);
                await new Promise((r) => setTimeout(r, 15));
                polarInFlight -= 1;
                const idx = referrerIds.indexOf(refId);
                return [{ id: `sub-${idx}`, discount_id: `disc-${idx}` }] as never;
            },
            setReferralDiscount: async (subId: string, discountId: string | null) => {
                polarInFlight += 1;
                polarPeak = Math.max(polarPeak, polarInFlight);
                await new Promise((r) => setTimeout(r, 15));
                polarInFlight -= 1;
                if (discountId === null) clearedSubIds.push(subId);
                return {} as never;
            },
        };

        await removeRevokedPolarReferralCredits(polar, [revokedOrderId]);
        expect(polarPeak, `W7b Polar revoke peakInFlight=${polarPeak}`).toBeGreaterThanOrEqual(4);
        expect(clearedSubIds).toHaveLength(8);
    });
});
