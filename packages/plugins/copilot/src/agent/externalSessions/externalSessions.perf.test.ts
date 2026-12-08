import { createHash } from 'node:crypto';
import * as nodeCrypto from 'node:crypto';
import * as nodeFs from 'node:fs';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as nodeFsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

import { createCopilotExternalSessionsContribution } from './contribution.js';

const counters = {
  opens: 0,
  bytesRead: 0,
  readStreams: 0,
  hashes: 0,
  readdirs: 0,
  opendirs: 0,
  realpaths: 0,
  stats: 0,
};

function resetCounters() {
  counters.opens = 0;
  counters.bytesRead = 0;
  counters.readStreams = 0;
  counters.hashes = 0;
  counters.readdirs = 0;
  counters.opendirs = 0;
  counters.realpaths = 0;
  counters.stats = 0;
}

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      counters.opens += 1;
      const handle = await actual.open(...args);
      const origRead = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
        const res = await (origRead as (...a: unknown[]) => Promise<{ bytesRead: number; buffer: unknown }>)(...readArgs);
        counters.bytesRead += res.bytesRead;
        return res;
      }) as typeof handle.read;
      return handle;
    }),
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      counters.readdirs += 1;
      return actual.readdir(...args);
    }),
    opendir: vi.fn(async (...args: Parameters<typeof actual.opendir>) => {
      counters.opendirs += 1;
      return actual.opendir(...args);
    }),
    realpath: vi.fn(async (...args: Parameters<typeof actual.realpath>) => {
      counters.realpaths += 1;
      return actual.realpath(...args);
    }),
    stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
      counters.stats += 1;
      return actual.stat(...args);
    }),
  };
});

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createReadStream: vi.fn((...args: Parameters<typeof actual.createReadStream>) => {
      counters.readStreams += 1;
      const stream = actual.createReadStream(...args);
      stream.on('data', (chunk: Buffer | string) => {
        counters.bytesRead += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      });
      return stream;
    }),
  };
});

vi.mock('node:crypto', async importOriginal => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    createHash: vi.fn((...args: Parameters<typeof actual.createHash>) => {
      counters.hashes += 1;
      return actual.createHash(...args);
    }),
  };
});

const roots: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function makeInvocation(homeDir: string): AgentExternalSessionsInvocation & { source: { kind: string; homeDir: string }; maxItems: number } {
  return {
    source: { kind: 'copilotHome', homeDir },
    signal: new AbortController().signal,
    maxItems: 100,
    maxSerializedBytes: 1024 * 1024,
    exec: {} as never,
    managedEndpointRead: async () => { throw new Error('unused'); },
    ripgrep: { run: async ({ paths }: { paths: readonly string[] }) => ({ exitCode: 0, stdout: paths.join('\0') + '\0', stderr: '' }) },
  };
}

function headerLine(sessionId: string, cwd = '/workspace/project') {
  return JSON.stringify({
    type: 'session.start',
    id: 'start-1',
    timestamp: '2026-10-20T10:00:00Z',
    data: { version: 1, sessionId, context: { cwd } },
  }) + '\n';
}

function msgLine(index: number, padLen = 300) {
  return JSON.stringify({
    type: index % 2 === 0 ? 'user.message' : 'assistant.message',
    id: `msg-${index}`,
    timestamp: `2026-10-20T10:00:${String(index % 60).padStart(2, '0')}Z`,
    data: { content: `message ${index} ${'a'.repeat(padLen)}` },
  }) + '\n';
}

describe('Copilot external sessions performance cost contracts', () => {
  it('bounds I/O, FD opens, and witness hashing on multi-MB open, idle poll, and live append', async () => {
    void createHash;
    void nodeCrypto;
    void nodeFs;
    void nodeFsPromises;
    const dir = await mkdtemp(join(tmpdir(), 'happier-copilot-perf-'));
    roots.push(dir);
    const homeDir = join(dir, '.copilot');
    const sessionId = 'large-session';
    const sessionDir = join(homeDir, 'session-state', sessionId);
    await mkdir(sessionDir, { recursive: true });
    const file = join(sessionDir, 'events.jsonl');

    const lines = [headerLine(sessionId)];
    for (let i = 0; i < 8_000; i++) lines.push(msgLine(i, 360));
    const fullContent = lines.join('');
    await writeFile(file, fullContent);
    const fileSize = Buffer.byteLength(fullContent);
    expect(fileSize).toBeGreaterThan(3_000_000);

    const reader: AgentExternalSessionsContribution = createCopilotExternalSessionsContribution();
    const baseReq = makeInvocation(homeDir);

    // 1. Initial open (older page of 20 items)
    resetCounters();
    const tOpen = performance.now();
    const openPage = await reader.pageTranscript({ ...baseReq, remoteSessionId: sessionId, direction: 'older', maxItems: 20 });
    const openMs = performance.now() - tOpen;
    const openMetrics = { ...counters, wallMs: Number(openMs.toFixed(2)) };
    console.log('[perf:copilot:open]', JSON.stringify({ fileSize, ...openMetrics }));

    expect(openPage.ok).toBe(true);
    if (!openPage.ok || !openPage.value.tailCursor) throw new Error('expected ok page');
    expect(openPage.value.items).toHaveLength(20);
    expect(openPage.value.items.at(-1)?.id).toBe('msg-7999');

    // 2. Idle readAfterTranscript
    resetCounters();
    const tIdle = performance.now();
    const idle = await reader.readAfterTranscript({ ...baseReq, remoteSessionId: sessionId, cursor: openPage.value.tailCursor, maxItems: 20 });
    const idleMs = performance.now() - tIdle;
    const idleMetrics = { ...counters, wallMs: Number(idleMs.toFixed(2)) };
    console.log('[perf:copilot:idle]', JSON.stringify(idleMetrics));
    expect(idle).toMatchObject({ ok: true, value: { outcome: 'already_current' } });

    // 3. Active append readAfterTranscript (append 1 line)
    await appendFile(file, msgLine(8000, 100));
    resetCounters();
    const tAppend = performance.now();
    const appended = await reader.readAfterTranscript({ ...baseReq, remoteSessionId: sessionId, cursor: openPage.value.tailCursor, maxItems: 20 });
    const appendMs = performance.now() - tAppend;
    const appendMetrics = { ...counters, wallMs: Number(appendMs.toFixed(2)) };
    console.log('[perf:copilot:append]', JSON.stringify(appendMetrics));

    expect(appended).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'msg-8000' }], hasMore: false } });

    // Cost contracts:
    // Open must NOT stream/hash the entire >3MB file or open/close per chunk.
    expect(openMetrics.readStreams).toBe(0);
    expect(openMetrics.bytesRead).toBeLessThan(350_000);
    expect(openMetrics.opens).toBeLessThanOrEqual(3);

    // Idle must read 0 bytes and open 0 FDs.
    expect(idleMetrics.opens).toBe(0);
    expect(idleMetrics.bytesRead).toBe(0);
    expect(idleMetrics.hashes).toBe(0);

    // Live append must read only bounded witnesses + delta (<= 48KB), not 2x 3MB!
    expect(appendMetrics.readStreams).toBe(0);
    expect(appendMetrics.bytesRead).toBeLessThan(48_000);
    expect(appendMetrics.opens).toBeLessThanOrEqual(2);
  });

  it('uses depth-1 discovery without walking nested subtrees and avoids redundant realpath/stat waterfalls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-copilot-list-perf-'));
    roots.push(dir);
    const homeDir = join(dir, '.copilot');
    const stateRoot = join(homeDir, 'session-state');

    const sessionCount = 60;
    for (let i = 0; i < sessionCount; i++) {
      const id = `session-${String(i).padStart(3, '0')}`;
      const sDir = join(stateRoot, id);
      const nestedDir = join(sDir, 'checkpoints', 'nested', 'deep');
      await mkdir(nestedDir, { recursive: true });
      await writeFile(join(sDir, 'events.jsonl'), headerLine(id) + msgLine(0, 40));
      await writeFile(join(nestedDir, 'ignored.jsonl'), '{"ignored":true}\n');
    }

    const reader = createCopilotExternalSessionsContribution();
    const baseReq = makeInvocation(homeDir);

    resetCounters();
    const tList = performance.now();
    const listed = await reader.listCandidates({ ...baseReq, searchTarget: 'metadata', maxItems: sessionCount });
    const listMs = performance.now() - tList;
    const listMetrics = { ...counters, wallMs: Number(listMs.toFixed(2)) };
    console.log('[perf:copilot:list]', JSON.stringify({ sessionCount, ...listMetrics }));

    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error(listed.code);
    expect(listed.value.candidates).toHaveLength(sessionCount);
    expect(listed.value.candidates[0]?.remoteSessionId).toBe('session-000');
    expect(listed.value.candidates[sessionCount - 1]?.remoteSessionId).toBe(`session-${String(sessionCount - 1).padStart(3, '0')}`);

    // Must NOT recursively walk checkpoints/nested/deep subdirectories!
    expect(listMetrics.opendirs).toBe(0);
    expect(listMetrics.readdirs).toBeLessThanOrEqual(2);
    // Avoid 2x realpath per session (previously resolveCopilotSessionFile called realpath(root) + realpath(file) per session).
    expect(listMetrics.realpaths).toBeLessThanOrEqual(sessionCount + 5);
  });
});
