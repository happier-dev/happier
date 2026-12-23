import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createDevinNativeFixture } from './__fixtures__/nativeSession.test-support.js';
import { createDevinExternalSessionsContribution } from './contribution.js';

const copies = vi.hoisted(() => ({ count: 0 }));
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
