import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The private-bucket admission probe makes one unsigned GET (network boundary).
// A private bucket answers 403; tests that need another answer replace the stub.
const anonymousRead = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  anonymousRead.mockReset().mockResolvedValue(new Response(null, { status: 403 }));
  vi.stubGlobal('fetch', anonymousRead);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** The product constructs the client with `new`, which an arrow function refuses. */
const minioClient = (create: (...args: any[]) => object) => vi.fn(function (...args: unknown[]) { return create(...args); });

describe('storage/files (S3 env parsing)', () => {
  it.each(['XMinioStorageFull', 'ENOSPC'])('keeps a full private backend (%s) typed and allows a later write', async code => {
    vi.resetModules();
    // The first write is the admission privacy probe.
    const putObject = vi.fn().mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('Storage is full'), { code })).mockResolvedValue(undefined);
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'), putObject,
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).rejects.toMatchObject({
      code: 'private_storage_unavailable', reason: 'backend_unavailable',
    });
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).resolves.toBeUndefined();
    const denied = Object.assign(new Error('Access denied'), { code: 'AccessDenied' });
    putObject.mockRejectedValueOnce(denied);
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).rejects.toBe(denied);
  });

  it('round trips S3 private bytes in the separate bucket using a private policy', async () => {
    vi.resetModules();
    const objects = new Map<string, Buffer>();
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      putObject: async (bucket: string, key: string, value: Buffer | Readable, size?: number) => {
        const parts: Uint8Array[] = [];
        if (value instanceof Readable) {
          for await (const part of value) parts.push(part);
        } else parts.push(value);
        const bytes = Buffer.concat(parts);
        if (value instanceof Readable) expect(size).toBe(bytes.byteLength);
        objects.set(`${bucket}/${key}`, bytes);
      },
      getObject: async (bucket: string, key: string) => {
        const bytes = objects.get(`${bucket}/${key}`);
        if (!bytes) throw new Error('NoSuchKey');
        return Readable.from([bytes]);
      },
      removeObject: async (bucket: string, key: string) => { objects.delete(`${bucket}/${key}`); },
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    const bytes = Uint8Array.of(0, 255, 0, 12);
    await files.writePrivateFile('artifacts/a/b', bytes);
    expect(await files.readPrivateFile('artifacts/a/b')).toEqual(bytes);
    await files.writePrivateFile('artifacts/a/b', {
      byteLength: bytes.byteLength,
      chunks: (async function* () { yield bytes.subarray(0, 1); yield bytes.subarray(1); })(),
    });
    expect(await files.readPrivateFile('artifacts/a/b')).toEqual(bytes);
    expect(objects.has('public/artifacts/a/b')).toBe(false);
    await files.deletePrivateFile('artifacts/a/b');
    await files.deletePrivateFile('artifacts/a/b');
    await expect(files.readPrivateFile('artifacts/a/b')).rejects.toThrow();
  });
  it('aborts an incomplete S3 multipart candidate when the staged source fails', async () => {
    vi.resetModules();
    const partSize = 5 * 1024 * 1024;
    const failure = new Error('Staged file read failed');
    const abortMultipartUpload = vi.fn().mockResolvedValue(undefined);
    // MinIO's multipart consumer observes EOF on its part stream, so end the
    // supplied stream and surface the source failure at the private writer.
    const putObject = vi.fn(async (_bucket: string, key: string, stream: Readable) => {
      if (key.startsWith('.happier-privacy-probe/')) return;
      for await (const _part of stream) { /* consume the stream */ }
      throw new Error('S3 multipart completion failed');
    });
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      calculatePartSize: () => partSize, putObject, abortMultipartUpload,
      findUploadId: vi.fn().mockResolvedValue('incomplete-upload'),
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    await expect(files.writePrivateFile('artifacts/a/b', {
      byteLength: partSize + 1,
      chunks: (async function* () { yield Uint8Array.of(1); throw failure; })(),
    })).rejects.toBe(failure);
    expect(abortMultipartUpload).toHaveBeenCalledWith('private', 'artifacts/a/b', 'incomplete-upload');
  });
  it('keeps public-only S3 usable and refuses private IO without a separate bucket', async () => {
    vi.resetModules();
    vi.doMock('minio', () => ({ Client: minioClient(() => ({ bucketExists: vi.fn().mockResolvedValue(true) })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PUBLIC_URL: 'https://cdn.example.com',
      S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await expect(files.loadFiles()).resolves.toBeUndefined();
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).rejects.toMatchObject({ code: 'private_storage_unavailable' });
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'public',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await expect(files.loadFiles()).resolves.toBeUndefined();
    await expect(files.writePublicFile('logo', Uint8Array.of(1))).rejects.toMatchObject({
      code: 'public_storage_unavailable', reason: 's3_configuration_invalid', setting: 'S3_PRIVATE_BUCKET',
    });
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).rejects.toMatchObject({ code: 'private_storage_unavailable' });
  });
  it('serves private files again once the file store answers, without a new start', async () => {
    vi.resetModules();
    const stored = Buffer.from([7]);
    const putObject = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Storage is full'), { code: 'XMinioStorageFull' })).mockResolvedValue(undefined);
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      putObject, getObject: async () => Readable.from([stored]), removeObject: vi.fn().mockResolvedValue(undefined),
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    expect(files.readFileStorageAvailability()?.private).toEqual({ status: 'unavailable', reason: 'backend_unavailable' });
    expect(await Promise.all([files.readPrivateFile('artifacts/a/b'), files.readPrivateFile('artifacts/a/c')]))
      .toEqual([new Uint8Array(stored), new Uint8Array(stored)]);
    // The start and one check shared by both readers.
    expect(putObject).toHaveBeenCalledTimes(2);
    expect(files.readFileStorageAvailability()?.private).toEqual({ status: 'available' });
  });
  it('refuses an anonymous-readable private S3 bucket without changing its policy', async () => {
    vi.resetModules();
    const setBucketPolicy = vi.fn();
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), setBucketPolicy,
      getBucketPolicy: vi.fn().mockResolvedValue(JSON.stringify({ Statement: [{ Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: '*' }] })),
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).rejects.toMatchObject({ code: 'private_storage_unavailable' });
    expect(setBucketPolicy).not.toHaveBeenCalled();
  });
  it('round trips private bytes outside the public root and deletes them idempotently', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'happier-server-files-private-'));
    try {
      vi.resetModules();
      const files = await import('./files');
      files.initFilesLocalFromEnv({ HAPPIER_SERVER_LIGHT_DATA_DIR: dir, HAPPIER_SERVER_LIGHT_FILES_DIR: join(dir, 'public') });
      await files.loadFiles();
      const bytes = Uint8Array.of(0, 255, 12, 0);
      await files.writePrivateFile('artifacts/a/b', bytes);
      expect(await files.readPrivateFile('artifacts/a/b')).toEqual(bytes);
      await expect(files.readPublicFile('artifacts/a/b')).rejects.toThrow();
      await files.deletePrivateFile('artifacts/a/b');
      await files.deletePrivateFile('artifacts/a/b');
      await expect(files.readPrivateFile('artifacts/a/b')).rejects.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('deletes local public files idempotently', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'happier-server-files-delete-'));
    try {
      vi.resetModules();
      const { deletePublicFile, initFilesLocalFromEnv, readPublicFile, writePublicFile } = await import('./files');
      initFilesLocalFromEnv({ HAPPIER_SERVER_LIGHT_FILES_DIR: dir } as unknown as NodeJS.ProcessEnv);
      const bytes = Uint8Array.of(1);
      await writePublicFile('public/u/a', bytes);
      expect(Array.from(await readPublicFile('public/u/a'))).toEqual(Array.from(bytes));
      await expect(deletePublicFile('public/u/a')).resolves.toBeUndefined();
      await expect(readPublicFile('public/u/a')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(deletePublicFile('public/u/a')).resolves.toBeUndefined();
      await expect(readPublicFile('public/u/a')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('does not require the MinIO dependency when the local backend is selected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'happier-server-files-local-'));
    try {
      vi.resetModules();
      vi.doMock('minio', () => {
        throw new Error('MinIO should not be imported for the local backend');
      });

      const { initFilesLocalFromEnv, loadFiles } = await import('./files');
      initFilesLocalFromEnv({ HAPPIER_SERVER_LIGHT_FILES_DIR: dir } as unknown as NodeJS.ProcessEnv);
      await expect(loadFiles()).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes an explicit S3 region to the MinIO client (S3_REGION override, default us-east-1)', async () => {
    vi.resetModules();

    const clientCtor = minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true),
      putObject: vi.fn(),
    }));

    vi.doMock('minio', () => {
      return { Client: clientCtor };
    });

    const { initFilesS3FromEnv } = await import('./files');

    await initFilesS3FromEnv({
      S3_HOST: 'example.com',
      S3_BUCKET: 'bucket',
      S3_PUBLIC_URL: 'https://cdn.example.com',
      S3_ACCESS_KEY: 'access',
      S3_SECRET_KEY: 'secret',
      S3_REGION: 'eu-west-1',
    } as unknown as NodeJS.ProcessEnv);

    expect(clientCtor).toHaveBeenCalledWith(expect.objectContaining({ region: 'eu-west-1' }));

    vi.resetModules();
    clientCtor.mockClear();
    vi.doMock('minio', () => {
      return { Client: clientCtor };
    });

    const { initFilesS3FromEnv: init2 } = await import('./files');
    await init2({
      S3_HOST: 'example.com',
      S3_BUCKET: 'bucket',
      S3_PUBLIC_URL: 'https://cdn.example.com',
      S3_ACCESS_KEY: 'access',
      S3_SECRET_KEY: 'secret',
    } as unknown as NodeJS.ProcessEnv);

    expect(clientCtor).toHaveBeenCalledWith(expect.objectContaining({ region: 'us-east-1' }));
  });

  it.each(['S3_HOST', 'S3_PORT', 'S3_BUCKET', 'S3_PUBLIC_URL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'])(
    'reports invalid public configuration for %s without stopping initialization', async setting => {
    vi.resetModules();
    const files = await import('./files');

    const env = {
        S3_HOST: 'example.com',
        S3_BUCKET: 'bucket',
        S3_PUBLIC_URL: 'https://cdn.example.com',
        S3_ACCESS_KEY: 'access',
        S3_SECRET_KEY: 'secret',
        [setting]: setting === 'S3_PORT' ? '9000.5' : '',
    };
    await files.initFilesS3FromEnv(env);
    await expect(files.loadFiles()).resolves.toBeUndefined();
    await expect(files.writePublicFile('logo', Uint8Array.of(1))).rejects.toMatchObject({
      code: 'public_storage_unavailable', reason: 's3_configuration_invalid', setting,
    });
    if (setting === 'S3_PORT') {
      const { resolveHomeSetting } = await import('@/app/home/settings/homeConfigOverlay');
      const { SERVER_CONFIG_REGISTRY } = await import('@/config/serverConfigRegistry');
      expect(resolveHomeSetting(SERVER_CONFIG_REGISTRY.S3_PORT, env, {})).toMatchObject({
        source: 'deployment', value: null,
      });
    }
  });

  it('refuses public IO while keeping the separate private bucket available when the public bucket is missing', async () => {
    vi.resetModules();
    const putObject = vi.fn().mockResolvedValue(undefined);

    vi.doMock('minio', () => {
      return {
        Client: minioClient(() => ({
          bucketExists: async (bucket: string) => bucket === 'private',
          getBucketPolicy: async () => '{"Statement":[]}',
          putObject,
        })),
      };
    });

    const files = await import('./files');

    await files.initFilesS3FromEnv({
      S3_HOST: 'example.com',
      S3_BUCKET: 'bucket',
      S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com',
      S3_ACCESS_KEY: 'access',
      S3_SECRET_KEY: 'secret',
    });

    await expect(files.loadFiles()).resolves.toBeUndefined();
    expect(files.getPublicUrl('logo')).toBe('https://cdn.example.com/logo');
    await expect(files.writePublicFile('logo', Uint8Array.of(1))).rejects.toMatchObject({
      code: 'public_storage_unavailable', reason: 's3_public_bucket_missing',
    });
    await expect(files.deletePublicFile('logo')).rejects.toMatchObject({ code: 'public_storage_unavailable' });
    expect(putObject.mock.calls.filter(([bucket]) => bucket === 'bucket')).toEqual([]);
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).resolves.toBeUndefined();
    expect(putObject).toHaveBeenCalledWith('private', 'artifacts/a/b', Buffer.from([1]), 1, { 'x-amz-acl': 'private' });
  });

  it.each([
    [undefined, undefined, true, false],
    ['true', 'true', true, true],
    ['on', 'TRUE', false, false],
  ] as const)('reports and uses S3_PUBLIC_READ_ACL=%s and S3_USE_SSL=%s', async (acl, ssl, useSSL, publicRead) => {
    vi.resetModules();
    const putObject = vi.fn().mockResolvedValue(undefined);
    const client = minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'), putObject,
    }));
    vi.doMock('minio', () => ({ Client: client }));
    const files = await import('./files');
    const { resolveHomeSetting } = await import('@/app/home/settings/homeConfigOverlay');
    const { SERVER_CONFIG_REGISTRY } = await import('@/config/serverConfigRegistry');
    const env = { S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret',
      S3_PUBLIC_READ_ACL: acl, S3_USE_SSL: ssl, S3_PORT: '9000' };
    await files.initFilesS3FromEnv(env);
    await files.loadFiles();
    await files.writePublicFile('logo', Uint8Array.of(7));
    await files.writePrivateFile('artifacts/a/b', Uint8Array.of(1));
    expect(client).toHaveBeenCalledWith(expect.objectContaining({ useSSL, port: 9000 }));
    const extra = publicRead ? [1, { 'x-amz-acl': 'public-read' }] : [];
    expect(putObject).toHaveBeenCalledWith('public', 'logo', Buffer.from([7]), ...extra);
    expect(putObject).toHaveBeenCalledWith('private', 'artifacts/a/b', Buffer.from([1]), 1, { 'x-amz-acl': 'private' });

    expect([
      resolveHomeSetting(SERVER_CONFIG_REGISTRY.S3_PUBLIC_READ_ACL, env, {}).value,
      resolveHomeSetting(SERVER_CONFIG_REGISTRY.S3_USE_SSL, env, {}).value,
      resolveHomeSetting(SERVER_CONFIG_REGISTRY.S3_PORT, env, {}).value,
    ]).toEqual([publicRead, useSSL, 9000]);
  });

  it('refuses the private bucket when the S3 service cannot report its bucket policy (NotImplemented)', async () => {
    vi.resetModules();
    const putObject = vi.fn().mockResolvedValue(undefined);
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), putObject,
      getBucketPolicy: vi.fn().mockRejectedValue(Object.assign(new Error('Not implemented.'), { code: 'NotImplemented' })),
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
      S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).rejects.toMatchObject({ code: 'private_storage_unavailable' });
    expect(putObject).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses a bucket whose probe object an anonymous caller can read', async () => new Response('x', { status: 200 }), false],
    ['admits a bucket that refuses the anonymous read', async () => new Response(null, { status: 403 }), true],
    ['refuses when the anonymous read cannot be made', async () => { throw new TypeError('fetch failed'); }, false],
    ['refuses a redirect instead of following it', async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere' } }), false],
  ] as const)('%s, and always removes the probe object', async (_name, answer, admitted) => {
    vi.resetModules();
    const objects = new Map<string, Buffer>();
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      putObject: async (bucket: string, key: string, value: Buffer) => { objects.set(`${bucket}/${key}`, value); },
      removeObject: async (bucket: string, key: string) => { objects.delete(`${bucket}/${key}`); },
    })) }));
    anonymousRead.mockImplementation(answer);
    const files = await import('./files');
    await files.initFilesS3FromEnv({ S3_HOST: 's3.example.com', S3_PORT: '9000', S3_USE_SSL: 'false', S3_BUCKET: 'public',
      S3_PRIVATE_BUCKET: 'private', S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' });
    await files.loadFiles();
    expect(anonymousRead).toHaveBeenCalledTimes(1);
    const [url, init] = anonymousRead.mock.calls[0]!;
    expect(url).toMatch(/^http:\/\/s3\.example\.com:9000\/private\/.+/);
    expect(init?.redirect).toBe('manual');
    expect(init?.headers).toBeUndefined();
    expect([...objects.keys()].filter(key => key.startsWith('private/'))).toEqual([]);
    const write = files.writePrivateFile('artifacts/a/b', Uint8Array.of(1));
    if (admitted) await expect(write).resolves.toBeUndefined();
    else await expect(write).rejects.toMatchObject({ code: 'private_storage_unavailable', reason: 'backend_unavailable' });
  });

  const privateEnv = { S3_HOST: 'example.com', S3_BUCKET: 'public', S3_PRIVATE_BUCKET: 'private',
    S3_PUBLIC_URL: 'https://cdn.example.com', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret' };

  it.each([
    ['a bucket that accepts object ACLs writes every private object with a private ACL', undefined, { 'x-amz-acl': 'private' }],
    ['a bucket with ACLs disabled writes private objects without an ACL', 'AccessControlListNotSupported', undefined],
  ] as const)('%s', async (_name, aclRefusal, expectedMetadata) => {
    vi.resetModules();
    const puts: Array<{ key: string; metadata: unknown }> = [];
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      calculatePartSize: () => 5 * 1024 * 1024,
      putObject: async (_bucket: string, key: string, value: Buffer | Readable, _size?: number, metadata?: Record<string, string>) => {
        if (aclRefusal && metadata?.['x-amz-acl']) throw Object.assign(new Error('ACLs are disabled'), { code: aclRefusal });
        if (value instanceof Readable) for await (const _part of value) { /* consume */ }
        puts.push({ key, metadata });
      },
      removeObject: vi.fn().mockResolvedValue(undefined),
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv(privateEnv);
    await files.loadFiles();
    await files.writePrivateFile('artifacts/a/b', Uint8Array.of(1));
    await files.writePrivateFile('artifacts/a/c', { byteLength: 1, chunks: (async function* () { yield Uint8Array.of(2); })() });
    expect(puts.filter(put => put.key.startsWith('artifacts/'))).toEqual([
      { key: 'artifacts/a/b', metadata: expectedMetadata },
      { key: 'artifacts/a/c', metadata: expectedMetadata },
    ]);
  });

  it('removes every version of probe objects an earlier start left behind, including delete markers', async () => {
    vi.resetModules();
    const removed: Array<[string, unknown]> = [];
    const listObjects = vi.fn((bucket: string, prefix: string, recursive: boolean, options?: { IncludeVersion?: boolean }) =>
      Readable.from(bucket === 'private' && prefix === '.happier-privacy-probe/' && recursive && options?.IncludeVersion ? [
        { name: '.happier-privacy-probe/left-over', versionId: 'v1' },
        { name: '.happier-privacy-probe/left-over', versionId: 'marker', isDeleteMarker: true },
      ] : []));
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      putObject: vi.fn().mockResolvedValue({ etag: 'e', versionId: null }), listObjects,
      removeObject: async (_bucket: string, key: string, options?: { versionId?: string }) => { removed.push([key, options?.versionId]); },
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv(privateEnv);
    await files.loadFiles();
    expect(removed).toEqual(expect.arrayContaining([
      ['.happier-privacy-probe/left-over', 'v1'], ['.happier-privacy-probe/left-over', 'marker'],
    ]));
    await expect(files.writePrivateFile('artifacts/a/b', Uint8Array.of(1))).resolves.toBeUndefined();
  });

  it('deletes the probe by the version id its write returned, so a versioned bucket keeps no copy', async () => {
    vi.resetModules();
    const removed: Array<[string, unknown]> = [];
    vi.doMock('minio', () => ({ Client: minioClient(() => ({
      bucketExists: vi.fn().mockResolvedValue(true), getBucketPolicy: vi.fn().mockResolvedValue('{"Statement":[]}'),
      putObject: vi.fn().mockResolvedValue({ etag: 'e', versionId: 'probe-v1' }),
      removeObject: async (_bucket: string, key: string, options?: { versionId?: string }) => { removed.push([key, options?.versionId]); },
    })) }));
    const files = await import('./files');
    await files.initFilesS3FromEnv(privateEnv);
    await files.loadFiles();
    expect(removed).toHaveLength(1);
    expect(removed[0]![0]).toMatch(/^\.happier-privacy-probe\//);
    expect(removed[0]![1]).toBe('probe-v1');
  });
});
