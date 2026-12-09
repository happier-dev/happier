import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';

const sqliteStats = vi.hoisted(() => ({
  getCalls: 0,
  allCalls: 0,
  bubbleReads: 0,
  composerCountGets: 0,
  cliBlobReads: 0,
  reset() {
    this.getCalls = 0;
    this.allCalls = 0;
    this.bubbleReads = 0;
    this.composerCountGets = 0;
    this.cliBlobReads = 0;
  },
}));

vi.mock('@happier-dev/plugin-sdk/fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return {
    ...actual,
    openSqliteDatabaseSync: (path: string, options?: { readOnly?: boolean }) => {
      const db = actual.openSqliteDatabaseSync(path, options);
      if (!options?.readOnly) return db;
      return {
        exec: (sql: string) => db.exec(sql),
        close: () => db.close(),
        prepare: (sql: string) => {
          const statement = db.prepare(sql);
          return {
            ...statement,
            all: (...params: unknown[]) => {
              sqliteStats.allCalls += 1;
              return statement.all(...params);
            },
            iterate: (...params: unknown[]) => statement.iterate(...params),
            run: (...params: unknown[]) => statement.run(...params),
            get: (...params: unknown[]) => {
              sqliteStats.getCalls += 1;
              const first = params[0];
              if (typeof first === 'string' && first.startsWith('bubbleId:')) {
                sqliteStats.bubbleReads += 1;
              } else if (typeof first === 'string' && first.startsWith('composerData:') && sql.includes('json_array_length')) {
                sqliteStats.composerCountGets += 1;
              } else if (sql.includes('FROM blobs WHERE id =')) {
                sqliteStats.cliBlobReads += 1;
              }
              return statement.get(...params);
            },
          };
        },
      };
    },
  };
});

import { cursorExternalSessionsContribution as contribution } from './contribution.js';
import { writeCursorAppStore } from './__fixtures__/appStore.test-support.js';
import { writeCursorCliStore } from './__fixtures__/cliStore.test-support.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function unwrap<T>(result: AgentExternalSessionsResult<T>): T {
  if (!result.ok) throw new Error(`${result.code}:${result.message ?? ''}`);
  return result.value;
}

describe('Cursor SQLite stores W30-K cost contracts', () => {
  it('pages byte-budgeted Cursor app transcripts in a single boundary-outward pass instead of halving re-queries', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'happier-cursor-app-w30k-'));
    roots.push(dataDir);

    const payload = 'x'.repeat(2_000);
    const bubbles = Array.from({ length: 160 }, (_, idx) => ({
      id: `b-${String(idx).padStart(4, '0')}`,
      type: idx % 2 === 0 ? 1 : 2,
      text: `msg-${idx} ${payload}`,
      createdAt: new Date(Date.UTC(2026, 10, 1, 10, 0, idx)).toISOString(),
    }));
    await writeCursorAppStore(dataDir, {
      conversations: [{ id: 'c-large', name: 'Large conversation', bubbles }],
    });

    sqliteStats.reset();
    const olderPage = unwrap(await contribution.pageTranscript({
      source: { kind: 'cursorApp', dataDir },
      remoteSessionId: 'c-large',
      direction: 'older',
      maxItems: 160,
      maxSerializedBytes: 12_000,
      signal: new AbortController().signal,
    }));

    expect(olderPage.items.length).toBeGreaterThanOrEqual(3);
    expect(olderPage.items.length).toBeLessThanOrEqual(6);
    expect(olderPage.hasMore).toBe(true);
    expect(olderPage.items.at(-1)?.id).toBe('cursor:app:b-0159');
    // Single-pass walk reads only the returned bubbles plus at most 1 overflow lookahead bubble.
    // Old halving loop read 160 + 80 + 40 + 20 + 10 + 5 = 315 bubbles.
    expect(sqliteStats.bubbleReads).toBeLessThanOrEqual(olderPage.items.length + 2);

    // Newer direction must also stay single-pass and preserve exact chronological order.
    sqliteStats.reset();
    const newerPage = unwrap(await contribution.pageTranscript({
      source: { kind: 'cursorApp', dataDir },
      remoteSessionId: 'c-large',
      direction: 'newer',
      maxItems: 160,
      maxSerializedBytes: 12_000,
      signal: new AbortController().signal,
    }));
    expect(newerPage.items.length).toBeGreaterThanOrEqual(3);
    expect(newerPage.items[0]?.id).toBe('cursor:app:b-0000');
    expect(newerPage.hasMore).toBe(true);
    expect(sqliteStats.bubbleReads).toBeLessThanOrEqual(newerPage.items.length + 2);
  });

  it('batches Cursor app candidate message-count lookups instead of N+1 per-row SQLite queries', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'happier-cursor-app-list-w30k-'));
    roots.push(dataDir);

    const conversations = Array.from({ length: 80 }, (_, idx) => ({
      id: `conv-${String(idx).padStart(3, '0')}`,
      name: `Conversation ${idx}`,
      createdAt: 1_000 + idx,
      recency: 10_000 + idx,
      bubbles: idx % 5 === 0 ? [] : [{ id: `b-${idx}`, type: 1, text: `hello ${idx}` }],
    }));
    await writeCursorAppStore(dataDir, { conversations });

    const listReq: AgentExternalSessionsListCandidatesRequest = {
      source: { kind: 'cursorApp', dataDir },
      maxItems: 80,
      maxSerializedBytes: 1024 * 1024,
      signal: new AbortController().signal,
      exec: { run: async () => { throw new Error('no exec'); } } as AgentExternalSessionsListCandidatesRequest['exec'],
      managedEndpointRead: async () => { throw new Error('no api'); },
      ripgrep: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) },
    };

    sqliteStats.reset();
    const listed = unwrap(await contribution.listCandidates(listReq));
    // 80 conversations with 16 empty -> 64 non-empty candidates.
    expect(listed.candidates).toHaveLength(64);
    expect(listed.nextCursor).toBeNull();
    // Batched IN (...) queries eliminate N+1 per-row composerData count queries.
    expect(sqliteStats.composerCountGets).toBe(0);
    expect(sqliteStats.allCalls).toBeLessThanOrEqual(6);
  });

  it('pages byte-budgeted Cursor CLI store transcripts without decoding the full maxItems slice upfront', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cursor-cli-w30k-'));
    roots.push(homeDir);

    const sessionId = 'cli-large-session';
    const payload = 'y'.repeat(2_200);
    const messages = Array.from({ length: 160 }, (_, idx) => ({
      id: `m-${idx}`,
      role: idx % 2 === 0 ? 'user' : 'assistant',
      content: `cli-msg-${idx} ${payload}`,
    }));
    await writeCursorCliStore(join(homeDir, 'acp-sessions', sessionId), {
      id: sessionId,
      name: 'CLI large session',
      messages,
    });

    sqliteStats.reset();
    const page = unwrap(await contribution.pageTranscript({
      source: { kind: 'cursorHome', homeDir },
      remoteSessionId: sessionId,
      direction: 'older',
      maxItems: 160,
      maxSerializedBytes: 12_000,
      signal: new AbortController().signal,
    }));

    expect(page.items.length).toBeGreaterThanOrEqual(2);
    expect(page.items.length).toBeLessThanOrEqual(6);
    expect(page.hasMore).toBe(true);
    // 1 root blob read + returned messages + at most 1 overflow lookahead blob read.
    // Old halving loop read 1 + 160 = 161 blobs before checking byte budget.
    expect(sqliteStats.cliBlobReads).toBeLessThanOrEqual(page.items.length + 3);
  });
});
