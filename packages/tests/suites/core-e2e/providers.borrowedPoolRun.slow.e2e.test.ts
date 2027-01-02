import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { resolveAgentCliManagedCommandPathForRuntime } from '@happier-dev/cli-common/agents';
import { CLI_BINARY_TARGETS, execOrThrow, resolveCurrentBinaryTarget, resolvePnpmCommand,
  stageCliProxyApiManagedRuntime } from '@happier-dev/cli-common/componentArtifacts';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountGroupV4Schema, readActiveSharedPoolMemberV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readCurrentContributionRegistry } from '../../../../apps/cli/src/agent/catalog/snapshot';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { resolveAgentCliRuntimeSpecForLookupId } from '../../../../apps/cli/src/packagedRuntime/managedTools/requireAgentCliCommand';
import { projectManagedProviderBrokerApplication } from '../../../../apps/cli/src/providers/broker/applicationProjection';
import { writeExecutableShim } from '../../../../apps/cli/src/testkit/fs/executableShim';
import { sessionExecutionRunGet } from '../../../../apps/ui/sources/sync/ops/sessionExecutionRuns';
import { buildExecutionRunActionDraftInputForUi } from '../../../../apps/ui/sources/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { resolveRowlessExecutionRunStartOptions } from '../../../../apps/ui/sources/components/sessions/runs/launcher/resolveRowlessExecutionRunStartOptions';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { resolveExecutionRunNotifyParentDefaultV1 } from '@happier-dev/protocol/execution/runs/executionRunNotifyParentDefaultV1';

const run = createRunDirs({ runLabel: 'providers-borrowed-pool-run' });
const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
const purpose = { consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, purpose: 'openrouter-upstream' };
const modelId = 'standin-1';
const upstreamReply = 'The lender model answered the attached Run.';
const fingerprint = (credential: string) => 'sha256:' + createHash('sha256').update(credential).digest('hex');
type Account = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;

async function action(execute: Account['executeAsPerson'], actionId: ActionId, input: unknown) {
  const result = await execute(actionId, input, { presentUserConfirmation: { actionId } });
  if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
  return result.result;
}

async function prepareInstalledPi(testDir: string): Promise<NodeJS.ProcessEnv> {
  const requirePi = createRequire(join(repoRootDir(), 'packages', 'plugins', 'pi', 'package.json'));
  const piAlias = 'pi-coding-agent-180';
  const piCli = requirePi.resolve.paths(piAlias)?.map(directory =>
    join(directory, piAlias, 'dist', 'bundle', 'cli.js')).find(existsSync);
  if (!piCli) throw new Error('The Pi 1.8.0 workspace dependency is required for this real-agent test.');

  // Publish the installed Pi in the normal managed tool layout so member
  // inventory and launch can find it through the same admission as a managed install.
  const toolsEnv = { HAPPIER_MANAGED_TOOLS_ROOT: join(testDir, 'managed-tools') };
  const path = resolveAgentCliManagedCommandPathForRuntime(resolveAgentCliRuntimeSpecForLookupId('pi'),
    { processEnv: toolsEnv });
  const shellArgument = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const argv = [process.execPath, piCli];
  await writeExecutableShim({
    dir: dirname(path), fileName: basename(path),
    contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${piCli}" %*\r\n`
      : `#!/bin/sh\nexec ${argv.map(shellArgument).join(' ')} "$@"\n`,
  });
  return { ...toolsEnv, HAPPIER_PI_PATH: path };
}

it.each([
  { agent: 'pi', accessClass: 'full', protocol: 'openai-chat', endpointTemplateId: 'cliproxyapi-openai-chat' },
  { agent: 'pi', accessClass: 'restricted', protocol: 'openai-chat', endpointTemplateId: 'cliproxyapi-openai-chat' },
  { agent: 'codex', accessClass: 'restricted', protocol: 'openai-responses', endpointTemplateId: 'cliproxyapi-openai-responses' },
  { agent: 'claude', accessClass: 'restricted', protocol: 'anthropic', endpointTemplateId: 'cliproxyapi-anthropic' },
] as const)('uses the requester’s borrowed pool model for a $agent Run on a $accessClass computer', async ({
  agent, accessClass, protocol, endpointTemplateId,
}) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(`${agent}-${accessClass}`);
  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agent] } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const agentEnv: NodeJS.ProcessEnv = agent === 'pi' ? await prepareInstalledPi(testDir) : {};
  if (agent === 'codex') {
    const executable = await writeFakeCodexAppServerScript({
      dir: testDir, requestLogPath: join(testDir, 'codex-requests.jsonl'), answerFromConfiguredResponses: true,
    });
    Object.assign(agentEnv, { HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable,
      HAPPIER_CODEX_BACKEND_MODE: 'appServer' });
  }
  if (agent === 'claude') {
    const { executablePath } = await createIsolatedFakeClaudeControlShim({
      testDir, scenario: 'provider-inference', captureEnvironmentKeys: [], logFullStdin: false,
    });
    agentEnv.HAPPIER_CLAUDE_PATH = executablePath;
  }
  const lenderKey = `sk-or-v1-lender-${randomUUID()}`;
  const machineOwnerKey = `sk-or-v1-machine-owner-${randomUUID()}`;
  const parentPrompt = `Confirm the parent’s borrowed model. ${randomUUID()}`;
  const childPrompt = `Reply to this attached Run with a single sentence. ${randomUUID()}`;
  const vendor = await startConnectedAccountTlsRecordingProxy({ additionalDnsNames: ['openrouter.ai'], pinnedHttpsHost: 'openrouter.ai',
    responseForRequest(request) {
      if (request.connectTarget !== 'openrouter.ai:443' || request.authorizationFingerprint !== fingerprint(lenderKey)) {
        return { statusCode: 401, body: { error: { message: 'Unexpected vendor credential' } } };
      }
      if (request.method === 'GET' && request.path === '/api/v1/key') {
        return { statusCode: 200, body: { data: { usage: 0, limit: 100 } } };
      }
      if (request.method === 'GET' && request.path.startsWith('/api/v1/models')) {
        return { statusCode: 200, body: { data: [{ id: modelId, name: modelId, context_length: 128000 }] } };
      }
      if (request.method !== 'POST' || request.path !== '/api/v1/chat/completions') {
        return { statusCode: 404, body: { error: { message: 'Unexpected inference endpoint' } } };
      }
      const completion = { id: 'borrowed-run', created: 1, model: modelId };
      const body = JSON.parse(request.body) as { model: string; stream?: boolean };
      if (body.model !== modelId) return { statusCode: 400, body: { error: { message: 'Unexpected inference model' } } };
      if (!body.stream) return { statusCode: 200, body: { ...completion, object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: upstreamReply }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 } } };
      const chunks = [
        { index: 0, delta: { role: 'assistant', content: upstreamReply }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: 'stop' },
      ];
      return { statusCode: 200, body: null, headers: { 'content-type': 'text/event-stream' },
        rawBody: chunks.map(choice => `data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [choice] })}\n\n`).join('')
          + 'data: [DONE]\n\n' };
    },
  });
  onTestFinished(() => vendor.stop());

  await stageCliProxyApiManagedRuntime({ repoRoot: repoRootDir(), payloadDir: join(repoRootDir(), 'apps', 'cli'),
    target: resolveCurrentBinaryTarget({ availableTargets: CLI_BINARY_TARGETS }), pnpm: resolvePnpmCommand(), runCommand: execOrThrow });
  const { addonPath } = await ensureProductionIrohNodeAddon({ testDir });
  for (const app of ['cli', 'server']) {
    stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: join(repoRootDir(), 'apps', app) });
  }
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: {
    HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
  } });
  onTestFinished(() => fixture.stop());
  const { baseUrl } = fixture.server;
  const lender = await fixture.createAccount('lender');
  const machineOwner = await fixture.createAccount('computer-owner');
  const requester = await fixture.createAccount('requester');
  const [lenderId, ownerId, requesterId] = await Promise.all([lender, machineOwner, requester].map(account => fetchAccountId(baseUrl, account.auth.token)));
  expect(new Set([lenderId, ownerId, requesterId]).size).toBe(3);
  await setUsername(baseUrl, machineOwner.auth.token, 'computer_owner');
  await setUsername(baseUrl, requester.auth.token, 'pool_requester');
  await addFriend(baseUrl, machineOwner.auth.token, requesterId);
  await addFriend(baseUrl, requester.auth.token, ownerId);
  expect((await fixture.claimHomeOwner(lender)).result.status).toBe('claimed');
  const { id: teamId } = TeamCreationResultV1Schema.parse(await action(lender.execute, 'teams.create', {
    v: 1, name: 'Borrowed Run model', initialOwnerAccountId: lenderId, requestKey: randomUUID(),
  }));
  TeamMembershipAdmissionV1Schema.parse(await action(lender.execute, 'teams.members.add', {
    v: 1, teamId, accountId: requesterId, role: 'member', historyAccess: 'all_existing',
  }));

  const preload = await writeConnectedAccountTlsProxyPreload(testDir, vendor, ['openrouter.ai'], 'happier-cliproxyapi-managed');
  const daemon = { env: {
    ...agentEnv,
    NODE_OPTIONS: `${fixture.sourceOptions} --import ${preload}`,
    HTTPS_PROXY: vendor.url, https_proxy: vendor.url, HTTP_PROXY: vendor.url, http_proxy: vendor.url,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    SSL_CERT_FILE: vendor.caCertPath, NODE_EXTRA_CA_CERTS: vendor.caCertPath, NODE_USE_ENV_PROXY: '1',
  } };
  const [broker, machine, catalogMachine] = await Promise.all([
    fixture.enrollDaemon(lender, daemon), fixture.enrollDaemon(machineOwner, daemon), fixture.enrollDaemon(requester, daemon),
  ]);
  expect(await action(machineOwner.executeAsPerson, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass, principal: { kind: 'account', accountId: requesterId },
  })).toMatchObject({ kind: 'saved' });
  expect(await action(machineOwner.executeAsPerson, 'machines.access.prepareKeys', machine.target)).toMatchObject({ kind: 'prepared' });

  const qualifiedPost = async <T>(account: Account, path: string, body: unknown) => {
    const result = await fetchJson<T>(`${baseUrl}/v4/connect/qualified/${path}`, { method: 'POST',
      headers: { authorization: `Bearer ${account.auth.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(result.status, `Qualified Connected Account ${path}: ${JSON.stringify(result.data)}`).toBe(200);
    return result.data;
  };
  const profileId = 'openrouter-fixture';
  async function saveAccount(account: Account, key: string) {
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
      new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, baseUrl).href, { headers: { authorization: `Bearer ${account.auth.token}` } },
    )).data);
    const material = resolveCliAccountScopedCryptoMaterial(account.credentials);
    if (currentness.mode !== 'e2ee' || !material) throw new Error('Missing fixture Account content material');
    const ref = { service, accountId: profileId };
    const metadata = { scopes: [] as string[] };
    const authenticationModeId = 'token';
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId, metadata,
      payload: { v: 1, values: { token: key } }, now: Date.now() });
    const content = sealQualifiedConnectedAccountContentEnvelope({
      writePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }),
      kind: 'credential', accountMode: currentness.mode, material, payload, randomBytes,
    });
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await qualifiedPost(account, 'credential', {
      ref, authenticationModeId, expectedCredentialRevision: null, content, metadata,
    }));
  }
  await saveAccount(lender, lenderKey);
  await saveAccount(machineOwner, machineOwnerKey);
  const resourceId = randomUUID();
  const candidate = TeamCredentialSourceCandidateListOutputV1Schema.parse(await action(lender.execute, 'teams.credentials.sources.list', { teamId }))
    .candidates.find(row => row.source.kind === 'connected_account' && row.source.target.account.accountId === profileId);
  if (candidate?.source.kind !== 'connected_account') throw new Error('Missing lender’s shareable OpenRouter account');
  TeamCredentialCreateActionOutputV1Schema.parse(await action(lender.execute, 'teams.credentials.create', {
    teamId, resourceId, displayName: 'Lender OpenRouter', source: { ...candidate.source, providerPurpose: purpose },
    deliveryPolicy: { preferredAllowedModes: ['brokered'] }, brokerPlacement: { kind: 'machine', machineId: broker.target.machineId },
    sessionUsePolicy: 'personal_allowed', requestPolicy: null, allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
  }));

  const groupId = 'borrowed-pool';
  const updatePool = async (account: Account, path: string, body: unknown) => QualifiedConnectedAccountGroupV4Schema.parse(
    (await qualifiedPost<{ group: unknown }>(account, path, body))?.group,
  );
  const poolFence = (pool: Awaited<ReturnType<typeof updatePool>>) => ({ group: pool.ref, expectedGeneration: pool.generation,
    expectedIncarnation: pool.incarnation, expectedRuntimeStateRevision: pool.runtimeStateRevision });
  const ownerPool = await updatePool(machineOwner, 'groups', { service, group: { groupId } });
  expect((await updatePool(machineOwner, 'group/members', { ...poolFence(ownerPool), connectedAccountId: profileId })).activeConnectedAccountId).toBe(profileId);
  const requesterPool = await updatePool(requester, 'groups', { service, group: { groupId } });
  const pool = await updatePool(requester, 'group/members', { ...poolFence(requesterPool), teamCredential: { teamId, resourceId } });
  expect(readActiveSharedPoolMemberV4(pool)?.teamCredential).toEqual({ teamId, resourceId });
  const connectedServices = { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'group', groupId },
  } } as const;
  const application = projectManagedProviderBrokerApplication({ registry: readCurrentContributionRegistry(),
    implementationIdentity: purpose.consumer, agentTargetKey, protocol, endpointTemplateId });
  if (!application) throw new Error(`Missing ${agent} OpenRouter Provider application`);

  await requester.withPersonActionClient(async (execute, compose, openSession) => {
    let choice: SessionModelRef | null = null;
    await waitFor(async () => {
      const offered = TeamCredentialResourceEntitledPageV1Schema.parse(await action(execute, 'teams.credentials.entitled.list', {
        teamId, resourceId, executionMachineId: machine.target.machineId, application,
      })).resources[0];
      const model = offered?.providerModels.find(row => row.availability === 'available' && row.selection.modelId === modelId);
      if (!model) throw new Error(`Lender catalog not ready: ${JSON.stringify({ readiness: offered?.readiness, rows: offered?.providerModels.map(row => row.availability) })}`);
      const listed = DaemonProviderModelProjectionResponseV1Schema.parse(await action(execute, 'providers.models.projection', {
        machineId: catalogMachine.target.machineId, agentTargetKey, mode: 'picker', connectedServices,
      }));
      if (listed.status !== 'success') throw new Error(`Requester’s pool catalog: ${listed.error.code}`);
      const projected = listed.groups.flatMap(group => group.rows).find(row => 'source' in row.ref && row.ref.source === 'connected_account' && row.ref.modelId === model.selection.modelId);
      if (!projected) throw new Error('The active borrowed pool member did not offer the lender’s model');
      choice = projected.ref;
      return true;
    }, { context: 'requester’s borrowed pool model for this computer', timeoutMs: 60_000 });
    if (!choice) throw new Error('Missing ready pool model');
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      creationKey: randomUUID(), executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget, permissionMode: 'read-only', approvalProfileId: null, terminal: { mode: 'plain' }, connectedServices,
      modelSelection: { v: 2, updatedAt: Date.now(), ref: choice },
    }));
    const parent = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : null;
    if (parent?.type !== 'success') throw new Error(`Borrowed model Session start: ${JSON.stringify(started)}`);
    const { sessionId } = parent;
    const sessionCrypto = await requester.readSessionCrypto(sessionId);
    if (!sessionCrypto.selectedSecret) throw new Error('Missing requester’s Session content key');
    const sentToParent = await compose(sessionId, parentPrompt);
    expect(sentToParent, JSON.stringify(sentToParent)).toMatchObject({ type: 'success' });
    await waitForAssistantMessageContaining({ baseUrl, token: requester.auth.token, sessionId,
      secret: sessionCrypto.selectedSecret, encryptionVariant: sessionCrypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy',
      requiredSubstring: upstreamReply, timeoutMs: 60_000 });
    const parentRequests = vendor.entries().filter(request => request.method === 'POST' && request.body.includes(parentPrompt));
    expect(parentRequests.map(request => request.authorizationFingerprint)).toEqual([fingerprint(lenderKey)]);

    const appDraft = buildExecutionRunActionDraftInputForUi({
      actionId: 'subagents.delegate.start', sessionId, defaultBackendTarget: agentTarget, defaultBackendId: agent,
      instructions: '', extra: { notifyParentOnCompletion: agent !== 'pi' && resolveExecutionRunNotifyParentDefaultV1({
        runClass: 'bounded', accountDefault: false,
      }) },
    });
    if (agent !== 'pi') {
      let opened: Awaited<ReturnType<typeof openSession>> | undefined;
      await waitFor(async () => {
        opened = await openSession(sessionId);
        return true;
      }, { context: 'open the newly created Session in the App' });
      onTestFinished(() => opened?.close());
      const handoffPrompt = `Hand off this task with a short reply. ${randomUUID()}`;
      const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: randomUUID() } as const;
      const handoff = await execute('subagents.delegate.start', { ...appDraft, instructions: handoffPrompt }, {
        defaultSessionId: sessionId, executionRunTargetMachineId: machine.target.machineId,
        executionRunLaunchOrigin: launchOrigin, actionRequestId: launchOrigin.draftCorrelationId,
      });
      const handoffCode = handoff.ok
        ? (handoff.result as { results?: { errorCode?: string }[] }).results?.[0]?.errorCode : handoff.errorCode;
      expect(handoff, handoffCode).toMatchObject({ ok: true, result: { results: [{ ok: true, result: { runId: expect.any(String) } }] } });
      await waitFor(() => {
        const requests = vendor.entries().filter(request => request.method === 'POST' && request.body.includes(handoffPrompt));
        expect(requests.map(request => request.authorizationFingerprint)).toEqual([fingerprint(lenderKey)]);
        return true;
      }, { context: 'borrowed model answering Hand off a task', timeoutMs: 60_000 });
      if (agent === 'codex') {
        const cliPrompt = `Run this task from the terminal. ${randomUUID()}`;
        const cli = await runCliJson({
          testDir, cliHomeDir: catalogMachine.homeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: baseUrl,
          label: 'borrowed-pool-run-start', env: catalogMachine.cliEnv,
          launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1],
          args: ['session', 'run', 'start', sessionId, '--intent', 'delegate', '--agent', agent, '--instructions', cliPrompt, '--json'],
        });
        expect(cli, JSON.stringify(cli.error)).toMatchObject({ ok: true, data: { runId: expect.any(String) } });
        await waitFor(() => {
          const requests = vendor.entries().filter(request => request.method === 'POST' && request.body.includes(cliPrompt));
          expect(requests.map(request => request.authorizationFingerprint)).toEqual([fingerprint(lenderKey)]);
          return true;
        }, { context: 'borrowed model answering session run start', timeoutMs: 60_000 });
      }
      expect(vendor.entries().some(request => request.method === 'POST'
        && request.authorizationFingerprint === fingerprint(machineOwnerKey))).toBe(false);
      return;
    }
    const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: randomUUID() } as const;
    const appStartOptions = resolveRowlessExecutionRunStartOptions({
      choice: { backendTarget: agentTarget, targetKey: agentTargetKey, backendId: 'pi', agentId: 'pi',
        title: 'Pi', disabled: false },
      input: appDraft, conversation: { sessionId, text: childPrompt, localInputId: randomUUID() },
    });
    if (!appStartOptions.ok) throw new Error('App launcher draft unexpectedly refused');
    const startedRun = await execute('execution.run.start', {
      ...appStartOptions.options, display: { title: 'Run with borrowed model' }, launchOrigin,
    }, { defaultSessionId: sessionId, executionRunTargetMachineId: machine.target.machineId,
      executionRunLaunchOrigin: launchOrigin, actionRequestId: launchOrigin.draftCorrelationId, surface: 'ui' });
    if (!startedRun.ok) throw new Error(`Attached Run start: ${JSON.stringify(startedRun)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(startedRun.result);
    const sentToRun = await compose(sessionId, childPrompt, undefined, { kind: 'execution_run', runId });
    expect(sentToRun, JSON.stringify(sentToRun)).toMatchObject({ type: 'success' });
    if (!sentToRun.localId) throw new Error('Pending Run input did not produce its local id');
    const localInputId = sentToRun.localId;
    const attachedRun = await sessionExecutionRunGet(sessionId, { runId, includeStructured: true, waitForInputId: localInputId },
      { serverId: machine.target.serverId });
    if (!('run' in attachedRun)) throw new Error(`Attached Run detail: ${JSON.stringify(attachedRun)}`);
    const { run: child } = attachedRun;
    expect(child, child.error?.code).toMatchObject({
      resolvedSelection: { source: 'inherited', modelId }, inputTurns: { last: { inputIds: [localInputId], state: 'completed' } },
    });
    const inference = vendor.entries().filter(request => request.method === 'POST');
    expect(inference.filter(request => request.body.includes(childPrompt)).map(request => ({ path: request.path,
      credential: request.authorizationFingerprint, model: JSON.parse(request.body).model }))).toEqual([
      { path: '/api/v1/chat/completions', credential: fingerprint(lenderKey), model: modelId },
    ]);
    expect(inference.some(request => request.authorizationFingerprint === fingerprint(machineOwnerKey))).toBe(false);
  });
});
