import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginClientActionUi } from '@happier-dev/plugin-sdk/actions';
import { testkitEntryRef, testkitLocator, testkitSnapshot, testkitViewer } from '../corpus/testkit/observations.test-support.js';
import { testkitConfiguredInstance } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from './reobserveEntryProtocol.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from './entryDetailProtocol.js';
import { TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 } from './actionsCatalogProtocol.js';
import { createTriageRunConfiguredActionHandler } from './configuredActionRun.js';
import * as listWindow from '../projection/listWindow.js';

function actionLocalId(action: string | PluginContributionRef): string {
    return typeof action === 'string' ? action : action.localId;
}

describe('Flow #17B createTriageRunConfiguredActionHandler O(n) evidence deduplication', () => {
    const sourceInstanceId = '11111111-1111-4111-8111-111111111111';

    it('computes triageEntryRowKey in O(n) instead of O(n^2) when deduplicating handoff evidence entries', async () => {
        const uniqueCount = 80;
        const rowKeySpy = vi.spyOn(listWindow, 'triageEntryRowKey');
        try {
            const entries = Array.from({ length: uniqueCount }, (_, idx) => ({
                entryRef: testkitEntryRef({ entryId: `entry-${idx}` }),
                sourceInstanceId,
            }));
            // Include duplicates interleaved to verify exact order-preserving dedup.
            const evidence = [
                ...entries.slice(1).map((entry) => ({ kind: 'entry' as const, entry })),
                ...entries.slice(0, 20).map((entry) => ({ kind: 'entry' as const, entry })),
            ];

            const observedIds: string[] = [];
            const executeAction = vi.fn(async (action: string | PluginContributionRef, input: JsonValue) => {
                const id = actionLocalId(action);
                if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
                    const entryRef = (input as { entryRef: ReturnType<typeof testkitEntryRef> }).entryRef;
                    observedIds.push(entryRef.entryId);
                    return {
                        kind: 'observed',
                        entryRef,
                        observation: {
                            sourceInstanceId,
                            observedAtMs: 1_000,
                            outcome: {
                                kind: 'present',
                                locator: testkitLocator(),
                                snapshot: testkitSnapshot({ title: entryRef.entryId }),
                                viewer: testkitViewer(),
                            },
                        },
                    } as const;
                }
                if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
                    return {
                        kind: 'read',
                        instance: testkitConfiguredInstance({ sourceInstanceId }),
                        linkedSessions: [],
                    } as const;
                }
                if (id === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
                    return { v: 1, availability: 'parsed', revision: '1', actions: [] };
                }
                throw new Error(`Unexpected action ${id}`);
            });

            const ui = {
                version: () => ({ methods: [] }),
                context: async () => ({ targetedContributions: { points: [] } }),
                executeAction,
            } as unknown as PluginClientActionUi;

            const context = {
                ui,
                signal: new AbortController().signal,
            } as unknown as PluginAccountActionContext;

            const handler = createTriageRunConfiguredActionHandler();
            const rawInput = {
                v: 1,
                handoff: {
                    task: 'fix',
                    configuredActionId: 'missing-action',
                    context: { kind: 'entry', entry: entries[0]! },
                    evidence,
                    sessionChoice: { kind: 'new' },
                    agentChoice: { kind: 'configured' },
                    delivery: 'configured',
                },
            };

            rowKeySpy.mockClear();
            await handler(rawInput, context);

            // Exactly 80 unique entries preserved in first-seen order
            expect(observedIds).toHaveLength(uniqueCount);
            expect(observedIds[0]).toBe('entry-0');
            expect(observedIds[uniqueCount - 1]).toBe(`entry-${uniqueCount - 1}`);

            // BEFORE: O(n^2) filter+findIndex calls triageEntryRowKey ~6,500+ times for 100 entries!
            // AFTER: O(n) Set-based dedup calls triageEntryRowKey once per candidate (100 times) plus any downstream calls.
            expect(rowKeySpy.mock.calls.length).toBeLessThanOrEqual(250);
        } finally {
            rowKeySpy.mockRestore();
        }
    });
});
