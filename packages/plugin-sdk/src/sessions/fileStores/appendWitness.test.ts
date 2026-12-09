import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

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

  it('keeps released digests and verifies the same prefix when the OS returns short reads', async () => {
    const bytes = Buffer.concat([Buffer.alloc(400, 'a'), Buffer.alloc(400, 'b')]);
    const file = await createFile(bytes);
    const signal = new AbortController().signal;
    const expected = await fileStores.computeFileAppendWitness(file, bytes.length, signal);
    const handle = await open(file, 'r');
    const prototype: Pick<FileHandle, 'read'> = Object.getPrototypeOf(handle);
    // POSIX and Node permit a successful read to fill only part of the buffer.
    const read = prototype.read;
    const shortRead = vi.spyOn(prototype, 'read');
    const fillPart = function (this: FileHandle, buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number; buffer: Buffer }> {
      return Reflect.apply(read, this, [buffer, offset, Math.min(length, 113), position]);
    };
    shortRead.mockImplementation(fillPart as FileHandle['read']);
    try {
      await expect(fileStores.computeFileAppendWitness(file, bytes.length, signal)).resolves.toEqual(expected);
      await expect(fileStores.verifyFileAppendWitness(file, bytes.length, expected, signal)).resolves.toBe(true);
    } finally {
      shortRead.mockRestore();
      await handle.close();
    }
  });

  it.each([
    [Buffer.alloc(0), '5PYNCqbX89O2pklLHIYbmfZJxvnsUauvIBsg8pcyfJU'],
    [Buffer.from('legacy session\n'), 'qA6132Dz7-42904FbtSFTsng7U-rT-QRCztA2bapweM'],
    [Buffer.concat([Buffer.alloc(8192, 'a'), Buffer.from('no effect'), Buffer.alloc(8192, 'b')]), 'jsL5f8tkYXgaAWaT-LFb0KdBK8KrA37edPJ9CdVDYX8'],
  ] as const)('replays the released combined-boundary cursor after an append (%#)', async (bytes, witness) => {
    const file = await createFile(bytes);
    await appendFile(file, 'later record\n');
    const handle = await open(file, 'r');
    try {
      const signal = new AbortController().signal;
      await expect(fileStores.computeFileBoundaryWitness(handle, bytes.length, signal)).resolves.toBe(witness);
      const { headLength, tailLength } = fileStores.getFileBoundaryWitnessRanges(bytes.length);
      expect(fileStores.hashFileBoundaryWitness(
        bytes.length,
        bytes.subarray(0, headLength),
        tailLength > 0 ? bytes.subarray(-tailLength) : undefined,
      )).toBe(witness);
      if (bytes.length === 0) {
        await expect(fileStores.computeFileBoundaryWitness(async () => {
          throw new Error('Empty prefix must not open the file');
        }, bytes.length, signal)).resolves.toBe(witness);
      }
    } finally {
      await handle.close();
    }
  });
});
