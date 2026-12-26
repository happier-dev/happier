import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';

import { createFiniteUploadSender, createTransferManifestHash, startFiniteTransfer, TRANSFER_CHUNK_HARD_MAX_BYTES } from '@happier-dev/transfers/node';
import { createDirectPeerTransferApp } from './directPeerTransport';
import { createDirectTransferImportSessionManager } from './directTransferImportSession';
import { createDirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { resolveDirectPeerTransferOpenBodyMaxBytes } from './transferRuntimeConfig';
import type { DirectTransferImportOpenRequest, DirectTransferImportOpenResponse } from './directTransferImportSession';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createComposerMediaStageStore } from '@/transfers/staging/composerMediaStageStore';

const importAdmission = { homeId: 'home', accountId: 'requester', grantId: 'verified-carrier-grant' };

async function expectPathMissing(path: string): Promise<void> {
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('direct transfer import endpoints', () => {
  it('pins a finite upload on its first PUT and refuses a replay on another carrier', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-finite-upload-'));
    const bytes = Buffer.alloc(TRANSFER_CHUNK_HARD_MAX_BYTES + 1, 23);
    const actor = { homeId: 'home', accountId: 'requester' };
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    try {
      const prepared = await lifecycle.prepareImportSession({ t: 'session_file_upload_v1', workingDirectory: directory,
        path: 'finite.bin', sizeBytes: bytes.length, sha256: createTransferManifestHash(bytes).slice('sha256:'.length), overwrite: false },
        { rootPath: directory, requesterAccountId: actor.accountId }, undefined, true);
      const { uploadId, chunkSizeBytes, recipientPublicKeyBase64 } = prepared;
      const admission = { ...actor, grantId: uploadId };
      let activeAdmission = admission;
      const totalChunks = Math.ceil(bytes.length / chunkSizeBytes);
      const sender = await startFiniteTransfer({ context: { ...admission, transferId: uploadId, direction: 'upload' },
        manifest: { transferId: uploadId, sizeBytes: bytes.length, totalChunks, manifestHash: createTransferManifestHash(bytes) }, recipientPublicKeyBase64 });
      const base = new URL(prepared.endpointCandidates[0]!.url).pathname;
      const parts = await Promise.all(Array.from({ length: totalChunks }, (_, sequence) =>
        sender.sealChunk(sequence, bytes.subarray(sequence * chunkSizeBytes, (sequence + 1) * chunkSizeBytes))));
      const put = (sequence: number, envelope?: string) => lifecycle.requestPreparedTransfer({ t: 'prepared_machine_transfer_v1',
        httpMethod: 'PUT', path: `${base}/chunks/${sequence}`,
        body: { payloadBase64: parts[sequence]!, ...(envelope ? { encryptedDataKeyEnvelopeBase64: envelope } : {}) } }, activeAdmission);
      expect((await put(0, `${sender.manifest.encryptedDataKeyEnvelopeBase64}A`)).status).toBe(400);
      expect((await put(0, sender.manifest.encryptedDataKeyEnvelopeBase64)).status).toBe(200);
      activeAdmission = { ...admission, grantId: 'different-grant' };
      expect((await put(0, sender.manifest.encryptedDataKeyEnvelopeBase64)).status).toBe(400);
      activeAdmission = admission;
      expect((await put(0, sender.manifest.encryptedDataKeyEnvelopeBase64)).status).toBe(200);
      for (let sequence = 1; sequence < totalChunks; sequence++) expect((await put(sequence)).status).toBe(200);
      const finalize = { t: 'prepared_machine_transfer_v1', httpMethod: 'POST', path: `${base}/finalize` } as const;
      expect((await lifecycle.requestPreparedTransfer(finalize, { ...admission, grantId: 'different-grant' })).status).toBe(400);
      await expectPathMissing(join(directory, 'finite.bin'));
      expect((await lifecycle.requestPreparedTransfer(finalize, admission)).status).toBe(200);
      expect(await readFile(join(directory, 'finite.bin'))).toEqual(bytes);
    } finally {
      await lifecycle.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('authenticates the empty finite upload on its existing finalize request', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-empty-finite-upload-'));
    const admission = { homeId: 'home', accountId: 'requester', grantId: 'verified-carrier-grant' };
    let activeAdmission = { ...admission, grantId: 'different-grant' };
    const manager = createDirectTransferImportSessionManager({});
    const app = createDirectPeerTransferApp({ readPublishedTransfer: () => null,
      readTransferEnvelope: () => activeAdmission ? { format: 'finite_manifest_v1', admission: activeAdmission } : undefined,
      importSessionManager: manager });
    try {
      const prepared = await manager.openTrustedImportSession({ t: 'session_file_upload_v1', workingDirectory: directory,
        path: 'empty.bin', sizeBytes: 0, overwrite: false }, { rootPath: directory, requesterAccountId: admission.accountId }, undefined, true);
      if (!prepared.success) throw new Error(prepared.error);
      const { uploadId, recipientPublicKeyBase64 } = prepared.response;
      const sender = await startFiniteTransfer({ context: { ...admission, transferId: uploadId, direction: 'upload' },
        manifest: { transferId: uploadId, sizeBytes: 0, totalChunks: 1 }, recipientPublicKeyBase64 });
      const url = `/machine-transfers/direct/imports/${uploadId}/finalize`;
      const payload = { encryptedDataKeyEnvelopeBase64: sender.manifest.encryptedDataKeyEnvelopeBase64 };
      expect((await app.inject({ method: 'POST', url })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(400);
      await expectPathMissing(join(directory, 'empty.bin'));
      activeAdmission = admission;
      expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(200);
      expect(await readFile(join(directory, 'empty.bin'))).toEqual(Buffer.alloc(0));
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('responds to browser preflight requests for import routes with loopback-safe CORS headers', async () => {
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
    });

    try {
      await app.ready();

      const response = await app.inject({
        method: 'OPTIONS',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          origin: 'https://app.happier.dev',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('https://app.happier.dev');
      expect(response.headers['access-control-allow-methods']).toContain('POST');
      expect(response.headers['access-control-allow-headers']).toContain('authorization');
      expect(response.headers['access-control-allow-headers']).toContain('content-type');
      expect(response.headers.vary).toContain('Origin');
    } finally {
      await app.close();
    }
  });

  it('rejects opening an import session without a scoped bearer token', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-unauthorized-'));

    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
    });

    try {
      await app.ready();

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        payload: {
          t: 'session_file_upload_v1',
          workingDirectory: tempDir,
          path: 'payload.bin',
          sizeBytes: 4,
          overwrite: true,
        },
      });

      expect(open.statusCode).toBe(401);
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('accepts a target- and owner-bound Composer stage open request through the direct HTTP route', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-composer-open-'));
    const executionTarget = { serverId: 'server-current', machineId: 'machine-current' };
    const request = {
      t: 'composer_media_stage_upload_v1',
      workingDirectory: '/',
      executionTarget,
      owner: { pluginId: 'com.example.media', localId: 'composer' },
      mediaKind: 'image',
      mimeType: 'image/png',
      name: 'camera.png',
      sizeBytes: 12,
      sha256: 'a'.repeat(64),
    } as const;
    const importSessionManager = createDirectTransferImportSessionManager({
      composerMediaStage: {
        executionTarget,
        store: createComposerMediaStageStore({
          rootDirectory: join(tempDir, 'composer-media-stages'),
          executionTarget,
        }),
      },
    } as Parameters<typeof createDirectTransferImportSessionManager>[0]);
    const authorization = importSessionManager.issueImportOpenAuthorizationToken(
      request as unknown as DirectTransferImportOpenRequest,
    );
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      importSessionManager,
    });

    try {
      await app.ready();
      const opened = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: { authorization: `Bearer ${authorization.authorizationToken}` },
        payload: request,
      });

      expect(opened.statusCode).toBe(200);
      expect(opened.json()).toMatchObject({
        destDisplayPath: 'Composer media stage',
        expectedSizeBytes: 12,
        uploadId: expect.any(String),
      });
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('rejects reusing an import-open token for a different request scope', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-scope-mismatch-'));
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
    });
    const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken({
      t: 'session_file_upload_v1',
      workingDirectory: tempDir,
      path: 'payload.bin',
      sizeBytes: 4,
      overwrite: true,
    });

    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      importSessionManager,
    });

    try {
      await app.ready();

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: {
          t: 'session_file_upload_v1',
          workingDirectory: tempDir,
          path: 'other-payload.bin',
          sizeBytes: 4,
          overwrite: true,
        },
      });

      expect(open.statusCode).toBe(401);
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('opens an import session, accepts encrypted chunks, and finalizes into the requested file', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-'));
    const destinationPath = join(tempDir, 'payload.bin');
    const payload = Buffer.from('direct-import-payload', 'utf8');
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
    });
    const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken({
      t: 'session_file_upload_v1',
      workingDirectory: tempDir,
      path: 'payload.bin',
      sizeBytes: payload.length,
      overwrite: true,
    });

    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      readTransferEnvelope: () => ({ format: 'finite_manifest_v1', admission: importAdmission }),
      importSessionManager,
    });

    try {
      await app.ready();

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          origin: 'https://app.happier.dev',
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: {
          t: 'session_file_upload_v1',
          workingDirectory: tempDir,
          path: 'payload.bin',
          sizeBytes: payload.length,
          overwrite: true,
        },
      });

      expect(open.statusCode).toBe(200);
      expect(open.headers['access-control-allow-origin']).toBe('https://app.happier.dev');
      expect(open.headers.vary).toContain('Origin');
      const opened = open.json() as {
        uploadId: string;
        recipientPublicKeyBase64: string;
        chunkSizeBytes: number;
        expiresAt: number;
      };
      expect(opened.uploadId).toEqual(expect.any(String));
      expect(opened.recipientPublicKeyBase64).toEqual(expect.any(String));
      expect(opened.chunkSizeBytes).toBeGreaterThan(0);
      expect(opened.expiresAt).toBeGreaterThan(0);

      const sender = createFiniteUploadSender(open.json<DirectTransferImportOpenResponse>(), importAdmission);
      const encryptedChunk = await sender.prepareChunk(0, payload);

      const chunk = await app.inject({
        method: 'PUT',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/chunks/0`,
        payload: {
          payloadBase64: encryptedChunk.payloadBase64,
          encryptedDataKeyEnvelopeBase64: encryptedChunk.encryptedDataKeyEnvelopeBase64,
        },
      });
      expect(chunk.statusCode).toBe(200);
      expect(chunk.json()).toEqual({ success: true });

      const finalize = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/finalize`,
      });
      expect(finalize.statusCode).toBe(200);
      expect(finalize.json()).toMatchObject({
        success: true,
        finalized: expect.objectContaining({
          path: 'payload.bin',
          sizeBytes: payload.length,
        }),
      });

      await expect(readFile(destinationPath)).resolves.toEqual(payload);
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('accepts a default-sized encrypted import chunk without weakening the open-metadata body limit', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-default-chunk-'));
    const payload = Buffer.alloc(256_000, 0x5a);
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
      chunkSizeBytes: payload.length,
    });
    const request = {
      t: 'session_file_upload_v1' as const,
      workingDirectory: tempDir,
      path: 'payload.bin',
      sizeBytes: payload.length,
      overwrite: true,
    };
    const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken(request);
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      readTransferEnvelope: () => ({ format: 'finite_manifest_v1', admission: importAdmission }),
      importSessionManager,
    });

    try {
      await app.ready();
      const oversizedOpen = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
          'content-type': 'application/json',
        },
        payload: JSON.stringify(request).padEnd(resolveDirectPeerTransferOpenBodyMaxBytes() + 1, ' '),
      });
      expect(oversizedOpen.statusCode).toBe(413);

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: request,
      });
      expect(open.statusCode).toBe(200);
      const opened = open.json() as {
        uploadId: string;
        recipientPublicKeyBase64: string;
      };
      const sender = createFiniteUploadSender(open.json<DirectTransferImportOpenResponse>(), importAdmission);
      const encryptedChunk = await sender.prepareChunk(0, payload);

      const chunk = await app.inject({
        method: 'PUT',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/chunks/0`,
        payload: encryptedChunk,
      });

      expect(chunk.statusCode).toBe(200);
      expect(chunk.json()).toEqual({ success: true });
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('disposes the direct import transfer store when the app closes', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-app-close-'));
    const tempEnv = createEnvKeyScope(['TEMP', 'TMP', 'TMPDIR']);
    const payload = Buffer.from('app-close-payload', 'utf8');

    try {
      tempEnv.patch({
        TEMP: tempDir,
        TMP: tempDir,
        TMPDIR: tempDir,
      });
      const importSessionManager = createDirectTransferImportSessionManager({
        ttlMs: 10_000,
      });
      const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken({
        t: 'session_file_upload_v1',
        workingDirectory: tempDir,
        path: 'payload.bin',
        sizeBytes: payload.length,
        overwrite: true,
      });
      const app = createDirectPeerTransferApp({
        readPublishedTransfer: () => null,
        importSessionManager,
      });

      await app.ready();
      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: {
          t: 'session_file_upload_v1',
          workingDirectory: tempDir,
          path: 'payload.bin',
          sizeBytes: payload.length,
          overwrite: true,
        },
      });
      expect(open.statusCode).toBe(200);
      // Each staging folder has an owner file beside it.
      const transferRoots = (await readdir(getHappierTempRoot(tempDir), { withFileTypes: true }))
        .filter(entry => entry.isDirectory()).map(entry => entry.name);
      expect(transferRoots).toHaveLength(1);
      const transferTempRoot = join(getHappierTempRoot(tempDir), transferRoots[0] ?? '');
      await expect(access(transferTempRoot)).resolves.toBeUndefined();

      await app.close();

      await expectPathMissing(transferTempRoot);
      await expect(importSessionManager.openTrustedImportSession({
        workingDirectory: tempDir,
        t: 'session_file_upload_v1',
        path: 'after-close.bin',
        sizeBytes: payload.length,
        overwrite: true,
      })).resolves.toMatchObject({ success: false });
    } finally {
      tempEnv.restore();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('opens a workspace attachment import session, writes the ignore rule, and finalizes inside the explicit workspace root', async () => {
    const handlerWorkingDirectory = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-attachment-handler-'));
    const sessionWorkspaceRoot = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-attachment-workspace-'));
    const payload = Buffer.from('hello', 'utf8');
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
      attachmentUpload: {
        resolveSessionWorkingDirectory: async (sessionId) => sessionId === 'session-a' ? sessionWorkspaceRoot : null,
      },
    });
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      readTransferEnvelope: () => ({ format: 'finite_manifest_v1', admission: importAdmission }),
      importSessionManager,
    });

    try {
      await mkdir(join(sessionWorkspaceRoot, '.git'), { recursive: true });
      await writeFile(join(sessionWorkspaceRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
      await writeFile(join(sessionWorkspaceRoot, '.gitignore'), '# existing\n', 'utf8');
      await app.ready();

      const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken({
        t: 'session_attachment_upload_v1',
        sessionId: 'session-a',
        workingDirectory: handlerWorkingDirectory,
        messageLocalId: 'message-4',
        fileName: 'hello.txt',
        sizeBytes: payload.length,
        uploadLocation: 'workspace',
        workspaceRootPath: sessionWorkspaceRoot,
        workspaceRelativeDir: '.happier/uploads',
        vcsIgnoreStrategy: 'gitignore',
        vcsIgnoreWritesEnabled: true,
      });

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: {
          t: 'session_attachment_upload_v1',
          sessionId: 'session-a',
          workingDirectory: handlerWorkingDirectory,
          messageLocalId: 'message-4',
          fileName: 'hello.txt',
          sizeBytes: payload.length,
          uploadLocation: 'workspace',
          workspaceRootPath: sessionWorkspaceRoot,
          workspaceRelativeDir: '.happier/uploads',
          vcsIgnoreStrategy: 'gitignore',
          vcsIgnoreWritesEnabled: true,
        },
      });

      expect(open.statusCode).toBe(200);
      const opened = open.json() as {
        uploadId: string;
        recipientPublicKeyBase64: string;
      };
      expect(opened.uploadId).toEqual(expect.any(String));

      const sender = createFiniteUploadSender(open.json<DirectTransferImportOpenResponse>(), importAdmission);
      const encryptedChunk = await sender.prepareChunk(0, payload);

      const chunk = await app.inject({
        method: 'PUT',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/chunks/0`,
        payload: {
          payloadBase64: encryptedChunk.payloadBase64,
          encryptedDataKeyEnvelopeBase64: encryptedChunk.encryptedDataKeyEnvelopeBase64,
        },
      });
      expect(chunk.statusCode).toBe(200);

      const finalize = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/finalize`,
      });
      expect(finalize.statusCode).toBe(200);
      expect(finalize.json()).toMatchObject({
        success: true,
        finalized: {
          success: true,
          path: expect.stringMatching(/^\.happier\/uploads\/messages\/session-a\/message-4\/[0-9a-f]{8}-hello\.txt$/),
          sizeBytes: payload.length,
        },
      });

      const finalizedPath = (finalize.json() as { finalized: { path: string } }).finalized.path;
      await expect(readFile(resolve(sessionWorkspaceRoot, finalizedPath), 'utf8')).resolves.toBe('hello');
      await expect(readFile(join(sessionWorkspaceRoot, '.gitignore'), 'utf8')).resolves.toContain('/.happier/uploads/');
    } finally {
      await app.close();
      await rm(handlerWorkingDirectory, { recursive: true, force: true }).catch(() => undefined);
      await rm(sessionWorkspaceRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('supports aborting an import session before finalization', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-abort-'));
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
    });
    const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken({
      t: 'session_file_upload_v1',
      workingDirectory: tempDir,
      path: 'payload.bin',
      sizeBytes: 4,
      overwrite: true,
    });
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      readTransferEnvelope: () => ({ format: 'finite_manifest_v1', admission: importAdmission }),
      importSessionManager,
    });

    try {
      await app.ready();

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: {
          t: 'session_file_upload_v1',
          workingDirectory: tempDir,
          path: 'payload.bin',
          sizeBytes: 4,
          overwrite: true,
        },
      });
      expect(open.statusCode).toBe(200);
      const opened = open.json() as { uploadId: string };

      const abort = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/abort`,
      });
      expect(abort.statusCode).toBe(200);
      expect(abort.json()).toEqual({ success: true });

      const finalize = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/finalize`,
      });
      expect(finalize.statusCode).toBe(404);
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('returns a structured 400 keepSession failure for absolute-path collisions and still allows abort', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-collision-'));
    const destinationPath = resolve(join(tempDir, 'existing.txt'));
    const payload = Buffer.from('new\n', 'utf8');
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
    });
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      readTransferEnvelope: () => ({ format: 'finite_manifest_v1', admission: importAdmission }),
      importSessionManager,
    });

    try {
      await writeFile(destinationPath, 'old\n', 'utf8');
      await app.ready();

      const openAuthorization = importSessionManager.issueImportOpenAuthorizationToken({
        t: 'session_file_upload_v1',
        workingDirectory: tempDir,
        path: destinationPath,
        sizeBytes: payload.length,
        overwrite: false,
      });

      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: {
          authorization: `Bearer ${openAuthorization.authorizationToken}`,
        },
        payload: {
          t: 'session_file_upload_v1',
          workingDirectory: tempDir,
          path: destinationPath,
          sizeBytes: payload.length,
          overwrite: false,
        },
      });
      expect(open.statusCode).toBe(200);
      const opened = open.json() as { uploadId: string; recipientPublicKeyBase64: string };

      const sender = createFiniteUploadSender(open.json<DirectTransferImportOpenResponse>(), importAdmission);
      const encryptedChunk = await sender.prepareChunk(0, payload);

      const chunk = await app.inject({
        method: 'PUT',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/chunks/0`,
        payload: {
          payloadBase64: encryptedChunk.payloadBase64,
          encryptedDataKeyEnvelopeBase64: encryptedChunk.encryptedDataKeyEnvelopeBase64,
        },
      });
      expect(chunk.statusCode).toBe(200);
      expect(chunk.json()).toEqual({ success: true });

      const finalize = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/finalize`,
      });
      expect(finalize.statusCode).toBe(400);
      expect(finalize.json()).toMatchObject({
        success: false,
        errorCode: 'EEXIST',
        keepSession: true,
      });

      const abort = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/abort`,
      });
      expect(abort.statusCode).toBe(200);
      expect(abort.json()).toEqual({ success: true });
      await expect(readFile(destinationPath, 'utf8')).resolves.toBe('old\n');
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('maps finalize recovery failures to an exact application/json 500 response', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-direct-transfer-import-recovery-'));
    const destinationPath = join(tempDir, 'payload.bin');
    const payload = Buffer.from('retained-recovery-payload');
    let stagedPath = '';
    const importSessionManager = createDirectTransferImportSessionManager({
      ttlMs: 10_000,
      // Fail only OS cleanup; the real finalize, session and HTTP owners classify recovery.
      finalizeFileOperations: ({ tempPath, destPath }) => {
        stagedPath = tempPath;
        return {
          copyFile,
          rename,
          rm: async (path, options) => {
            if (path === tempPath || path === destPath) {
              throw Object.assign(new Error('simulated filesystem cleanup failure'), { code: 'EPERM' });
            }
            await rm(path, options);
          },
        };
      },
    });
    const app = createDirectPeerTransferApp({
      readPublishedTransfer: () => null,
      readTransferEnvelope: () => ({ format: 'finite_manifest_v1', admission: importAdmission }),
      importSessionManager,
    });

    try {
      await app.ready();
      const request = {
        t: 'session_file_upload_v1' as const,
        workingDirectory: tempDir,
        path: destinationPath,
        sizeBytes: payload.length,
        overwrite: false,
      };
      const authorization = importSessionManager.issueImportOpenAuthorizationToken(request);
      const open = await app.inject({
        method: 'POST',
        url: '/machine-transfers/direct/imports/open',
        headers: { authorization: `Bearer ${authorization.authorizationToken}` },
        payload: request,
      });
      expect(open.statusCode).toBe(200);
      const opened = open.json() as { uploadId: string; recipientPublicKeyBase64: string };
      const sender = createFiniteUploadSender(open.json<DirectTransferImportOpenResponse>(), importAdmission);
      const chunk = await app.inject({
        method: 'PUT',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/chunks/0`,
        payload: await sender.prepareChunk(0, payload),
      });
      expect(chunk.statusCode).toBe(200);

      const finalize = await app.inject({
        method: 'POST',
        url: `/machine-transfers/direct/imports/${opened.uploadId}/finalize`,
      });
      expect(finalize.statusCode).toBe(500);
      expect(finalize.headers['content-type']).toMatch(/^application\/json\b/);
      const expiresAt = importSessionManager.getNextImportSessionExpiryAt();
      expect(expiresAt).toEqual(expect.any(Number));
      expect(finalize.headers['x-happier-transfer-session-expires-at']).toBe(String(expiresAt));
      expect(finalize.headers['access-control-expose-headers']).toContain(
        'x-happier-transfer-session-expires-at',
      );
      expect(finalize.json()).toEqual({
        success: false,
        error: expect.any(String),
        errorCode: 'TRANSFER_FINALIZE_RECOVERY_REQUIRED',
        keepSession: true,
      });
      expect(importSessionManager.countActiveImportSessions()).toBe(1);
      await expect(readFile(stagedPath)).resolves.toEqual(payload);
      await expect(readFile(destinationPath)).resolves.toEqual(payload);
    } finally {
      await app.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
