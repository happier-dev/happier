import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { OpenedSessionFollowRuleV1 } from '@happier-dev/protocol/sessions/follow/actions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

const executeMock = vi.hoisted(() => vi.fn());

// Mock the front-door action transport boundary; real Follow schemas, removal planner,
// response validator, and restore-input builder remain live.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return {
        ...actual,
        createFrontDoorActionExecute: () => executeMock,
    };
});

const { sessionCoordinatorActions } = await import('./sessionCoordinatorActions');
const { storage } = await import('@/sync/domains/state/storageStore');

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
    executeMock.mockReset();
});

describe('sessionCoordinatorActions concurrency cost contract', () => {
    it('runs stop() rule removals and undoStop() restores with bounded concurrency while preserving exact rule order', async () => {
        const definition = {
            v: 1 as const,
            enabled: true,
            filter: normalizeSessionListFilterV1({ scope: 'all_accessible' }),
            policy: { preset: 'important' as const },
        };
        const ruleCount = 16;
        const ruleIds = Array.from({ length: ruleCount }, (_, i) => `rule-${String(i).padStart(2, '0')}`);
        const rules = new Map<string, OpenedSessionFollowRuleV1>(
            ruleIds.map((ruleId) => [
                ruleId,
                {
                    ruleId,
                    receiver: { kind: 'session', sessionId: 'worker' },
                    version: 3,
                    definition,
                },
            ]),
        );
        const tombstones = new Map<string, number>();

        let inFlightDeletes = 0;
        let maxInFlightDeletes = 0;
        let inFlightPuts = 0;
        let maxInFlightPuts = 0;

        executeMock.mockImplementation(async (
            actionId: string,
            input: any,
        ): Promise<ActionExecuteResult> => {
            if (actionId === 'follow.list') {
                return {
                    ok: true,
                    result: {
                        follows: [],
                        sources: [],
                        rules: [...rules.values()],
                        coverage: 'complete',
                    },
                };
            }
            if (actionId === 'follow.remove') {
                inFlightDeletes += 1;
                maxInFlightDeletes = Math.max(maxInFlightDeletes, inFlightDeletes);
                await delay(15);
                inFlightDeletes -= 1;
                const ruleId = String(input.source.ruleId);
                const current = rules.get(ruleId);
                if (!current || input.expectedVersion !== current.version) {
                    return { ok: false, errorCode: 'version_conflict', error: 'version_conflict' };
                }
                rules.delete(ruleId);
                tombstones.set(ruleId, current.version + 1);
                return { ok: true, result: { changed: true, version: current.version + 1 } };
            }
            if (actionId === 'follow.set') {
                inFlightPuts += 1;
                maxInFlightPuts = Math.max(maxInFlightPuts, inFlightPuts);
                await delay(15);
                inFlightPuts -= 1;
                const ruleId = String(input.source.ruleId);
                const current = rules.get(ruleId);
                if (input.expectedVersion !== (current?.version ?? tombstones.get(ruleId) ?? -1)) {
                    return { ok: false, errorCode: 'version_conflict', error: 'version_conflict' };
                }
                const restored: OpenedSessionFollowRuleV1 = {
                    ruleId,
                    receiver: input.receiver,
                    version: input.expectedVersion + 1,
                    definition: { ...input.ruleDefinition, policy: input.policy },
                };
                rules.set(ruleId, restored);
                return { ok: true, result: { rule: restored } };
            }
            return { ok: false, errorCode: 'unexpected_action', error: actionId };
        });

        storage.setState({ sessions: { worker: createSessionFixture({ id: 'worker', serverId: 'home-1' }) } });
        const stopped = await sessionCoordinatorActions.stop('worker', { serverId: 'home-1' });
        expect(stopped.status).toBe('stopped');
        expect(stopped.failures).toEqual([]);
        expect(stopped.undo.removed.map((entry) => entry.previous.ruleId)).toEqual(ruleIds);
        expect(rules.size).toBe(0);
        expect(maxInFlightDeletes).toBeGreaterThanOrEqual(4);
        expect(maxInFlightDeletes).toBeLessThanOrEqual(8);

        const restored = await sessionCoordinatorActions.undoStop(stopped.undo);
        expect(restored.status).toBe('restored');
        expect(restored.failures).toEqual([]);
        expect(restored.restoredRuleIds).toEqual(ruleIds);
        expect(rules.size).toBe(ruleCount);
        expect(maxInFlightPuts).toBeGreaterThanOrEqual(4);
        expect(maxInFlightPuts).toBeLessThanOrEqual(8);
    });
});
