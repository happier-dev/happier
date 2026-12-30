import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import type { RpcHandler } from '@/api/rpc/types';
import { createSessionAttachmentNativeRegistrar } from '@/rpc/handlers/fileSystem/sessionAttachmentIntake';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { registerTransferUploadRpcHandlers } from '../rpc/registerTransferUploadRpcHandlers';

import { createTransferUploadInitTargetResolver } from './resolveTransferUploadInitTarget';

describe('attachment upload Session binding', () => {
  const resolveTransferUploadInitTarget = createTransferUploadInitTargetResolver();
  const tempEnv = createEnvKeyScope(['TEMP', 'TMP', 'TMPDIR']);
  it.each(['workspace', 'os_temp'] as const)('keeps an attachment folder tree within the %s attachment destination', async (uploadLocation) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-folder-attachment-')));
    directories.push(root);
    tempEnv.patch({ TEMP: root, TMP: root, TMPDIR: root });
    const base = { workingDirectory: root,
      attachmentUpload: { resolveSessionWorkingDirectory: async () => root } };
    const request = { t: 'session_attachment_upload_v1' as const, sessionId: 'hosted',
      messageLocalId: 'm1', fileName: 'a.txt', sizeBytes: 1,
      uploadLocation, workspaceRelativeDir: '.uploads',
      vcsIgnoreStrategy: 'none' as const, vcsIgnoreWritesEnabled: false,
      relativePath: 'draft-folder/project/nested/a.txt' };
    const result = await resolveTransferUploadInitTarget({ ...base, request });
    if (!result.success) throw new Error(result.error);
    const suffix = join('messages', 'hosted', 'm1', 'draft-folder', 'project', 'nested', 'a.txt');
    if (uploadLocation === 'workspace') {
      expect(result.target.destPath).toBe(join(root, '.uploads', suffix));
    } else {
      expect(result.target.destPath).toContain(root);
      expect(result.target.destPath.endsWith(suffix)).toBe(true);
    }
    for (const relativePath of ['../escape.txt', '/absolute.txt', 'C:\\escape.txt', 'folder/../../escape']) {
      expect(await resolveTransferUploadInitTarget({ ...base, request: { ...request, relativePath } })).toMatchObject({ success: false });
      expect(await resolveTransferUploadInitTarget({ ...base, request: { ...request,
        relativePath: 'draft-folder/project', directoryEntries: [relativePath], sizeBytes: 0 } })).toMatchObject({ success: false });
    }
  });
  const directories: string[] = [];
  afterEach(async () => {
    tempEnv.restore();
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  });

  it('issues an empty folder attachment after creating its directories on the selected target', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-folder-target-')));
    directories.push(root);
    const controller = join(root, 'controller');
    const target = join(root, 'target');
    await mkdir(controller);
    await mkdir(target);
    const source = { ...localWorkspaceSource, kind: 'target' as const, id: 'target:test',
      mkdir: async (path: string, options?: { recursive?: boolean }) => {
        await mkdir(join(target, relative(controller, path)), options);
      },
    };
    const handlers = new Map<string, RpcHandler>();
    const store = new TransferSessionStore({ ttlMs: 1000 });
    const sessionAttachment = { sessionId: 'hosted', uploadLocation: 'workspace' as const };
    const { registrar } = createSessionAttachmentNativeRegistrar({
      delegate: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
      configuration: { sessionAttachment, sessionRpcTransferMaxBytes: null }, store,
    });
    try {
      registerTransferUploadRpcHandlers(registrar, {
        workingDirectory: controller, store, sessionAttachment,
        attachmentUpload: { resolveSessionWorkingDirectory: async () => controller },
      });
      const initialized = await runWithWorkspaceSource(source, () => handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT)!({
        t: 'session_attachment_upload_v1', sessionId: 'hosted', messageLocalId: 'm1',
        fileName: 'project', relativePath: 'picked/project', directoryEntries: ['empty/nested'], sizeBytes: 0,
        uploadLocation: 'workspace', workspaceRelativeDir: '.uploads',
        vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false,
      }));
      expect(initialized).toMatchObject({ success: true });
      const finalized = await handlers.get(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE)!({
        uploadId: initialized.uploadId,
      });
      expect(finalized).toMatchObject({ success: true, attachmentHandle: { id: initialized.uploadId } });
      const folder = join('.uploads', 'messages', 'hosted', 'm1', 'picked', 'project', 'empty', 'nested');
      expect((await stat(join(target, folder))).isDirectory()).toBe(true);
      await expect(stat(join(controller, '.uploads'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await store.dispose();
    }
  });

  it('refuses a foreign Session and a caller-selected root outside the hosted Session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-session-attachment-'));
    directories.push(root);
    const base = {
      workingDirectory: root,
      attachmentUpload: { resolveSessionWorkingDirectory: async (sessionId: string) => sessionId === 'hosted' ? join(root, 'hosted') : null },
    };
    const request = {
      t: 'session_attachment_upload_v1' as const,
      sessionId: 'foreign', messageLocalId: 'input', fileName: 'hello.txt', sizeBytes: 1,
      uploadLocation: 'workspace' as const, workspaceRelativeDir: '.happier/uploads',
      vcsIgnoreStrategy: 'none' as const, vcsIgnoreWritesEnabled: false,
    };
    expect(await resolveTransferUploadInitTarget({ ...base, request } as unknown as Parameters<typeof resolveTransferUploadInitTarget>[0]))
      .toMatchObject({ success: false });
    expect(await resolveTransferUploadInitTarget({ ...base, request: { ...request, sessionId: 'hosted', workspaceRootPath: root } } as unknown as Parameters<typeof resolveTransferUploadInitTarget>[0]))
      .toMatchObject({ success: false });
    const admitted = await resolveTransferUploadInitTarget({ ...base, request: { ...request, sessionId: 'hosted' } } as unknown as Parameters<typeof resolveTransferUploadInitTarget>[0]);
    expect(admitted).toMatchObject({ success: true });
    if (admitted.success) {
      expect(admitted.target).toMatchObject({ destPath: expect.stringContaining(join(root, 'hosted')) });
    }
  });
});
