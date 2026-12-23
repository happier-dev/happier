import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { replacePersonalHomeFileDurably } from './durableFile.js';

it('publishes the first Personal Home record and reopens its replacement on the native filesystem', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-home-durable-'));
  try {
    const target = join(directory, 'home.json');
    const temporary = join(directory, 'home.json.tmp');

    await writeFile(temporary, 'initial');
    await replacePersonalHomeFileDurably(temporary, target);
    expect(await readFile(target, 'utf8')).toBe('initial');

    await writeFile(temporary, 'replacement');
    await replacePersonalHomeFileDurably(temporary, target);
    expect(await readFile(target, 'utf8')).toBe('replacement');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
