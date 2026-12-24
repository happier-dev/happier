import { appendFileSync, readdirSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { placeArrivingFile } from './arrivingFile.js';

// The drive is the system boundary: exFAT and some network folders have no hard links.
const drive = vi.hoisted(() => ({ hasLinks: true }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, link: async (from: string, to: string) => {
    if (!drive.hasLinks) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    await fs.link(from, to);
  } };
});

const CHUNK = 1024 * 1024;

describe('placeArrivingFile', () => {
  let folder: string;
  let path: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'arriving-file-'));
    path = join(folder, 'conversation.jsonl');
  });
  afterEach(async () => { drive.hasLinks = true; await rm(folder, { recursive: true, force: true }); });

  it.each([
    { name: 'a short copy', here: 'one\n', arriving: 'one\ntwo\n' },
    { name: 'a copy longer than one read', here: 'x'.repeat(CHUNK + 5), arriving: 'x'.repeat(CHUNK + 5) + 'y'.repeat(CHUNK) },
    { name: 'an empty copy', here: '', arriving: 'one\n' },
  ])('continues $name that is an unchanged beginning of the arriving one', async ({ here, arriving }) => {
    await writeFile(path, here);
    const source = join(folder, 'source');
    await writeFile(source, `before${arriving}after`);

    await expect(placeArrivingFile({ path, content: { filePath: source, offsetBytes: 6, sizeBytes: Buffer.byteLength(arriving) } }))
      .resolves.toBe('same');

    await expect(readFile(path, 'utf8')).resolves.toBe(arriving);
    expect((await readdir(folder)).sort()).toEqual(['conversation.jsonl', 'source']);
  });

  it.each([
    { state: 'different', here: 'one\nTWO\n', arriving: 'one\ntwo\nthree\n' },
    { state: 'different', here: `${'x'.repeat(CHUNK)}A`, arriving: `${'x'.repeat(CHUNK)}BC` },
    { state: 'longer', here: 'one\ntwo\n', arriving: 'one\n' },
  ])('leaves a $state copy exactly as it is', async ({ state, here, arriving }) => {
    await writeFile(path, here);
    const before = await stat(path);

    await expect(placeArrivingFile({ path, content: Buffer.from(arriving) })).resolves.toBe(state);

    await expect(readFile(path, 'utf8')).resolves.toBe(here);
    expect((await stat(path)).ino).toBe(before.ino);
    expect(await readdir(folder)).toEqual(['conversation.jsonl']);
  });

  it('does not follow a link or replace a folder', async () => {
    await writeFile(join(folder, 'elsewhere'), 'one\n');
    await symlink(join(folder, 'elsewhere'), path);
    await expect(placeArrivingFile({ path, content: Buffer.from('one\ntwo\n') })).resolves.toBe('not_a_file');
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    await expect(readFile(join(folder, 'elsewhere'), 'utf8')).resolves.toBe('one\n');

    await mkdir(join(folder, 'folder'));
    await expect(placeArrivingFile({ path: join(folder, 'folder'), content: Buffer.from('one\n') })).resolves.toBe('not_a_file');
  });

  it('keeps the copy that is here when the arriving one breaks off', async () => {
    await writeFile(path, 'one\n');
    const source = join(folder, 'source');
    await writeFile(source, 'one\ntw');

    await expect(placeArrivingFile({ path, content: { filePath: source, offsetBytes: 0, sizeBytes: 100 } })).rejects.toThrow();

    await expect(readFile(path, 'utf8')).resolves.toBe('one\n');
    expect((await readdir(folder)).sort()).toEqual(['conversation.jsonl', 'source']);
  });

  it('keeps what somebody adds here while the arriving copy is written', async () => {
    await writeFile(path, 'one\n');
    let added = false;
    const signal = {
      get aborted() { return false; },
      throwIfAborted() {
        // The first check after the arriving copy lies complete beside this one.
        if (!added && readdirSync(folder).length > 1) { added = true; appendFileSync(path, 'mine\n'); }
      },
    } as AbortSignal;

    await expect(placeArrivingFile({ path, content: Buffer.from('one\ntwo\n'), signal })).resolves.not.toBe('same');

    expect(added).toBe(true);
    await expect(readFile(path, 'utf8')).resolves.toBe('one\nmine\n');
    expect(await readdir(folder)).toEqual(['conversation.jsonl']);
  });

  it('lets exactly one of two different first copies win', async () => {
    const results = await Promise.all(['one\n', 'two\n'].map(async text => await placeArrivingFile({ path, content: Buffer.from(text) })));
    expect([...results].sort()).toEqual(['different', 'same']);
    await expect(readFile(path, 'utf8')).resolves.toBe(results[0] === 'same' ? 'one\n' : 'two\n');
  });

  it('places a first copy on a drive without hard links and still replaces nothing', async () => {
    drive.hasLinks = false;
    await expect(placeArrivingFile({ path, content: Buffer.from('one\n') })).resolves.toBe('same');
    await expect(readFile(path, 'utf8')).resolves.toBe('one\n');
    expect(await readdir(folder)).toEqual(['conversation.jsonl']);

    await expect(placeArrivingFile({ path, content: Buffer.from('two\n') })).resolves.toBe('different');
    await expect(readFile(path, 'utf8')).resolves.toBe('one\n');
  });
});
