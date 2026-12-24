import { randomUUID } from 'node:crypto';
import { mkdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { connectUiPersonActionClient, installUiNativeAlertAcknowledgementForTest, TokenStorage } from '@happier-tests/ui-action-client';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { applyEnvOverrides } from '../testkit/env';
import type { TeamSetupFFixture } from '../testkit/teamSetupF';

// The Server keeps its own compiler alias program; only this structural port crosses it.
const serverDbPath = '../../../../apps/server/sources/storage/db';
const serverInTxPath = '../../../../apps/server/sources/storage/inTx';
const serverFilesPath = '../../../../apps/server/sources/storage/blob/files';
const serverPrivateFilesPath = '../../../../apps/server/sources/storage/privateFiles/accountPrivateFileCustody';
type AccountLookup = Readonly<{ where: Readonly<{ id: string }> }>;
type ServerTransaction = Readonly<{ uploadedFile: unknown }>;
const { db, initDbPostgres, shutdownDbClient } = await import(serverDbPath) as {
  initDbPostgres(): void;
  shutdownDbClient(): Promise<void>;
  db: Readonly<{ $connect(): Promise<void>; account: Readonly<{
    findUnique(args: AccountLookup): Promise<unknown>;
    findUniqueOrThrow(args: AccountLookup & Readonly<{ select: Readonly<{ status: true; tokenEpoch?: true }> }>):
      Promise<Readonly<{ status: string; tokenEpoch: number }>>;
  }> }>;
};
const { inTx } = await import(serverInTxPath) as { inTx<T>(run: (tx: ServerTransaction) => Promise<T>): Promise<T> };
const { initFilesLocalFromEnv, loadFiles } = await import(serverFilesPath) as {
  initFilesLocalFromEnv(): void; loadFiles(): Promise<void>;
};
const { discussionAttachmentWritingUploadPrefix, discussionAttachmentRejectedUploadPrefix,
  writeAccountPrivateFileCandidate, settleAccountPrivateFileUploadInTx } = await import(serverPrivateFilesPath) as {
  discussionAttachmentWritingUploadPrefix: string;
  discussionAttachmentRejectedUploadPrefix: string;
  writeAccountPrivateFileCandidate(input: Readonly<{
    accountId: string; path: string; bytes: Uint8Array; writingReuseKey: string; rejectedReuseKey: string;
  }>): Promise<void>;
  settleAccountPrivateFileUploadInTx(tx: ServerTransaction, input: Readonly<{
    accountId: string; file: Readonly<{ path: string }>; writingReuseKey: string; reuseKey: string;
  }>): Promise<'settled' | 'account_unavailable' | 'custody_unavailable'>;
};

/** J6: a real captured upload, real erasure HTTP/Action routes and real disk IO.
 * The producer deliberately remains between capture and settle, as after an
 * interrupted upload; the erasure owner and its status decision are never stubbed. */
export async function runAccountErasureJourney(fixture: TeamSetupFFixture, databaseUrl: string) {
  const server = fixture.server;
  const restoreEnv = applyEnvOverrides({ HAPPIER_DB_PROVIDER: 'postgres', HAPPY_DB_PROVIDER: 'postgres',
    DATABASE_URL: databaseUrl,
    HAPPIER_SERVER_LIGHT_DATA_DIR: server.dataDir,
    HAPPIER_SERVER_LIGHT_PRIVATE_FILES_DIR: join(server.dataDir, 'private-files'),
    HAPPIER_SERVER_LIGHT_FILES_DIR: join(server.dataDir, 'files') });
  try {
    initDbPostgres();
    await db.$connect();
    initFilesLocalFromEnv();
    await loadFiles();
    const administrator = await fixture.createAccount('erasure-administrator');
    expect((await fixture.claimHomeOwner(administrator)).result.status).toBe('claimed');
    const administratorId = readAccountIdFromToken(administrator.auth.token);
    if (!administratorId) throw new Error('Home owner token omitted its Account ID');
    const removeByAdministrator = (accountId: string) => administrator.execute('home.accounts.delete', { accountId },
      { presentUserConfirmation: { actionId: 'home.accounts.delete' } });

    const removeSelf = async (account: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>) => {
      const accountId = readAccountIdFromToken(account.auth.token);
      if (!accountId) throw new Error('Self-erasure token omitted its Account ID');
      const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
        accountSecret: account.auth.accountSigningSeed });
      // The native alert renderer is an OS boundary; this person acknowledges
      // the informational completion alert after the real lifecycle settles.
      const restoreAlert = await installUiNativeAlertAcknowledgementForTest();
      try {
        const before = await TokenStorage.getCredentialsForServerUrl(server.baseUrl, { serverId: ui.serverId });
        if (!before) throw new Error('Signed-in Account omitted its real UI credentials');
        const result = await ui.executeConfirmed('account.delete', { serverId: ui.serverId, accountId },
          { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID() });
        const after = await TokenStorage.getCredentialsForServerUrl(server.baseUrl, { serverId: ui.serverId });
        return { result, before, after };
      } finally {
        restoreAlert();
        await ui.close();
      }
    };

    const self = await fixture.createAccount('erasure-self-success');
    const selfId = readAccountIdFromToken(self.auth.token);
    if (!selfId) throw new Error('Successful self-erasure token omitted its Account ID');
    const deleted = await removeSelf(self);
    expect(deleted.result, JSON.stringify(deleted.result)).toMatchObject({ ok: true, result: { status: 'deleted' } });
    expect(deleted.after, 'Completed erasure must remove local Account credentials').toBeNull();
    expect(await db.account.findUnique({ where: { id: selfId } })).toBeNull();
    console.info('[account-erasure-journey] self-erasure control completed');

    const administratorTarget = await fixture.createAccount('erasure-home-administrator-success');
    const administratorTargetId = readAccountIdFromToken(administratorTarget.auth.token);
    if (!administratorTargetId) throw new Error('Home erasure control token omitted its Account ID');
    expect(await removeByAdministrator(administratorTargetId), 'Home owner control completes physical erasure')
      .toMatchObject({ ok: true, result: { status: 'deleted' } });
    expect(await db.account.findUnique({ where: { id: administratorTargetId } })).toBeNull();
    console.info('[account-erasure-journey] Home-administrator control completed');

    for (const ingress of ['self', 'home-administrator'] as const) {
      const account = await fixture.createAccount(`erasure-${ingress}`);
      const accountId = readAccountIdFromToken(account.auth.token);
      if (!accountId) throw new Error('Erasure fixture token omitted its Account ID');
      const readWithOriginalBearer = () => fetch(`${server.baseUrl}/v1/account/settings`, {
        headers: { Authorization: `Bearer ${account.auth.token}` },
      });
      expect((await readWithOriginalBearer()).status, 'The original bearer must work before erasure').toBe(200);
      const machine = await fixture.enrollDaemon(account);
      await fixture.assertKnownGoodMachineControl(account, machine);
      // Use the enrolled terminal to drive this Machine; the person still answers the real Inbox Ask.
      const cli = await account.actionsFromEnrolledCli(machine);
      const command = await cli.executeReviewed('machines.command.run', { command: 'echo erasure-control' }, {
        presentUserConfirmation: { actionId: 'machines.command.run' },
        externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
          project: { machineId: machine.target.machineId, directory: machine.workspaceDir } },
      });
      const commandError = command.ok ? undefined : `Reviewed Machine command failed before erasure (${command.errorCode})`;
      expect(command, commandError)
        .toMatchObject({ ok: true, result: { exitCode: 0, stdout: expect.stringContaining('erasure-control') } });
      console.info(`[account-erasure-journey] ${ingress} daemon command control completed`);
      const before = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true, tokenEpoch: true } });
      const blobId = randomUUID();
      const path = `discussions/${blobId}/interrupted-upload`;
      const writingReuseKey = `${discussionAttachmentWritingUploadPrefix}${blobId}`;
      const rejectedReuseKey = `${discussionAttachmentRejectedUploadPrefix}${blobId}`;
      await writeAccountPrivateFileCandidate({ accountId, path, bytes: new Uint8Array([1, 2, 3]), writingReuseKey, rejectedReuseKey });
      if (ingress === 'self') {
        const refused = await removeSelf(account);
        expect(refused.result, 'Pending upload must remain a typed refusal at the real UI lifecycle Action result')
          .toMatchObject({ ok: false, errorCode: 'account_erasure_upload_pending' });
        expect(refused.after, 'A retryable refusal must retain the signed-in Account credentials').toEqual(refused.before);
      } else {
        expect(await removeByAdministrator(accountId), 'Home Action must preserve the pre-retirement cause')
          .toMatchObject({ ok: false, errorCode: 'account_erasure_upload_pending' });
      }
      expect(await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true, tokenEpoch: true } }))
        .toEqual(before);
      expect((await readWithOriginalBearer()).status, 'A refusal before retirement must preserve the original bearer').toBe(200);
      console.info(`[account-erasure-journey] ${ingress} pending-upload refusal preserved active credentials`);
      await fixture.assertKnownGoodMachineControl(account, machine);
      expect(await inTx(tx => settleAccountPrivateFileUploadInTx(tx, { accountId, file: { path }, writingReuseKey,
        reuseKey: rejectedReuseKey }))).toBe('settled');

      // A directory at the exact captured locator produces a genuine local
      // filesystem refusal, after retirement; no result or storage mock is used.
      const physicalPath = join(server.dataDir, 'private-files', path);
      await unlink(physicalPath);
      await mkdir(physicalPath);
      const selfPartial = ingress === 'self' ? await removeSelf(account) : null;
      const partial = selfPartial ? selfPartial.result : await removeByAdministrator(accountId);
      expect(partial, 'A post-retirement IO failure must explicitly report partial completion')
        .toMatchObject({ ok: true, result: { status: 'disabled_pending_completion' } });
      if (selfPartial) expect(selfPartial.after, 'Committed retirement must remove local Account credentials').toBeNull();
      const retired = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { status: true, tokenEpoch: true } });
      expect(retired.status).toBe('disabled');
      expect(retired.tokenEpoch).toBeGreaterThan(before.tokenEpoch);
      expect((await readWithOriginalBearer()).status, 'A retained, disabled Account must reject the original bearer').toBe(401);
      console.info(`[account-erasure-journey] ${ingress} partial erasure retired credentials`);
      await rmdir(physicalPath);
      await writeFile(physicalPath, new Uint8Array([1, 2, 3]));
      expect(await removeByAdministrator(accountId), 'Home owner finishes physical erasure after fixing storage')
        .toMatchObject({ ok: true, result: { status: 'deleted' } });
      expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
      expect((await readWithOriginalBearer()).status, 'Completed erasure must still reject the original bearer').toBe(401);
      await expect(stat(physicalPath), 'Completed erasure must remove the captured private bytes').rejects.toMatchObject({ code: 'ENOENT' });
      console.info(`[account-erasure-journey] ${ingress} completed erasure preserved bearer withdrawal`);
    }

    expect(await db.account.findUniqueOrThrow({ where: { id: administratorId }, select: { status: true } }))
      .toEqual({ status: 'active' });
  } finally {
    try { await shutdownDbClient(); } finally { restoreEnv(); }
  }
}
