import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as memorySearchText from '@happier-dev/protocol/memory/memorySearchText';
import { describe, expect, it, vi } from 'vitest';

import { openDeepIndexDb } from './deepIndex/deepIndexDb';
import { rerankHitsWithEmbeddings } from './deepIndex/embeddings/rerankHitsWithEmbeddings';
import { searchTier2Memory } from './searchMemory';

describe('W26-M Daemon memory search & rerank cost contracts', () => {
    it('defers createMemorySearchSnippet in searchTier2Memory until after sorting, filtering, and page slicing', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-daemon-w26m-snippet-'));
        try {
            const dbPath = join(dir, 'deep.sqlite');
            const db = openDeepIndexDb({ dbPath });
            db.init();
            for (let index = 0; index < 120; index += 1) {
                db.insertChunk({
                    sessionId: `s-${index % 10}`,
                    seqFrom: index,
                    seqTo: index,
                    createdAtFromMs: 1_000 + index,
                    createdAtToMs: 1_000 + index,
                    text: `Background context padding ${'x '.repeat(40)} quantum_needle hit ${index}`,
                });
            }
            db.close();

            const snippetSpy = vi.spyOn(memorySearchText, 'createMemorySearchSnippet');
            try {
                const result = await searchTier2Memory({
                    dbPath,
                    query: { v: 1, query: 'quantum_needle', scope: { type: 'global' }, mode: 'deep', maxResults: 10 },
                    previewChars: 120,
                    candidateLimit: 120,
                });
                expect(result.ok).toBe(true);
                if (!result.ok) return;
                expect(result.hits).toHaveLength(10);
                // Previously built snippets for all 120 candidate chunks before slicing to 10.
                expect(snippetSpy.mock.calls.length).toBeLessThanOrEqual(10);
            } finally {
                snippetSpy.mockRestore();
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('skips SHA-256 pageKey hashing on single-page searches without cursors', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-daemon-w26m-pagekey-'));
        try {
            const dbPath = join(dir, 'deep.sqlite');
            const db = openDeepIndexDb({ dbPath });
            db.init();
            db.insertChunk({
                sessionId: 's-1',
                seqFrom: 1,
                seqTo: 1,
                createdAtFromMs: 100,
                createdAtToMs: 100,
                text: 'single page unique_token match',
            });
            db.close();

            const stringifySpy = vi.spyOn(JSON, 'stringify');
            try {
                const result = await searchTier2Memory({
                    dbPath,
                    query: {
                        v: 1,
                        query: 'unique_token',
                        scope: { type: 'global' },
                        mode: 'deep',
                        maxResults: 20,
                        eligibleSessionIds: Array.from({ length: 500 }, (_, i) => `s-${i}`),
                    },
                    previewChars: 120,
                    candidateLimit: 20,
                });
                expect(result.ok).toBe(true);
                if (!result.ok) return;
                expect(result.hits).toHaveLength(1);
                expect(result.hasMore).toBe(false);
                expect(result.nextCursor).toBeUndefined();
                // Single-page search with no incoming cursor and no nextCursor needs 0 pageKey JSON serializations.
                expect(stringifySpy).toHaveBeenCalledTimes(0);
            } finally {
                stringifySpy.mockRestore();
            }
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('precomputes query embedding norm once in rerankHitsWithEmbeddings instead of per candidate hit', () => {
        const dims = 384;
        const queryEmbedding = new Float32Array(dims);
        for (let i = 0; i < dims; i += 1) queryEmbedding[i] = (i % 11) * 0.1 + 0.05;
        const hits = Array.from({ length: 200 }, (_, index) => {
            const emb = new Float32Array(dims);
            for (let i = 0; i < dims; i += 1) emb[i] = ((i + index) % 7) * 0.1 + 0.01;
            return { id: `hit-${index}`, baseScore: 0.5, embedding: emb };
        });

        const sqrtSpy = vi.spyOn(Math, 'sqrt');
        try {
            const reranked = rerankHitsWithEmbeddings({
                hits,
                queryEmbedding,
                weights: { wFts: 0.7, wEmb: 0.3 },
            });
            expect(reranked).toHaveLength(200);
            expect(reranked[0]!.cosineSimilarity).not.toBeNull();
            // Previously called Math.sqrt twice per hit (400 calls). Precomputing query norm uses <= 201 calls.
            expect(sqrtSpy.mock.calls.length).toBeLessThanOrEqual(201);
        } finally {
            sqrtSpy.mockRestore();
        }
    });
});
