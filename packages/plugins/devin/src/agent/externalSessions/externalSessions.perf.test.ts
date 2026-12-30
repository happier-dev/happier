import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES } from '@happier-dev/plugin-sdk/sessions/external';

import { createDevinNativeFixture } from './__fixtures__/nativeSession.test-support.js';
import { createDevinExternalSessionsContribution } from './contribution.js';

const copies = vi.hoisted(() => ({ count: 0 }));
const hashes = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:crypto', async importOriginal => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return { ...crypto, createHash: (...args: Parameters<typeof crypto.createHash>) => {
    hashes.count++;
    return crypto.createHash(...args);
  } };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    copyFile: (...args: Parameters<typeof fs.copyFile>) => {
      copies.count += 1;
      return fs.copyFile(...args);
    },
  };
});

it('skips database copies at the tail and follows later writes through the same cursor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-devin-follow-'));
  const native = createDevinNativeFixture(root);
  try {
    const external = createDevinExternalSessionsContribution();
    const request = {
      source: { kind: 'devinHome' as const, devinHome: root },
      remoteSessionId: native.sessionId,
      signal: new AbortController().signal,
      maxItems: 1,
      maxSerializedBytes: 512 * 1024,
    };
    const page = await external.pageTranscript({ ...request, direction: 'older' });
    if (!page.ok || !page.value.tailCursor) throw new Error('Expected the initial transcript tail');

    copies.count = 0;
    await expect(external.readAfterTranscript({ ...request, cursor: page.value.tailCursor }))
      .resolves.toMatchObject({ ok: true, value: { outcome: 'already_current' } });
    expect(copies.count).toBe(0);

    native.append('delta one');
    native.append('delta two');
    const first = await external.readAfterTranscript({ ...request, cursor: page.value.tailCursor });
    expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: true } });
    if (!first.ok || first.value.outcome !== 'advanced') throw new Error('Expected the first appended item');
    const second = await external.readAfterTranscript({ ...request, cursor: first.value.nextCursor });
    expect(second).toMatchObject({ ok: true, value: {
      outcome: 'advanced', hasMore: false, items: [{ raw: { content: { text: 'delta two' } } }],
    } });
    if (!second.ok || second.value.outcome !== 'advanced') throw new Error('Expected the second appended item');
    native.db.prepare('UPDATE sessions SET hidden=1').run();
    await expect(external.readAfterTranscript({ ...request, cursor: second.value.nextCursor }))
      .resolves.toMatchObject({ ok: true, value: { outcome: 'source_unavailable' } });
  } finally {
    native.close();
    await rm(root, { force: true, recursive: true });
  }
});

it.each(['older', 'newer', 'readAfter'] as const)('fits a byte-limited native %s window without hashing each rejected prefix', async direction => {
  const root = await mkdtemp(join(tmpdir(), 'happier-devin-byte-fit-'));
  const native = createDevinNativeFixture(root);
  try {
    const external = createDevinExternalSessionsContribution();
    const request = {
      source: { kind: 'devinHome' as const, devinHome: root },
      remoteSessionId: native.sessionId,
      signal: new AbortController().signal,
      maxItems: 200,
      maxSerializedBytes: DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES,
    };
    const initial = await external.pageTranscript({ ...request, direction: 'older' });
    if (!initial.ok || !initial.value.tailCursor) throw new Error('Expected the initial tail');
    const appended = Array.from({ length: request.maxItems }, (_, index) =>
      `devin:${native.sessionId}:${native.append(`row ${index} ${'x'.repeat(20_000)}`)}`);
    const allIds = [initial.value.items[0]?.id, ...appended];
    hashes.count = 0;
    const result = direction === 'readAfter'
      ? await external.readAfterTranscript({ ...request, cursor: initial.value.tailCursor })
      : await external.pageTranscript({ ...request, direction });
    console.info(JSON.stringify({ measurement: 'devin-native-byte-fit', direction, hashes: hashes.count }));
    expect.soft(hashes.count).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(request.maxItems)));
    expect(result).toMatchObject({ ok: true, value: { hasMore: true } });
    if (!result.ok || !('items' in result.value) || !result.value.nextCursor) throw new Error('Expected a bounded native window');
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(request.maxSerializedBytes);
    const expected = direction === 'older' ? allIds.slice(-25) : direction === 'newer' ? allIds.slice(0, 26) : appended.slice(0, 26);
    expect(result.value.items.map(item => item.id)).toEqual(expected);

    const next = direction === 'readAfter'
      ? await external.readAfterTranscript({ ...request, cursor: result.value.nextCursor, maxItems: 1 })
      : await external.pageTranscript({ ...request, direction, cursor: result.value.nextCursor, maxItems: 1 });
    const nextId = direction === 'older' ? allIds.at(-26) : direction === 'newer' ? allIds[26] : appended[26];
    expect(next).toMatchObject({ ok: true, value: { items: [{ id: nextId }] } });

    const tiny = { ...request, maxSerializedBytes: 100 };
    const oversized = direction === 'readAfter'
      ? await external.readAfterTranscript({ ...tiny, cursor: initial.value.tailCursor })
      : await external.pageTranscript({ ...tiny, direction });
    expect(oversized).toMatchObject({ ok: false, code: 'agent_error' });
  } finally {
    native.close();
    await rm(root, { force: true, recursive: true });
  }
}, 20_000);
