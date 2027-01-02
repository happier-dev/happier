import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createConnectedServiceProfile } from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAccountId } from '../../src/testkit/socialFriends';

const run = createRunDirs({ runLabel: 'providers-codex-shared-key' });
const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
const service = OPENAI_CONNECTED_ACCOUNT_SERVICE;
const modelId = 'gpt-5.4';
const sharedKey = 'fixture-shared-openai-key';
const machineLogin = 'fixture-machine-login';

type Account = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;
async function action(account: Pick<Account, 'execute'>, id: ActionId, input: unknown) {
  const result = await account.execute(id, input, { presentUserConfirmation: { actionId: id } });
  if (!result.ok) throw new Error(`${id} refused: ${JSON.stringify(result)}`);
  return result.result;
}

it.each(['service', 'saved default', 'detached Run'] as const)('uses the shared OpenAI key for %s on the requester’s Machine', async chosenBy => {
  const testDir = run.testDir(chosenBy.replace(' ', '-'));
  const codexHome = join(testDir, 'codex-home');
  await mkdir(codexHome, { recursive: true });
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { access_token: machineLogin, refresh_token: 'fixture-refresh', account_id: 'fixture-account' },
  }));
  const payments: { credential: string | null; model?: string; prompt: string }[] = [];
  const reply = 'The stand-in finished the turn.';
  const vendor = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET' && request.url === '/vendor/api.openai.com/v1/models') {
      response.writeHead(request.headers.authorization === `Bearer ${sharedKey}` ? 200 : 401)
        .end(JSON.stringify({ data: [{ id: modelId, object: 'model', owned_by: 'openai' }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.method === 'POST' && request.url === '/turn') {
      const turn = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { accessToken: string | null; prompt: string };
      payments.push({ credential: turn.accessToken, prompt: turn.prompt });
      response.end('{}');
    } else if (request.method === 'POST' && request.url === '/vendor/api.openai.com/v1/responses') {
      const turn = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; input: string };
      payments.push({ credential: request.headers.authorization ?? null, model: turn.model, prompt: turn.input });
      const text = chosenBy === 'detached Run' ? 'Shared OpenAI key' : `${reply} ${turn.input}`;
      response.end(JSON.stringify({
        id: 'resp_fixture', object: 'response', status: 'completed', model: turn.model,
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        usage: { input_tokens: 8, output_tokens: 5, total_tokens: 13 },
      }));
    } else {
      response.writeHead(404).end('{}');
    }
  });
  vendor.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve())));
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Vendor fixture has no port');
  const vendorUrl = `http://127.0.0.1:${address.port}`;
  const executable = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: join(testDir, 'codex-events.jsonl'), assistantReply: reply,
    answerFromConfiguredResponses: true, chatgptTurnUrl: vendorUrl + '/turn',
  });

  const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
  for (const app of ['cli', 'server']) {
    stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
  }
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1' },
  });
  onTestFinished(() => fixture.stop());
  const custodian = await fixture.createAccount('custodian');
  const requester = await fixture.createAccount('requester');
  const { baseUrl } = fixture.server;
  const [custodianId, requesterId] = await Promise.all([custodian, requester].map(account => fetchAccountId(baseUrl, account.auth.token)));
  expect(requesterId).not.toBe(custodianId);
  expect((await fixture.claimHomeOwner(custodian)).result.status).toBe('claimed');
  const team = TeamCreationResultV1Schema.parse(await action(custodian, 'teams.create', {
    v: 1, name: 'Shared model fixture', initialOwnerAccountId: custodianId, requestKey: randomUUID(),
  }));
  await action(custodian, 'teams.members.add', {
    v: 1, teamId: team.id, accountId: requesterId, role: 'member', historyAccess: 'all_existing',
  });
  const material = resolveCliAccountScopedCryptoMaterial(custodian.credentials, 'exclude');
  if (!material) throw new Error('Custodian has no Account encryption material');
  await createConnectedServiceProfile({
    fixture: { serverBaseUrl: baseUrl, auth: custodian.auth, accountSecret: custodian.auth.accountSigningSeed,
      contentRoot: material.contentRoot, ...(material.type === 'dataKey' ? { machineKey: material.machineKey } : {}) },
    serviceId: 'openai', profileId: 'shared-openai', providerEmail: 'fixture@example.com', apiKey: sharedKey,
  });
  const preload = pathToFileURL(join(repoRootDir(), 'packages/tests/src/fixtures/fake-openai-broker-vendor.mjs')).href;
  const broker = await fixture.enrollDaemon(custodian, { env: {
    NODE_OPTIONS: fixture.sourceOptions + ' --import ' + preload,
    HAPPIER_E2E_FAKE_CODEX_VENDOR_URL: vendorUrl,
  } });
  const worker = await fixture.enrollDaemon(requester, { env: {
    CODEX_HOME: codexHome, HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable,
    HAPPIER_CODEX_BACKEND_MODE: 'appServer',
  } });
  const sources = TeamCredentialSourceCandidateListOutputV1Schema.parse(await action(custodian, 'teams.credentials.sources.list', { teamId: team.id }));
  const source = sources.candidates.find(candidate => candidate.source.kind === 'connected_account'
    && candidate.source.target.account.accountId === 'shared-openai');
  if (!source) throw new Error('Custodian OpenAI source unavailable');
  const resource = TeamCredentialCreateActionOutputV1Schema.parse(await action(custodian, 'teams.credentials.create', {
    teamId: team.id, resourceId: randomUUID(), displayName: 'Shared OpenAI key', source: source.source,
    deliveryPolicy: { preferredAllowedModes: ['brokered'] }, sessionUsePolicy: 'personal_allowed',
    brokerPlacement: { kind: 'machine', machineId: broker.target.machineId }, requestPolicy: null,
    allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
  }));

  const controlCli = await requester.actionsFromAccountCli();
  const common = { agentTarget, executionTarget: worker.target, directory: { kind: 'path', path: worker.workspaceDir },
    permissionMode: 'read-only', terminal: { mode: 'plain' } };
  const send = await fixture.resolveSessionControlExecute(requester, worker);
  async function turn(cli: typeof controlCli, input: Record<string, unknown>, prompt: string) {
    const started = await joinSessionStart(requester, worker.target.serverId,
      await cli.execute('session.spawn_new', { ...common, ...input }));
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { type: 'success' } });
    if (!started.ok) throw new Error('Session launch refused');
    const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (session.type !== 'success') throw new Error('Session did not start');
    await say(session.sessionId, prompt);
    return session.sessionId;
  }
  async function say(sessionId: string, prompt: string, expectedReply = reply) {
    const crypto = await requester.readSessionCrypto(sessionId);
    if (!crypto.selectedSecret) throw new Error('Missing requester Session content key');
    expect(await send('session.message.send', { sessionId, message: prompt, reply: 'none' }))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForAssistantMessageContaining({ baseUrl, token: requester.auth.token, sessionId,
      secret: crypto.selectedSecret, encryptionVariant: crypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy',
      requiredSubstring: expectedReply, timeoutMs: 45_000 });
  }

  await turn(controlCli, {}, 'Use the computer sign-in.');
  expect(payments).toEqual([{ credential: machineLogin, prompt: 'Use the computer sign-in.' }]);
  const selection = { source: 'team_resource', resourceId: resource.id, deliveryMode: 'brokered' } as const;
  const connectedServices = { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: selection } };
  if (chosenBy === 'saved default') {
    const requesterActions = await requester.actionsFromEnrolledCli(worker);
    await action(requesterActions, 'connectedServices.accounts.purposeDefault.set', {
      agentId: 'codex', service, purpose: 'openai-api-key', selection, teamId: team.id, machineId: worker.target.machineId,
    });
  }
  if (chosenBy === 'detached Run') {
    const prompt = 'Use the shared OpenAI key in the detached Run.';
    const machineId = worker.target.machineId;
    const target = { executionRunTargetMachineId: machineId, externalActionTarget: {
      kind: 'machine', machineId, project: { machineId, directory: worker.workspaceDir },
    } } as const;
    await requester.withPersonActionClient(async execute => {
      const start = (namedModel: string) => execute('execution.run.start', {
        sessionId: null, cwd: worker.workspaceDir, backendTarget: agentTarget, intent: 'task',
        intentInput: { taskId: 'session_title', input: { userText: prompt, currentTitle: null } },
        instructions: prompt, permissionMode: 'no_tools',
        modelId: namedModel, connectedServices,
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      }, target);
      const refused = await start('not-offered');
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'broker_unavailable',
        failureCause: { nativeErrorReason: 'catalog_empty' },
      });
      expect(payments).toHaveLength(1);
      const started = await start(modelId);
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      if (!started.ok) throw new Error('Detached Run launch refused');
      const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
      const finished = await execute('execution.run.wait', {
        sessionId: null, runId, condition: 'terminal', timeoutSeconds: 30,
      }, target);
      expect(finished, JSON.stringify(finished)).toMatchObject({ ok: true, result: {
        status: 'succeeded',
        result: { run: { permissionMode: 'no_tools',
          resolvedSelection: { teamCredentialModel: { resourceId: resource.id, modelId, deliveryMode: 'brokered' } },
        } },
      } });
    });
    expect(payments.slice(1)).toEqual([{
      credential: `Bearer ${sharedKey}`, model: modelId, prompt: expect.stringContaining(prompt),
    }]);
    return;
  }
  const cli = await requester.actionsFromAccountCli();
  const options = chosenBy === 'service' ? { connectedServices } : {};
  const prompt = 'Use the chosen OpenAI key.';
  const sessionId = await turn(cli, options, prompt);
  expect(payments.slice(1)).toEqual([{ credential: `Bearer ${sharedKey}`, model: modelId, prompt }]);

  expect(await send('session.stop', { sessionId })).toMatchObject({ ok: true });
  await worker.restart();
  const reopenPrompt = 'Keep paying with the chosen key after reopening.';
  await say(sessionId, reopenPrompt, `${reply} ${reopenPrompt}`);
  expect(payments.slice(1)).toEqual([
    { credential: `Bearer ${sharedKey}`, model: modelId, prompt },
    { credential: `Bearer ${sharedKey}`, model: modelId, prompt: reopenPrompt },
  ]);

  const selectingModel = (named: string) => ({ v: 2, updatedAt: Date.now(),
    ref: { source: 'native', agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: named } });
  const namedPrompt = 'Use the chosen OpenAI key for this model.';
  await turn(cli, { ...options, modelSelection: selectingModel(modelId) }, namedPrompt);
  expect(payments.at(-1)).toEqual({ credential: `Bearer ${sharedKey}`, model: modelId, prompt: namedPrompt });

  const invalidModel = await joinSessionStart(requester, worker.target.serverId,
    await cli.execute('session.spawn_new', { ...common, ...options, modelSelection: selectingModel('not-offered') }));
  expect(invalidModel, JSON.stringify(invalidModel)).toMatchObject({ ok: false });
  await action(custodian, 'teams.credentials.audience.set', {
    resourceId: resource.id, expectedRevision: resource.revision,
    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
  });
  const withdrawn = await joinSessionStart(requester, worker.target.serverId,
    await cli.execute('session.spawn_new', { ...common, ...options }));
  expect(withdrawn, JSON.stringify(withdrawn)).toMatchObject({ ok: false,
    errorCode: 'session_team_credential_binding_rejected', details: { reason: 'access_removed' },
    error: 'You no longer have access to this shared model. Choose another model.' });
  expect(payments).toHaveLength(4);
});
