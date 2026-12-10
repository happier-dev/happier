import { describe, expect, it } from 'vitest';
import {
    createTriageBulkEntrySessionsController,
    type TriageBulkHostV1,
    type TriageBulkSessionsRequestV1,
} from './bulkEntrySessionsController.js';
type TriageBulkStartRecoveryV1 = Parameters<ReturnType<typeof createTriageBulkEntrySessionsController>['restore']>[0];
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';

describe('W72 bulkEntrySessionsController restore O(U*R*E)->O(E+totalRefs) cost contract', () => {
    it('restores bulk recovery units in O(E + totalRefs) entryRef reads instead of O(U*R*E) linear scans', () => {
        const count = 80;
        const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
        let entryRefReads = 0;

        const entries: TriageBulkSessionsRequestV1['entries'] = Array.from({ length: count }, (_, i) => {
            const ref = testkitEntryRef({ entryId: String(i + 1) });
            const base = {
                key: `entry-${i + 1}`,
                entryRef: ref,
                workflowSubject: 'issue' as const,
                display: { scopeLabel: 'example/repository', locator: { v: 1 } },
                sourceInstance: { source: ref.source, sourceInstanceId },
                presentation: { label: `Issue #${i + 1}` },
            };
            return new Proxy(base, {
                get(target, prop, receiver) {
                    if (prop === 'entryRef') entryRefReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
        });

        const fixAction = TRIAGE_DEFAULT_ACTIONS_V1.find((action) => action.actionId === 'fix')!;
        const recovery: TriageBulkStartRecoveryV1 = {
            kind: 'bulk',
            action: fixAction,
            destination: { kind: 'new', mode: 'perEntry' },
            promptText: 'Fix it',
            units: Array.from({ length: count }, (_, i) => {
                const ref = testkitEntryRef({ entryId: String(i + 1) });
                const creationKey = `creation-${i + 1}`;
                return {
                    result: {
                        creationKey,
                        entryRefs: [ref],
                        status: 'failed' as const,
                    },
                    input: {
                        entryRef: ref,
                        sourceInstanceId,
                        destination: { kind: 'new' as const, creationKey },
                        agentChoice: { kind: 'default' as const },
                        promptText: 'Fix it',
                    },
                };
            }),
            refusals: [],
            unavailableKeys: [],
        };

        const host: TriageBulkHostV1 = {
            executeAction: async () => ({}),
            openSession: async () => undefined,
        };
        const controller = createTriageBulkEntrySessionsController({ host, viewId: 'view-w72' });
        const restored = controller.restore(recovery, entries);
        expect(restored).toBe(true);
        expect(controller.getSnapshot().phase.kind).toBe('settled');
        expect(entryRefReads).toBeLessThan(300);
    });
});
