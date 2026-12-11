import { describe, expect, it } from 'vitest';
import { TriageConfiguredSourceInstanceV1Schema } from '@happier-dev/triage-protocol/v1';

import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import { createTriageSourceSessionRelations } from './sourceSessionRelations.js';
import { linkEntryToSession } from './entrySessionLinks.js';
import {
    testkitReadOnlySourceSnapshot,
    TESTKIT_LINK_DISPLAY,
} from './testkit/entrySessionTestkit.test-support.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function makeUuid(index: number, variant: 'a' | 'b'): string {
    const hex = index.toString(16).padStart(4, '0');
    const tail = variant === 'a' ? '000000000001' : '000000000002';
    return `11111111-${hex}-4111-8111-${tail}`;
}

describe('W87 Pass #5 — Triage source session relations cost contracts', () => {
    it('W5: overlaps configured-instance account-list resolutions across distinct services while preserving determinism', async () => {
        const { collections, control } = createTestkitCorpusCollections();
        const count = 6;
        const sources: Array<{ pluginId: string; localId: string; kindId: string; lowId: string }> = [];

        for (let i = 0; i < count; i += 1) {
            const pluginId = `com.example.source${i}`;
            const localId = `src-${i}`;
            const kindId = `issue-${i}`;
            const servicePluginId = `com.example.svc${i}`;
            const serviceLocalId = `acct-svc-${i}`;
            const lowId = makeUuid(i, 'a');
            const highId = makeUuid(i, 'b');
            const entryRef = testkitEntryRef({
                source: { pluginId, localId },
                kindId,
                entryId: `entry-${i}`,
            });

            const makeInstance = (sourceInstanceId: string, accountId: string) =>
                TriageConfiguredSourceInstanceV1Schema.parse({
                    v: 1,
                    instance: {
                        source: { pluginId, localId },
                        sourceInstanceId,
                    },
                    binding: {
                        purpose: 'triage-source',
                        account: {
                            service: { pluginId: servicePluginId, localId: serviceLocalId },
                            accountId,
                        },
                    },
                    localInstanceKey: `host-${i}`,
                    configuration: { v: 1, token: `tok-${i}` },
                });

            // Two active instances sharing localInstanceKey per source -> requires account identity disambiguation!
            control.sourceInstances.seed(toCorpusStoredValue({
                instanceTag: `${i}b`.padEnd(43, 'x'),
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
                configuredAtMs: 10 + i,
                sourceQualifiedId: `${pluginId}/${localId}`,
                configured: makeInstance(highId, `acc-${i}-2`),
            }));
            control.sourceInstances.seed(toCorpusStoredValue({
                instanceTag: `${i}a`.padEnd(43, 'x'),
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
                configuredAtMs: 10 + i,
                sourceQualifiedId: `${pluginId}/${localId}`,
                configured: makeInstance(lowId, `acc-${i}-1`),
            }));

            expect(await linkEntryToSession({
                collections,
                entryRef,
                sessionId: 'session-shared',
                display: TESTKIT_LINK_DISPLAY,
                nowMs: 1000 + i,
            })).toMatchObject({ status: 'linked' });

            sources.push({ pluginId, localId, kindId, lowId });
        }

        const baseSnapshot = testkitReadOnlySourceSnapshot();
        const baseContribution = baseSnapshot.contributions[0]!;
        const snapshot = {
            ...baseSnapshot,
            contributions: sources.map(({ pluginId, localId, kindId }) => ({
                ...baseContribution,
                contributor: { pluginId, contributionId: localId },
                descriptor: {
                    ...baseContribution.descriptor,
                    kinds: [{
                        ...baseContribution.descriptor.kinds[0]!,
                        id: kindId,
                        workflowSubject: 'issue' as const,
                    }],
                },
            })),
        };

        let inFlight = 0;
        let peakInFlight = 0;
        let accountListCalls = 0;
        const relations = createTriageSourceSessionRelations({
            signal: new AbortController().signal,
            services: {
                actions: {
                    execute: async (actionId: string, input: { service?: { pluginId: string; localId: string } }) => {
                        if (actionId === 'tasks.internal.list') return { status: 'ok', scope: { serverId: 'server-a', accountId: 'account-a' }, todos: [], undoneOrder: [], completedOrder: [] };
                        if (actionId !== 'connectedServices.accounts.list' || !input?.service) {
                            throw new Error(`unsupported_action:${actionId}`);
                        }
                        accountListCalls += 1;
                        inFlight += 1;
                        peakInFlight = Math.max(peakInFlight, inFlight);
                        try {
                            await sleep(25);
                            const idx = Number(input.service.pluginId.replace('com.example.svc', ''));
                            // idx === 4: disagreeing provider identities -> must NOT select an instance (negative case)
                            if (idx === 4) {
                                return {
                                    accounts: [
                                        {
                                            account: {
                                                ref: { service: input.service, accountId: `acc-${idx}-1` },
                                                providerIdentity: { accountId: 'provider-A' },
                                            },
                                        },
                                        {
                                            account: {
                                                ref: { service: input.service, accountId: `acc-${idx}-2` },
                                                providerIdentity: { accountId: 'provider-B' },
                                            },
                                        },
                                    ],
                                };
                            }
                            // idx === 5: action failure -> gracefully resolves to undefined
                            if (idx === 5) {
                                throw new Error('accounts_list_unavailable');
                            }
                            return {
                                accounts: [
                                    {
                                        account: {
                                            ref: { service: input.service, accountId: `acc-${idx}-1` },
                                            providerIdentity: { accountId: `same-provider-${idx}` },
                                        },
                                    },
                                    {
                                        account: {
                                            ref: { service: input.service, accountId: `acc-${idx}-2` },
                                            providerIdentity: { accountId: `same-provider-${idx}` },
                                        },
                                    },
                                ],
                            };
                        } finally {
                            inFlight -= 1;
                        }
                    },
                },
                targetedContributions: {
                    observeForSelf: () => ({
                        readCurrent: async () => snapshot,
                        dispose() {},
                    }),
                },
            },
        } as unknown as Parameters<typeof createTriageSourceSessionRelations>[0], collections);

        const result = await relations.readSessions(['session-shared']);

        // Cost contract: all 6 distinct service account lookups called once each and overlapped concurrently (peak >= 4, was 1).
        expect(accountListCalls).toBe(6);
        expect(peakInFlight).toBeGreaterThanOrEqual(4);

        // Behavioral parity: deterministic lowest sourceInstanceId for 0..3, undefined for disagreeing (4) and failed (5).
        expect(result.links).toHaveLength(6);
        const byEntryId = new Map(result.links.map((link) => [link.entryRef.entryId, link]));
        for (let i = 0; i < 4; i += 1) {
            expect(byEntryId.get(`entry-${i}`)?.sourceInstanceId).toBe(sources[i]!.lowId);
        }
        expect(byEntryId.get('entry-4')?.sourceInstanceId).toBeUndefined();
        expect(byEntryId.get('entry-5')?.sourceInstanceId).toBeUndefined();
    });
});
