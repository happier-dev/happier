import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsListCandidatesRequest, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';

const probe = vi.hoisted(() => ({
  fileOpens: 0,
  fileBytesRead: 0,
  streamCalls: 0,
  streamBytesRead: 0,
  dirReads: [] as string[],
  sqliteBlobQueries: 0,
  sqliteHeaderRows: 0,
  reset() {
    this.fileOpens = 0;
    this.fileBytesRead = 0;
    this.streamCalls = 0;
    this.streamBytesRead = 0;
    this.dirReads.length = 0;
    this.sqliteBlobQueries = 0;
    this.sqliteHeaderRows = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: (async (path: Parameters<typeof actual.readdir>[0], ...rest: unknown[]) => {
      probe.dirReads.push(String(path));
      return await (actual.readdir as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    }) as typeof actual.readdir,
    open: async (...args: Parameters<typeof actual.open>) => {
      const target = String(args[0]);
      const handle = await actual.open(...args);
      if (!target.endsWith('.jsonl')) return handle;
      probe.fileOpens += 1;
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof origRead>) => {
        const res = await origRead(...readArgs);
        probe.fileBytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    },
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      probe.streamCalls += 1;
      const stream = actual.createReadStream(...args);
      stream.on('data', (chunk: Buffer | string) => {
        probe.streamBytesRead += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
      });
      return stream;
    },
  };
});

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
          const stmt = db.prepare(sql);
          return {
            ...stmt,
            iterate: (...params: unknown[]) => stmt.iterate(...params),
            run: (...params: unknown[]) => stmt.run(...params),
            all: (...params: unknown[]) => {
              const rows = stmt.all(...params);
              if (sql.includes('FROM composerHeaders')) probe.sqliteHeaderRows += rows.length;
              return rows;
            },
            get: (...params: unknown[]) => {
              if (sql.includes('FROM blobs')) probe.sqliteBlobQueries += 1;
              return stmt.get(...params);
            },
          };
        },
      };
    },
  };
});

import { cursorExternalSessionsContribution as contribution } from './contribution.js';
import { cursorFixtureRow } from './__fixtures__/native.test-support.js';
import { writeCursorCliStore } from './__fixtures__/cliStore.test-support.js';
import { cursorAppSampleBubbles, writeCursorAppStore } from './__fixtures__/appStore.test-support.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function value<T>(result: AgentExternalSessionsResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.code);
  return result.value;
}

describe('Cursor external sessions performance contracts', () => {
  it('uses bounded witness reads and skips directory walks on cursor-backed native transcript reads', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cursor-perf-native-'));
    roots.push(homeDir);
    for (let p = 0; p < 10; p += 1) {
      await mkdir(join(homeDir, 'projects', `proj-${p}`, 'agent-transcripts'), { recursive: true });
    }
    const id = 'cursor-perf-2mb';
    const transcriptPath = join(homeDir, 'projects', 'proj-5', 'agent-transcripts', `${id}.jsonl`);
    const pad = 'c'.repeat(950);
    const content = Array.from({ length: 2_000 }, (_, i) => cursorFixtureRow(i % 2 === 0 ? 'user' : 'assistant', `row-${i} ${pad}`)).join('');
    expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(1_800_000);
    await writeFile(transcriptPath, content, 'utf8');

    const baseRequest = {
      source: { kind: 'cursorHome' as const, homeDir },
      signal: new AbortController().signal,
      remoteSessionId: id,
      maxItems: 10,
      maxSerializedBytes: 1024 * 1024,
    };

    // 1. Initial pageTranscript
    probe.reset();
    const t0 = performance.now();
    const first = value(await contribution.pageTranscript({ ...baseRequest, direction: 'older' }));
    const pageMs = performance.now() - t0;
    const pageMetrics = {
      opens: probe.fileOpens,
      bytesRead: probe.fileBytesRead + probe.streamBytesRead,
      streamCalls: probe.streamCalls,
      dirReads: probe.dirReads.length,
      ms: Math.round(pageMs * 100) / 100,
    };
    console.log('[PERF][cursor][native-pageTranscript-2MB]', JSON.stringify(pageMetrics));
    expect(first.items).toHaveLength(10);
    expect(first.tailCursor).toEqual(expect.any(String));

    // 2. Older page with cursor
    probe.reset();
    const t1 = performance.now();
    const older = value(await contribution.pageTranscript({ ...baseRequest, direction: 'older', cursor: first.nextCursor! }));
    const olderMs = performance.now() - t1;
    const olderMetrics = {
      opens: probe.fileOpens,
      bytesRead: probe.fileBytesRead + probe.streamBytesRead,
      streamCalls: probe.streamCalls,
      dirReads: probe.dirReads.length,
      ms: Math.round(olderMs * 100) / 100,
    };
    console.log('[PERF][cursor][native-pageOlder-2MB]', JSON.stringify(olderMetrics));
    expect(older.items).toHaveLength(10);

    // 3. Live append readAfterTranscript
    await appendFile(transcriptPath, cursorFixtureRow('user', 'appended live cursor row'), 'utf8');
    probe.reset();
    const t2 = performance.now();
    const after = value(await contribution.readAfterTranscript({ ...baseRequest, cursor: first.tailCursor! }));
    const appendMs = performance.now() - t2;
    const appendMetrics = {
      opens: probe.fileOpens,
      bytesRead: probe.fileBytesRead + probe.streamBytesRead,
      streamCalls: probe.streamCalls,
      dirReads: probe.dirReads.length,
      ms: Math.round(appendMs * 100) / 100,
    };
    console.log('[PERF][cursor][native-readAfter-append-2MB]', JSON.stringify(appendMetrics));
    expect(after.outcome).toBe('advanced');

    // Cost contracts: <= 128KB total instead of 4MB+, 0 createReadStream, 0 dirReads on cursor calls!
    expect(pageMetrics.streamCalls).toBe(0);
    expect(pageMetrics.bytesRead).toBeLessThanOrEqual(128 * 1024);
    expect(olderMetrics.dirReads).toBe(0);
    expect(olderMetrics.bytesRead).toBeLessThanOrEqual(128 * 1024);
    expect(appendMetrics.dirReads).toBe(0);
    expect(appendMetrics.streamCalls).toBe(0);
    expect(appendMetrics.bytesRead).toBeLessThanOrEqual(128 * 1024);
  });

  it('queries only the requested message slice in Cursor CLI store.db and skips directory walks on cursor calls', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cursor-perf-cli-'));
    roots.push(homeDir);
    const messages = Array.from({ length: 500 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `cli-message-${i}`,
    }));
    const store = await writeCursorCliStore(join(homeDir, 'acp-sessions', 'cli-500'), {
      id: 'cli-500',
      keepOpen: true,
      messages,
    });
    try {
      const request = {
        source: { kind: 'cursorHome' as const, homeDir },
        signal: new AbortController().signal,
        remoteSessionId: 'cli-500',
        maxItems: 5,
        maxSerializedBytes: 1024 * 1024,
      };

      probe.reset();
      const t0 = performance.now();
      const first = value(await contribution.pageTranscript({ ...request, direction: 'older' }));
      const pageMs = performance.now() - t0;
      const pageMetrics = { blobQueries: probe.sqliteBlobQueries, dirReads: probe.dirReads.length, ms: Math.round(pageMs * 100) / 100 };
      console.log('[PERF][cursor][cliStore-page-500msgs]', JSON.stringify(pageMetrics));
      expect(first.items).toHaveLength(5);

      store.setMessages([...messages, { role: 'user', content: 'live cli append' }]);
      probe.reset();
      const t1 = performance.now();
      const after = value(await contribution.readAfterTranscript({ ...request, cursor: first.tailCursor! }));
      const appendMs = performance.now() - t1;
      const appendMetrics = { blobQueries: probe.sqliteBlobQueries, dirReads: probe.dirReads.length, ms: Math.round(appendMs * 100) / 100 };
      console.log('[PERF][cursor][cliStore-append-500msgs]', JSON.stringify(appendMetrics));
      expect(after.outcome).toBe('advanced');
      expect(after.outcome === 'advanced' ? after.items.length : 0).toBe(1);

      // Cost contracts: root + 5 blobs = 6 (not 501!), append = root + 1 blob = 2 (not 501!), 0 dirReads!
      expect(pageMetrics.blobQueries).toBeLessThanOrEqual(10);
      expect(appendMetrics.blobQueries).toBeLessThanOrEqual(5);
      expect(appendMetrics.dirReads).toBe(0);
    } finally {
      store.db.close();
    }
  });

  it('streams Cursor native content search over one FileHandle instead of opening per line', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cursor-perf-search-'));
    roots.push(homeDir);
    const id = 'cursor-search-500';
    const transcriptDir = join(homeDir, 'projects', 'proj-a', 'agent-transcripts');
    await mkdir(transcriptDir, { recursive: true });
    const transcriptPath = join(transcriptDir, `${id}.jsonl`);
    const lines = Array.from({ length: 500 }, (_, i) =>
      cursorFixtureRow(i % 2 === 0 ? 'user' : 'assistant', i === 499 ? 'rare-content-search-needle' : `ordinary line ${i} ${'a'.repeat(160)}`),
    ).join('');
    await writeFile(transcriptPath, lines, 'utf8');

    const request: AgentExternalSessionsListCandidatesRequest = {
      source: { kind: 'cursorHome', homeDir },
      signal: new AbortController().signal,
      maxItems: 10,
      maxSerializedBytes: 1024 * 1024,
      searchTarget: 'content',
      searchTerm: 'rare-content-search-needle',
      exec: { run: async () => { throw new Error('No process read'); } } as AgentExternalSessionsListCandidatesRequest['exec'],
      managedEndpointRead: async () => { throw new Error('No API read'); },
      ripgrep: { run: async () => ({ exitCode: 0, stdout: `${transcriptPath}\0`, stderr: '' }) },
    };

    probe.reset();
    const t0 = performance.now();
    const listed = value(await contribution.listCandidates(request));
    const searchMs = performance.now() - t0;
    const searchMetrics = {
      opens: probe.fileOpens,
      bytesRead: probe.fileBytesRead + probe.streamBytesRead,
      ms: Math.round(searchMs * 100) / 100,
    };
    console.log('[PERF][cursor][contentSearch-500lines]', JSON.stringify(searchMetrics));
    expect(listed.candidates).toHaveLength(1);
    expect(listed.candidates[0]?.match?.messageIndex).toBe(499);

    // Cost contracts: <= 5 opens (down from 500!), <= 256KB read (down from ~25 MB!)
    expect(searchMetrics.opens).toBeLessThanOrEqual(5);
    expect(searchMetrics.bytesRead).toBeLessThanOrEqual(256 * 1024);
  });

  it('batches composerHeaders query with LIMIT in Cursor app state.vscdb', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'happier-cursor-perf-app-'));
    roots.push(dataDir);
    const bubbles = cursorAppSampleBubbles();
    await writeCursorAppStore(dataDir, {
      conversations: Array.from({ length: 500 }, (_, i) => ({
        id: `c-${String(i).padStart(4, '0')}`,
        name: `Conversation ${i}`,
        createdAt: 1000 + i,
        recency: 5000 + i,
        bubbles,
      })),
    });

    const request: AgentExternalSessionsListCandidatesRequest = {
      source: { kind: 'cursorApp', dataDir },
      signal: new AbortController().signal,
      maxItems: 10,
      maxSerializedBytes: 1024 * 1024,
      exec: { run: async () => { throw new Error('No process read'); } } as AgentExternalSessionsListCandidatesRequest['exec'],
      managedEndpointRead: async () => { throw new Error('No API read'); },
      ripgrep: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) },
    };

    probe.reset();
    const t0 = performance.now();
    const listed = value(await contribution.listCandidates(request));
    const appMs = performance.now() - t0;
    const appMetrics = { headerRows: probe.sqliteHeaderRows, ms: Math.round(appMs * 100) / 100 };
    console.log('[PERF][cursor][appStore-listCandidates-500convos]', JSON.stringify(appMetrics));
    expect(listed.candidates).toHaveLength(10);
    expect(listed.nextCursor).toEqual(expect.any(String));

    // Cost contract: <= 100 rows fetched (LIMIT 64), down from 500!
    expect(appMetrics.headerRows).toBeLessThanOrEqual(100);
  });
});
