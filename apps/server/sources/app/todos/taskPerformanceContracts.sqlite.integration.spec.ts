import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { observePrismaReads } from '@/testkit/observePrismaReads';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import {
    deleteTaskResource,
    listTaskResourcesInTx,
    mutateTaskResourceInTx,
    projectTaskContent,
    resolveTaskContextInTx,
} from './taskResourceService';
import {
    commitTaskRecipientKeyEnvelopesInTx,
    listOwedTaskRecipientCensusesInTx,
    removeTaskGrantInTx,
    setTaskGrantInTx,
} from './taskAccessService';
import { resolveTaskAnchorsInTx } from './taskGrantStorageAdapter';

describe('Task server performance cost contracts (R2-BE-1, R2-BE-2, R2-BE-3)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-task-perf-contracts-',
            initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    /** Seal a Task key as the owner's client does, for the recipient's current signed key. */
    async function sealTaskKey(accountId: string, dataKey: Uint8Array) {
        const proof = await inReadSnapshot(tx => readCurrentAccountPqBindingInTx(tx, accountId));
        if (!proof) throw new Error('Expected an enrolled Account');
        return sealAccountRecipientDataKey({ purpose: 'task', dataKey, randomBytes: tweetnacl.randomBytes,
            recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(proof.binding) } });
    }

    function storedTaskKey(sealed: Awaited<ReturnType<typeof sealTaskKey>>) {
        return { ...sealed, encryptedDataKey: privacyKit.decodeBase64(sealed.encryptedDataKey) };
    }

    async function admitToTeam(teamId: string, accountId: string, role: 'owner' | 'member') {
        await inTx(async tx => {
            const admitted = await admitTeamMemberInTx(tx, {
                teamId,
                accountId,
                role,
                historyAccess: 'all_existing',
            });
            if (!admitted.ok) throw new Error('Team fixture admission failed');
        });
    }

    it('R2-BE-1: listOwedTaskRecipientCensusesInTx uses constant batched SQL queries for N = 10 shared tasks', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const early = await createEnrolledE2eeFixtureAccount();
        const later = await createEnrolledE2eeFixtureAccount();
        const plainMember = await db.account.create({ data: { encryptionMode: 'plain' } });

        const team = await db.team.create({ data: { name: `Owed batch team ${randomUUID()}` } });
        await admitToTeam(team.id, owner.id, 'owner');
        await admitToTeam(team.id, early.id, 'member');
        await admitToTeam(team.id, later.id, 'member');
        await admitToTeam(team.id, plainMember.id, 'member');

        const N = 10;
        const createdTasks: Array<{ taskId: string; rowId: string; dataKey: Uint8Array; ownerEnvelopeB64: string }> = [];

        for (let index = 0; index < N; index++) {
            const taskId = `owed-batch-${index}-${randomUUID()}`;
            const dataKey = tweetnacl.randomBytes(32);
            const row = await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: `todo.${taskId}`,
                    value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', k: 'task', c: `cipher-${index}` })),
                },
            });
            await db.taskGrant.create({
                data: {
                    taskId: row.id,
                    principalKind: 'team',
                    teamId: team.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.id,
                },
            });
            const ownerEnvelope = await sealTaskKey(owner.id, dataKey);
            const earlyEnvelope = await sealTaskKey(early.id, dataKey);
            await db.taskKeyEnvelope.createMany({
                data: [
                    { taskId: row.id, ...storedTaskKey(ownerEnvelope) },
                    { taskId: row.id, ...storedTaskKey(earlyEnvelope) },
                ],
            });
            createdTasks.push({
                taskId,
                rowId: row.id,
                dataKey,
                ownerEnvelopeB64: ownerEnvelope.encryptedDataKey,
            });
        }

        // Also add an unpromoted E2EE task with a grant (should not break batching).
        const unpromotedTaskId = `unpromoted-${randomUUID()}`;
        const unpromotedRow = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${unpromotedTaskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: 'account-sealed' })),
            },
        });
        await db.taskGrant.create({
            data: {
                taskId: unpromotedRow.id,
                principalKind: 'team',
                teamId: team.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const page = await inReadSnapshot(async tx => {
            const observed = observePrismaReads(tx, ['userKVStore', 'account', 'taskKeyEnvelope', 'taskGrant']);
            const result = await listOwedTaskRecipientCensusesInTx(observed.tx, owner.id);
            expect(observed.reads.length).toBeLessThanOrEqual(4);
            expect(observed.reads.filter(r => r.startsWith('userKVStore.')).length).toBe(1);
            // One read for readiness and one for the signed recipient keys, however many Tasks are shared.
            expect(observed.reads.filter(r => r.startsWith('account.')).length).toBe(2);
            expect(observed.reads.filter(r => r.startsWith('taskKeyEnvelope.')).length).toBe(1);
            return result;
        });

        expect(page.nextCursor).toBeNull();
        expect(page.items).toHaveLength(N);
        for (const task of createdTasks) {
            const item = page.items.find(entry => entry.taskId === task.taskId);
            expect(item).toBeDefined();
            expect(item).toMatchObject({
                ownerAccountId: owner.id,
                taskId: task.taskId,
                access: 'owner',
                encryptionMode: 'e2ee',
                dataEncryptionKey: task.ownerEnvelopeB64,
                callerDataEncryptionKey: task.ownerEnvelopeB64,
            });
            expect(item!.recipients.map(r => r.recipientAccountId)).toEqual([later.id]);
        }

        // Real-change control: committing the owed recipient key for one task removes it from owed.
        const first = createdTasks[0]!;
        const laterEnvelope = await sealTaskKey(later.id, first.dataKey);
        const commit = (actorAccountId: string, envelope: typeof laterEnvelope) =>
            inTx(tx => commitTaskRecipientKeyEnvelopesInTx(tx, {
                actorAccountId,
                ownerAccountId: owner.id,
                taskId: first.taskId,
                request: {
                    expectedDataEncryptionKey: first.ownerEnvelopeB64,
                    recipientKeyEnvelopes: [envelope],
                },
            }));
        expect(await commit(early.id, laterEnvelope)).toEqual({
            ok: true,
            value: { appliedRecipientAccountIds: [later.id], skippedRecipientAccountIds: [] },
        });
        const replacement = await sealTaskKey(later.id, first.dataKey);
        expect.soft(await commit(early.id, replacement)).toEqual({
            ok: true,
            value: { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [later.id] },
        });
        const stored = await db.taskKeyEnvelope.findUniqueOrThrow({ where: {
            taskId_recipientAccountId: { taskId: first.rowId, recipientAccountId: later.id },
        } });
        expect.soft(privacyKit.encodeBase64(stored.encryptedDataKey) === laterEnvelope.encryptedDataKey).toBe(true);
        expect(await commit(owner.id, replacement)).toEqual({
            ok: true,
            value: { appliedRecipientAccountIds: [later.id], skippedRecipientAccountIds: [] },
        });

        const afterCommit = await inReadSnapshot(tx => listOwedTaskRecipientCensusesInTx(tx, owner.id));
        expect(afterCommit.items).toHaveLength(N - 1);
        expect(afterCommit.items.some(entry => entry.taskId === first.taskId)).toBe(false);
    });

    it('R2-BE-2: decodes and parses each Task row once in projectTaskContent, listTaskResourcesInTx, and resolveTaskAnchorsInTx', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const N = 5;
        const taskIds: string[] = [];
        for (let index = 0; index < N; index++) {
            const taskId = `parse-once-${index}-${randomUUID()}`;
            taskIds.push(taskId);
            await db.userKVStore.create({
                data: {
                    accountId: owner.id,
                    key: `todo.${taskId}`,
                    value: new TextEncoder().encode(JSON.stringify({
                        t: 'plain',
                        v: { id: taskId, title: `Task ${index}`, done: false },
                    })),
                },
            });
        }

        const context = await inReadSnapshot(tx => resolveTaskContextInTx(tx, {
            actorAccountId: owner.id,
            ownerAccountId: owner.id,
            taskId: taskIds[0]!,
        }));
        expect(context.ok).toBe(true);
        if (!context.ok) throw new Error(context.error);

        const parseSpy = vi.spyOn(JSON, 'parse');
        try {
            parseSpy.mockClear();
            const projected = projectTaskContent(context.value);
            expect(projected).not.toBeNull();
            expect(projected?.legacyCiphertext).toBe(false);
            expect(parseSpy).toHaveBeenCalledTimes(1);

            parseSpy.mockClear();
            const listed = await inReadSnapshot(tx => listTaskResourcesInTx(tx, owner.id));
            expect(listed.ok).toBe(true);
            if (!listed.ok) throw new Error(listed.error);
            expect(listed.value.tasks).toHaveLength(N);
            expect(parseSpy).toHaveBeenCalledTimes(N);

            parseSpy.mockClear();
            const refs = taskIds.slice(0, 3).map(taskId => ({
                source: INTERNAL_TASK_SOURCE_V1,
                ...internalTaskLocalRefV1(taskId, owner.id),
            }));
            const anchors = await inReadSnapshot(tx => resolveTaskAnchorsInTx(tx, {
                actorAccountId: owner.id,
                authentication: backgroundDeliveryAuthentication(),
                includeKey: true,
                refs,
            }));
            expect(anchors.size).toBe(3);
            for (const ref of refs) {
                expect(anchors.get(ref)).toMatchObject({ ok: true, value: { key: { kind: 'plain' } } });
            }
            expect(parseSpy).toHaveBeenCalledTimes(3);

            // Owner failure branch in listTaskResourcesInTx should also only parse once (not 6x).
            const mismatchedOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.userKVStore.create({
                data: {
                    accountId: mismatchedOwner.id,
                    key: `todo.bad-${randomUUID()}`,
                    value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: 'wrong-mode' })),
                },
            });
            parseSpy.mockClear();
            const failed = await inReadSnapshot(tx => listTaskResourcesInTx(tx, mismatchedOwner.id));
            expect(failed).toEqual({ ok: false, error: 'task_content_unavailable' });
            expect(parseSpy).toHaveBeenCalledTimes(1);
        } finally {
            parseSpy.mockRestore();
        }
    });

    it('R2-BE-3: eliminates redundant userKVStore and audience reads in mutate, grant, remove-grant, key-commit, and delete TXs', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const viewer = await createEnrolledE2eeFixtureAccount();
        const plainOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const plainViewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(plainOwner.id, [plainViewer.id]);
        await makeShareEligibleForTest(owner.id, [viewer.id]);

        const plainTaskId = `mutate-perf-${randomUUID()}`;
        await db.userKVStore.create({
            data: {
                accountId: plainOwner.id,
                key: `todo.${plainTaskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: plainTaskId, title: 'v0', done: false } })),
                version: 1,
            },
        });

        // 1. mutateTaskResourceInTx: lock read + sqlite row-lock + post-lock context read + KV CAS read = <= 4 userKVStore reads (was 6)
        const mutated = await inTx(async tx => {
            const observed = observePrismaReads(tx, ['userKVStore']);
            const res = await mutateTaskResourceInTx(observed.tx, {
                actorAccountId: plainOwner.id,
                ownerAccountId: plainOwner.id,
                taskId: plainTaskId,
                request: {
                    expectedVersion: 1,
                    content: { t: 'plain', v: { id: plainTaskId, title: 'v1', done: true } },
                },
            });
            expect(observed.reads.length).toBeLessThanOrEqual(4);
            return res;
        });
        expect(mutated).toMatchObject({ ok: true, value: { version: 2 } });

        // 2. setTaskGrantInTx: lock read + sqlite row-lock + post-lock context read + post-grant publish read = <= 4 userKVStore reads (was 6)
        const granted = await inTx(async tx => {
            const observed = observePrismaReads(tx, ['userKVStore']);
            const res = await setTaskGrantInTx(observed.tx, {
                actorAccountId: plainOwner.id,
                ownerAccountId: plainOwner.id,
                taskId: plainTaskId,
                request: {
                    principal: { kind: 'account', accountId: plainViewer.id },
                    accessLevel: 'view',
                },
            });
            expect(observed.reads.length).toBeLessThanOrEqual(4);
            return res;
        });
        expect(granted).toEqual({ ok: true, value: { changed: true } });

        // 3. removeTaskGrantInTx: lock read + sqlite row-lock + post-lock context read = <= 3 userKVStore reads (was 6)
        const removed = await inTx(async tx => {
            const observed = observePrismaReads(tx, ['userKVStore']);
            const res = await removeTaskGrantInTx(observed.tx, {
                actorAccountId: plainOwner.id,
                ownerAccountId: plainOwner.id,
                taskId: plainTaskId,
                request: {
                    principal: { kind: 'account', accountId: plainViewer.id },
                },
            });
            expect(observed.reads.length).toBeLessThanOrEqual(3);
            return res;
        });
        expect(removed).toEqual({ ok: true, value: { changed: true } });

        // 4. commitTaskRecipientKeyEnvelopesInTx: no 3rd findUniqueOrThrow and <= 3 userKVStore reads
        const e2eeTaskId = `commit-perf-${randomUUID()}`;
        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = await sealTaskKey(owner.id, dataKey);
        const viewerEnvelope = await sealTaskKey(viewer.id, dataKey);
        const e2eeRow = await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: `todo.${e2eeTaskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', k: 'task', c: 'cipher' })),
            },
        });
        await db.taskGrant.create({
            data: {
                taskId: e2eeRow.id,
                principalKind: 'account',
                accountId: viewer.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });
        await db.taskKeyEnvelope.create({
            data: { taskId: e2eeRow.id, ...storedTaskKey(ownerEnvelope) },
        });

        const committed = await inTx(async tx => {
            const observed = observePrismaReads(tx, ['userKVStore']);
            const res = await commitTaskRecipientKeyEnvelopesInTx(observed.tx, {
                actorAccountId: owner.id,
                ownerAccountId: owner.id,
                taskId: e2eeTaskId,
                request: {
                    expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                    recipientKeyEnvelopes: [viewerEnvelope],
                },
            });
            expect(observed.reads).not.toContain('userKVStore.findUniqueOrThrow');
            expect(observed.reads.length).toBeLessThanOrEqual(3);
            return res;
        });
        expect(committed).toEqual({
            ok: true,
            value: { appliedRecipientAccountIds: [viewer.id], skippedRecipientAccountIds: [] },
        });

        // The child's ciphertext changes under its existing key in the same commit that retires the phase.
        const childId = `child-${e2eeTaskId}`;
        const child = await db.userKVStore.create({ data: {
            accountId: owner.id, key: `todo.${childId}`, version: 1,
            value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', k: 'task', c: 'old-child-cipher' })),
        } });
        const childKey = tweetnacl.randomBytes(32);
        await db.taskKeyEnvelope.createMany({ data: [
            { taskId: child.id, ...storedTaskKey(await sealTaskKey(owner.id, childKey)) },
            { taskId: child.id, ...storedTaskKey(await sealTaskKey(viewer.id, childKey)) },
        ] });
        await db.taskGrant.create({ data: {
            taskId: child.id, principalKind: 'account', accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const readTaskKeys = (taskId: string) => db.taskKeyEnvelope.findMany({ where: { taskId }, orderBy: { recipientAccountId: 'asc' } });
        const childKeys = await readTaskKeys(child.id);
        const phaseKeys = await readTaskKeys(e2eeRow.id);
        const update = { taskId: childId, expectedVersion: 0, content: { t: 'encrypted', k: 'task', c: 'new-child-cipher' } as const };
        const actor = { actorAccountId: owner.id, ownerAccountId: owner.id, taskId: e2eeTaskId };
        expect(await deleteTaskResource({ ...actor, request: { expectedVersion: e2eeRow.version, changes: [update] } }))
            .toEqual({ ok: false, error: 'task_version_conflict' });
        expect(await readTaskKeys(e2eeRow.id)).toEqual(phaseKeys);
        expect(await readTaskKeys(child.id)).toEqual(childKeys);

        const deleted = await deleteTaskResource({
            ...actor, request: { expectedVersion: e2eeRow.version, changes: [{ ...update, expectedVersion: child.version }] },
        });
        expect(await readTaskKeys(child.id)).toEqual(childKeys);
        expect(await db.taskGrant.count({ where: { taskId: child.id } })).toBe(1);
        expect(await db.userKVStore.findUnique({ where: { id: child.id } })).toMatchObject({
            version: child.version + 1, value: new TextEncoder().encode(JSON.stringify(update.content)),
        });
        expect(deleted).toEqual({ ok: true, value: { deleted: true } });
        expect(await db.taskGrant.count({ where: { taskId: e2eeRow.id } })).toBe(0);
        expect(await db.taskKeyEnvelope.count({ where: { taskId: e2eeRow.id } })).toBe(0);
    });
});
