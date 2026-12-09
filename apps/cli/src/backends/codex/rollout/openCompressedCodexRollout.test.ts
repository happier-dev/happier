import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import * as zlib from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  canDecodeCompressedCodexRollouts,
  readCompressedCodexRollout,
  withCodexRolloutReadPaths,
} from './openCompressedCodexRollout';

const zstdAvailable = canDecodeCompressedCodexRollouts && typeof zlib.zstdCompressSync === 'function';

function deterministicHex(seed: string, bytes: number): string {
  const chunks: Buffer[] = [];
  let remaining = bytes;
  let counter = 0;
  while (remaining > 0) {
    const digest = createHash('sha256').update(`${seed}:${counter++}`).digest();
    chunks.push(digest.subarray(0, Math.min(remaining, digest.length)));
    remaining -= Math.min(remaining, digest.length);
  }
  return Buffer.concat(chunks).toString('hex');
}

function buildMultiChunkCompressedRollout(): { firstLine: string; raw: Buffer; compressed: Buffer } {
  const words = Array.from({ length: 200 }, (_, i) => `token_${i}_${deterministicHex(`w${i}`, 3)}`);
  const makeText = (count: number) => Array.from({ length: count }, (_, i) => words[(i * 7 + (i >> 3)) % words.length]).join(' ');
  const firstLine = JSON.stringify({
    type: 'session_meta',
    payload: {
      id: '019c17f4-cb9c-7512-b441-80d453fb5a53',
      base_instructions: makeText(1400),
    },
  });
  const tailLines = Array.from({ length: 120 }, (_, i) => JSON.stringify({
    type: 'response_item',
    seq: i,
    payload: { content: `${makeText(220)} ${deterministicHex(`row${i}`, 600)}` },
  })).join('\n');
  const raw = Buffer.from(`${firstLine}\n${tailLines}\n`, 'utf8');
  return { firstLine, raw, compressed: zlib.zstdCompressSync(raw) };
}

async function readFirstLine(path: string): Promise<string | null> {
  const decoder = new StringDecoder('utf8');
  const parts: string[] = [];
  for await (const chunk of readCompressedCodexRollout(path)) {
    const text = decoder.write(chunk);
    const newline = text.indexOf('\n');
    if (newline >= 0) {
      parts.push(text.slice(0, newline));
      return parts.join('').trim() || null;
    }
    parts.push(text);
  }
  parts.push(decoder.end());
  return parts.join('').trim() || null;
}

describe('openCompressedCodexRollout', () => {
  it.skipIf(!zstdAvailable)(
    'settles cleanly when consumers stop early on multi-chunk compressed rollouts',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'happier-compressed-rollout-early-stop-'));
      try {
        const { firstLine, compressed } = buildMultiChunkCompressedRollout();
        expect(compressed.length).toBeGreaterThan(64 * 1024);
        const path = join(root, 'rollout-2026-07-15T09-50-13-019c17f4-cb9c-7512-b441-80d453fb5a53.jsonl.zst');
        await writeFile(path, compressed);

        await Promise.all(
          Array.from({ length: 8 }, async () => {
            for (let i = 0; i < 4; i++) {
              await expect(readFirstLine(path)).resolves.toBe(firstLine);
            }
          }),
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!zstdAvailable)('streams and materializes the full compressed rollout intact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-compressed-rollout-full-'));
    try {
      const { raw, compressed } = buildMultiChunkCompressedRollout();
      const path = join(root, 'rollout-2026-07-15T09-50-13-019c17f4-cb9c-7512-b441-80d453fb5a53.jsonl.zst');
      await writeFile(path, compressed);

      const chunks: Buffer[] = [];
      for await (const chunk of readCompressedCodexRollout(path)) {
        chunks.push(chunk);
      }
      expect(Buffer.concat(chunks).equals(raw)).toBe(true);

      await withCodexRolloutReadPaths(async (resolvePath) => {
        const resolved = await resolvePath(path);
        const materialized = await readFile(resolved.path);
        expect(materialized.equals(raw)).toBe(true);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!zstdAvailable)('propagates source ENOENT and corrupt zstd stream errors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-compressed-rollout-errors-'));
    try {
      const missing = join(root, 'missing.jsonl.zst');
      await expect(async () => {
        for await (const _ of readCompressedCodexRollout(missing)) {
          // unreachable
        }
      }).rejects.toMatchObject({ code: 'ENOENT' });

      const corrupt = join(root, 'corrupt.jsonl.zst');
      await writeFile(corrupt, Buffer.from('not valid zstd data'));
      await expect(async () => {
        for await (const _ of readCompressedCodexRollout(corrupt)) {
          // unreachable
        }
      }).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
