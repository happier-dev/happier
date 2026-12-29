import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';

import { AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
  WorkflowDefinitionCreateResultV1Schema,
  WorkflowRunGetResultV1Schema,
  WorkflowRunListResultV1Schema,
  WorkflowRunStartResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { connect } from '../../../../packages/sdk/src/index.public';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { withEncryptedMint } from '../../src/testkit/databaseWorkbenchCallers';
import { createRunDirs } from '../../src/testkit/runDir';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { withCliApiToken } from '../../../../apps/cli/src/auth/cliApiToken';
import { executePatPublicAction } from '../../../../apps/cli/src/session/actions/patPublicActionExecutor';
import { parseAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

const run = createRunDirs({ runLabel: 'workflow-api-token-reads' });

it.each(['plain', 'e2ee'] as const)('reads saved Workflow Runs with a limited token on a %s Account', async mode => {
  const featureEnv = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const home = await startProjectDaemonFixture({
    testDir: run.testDir(mode),
    dbProvider: 'sqlite',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...process.env, ...featureEnv,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee' },
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('Workflow author', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  await home.claimHomeOwner(owner);
  const computer = await home.enrollDaemon(owner, { env: featureEnv });
  const machineId = computer.target.machineId;
  const target = { kind: 'machine', machineId } as const;

  const started = await owner.withPersonActionClient(async act => {
    const context = { externalActionTarget: { ...target, project: { machineId, directory: computer.workspaceDir } } };
    const saved = await act('workflow.definition.create', { definitionId: randomUUID(), metadata: { title: 'Release notes' },
      definition: { version: 1, blocks: [{ kind: 'action', id: 'command', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: 'echo ready' } } }] } }, context);
    if (!saved.ok) throw new Error(saved.errorCode);
    const definition = WorkflowDefinitionCreateResultV1Schema.parse(saved.result);
    const result = await act('workflow.run.start', { runId: randomUUID(),
      source: { kind: 'saved', definitionId: definition.definitionId, revision: definition.revision },
      executionTarget: { kind: 'session' } }, context);
    if (!result.ok) throw new Error(result.errorCode);
    return { runId: WorkflowRunStartResultV1Schema.parse(result.result).run.id, definition };
  });

  async function mint(ids: NonNullable<ApiTokenGrantV1['actions']>['ids']) {
    const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids }, automationIds: [randomUUID()] };
    const issue = async (input: Record<string, unknown>) => {
      const result = await owner.executeAsPerson('account.apiTokens.create', { ...input, grant });
      if (!result.ok) throw new Error(result.errorCode);
      return AccountApiTokensCreateActionOutputV1Schema.parse(result.result).token;
    };
    if (mode === 'e2ee') {
      let credential = '';
      await withEncryptedMint(home, owner, async ({ tokenId, label, access, formatCredential }) => {
        credential = formatCredential(await issue({ tokenId, label, encryption: { access } }));
      }, { grant, machineId });
      return credential;
    }
    const tokenId = randomUUID();
    const accountId = readAccountIdFromToken(owner.auth.token);
    if (!accountId) throw new Error('Missing fixture Account ID');
    const label = await prepareCliPrivateLabel({ endpoint: home.actionServerApiUrl, token: owner.auth.token, accountId,
      accountMode: 'plain', homeId: home.serverId, recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      binding: { entity: 'account_api_token', field: 'label', id: tokenId }, value: 'Workflow reader' });
    return issue({ tokenId, label });
  }

  const token = await mint(['workflow.run.get', 'workflow.run.list']);
  const allowed = connect({ endpoint: home.actionServerApiUrl, token });
  const denied = connect({ endpoint: home.actionServerApiUrl, token: await mint(['workflow.run.summaries']) });
  try {
    const options = mode === 'plain' ? { target } : undefined;
    const runInput = { runId: started.runId };
    const opened = WorkflowRunGetResultV1Schema.parse(await allowed.actions.workflow.run.get(runInput, options));
    expect(opened.run.id).toBe(started.runId);
    expect(opened.authoredDefinition).toEqual(started.definition.definition);
    const listed = WorkflowRunListResultV1Schema.parse(await allowed.actions.workflow.run.list({}));
    expect(listed.runs.map(row => row.id)).toContain(started.runId);
    await expect(denied.actions.workflow.run.get(runInput, options)).rejects.toMatchObject({ code: 'credential_scope_denied' });
    await expect(denied.actions.workflow.run.list({})).rejects.toMatchObject({ code: 'credential_scope_denied' });

    if (mode === 'e2ee') {
      const parsed = parseAccountApiTokenCredentialV1(token);
      if (!parsed) throw new Error('Missing fixture limited credential');
      const cli = await withCliApiToken(token, () => executePatPublicAction({
        actionId: 'workflow.run.get',
        credentials: { token: parsed.bearer, encryption: null },
        input: runInput,
        context: undefined,
        serverId: home.serverId,
        serverApiUrl: home.actionServerApiUrl,
        allowConfiguredMachineTarget: false,
      }));
      expect(cli).toMatchObject({ ok: true, result: { run: { id: started.runId } } });

      await computer.daemon.stop();
      const offline = { code: 'target_unavailable', message: expect.stringContaining('back online'),
        details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } };
      await expect(allowed.actions.workflow.run.get(runInput)).rejects.toMatchObject(offline);
      await expect(allowed.actions.workflow.run.list({})).rejects.toMatchObject(offline);
    }
  } finally {
    await Promise.all([allowed.close(), denied.close()]);
  }
});
