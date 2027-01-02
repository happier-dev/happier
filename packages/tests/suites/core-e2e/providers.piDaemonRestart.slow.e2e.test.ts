import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { AccountEncryptionCurrentnessResponseSchema, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { repoRootDir } from '../../src/testkit/paths';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { enrollAtAppSignIn } from '../../src/testkit/enrollAtAppSignIn';
import { serializeSessionModelSelection } from '@happier-dev/protocol/providers';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type DaemonState } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { waitForAssistantMessageContaining } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

/** Oh My Pi is not installed in this lane. Its stand-in loads the Provider extension Happier wrote and calls that Provider. */
async function installOhMyPiBoundary(dir: string): Promise<string> {
  const script = join(dir, 'omp.mjs');
  await writeFile(script, `#!${process.execPath}
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
if (process.argv.includes('--version')) { console.log('19.8.14'); process.exit(0); }
if (process.argv.includes('--help')) { console.log('omp acp'); process.exit(0); }
const arg = flag => { const i = process.argv.indexOf(flag); return i < 0 ? undefined : process.argv[i + 1]; };
const providers = new Map();
const extension = await import(pathToFileURL(arg('--extension')).href);
await extension.default({ registerProvider: (name, config) => providers.set(name, config), on: () => {} });
let selected = arg('--model');
const sessionId = 'restart-fixture-native-session';
const configOptions = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: selected,
  options: [{ value: selected, name: 'Test model' }] }];
const send = item => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...item }) + '\\n');
async function infer(prompt) {
  const slash = selected.indexOf('/');
  const provider = providers.get(selected.slice(0, slash));
  const model = provider.models.find(({ id }) => id === selected.slice(slash + 1));
  if (provider.api !== 'openai-completions' || !model) throw new Error('Unexpected Provider registration');
  const response = await fetch(provider.baseUrl + '/chat/completions', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env[provider.apiKey] },
    body: JSON.stringify({ model: model.id, messages: [{ role: 'user', content: prompt }] }) });
  if (!response.ok) throw new Error('Provider returned HTTP ' + response.status);
  return (await response.json()).choices[0].message.content;
}
createInterface({ input: process.stdin }).on('line', async line => {
  const request = JSON.parse(line);
  if (request.id === undefined || request.method === undefined) return;
  const respond = result => send({ id: request.id, result });
  if (request.method === 'initialize') return respond({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (request.method === 'session/new') return respond({ sessionId, configOptions: configOptions() });
  if (request.method === 'session/set_config_option' && request.params.configId === 'model') selected = request.params.value;
  if (request.method === 'session/load' || request.method === 'session/set_config_option') return respond({ configOptions: configOptions() });
  if (request.method !== 'session/prompt') return respond({});
  try {
    const text = await infer(request.params.prompt.filter(part => part.type === 'text').map(part => part.text).join('\\n'));
    send({ method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    respond({ stopReason: 'end_turn' });
  } catch (error) { send({ id: request.id, error: { code: -32603, message: String(error) } }); }
});
`, { mode: 0o755 });
  if (process.platform !== 'win32') return script;
  const executable = join(dir, 'omp.cmd');
  await writeFile(executable, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  return executable;
}

it.each([
  { agent: 'pi', endpoint: 'cliproxyapi-openai-chat', executableVariable: 'HAPPIER_PI_PATH', scenario: 'profile' },
  { agent: 'pi', endpoint: 'cliproxyapi-openai-chat', executableVariable: 'HAPPIER_PI_PATH', scenario: 'withdrawn' },
  { agent: 'pi', endpoint: 'cliproxyapi-openai-chat', executableVariable: 'HAPPIER_PI_PATH', scenario: 'pool' },
  { agent: 'pi', endpoint: 'cliproxyapi-openai-chat', executableVariable: 'HAPPIER_PI_PATH', scenario: 'guest' },
  { agent: 'pi', endpoint: 'cliproxyapi-openai-chat', executableVariable: 'HAPPIER_PI_PATH', scenario: 'model-switch' },
  { agent: 'claude', endpoint: 'cliproxyapi-anthropic', executableVariable: 'HAPPIER_CLAUDE_PATH', scenario: 'profile' },
  { agent: 'ohmypi', endpoint: 'cliproxyapi-openai-chat', executableVariable: 'HAPPIER_OHMYPI_PATH', scenario: 'profile' },
] as const)('keeps a $agent connected-account Session through a daemon restart ($scenario)', async ({
  agent, endpoint, executableVariable, scenario,
}) => {
  const testDir = createRunDirs({ runLabel: 'provider-daemon-restart' }).testDir(`${agent}-${scenario}`);
  const model = 'standin-1';
  const replacementModel = 'standin-2';
  const key = 'sk-or-v1-restart-fixture';
  const backupKey = 'sk-or-v1-restart-backup-fixture';
  const ownerKey = 'sk-or-v1-restart-computer-owner';
  const fingerprint = (credential: string) => 'sha256:' + createHash('sha256').update(credential).digest('hex');
  const acceptedFingerprints = [key, backupKey].map(fingerprint);
  const vendor = await startConnectedAccountTlsRecordingProxy({
    additionalDnsNames: ['openrouter.ai'],
    pinnedHttpsHost: 'openrouter.ai',
    responseForRequest(request) {
      if (request.connectTarget !== 'openrouter.ai:443' || !acceptedFingerprints.includes(request.authorizationFingerprint ?? '')) {
        return { statusCode: 401, body: { error: { message: 'Unexpected vendor or account' } } };
      }
      if (request.method === 'GET' && request.path === '/api/v1/key') {
        return { statusCode: 200, body: { data: { usage: 0, limit: 100 } } };
      }
      if (request.method === 'GET' && request.path.startsWith('/api/v1/models')) {
        return { statusCode: 200, body: { data: [model, replacementModel].map(id => ({ id, name: id, context_length: 128000 })) } };
      }
      if (request.method !== 'POST' || request.path !== '/api/v1/chat/completions') {
        return { statusCode: 404, body: { error: { message: 'Unexpected endpoint' } } };
      }
      const { model: requestedModel, messages, stream } = JSON.parse(request.body);
      const prompt = [...messages].reverse().find(message => message.role === 'user')?.content;
      const marker = typeof prompt === 'string' ? prompt : JSON.stringify(prompt);
      const turn = ['after-restart', 'after-switch', 'before-restart'].find(candidate => marker?.includes(candidate));
      if (stream !== true) {
        return { statusCode: 200, body: { id: 'restart-test', created: 1, model: requestedModel, object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: `Vendor replied to ${turn}` }, finish_reason: 'stop' }] } };
      }
      const rawBody = [[{ role: 'assistant', content: `Vendor replied to ${turn}` }, null], [{}, 'stop']].map(([delta, finish]) =>
        `data: ${JSON.stringify({ id: 'restart-test', created: 1, model: requestedModel,
          object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`).join('')
        + 'data: [DONE]\n\n';
      return { statusCode: 200, body: null, headers: { 'content-type': 'text/event-stream' }, rawBody };
    },
  });
  onTestFinished(async () => {
    await vendor.stop();
    await writeFile(join(testDir, 'vendor-requests.json'), JSON.stringify({
      connectTargets: vendor.connectTargets(),
      requests: vendor.entries().map(({ method, path, authorizationFingerprint }) => ({ method, path, authorizationFingerprint })),
    }), 'utf8');
  });

  const signedInApp = scenario === 'guest' || scenario === 'model-switch';
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite',
    ...(!signedInApp ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    ...(!signedInApp ? { personActionSurface: 'coreAction' as const } : {}),
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      ...(signedInApp ? {} : {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      }),
    },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', signedInApp ? undefined : { encryptionMode: 'plain' });
  const guest = scenario === 'guest' ? await fixture.createAccount('guest', { encryption: 'predecessor' }) : null;
  const account = guest ?? owner;
  if (signedInApp) {
    onTestFinished(installPersonFirstUseAnswerBoundary());
    onTestFinished(installPersonTransientConfirmationBoundary());
    await enrollAtAppSignIn(fixture.server.baseUrl, account);
    const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
      join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/openrouter.json'),
    ));
    onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
      packageName: '@happier-dev/plugins-openrouter', packageVersion: manifest.version, manifest, artifactGraphs: [],
    })]));
    await fixture.claimHomeOwner(owner);
  }
  if (guest) {
    const team = await owner.executeAsPerson('teams.create', { v: 1, name: 'Shared computer',
      initialOwnerAccountId: await fetchAccountId(fixture.server.baseUrl, owner.auth.token), requestKey: randomUUID() });
    if (!team.ok) throw new Error(JSON.stringify(team));
    const { id: teamId } = TeamCreationResultV1Schema.parse(team.result);
    const member = await owner.executeAsPerson('teams.members.add', { v: 1, teamId,
      accountId: await fetchAccountId(fixture.server.baseUrl, guest.auth.token), role: 'member', historyAccess: 'all_existing' });
    expect(member, JSON.stringify(member)).toMatchObject({ ok: true });
  }
  const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
  const profileId = 'restart-fixture';
  const agentTargetKey = `agent:happier.agent.${agent}/${agent}`;
  const purpose = { consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, purpose: 'openrouter-upstream' };
  async function saveAccount(person: typeof account, accountId: string, credential: string) {
    const { token } = person.credentials;
    const ref = { service, accountId };
    const payload = { v: 1 as const, values: { token: credential } };
    const content = signedInApp ? await (async () => {
      const currentness = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
        new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, fixture.server.baseUrl).href,
        { headers: { authorization: `Bearer ${token}` } },
      )).data);
      const material = resolveCliAccountScopedCryptoMaterial(person.credentials);
      if (currentness.mode !== 'e2ee' || !material) throw new Error('Guest fixture requires an encrypted Account');
      return sealQualifiedConnectedAccountContentEnvelope({
        writePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }),
        kind: 'credential', accountMode: currentness.mode, material, randomBytes,
        payload: projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'token', payload, metadata: {}, now: Date.now() }),
      });
    })() : { t: 'plain' as const, v: payload };
    const saved = await fetchJson<{ credentialRevision?: string }>(`${fixture.server.baseUrl}/v4/connect/qualified/credential`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ref, authenticationModeId: 'token', expectedCredentialRevision: null, content,
        metadata: {},
      }),
    });
    expect(saved).toMatchObject({ status: 200, data: { success: true } });
    return saved.data?.credentialRevision;
  }
  const credentialRevision = await saveAccount(account, profileId, key);
  if (guest) await saveAccount(owner, profileId, ownerKey);
  const group = { service, groupId: 'restart-pool' };
  const backupProfile = 'restart-backup';
  const requestAsAccount = async <T>(path: string, method: 'POST' | 'DELETE', body?: unknown) =>
    await fetchJson<T>(`${fixture.server.baseUrl}/v4/connect/qualified/${path}`, {
      method,
      headers: { authorization: `Bearer ${account.auth.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const groupMutation = async (path: string, body: unknown) => {
    const result = await requestAsAccount<{ group: unknown }>(path, 'POST', body);
    expect(result.status, JSON.stringify(result.data)).toBe(200);
    return QualifiedConnectedAccountGroupV4Schema.parse(result.data?.group);
  };
  let pool: Awaited<ReturnType<typeof groupMutation>> | undefined;
  const updatePool = async (path: 'members' | 'active-account', connectedAccountId: string) => {
    if (!pool) throw new Error('Pool must exist');
    pool = await groupMutation(`group/${path}`, {
      group, connectedAccountId, expectedGeneration: pool.generation,
      expectedIncarnation: pool.incarnation, expectedRuntimeStateRevision: pool.runtimeStateRevision,
    });
  };
  if (scenario === 'pool') {
    await saveAccount(account, backupProfile, backupKey);
    pool = await groupMutation('groups', { service, group: { groupId: group.groupId } });
    await updatePool('members', profileId);
    await updatePool('members', backupProfile);
    await updatePool('active-account', profileId);
  }
  const connectedServices = { v: 2, bindingsByServiceId: {
    [`${service.pluginId}/${service.localId}`]: scenario === 'pool'
      ? { source: 'connected', selection: 'group', groupId: group.groupId }
      : { source: 'connected', selection: 'profile', profileId },
  } } as const;
  const modelSelection = { v: 2, updatedAt: Date.now(),
    ref: { source: 'connected_account', agentTargetKey, modelId: model, purpose, endpointTemplateId: endpoint },
  } satisfies SessionModelSelectionV2;

  const preload = await writeConnectedAccountTlsProxyPreload(
    testDir, vendor, ['openrouter.ai'], 'happier-cliproxyapi-managed',
  );
  const executable = agent === 'claude'
    ? (await createIsolatedFakeClaudeControlShim({ testDir, scenario: 'provider-inference', captureEnvironmentKeys: [], logFullStdin: false })).executablePath
    : agent === 'ohmypi' ? await installOhMyPiBoundary(testDir) : process.env[executableVariable];
  const daemonOptions = {
    preserveRuntimeOnRestart: true,
    env: {
      ...(executable ? { [executableVariable]: executable } : {}),
      NODE_OPTIONS: `${fixture.sourceOptions} --import ${preload}`,
      HTTPS_PROXY: vendor.url, https_proxy: vendor.url, HTTP_PROXY: vendor.url, http_proxy: vendor.url,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
      SSL_CERT_FILE: vendor.caCertPath, NODE_EXTRA_CA_CERTS: vendor.caCertPath, NODE_USE_ENV_PROXY: '1',
    },
  };
  const machine = await fixture.enrollDaemon(owner, daemonOptions);
  if (guest) {
    const grant = await owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target, level: 'admin', accessClass: 'full',
      principal: { kind: 'account', accountId: await fetchAccountId(fixture.server.baseUrl, guest.auth.token) },
    });
    expect(grant, JSON.stringify(grant)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const prepared = await owner.executeAsPerson('machines.access.prepareKeys', machine.target);
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: { kind: 'prepared' } });
  }
  const catalogMachine = guest ? await fixture.enrollDaemon(guest, daemonOptions) : machine;
  if (!guest) {
    const refresh = await account.executeReviewed('providers.models.refresh', {
      machineId: catalogMachine.target.machineId, agentTargetKey, forceRefresh: true,
      ...(scenario === 'pool' ? { connectedServices } : {
        sourceCatalog: true, connectedAccountTarget: { kind: 'account', account: { service, accountId: profileId } },
      }),
      connectedAccountSourcePurpose: purpose,
    }, { presentUserConfirmation: { actionId: 'providers.models.refresh' } });
    expect(refresh, JSON.stringify(refresh)).toMatchObject({ ok: true, result: { status: 'success' } });
  }
  const launch = await resolveCliTestLaunchSpec({ testDir, env: machine.cliEnv }, { preferSourceEntrypoint: true });
  onTestFinished(() => launch.cleanup?.());
  async function startTerminalSession(): Promise<string> {
    const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
    const terminal = spawn(launch.command, [
      ...launch.args, agent,
      '--model-selection-v1', serializeSessionModelSelection(modelSelection),
      '--auth-json', JSON.stringify(connectedServices),
      '--permission-mode', 'yolo',
    ], {
      cwd: machine.workspaceDir, name: 'xterm-256color', cols: 110, rows: 35,
      env: Object.fromEntries(Object.entries({ ...machine.cliEnv, ...launch.env }).filter(([, value]) => value !== undefined)),
    });
    let screen = '';
    let terminalExit: number | undefined;
    terminal.onData(chunk => { screen += chunk; });
    terminal.onExit(({ exitCode }) => { terminalExit = exitCode; });
    onTestFinished(async () => {
      if (terminalExit === undefined) terminal.kill();
      await writeFile(join(testDir, 'terminal.log'), screen, 'utf8');
    });
    let observedSessionId: string | undefined;
    await waitFor(async () => {
      if (terminalExit !== undefined) return true;
      const { sessions } = await fetchSessionsV2(fixture.server.baseUrl, account.auth.token);
      observedSessionId = sessions[0]?.id;
      return observedSessionId !== undefined;
    }, { timeoutMs: 120_000, context: `terminal-created ${agent} session` });
    if (terminalExit !== undefined) throw new Error(`${agent} terminal exited with ${terminalExit}: ${screen}`);
    if (!observedSessionId) throw new Error(`Missing ${agent} session`);
    return observedSessionId;
  }

  async function startDaemonSession(): Promise<string> {
    const daemon = machine.daemon.state;
    const started = await daemonControlPostJson<{ success?: boolean; sessionId?: string }>({
      port: daemon.httpPort, controlToken: daemon.controlToken, path: '/spawn-session',
      body: { directory: machine.workspaceDir, agent, terminal: { mode: 'plain' },
        permissionMode: 'read-only', connectedServices, modelSelection },
    });
    if (started.status !== 200 || !started.data.success || !started.data.sessionId) {
      throw new Error(`Session start: ${JSON.stringify(started)}`);
    }
    return started.data.sessionId;
  }

  const sessionId = guest ? await account.withPersonActionClient(async execute => {
    const listed = await execute('providers.models.projection', {
      machineId: catalogMachine.target.machineId, agentTargetKey, mode: 'picker', connectedServices,
    });
    if (!listed.ok) throw new Error(JSON.stringify(listed));
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(listed.result);
    if (projection.status !== 'success') throw new Error(JSON.stringify(projection.error));
    const picked = projection.groups.flatMap(group => group.rows).find(row =>
      'source' in row.ref && row.ref.source === 'connected_account' && row.ref.modelId === model);
    if (!picked) throw new Error('The account did not list the test model');
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', {
        creationKey: randomUUID(), executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.pi },
        terminal: { mode: 'plain' }, permissionMode: 'read-only', approvalProfileId: null,
        connectedServices, modelSelection: { v: 2, updatedAt: Date.now(), ref: picked.ref },
      }));
    const spawn = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : null;
    if (spawn?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    return spawn.sessionId;
  }) : scenario === 'model-switch' ? await startDaemonSession() : await startTerminalSession();

  async function trackedPid(daemon: DaemonState): Promise<number> {
    let pid: number | undefined;
    await waitFor(async () => {
      const listed = await daemonControlPostJson<{ children?: Array<{ happySessionId: string; pid: number }> }>({
        port: daemon.httpPort, controlToken: daemon.controlToken, path: '/list',
      });
      pid = listed.data?.children?.find(child => child.happySessionId === sessionId)?.pid;
      return listed.status === 200 && pid !== undefined;
    }, { timeoutMs: 30_000, context: 'tracked terminal runner' });
    if (pid === undefined) throw new Error('Missing tracked terminal runner');
    return pid;
  }

  async function sendTerminalMessage(prompt: string) {
    return await runCliJson({
      testDir, cliHomeDir: machine.homeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
      env: machine.cliEnv, label: prompt, args: ['session', 'send', sessionId, prompt, '--wait', '--timeout', '45', '--json'],
      acceptedExitCodes: [1], cliLaunchSpec: launch,
    });
  }

  async function answer(prompt: string) {
    if (signedInApp) {
      const crypto = await account.readSessionCrypto(sessionId);
      if (!crypto.selectedSecret) throw new Error('Missing Session content key');
      await account.withPersonActionClient(async execute => {
        const sent = await execute('session.message.send', { sessionId, message: prompt, reply: 'none' });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      });
      await waitForAssistantMessageContaining({
        baseUrl: fixture.server.baseUrl, token: account.auth.token, sessionId, secret: crypto.selectedSecret,
        encryptionVariant: crypto.selectedUsesDataKeyVariant ? 'dataKey' : 'legacy',
        requiredSubstring: `Vendor replied to ${prompt}`, timeoutMs: 45_000,
      });
      return;
    }
    const command = await sendTerminalMessage(prompt);
    expect(command, JSON.stringify(command)).toMatchObject({ ok: true, kind: 'session_send', data: { status: 'replied' } });
  }

  const inference = () => vendor.entries().filter(request => request.method === 'POST' && request.path === '/api/v1/chat/completions');
  const assertInference = (requests: ReturnType<typeof inference>, prompt: string, expectedKey = key, expectedModel = model) => {
    expect(requests.some(request => request.body.includes(prompt))).toBe(true);
    for (const request of requests) {
      expect(request.authorizationFingerprint).toBe(fingerprint(expectedKey));
      expect(JSON.parse(request.body).model).toBe(expectedModel);
    }
  };

  await answer('before-restart');
  const before = inference();
  assertInference(before, 'before-restart');
  if (scenario === 'model-switch') {
    await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId))
      .latestTurnStatus === 'completed', { timeoutMs: 30_000, context: 'the first turn completes before switching' });
    const actionId = 'session.runtime.refresh';
    const switched = await account.withPersonActionClient(execute => execute(actionId, {
      sessionId, machineId: machine.target.machineId, mode: 'force_current_cli',
      connectedAccountModel: { modelRef: { ...modelSelection.ref, modelId: replacementModel },
        binding: { purpose, target: { kind: 'account', account: { service, accountId: profileId } } } },
    }, { defaultSessionId: sessionId }));
    expect(switched, JSON.stringify(switched)).toMatchObject({ ok: true, result: { status: 'restarted' } });
    const beforeSwitchTurn = inference().length;
    await answer('after-switch');
    assertInference(inference().slice(beforeSwitchTurn), 'after-switch', key, replacementModel);
  }
  const original = machine.daemon.state;
  const runnerPid = await trackedPid(original);
  const exited = once(machine.daemon.proc.child, 'exit');
  const stopped = await daemonControlPostJson({
    port: original.httpPort, controlToken: original.controlToken, path: '/stop', body: { stopSessions: false },
  });
  expect(stopped.status).toBe(200);
  expect(await exited).toEqual([0, null]);
  if (scenario === 'pool') await updatePool('active-account', backupProfile);
  if (scenario === 'withdrawn') {
    if (!credentialRevision) throw new Error('Missing credential revision');
    const deletion = await requestAsAccount(`credential?${new URLSearchParams({
      ref: JSON.stringify({ service, accountId: profileId }), expectedCredentialRevision: credentialRevision,
      cleanupGroupReferences: 'false', emergencyRevoke: 'true',
    })}`, 'DELETE');
    expect(deletion.status, JSON.stringify(deletion.data)).toBe(200);
  }
  const replacement = await startTestDaemon({
    testDir, happyHomeDir: machine.homeDir, env: machine.cliEnv, requireMachineControlReady: true,
  });
  onTestFinished(() => replacement.stop());
  expect(replacement.state.pid).not.toBe(original.pid);
  expect(await trackedPid(replacement.state)).toBe(runnerPid);
  if (scenario === 'withdrawn') {
    const refused = await sendTerminalMessage('after-restart');
    expect(refused, JSON.stringify(refused)).toMatchObject({
      ok: false, error: { code: 'session_input_turn_failed' },
    });
    expect(JSON.stringify(refused)).toMatch(/connected_service_credential_reconnect_required|provider_authorization_changed/);
    expect(inference()).toHaveLength(before.length);
    return;
  }
  const beforeLastTurn = inference().length;
  await answer('after-restart');
  assertInference(inference().slice(beforeLastTurn), 'after-restart',
    scenario === 'pool' ? backupKey : key, scenario === 'model-switch' ? replacementModel : model);
});
