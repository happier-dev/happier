import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import '@happier-tests/ui-action-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });
const markdown = '# Release checklist\n\n- Verify the workspace copy.\n';
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
type Machine = Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;

describe.each(['encrypted', 'plain'] as const)('workspace Document export on a %s Account', mode => {
  const testDir = run.testDir(`artifact-workspace-export-${mode}`);
  let home: TeamSetupFFixture;
  let owner: Account;
  let machine: Machine;
  let sessionId: string;
  let logPath: string;
  let artifactId: string;

  function createAccount(name: string) {
    return home.createAccount(name, mode === 'plain' ? { encryptionMode: 'plain' } : {});
  }

  async function createWorkspaceSession(computer: Machine, label: string) {
    const started = await home.createSessionFromArgv(computer, ['--agent', 'claude', '--permission-mode', 'yolo'], label);
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, kind: 'session_create' });
    return z.object({ session: z.object({ id: z.string() }) }).parse(started.data).session.id;
  }

  beforeAll(async () => {
    home = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite', observeActionRequests: true,
      advertiseRequestObservationEndpoint: true,
      ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal', serverEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      } } : {}),
    });
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: false });
    logPath = native.logPath;
    owner = await createAccount('document-owner');
    machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    sessionId = await createWorkspaceSession(machine, 'owner-session');
    const result = await owner.execute('artifact.create', {
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Release checklist' },
      body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 2 }),
    });
    if (!result.ok) throw new Error(`Document creation refused: ${result.errorCode}`);
    artifactId = ArtifactActionOutputSchemasV1['artifact.create'].parse(result.result).artifactId;
  }, 0);

  afterAll(async () => { await home?.stop(); });

  function invoke(computer: Machine, session: string, action: string, input: unknown, label: string) {
    return runCliJson({ testDir, cliHomeDir: computer.homeDir, serverUrl: home.actionServerApiUrl,
      webappUrl: home.server.baseUrl, label, env: computer.cliEnv,
      launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1],
      args: ['actions', 'invoke', action, '--session-id', session, '--input-json', JSON.stringify(input), '--json'],
    });
  }

  async function requireExportApproval(account: Account) {
    const connection = { baseUrl: home.server.baseUrl, token: account.auth.token };
    const settings = { schemaVersion: 2, actionsSettingsV1: { v: 1, actions: {
      'artifact.export': { enabled: true, disabledSurfaces: [], disabledPlacements: [], approvalRequiredSurfaces: ['cli', 'agent'] },
    } } };
    if (mode === 'plain') {
      await upsertPlainAccountSettingsV2({ ...connection, settings });
    } else {
      await upsertEncryptedAccountSettingsV2({ ...connection, settings,
        writePolicy: await readEncryptedAccountWritePolicy(connection),
        material: { type: 'dataKey', machineKey: account.auth.accountMachineKey,
          contentRoot: deriveAccountContentRootV2(account.auth.accountSigningSeed) },
      });
    }
  }

  async function approveExport(account: Account, pending: unknown, outputPath: string) {
    const approval = ActionApprovalRequestCreatedResultSchema.parse(pending);
    expect(approval.actionId).toBe('artifact.export');
    await expect(readFile(outputPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const decision = await account.executeAsPerson('approval.request.decide', {
      artifactId: approval.artifactId, decision: 'approve',
    });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    await expect(readFile(outputPath, 'utf8')).resolves.toBe(markdown);
  }

  it('exports from the terminal through the enrolled service and Home to the Session folder', async () => {
    const path = 'shelf-document-export.md';
    home.takeRequestObservations();
    const outcome = await invoke(machine, sessionId, 'artifact.export', { artifactId, path }, 'owner-export');
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    await expect(readFile(join(machine.workspaceDir, path), 'utf8')).resolves.toBe(markdown);
    expect(home.takeRequestObservations()).toContainEqual(expect.objectContaining({
      path: `/v1/artifacts/${encodeURIComponent(artifactId)}`, statusCode: 200,
    }));
  });

  it('opens the current Document before listing its versions from the terminal', async () => {
    const outcome = await invoke(machine, sessionId, 'artifact.revisions.list', { artifactId }, 'owner-versions');
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
  });

  it('exports after terminal approval into the originally selected Session folder', async () => {
    const workspaceDir = join(testDir, 'selected-workspace');
    await mkdir(workspaceDir);
    const selectedSession = await createWorkspaceSession({ ...machine, workspaceDir }, 'selected-session');
    await requireExportApproval(owner);
    const path = 'approved-terminal-export.md';
    const pending = await invoke(machine, selectedSession, 'artifact.export', { artifactId, path }, 'owner-approved-export');
    expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true });
    await approveExport(owner, pending.data, join(workspaceDir, path));
    await expect(readFile(join(machine.workspaceDir, path))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('exports from the Agent into its bound Session folder after approval', async () => {
    await requireExportApproval(owner);
    const path = 'agent-document-export.md';
    const outcome = await home.executeSessionMcpAction(owner, { sessionId, logPath }, 'artifact.export', { artifactId, path });
    if (!outcome.ok) throw new Error(`Agent export refused: ${outcome.errorCode}`);
    await approveExport(owner, outcome.result, join(machine.workspaceDir, path));
  });

  it('refuses a caller without Document access and exports after that caller receives edit access', async () => {
    const guest = await createAccount('document-editor');
    const guestAccountId = readAccountIdFromToken(guest.auth.token);
    const ownerAccountId = readAccountIdFromToken(owner.auth.token);
    if (!guestAccountId || !ownerAccountId) throw new Error('Document sharing requires two Accounts');
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'guest-native'),
      captureEnvironmentKeys: [], logFullStdin: false });
    const guestMachine = await home.enrollDaemon(guest, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const guestSessionId = await createWorkspaceSession(guestMachine, 'guest-session');
    const path = 'guest-document-export.md';
    home.takeRequestObservations();
    const refusal = await invoke(guestMachine, guestSessionId, 'artifact.export', { artifactId, path }, 'guest-private');
    expect(refusal).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(home.takeRequestObservations()).toContainEqual(expect.objectContaining({
      path: `/v1/artifacts/${encodeURIComponent(artifactId)}`, statusCode: 404,
    }));
    await expect(readFile(join(guestMachine.workspaceDir, path))).rejects.toMatchObject({ code: 'ENOENT' });

    await setUsername(home.server.baseUrl, owner.auth.token, 'document_owner');
    await setUsername(home.server.baseUrl, guest.auth.token, 'document_editor');
    await addFriend(home.server.baseUrl, owner.auth.token, guestAccountId);
    await addFriend(home.server.baseUrl, guest.auth.token, ownerAccountId);
    expect(await owner.executeReviewed('artifact.access.grants.set', {
      artifactId, principal: { kind: 'account', accountId: guestAccountId }, accessLevel: 'edit',
    })).toMatchObject({ ok: true });

    const exported = await invoke(guestMachine, guestSessionId, 'artifact.export', { artifactId, path }, 'guest-shared');
    expect(exported, JSON.stringify(exported)).toMatchObject({ ok: true });
    await expect(readFile(join(guestMachine.workspaceDir, path), 'utf8')).resolves.toBe(markdown);

    await requireExportApproval(guest);
    const approvedPath = 'approved-guest-export.md';
    const pending = await invoke(guestMachine, guestSessionId, 'artifact.export', { artifactId, path: approvedPath }, 'guest-approved-export');
    expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true });
    await approveExport(guest, pending.data, join(guestMachine.workspaceDir, approvedPath));
    await expect(readFile(join(machine.workspaceDir, approvedPath))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
