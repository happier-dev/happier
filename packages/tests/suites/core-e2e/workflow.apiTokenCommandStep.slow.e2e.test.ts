import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { WorkflowInvocationListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { connect, HappierActionError, HappierTransportError, isHappierActionApprovalRequestCreated } from '../../../../packages/sdk/src/index.public';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { withEncryptedMint } from '../../src/testkit/databaseWorkbenchCallers';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'workflow-api-token-command-step' });
type Home = Awaited<ReturnType<typeof startProjectDaemonFixture>>;
type Account = Awaited<ReturnType<Home['createAccount']>>;

it.each(['plain', 'e2ee'] as const)('runs the steps of an approved token start as far as the token reaches on a %s Account', async mode => {
  const featureEnv = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const home = await startProjectDaemonFixture({
    testDir: run.testDir(mode),
    dbProvider: 'sqlite',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...process.env, ...featureEnv,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee' },
  });
  onTestFinished(() => home.stop());
  const accountOptions = mode === 'plain' ? { encryptionMode: 'plain' as const } : {};
  const owner = await home.createAccount('Workflow author', accountOptions);
  await home.claimHomeOwner(owner);
  const stranger = await home.createAccount('Somebody else', accountOptions);
  const computer = await home.enrollDaemon(owner, { env: featureEnv });
  const { machineId } = computer.target;
  const target = { kind: 'machine' as const, machineId, project: { machineId, directory: computer.workspaceDir } };

  const actionStep = (id: string, actionId: ActionId, input: Record<string, JsonValue>): WorkflowDefinitionV1['blocks'][number] => ({ kind: 'action', id, actionId,
    input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal' as const, value }])) });
  const command: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [actionStep('command', 'machines.command.run', { command: 'echo ready' })] };

  async function mint(account: Account, grant: ApiTokenGrantV1, limited: boolean) {
    const issue = async (input: Record<string, unknown>) => {
      const result = await account.executeAsPerson('account.apiTokens.create', { ...input, ...(limited ? { grant } : {}) });
      if (!result.ok) throw new Error(result.errorCode);
      return AccountApiTokensCreateActionOutputV1Schema.parse(result.result).token;
    };
    if (mode === 'e2ee') {
      let credential = '';
      await withEncryptedMint(home, account, async ({ tokenId, label, access, formatCredential }) => {
        credential = formatCredential(await issue({ tokenId, label, encryption: { access } }));
      }, limited ? { grant, machineId } : undefined);
      return credential;
    }
    const tokenId = randomUUID();
    const accountId = readAccountIdFromToken(account.auth.token);
    if (!accountId) throw new Error('Missing fixture Account ID');
    const label = await prepareCliPrivateLabel({ endpoint: home.actionServerApiUrl, token: account.auth.token, accountId,
      accountMode: 'plain', homeId: home.serverId, recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Workflow starter' });
    return issue({ tokenId, label });
  }

  async function start(token: string, id: string, definition = command) {
    const client = connect({ endpoint: home.actionServerApiUrl, token });
    try {
      return await client.actions.workflow.run.start({ runId: id, source: { kind: 'inline', definition },
        executionTarget: { kind: 'session' } }, { target });
    } finally { await client.close(); }
  }

  /** Starts with the token. Where the start asks, the person approves exactly this one in the Inbox. */
  async function startAndFollow(token: string, definition = command) {
    const id = randomUUID();
    const started = await start(token, id, definition);
    const asked = isHappierActionApprovalRequestCreated(started) ? started : null;
    return await owner.withPersonActionClient(async act => {
      const context = { externalActionTarget: target };
      if (asked) {
        const decision = await act('approval.request.decide', { artifactId: asked.artifactId, decision: 'approve' });
        if (!decision.ok) throw new Error(decision.errorCode);
      }
      const ended = await act('workflow.run.wait', { runId: id, conditions: ['terminal', 'attention'] }, context);
      if (!ended.ok) throw new Error(ended.errorCode);
      const listed = await act('workflow.run.invocations.list', { runId: id, includeContent: true }, context);
      if (!listed.ok) throw new Error(listed.errorCode);
      const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(listed.result);
      return { asked: asked !== null, ended: WorkflowRunWaitResultV1Schema.parse(ended.result),
        step: (blockId: string) => invocationDetails?.find(row => row.progress.invocationPath.blockId === blockId),
        command: invocationDetails?.find(row => row.progress.invocationPath.blockId === 'command') };
    });
  }

  // The token without limits asks first. The person approves this very start, and its command runs.
  const ran = await startAndFollow(await mint(owner, API_TOKEN_FULL_GRANT_V1, false));
  expect.soft(ran).toMatchObject({ asked: true, ended: { observation: 'terminal', run: { state: 'succeeded' } },
    command: { index: { lifecycle: 'completed' }, progress: { result: { exitCode: 0, stdout: expect.stringContaining('ready') } } } });

  // Its other steps on the computer run too: making a folder, copying a file, listing skills and services, and creating a branch.
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', ...args],
    { cwd: computer.workspaceDir, encoding: 'utf8' });
  git('init'); git('commit', '--allow-empty', '-m', 'start');
  const makeFolder = (path: string) => actionStep('folder', 'daemon.filesystem.createDirectory', { rootPath: computer.workspaceDir, path });
  writeFileSync(join(computer.workspaceDir, 'original.txt'), 'original');
  const copyFile = (to: string) => actionStep('copy', 'daemon.filesystem.copy', { rootPath: computer.workspaceDir,
    from: 'original.txt', to, overwrite: false, recursive: false });
  const full = await mint(owner, API_TOKEN_FULL_GRANT_V1, false);
  const worked = await startAndFollow(full, { version: 1, inputs: [], defaults: {}, blocks: [makeFolder('made-by-token'), copyFile('copied-by-token.txt'),
    actionStep('skills', 'skills.found.list', { machineId }),
    actionStep('services', 'machines.services.list', { serverId: home.serverId, machineId }),
    actionStep('branch', 'scm.branch.create', { cwd: computer.workspaceDir, name: 'from-token', checkout: false })] });
  expect.soft(worked.step('services')?.progress).toMatchObject({ result: { kind: 'snapshot' } });
  expect.soft(worked.ended, JSON.stringify(['folder', 'copy', 'skills', 'services', 'branch'].map(id => worked.step(id)?.progress.reason)))
    .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
  expect.soft(existsSync(join(computer.workspaceDir, 'made-by-token'))).toBe(true);
  const copied = join(computer.workspaceDir, 'copied-by-token.txt');
  expect.soft(existsSync(copied) && readFileSync(copied, 'utf8')).toBe('original');
  expect.soft(git('branch', '--list', 'from-token')).toContain('from-token');
  // The computer takes this read only with the person's own signature. The step says so.
  const signed = await startAndFollow(full, { version: 1, inputs: [], defaults: {}, blocks: [actionStep('security', 'machines.security.inspect', { machineId })] });
  expect.soft(signed.step('security')).toMatchObject({ index: { lifecycle: 'failed' },
    progress: { reason: { code: 'credential_scope_denied', message: 'This Run needs your own sign-in.' } } });

  const limited = (ids: string[], machines: string[]) => mint(owner, { ...API_TOKEN_FULL_GRANT_V1,
    actions: { families: [], ids } as ApiTokenGrantV1['actions'], targets: { sessions: [], machines } }, true);
  const both = ['workflow.run.start', 'machines.command.run'];
  const refusalOf = (work: Promise<unknown>) => work.then(() => 'not refused', (error: unknown) => {
    if (!(error instanceof HappierActionError || error instanceof HappierTransportError)) throw error;
    return { code: error.code, message: error.message };
  });
  const elsewhere = await refusalOf(start(await limited(both, ['another-computer']), randomUUID()));
  const foreign = await refusalOf(start(await mint(stranger, API_TOKEN_FULL_GRANT_V1, false), randomUUID()));
  expect.soft(foreign).toMatchObject({ code: 'target_not_local' });
  if (mode === 'e2ee') {
    // A token with limits can't open an encrypted Account, so none of its starts reaches a step.
    const sealed = { code: 'client_required', message: expect.stringContaining('read encrypted content') };
    expect.soft(await refusalOf(start(await limited(both, [machineId]), randomUUID()))).toEqual(sealed);
    expect.soft(await refusalOf(start(await limited(['workflow.run.start'], [machineId]), randomUUID()))).toEqual(sealed);
    expect.soft(elsewhere).toMatchObject({ code: 'client_required', message: expect.stringContaining('include that computer') });
    return;
  }
  expect.soft(elsewhere).toMatchObject({ code: 'credential_scope_denied' });
  // A start the person allowed by naming it in the token asks nobody. Its command still needs the token's own yes.
  const named = await startAndFollow(await limited(both, [machineId]));
  expect.soft(named).toMatchObject({ asked: false, ended: { observation: 'terminal', run: { state: 'succeeded' } },
    command: { index: { lifecycle: 'completed' }, progress: { result: { exitCode: 0 } } } });
  const unlisted = await startAndFollow(await limited(['workflow.run.start'], [machineId]));
  expect.soft({ asked: unlisted.asked, state: unlisted.ended.run.state, lifecycle: unlisted.command?.index.lifecycle,
    reason: unlisted.command?.progress.reason }).toMatchObject({ asked: false, state: 'failed', lifecycle: 'failed', reason: {
    code: 'credential_scope_denied',
    message: 'The token does not allow machines.command.run, so create a token that allows it or start as yourself.' } });
  const folder = await startAndFollow(await limited(['workflow.run.start'], [machineId]), { version: 1, inputs: [], defaults: {}, blocks: [makeFolder('not-made')] });
  expect.soft(folder.step('folder')).toMatchObject({ index: { lifecycle: 'failed' }, progress: { reason: { code: 'credential_scope_denied' } } });
  expect.soft(existsSync(join(computer.workspaceDir, 'not-made'))).toBe(false);
  const copy = await startAndFollow(await limited(['workflow.run.start'], [machineId]), { version: 1, inputs: [], defaults: {}, blocks: [copyFile('not-copied.txt')] });
  expect.soft(copy.step('copy')).toMatchObject({ index: { lifecycle: 'failed' }, progress: { reason: { code: 'credential_scope_denied' } } });
  expect(existsSync(join(computer.workspaceDir, 'not-copied.txt'))).toBe(false);
});
