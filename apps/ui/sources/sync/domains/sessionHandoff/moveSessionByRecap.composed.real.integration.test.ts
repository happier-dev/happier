import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionHandoffActionResultV1Schema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { Metadata } from '@happier-dev/session-core/state';

import { createSessionDataKeyFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';

import { coordinateTrackedSessionHandoff } from '../../../../../cli/src/daemon/actionOperations/sessionHandoffCoordinator';
import { db } from '../../../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { moveSessionByRecap } from './moveSessionByRecap';

let database: LightSqliteHarness;

beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-move-recap-', initAuth: false });
}, 120_000);
afterAll(async () => { await database?.close(); });

it.each(['no wake', 'before copy', 'after copy', 'target refused', 'target reply lost', 'target reply dropped', 'target outcome unknown', 'target failed after losing its reply'] as const)('settles a recap move with %s', async timing => {
    const operationId = 'move-with-recap';
    const sourcePath = join(database.baseDir, timing, 'source');
    const targetPath = join(database.baseDir, timing, 'target');
    const sourceFile = join(sourcePath, 'notes.txt');
    const targetFile = join(targetPath, 'notes.txt');
    await mkdir(sourcePath, { recursive: true });
    await mkdir(targetPath, { recursive: true });
    await writeFile(sourceFile, 'before wake');

    const account = await db.account.create({ data: {} });
    const sourceMachineId = 'own-machine';
    const targetMachineId = 'managed-machine';
    let metadata: Metadata = { machineId: sourceMachineId, path: sourcePath, flavor: 'claude', host: 'own', homeDir: sourcePath };
    const { id: sessionId } = await db.session.create({ data: {
        accountId: account.id, tag: operationId, active: true, seq: 1, metadata: 'opaque-session-metadata',
    } });
    await db.sessionMessage.create({ data: { sessionId, seq: 1, messageRole: 'user', content: { t: 'encrypted', c: 'initial' } } });

    const readSource = async () => {
        const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error(owner.unsupportedFields.join(', '));
        return createSessionFixture({ id: row.id, seq: row.seq, active: row.active, encryptionMode: 'e2ee', metadata,
            [SESSION_OWNER_METADATA_PROJECTION]: { kind: 'owner', ownerMetadata: owner.ownerMetadata,
                ownerMetadataEnvelope: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata) } });
    };
    const wakeSource = async () => {
        await db.$transaction([
            db.session.update({ where: { id: sessionId }, data: { active: true, seq: 2 } }),
            db.sessionMessage.create({ data: { sessionId, seq: 2, messageRole: 'user', content: { t: 'encrypted', c: 'wake' } } }),
        ]);
        await writeFile(sourceFile, 'after wake');
    };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const workspaceAction = { kind: 'copy_once' as const, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } };
    const copied = { kind: 'copy_once' as const, operationId };
    const unexpected = async (): Promise<never> => { throw new Error('Expected the App recap path'); };
    const launches: { cutoff: number; messages: number[]; file: string }[] = [];
    const resumes: string[] = [];
    const observations: string[] = [];
    const targetRequestId = 'admitted-target-start';
    const failedAfterLostReply = timing === 'target failed after losing its reply';
    const terminalFailure = {
        ok: false, errorCode: 'spawn_failed', error: 'credential_scope_denied', effectAttempted: true,
    } satisfies ActionExecuteFailure;
    const replyLost = timing === 'target reply lost' || timing === 'target reply dropped';
    const move = {
        serverId: 'home', requestId: operationId, targetMachineId, targetPath, workspaceAction,
        settings: { sessionReplayMaxSeedChars: 9000 },
        opened: { session: await readSource(), machineId: sourceMachineId },
        readForeignMachineRole: id => id === targetMachineId ? 'manage' : undefined,
        isForeignMachineRestricted: () => false,
        readSession: async () => ({ session: await readSource() }),
        readAdmittedStart: async (startRequestId: string) => {
            observations.push(startRequestId);
            const row = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
            if (failedAfterLostReply) return terminalFailure;
            return replyLost && row.active ? { ok: true as const, sessionId } : null;
        },
        readDataKey: async () => createSessionDataKeyFixture(),
        checkFolder: unexpected,
        checkAgent: async () => null,
        stop: async () => {
            await db.session.update({ where: { id: sessionId }, data: { active: false } });
            return null;
        },
        updateMetadata: async update => { metadata = update(metadata); },
        resumeHere: async (_session, target) => {
            resumes.push(target.machineId);
            await db.session.update({ where: { id: sessionId }, data: { active: true } });
            return null;
        },
        startThere: async (_moved, from) => {
            if (!('movesSession' in from)) throw new Error('Expected to move the Session');
            const cutoff = await from.movesSession.leave();
            if (typeof cutoff !== 'number') return cutoff;
            if (timing === 'target refused') {
                return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false };
            }
            if (timing === 'target outcome unknown' || failedAfterLostReply) {
                return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            }
            const rows = await db.sessionMessage.findMany({
                where: { sessionId, seq: { lte: cutoff } }, orderBy: { seq: 'asc' }, select: { seq: true },
            });
            launches.push({ cutoff, messages: rows.map(row => row.seq), file: await readFile(targetFile, 'utf8') });
            await db.session.update({ where: { id: sessionId }, data: { active: true } });
            if (timing === 'target reply dropped') {
                throw createActionExecuteFailureError({ ok: false, errorCode: 'RPC_OUTCOME_UNKNOWN', error: 'Connection closed' });
            }
            if (timing === 'target reply lost') {
                return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            }
            return { ok: true, sessionId };
        },
        runWorkspaceHandoff: async (_source, receive) => {
            // Admission is outside this test. The coordinator drives the real App frame receiver.
            const authorization = { binding: { requestId: targetRequestId } } as Parameters<typeof receive>[1];
            const outcome = await coordinateTrackedSessionHandoff({
                input: { operationId, sessionId, targetMachineId, workspaceAction,
                    workspaceSyncSourceRootPath: sourcePath, workspaceSyncTargetRootPath: targetPath },
                signal: new AbortController().signal,
                resolveSource: async () => ({ ok: true, sourceMachineId, sessionStorageMode: 'persisted' }),
                start: unexpected, prepareTarget: unexpected, observePreparedTarget: unexpected, resumeTarget: unexpected,
                confirmTarget: unexpected, commitTarget: unexpected, cleanupSource: unexpected, abort: unexpected,
                publishOwnerUpdate: () => {},
                workspaceSyncAdapter: {
                    prepareBetween: unexpected,
                    prepare: async () => ({ ...copied, action: workspaceAction }),
                    finalize: async () => {
                        expect((await readSource()).active).toBe(false);
                        if (timing === 'before copy') await wakeSource();
                        await copyFile(sourceFile, targetFile);
                        if (timing === 'after copy') await wakeSource();
                        return copied;
                    },
                    commit: async () => copied,
                    abort: async () => { await rm(targetFile, { force: true }); },
                },
                recap: {
                    leave: async () => {
                        const reply = await receive({ phase: 'leave' }, authorization);
                        return reply.ok ? null : { ...reply, error: reply.errorCode };
                    },
                    start: async () => {
                        const reply = await receive({ phase: 'start', handoffId: operationId, targetPath }, authorization);
                        return reply.ok ? { ok: true, result: null } : { ...reply, error: reply.errorCode };
                    },
                },
            });
            if (outcome.ok) return { ok: true, result: SessionHandoffActionResultV1Schema.parse(outcome.result) };
            const { error, ...failure } = outcome;
            return { ...failure, errorMessage: error };
        },
    } satisfies Parameters<typeof moveSessionByRecap>[0];
    const result = await moveSessionByRecap(move);

    if (timing === 'no wake' || replyLost) {
        expect(result).toMatchObject({ ok: true, result: { workspace: { kind: 'copied' } } });
        expect(launches).toEqual([{ cutoff: 1, messages: [1], file: 'before wake' }]);
        expect(resumes).toEqual([]);
        expect(observations).toEqual(replyLost ? [targetRequestId] : []);
        const moved = await readSource();
        expect(moved).toMatchObject({ active: true, metadata: { machineId: targetMachineId } });
        if (replyLost) {
            expect(await moveSessionByRecap({ ...move, opened: { session: moved, machineId: targetMachineId } }))
                .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
            expect(launches).toHaveLength(1);
        }
        return;
    }
    if (timing === 'target refused') {
        expect.soft(resumes).toEqual([sourceMachineId]);
        expect(launches).toEqual([]);
        expect(observations).toEqual([]);
        expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false });
        expect(result).not.toHaveProperty('details.handoffRecovery');
        expect(await readSource()).toMatchObject({ active: true, metadata: { machineId: sourceMachineId } });
        return;
    }
    if (failedAfterLostReply) {
        expect(result).toMatchObject({ ...terminalFailure,
            details: { handoffRecovery: { kind: 'session_handoff_source_stopped' } } });
        expect(observations).toEqual([targetRequestId]);
        expect(resumes).toEqual([]);
        expect(await readSource()).toMatchObject({ active: false, metadata: { machineId: sourceMachineId } });
        return;
    }
    if (timing === 'target outcome unknown') {
        expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
        expect(launches).toEqual([]);
        expect(resumes).toEqual([]);
        expect(observations).toEqual([targetRequestId]);
        expect(await readFile(targetFile, 'utf8')).toBe('before wake');
        return;
    }
    expect.soft(launches).toEqual([]);
    expect.soft(result).toMatchObject({ ok: false, errorCode: 'session_stop_failed', effectAttempted: false,
        details: { handoffRecovery: { kind: 'session_handoff_source_stopped' } } });
    expect(await readSource()).toMatchObject({ active: true, seq: 2, metadata: { machineId: sourceMachineId } });
    expect(await readFile(sourceFile, 'utf8')).toBe('after wake');
    await expect(readFile(targetFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});
