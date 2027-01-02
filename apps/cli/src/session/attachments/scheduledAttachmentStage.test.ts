import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { createFiniteUploadSender, TransferSessionStore } from '@happier-dev/transfers/node';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createDirectTransferImportSessionManager } from '@/machines/transfer/directTransferImportSession';
import { DirectTransferImportOpenRequestSchema } from '@/machines/transfer/directTransferImportOpenRequest';
import { registerComposerMediaStageLifecycleRpcHandlers } from '@/transfers/rpc/registerComposerMediaStageLifecycleRpcHandlers';
import type { RpcHandler } from '@/api/rpc/types';
import { ComposerAttachmentStageHandleV1Schema, type OrdinaryAttachmentClaimantV1 } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { createComposerMediaStageStore, runComposerMediaStageStartupMaintenance } from '@/transfers/staging/composerMediaStageStore';
import { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import { uploadBytesViaLocalRpc } from '@/transfers/rpc/uploadComposerMediaStageViaLocalRpc';
import { materializeSessionAttachments } from './materializeSessionAttachments';
import { configuration } from '@/configuration';
import { saveHttpHomeIdentityId, writeStoredCredentialsForServerId } from '@/persistence';
import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';

it('keeps scheduled files across restart and expiry and materializes an exact folder once per message', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-scheduled-stage-'));
  const rootDirectory = join(root, 'composer-media-stages');
  const workspace = join(root, 'workspace');
  const executionTarget = { serverId: 'home', machineId: 'machine' };
  const claimant = { automationId: 'scheduled-1', accountId: 'alice' };
  const sibling = { ...claimant, automationId: 'scheduled-2' };
  let now = Date.now();
  const openStages = () => createComposerMediaStageStore({ rootDirectory, executionTarget, now: () => now });
  let stages = openStages();
  const transfers = new TransferSessionStore({ ttlMs: 60_000 });
  const register = { registerHandler: () => {} };
  const rpc = registerTransferUploadRpcHandlers(register, {
    workingDirectory: root, store: transfers, composerMediaStage: { executionTarget, store: stages },
    requesterAccountId: claimant.accountId,
  });
  const upload = (kind: 'file' | 'folder', name: string, bytes: Buffer) => uploadBytesViaLocalRpc({
    rpc, bytes, initRequest: { t: 'composer_attachment_stage_upload_v1', kind, name, executionTarget,
      sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
  });
  const parseUpload = (uploadResult: Awaited<ReturnType<typeof upload>>) => {
    if (!uploadResult.success) throw new Error('ordinary stage upload was refused');
    return ComposerAttachmentStageHandleV1Schema.parse((uploadResult.response as { result: unknown }).result);
  };

  let sessionTransfers = new TransferSessionStore({ ttlMs: 60_000 });
  let sessionRpc = registerSession();
  function registerSession() {
    return registerTransferUploadRpcHandlers(register, {
      workingDirectory: workspace, store: sessionTransfers, sessionAttachment: { sessionId: 'session' },
      accessPolicy: { kind: 'osUser' },
      attachmentUpload: { resolveSessionWorkingDirectory: async () => workspace },
    });
  }
  const signal = new AbortController().signal;
  const materialize = (stage: Extract<Awaited<ReturnType<typeof stages.claimAttachment>>, { status: 'claimed' }>['handle'],
    owner: OrdinaryAttachmentClaimantV1 = claimant, messageLocalId = 'occurrence-1') =>
    materializeSessionAttachments({ stages, claimant: owner, stagedAttachments: [stage],
      signal, sessionId: 'session', messageLocalId, rpc: sessionRpc,
      resolveSessionAttachment: handle => sessionTransfers.getIssuedAttachment(handle) });

  try {
    await mkdir(workspace);
    const file = parseUpload(await upload('file', 'notes.txt', Buffer.from('scheduled text')));
    expect(file).toMatchObject({ kind: 'file', name: 'notes.txt', sizeBytes: 14 });
    expect(file).not.toHaveProperty('owner');
    expect(file).not.toHaveProperty('mimeType');
    const folderBytes = (relativePath: string) => Buffer.from(JSON.stringify({
      entries: [{ relativePath, file }], directories: ['nested/empty'],
    }));
    for (const invalid of ['../notes.txt', '/notes.txt', 'C:\\notes.txt']) {
      expect(await upload('folder', 'project', folderBytes(invalid))).toMatchObject({ success: false });
    }
    const folder = parseUpload(await upload('folder', 'project', folderBytes('nested/notes.txt')));
    expect(await stages.claimAttachment({ handle: folder, claimant: { ...claimant, accountId: 'bob' } }))
      .toMatchObject({ status: 'unavailable', reason: 'ownerMismatch' });
    const first = await stages.claimAttachment({ handle: folder, claimant });
    const other = await stages.claimAttachment({ handle: folder, claimant: sibling });
    const replacement = await stages.claimAttachment({ handle: file, claimant });
    expect(first.status).toBe('claimed');
    expect(other.status).toBe('claimed');
    expect(replacement.status).toBe('claimed');
    if (first.status !== 'claimed' || other.status !== 'claimed' || replacement.status !== 'claimed') {
      throw new Error('claims failed');
    }
    expect(first.handle.id).not.toBe(other.handle.id);
    expect(await stages.releaseScheduledAttachment({ handle: first.handle, claimant, confirmation: null }))
      .toMatchObject({ status: 'unavailable' });

    now += 31 * 24 * 60 * 60 * 1000;
    await runComposerMediaStageStartupMaintenance({ rootDirectory, now: () => now });
    stages = openStages();
    const held = await stages.listScheduledAttachmentClaims(claimant.accountId);
    expect([...held.keys()].sort()).toEqual([claimant.automationId, sibling.automationId]);
    expect(held.get(claimant.automationId)).toHaveLength(2);
    expect(held.get(claimant.automationId)).toEqual(expect.arrayContaining([first.handle, replacement.handle]));
    expect(held.get(sibling.automationId)).toEqual([other.handle]);
    expect(await stages.listScheduledAttachmentClaims('bob')).toEqual(new Map());
    const prepared = await materialize(first.handle);
    expect(prepared.success).toBe(true);
    if (!prepared.success) throw new Error('preparation failed');
    const projected = prepared.value.meta.happier as { payload: { attachments: { path: string }[] } };
    const path = join(workspace, projected.payload.attachments[0]!.path);
    expect(await readFile(join(path, 'nested/notes.txt'), 'utf8')).toBe('scheduled text');
    expect((await lstat(join(path, 'nested/empty'))).isDirectory()).toBe(true);
    await sessionTransfers.dispose();
    sessionTransfers = new TransferSessionStore({ ttlMs: 60_000 });
    sessionRpc = registerSession();
    expect(await materialize(first.handle)).toEqual(prepared);
    const outsideDirectory = join(root, 'outside-directory');
    await mkdir(outsideDirectory);
    const occurrenceDirectory = dirname(dirname(path));
    await symlink(outsideDirectory, join(dirname(occurrenceDirectory), 'occurrence-escape'), 'junction');
    expect(await materialize(first.handle, claimant, 'occurrence-escape')).toMatchObject({
      success: false, code: 'scheduled_attachment_unavailable',
    });
    await expect(lstat(join(outsideDirectory, first.handle.id))).rejects.toMatchObject({ code: 'ENOENT' });

    const claimedLeaf = join(rootDirectory, 'completed', first.handle.id, 'files', file.id);
    await rm(claimedLeaf);
    expect(await materialize(first.handle)).toEqual({ success: false, code: 'scheduled_attachment_unavailable', name: 'notes.txt' });
    const outside = join(root, 'outside.txt');
    await writeFile(outside, 'scheduled text');
    await symlink(outside, claimedLeaf, 'file');
    expect(await materialize(first.handle)).toEqual({ success: false, code: 'scheduled_attachment_unavailable', name: 'notes.txt' });
    expect(await stages.releaseScheduledAttachment({ handle: first.handle, claimant, confirmation: { status: 'removed', ...claimant } }))
      .toEqual({ status: 'released' });
    expect(await stages.readAttachment({ handle: other.handle, claimant: sibling })).toMatchObject({ status: 'ready' });
    const draft = { accountId: claimant.accountId, draftId: 'draft-1' };
    const restored = await stages.claimAttachment({ handle: other.handle, sourceClaimant: sibling, claimant: draft });
    if (restored.status !== 'claimed') throw new Error('ordinary draft claim failed');
    const checkDeletion = async (readExactAssignment: () => Promise<{ deleted?: true } | undefined>) => {
      const assignment = await readExactAssignment().catch(() => undefined);
      const confirmation = assignment?.deleted === true ? { status: 'removed' as const, ...sibling } : null;
      return stages.releaseScheduledAttachment({ handle: other.handle, claimant: sibling, confirmation });
    };
    expect(await checkDeletion(async () => ({}))).toMatchObject({ status: 'unavailable' });
    expect(await checkDeletion(async () => { throw new Error('Home unavailable'); })).toMatchObject({ status: 'unavailable' });
    expect(await checkDeletion(async () => undefined)).toMatchObject({ status: 'unavailable' });
    expect((await stages.listScheduledAttachmentClaims(sibling.accountId)).get(sibling.automationId)).toEqual([other.handle]);
    expect(await checkDeletion(async () => ({ deleted: true }))).toEqual({ status: 'released' });
    const stillHeld = await stages.listScheduledAttachmentClaims(claimant.accountId);
    expect([...stillHeld.keys()]).toEqual([claimant.automationId]);
    expect(stillHeld.get(claimant.automationId)).toEqual([replacement.handle]);
    const manual = await materialize(restored.handle, draft, 'manual-message');
    expect(manual.success).toBe(true);
    if (!manual.success) throw new Error('manual preparation failed');
    const manualPath = (manual.value.meta.happier as typeof projected).payload.attachments[0]!.path;
    expect(await readFile(join(workspace, manualPath, 'nested/notes.txt'), 'utf8')).toBe('scheduled text');

    const undone = await stages.claimAttachment({ handle: restored.handle, sourceClaimant: draft, claimant: sibling });
    if (undone.status !== 'claimed') throw new Error('Undo claim failed');
    expect(await stages.releaseDraftAttachment({ handle: restored.handle, claimant: draft })).toEqual({ status: 'released' });
    stages = openStages();
    const rescheduled = await materialize(undone.handle, sibling, 'rescheduled-occurrence');
    expect(rescheduled.success).toBe(true);
    if (!rescheduled.success) throw new Error('rescheduled preparation failed');
    const rescheduledPath = (rescheduled.value.meta.happier as typeof projected).payload.attachments[0]!.path;
    expect(await readFile(join(workspace, rescheduledPath, 'nested/notes.txt'), 'utf8')).toBe('scheduled text');
  } finally {
    await Promise.all([transfers.dispose(), sessionTransfers.dispose()]);
    await rm(root, { recursive: true, force: true });
  }
});


it.each(['profile', 'portable'] as const)('stages an App import that names the Home by its %s id and hands a scheduled attachment back through the draft claim RPC', async name =>
  withConfiguredDaemonTestHome({ prefix: 'happier-attachment-import-home-' }, async ({ homeDir }) => {
  const ownServerId = configuration.activeServerId;
  await writeDaemonSettingsFixture(homeDir, { activeServerId: ownServerId, servers: { [ownServerId]: {
    id: ownServerId, name: ownServerId, serverUrl: configuration.serverUrl, webappUrl: configuration.serverUrl, createdAt: 0, updatedAt: 0,
  } } });
  await writeStoredCredentialsForServerId(ownServerId, { token: 'daemon-token', encryption: null });
  await saveHttpHomeIdentityId({ serverId: ownServerId, serverUrl: configuration.serverUrl, homeServerIdentityId: 'srv_portable' });
  const workingDirectory = await mkdtemp(join(tmpdir(), 'happier-attachment-import-'));
  const rootDirectory = join(workingDirectory, 'stages');
  const ownTarget = { serverId: ownServerId, machineId: 'machine' };
  const executionTarget = { serverId: name === 'portable' ? 'srv_portable' : ownServerId, machineId: 'machine' };
  const stages = createComposerMediaStageStore({ rootDirectory, executionTarget: ownTarget });
  const transfers = createDirectTransferImportSessionManager({ composerMediaStage: { executionTarget: ownTarget, store: stages } });
  const bytes = Buffer.from('scheduled file');
  const admission = { homeId: 'home', accountId: 'alice', grantId: 'grant' };
  try {
    const raw = { t: 'composer_attachment_stage_upload_v1', kind: 'file', name: 'notes.txt',
      workingDirectory, executionTarget, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    expect(DirectTransferImportOpenRequestSchema.safeParse(raw).success).toBe(true);
    const request = DirectTransferImportOpenRequestSchema.parse(raw);
    expect(await transfers.openTrustedImportSession(request)).toMatchObject({ success: false });
    expect(await transfers.openTrustedImportSession({ ...request, executionTarget: { ...executionTarget, serverId: 'srv_other' } } as typeof request,
      { rootPath: workingDirectory, requesterAccountId: admission.accountId })).toMatchObject({ success: false });
    const opened = await transfers.openTrustedImportSession(request, { rootPath: workingDirectory, requesterAccountId: admission.accountId });
    if (!opened.success) throw new Error(opened.error);
    const sender = createFiniteUploadSender(opened.response, admission);
    if (!sender) throw new Error('ordinary App upload did not get a finite recipient');
    const { uploadId } = opened.response;
    const chunk = { uploadId, index: 0, ...await sender.prepareChunk(0, bytes) };
    expect(await transfers.writeImportTransferChunk({ ...chunk, admission: { ...admission, accountId: 'bob' } }))
      .toMatchObject({ success: false });
    expect(await transfers.writeImportTransferChunk({ ...chunk, admission })).toEqual({ success: true });
    const finalized = await transfers.finalizeImportTransferSession({ uploadId, admission, ...await sender.prepareFinalize() });
    if (!finalized.success) throw new Error(finalized.error);
    const handle = ComposerAttachmentStageHandleV1Schema.parse(finalized.finalized.result);
    const handlers = new Map<string, RpcHandler<unknown, unknown>>();
    registerComposerMediaStageLifecycleRpcHandlers({
      registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler<unknown, unknown>); },
    }, { store: stages });
    const context = (accountId: string) => ({
      signal: new AbortController().signal,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'alice', machineId: 'machine',
        installationId: 'install', role: 'use' as const, encryptionMode: 'plain' as const },
    });
    const claim = handlers.get(RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CLAIM)!;
    const scheduled = { t: 'composer_attachment_claim_v1', handle, destination: { automationId: 'scheduled' } };
    expect(await claim(scheduled, context('bob'))).toMatchObject({ success: false });
    const held = await claim(scheduled, context('alice'));
    expect(held).toMatchObject({ success: true });
    const heldHandle = ComposerAttachmentStageHandleV1Schema.parse((held as { handle: unknown }).handle);
    const draft = { draftId: 'composer-field' };
    const restored = await claim({ ...scheduled, handle: heldHandle, source: scheduled.destination, destination: draft }, context('alice'));
    expect(restored).toMatchObject({ success: true });
    const restoredHandle = ComposerAttachmentStageHandleV1Schema.parse((restored as { handle: unknown }).handle);
    expect(await stages.readAttachment({ handle: restoredHandle, claimant: { ...draft, accountId: 'alice' } }))
      .toMatchObject({ status: 'ready' });
    expect(restoredHandle.executionTarget).toEqual(executionTarget);
  } finally {
    await transfers.close();
    await rm(workingDirectory, { recursive: true, force: true });
  }
}));
