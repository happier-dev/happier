import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { museExternalSessionsContribution } from './externalSessions.js';
import { readMuseRecord } from './events.js';
import { createMuseMspProcessFixture, readMuseMspProcessAudit } from './testkit/mspProcess.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('muse externalSessions performance contracts', () => {
  it('opens initial bounded pageTranscript via view/page without downloading full session/read history', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'happier-muse-perf-'));
    dirs.push(scratch);

    const bytes = await readFile(new URL('./testkit/fixtures/isolated-long-history-reader.json.gz', import.meta.url));
    const recording = readMuseRecord(JSON.parse(
      gunzipSync(bytes).toString('utf8').replaceAll('[TEMP]/isolated-long-history', scratch),
    ));
    if (!Array.isArray(recording.rows)) throw new Error('Missing recording rows');

    const recordingPath = join(scratch, 'recording.json');
    const auditPath = join(scratch, 'audit.json');
    await writeFile(recordingPath, JSON.stringify({ rows: recording.rows }));

    // Playback fixture supports BOTH session/read (row 7) and view/page (row 17)
    const { launch: _launch, ...boundary } = await createMuseMspProcessFixture({
      recordingPath,
      auditPath,
      playbackSteps: [
        { requestRow: 7, receiveUntilRow: 9 },
        { requestRow: 17, receiveUntilRow: 19 },
      ],
    });
    const signal = new AbortController().signal;
    const exec = createStablePluginExecService({ signal, isOccurrenceCurrent: () => true, ...boundary });
    const sessionId = '00000000-0000-7000-8000-000000000001';
    const source = { kind: 'museNative' as const, museHome: join(scratch, 'data/muse') };

    const t0 = performance.now();
    const page = await museExternalSessionsContribution.pageTranscript({
      exec,
      signal,
      managedEndpointRead: async () => { throw new Error('No managed endpoint needed'); },
      ripgrep: { run: async () => { throw new Error('No ripgrep needed'); } },
      source,
      remoteSessionId: sessionId,
      direction: 'older',
      maxItems: 7,
      maxSerializedBytes: 524_288,
    });
    const elapsedMs = performance.now() - t0;

    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.items.length).toBeGreaterThan(0);
    expect(page.value.items.length).toBeLessThanOrEqual(7);
    expect(page.value.hasMore).toBe(true);
    expect(page.value.tailCursor).toEqual(expect.any(String));

    const audit = await readMuseMspProcessAudit(auditPath);
    console.log(JSON.stringify({
      provider: 'muse',
      sessionReads: audit.sessionReads.length,
      viewPages: audit.viewPages.length,
      methods: audit.methods,
      elapsedMs: Math.round(elapsedMs * 10) / 10,
    }));

    // Must NOT download full session/read { excludeItems: false } when view/page serves the bounded window!
    expect(audit.sessionReads).toHaveLength(0);
    expect(audit.viewPages).toHaveLength(1);
  });
});
