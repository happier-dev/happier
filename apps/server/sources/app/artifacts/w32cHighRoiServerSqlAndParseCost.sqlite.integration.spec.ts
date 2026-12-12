import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
    AutomationTriggerIdSchema,
    SessionInputAdmissionReceiptV1Schema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from '@happier-dev/protocol';
import { UsageTimingBoundsV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';
import type { AccountEncryptionMigratePrivateLabelsDirectiveV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { automationSubjectKeyV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { serializePrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import {
    readArtifactActionTriggerDefinitionsInTx,
    writeArtifactActionTriggerDefinitionsInTx,
} from '@/app/artifacts/artifactActionTriggerDefinitionsAccountEncryptionMigration';
import { migrateLegacyAutomationSessionSelectionsTx } from '@/app/automations/automationSessionLifecycleMigration';
import type { AutomationListItem } from '@/app/automations/automationTypes';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import {
    migrateAccountPrivateLabelsForModeInTx,
    projectAccountPrivateLabelForRecipientV1,
} from '@/app/encryption/accountPrivateLabelContent';
import { writeReviewRoundState } from '@/app/reviews/reviewRecordService';
import { createSessionMessageFromPending } from '@/app/session/pending/pendingMessageTranscriptCommit';

type CapturedRequest = Readonly<{
    model?: string;
    action: string;
    args: unknown;
}>;

async function capturePrismaRequests<T>(run: () => Promise<T>): Promise<Readonly<{ result: T; requests: readonly CapturedRequest[] }>> {
    const requests: CapturedRequest[] = [];
    const stop = observeSqliteRequests({
        before: (req) => {
            requests.push({ model: req.model, action: req.action, args: req.args });
        },
    });
    try {
        const result = await run();
        return { result, requests };
    } finally {
        stop();
    }
}

function readSelect(args: unknown): Record<string, unknown> | undefined {
    if (args && typeof args === 'object' && 'select' in args) {
        const sel = (args as { select?: unknown }).select;
        if (sel && typeof sel === 'object') return sel as Record<string, unknown>;
    }
    return undefined;
}

function countTableUpdates(requests: readonly CapturedRequest[], modelName: string): number {
    const ormUpdates = requests.filter(
        (r) => r.model === modelName && (r.action === 'update' || r.action === 'updateMany'),
    ).length;
    const rawUpdates = requests.filter((req) => {
        if (req.action !== '$executeRaw' && req.action !== '$executeRawUnsafe') return false;
        const text = JSON.stringify(req.args);
        return text.includes('UPDATE') && text.includes(modelName);
    }).length;
    return ormUpdates + rawUpdates;
}

describe('W32-C High-ROI Server SQL Batching & Parse Cost Contracts', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'w32c-server-cost-', initEncrypt: true, initAuth: true });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('batches N AutomationTrigger encryption-migration writes into 1 SQL statement (N -> 1)', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-w32c-trig-${randomUUID()}`, encryptionMode: 'e2ee' } });
        const artifactId = randomUUID();
        const subject = { kind: 'approvalProfile' as const, serverId: 'srv-w32c', profileId: artifactId };
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: owner.id,
                headerVersion: 1,
                bodyVersion: 1,
                header: Buffer.from([2, 1]),
                body: Buffer.from([2, 2]),
                dataEncryptionKey: Buffer.from([3, 4]),
            },
        });

        const TRIGGER_COUNT = 10;
        const automationId = randomUUID();
        await db.automation.create({
            data: {
                id: automationId,
                accountId: owner.id,
                workflowDefinitionId: artifactId,
                name: 'W32C Batch Triggers',
                enabled: true,
                templateCiphertext: '{}',
                triggers: {
                    create: Array.from({ length: TRIGGER_COUNT }, (_, i) => ({
                        id: AutomationTriggerIdSchema.parse(randomUUID()),
                        kind: 'action',
                        revision: 2,
                        actionIdsJson: '["session.stop"]',
                        phase: 'after',
                        subjectKind: subject.kind,
                        subjectKey: automationSubjectKeyV1(subject),
                        reachesOthers: true,
                        definitionEnvelope: JSON.stringify({
                            t: 'workflow',
                            revision: { headerVersion: 1, bodyVersion: 1 },
                            content: { t: 'encrypted', c: `enc-${i}` },
                        }),
                    })),
                },
            },
        });

        const census = await inTx((tx) => readArtifactActionTriggerDefinitionsInTx(tx, [artifactId]));
        const entry = census.get(artifactId)!;
        expect(entry.rows).toHaveLength(TRIGGER_COUNT);

        const target = entry.definitions.map((item) => ({
            ...item,
            content: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding: {
                    v: 1,
                    automationId: item.automationId,
                    triggerId: item.triggerId,
                    triggerRevision: item.triggerRevision,
                    triggerKind: 'action',
                },
                definition: {
                    kind: 'action',
                    actionIds: ['session.stop'],
                    phase: 'after',
                    subject,
                },
            }),
        }));

        const { result: ok, requests } = await capturePrismaRequests(() =>
            inTx((tx) => writeArtifactActionTriggerDefinitionsInTx(
                tx,
                artifactId,
                entry.rows,
                target,
                { headerVersion: 2, bodyVersion: 2 },
            )),
        );
        expect(ok).toBe(true);
        expect(countTableUpdates(requests, 'AutomationTrigger')).toBeLessThanOrEqual(1);

        // Verify CAS returns false on stale revision/content without corrupting rows.
        const staleOk = await inTx((tx) => writeArtifactActionTriggerDefinitionsInTx(
            tx,
            artifactId,
            entry.rows,
            target,
            { headerVersion: 3, bodyVersion: 3 },
        ));
        expect(staleOk).toBe(false);
    });

    it('batches N legacy session-lifecycle AutomationTrigger migration writes into 1 SQL statement (N -> 1)', async () => {
        const owner = await db.account.create({ data: { publicKey: `pk-w32c-sl-${randomUUID()}`, encryptionMode: 'plain' } });
        const automationId = randomUUID();
        const serverId = 'srv-w32c-sl';
        const sourceSessionId = randomUUID();
        const TRIGGER_COUNT = 8;
        const createdTriggers = Array.from({ length: TRIGGER_COUNT }, () => ({
            id: AutomationTriggerIdSchema.parse(randomUUID()),
            kind: 'sessionLifecycle' as const,
            revision: 1,
            definitionEnvelope: null,
            sessionLifecycleEventsJson: JSON.stringify(['parentTurnCompleted']),
            sessionLifecyclePolicyKind: 'firstMatch' as const,
            sessionLifecycleMatchCount: null,
            remainingOccurrences: 1,
            sourceSessionId,
            sourceTurnId: null,
        }));

        await db.automation.create({
            data: {
                id: automationId,
                accountId: owner.id,
                name: 'W32C Legacy Lifecycle',
                enabled: true,
                templateCiphertext: '{}',
                templateVersion: 4,
                triggers: { create: createdTriggers },
            },
        });

        const dbTriggers = await db.automationTrigger.findMany({
            where: { automationId },
            orderBy: { id: 'asc' },
        });
        expect(dbTriggers).toHaveLength(TRIGGER_COUNT);

        const automationItem = {
            id: automationId,
            accountId: owner.id,
            templateVersion: 4,
            triggers: dbTriggers,
        } as unknown as AutomationListItem;

        const migrations = dbTriggers.map((trigger) => {
            const brandedTriggerId = AutomationTriggerIdSchema.parse(trigger.id);
            return {
                triggerId: brandedTriggerId,
                expectedRevision: trigger.revision,
                triggerDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain',
                    binding: {
                        v: 1,
                        automationId,
                        triggerId: brandedTriggerId,
                        triggerRevision: trigger.revision,
                        triggerKind: 'sessionLifecycle',
                    },
                    definition: {
                        kind: 'sessionLifecycle',
                        events: ['parentTurnCompleted'],
                        subject: { kind: 'session', serverId, sessionId: sourceSessionId },
                        policy: { kind: 'firstMatch' },
                    },
                }),
            };
        });

        const { result: migrated, requests } = await capturePrismaRequests(() =>
            inTx(async (tx) => {
                const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, owner.id, 'exclusive');
                if (accountFence.status !== 'ready') {
                    throw new Error(`Expected the fixture Account to be ready, got ${accountFence.status}`);
                }
                return migrateLegacyAutomationSessionSelectionsTx(tx, {
                    automation: automationItem,
                    migrations,
                    serverId,
                    accountFence,
                });
            }),
        );

        expect(migrated.triggers).toHaveLength(TRIGGER_COUNT);
        expect(migrated.triggers.every((t) => typeof t.definitionEnvelope === 'string')).toBe(true);
        // Cost contract: 8 trigger migrations collapse to <= 1 batched SQL UPDATE (never N=8).
        expect(countTableUpdates(requests, 'AutomationTrigger')).toBeLessThanOrEqual(1);

        // Verify persisted rows in DB.
        const persisted = await db.automationTrigger.findMany({ where: { automationId } });
        expect(persisted.every((t) => typeof t.definitionEnvelope === 'string' && t.subjectKind === 'session')).toBe(true);
    });

    it('batches N AccountPrivateLabel migration writes per table into 1 SQL statement (30 -> <=4)', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const N = 8;

        const tokens = await Promise.all(Array.from({ length: N }, (_, i) =>
            db.accountApiToken.create({
                data: {
                    accountId: account.id,
                    id: randomUUID(),
                    label: `Legacy Token ${i}`,
                    displayPrefix: `hap_w32c_${i}`,
                    secretDigest: randomUUID(),
                },
            }),
        ));
        const homes = await Promise.all(Array.from({ length: N }, (_, i) =>
            db.accountHomeDirectoryEntry.create({
                data: {
                    accountId: account.id,
                    homeServerIdentityId: randomUUID(),
                    canonicalServerUrl: `https://home-${i}.w32c.test`,
                    label: `Legacy Home ${i}`,
                    connectionDescriptor: { canonicalServerUrl: `https://home-${i}.w32c.test`, revision: 1 },
                },
            }),
        ));
        const pools = await Promise.all(Array.from({ length: N }, (_, i) =>
            db.machinePool.create({
                data: {
                    accountId: account.id,
                    id: randomUUID(),
                    name: `Legacy Pool ${i}`,
                    description: `Legacy Desc ${i}`,
                },
            }),
        ));

        const items: AccountEncryptionMigratePrivateLabelsDirectiveV1['items'][number][] = [];
        const pushItem = (
            entity: 'account_api_token' | 'account_directory_home' | 'machine_pool',
            field: 'label' | 'name' | 'description',
            id: string,
            raw: string,
        ) => {
            const projected = projectAccountPrivateLabelForRecipientV1({
                serialized: raw,
                mode: 'e2ee',
                recipientAccountId: account.id,
            });
            if (projected.kind !== 'available') throw new Error(projected.kind);
            const base = { id, expectedLabel: projected.label, label: { content: { t: 'plain' as const, v: raw }, recipients: [] } };
            if (entity === 'account_api_token') items.push({ ...base, entity, field: 'label' });
            else if (entity === 'account_directory_home') items.push({ ...base, entity, field: 'label' });
            else items.push({ ...base, entity, field: field as 'name' | 'description' });
        };

        for (const t of tokens) pushItem('account_api_token', 'label', t.id, t.label);
        for (const h of homes) pushItem('account_directory_home', 'label', h.homeServerIdentityId, h.label);
        for (const p of pools) {
            pushItem('machine_pool', 'name', p.id, p.name);
            pushItem('machine_pool', 'description', p.id, p.description!);
        }

        const { result, requests } = await capturePrismaRequests(() =>
            inTx((tx) => migrateAccountPrivateLabelsForModeInTx(tx, {
                accountId: account.id,
                fromMode: 'e2ee',
                toMode: 'plain',
                ownerContentPublicKeyFingerprint: null,
                directive: { items },
            })),
        );
        expect(result).toEqual({ status: 'applied' });

        // Cost contract: 32 per-row UPDATEs across 3 tables collapse to <= 1 per table-field (<= 4 total, not 32!).
        expect(countTableUpdates(requests, 'AccountApiToken')).toBeLessThanOrEqual(1);
        expect(countTableUpdates(requests, 'AccountHomeDirectoryEntry')).toBeLessThanOrEqual(1);
        expect(countTableUpdates(requests, 'MachinePool')).toBeLessThanOrEqual(2);

        // Verify persisted labels.
        const persistedToken = await db.accountApiToken.findUniqueOrThrow({ where: { id: tokens[0]!.id } });
        expect(persistedToken.label).toBe(serializePrivateLabelStoredV1({ content: { t: 'plain', v: 'Legacy Token 0' }, recipients: [] }));
        const persistedPool = await db.machinePool.findUniqueOrThrow({ where: { id: pools[0]!.id } });
        expect(persistedPool.name).toBe(serializePrivateLabelStoredV1({ content: { t: 'plain', v: 'Legacy Pool 0' }, recipients: [] }));
        expect(persistedPool.description).toBe(serializePrivateLabelStoredV1({ content: { t: 'plain', v: 'Legacy Desc 0' }, recipients: [] }));
    });

    it('narrows ReviewMetadata.findUnique in writeReviewRoundState to only the 5 lifecycle columns', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-w32c-rev-${randomUUID()}`, encryptionMode: 'plain' } });
        const reviewId = randomUUID();
        await db.artifact.create({
            data: {
                id: reviewId,
                accountId: account.id,
                kind: 'v1:other:review.v1',
                header: Buffer.from('h'),
                body: Buffer.from('b'),
                dataEncryptionKey: Buffer.from('k'),
            },
        });
        await inTx((tx) => writeReviewRoundState(tx, {
            isCreate: true,
            reviewId,
            actorAccountId: account.id,
            metadata: {
                projectSourceId: null,
                workflowId: null,
                subjectKind: 'repository',
                sourceKind: 'direct',
                state: 'running',
                currentRoundOrdinal: 1,
                startedAt: 1_000,
                finishedAt: null,
            },
        }));

        const { result, requests } = await capturePrismaRequests(() =>
            inTx((tx) => writeReviewRoundState(tx, {
                reviewId,
                actorAccountId: account.id,
                metadata: { state: 'completed', currentRoundOrdinal: 1, finishedAt: 2_000 },
            })),
        );
        expect(result).toBe(true);

        const findReq = requests.find((r) => r.model === 'ReviewMetadata' && r.action === 'findUnique');
        expect(findReq).toBeDefined();
        expect(readSelect(findReq!.args)).toEqual({
            currentRoundOrdinal: true,
            workflowRunId: true,
            state: true,
            startedAt: true,
            finishedAt: true,
        });
    });

    it('avoids redundant Zod re-parsing on pending message commit (usageTiming + committed receipt)', async () => {
        const account = await db.account.create({ data: { publicKey: `pk-w32c-msg-${randomUUID()}`, encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                tag: `tag-${randomUUID()}`,
                metadata: '{}',
                encryptionMode: 'plain',
                currentStorageState: 'hosted',
            },
        });

        const receipt = {
            v: 1 as const,
            issuer: 'authenticatedAccount' as const,
            actorAccountId: account.id,
            sessionRelationship: 'owner' as const,
        };
        const content = { t: 'plain' as const, v: { type: 'user', text: 'hello w32c' } };

        const timingParseSpy = vi.spyOn(UsageTimingBoundsV1Schema, 'safeParse');
        const receiptParseSpy = vi.spyOn(SessionInputAdmissionReceiptV1Schema, 'safeParse');
        try {
            // 1. Fresh insert without usage timing: 0 UsageTimingBoundsV1Schema.safeParse calls (was 2!).
            timingParseSpy.mockClear();
            receiptParseSpy.mockClear();
            const inserted = await inTx((tx) => createSessionMessageFromPending(tx, {
                sessionId: session.id,
                sessionEncryptionMode: 'plain',
                storagePolicy: 'optional',
                localId: 'w32c-local-1',
                content,
                messageRole: 'user',
                inputAdmissionReceipt: receipt,
            }));
            expect(inserted.ok).toBe(true);
            if (inserted.ok) {
                expect(inserted.didWrite).toBe(true);
                expect(inserted.message.inputAdmissionReceipt).toEqual(receipt);
            }
            expect(timingParseSpy.mock.calls.length).toBe(0);

            // 2. Existing-row replay without usage timing: 0 UsageTimingBoundsV1Schema.safeParse calls (was 3!)
            // and incoming receipt parsed once (stored receipt parsed via hoisted schema without second return-path parse).
            timingParseSpy.mockClear();
            receiptParseSpy.mockClear();
            const replayed = await inTx((tx) => createSessionMessageFromPending(tx, {
                sessionId: session.id,
                sessionEncryptionMode: 'plain',
                storagePolicy: 'optional',
                localId: 'w32c-local-1',
                content,
                messageRole: 'user',
                inputAdmissionReceipt: receipt,
            }));
            expect(replayed.ok).toBe(true);
            if (replayed.ok) {
                expect(replayed.didWrite).toBe(false);
                expect(replayed.message.inputAdmissionReceipt).toEqual(receipt);
            }
            expect(timingParseSpy.mock.calls.length).toBe(0);
            expect(receiptParseSpy.mock.calls.length).toBeLessThanOrEqual(1);
        } finally {
            timingParseSpy.mockRestore();
            receiptParseSpy.mockRestore();
        }
    });
});
