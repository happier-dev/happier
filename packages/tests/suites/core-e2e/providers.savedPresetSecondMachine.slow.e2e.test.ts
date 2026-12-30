import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { connectUiSignedInActionClient, installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { normalizeCustomProviderTemplateV1, ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import { readProviderRefusalCodeV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { createPersonalSessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { releasedTypedClaudePreset } from '../../src/testkit/releasedClaudePreset';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

// Only the stand-ins see this address, with the vendor calls redirected to the local fixture.
const baseUrl = 'https://1.1.1.1/';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const agents = ['claude', 'codex', 'opencode'] as const;

async function startResponsesVendor(key: string) {
  const requests: { input: string; model: string }[] = [];
  const vendor = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/responses') {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bearer ${key}`) {
      response.writeHead(401).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { input, model } = JSON.parse(body);
    if (typeof input !== 'string' || typeof model !== 'string') {
      response.writeHead(400).end();
      return;
    }
    requests.push({ input, model });
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Synthetic Provider reply' }] }],
    }));
  }).listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>(resolve => { vendor.close(() => resolve()); vendor.closeAllConnections(); }));
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing stand-in vendor address');
  return { requests, url: `http://127.0.0.1:${address.port}/responses` };
}

async function prepareAgentFixtures(testDir: string, responsesFixtureUrl?: string) {
  const claude = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'claude'), scenario: 'echo-user-text', logFullStdin: true,
    captureEnvironmentKeys: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'],
  });
  const codexLog = join(testDir, 'codex-requests.jsonl');
  const codex = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: codexLog, persistThreadRollouts: true,
    answerFromConfiguredResponses: responsesFixtureUrl !== undefined, responsesFixtureUrl,
  });
  const openCodeDir = join(testDir, 'opencode');
  await mkdir(openCodeDir, { recursive: true });
  await writeOpenCodeResponsesBoundary(openCodeDir, {
    keepConversations: true,
    ...(responsesFixtureUrl ? { responsesFixture: { baseUrl, url: responsesFixtureUrl } } : {}),
  });
  return { claude, codexLog, env: {
    HAPPIER_CLAUDE_PATH: claude.executablePath,
    HAPPIER_CODEX_PATH: codex,
    HAPPIER_CODEX_APP_SERVER_BIN: codex,
    HAPPIER_CODEX_BACKEND_MODE: 'appServer',
    CODEX_HOME: join(testDir, 'codex-home'),
    HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(openCodeDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
    PATH: openCodeDir + delimiter + (process.env.PATH ?? ''),
  } };
}

it.each(['plain', 'encrypted'] as const)('starts and reopens a saved Provider preset on a second computer (%s)', async mode => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`saved-preset-${mode}-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      ...(mode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
    },
  });
  onTestFinished(() => fixture.stop());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const person = await fixture.createAccount('owner', mode === 'plain' ? { encryptionMode: 'plain' } : undefined);
  const value = `synthetic-provider-key-${randomUUID()}`;
  const vendor = await startResponsesVendor(value);
  const primaryAgents = await prepareAgentFixtures(join(testDir, 'primary-agents'));
  const secondaryAgents = await prepareAgentFixtures(join(testDir, 'secondary-agents'), vendor.url);

  await person.withPersonActionClient(async execute => {
    const act = async (...input: Parameters<typeof execute>) => {
      const result = await execute(...input);
      if (!result.ok) throw new Error(`${input[0]} refused: ${JSON.stringify(result)}`);
      return result.result;
    };
    await act('machines.list', { serverId: fixture.serverId });
    const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
      await act('secrets.create', { name: 'Provider key', kind: 'apiKey', value }),
    );

    const connections = agents.map(agent => ({
      agent,
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agent] }),
      connectionId: ProviderConnectionIdSchema.parse(`pc_saved_preset_${agent}`),
      modelId: `own-model-${agent}`,
    }));
    for (const { agent, connectionId, modelId } of connections) {
      expect(await act('providers.connections.create_custom', {
        action: 'createCustom', connectionId, enable: true, savedSecretId: secretRef, manualModels: [{ id: modelId }],
        template: normalizeCustomProviderTemplateV1({
          name: `Own Provider for ${agent}`, protocol: agent === 'claude' ? 'anthropic' : 'openai-responses',
          baseUrl, credentialStyle: 'bearer', catalog: 'manual',
        }),
      })).toMatchObject({ status: 'success', created: true });
    }

    const localConnection = ProviderConnectionIdSchema.parse('pc_saved_preset_local');
    const localModel = 'model-on-first-computer';
    const localProfile = mode === 'plain' ? randomUUID() : null;
    if (localProfile) {
      expect(await act('providers.connections.create_custom', {
        action: 'createCustom', connectionId: localConnection, enable: true, savedSecretId: secretRef,
        manualModels: [{ id: localModel }],
        template: normalizeCustomProviderTemplateV1({
          name: 'Provider on the first computer', protocol: 'anthropic', baseUrl: new URL(vendor.url).origin,
          credentialStyle: 'bearer', catalog: 'manual',
        }),
      })).toMatchObject({ status: 'success', created: true });
    }

    const first = await fixture.enrollDaemon(person, { env: primaryAgents.env });
    const localAgentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude });
    if (localProfile) {
      expect(await act('providers.connections.enabled.set', {
        action: 'setEnabled', scope: 'machine', connectionId: localConnection, machineId: first.target.machineId, enabled: true,
      })).toMatchObject({ status: 'success' });
      const source = DaemonProviderModelProjectionResponseV1Schema.parse(await act('providers.models.projection', {
        agentTargetKey: localAgentTargetKey, machineId: first.target.machineId, mode: 'picker', sourceConnectionId: localConnection,
      }));
      const row = source.status === 'success' && source.groups.flatMap(group => group.rows).find(model => model.ref.modelId === localModel);
      if (!row) throw new Error(`The first computer did not list its local model: ${JSON.stringify(source)}`);
      const now = Date.now();
      expect(await act('launch_profiles.create', { expectedRevision: 'absent', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: localProfile, name: 'First computer preset', createdAt: now, updatedAt: now,
        preferredAgentTargetKey: localAgentTargetKey, preferredModelSelection: createPersonalSessionModelSelection(row.ref, now),
      } })).toMatchObject({ status: 'updated', id: localProfile });
    }
    const profiles = [];
    for (const { agent, agentTargetKey, connectionId, modelId } of connections) {
      const modelsOn = async (machineId: string) => {
        const projected = DaemonProviderModelProjectionResponseV1Schema.parse(
          await act('providers.models.projection', { agentTargetKey, machineId, mode: 'picker' }),
        );
        if (projected.status !== 'success') throw new Error(`Model picker refused for ${agent}: ${projected.error.code}`);
        return projected.groups.flatMap(group => group.rows);
      };
      const firstModels = await modelsOn(first.target.machineId);
      const selected = firstModels.find(({ ref }) =>
        'providerConnectionId' in ref && ref.providerConnectionId === connectionId && ref.modelId === modelId);
      if (!selected) throw new Error(`The first computer did not list the custom model for ${agent}`);
      const profileId = randomUUID();
      const now = Date.now();
      const preferredModelSelection = createPersonalSessionModelSelection(selected.ref, now);
      expect(await act('launch_profiles.create', { expectedRevision: 'absent', profile: {
        v: SESSION_PRESET_BODY_VERSION, id: profileId, name: `Own Provider preset for ${agent}`, createdAt: now, updatedAt: now,
        preferredAgentTargetKey: agentTargetKey, preferredModelSelection,
      } })).toMatchObject({ status: 'updated', id: profileId });
      profiles.push({ agent, modelId, modelsOn, profileId, selectedRef: selected.ref });
    }

    const second = await fixture.enrollDaemon(person, { env: secondaryAgents.env });
    expect(second.target.machineId).not.toBe(first.target.machineId);
    if (localProfile) {
      const refusal = await joinSessionStart({ executeAsPerson: execute }, fixture.serverId, await execute('session.spawn_new', {
        executionTarget: second.target, directory: { kind: 'path', path: second.workspaceDir }, terminal: { mode: 'plain' }, profileId: localProfile,
      }));
      if (refusal.ok) throw new Error('The local preset started on a computer that had never enabled the address');
      expect(readProviderRefusalCodeV1(refusal), JSON.stringify({
        errorCode: refusal.errorCode, error: refusal.error, failureCause: refusal.failureCause,
      })).toBe('provider_not_enabled_on_machine');
    }
    for (const { agent, modelId, modelsOn, profileId, selectedRef } of profiles) {
      expect(await modelsOn(second.target.machineId)).toEqual(expect.arrayContaining([expect.objectContaining({ ref: selectedRef })]));
      const admitted = await joinSessionStart({ executeAsPerson: execute }, fixture.serverId, await execute('session.spawn_new', {
        executionTarget: second.target, directory: { kind: 'path', path: second.workspaceDir }, terminal: { mode: 'plain' }, profileId,
      }));
      if (!admitted.ok) throw new Error(`Preset start refused for ${agent}: ${JSON.stringify(admitted)}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(admitted.result);
      if (started.type !== 'success') throw new Error(`Preset start failed for ${agent}: ${JSON.stringify(started)}`);
      const { sessionId } = started;
      let claudeInvocationId: string | undefined;
      const send = async (message: string) => {
        if (agent !== 'claude') {
          expect(await act('session.message.send', { sessionId, message, reply: 'wait' })).toMatchObject({ status: 'replied' });
          expect(vendor.requests).toContainEqual({ model: modelId, input: expect.stringContaining(message) });
          return;
        }
        expect(await act('session.message.send', { sessionId, message, reply: 'none' })).toMatchObject({ status: 'accepted' });
        await waitForFakeClaudeUserText(secondaryAgents.claude.logPath, text => text.includes(message));
        const invocation = await waitForFakeClaudeInvocation(secondaryAgents.claude.logPath, row =>
          row.mode === 'sdk' && row.invocationId !== claudeInvocationId);
        expect(invocation.argv).toContain(modelId);
        expect(invocation.environmentAttestation).toMatchObject({
          ANTHROPIC_AUTH_TOKEN: { present: true, sha256: sha256(value) },
          ANTHROPIC_BASE_URL: { present: true, sha256: sha256(baseUrl) },
        });
        claudeInvocationId = invocation.invocationId;
      };
      await send(`First message for ${agent}`);
      await act('session.stop', { sessionId });
      await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId)).active,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: `${agent} Session stops at Home` });
      await act('session.open', { sessionId, intent: 'resume' });
      await send(`Message after reopening ${agent}`);
      if (agent === 'codex') {
        const requests = await readFakeCodexAppServerRequestLog(secondaryAgents.codexLog);
        for (const method of ['thread/start', 'thread/resume']) {
          const params = requests.find(request => request.method === method)?.params;
          expect(params).toMatchObject({
            model: modelId,
            config: { [`model_providers.${params?.modelProvider}`]: { base_url: baseUrl } },
          });
        }
      }
    }
  });
}, 900_000);

it.each(['plain', 'encrypted'] as const)('starts and reopens a retained 0.2 preset on a second computer (%s)', async mode => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`retained-preset-${mode}-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      ...(mode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
    },
  });
  onTestFinished(() => fixture.stop());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const person = await fixture.createAccount('owner', mode === 'plain' ? { encryptionMode: 'plain' } : { encryption: 'predecessor' });
  const model = 'retained-claude-model';
  const token = randomUUID();
  const preset = releasedTypedClaudePreset({ address: baseUrl, model, token, minimaxToken: randomUUID() });
  const previousSettings = { baseUrl: fixture.server.baseUrl, token: person.auth.token, settings: { profiles: [preset] } };
  if (mode === 'plain') await upsertPlainAccountSettingsV2(previousSettings);
  else await upsertEncryptedAccountSettingsV2({ ...previousSettings, secret: person.auth.accountSigningSeed });

  const app = await connectUiSignedInActionClient({
    ...fixture.personActionConnection, accountSecret: person.auth.accountSigningSeed,
    accountEncryptionMode: mode === 'plain' ? 'plain' : 'e2ee', withAccountLifecycle: true,
  });
  let first: Awaited<ReturnType<typeof fixture.enrollDaemon>>;
  try {
    expect(await app.execute('machines.list', { serverId: fixture.serverId }, { surface: 'ui', authority: 'present_user' }))
      .toMatchObject({ ok: true });
    first = await fixture.enrollDaemon(person);
    expect(await app.execute('launch_profiles.read', { id: preset.id }, { surface: 'ui', authority: 'present_user' }))
      .toMatchObject({ ok: true, result: { status: 'present', profile: { id: preset.id } } });
  } finally { await app.close(); }

  const secondClaude = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'second-claude'), scenario: 'echo-user-text', logFullStdin: true,
    captureEnvironmentKeys: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
  });
  await person.withPersonActionClient(async execute => {
    const second = await fixture.enrollDaemon(person, { env: { HAPPIER_CLAUDE_PATH: secondClaude.executablePath } });
    expect(second.target.machineId).not.toBe(first.target.machineId);
    const started = await joinSessionStart({ executeAsPerson: execute }, fixture.serverId, await execute('session.spawn_new', {
      executionTarget: second.target, directory: { kind: 'path', path: second.workspaceDir }, terminal: { mode: 'plain' },
      profileId: preset.id, agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude },
    }));
    if (!started.ok) throw new Error(`Retained preset start refused: ${JSON.stringify(started)}`);
    const result = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (result.type !== 'success') throw new Error(`Retained preset start failed: ${JSON.stringify(result)}`);
    const { sessionId } = result;
    let invocationId: string | undefined;
    for (const message of ['First message with retained preset', 'Message after reopening retained preset']) {
      if (invocationId) {
        expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
        await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId)).active,
          { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Retained preset Session stops at Home' });
        expect(await execute('session.open', { sessionId, intent: 'resume' })).toMatchObject({ ok: true });
      }
      expect(await execute('session.message.send', { sessionId, message, reply: 'none' })).toMatchObject({ ok: true });
      await waitForFakeClaudeUserText(secondClaude.logPath, text => text.includes(message));
      const invocation = await waitForFakeClaudeInvocation(secondClaude.logPath, row =>
        row.mode === 'sdk' && row.invocationId !== invocationId);
      expect(invocation.environmentAttestation).toMatchObject({
        ANTHROPIC_AUTH_TOKEN: { present: true, sha256: sha256(token) },
        ANTHROPIC_BASE_URL: { present: true, sha256: sha256(baseUrl) },
        ANTHROPIC_MODEL: { present: true, sha256: sha256(model) },
      });
      invocationId = invocation.invocationId;
    }
  });
}, 600_000);
