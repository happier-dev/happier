import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tracker = {
  delayMs: 0,
  readInFlight: 0,
  maxReadInFlight: 0,
  statInFlight: 0,
  maxStatInFlight: 0,
};

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      if (tracker.delayMs > 0) {
        tracker.readInFlight += 1;
        tracker.maxReadInFlight = Math.max(tracker.maxReadInFlight, tracker.readInFlight);
        await new Promise(resolve => setTimeout(resolve, tracker.delayMs));
        tracker.readInFlight -= 1;
      }
      return actual.readFile(...args);
    }),
    stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
      if (tracker.delayMs > 0) {
        tracker.statInFlight += 1;
        tracker.maxStatInFlight = Math.max(tracker.maxStatInFlight, tracker.statInFlight);
        await new Promise(resolve => setTimeout(resolve, tracker.delayMs));
        tracker.statInFlight -= 1;
      }
      return actual.stat(...args);
    }),
  };
});

import { listFxCandidates } from './candidates.js';
import { readFxImageSourceWitness, readFxUserImages } from './images.js';
import { FX_IO_CONCURRENCY } from './source.js';

const roots: string[] = [];
afterEach(async () => {
  tracker.delayMs = 0;
  tracker.readInFlight = 0;
  tracker.maxReadInFlight = 0;
  tracker.statInFlight = 0;
  tracker.maxStatInFlight = 0;
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const PNG_SHA = createHash('sha256').update(PNG_BYTES).digest('hex');

describe('FX external sessions content search & image I/O concurrency cost contracts (W30-E)', () => {
  it('runs content search across external sessions with bounded concurrency and deterministic ordering', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fx-content-perf-'));
    roots.push(root);
    const sessionCount = 20;

    for (let i = 0; i < sessionCount; i += 1) {
      const id = `sess-${String(i).padStart(2, '0')}`;
      const dir = join(root, id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'session.json'), JSON.stringify({
        schema_version: 4,
        id,
        origin_workspace_root: `/repo/${i}`,
        workspace_root: `/repo/${i}`,
        created_at_ms: 1792490400000 + i,
        updated_at_ms: 1792490400010 + i,
        conversation_language: 'en',
        provider: 'openai',
        model: 'fixture-model',
        effort: 'medium',
        fast_mode: false,
        title: `Session ${i}`,
        subagent_child: false,
      }));
      const frames = [
        JSON.stringify({ schema_version: 3, seq: 1, timestamp_ms: 1792490400001, event: { user: { text: i % 2 === 0 ? `needle-match-${i}` : `other-${i}`, images: [] } } }),
        JSON.stringify({ schema_version: 3, seq: 2, timestamp_ms: 1792490400002, event: { assistant: { text: `reply ${i}` } } }),
        JSON.stringify({ schema_version: 3, seq: 3, timestamp_ms: 1792490400003, event: { turn_completed: { files: [], turn_summary: null } } }),
      ];
      await writeFile(join(dir, 'events.jsonl'), frames.join('\n') + '\n');
    }

    tracker.delayMs = 15;
    tracker.maxReadInFlight = 0;

    const result = await listFxCandidates(root, {
      source: { kind: 'fxHome' },
      searchTerm: 'needle-match',
      searchTarget: 'content',
      maxItems: 20,
      signal: new AbortController().signal,
      maxSerializedBytes: 1024 * 1024,
      exec: {} as never,
      managedEndpointRead: async () => { throw new Error('unused'); },
      ripgrep: { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) },
    });

    expect(result.candidates.map(c => c.remoteSessionId)).toEqual(
      Array.from({ length: 10 }, (_, k) => `sess-${String(k * 2).padStart(2, '0')}`),
    );
    // Cost contract: sessions are scanned concurrently (old baseline: 1), bounded at FX_IO_CONCURRENCY.
    expect(tracker.maxReadInFlight).toBeGreaterThanOrEqual(4);
    expect(tracker.maxReadInFlight).toBeLessThanOrEqual(FX_IO_CONCURRENCY);
  });

  it('hydrates and witnesses multiple user images with bounded concurrency in deterministic order', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fx-images-perf-'));
    roots.push(dir);
    const imagesDir = join(dir, 'images');
    await mkdir(imagesDir, { recursive: true });

    const count = 20;
    const values = [];
    for (let i = 0; i < count; i += 1) {
      const name = `img-${i}.png`;
      await writeFile(join(imagesDir, name), PNG_BYTES);
      values.push({ snapshot_path: `images/${name}`, snapshot_sha256: PNG_SHA, media_type: 'image/png' });
    }

    tracker.delayMs = 15;
    tracker.maxReadInFlight = 0;
    tracker.maxStatInFlight = 0;

    const hydrated = await readFxUserImages(dir, values, new AbortController().signal);
    expect(hydrated.partial).toBe(false);
    expect(hydrated.media).toHaveLength(count);
    expect(tracker.maxReadInFlight).toBeGreaterThanOrEqual(4);
    expect(tracker.maxReadInFlight).toBeLessThanOrEqual(FX_IO_CONCURRENCY);

    const witness = await readFxImageSourceWitness(dir, values, undefined, new AbortController().signal);
    const parsed = JSON.parse(witness) as unknown[];
    expect(parsed).toHaveLength(count);
    expect(parsed.every(entry => Array.isArray(entry))).toBe(true);
    expect(tracker.maxStatInFlight).toBeGreaterThanOrEqual(4);
    expect(tracker.maxStatInFlight).toBeLessThanOrEqual(FX_IO_CONCURRENCY);
  });
});
