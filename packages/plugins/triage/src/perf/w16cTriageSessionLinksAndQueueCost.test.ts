import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { TriageEntryRefV1, TriageScanResultV1 } from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';

import { readTriageAttentionQueue } from '../attention/queue.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE, CORPUS_SESSION_LINKS_INDEX_ID } from '../corpus/collections/ids.js';
import { fromCorpusStoredRow, toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSessionLinkRowV1 } from '../corpus/collections/rows.js';
import { deriveSessionLinkEntryTag } from '../corpus/identity/tags.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';
import { linkEntryToSession, unlinkEntryFromSession } from '../sessions/entrySessionLinks.js';
import { startEntrySession } from '../sessions/entrySessionOrchestrator.js';
import { reconcileMergedSuccessor } from '../sessions/reconcileMergedSuccessor.js';
import {
    TESTKIT_LINK_DISPLAY,
    createTestkitSourceSessionRelations,
    testkitReadOnlySourceSnapshot,
} from '../sessions/testkit/entrySessionTestkit.test-support.js';

const NOW_MS = 1_760_000_900_000;

describe('W16-C Triage session links, merge reconciliation, and attention queue cost contracts', () => {
    it('reconcileMergedSuccessor with P=20 links reads successor once and batches writes instead of O(P) scans & single-row puts', async () => {
        const predecessor = testkitEntryRef({ entryId: 'pred-17' });
        const successor = testkitEntryRef({ entryId: 'succ-42' });
        const fixture = createTestkitCorpusCollections();
        const P = 20;

        // Seed 20 predecessor links + 3 overlapping successor links.
        for (let i = 0; i < P; i += 1) {
            const res = await linkEntryToSession({
                collections: fixture.collections,
                entryRef: predecessor,
                display: TESTKIT_LINK_DISPLAY,
                sessionId: `session-${i}`,
                nowMs: NOW_MS + i,
            });
            expect(res.status).toBe('linked');
        }
        for (let i = 0; i < 3; i += 1) {
            const res = await linkEntryToSession({
                collections: fixture.collections,
                entryRef: successor,
                display: TESTKIT_LINK_DISPLAY,
                sessionId: `session-${i}`,
                nowMs: NOW_MS + 1000 + i,
            });
            expect(res.status).toBe('linked');
        }

        let queryCalls = 0;
        let identityTagCalls = 0;
        let batchCalls = 0;
        const base = fixture.collections.sessionLinks;
        const countedSessionLinks: typeof base = {
            ...base,
            async query(query, options) {
                queryCalls += 1;
                return await base.query(query, options);
            },
            async identityTag(key, options) {
                identityTagCalls += 1;
                return await base.identityTag(key, options);
            },
            async batch(ops, options) {
                batchCalls += 1;
                return await base.batch(ops, options);
            },
        };

        const result = await reconcileMergedSuccessor({
            collections: { sessionLinks: countedSessionLinks },
            sourceRelations: createTestkitSourceSessionRelations({
                collections: fixture.collections,
                readSourceSnapshot: async () => testkitReadOnlySourceSnapshot(),
            }),
            entryRef: predecessor,
            successorEntryRef: successor,
        });

        expect(result).toEqual({ status: 'reconciled' });
        // Before: 22 identityTag calls, 22+ query calls, 20 batch calls.
        // After: 2 identityTag calls (predecessor + successor), <= 3 query calls (1 successor + 1 pred page + 1 empty confirm), 1 batch call.
        expect(identityTagCalls).toBeLessThanOrEqual(2);
        expect(queryCalls).toBeLessThanOrEqual(3);
        expect(batchCalls).toBeLessThanOrEqual(1);

        // Verify all 20 sessions are linked on successor (3 collapsed, 17 retargeted) and 0 remain on predecessor.
        const predTag = await deriveSessionLinkEntryTag(base, predecessor);
        const succTag = await deriveSessionLinkEntryTag(base, successor);
        const predAfter = await base.query({ index: CORPUS_SESSION_LINKS_INDEX_ID.byEntry, prefix: [predTag], order: 'asc' });
        const succAfter = await base.query({ index: CORPUS_SESSION_LINKS_INDEX_ID.byEntry, prefix: [succTag], order: 'asc' });
        expect(predAfter.rows).toHaveLength(0);
        const succSessions = new Set(succAfter.rows.map(r => fromCorpusStoredRow<CorpusSessionLinkRowV1>(r).value.sessionId));
        expect(succSessions.size).toBe(P);
    });

    it('writeEntrySessionLink derives entryTag once and unlinkEntryFromSession avoids redundant second get on retargeted link', async () => {
        const fixture = createTestkitCorpusCollections();
        const base = fixture.collections.sessionLinks;
        const entryRef = testkitEntryRef({ entryId: 'link-99' });

        let identityTagCalls = 0;
        let getCalls = 0;
        const counted: typeof base = {
            ...base,
            async identityTag(key, options) {
                identityTagCalls += 1;
                return await base.identityTag(key, options);
            },
            async get(rowId, options) {
                getCalls += 1;
                return await base.get(rowId, options);
            },
        };

        const linked = await linkEntryToSession({
            collections: { sessionLinks: counted },
            entryRef,
            display: TESTKIT_LINK_DISPLAY,
            sessionId: 'session-single',
            nowMs: NOW_MS,
        });
        expect(linked.status).toBe('linked');
        // Before: 3 identityTag calls (linkTag + entryTag in find + entryTag again for row).
        // After: 2 identityTag calls (linkTag + entryTag derived once in parallel).
        expect(identityTagCalls).toBe(2);

        // Now move the link onto a successor so unlink must discover it via byEntry index.
        const successor = testkitEntryRef({ entryId: 'link-100' });
        await reconcileMergedSuccessor({
            collections: fixture.collections,
            sourceRelations: createTestkitSourceSessionRelations({
                collections: fixture.collections,
                readSourceSnapshot: async () => testkitReadOnlySourceSnapshot(),
            }),
            entryRef,
            successorEntryRef: successor,
        });

        getCalls = 0;
        const unlinked = await unlinkEntryFromSession({
            collections: { sessionLinks: counted },
            entryRef: successor,
            sessionId: 'session-single',
        });
        expect(unlinked.status).toBe('unlinked');
        // Before: 2 get() calls (direct miss + redundant re-get after byEntry already returned revision).
        // After: 1 get() call (direct miss, then delete directly using revision from byEntry query).
        expect(getCalls).toBe(1);
    });

    it('startEntrySession links K=16 multi-entry attachments concurrently instead of serially', async () => {
        const K = 16;
        const primaryRef = testkitEntryRef({ entryId: 'bulk-0' });
        const attachments: Array<{
            entryRef: TriageEntryRefV1;
            display: typeof TESTKIT_LINK_DISPLAY;
            sourceInstanceId: string;
        }> = Array.from({ length: K }, (_, i) => ({
            entryRef: testkitEntryRef({ entryId: `bulk-${i}` }),
            display: TESTKIT_LINK_DISPLAY,
            sourceInstanceId: 'inst-1',
        }));

        let inFlight = 0;
        let maxConcurrent = 0;
        const linkedEntries: string[] = [];

        const result = await startEntrySession(
            {
                execute: vi.fn(async () => ({ ok: true as const, value: { sessionId: 'sess-bulk-1' } })) as never,
                linkSession: async (linkInput) => {
                    inFlight += 1;
                    maxConcurrent = Math.max(maxConcurrent, inFlight);
                    await new Promise((resolve) => setTimeout(resolve, 10));
                    inFlight -= 1;
                    linkedEntries.push(linkInput.entryRef.entryId);
                    return { status: 'linked' as const, linkTag: `tag-${linkInput.entryRef.entryId}` };
                },
            },
            {
                entryRef: primaryRef,
                display: TESTKIT_LINK_DISPLAY,
                workspaceMode: 'reference_only',
                destination: { kind: 'existing', sessionId: 'sess-bulk-1' },
                delivery: {
                    attachments: attachments.map((a) => ({
                        entryRef: a.entryRef,
                        display: a.display,
                        sourceInstanceId: a.sourceInstanceId,
                    })),
                    mode: 'send',
                    text: 'Work on these',
                } as never,
            },
        );

        expect(result.type).not.toBe('linkPending');
        expect(linkedEntries).toHaveLength(K);
        // Before: serial for-loop -> maxConcurrent === 1.
        // After: concurrent linking -> maxConcurrent >= 4.
        expect(maxConcurrent).toBeGreaterThanOrEqual(4);
    });

    it('readTriageAttentionQueue skips wasted listScopeUnits RPCs because configuredSources is discarded', async () => {
        const fixture = createTriageSourceV1Fixture();
        const { control, watchableCollections } = createTestkitCorpusCollections();
        const source = fixture.configuredInstance.instance.source;
        control.sourceInstances.seed(toCorpusStoredValue({
            instanceTag: 'b'.repeat(43),
            sourceQualifiedId: `${source.pluginId}/${source.localId}`,
            lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
            configuredAtMs: 1,
            configured: fixture.configuredInstance,
        }));

        let listScopeUnitsCalls = 0;
        let scanCalls = 0;
        const scanOp = { __kind: 'scan' } as never;
        const listScopeUnitsOp = { __kind: 'listScopeUnits' } as never;

        const context = {
            signal: new AbortController().signal,
            requestId: 'req-attn-1',
            services: {
                logger: { warn: vi.fn() },
                storage: {
                    account: {
                        collection: () => watchableCollections.sourceInstances,
                    },
                },
                actions: {
                    executeAdmittedTargetedOperation: async (op: unknown) => {
                        if (op === listScopeUnitsOp) {
                            listScopeUnitsCalls += 1;
                            return { kind: 'units', units: [] };
                        }
                        if (op === scanOp) {
                            scanCalls += 1;
                            return {
                                kind: 'complete',
                                observations: [],
                                evidence: { kind: 'walkFinished' },
                            } satisfies TriageScanResultV1;
                        }
                        throw new Error('unexpected op');
                    },
                },
            },
        } as unknown as Pick<PluginInvocationContext, 'services' | 'signal' | 'requestId'>;

        const taskDescriptor = {
            ...fixture.descriptor,
            scopeUnit: { singularLabel: 'Project', pluralLabel: 'Projects' },
            kinds: fixture.descriptor.kinds.map((kind) => ({ ...kind, task: true })),
        };
        const queue = await readTriageAttentionQueue(context, async () => ({
            contributions: [{
                contributor: {
                    pluginId: source.pluginId,
                    contributionId: source.localId,
                },
                descriptor: taskDescriptor,
                operations: {
                    scan: scanOp,
                    listScopeUnits: listScopeUnitsOp,
                },
            }] as never,
            unavailablePlugins: [],
        }));

        expect(queue?.outstanding).toBe(0);
        expect(scanCalls).toBe(1);
        // Before: listScopeUnitsCalls === 1 (one wasted RPC per configured source on every attention notice).
        // After: listScopeUnitsCalls === 0.
        expect(listScopeUnitsCalls).toBe(0);
    });
});
