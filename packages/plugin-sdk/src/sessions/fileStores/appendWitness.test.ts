import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import * as fileStores from '../file-stores/index.public.js';

const temporaryDirs: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function createFile(bytes: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'happier-append-witness-'));
  temporaryDirs.push(dir);
  const file = join(dir, 'history.jsonl');
  await writeFile(file, bytes);
  return file;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('base64url');
}

describe('native append history witnesses', () => {
  it('preserves the prior cursor digests across appends and refuses head and tail rewrites', async () => {
    const bytes = Buffer.concat([Buffer.alloc(400, 0x61), Buffer.alloc(400, 0x62)]);
    const file = await createFile(bytes);
    const signal = new AbortController().signal;
    const witness = await fileStores.computeFileAppendWitness(file, bytes.length, signal);
    expect(witness).toEqual({
      witnessOffset: 544,
      lastRecordWitness: sha256(bytes.subarray(544)),
      headWitness: sha256(bytes.subarray(0, 256)),
    });

    await appendFile(file, Buffer.from('new record\n'));
    await expect(fileStores.verifyFileAppendWitness(file, bytes.length, witness, signal)).resolves.toBe(true);
    for (const offset of [2, 799]) {
      const changed = Buffer.from(bytes);
      changed[offset] = 0xff;
      await writeFile(file, changed);
      await expect(fileStores.verifyFileAppendWitness(file, bytes.length, witness, signal)).resolves.toBe(false);
    }
    await writeFile(file, bytes.subarray(0, bytes.length - 1));
    await expect(fileStores.verifyFileAppendWitness(file, bytes.length, witness, signal)).resolves.toBe(false);
  });

  it('uses the entire prefix as both windows for a short file', async () => {
    const bytes = Buffer.from('short\n');
    const file = await createFile(bytes);
    const signal = new AbortController().signal;
    const witness = await fileStores.computeFileAppendWitness(file, bytes.length, signal);
    expect(witness).toEqual({ witnessOffset: 0, lastRecordWitness: sha256(bytes), headWitness: sha256(bytes) });
    await expect(fileStores.verifyFileAppendWitness(file, bytes.length, witness, signal)).resolves.toBe(true);
  });
});
