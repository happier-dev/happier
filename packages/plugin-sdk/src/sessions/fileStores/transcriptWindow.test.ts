import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import * as fileStores from '../file-stores/index.public.js';

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all([...roots].map(root => rm(root, { recursive: true, force: true })));
  roots.clear();
});

it('continues past non-transcript records and retains each directional boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-transcript-window-'));
  roots.add(root);
  const filePath = join(root, 'history.jsonl');
  const first = '{"visible":"first"}\n';
  const middle = '{"ignore":"' + 'x'.repeat(160) + '"}\n';
  const last = '{"visible":"last"}\n';
  const input = first + middle.repeat(2000) + last;
  const common = { filePath, maxItems: 2, maxSerializedBytes: 512, signal: new AbortController().signal };
  for (const direction of ['older', 'newer'] as const) {
    const visible: string[] = [];
    function onLine({ value }: { value: unknown }) {
      if (value && typeof value === 'object' && 'visible' in value && typeof value.visible === 'string') {
        visible.push(value.visible);
      }
    }
    const windowInput = direction === 'older' ? input + '{"visible":' : input;
    await writeFile(filePath, windowInput);
    const scan = await fileStores.scanJsonlTranscriptWindow({
      ...common,
      ...(direction === 'older'
        ? { direction, endOffsetBytes: Buffer.byteLength(windowInput), onPage: lines => [...lines].reverse().forEach(onLine) }
        : { direction, startOffsetBytes: 0, fileSize: Buffer.byteLength(input), onLine }),
      needsMore: () => visible.length < 2,
    });
    expect(visible).toEqual(direction === 'older' ? ['last', 'first'] : ['first', 'last']);
    expect(scan).toEqual({ reachedBoundary: true, diagnostics: [], truncated: false,
      ...(direction === 'older' ? { tailOffsetBytes: Buffer.byteLength(input) } : {}),
    });
  }
});
