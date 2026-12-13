import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readPendingFollowReceiversInTx } from './pendingFollowReceivers';
import { admitSessionFollowRelationsForInputInTx, projectSessionFollowSourceForRunnerInTx } from './sessionFollowEdgeService';
import { sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';

/**
 * Wraps a real SQLite transaction client with a tiny microtask yield on selected
 * read operations so concurrent Promise.all waves overlap deterministically
 * while sequential awaits remain strictly depth-1.
 */
function instrumentTxConcurrency(tx: Tx, options: Readonly<{ delayModels?: readonly string[] }> = {}) {
    let inFlightTotal = 0;
    let maxInFlightTotal = 0;
    const inFlightByKey = new Map<string, number>();
    const maxInFlightByKey = new Map<string, number>();
    const totalByKey = new Map<string, number>();
    const activeModels = new Set<string>();
    const overlappedPairs = new Set<string>();
    const delayModels = new Set(options.delayModels ?? ['sessionFollowEdge', 'session', 'account', 'userKVStore', 'automationRun']);

    const wrapModel = (modelName: string, target: Record<string, unknown>) => new Proxy(target, {
        get(obj, prop, receiver) {
            const value = Reflect.get(obj, prop, receiver);
            if (typeof value !== 'function') return value;
            const op = String(prop);
            if (!['findUnique', 'findFirst', 'findMany', 'count'].includes(op)) {
                return value.bind(obj);
            }
            return (...args: unknown[]) => {
                const key = `${modelName}.${op}`;
                inFlightTotal += 1;
                maxInFlightTotal = Math.max(maxInFlightTotal, inFlightTotal);
                totalByKey.set(key, (totalByKey.get(key) ?? 0) + 1);
                const nextKeyCount = (inFlightByKey.get(key) ?? 0) + 1;
                inFlightByKey.set(key, nextKeyCount);
                maxInFlightByKey.set(key, Math.max(maxInFlightByKey.get(key) ?? 0, nextKeyCount));
                for (const other of activeModels) {
                    overlappedPairs.add([other, modelName].sort().join('+'));
                }
                activeModels.add(modelName);
                const run = async () => {
                    try {
                        if (delayModels.has(modelName)) {
                            await new Promise<void>(resolve => setTimeout(resolve, 15));
                        }
                        return await (value as (...a: unknown[]) => Promise<unknown>).apply(obj, args);
                    } finally {
                        inFlightTotal -= 1;
                        const remaining = (inFlightByKey.get(key) ?? 1) - 1;
                        if (remaining <= 0) inFlightByKey.delete(key);
                        else inFlightByKey.set(key, remaining);
                        if (![...inFlightByKey.keys()].some(k => k.startsWith(`${modelName}.`))) {
                            activeModels.delete(modelName);
                        }
                    }
                };
                return run();
            };
        },
    });

    const wrappedModels = new Map<string, unknown>();
    const proxy = new Proxy(tx as unknown as Record<string, unknown>, {
        get(obj, prop, receiver) {
            const value = Reflect.get(obj, prop, receiver);
            if (typeof prop === 'string' && value && typeof value === 'object') {
                if (!wrappedModels.has(prop)) {
                    wrappedModels.set(prop, wrapModel(prop, value as Record<string, unknown>));
                }
                return wrappedModels.get(prop);
            }
            return typeof value === 'function' ? value.bind(obj) : value;
        },
    }) as unknown as Tx;

    return {
        tx: proxy,
        stats: () => ({
            maxInFlightTotal,
            maxFor: (key: string) => maxInFlightByKey.get(key) ?? 0,
            totalFor: (key: string) => totalByKey.get(key) ?? 0,
            overlapped: (a: string, b: string) => overlappedPairs.has([a, b].sort().join('+')),
        }),
    };
}

describe('Session Follow Blueprint B & R3-5 concurrency contracts (SQLite)', () => {
    let harness: LightSqliteHarness;
    let previousStoragePolicy: string | undefined;

    beforeAll(async () => {
        previousStoragePolicy = process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-follow-concurrency-', initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
        if (previousStoragePolicy === undefined) delete process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY;
        else process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = previousStoragePolicy;
    });

    it('R3-5: readPendingFollowReceiversInTx executes edge/stalled scans serially in tx and batch-admits placed candidates without per-destination session.findUnique fanout', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const homeId = await getOrCreateServerIdentityId();
        await db.machine.create({
            data: {
                id: machineId, accountId: account.id, installationId, active: true,
                metadata: encodePlainMachineStoredContent({}),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        const source = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 2 },
        });
        const destinations = await Promise.all([0, 1, 2].map(async () => {
            const id = randomUUID();
            const session = await db.session.create({
                data: {
                    id, accountId: account.id, tag: id, encryptionMode: 'plain', metadata: '{}', seq: 1,
                    runtimeMachineTarget: { homeId, accountId: account.id, sessionId: id, machineId, installationId },
                },
            });
            await db.accessKey.create({
                data: { accountId: account.id, machineId, sessionId: session.id, data: MACHINE_PLAIN_DATA_KEY_MARKER },
            });
            await db.sessionFollowEdge.create({
                data: {
                    destinationSessionId: session.id,
                    sourceSessionId: source.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: source.id }),
                    policyJson: '{"preset":"important"}',
                    deliveredTranscriptSeq: 0,
                },
            });
            return session;
        }));
        const authentication = createPresentUserSessionAccessAuthentication();

        const { result, stats } = await inReadSnapshot(async tx => {
            const instrumented = instrumentTxConcurrency(tx);
            const res = await readPendingFollowReceiversInTx(instrumented.tx, {
                accountId: account.id, machineId, installationId, authentication,
            });
            return { result: res, stats: instrumented.stats() };
        });

        expect(result).toEqual({
            ok: true,
            v: 1,
            sessionIds: destinations.map(d => d.id).sort(),
        });
        expect(stats.maxInFlightTotal).toBe(1);
        expect(stats.overlapped('sessionFollowEdge', 'userKVStore')).toBe(false);
        expect(stats.maxFor('session.findUnique')).toBe(0);
    });

    it('Blueprint B2: admitSessionFollowSourceForRunnerInTx executes admission reads serially in tx', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 1 },
        });
        const destination = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 0 },
        });
        await db.sessionFollowEdge.create({
            data: {
                destinationSessionId: destination.id,
                sourceSessionId: source.id,
                sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: source.id }),
                policyJson: '{"preset":"important"}',
                deliveredTranscriptSeq: 0,
            },
        });
        const authentication = createPresentUserSessionAccessAuthentication();

        const { result, stats } = await inTx(async tx => {
            const instrumented = instrumentTxConcurrency(tx);
            const res = await projectSessionFollowSourceForRunnerInTx(instrumented.tx, {
                principal: {
                    kind: 'destination_runtime',
                    destinationRuntimeAccountId: account.id,
                    authentication,
                },
                destinationSessionId: destination.id,
                request: {
                    v: 1,
                    sourceSessionId: source.id,
                    relation: 'follower',
                    afterTranscriptSeq: 0,
                    observedTranscriptSeq: 1,
                    limit: 10,
                },
            });
            return { result: res, stats: instrumented.stats() };
        });

        expect(result).not.toBeNull();
        expect(result?.source.id).toBe(source.id);
        expect(stats.maxInFlightTotal).toBe(1);
    });

    it('Blueprint B3: mayInjectOtherFollowSourceInTx batches workflow_run recipient access serially in tx', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewerA = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewerB = await db.account.create({ data: { encryptionMode: 'plain' } });
        const destination = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}', seq: 0 },
        });
        await Promise.all([viewerA, viewerB].map(viewer => db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: destination.id,
                createdByAccountId: owner.id,
                accountId: viewer.id,
                accessLevel: 'view',
            },
        })));
        const runId = randomUUID();
        const now = new Date();
        await db.automationRun.create({
            data: {
                id: runId,
                accountId: owner.id,
                originKind: 'direct',
                causeKind: null,
                state: 'running',
                scheduledAt: now,
                dueAt: now,
                revision: 1,
                workflowAcceptedSnapshotEnvelope: '{}',
                workflowCustodyState: 'pending',
            },
        });
        const authentication = createPresentUserSessionAccessAuthentication();

        const { stats } = await inTx(async tx => {
            const instrumented = instrumentTxConcurrency(tx);
            await admitSessionFollowRelationsForInputInTx(instrumented.tx, {
                accountId: owner.id,
                destinationSessionId: destination.id,
                authentication,
                delivery: {
                    v: 1, delivery: 'wake',
                    original: { source: { kind: 'workflow_run', runId }, revision: 1 },
                    event: { kind: 'needs_you', type: 'approval' },
                },
                relations: [{ source: { kind: 'workflow_run', runId }, relation: 'follower', attachedAt: 1, expectedRevision: 0 }],
            });
            return { stats: instrumented.stats() };
        });

        expect(stats.maxInFlightTotal).toBe(1);
        // 1 read in canReadFollowSourceInTx + 1 batched audience read in mayInjectOtherFollowSourceInTx (vs 1 + A = 4 previously)
        expect(stats.totalFor('automationRun.findUnique')).toBe(2);
    });
});
