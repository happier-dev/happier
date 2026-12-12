import { describe, expect, it } from 'vitest';
import { projectUsageWorkIntervals, type UsageWorkIntervalFact } from './usageWorkIntervals.js';
import { projectUsageSessionStateEvidenceFromRequests } from './usageWorkEvidence.js';
import {
    createSessionUsageCollaborationProjector,
    resolveUsageCollaborationHistoricalSource,
    type UsageCollaborationFact,
} from './usageCollaboration.js';

describe('protocol usage work & collaboration O(N) cost contracts', () => {
    it('subtracts busy and wait segments in linear O(B+W) pointer scan with exact boundary parity', () => {
        // Edge cases first: wait spanning multiple busy intervals, busy split by multiple waits,
        // touching boundaries, and uncertain wait cutting off tail of busy interval.
        const edgeFacts: UsageWorkIntervalFact[] = [
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'b1', kind: 'busy', startMs: 100, endMs: 200 },
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'b2', kind: 'busy', startMs: 250, endMs: 400 },
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'b3', kind: 'busy', startMs: 450, endMs: 600 },
            // Wait spanning end of b1 and start of b2
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'w1', kind: 'permission_wait', startMs: 180, endMs: 270 },
            // Two waits inside b2/b3 plus touching boundary at 300
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'w2', kind: 'user_wait', startMs: 300, endMs: 350 },
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'w3', kind: 'permission_wait', startMs: 450, endMs: 480 },
            // Uncertain wait cutting tail from 550..period.endMs
            { workId: 'lane-edge', agentId: 'claude', machineId: 'm1', evidenceId: 'w4', kind: 'permission_wait', startMs: 550, endMs: null },
        ];
        const edge = projectUsageWorkIntervals({
            period: { startMs: 0, endMs: 1000 },
            timeZoneOffsetMinutes: 0,
            facts: edgeFacts,
        });
        expect(edge.lanes[0]?.busy).toEqual([
            { startMs: 100, endMs: 180 },
            { startMs: 270, endMs: 300 },
            { startMs: 350, endMs: 400 },
            { startMs: 480, endMs: 550 },
        ]);
        expect(edge.agentTimeMs).toBe(80 + 30 + 50 + 70);

        // Cost contract: B=1,000 busy intervals and W=1,000 wait intervals in one lane.
        // Old O(B*W) loop re-iterates mergedWaits from index 0 for every busy interval (~500,000 iterator steps).
        const count = 1_000;
        const facts: UsageWorkIntervalFact[] = [];
        for (let i = 0; i < count; i++) {
            const base = i * 100;
            facts.push(
                { workId: 'lane-scale', agentId: 'claude', machineId: 'm1', evidenceId: `b-${i}`, kind: 'busy', startMs: base, endMs: base + 80 },
                { workId: 'lane-scale', agentId: 'claude', machineId: 'm1', evidenceId: `w-${i}`, kind: 'permission_wait', startMs: base + 20, endMs: base + 40 },
            );
        }
        let arrayIteratorSteps = 0;
        const nativeIterator = Array.prototype[Symbol.iterator];
        // Vitest's spy dispatch iterates its own argument arrays. Interpose directly to count without recursion.
        Array.prototype[Symbol.iterator] = function (this: unknown[]) {
            const iterator = nativeIterator.call(this);
            const next = iterator.next.bind(iterator);
            iterator.next = () => {
                const step = next();
                if (!step.done) arrayIteratorSteps++;
                return step;
            };
            return iterator;
        };
        let projection: ReturnType<typeof projectUsageWorkIntervals>;
        try {
            projection = projectUsageWorkIntervals({
                period: { startMs: 0, endMs: count * 100 + 1000 },
                timeZoneOffsetMinutes: 0,
                facts,
            });
        } finally {
            Array.prototype[Symbol.iterator] = nativeIterator;
        }
        expect(projection.agentTimeMs).toBe(count * 60);
        expect(projection.lanes[0]?.busy).toHaveLength(count * 2);
        // Linear pointer scan stays O(B+W) (~25k total iterator steps across all stages vs >500k in O(B*W)).
        expect(arrayIteratorSteps).toBeLessThan(60_000);
    });

    it('indexes session turns once in projectUsageSessionStateEvidenceFromRequests instead of O(P*T) .find() scans', () => {
        const turnCount = 400;
        const rawTurns = Array.from({ length: turnCount }, (_, i) => ({
            turnId: `turn-${i}`,
            agentId: i % 2 === 0 ? 'claude' : 'codex',
        }));
        // Add a duplicate turnId to verify first-match semantics identical to Array.prototype.find.
        rawTurns.push({ turnId: 'turn-0', agentId: 'should-not-win' });

        let turnElementReads = 0;
        const trackedTurns = new Proxy(rawTurns, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) turnElementReads++;
                return Reflect.get(target, prop, receiver);
            },
        });

        const requests: Record<string, { tool: string; createdAt: number; turnId: string; kind: 'permission' }> = {};
        const completedRequests: Record<string, { tool: string; createdAt: number; completedAt: number; status: 'approved'; turnId: string; kind: 'permission' }> = {};
        for (let i = 0; i < turnCount; i++) {
            const id = `req-${i}`;
            const turnId = `turn-${turnCount - 1 - i}`;
            requests[id] = { tool: 'Bash', createdAt: i * 10, turnId, kind: 'permission' };
            completedRequests[id] = { tool: 'Bash', createdAt: i * 10, completedAt: i * 10 + 5, status: 'approved', turnId, kind: 'permission' };
        }

        const result = projectUsageSessionStateEvidenceFromRequests({
            sessionId: 'sess-1',
            machineId: 'm1',
            turns: trackedTurns,
            requests,
            completedRequests,
        });

        expect(result.waits).toHaveLength(turnCount);
        const turn0Wait = result.waits.find(wait => wait.workId === JSON.stringify(['sess-1', 'turn-0']));
        expect(turn0Wait?.agentId).toBe('claude');
        // Old O(P*T) .find() performs ~80,000 element reads; Map build reads each turn once (<= turnCount + 1).
        expect(turnElementReads).toBeLessThanOrEqual(rawTurns.length);
    });

    it('resolves collaboration turnAt via sorted interval index instead of O(F*T) .filter() scans', () => {
        const turnCount = 400;
        const rawTurns = [
            ...Array.from({ length: turnCount - 2 }, (_, i) => ({
                turnId: `t-${i}`,
                agentId: i % 2 === 0 ? 'claude' : 'codex',
                status: 'completed' as const,
                startedAt: i * 100,
                terminalAt: i * 100 + 80,
                updatedAt: i * 100 + 80,
            })),
            // Non-in_progress turn with undefined terminalAt: must NOT match any instant.
            { turnId: 't-cancelled', agentId: 'gemini', status: 'cancelled' as const, startedAt: 50_000, updatedAt: 50_010 },
            // Active open in_progress turn: matches instants >= startedAt.
            { turnId: 't-open', agentId: 'codex', status: 'in_progress' as const, startedAt: 60_000, updatedAt: 60_010 },
            // Overlapping pair around 70_000..70_050: ambiguous, must return null (no sourceAgentId).
            { turnId: 't-overlap-a', agentId: 'claude', status: 'completed' as const, startedAt: 70_000, terminalAt: 70_100, updatedAt: 70_100 },
            { turnId: 't-overlap-b', agentId: 'codex', status: 'completed' as const, startedAt: 70_020, terminalAt: 70_080, updatedAt: 70_080 },
        ];

        let turnElementReads = 0;
        const trackedTurns = new Proxy(rawTurns, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) turnElementReads++;
                return Reflect.get(target, prop, receiver);
            },
        });

        const sourceSession = {
            id: 'src-session',
            metadata: { machineId: 'm1' },
            agentState: null,
            sessionTurns: {
                v: 1 as const,
                sessionId: 'src-session',
                updatedAt: 80_000,
                turns: trackedTurns,
            },
        };

        // 400 historical source lookups
        for (let i = 0; i < turnCount - 2; i++) {
            const fact: UsageCollaborationFact = {
                relation: 'replay',
                targetId: `session:child-${i}`,
                evidenceId: `session:child-${i}`,
                observedAtMs: i * 100 + 10,
                sourceSessionId: 'src-session',
                sourceAgentId: null,
                targetAgentId: 'claude',
                workId: null,
            };
            const resolved = resolveUsageCollaborationHistoricalSource(fact, sourceSession);
            expect(resolved.sourceAgentId).toBe(i % 2 === 0 ? 'claude' : 'codex');
        }

        // Edge cases: aborted without terminalAt -> null, open in_progress -> codex,
        // overlap (with open turn also active at 70_030 -> 3 matches) -> null,
        // exact boundary at terminalAt (exclusive) -> null.
        const abortedFact = resolveUsageCollaborationHistoricalSource({
            relation: 'replay', targetId: 'session:c-aborted', evidenceId: 'session:c-aborted',
            observedAtMs: 50_005, sourceSessionId: 'src-session',
            sourceAgentId: null, targetAgentId: 'claude', workId: null,
        }, sourceSession);
        expect(abortedFact.sourceAgentId).toBeNull();

        const openFact = resolveUsageCollaborationHistoricalSource({
            relation: 'replay', targetId: 'session:c-open', evidenceId: 'session:c-open',
            observedAtMs: 65_000, sourceSessionId: 'src-session',
            sourceAgentId: null, targetAgentId: 'claude', workId: null,
        }, sourceSession);
        expect(openFact.sourceAgentId).toBe('codex');

        const overlapFact = resolveUsageCollaborationHistoricalSource({
            relation: 'replay', targetId: 'session:c-overlap', evidenceId: 'session:c-overlap',
            observedAtMs: 70_030, sourceSessionId: 'src-session',
            sourceAgentId: null, targetAgentId: 'claude', workId: null,
        }, sourceSession);
        expect(overlapFact.sourceAgentId).toBeNull();

        const exclusiveBoundaryFact = resolveUsageCollaborationHistoricalSource({
            relation: 'replay', targetId: 'session:c-boundary', evidenceId: 'session:c-boundary',
            observedAtMs: 80, sourceSessionId: 'src-session',
            sourceAgentId: null, targetAgentId: 'claude', workId: null,
        }, sourceSession);
        expect(exclusiveBoundaryFact.sourceAgentId).toBeNull();

        // Also exercise createSessionUsageCollaborationProjector tool-call turnAt lookups
        const projector = createSessionUsageCollaborationProjector(sourceSession);
        projector.appendPage({
            tools: Array.from({ length: 50 }, (_, i) => ({
                id: `call-${i}`,
                name: 'SubAgentRun',
                observedAtMs: i * 100 + 20,
                nativeAgentId: null,
                input: { runId: `run-${i}`, launchOrigin: { kind: 'session', sessionId: 'src-session' } },
            })),
            observedSidechainIds: new Set(),
        });
        expect(projector.finish()).toHaveLength(50);

        // Old O(F*T) .filter() reads rawTurns ~450 * 402 = 180,900 times.
        // Indexed WeakMap builds once (<= rawTurns.length reads).
        expect(turnElementReads).toBeLessThanOrEqual(rawTurns.length * 2);
    });
});
