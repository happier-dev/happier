import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { MemorySearchResultV1Schema } from '@happier-dev/protocol/memory/memorySearch';
import { MemoryEmbeddingsBlendSchema } from '@happier-dev/protocol/memory/memorySettings';

import { openDeepIndexDb } from './deepIndex/deepIndexDb';
import { searchTier2Memory } from './searchMemory';

describe('searchTier2Memory (embeddings rerank)', () => {
  it('does not substitute transcript hits when only documents are requested and their scope is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-memory-search-corpora-'));
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      db.insertChunk({ sessionId: 's1', seqFrom: 1, seqTo: 1,
        createdAtFromMs: 1, createdAtToMs: 1, text: 'openclaw' });
      db.close();
      const result = await searchTier2Memory({
        dbPath,
        query: { v: 1, query: 'openclaw', scope: { type: 'global' }, mode: 'deep', corpora: ['documents'] },
        previewChars: 200,
      });
      expect(result).toMatchObject({ ok: true, hits: [], documents: { state: 'unavailable' } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('embeds once across rejected candidate windows, with a text-only fallback on provider failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-memory-embedding-windows-'));
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      for (const seq of [1, 2, 3, 4]) {
        db.insertChunk({ sessionId: 'session', seqFrom: seq, seqTo: seq,
          createdAtFromMs: seq, createdAtToMs: seq, text: 'quartz discussion' });
        db.upsertEmbedding({ sessionId: 'session', seqFrom: seq, seqTo: seq,
          provider: 'local_transformers', modelId: 'model', updatedAtMs: seq,
          embedding: new Float32Array(seq > 2 ? [-1, 0] : [1, 0]) });
      }
      db.close();

      const query = { v: 1 as const, query: 'quartz', scope: { type: 'global' as const }, mode: 'deep' as const,
        maxResults: 1, minScore: 0.9 };
      let requests = 0;
      const params = {
        dbPath, query, previewChars: 200,
        embeddings: { enabled: true as const, mode: 'custom' as const, presetId: null,
          providerKind: 'local_transformers' as const, modelId: 'model', providerConfig: null,
          blend: { ftsWeight: 0, embeddingWeight: 1 } },
        embedQuery: async () => {
          requests++;
          return { providerKind: 'local_transformers' as const, modelId: 'model', vector: new Float32Array([1, 0]) };
        },
      };
      const first = await searchTier2Memory(params);
      expect(first).toMatchObject({ ok: true, hits: [{ seqFrom: 2 }], hasMore: true });
      expect.soft(requests).toBe(1);
      if (!first.ok || !first.nextCursor) throw new Error('Expected a continuation after the third window');
      const next = await searchTier2Memory({ ...params, query: { ...query, cursor: first.nextCursor } });
      expect(next).toMatchObject({ ok: true, hits: [{ seqFrom: 1 }], hasMore: false });
      expect.soft(requests).toBe(2);

      requests = 0;
      const failed = await searchTier2Memory({ ...params, embedQuery: async () => {
        requests++;
        throw new Error('Embeddings provider unavailable');
      } });
      expect(failed).toMatchObject({ ok: true, hits: [], hasMore: false });
      expect.soft(requests).toBe(1);

      requests = 0;
      const empty = await searchTier2Memory({ ...params, query: { ...query, query: 'unmatched' } });
      expect(empty).toMatchObject({ ok: true, hits: [], hasMore: false });
      expect(requests).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('limits text-only results after selecting the larger candidate pool', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-memory-search-limit-'));
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      db.init();
      for (const seq of [1, 2, 3]) {
        db.insertChunk({
          sessionId: 's1',
          seqFrom: seq,
          seqTo: seq,
          createdAtFromMs: seq,
          createdAtToMs: seq,
          text: 'openclaw',
        });
      }
      db.close();

      const result = await searchTier2Memory({
        dbPath,
        query: { v: 1, query: 'openclaw', scope: { type: 'global' }, mode: 'deep', maxResults: 1 },
        previewChars: 200,
        candidateLimit: 3,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.hits.map((hit) => hit.type === undefined ? hit.seqFrom : null)).toEqual([3]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reranks deep hits using the loaded model identity, even with older vectors retained', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-memory-search-emb-'));
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      db.init();
      db.insertChunk({
        sessionId: 's1',
        seqFrom: 0,
        seqTo: 1,
        createdAtFromMs: 1,
        createdAtToMs: 10,
        text: 'Older detailed discussion mentions openclaw among several other conversation topics and background notes.',
      });
      db.insertChunk({
        sessionId: 's1',
        seqFrom: 2,
        seqTo: 3,
        createdAtFromMs: 2,
        createdAtToMs: 20,
        text: 'Newer chunk also mentions openclaw.',
      });

      db.upsertEmbedding({
        sessionId: 's1',
        seqFrom: 0,
        seqTo: 1,
        provider: 'local_transformers',
        modelId: 'pinned-m1',
        embedding: new Float32Array([1, 0]),
        updatedAtMs: 1,
      });
      db.upsertEmbedding({
        sessionId: 's1',
        seqFrom: 2,
        seqTo: 3,
        provider: 'local_transformers',
        modelId: 'pinned-m1',
        embedding: new Float32Array([0, 1]),
        updatedAtMs: 1,
      });
      db.upsertEmbedding({
        sessionId: 's1',
        seqFrom: 2,
        seqTo: 3,
        provider: 'local_transformers',
        modelId: 'm1',
        embedding: new Float32Array([1, 0]),
        updatedAtMs: 1,
      });
      db.close();

      const baseline = await searchTier2Memory({
        dbPath,
        query: { v: 1, query: 'openclaw', scope: { type: 'global' }, mode: 'deep', maxResults: 1 },
        previewChars: 200,
        candidateLimit: 10,
      });
      const result = await searchTier2Memory({
        dbPath,
        query: { v: 1, query: 'openclaw', scope: { type: 'global' }, mode: 'deep', maxResults: 1 },
        previewChars: 200,
        embeddings: {
          enabled: true,
          mode: 'custom',
          presetId: null,
          providerKind: 'local_transformers',
          modelId: 'm1',
          blend: { ftsWeight: 0.1, embeddingWeight: 0.9 },
          providerConfig: null,
        },
        embedQuery: async () => ({ providerKind: 'local_transformers', modelId: 'pinned-m1', vector: new Float32Array([1, 0]) }),
        candidateLimit: 10,
      });

      expect(baseline.ok).toBe(true);
      if (baseline.ok) expect(baseline.hits[0]?.type === undefined ? baseline.hits[0].seqFrom : null).toBe(2);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]?.type === undefined ? result.hits[0].seqFrom : null).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns schema-valid ranked hits for high and zero embedding blend weights', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-memory-search-blend-'));
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      try {
        db.init();
        for (const seq of [1, 2, 3]) {
          db.insertChunk({
            sessionId: 's1', seqFrom: seq, seqTo: seq,
            createdAtFromMs: seq, createdAtToMs: seq, text: 'quartz',
          });
        }
        for (const [seq, embedding] of [[1, [1, 0]], [2, [0.8, 0.6]]] as const) {
          db.upsertEmbedding({
            sessionId: 's1', seqFrom: seq, seqTo: seq,
            provider: 'local_transformers', modelId: 'm1',
            embedding: new Float32Array(embedding), updatedAtMs: 1,
          });
        }
      } finally {
        db.close();
      }

      const params = {
        dbPath,
        query: { v: 1, query: 'quartz', scope: { type: 'global' }, mode: 'deep' },
        previewChars: 200,
      } as const;
      const baseline = MemorySearchResultV1Schema.parse(await searchTier2Memory(params));
      if (!baseline.ok) throw new Error(baseline.error);
      expect(baseline.hits).toHaveLength(3);
      const textOnly = baseline.hits.find((hit) => hit.type === undefined && hit.seqFrom === 3);
      expect(textOnly).toBeDefined();

      const search = async (ftsWeight: number, embeddingWeight: number) => {
        const result = MemorySearchResultV1Schema.parse(await searchTier2Memory({
          ...params,
          embeddings: {
            enabled: true, mode: 'custom', presetId: null, providerKind: 'local_transformers', modelId: 'm1',
            blend: MemoryEmbeddingsBlendSchema.parse({ ftsWeight, embeddingWeight }),
            providerConfig: null,
          },
          embedQuery: async () => ({ providerKind: 'local_transformers', modelId: 'm1', vector: new Float32Array([1, 0]) }),
        }));
        if (!result.ok) throw new Error(result.error);
        return result.hits;
      };

      const hits = await search(0.7, 2);
      expect(hits.map((hit) => hit.type === undefined ? hit.seqFrom : null)).toEqual([1, 2, 3]);
      expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
      expect(hits[2]).toEqual(textOnly);

      const zero = await search(0, 0);
      expect(zero.map((hit) => hit.type === undefined ? hit.seqFrom : null)).toEqual([3, 2, 1]);
      expect(zero[0]).toEqual(textOnly);
      expect(zero.slice(1).map((hit) => hit.score)).toEqual([0, 0]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falls back to text-only ranking when query embedding generation fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-memory-search-emb-'));
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      db.init();
      db.insertChunk({
        sessionId: 's1',
        seqFrom: 0,
        seqTo: 1,
        createdAtFromMs: 1,
        createdAtToMs: 10,
        text: 'Older chunk mentions openclaw.',
      });
      db.insertChunk({
        sessionId: 's1',
        seqFrom: 2,
        seqTo: 3,
        createdAtFromMs: 2,
        createdAtToMs: 20,
        text: 'Newer chunk also mentions openclaw.',
      });
      db.close();

      const baseline = await searchTier2Memory({
        dbPath,
        query: { v: 1, query: 'openclaw', scope: { type: 'global' }, mode: 'deep', maxResults: 2 },
        previewChars: 200,
        candidateLimit: 10,
      });
      const result = await searchTier2Memory({
        dbPath,
        query: { v: 1, query: 'openclaw', scope: { type: 'global' }, mode: 'deep', maxResults: 2 },
        previewChars: 200,
        embeddings: {
          enabled: true,
          mode: 'custom',
          presetId: null,
          providerKind: 'local_transformers',
          modelId: 'm1',
          blend: { ftsWeight: 0.1, embeddingWeight: 0.9 },
          providerConfig: null,
        },
        embedQuery: async () => {
          throw new Error('remote embeddings unavailable');
        },
        candidateLimit: 10,
      });

      expect(baseline.ok).toBe(true);
      expect(result.ok).toBe(true);
      if (!baseline.ok || !result.ok) return;
      expect(result.hits).toHaveLength(2);
      expect(result.hits.map((hit) => hit.type === undefined ? hit.seqFrom : null)).toEqual(
        baseline.hits.map((hit) => hit.type === undefined ? hit.seqFrom : null),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
