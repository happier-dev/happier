import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const readFileCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => {
            const pathArg = String(args[0] ?? '');
            if (pathArg.endsWith('row-state.json')) {
                readFileCalls.count += 1;
            }
            return actual.readFile(...args);
        }),
    };
});

import type { PluginContributionIdentityV1 } from '@happier-dev/protocol';
import { executeExternalSessionCandidateQuery } from './candidateQuery';
import { projectPluginSessionHookStatusInventory } from './pluginSessionHookStatusInventory';
import { createExternalSessionObservationProjection } from '@/api/session/external/leases/createExternalSessionObservationProjection';
import { createExternalSessionObservationReconciler } from '@/api/session/external/leases/createExternalSessionObservationReconciler';
import { createExternalSessionFollowLeaseManager } from '@/api/session/external/leases/createExternalSessionFollowLeaseManager';

const roots: string[] = [];

const TEST_SOURCE_CUSTODY = Object.freeze({
    kind: 'development' as const,
    registeredRootId: 'w26t-cli-cost-root',
});

afterEach(async () => {
    readFileCalls.count = 0;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('W26-T External Sessions CLI/Daemon loop cost contracts', () => {
    it('candidateQuery caches unchanged row-state.json across pages/searches (1 disk read, not N) and invalidates on write', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-w26t-candidate-query-'));
        roots.push(root);
        const agentIdentity: PluginContributionIdentityV1 = { pluginId: 'fixture.agent', localId: 'agent' };
        const source = { kind: 'fixture' };

        // Seed 40 persisted candidate checkpoints on page 1 (within the 50-item page budget).
        const initialCandidates = Array.from({ length: 40 }, (_, index) => ({
            remoteSessionId: `remote-${index}`,
            updatedAtMs: 1_700_000_000_000 + index,
            title: `Session ${index}`,
            candidateIndexState: { mtimeMs: 1000 + index, size: 512 + index },
        }));

        await executeExternalSessionCandidateQuery({
            activeServerDir: root,
            agentIdentity,
            agentSourceCustody: TEST_SOURCE_CUSTODY,
            source,
            limit: 50,
            listCandidates: async () => ({ candidates: initialCandidates, nextCursor: 'page-2' }),
        });

        readFileCalls.count = 0;
        // Now run 10 subsequent unchanged browse pages / searches.
        for (let page = 0; page < 10; page += 1) {
            const seenStates: unknown[] = [];
            await executeExternalSessionCandidateQuery({
                activeServerDir: root,
                agentIdentity,
                agentSourceCustody: TEST_SOURCE_CUSTODY,
                source,
                limit: 50,
                searchTerm: `query-${page}`,
                listCandidates: async (req) => {
                    seenStates.push(req.readCandidateIndexState?.({ remoteSessionId: 'remote-20' }));
                    return {
                        candidates: [initialCandidates[20]!],
                        nextCursor: null,
                    };
                },
            });
            expect(seenStates).toEqual([{ mtimeMs: 1020, size: 532 }]);
        }

        // Cost contract: unchanged row-state.json must be served from stat-validated memory cache
        // (at most 1 readFile across 10 subsequent queries, down from 10 full disk reads & parses).
        expect(readFileCalls.count).toBeLessThanOrEqual(1);

        // Real-change control: an update to a candidate checkpoint writes and is immediately visible.
        await executeExternalSessionCandidateQuery({
            activeServerDir: root,
            agentIdentity,
            agentSourceCustody: TEST_SOURCE_CUSTODY,
            source,
            limit: 10,
            listCandidates: async () => ({
                candidates: [{
                    remoteSessionId: 'remote-20',
                    updatedAtMs: 1_700_000_999_000,
                    title: 'Updated',
                    candidateIndexState: { mtimeMs: 9999, size: 888 },
                }],
                nextCursor: null,
            }),
        });

        let observedAfterUpdate: unknown;
        await executeExternalSessionCandidateQuery({
            activeServerDir: root,
            agentIdentity,
            agentSourceCustody: TEST_SOURCE_CUSTODY,
            source,
            limit: 10,
            listCandidates: async (req) => {
                observedAfterUpdate = req.readCandidateIndexState?.({ remoteSessionId: 'remote-20' });
                return { candidates: [], nextCursor: null };
            },
        });
        expect(observedAfterUpdate).toEqual({ mtimeMs: 9999, size: 888 });
    });

    it('projectPluginSessionHookStatusInventory resolves agent hook statuses with bounded concurrency instead of serially', async () => {
        const agents: PluginContributionIdentityV1[] = Array.from({ length: 12 }, (_, index) => ({
            pluginId: 'happier.agent.fixture',
            localId: `agent-${String(index).padStart(2, '0')}`,
        }));

        let inFlight = 0;
        let maxInFlight = 0;
        const result = await projectPluginSessionHookStatusInventory({
            machineId: 'machine-1',
            intent: 'passive_inventory',
            limit: 20,
        }, {
            listCurrentAgents: () => agents,
            readCustody: async () => ({ ok: true, records: [], diagnostics: [] }),
            resolveCurrentStatus: async ({ agent }) => {
                inFlight += 1;
                if (inFlight > maxInFlight) maxInFlight = inFlight;
                await new Promise((resolve) => setTimeout(resolve, 15));
                inFlight -= 1;
                return { state: 'not_installed' as const };
            },
        });

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('expected ok');
        expect(result.rows.map((row) => row.agent.localId)).toEqual(agents.map((a) => a.localId));
        // Cost contract: must run with bounded concurrency (>= 4 concurrent), never strictly serial (1).
        expect(maxInFlight).toBeGreaterThanOrEqual(4);
    });

    it('observationProjection.resolveQualifiedCurrentLink indexes by remoteSessionId (O(1) instead of scanning all N sessions)', async () => {
        const reconciler = createExternalSessionObservationReconciler({
            acquireObserver: async () => ({ dispose: async () => {} }),
            reconcileResource: async () => ({ purpose: 'observation_evidence', outcomes: [] }),
        });
        const projection = createExternalSessionObservationProjection({
            reconciler,
            publishField: async () => {},
        });

        const totalSessions = 150;
        let unrelatedSourceReads = 0;
        for (let i = 0; i < totalSessions; i += 1) {
            const source: Record<string, unknown> = { kind: 'opencode.server', idx: i };
            if (i < totalSessions - 1) {
                Object.defineProperty(source, 'probe', {
                    enumerable: true,
                    get() {
                        unrelatedSourceReads += 1;
                        return i;
                    },
                });
            }
            await projection.reconcileLink({
                resource: {
                    pluginId: 'happier.opencode',
                    agentLocalId: 'opencode',
                    occurrenceId: 'occ-1',
                    resourceKey: 'endpoint-1',
                },
                link: {
                    sessionId: `session-${i}`,
                    linkGeneration: `gen-${i}`,
                    linkKey: `remote-${i}`,
                    linkedSource: {
                        source: source as any,
                        remoteSessionId: `remote-${i}`,
                        linkData: {},
                    },
                    changeObservation: 'observe_resource',
                },
                target: {
                    qualifiedLinkIdentity: {
                        v: 1,
                        agent: { pluginId: 'happier.opencode', localId: 'opencode' },
                        source: { kind: 'opencode.server', contractVersion: 1 },
                    },
                    linkGeneration: `gen-${i}`,
                },
                demand: { passiveEvent: true, persistedPolicy: false, fallbackDemand: false },
            });
        }

        unrelatedSourceReads = 0;
        const resolved = projection.resolveQualifiedCurrentLink({
            qualifiedIdentity: {
                v: 1,
                agent: { pluginId: 'happier.opencode', localId: 'opencode' },
                source: { kind: 'opencode.server', contractVersion: 1 },
            },
            source: { kind: 'opencode.server', idx: totalSessions - 1 } as any,
            remoteSessionId: `remote-${totalSessions - 1}`,
            linkData: {},
        });

        expect(resolved).toEqual({
            sessionId: `session-${totalSessions - 1}`,
            linkGeneration: `gen-${totalSessions - 1}`,
        });
        // Cost contract: resolving one remoteSessionId must touch 0 unrelated sessions' sources.
        expect(unrelatedSourceReads).toBe(0);

        await projection.dispose();
    });

    it('followLeaseManager scopes viewer lease operations to the target session instead of scanning all sessions', async () => {
        const manager = createExternalSessionFollowLeaseManager({
            now: () => 1_000,
        });
        const totalSessions = 100;
        for (let i = 0; i < totalSessions; i += 1) {
            await manager.attach({
                sessionId: `session-${i}`,
                ttlMs: 60_000,
            });
        }
        expect(manager.countActiveLeases('session-0')).toBe(1);
        expect(manager.countActiveLeases('session-99')).toBe(1);
        expect(manager.countActiveLeases('session-missing')).toBe(0);
        await manager.dispose();
    });
});
