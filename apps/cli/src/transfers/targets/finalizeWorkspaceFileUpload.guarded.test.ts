import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TransferSessionStore, createTransferSessionLifecycle, finalizeUploadTransferSession,
  openUploadTransferSession, writeUploadTransferChunk } from '@happier-dev/transfers/node';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resolveWorkspaceFileUploadTarget } from './resolveWorkspaceFileUploadTarget';
import { finalizeWorkspaceFileUpload } from './finalizeWorkspaceFileUpload';
import { writeFileForRpc } from '@/rpc/handlers/fileSystem/writeFileForRpc';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'happier-upload-guard-'));
  roots.push(root);
  return { root, destPath: join(root, 'file.txt'), tempPath: join(root, 'upload') };
}

describe('guarded upload finalization', () => {
  it.each(['', '   '])('preserves a supplied invalid hash %j across inline and upload writes', async (expectedHash) => {
    const { root, destPath, tempPath } = await fixture();
    await writeFile(destPath, 'agent bytes');
    const inline = await writeFileForRpc({ path: destPath,
      content: Buffer.from('mine').toString('base64'), expectedHash }, { workingDirectory: root,
      accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY, getAdditionalAllowedWriteDirs: () => [] });
    expect(inline).toMatchObject({ success: false, errorCode: 'hash_mismatch' });
    await writeFile(tempPath, 'mine');
    const resolved = resolveWorkspaceFileUploadTarget({ workingDirectory: root, path: destPath,
      overwrite: true, sizeBytes: 4, expectedHash });
    if (!resolved.success) throw new Error(resolved.error);
    expect(await resolved.target.finalizeUpload({ uploadId: 'blank-hash', tempPath,
      sizeBytes: 4, sha256: sha256('mine') })).toMatchObject({ success: false, errorCode: 'hash_mismatch' });
    expect(await readFile(destPath, 'utf8')).toBe('agent bytes');
  });

  it('returns the typed conflict without replacing a changed destination', async () => {
    const { root, destPath, tempPath } = await fixture();
    await writeFile(destPath, 'agent wrote');
    await writeFile(tempPath, 'mine');
    expect(await finalizeWorkspaceFileUpload({ tempPath, destPath, destDisplayPath: 'file.txt',
      overwrite: true, sizeBytes: 4, expectedHash: sha256('old'), sha256: sha256('mine') }))
      .toMatchObject({ success: false, errorCode: 'hash_mismatch' });
    expect(await readFile(destPath, 'utf8')).toBe('agent wrote');
    expect((await readdir(root)).some(name => name.startsWith('.tmp-'))).toBe(false);
  });

  const uploadLimit = 1024 * 1024;
  const withUploadLimit = <T>(run: () => T): T => runInHostedSessionScope({
    environment: { NODE_ENV: 'test', HAPPIER_FILES_UPLOAD_MAX_FILE_BYTES: String(uploadLimit) },
  }, run);

  it.each([
    { size: uploadLimit, conflict: false },
    { size: uploadLimit + 1, conflict: false },
    { size: 8 * uploadLimit, conflict: false },
    { size: uploadLimit + 1, conflict: true },
  ])('settles a guarded $size-byte save through the real upload lifecycle (conflict: $conflict)', async ({ size, conflict }) => {
    const { root, destPath } = await fixture();
    const original = Buffer.alloc(size, 0x62);
    await writeFile(destPath, original);
    const payload = Buffer.alloc(size, 0x61);
    const store = new TransferSessionStore({ ttlMs: 10_000, tempRoot: join(root, 'sessions') });
    const lifecycle = createTransferSessionLifecycle({ store, chunkSizeBytes: 256 * 1024 });
    try {
      const resolved = withUploadLimit(() => resolveWorkspaceFileUploadTarget({ workingDirectory: root, path: destPath,
        overwrite: true, sizeBytes: payload.length, expectedHash: sha256(original) }));
      if (!resolved.success) throw new Error(resolved.error);
      const session = await openUploadTransferSession({ lifecycle, target: resolved.target });
      for (let offset = 0, index = 0; offset < payload.length; offset += session.chunkSizeBytes, index++) {
        expect(await writeUploadTransferChunk({ lifecycle, uploadId: session.uploadId, index,
          contentBase64: payload.subarray(offset, offset + session.chunkSizeBytes).toString('base64') })).toMatchObject({ success: true });
      }
      if (conflict) await writeFile(destPath, 'newer edit');
      const result = await finalizeUploadTransferSession({ lifecycle, uploadId: session.uploadId });
      if (conflict) {
        expect(result).toMatchObject({ success: false, errorCode: 'hash_mismatch' });
        expect(await readFile(destPath, 'utf8')).toBe('newer edit');
      } else {
        expect(result).toMatchObject({ success: true });
        expect(sha256(await readFile(destPath))).toBe(sha256(payload));
      }
    } finally {
      await store.dispose();
    }
  });

  it.each([undefined, null, 'invalid'])('retains the upload budget without a usable edit guard (%j)', async expectedHash => {
    const { root, destPath } = await fixture();
    expect(withUploadLimit(() => resolveWorkspaceFileUploadTarget({ workingDirectory: root, path: destPath,
      overwrite: true, sizeBytes: uploadLimit + 1, expectedHash }))).toMatchObject({
        success: false, errorCode: 'request_too_large', details: { reason: 'upload_size_limit', maxBytes: uploadLimit },
    });
  });
});
