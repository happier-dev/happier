// @happier-test-required-tools docker
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const MODEL_ID = 'own-model';
const AGENT = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const AGENT_TARGET_KEY = `agent:${AGENT.identity.pluginId}/${AGENT.identity.localId}`;
const SERVICE = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

it.each(['plain', 'encrypted'] as const)('keeps the keys a Session starts with in no file of the computer, across a restart (%s)', async mode => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`launch-values-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      ...(mode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}) } });
  onTestFinished(() => fixture.stop());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const person = await fixture.createAccount('owner', mode === 'plain' ? { encryptionMode: 'plain' } : undefined);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'), logFullStdin: true, scenario: 'echo-user-text',
    captureEnvironmentKeys: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'HAPPIER_SESSION_PROVIDER_KEY_1'] });
  // The sign-ins of whoever runs this test must not reach the fake Agent.
  const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(name => /^(?:ANTHROPIC|CLAUDE)/u.test(name)).map(name => [name, undefined]));
  // As in the App, the person is signed in to this Home before they connect a computer.
  const signedIn = await person.executeAsPerson('machines.list', { serverId: fixture.serverId });
  expect(signedIn.ok, JSON.stringify(signedIn)).toBe(true);
  const machine = await fixture.enrollDaemon(person, { preserveRuntimeOnRestart: true, env: { ...runnerSignIns, HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const { machineId } = machine.target;
  type Execute = Parameters<Parameters<typeof person.withPersonActionClient>[0]>[0];
  const act = async (execute: Execute, ...input: Parameters<Execute>) => {
    const settled = await execute(...input);
    if (!settled.ok) throw new Error(`${input[0]} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  /** Files holding one of these keys. The fake Agent's own log is not Happier's. */
  const filesContaining = async (values: readonly string[]) => {
    const files = (await readdir(testDir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
    const found = await Promise.all(files.map(async entry => {
      const path = join(entry.parentPath, entry.name);
      const bytes = await readFile(path).catch(() => Buffer.alloc(0));
      return path !== agent.logPath && values.some(value => bytes.includes(value)) ? path : null;
    }));
    return found.filter(path => path !== null);
  };

  const providerKey = `own-provider-key-${randomUUID()}`;
  const mcpKey = `own-mcp-key-${randomUUID()}`;
  const accountKey = `sk-ant-synthetic-${randomUUID()}`;

  // An AI account of their own, sealed the way their Account keeps its content.
  const headers = { Authorization: `Bearer ${person.credentials.token}` };
  const { mode: accountMode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
    new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, fixture.server.baseUrl).href, { headers })).data);
  const ref = { service: SERVICE, accountId: randomUUID() };
  const metadata = { displayName: 'Own Anthropic key', providerIdentity: { accountId: ref.accountId } };
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
    payload: { v: 1, values: { token: accountKey } }, metadata, now: Date.now() });
  const material = resolveCliAccountScopedCryptoMaterial(person.credentials);
  if (accountMode === 'e2ee' && !material) throw new Error('An encrypted Account seals its accounts');
  const content = sealQualifiedConnectedAccountContentEnvelope(accountMode === 'plain' ? { kind: 'credential', accountMode, payload, randomBytes }
    : { kind: 'credential', accountMode, material: material!, writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: accountScopedWriteV2At ?? null }), payload, randomBytes });
  const saved = await fetchJson<unknown>(`${fixture.server.baseUrl}/v4/connect/qualified/credential`, { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({
      ref, authenticationModeId: 'api-key', content, metadata, expectedCredentialRevision: null })) });
  expect(saved.status, JSON.stringify(saved.data)).toBe(200);

  await person.withPersonActionClient(async execute => {
    const saveSecret = async (name: string, value: string) => PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create']
      .parse(await act(execute, 'secrets.create', { name, kind: 'apiKey', value })).secretRef;
    const connectionId = ProviderConnectionIdSchema.parse('pc_own');
    // The stand-in Agent calls nobody, so the public address only has to reach it.
    expect(await act(execute, 'providers.connections.create_custom', { action: 'createCustom', connectionId, enable: true,
      savedSecretId: await saveSecret('Provider key', providerKey), manualModels: [{ id: MODEL_ID }],
      template: normalizeCustomProviderTemplateV1({ name: 'Own Provider', protocol: 'anthropic', baseUrl: 'https://1.1.1.1',
        credentialStyle: 'bearer', catalog: 'manual' }) })).toMatchObject({ status: 'success' });
    // A tool server that needs a key of its own.
    const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(await act(execute, 'mcp.servers.list', {}));
    if (catalog.status !== 'ready') throw new Error(`Tool servers are ${catalog.status}`);
    expect(await act(execute, 'mcp.servers.create', { expectedRevision: catalog.revision,
      where: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] },
      entry: McpServerCatalogEntryV1Schema.parse({ id: randomUUID(), name: 'own-tools', title: 'Own tools', transport: 'stdio',
        stdio: { command: process.execPath, args: ['-e', 'process.stdin.resume()'] },
        env: { OWN_TOOLS_KEY: { t: 'savedSecret', secretId: await saveSecret('Tools key', mcpKey) } },
        createdAt: Date.now(), updatedAt: Date.now() }) })).toMatchObject({ status: 'updated' });
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await act(execute, 'providers.models.projection',
      { machineId, agentTargetKey: AGENT_TARGET_KEY, sourceConnectionId: connectionId }));
    if (projection.status !== 'success') throw new Error(`Model list returned ${JSON.stringify(projection.error)}`);
    for (const { rows, connectionRevision } of projection.groups) for (const { ref: row, compatibility } of rows) {
      if (row.modelId !== MODEL_ID || compatibility.result.status !== 'experimental' || compatibility.confirmed) continue;
      expect(await act(execute, 'providers.models.experimental.confirm', { action: 'confirmExperimental', machineId, connectionId,
        agentTargetKey: AGENT_TARGET_KEY, expectedConnectionRevision: connectionRevision,
        modelId: compatibility.result.confirmationScope.kind === 'connection' ? null : MODEL_ID,
        compatibilityFingerprint: compatibility.compatibilityFingerprint })).toMatchObject({ status: 'success' });
    }

    const start = async (choice: Readonly<Record<string, unknown>>) => {
      const started = SessionSpawnNewActionResultV1Schema.parse(await (async () => {
        const settled = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
          executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget: AGENT,
          permissionMode: 'read-only', approvalProfileId: null, terminal: { mode: 'plain' }, ...choice }));
        if (!settled.ok) throw new Error(`Start refused: ${JSON.stringify(settled)}`);
        return settled.result;
      })());
      if (started.type !== 'success') throw new Error(`Start returned ${JSON.stringify(started)}`);
      return started.sessionId;
    };
    const send = async (sessionId: string, message: string) => {
      expect(await act(execute, 'session.message.send', { sessionId, message, reply: 'none' })).toMatchObject({ status: 'accepted' });
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(message)).catch(async cause => {
        const { active, metadataVersion, agentStateVersion } = await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId);
        const heard = (await readFile(agent.logPath, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
          .map(({ type, invocationId, userText }) => ({ type, invocationId, userText }));
        throw new Error(`"${message}" did not reach an Agent: ${JSON.stringify({ active, metadataVersion, agentStateVersion, heard })}`, { cause });
      });
    };
    const agentWith = async (key: string, exceptInvocationId?: string) => await waitForFakeClaudeInvocation(agent.logPath,
      invocation => invocation.mode === 'sdk' && invocation.invocationId !== exceptInvocationId && JSON.stringify(invocation).includes(sha256(key)));

    const sessions = [{ key: providerKey, sessionId: await start({ connectedServices: { v: 2, bindingsByServiceId: {} },
      modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'account_provider_connection', agentTargetKey: AGENT_TARGET_KEY,
        providerConnectionId: connectionId, modelId: MODEL_ID } } }) },
    { key: accountKey, sessionId: await start({ connectedServices: { v: 2, bindingsByServiceId: {
      [buildQualifiedPluginContributionKey(SERVICE)]: { source: 'connected', selection: 'profile', profileId: ref.accountId } } } }) }];
    const running = [];
    for (const session of sessions) {
      await send(session.sessionId, `first-${session.sessionId}`);
      running.push({ ...session, invocationId: (await agentWith(session.key)).invocationId });
    }
    const keys = [providerKey, mcpKey, accountKey];
    expect(await filesContaining(keys)).toEqual([]);

    // The computer takes the running Sessions over after its daemon was killed: they go on.
    await machine.restart(async () => {});
    for (const { sessionId } of running) await send(sessionId, `restarted-${sessionId}`);
    expect(await filesContaining(keys)).toEqual([]);

    // Reopened, each gets its keys again.
    for (const { sessionId, invocationId, key } of running) {
      await act(execute, 'session.stop', { sessionId });
      await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, person.auth.token, sessionId)).active,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Session stops at Home' });
      await act(execute, 'session.open', { sessionId, intent: 'resume' });
      await send(sessionId, `reopened-${sessionId}`);
      await agentWith(key, invocationId);
    }
    expect(await filesContaining(keys)).toEqual([]);

    // The runner still knows what to leave out of a transcript after its computer was taken over.
    await machine.restart(async () => {});
    const { sessionId } = running[1]!;
    await send(sessionId, 'say environment ANTHROPIC_API_KEY');
    const transcript = async () => JSON.stringify(await act(execute, 'session.transcript.get', { sessionId }));
    await waitFor(async () => (await transcript()).includes('said '), { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'the Agent says its key' });
    expect(await transcript()).toContain('said [redacted]');
    expect(await transcript()).not.toContain(accountKey);
    // The Agent keeps what it said in its own history; Happier's files stay clean.
    expect((await filesContaining(keys)).filter(path => !path.startsWith(join(testDir, 'agent', sep)))).toEqual([]);
  });
}, 900_000);
