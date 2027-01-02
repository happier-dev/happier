import { PendingActivationFailureDetailsV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
// @happier-test-required-tools docker
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished, vi } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { formatLegacyConfiguredAcpAgentId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SessionAgentTransitionSelectionV1 } from '@happier-dev/protocol/sessions/agentTransition';
import { deriveScopedStartSessionIdV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { enrollAtAppSignIn } from '../../src/testkit/enrollAtAppSignIn';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, fakeClaudeEchoResponseText, readFakeClaudeLogEvents, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createOwnAcpAgent } from '../../src/testkit/ownAcpAgent';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const MODEL_ID = 'guest-model';
const SECOND_MODEL_ID = 'guest-second-model';
const PUBLIC_MODEL_ID = 'guest-public-model';
const PUBLIC_BASE_URL = 'https://1.1.1.1';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const AGENT = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const AGENT_TARGET_KEY = `agent:${AGENT.identity.pluginId}/${AGENT.identity.localId}`;

/** A Provider that lists its models to whoever presents the guest's key. */
async function startProviderStandIn(key: string) {
  const listed: string[] = [];
  const server = createServer((request, response) => {
    const authorization = request.headers.authorization;
    listed.push(authorization === `Bearer ${key}` ? 'guest-key' : 'other');
    if (authorization !== `Bearer ${key}`) return void response.writeHead(401).end();
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      data: [MODEL_ID, SECOND_MODEL_ID].map(id => ({ type: 'model', id, display_name: id, created_at: '2026-01-01T00:00:00Z' })),
      has_more: false, first_id: MODEL_ID, last_id: SECOND_MODEL_ID }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Provider stand-in has no port');
  return { baseUrl: `http://127.0.0.1:${address.port}`, listed };
}

async function filesContaining(directory: string, value: string) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
  const found = await Promise.all(files.map(async entry => {
    const path = join(entry.parentPath, entry.name);
    return (await readFile(path).catch(() => Buffer.alloc(0))).includes(value) ? path : null;
  }));
  return found.filter(path => path !== null);
}

async function exerciseGuestProvider(mode: 'plain' | 'encrypted', journey: 'start-publication' | 'switch' | 'provider' = 'provider') {
  const plain = mode === 'plain';
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-provider-${randomUUID()}`);
  const workspace = await createTempDirHandle({ prefix: 'guest-provider-' });
  onTestFinished(() => workspace.cleanup());
  const fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite',
    serverEnv: { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
      ...(plain ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}) },
    observeActionRequests: true, advertiseRequestObservationEndpoint: true, captureUpgradedMessages: true });
  onTestFinished(() => fixture.stop());
  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, logFullStdin: true,
    ...(journey === 'provider' ? { scenario: 'echo-user-text' } : {}),
    captureEnvironmentKeys: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'HAPPIER_SESSION_PROVIDER_KEY_1'] });

  type Person = Awaited<ReturnType<typeof fixture.createAccount>>;
  const settle = async (pending: ReturnType<Person['executeAsPerson']>, label: string) => {
    const settled = await pending;
    if (!settled.ok) throw new Error(`${label} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const accountIdOf = (person: Person) => {
    const accountId = readAccountIdFromToken(person.credentials.token);
    if (!accountId) throw new Error('Fixture credential omitted its Account');
    return accountId;
  };
  const plainAccount = plain ? { encryptionMode: 'plain' as const } : undefined;
  const owner = await fixture.createAccount('owner', plainAccount);
  const guest = await fixture.createAccount('guest', plainAccount ?? { encryption: 'predecessor' });
  const stranger = await fixture.createAccount('stranger', plainAccount ?? { encryption: 'predecessor' });
  if (!plain) for (const person of [guest, stranger]) await enrollAtAppSignIn(fixture.server.baseUrl, person);
  onTestFinished(installPersonFirstUseAnswerBoundary());
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await settle(owner.executeAsPerson('teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }), 'Team creation'));
  for (const person of [guest, stranger]) await settle(owner.executeAsPerson('teams.members.add', { v: 1, teamId: team.id,
    accountId: accountIdOf(person), role: 'member', historyAccess: 'all_existing' }), 'Team join');
  const machine = await fixture.enrollDaemon(owner, { workspaceDir: workspace.path, preserveRuntimeOnRestart: plain, env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
  const { machineId } = machine.target;
  expect(await settle(owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
    principal: { kind: 'account', accountId: accountIdOf(guest) }, level: 'view', accessClass: 'full' }), 'Full share')).toMatchObject({ kind: 'saved' });
  if (!plain) await settle(owner.executeAsPerson('machines.access.prepareKeys', machine.target), 'Machine key delivery');
  expect(MachineAccessGrantsListResponseV1Schema.parse(await settle(guest.executeAsPerson('machines.access.grants.list',
    { ...machine.target, includeAccessClass: true }), 'Guest access')).access).toMatchObject({ accessState: 'ready', effectiveAccessClass: 'full' });

  const key = `guest-provider-key-${randomUUID()}`;
  const provider = await startProviderStandIn(key);
  const connectionId = ProviderConnectionIdSchema.parse('pc_guest_own');
  const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await settle(guest.executeAsPerson('secrets.create', { name: 'Guest Provider key', kind: 'apiKey', value: key }), 'Key save'));
  // The guest saved this Provider earlier, for their own use and without any computer.
  expect(await settle(guest.executeAsPerson('providers.connections.create_custom', { action: 'createCustom', connectionId,
    savedSecretId: secretRef, enable: false, template: normalizeCustomProviderTemplateV1({ name: 'Guest own Provider',
      protocol: 'anthropic', baseUrl: provider.baseUrl, credentialStyle: 'bearer', catalog: 'probe' }) }), 'Provider save'))
    .toMatchObject({ status: 'success' });
  const listConnections = async (person: Person, execute = person.executeAsPerson) => {
    const described = DaemonProviderConnectionsDescribeResponseV1Schema.parse(
      await settle(execute('providers.connections.describe', { machineId }), 'Provider list'));
    if (described.status !== 'success') throw new Error(`Provider list returned ${JSON.stringify(described.error)}`);
    return described.connections;
  };
  const readRows = async (execute: Person['executeAsPerson'], sourceConnectionId: typeof connectionId) => {
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await settle(execute('providers.models.projection',
      { machineId, agentTargetKey: AGENT_TARGET_KEY, sourceConnectionId }), 'Model list'));
    if (projection.status !== 'success') throw new Error(`Model list returned ${JSON.stringify(projection.error)}`);
    return projection.groups.flatMap(group => group.rows.map(row => ({ ...row, connectionRevision: group.connectionRevision })))
      .filter(row => 'providerConnectionId' in row.ref && row.ref.providerConnectionId === sourceConnectionId);
  };
  const readModels = async (execute: Person['executeAsPerson'], sourceConnectionId = connectionId) =>
    (await readRows(execute, sourceConnectionId)).map(row => row.ref.modelId);
  /** The Agent that was given this address. It has the model and, in exactly one variable, the guest's key. */
  const agentWithProvider = async (baseUrl: string, ...exceptInvocationIds: string[]) => {
    const address = sha256(new URL(baseUrl).href);
    const invocation = await waitForFakeClaudeInvocation(vendor.logPath, candidate => candidate.mode === 'sdk'
      && typeof candidate.invocationId === 'string' && !exceptInvocationIds.includes(candidate.invocationId) && JSON.stringify(candidate).includes(address));
    if (!invocation.invocationId) throw new Error('Provider invocation has no id');
    expect(invocation.argv).toContain(MODEL_ID);
    expect(JSON.stringify(invocation).split(sha256(key))).toHaveLength(2);
    return { ...invocation, invocationId: invocation.invocationId };
  };
  if (journey === 'start-publication') {
    const zai = ProviderConnectionIdSchema.parse('pc_guest_zai');
    const execute = guest.executeAsPerson;
    expect(await settle(execute('providers.connections.create_contribution', {
      action: 'createContribution', connectionId: zai, contributionKey: 'happier.provider.zai/zai',
      displayName: 'Guest Z.AI', savedSecretId: secretRef, enable: false,
    }), 'Save Z.AI for the guest')).toMatchObject({ status: 'success' });
    expect(await settle(execute('providers.connections.enabled.set', {
      action: 'setEnabled', scope: 'machine', enabled: true, connectionId: zai, machineId,
    }), 'Enable Z.AI on the shared computer')).toMatchObject({ status: 'success' });
    const glm = (await readRows(execute, zai)).find(row => row.ref.modelId === 'glm-4.7');
    if (!glm) throw new Error('Z.AI GLM-4.7 missing from the guest model picker');
    const glmRef = { source: 'account_provider_connection', agentTargetKey: AGENT_TARGET_KEY, providerConnectionId: zai, modelId: glm.ref.modelId } as const;

    // The folder is one of the guest's own Projects.
    expect(await settle(execute('projects.open', { ...machine.target,
      source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } }), 'Open the folder as the guest\'s Project'))
      .toMatchObject({ kind: 'opened' });
    const { withUiSessionSpawnNew } = await import('@happier-tests/ui-action-client');
    const seenInvocations = new Set<string>();
    for (const scenario of ['publication Retry', 'control', 'automatic recovery', 'explicit Retry'] as const) {
      const prompt = `Start immediately with my GLM-4.7: ${scenario}`;
      const userAttemptId = `new-session-attempt-${randomUUID()}`;
      const birthId = deriveScopedStartSessionIdV1({ homeId: fixture.serverId, accountId: accountIdOf(guest), machineId, requestId: userAttemptId });
      let spawnPosts = 0;
      let droppedReply = false;
      let refusedLookup = false;
      let accessKeyPosts = 0;
      const signIn = { serverUrl: fixture.actionServerApiUrl, addressAnchorUrl: fixture.server.baseUrl,
        accountSecret: guest.auth.accountSigningSeed };
      const fetch = globalThis.fetch.bind(globalThis);
      const fault = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (scenario === 'explicit Retry' && droppedReply && !refusedLookup
          && url.endsWith(`/v2/sessions/${encodeURIComponent(birthId)}`) && method === 'GET') {
          refusedLookup = true;
          throw new TypeError('fetch failed');
        }
        if (url.endsWith(`/v1/access-keys/${encodeURIComponent(birthId)}/${encodeURIComponent(machineId)}`) && method === 'POST') {
          accessKeyPosts++;
          if (scenario === 'publication Retry' && accessKeyPosts === 1) {
            expect(droppedReply).toBe(true);
            throw new TypeError('fetch failed');
          }
        }
        const response = await fetch(input, init);
        if (url.endsWith(`/v1/actions/${SESSION_SPAWN_NEW_ACTION_ID_V1}`) && method === 'POST') {
          spawnPosts++;
          if (scenario !== 'control' && !droppedReply && response.ok) {
            await response.arrayBuffer();
            droppedReply = true;
            throw new TypeError('fetch failed');
          }
        }
        return response;
      });
      const action = await (async () => {
        try {
          return await withUiSessionSpawnNew(signIn, async submit => {
            const submission = {
              machineHomeDir: machine.homeDir, userAttemptId,
              input: { executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
                agentTarget: AGENT, permissionMode: 'read-only', approvalProfileId: null,
                modelSelection: { v: 2, updatedAt: Date.now(), ref: glmRef },
                connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
                initialInput: { text: prompt } },
            } satisfies Parameters<typeof submit>[0];
            const first = await submit(submission);
            expect(droppedReply, scenario).toBe(scenario !== 'control');
            if (scenario !== 'explicit Retry' && scenario !== 'publication Retry') return first;
            if (scenario === 'explicit Retry') expect(refusedLookup).toBe(true);
            if (scenario === 'publication Retry') expect(accessKeyPosts).toBe(1);
            expect(first).toMatchObject({ ok: true, result: { type: 'pending', outcome: 'unknown' } });
            expect((await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, birthId)).id).toBe(birthId);
            return await submit(submission);
          });
        } finally {
          fault.mockRestore();
        }
      })();
      if (!action.ok) throw new Error(`${scenario}: Manual Z.AI start refused: ${action.errorCode}`);
      if (action.result.type !== 'success') throw new Error(`${scenario}: Manual Z.AI start returned ${JSON.stringify(action.result)}`);
      expect(spawnPosts, scenario).toBe(1);
      expect(accessKeyPosts, scenario).toBe(scenario === 'publication Retry' ? 2 : 1);
      const { sessionId } = action.result;
      expect(sessionId).toBe(birthId);
      expect(action.result.initialInput.status).toMatch(/^(accepted|alreadyAccepted)$/);
      const invocation = await waitForFakeClaudeInvocation(vendor.logPath,
        candidate => candidate.mode === 'sdk' && candidate.argv.includes(glm.ref.modelId)
          && typeof candidate.invocationId === 'string' && !seenInvocations.has(candidate.invocationId));
      if (!invocation.invocationId) throw new Error('Missing Claude invocation for GLM-4.7');
      seenInvocations.add(invocation.invocationId);
      expect(JSON.stringify(invocation).split(sha256(key))).toHaveLength(2);
      await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(prompt), { invocationId: invocation.invocationId });
      await fixture.assertSessionAgentOutput(guest, sessionId);
      await settle(execute('session.stop', { sessionId }), 'Stop GLM-4.7');
    }
    expect((await listConnections(owner)).some(connection => connection.connectionId === zai)).toBe(false);
    expect(await filesContaining(testDir, key)).toEqual([]);
    expect(fixture.requestProxy!.upgradedMessages().some(message => message.includes(key))).toBe(false);
    return;
  }

  const send = async (execute: Person['executeAsPerson'], sessionId: string, message: string) =>
    expect(await settle(execute('session.message.send', { sessionId, message, reply: 'none' }), message)).toMatchObject({ status: 'accepted' });
  const start = async (execute: Person['executeAsPerson'], providerConnectionId?: typeof connectionId, modelId = MODEL_ID) => {
    const started = SessionSpawnNewActionResultV1Schema.parse(await settle(joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', { executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: AGENT, permissionMode: 'read-only', approvalProfileId: null,
        ...(providerConnectionId ? { modelSelection: { v: 2, updatedAt: Date.now(), ref: { source: 'account_provider_connection',
          agentTargetKey: AGENT_TARGET_KEY, providerConnectionId, modelId } } } : {}),
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } })), 'Start'));
    if (started.type !== 'success') throw new Error(`Start returned ${JSON.stringify(started)}`);
    return started.sessionId;
  };
  /** What the computer itself wrote down about a refused start. */
  const refusalLog = async () => {
    const logs = join(machine.homeDir, 'logs');
    const texts = await Promise.all((await readdir(logs)).filter(name => name.endsWith('.log')).map(name => readFile(join(logs, name), 'utf8')));
    return texts.flatMap(text => text.split('\n').flatMap((line, index, lines) =>
      /selection unavailable|daemon service request failed/.test(line) ? [lines.slice(index, index + 12).join('\n')] : [])).slice(-4);
  };
  const scopedLaunchRefusalStages = async (sessionId: string) => {
    const logs = join(machine.homeDir, 'logs');
    const contents = await Promise.all([
      machine.daemon.proc.stdoutPath, machine.daemon.proc.stderrPath,
      ...(await readdir(logs)).filter(name => name.endsWith('.log')).map(name => join(logs, name)),
    ].map(path => readFile(path, 'utf8').catch(() => '')));
    const stages = contents.flatMap(text => text.split(/Scoped Session (?:launch refused|[^\n]*?could not be reopened)/)
      .slice(1).flatMap(entry => [...entry.slice(0, 360).matchAll(/"(stage|reason|spawnErrorCode|refusal|status)"\s*:\s*"([a-z0-9._-]+)"/gi)]
        .map(([, key, value]) => [key, value])));
    const activation = fixture.requestProxy?.entries().flatMap(entry => {
      const url = new URL(entry.path, fixture.server.baseUrl);
      if (url.pathname !== `/v2/sessions/${sessionId}/pending/activation/fail`) return [];
      const details: unknown = JSON.parse(url.searchParams.get('failureDetails') ?? 'null');
      return [{ status: entry.statusCode, reason: PendingActivationFailureDetailsV1Schema.safeParse(details).data?.runtimeReason }];
    });
    return { stages, activation };
  };
  /** A background Agent of the guest's Session works on the guest's own Provider: the Session's, or the one chosen for it. */
  const delegate = async (execute: Person['executeAsPerson'], sessionId: string, seen: readonly string[], chosen?: typeof connectionId) => {
    const task = `Task for a background Agent ${randomUUID()}`;
    const started = await settle(execute('subagents.delegate.start', { sessionId, backendTargetKeys: ['agent:claude'], instructions: task,
      ...(chosen ? { modelSelection: { agentTargetKey: AGENT_TARGET_KEY, providerConnectionId: chosen, modelId: MODEL_ID } } : {}) }), 'Delegate');
    try {
      const { invocationId } = await agentWithProvider(provider.baseUrl, ...seen);
      await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(task), { invocationId });
      return invocationId;
    } catch (cause) {
      // Say what the start and the Run themselves reported.
      throw new Error(`The background Agent never got the task: ${JSON.stringify({ started, refused: await refusalLog(),
        runs: await execute('execution.run.list', { sessionId }) })}`, { cause });
    }
  };
  const stop = async (execute: Person['executeAsPerson'], stoppedSessionId: string, sessionOwner = guest) => {
    await settle(execute('session.stop', { sessionId: stoppedSessionId }), 'Stop');
    await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, sessionOwner.auth.token, stoppedSessionId)).active,
      { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Session stops at Home' });
  };

  if (journey === 'switch') {
    const own = await createOwnAcpAgent(join(testDir, 'switch-agents'));
    const guestDefinition = own.backend('guest', { t: 'literal', v: 'guest-switch-key' });
    const ownerDefinition = own.backend('owner', { t: 'literal', v: 'owner-switch-key' });
    const guestAgent = { v: 1, agentId: formatLegacyConfiguredAcpAgentId('mine') } as const;
    const ownerAgent = { v: 1, agentId: formatLegacyConfiguredAcpAgentId('owner-only') } as const;
    const providerAgent = { v: 1, agentId: 'claude', modelSelection: {
      source: 'account_provider_connection', agentTargetKey: AGENT_TARGET_KEY, providerConnectionId: connectionId, modelId: MODEL_ID,
    } } as const;
    const available = { status: 'answered', inspection: { type: 'available', sameSessionTransition: true } };
    const change = async (dispatch: Person['executeAsPerson'], sessionId: string, expectedCurrentAgentId: string,
      selection: SessionAgentTransitionSelectionV1, text: string) => {
      expect(await settle(dispatch('session.agent.transition', { sessionId, expectedCurrentAgentId,
        selection, input: { text, localId: randomUUID(), meta: {} } }), text)).toMatchObject({ type: 'accepted' });
    };
    await settle(owner.executeAsPerson('agents.acp.backends.upsert', {
      backend: { ...ownerDefinition.backend, id: 'owner-only' },
    }), 'Save owner Agent');

    await guest.withPersonActionClient(async execute => {
      expect(await settle(execute('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true,
        connectionId, machineId }), 'Enable')).toMatchObject({ status: 'success' });
      await settle(execute('agents.acp.backends.upsert', guestDefinition), 'Save guest Agent');
      const guestSession = await start(execute);
      expect(await settle(execute('session.continuation.inspect', {
        sessionId: guestSession, selections: [guestAgent, ownerAgent],
      }), 'Guest Agent choices')).toMatchObject({ status: 'batch', inspections: [
        available, { status: 'answered', inspection: { type: 'unavailable', reason: 'target_unavailable' } },
      ] });
      await change(execute, guestSession, 'claude', guestAgent, 'Start my Custom Agent');
      await waitFor(async () => (await own.starts()).includes('guest guest-switch-key'), { context: 'guest Custom Agent starts' });
      await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, guest.credentials.token, guestSession)).latestTurnStatus === 'completed',
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'guest Custom Agent turn settles before the Provider switch' });
      expect(await settle(execute('session.continuation.inspect', {
        sessionId: guestSession, selection: providerAgent,
      }), 'Guest Provider choice')).toMatchObject(available);
      await change(execute, guestSession, guestAgent.agentId, providerAgent, 'Start my Provider model');
      const { invocationId } = await agentWithProvider(provider.baseUrl);
      await waitForFakeClaudeUserText(vendor.logPath, text => text.includes('Start my Provider model'), { invocationId });
      await stop(execute, guestSession);
    });

    const ownerSession = await start(owner.executeAsPerson);
    expect(await settle(owner.executeAsPerson('session.continuation.inspect', {
      sessionId: ownerSession, selection: ownerAgent,
    }), 'Owner Agent choice')).toMatchObject(available);
    await change(owner.executeAsPerson, ownerSession, 'claude', ownerAgent, 'Start the owner Agent');
    await waitFor(async () => (await own.starts()).includes('owner owner-switch-key'), { context: 'owner Agent starts' });

    // A released 0.2 App sends these reads without a Session selector on an installed Machine.
    const database = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
    try {
      expect(database.prepare('SELECT "installationId" FROM "Machine" WHERE "id" = ?').get(machineId)?.installationId)
        .toEqual(expect.any(String));
    } finally {
      database.close();
    }
    const socket = createUserScopedSocketCollector(fixture.server.baseUrl, owner.credentials.token, {
      declareCurrentAccountStoredContentCompatibility: true,
    });
    try {
      socket.connect();
      await waitFor(() => socket.isConnected(), { context: 'released owner RPC socket connected' });
      const source = { v: 1, sourceSessionId: ownerSession };
      const claude = { v: 1, agentId: 'claude' };
      const configured = { v: 1, agentId: 'customAcp', backendTarget: { kind: 'configuredAcpBackend', backendId: 'owner-only' } };
      const routes = [
        [RPC_METHODS.SESSION_CONTINUATION_INSPECT, { ...source, selection: claude }, available.inspection],
        [RPC_METHODS.SESSION_CONTINUATION_INSPECT_BATCH, { ...source, selections: [claude] }, { inspections: [available.inspection] }],
        [RPC_METHODS.SESSION_CONTINUATION_INSPECT_BACKEND_TARGETS, { ...source, selections: [configured] }, { inspections: [{ type: 'available' }] }],
      ] as const;
      for (const [method, payload, result] of routes) {
        const scoped = await socket.rpcCall(`${machineId}:${method}`, payload, undefined, { kind: 'session.read', sessionId: ownerSession });
        expect.soft(scoped, `${method} with a Session read selector`).toMatchObject({ ok: true, result });
        expect.soft(await socket.rpcCall(`${machineId}:${method}`, payload), `${method} as emitted by 0.2`).toMatchObject({ ok: true, result });
      }
    } finally {
      socket.disconnect();
    }
    await stop(owner.executeAsPerson, ownerSession, owner);
    return;
  }

  // One with a public address, on for all of the guest's own computers. Its models are typed in, so nothing calls the address.
  const publicConnectionId = ProviderConnectionIdSchema.parse('pc_guest_public');
  const publicKey = `guest-public-provider-key-${randomUUID()}`;
  const publicSecret = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
    await settle(guest.executeAsPerson('secrets.create', { name: 'Guest public Provider key', kind: 'apiKey', value: publicKey }), 'Public key save'));
  expect(await settle(guest.executeAsPerson('providers.connections.create_custom', { action: 'createCustom', connectionId: publicConnectionId,
    savedSecretId: publicSecret.secretRef, enable: true, manualModels: [{ id: PUBLIC_MODEL_ID }], template: normalizeCustomProviderTemplateV1({ name: 'Guest public Provider',
      protocol: 'anthropic', baseUrl: PUBLIC_BASE_URL, credentialStyle: 'bearer', catalog: 'manual' }) }), 'Public Provider save'))
    .toMatchObject({ status: 'success' });

  const privateProvider = { baseUrl: provider.baseUrl, key, modelId: MODEL_ID };
  const publicProvider = { baseUrl: PUBLIC_BASE_URL, key: publicKey, modelId: PUBLIC_MODEL_ID };
  // Match the exact input to its Agent invocation. A Provider being started does not prove that it received this turn.
  const answerFromProvider = async (message: string, expected: typeof privateProvider) => {
    const input = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(message));
    const inputEvent = (await readFakeClaudeLogEvents(vendor.logPath)).find(event => event.type === 'sdk_stdin' && event.userText === input);
    if (typeof inputEvent?.invocationId !== 'string') throw new Error(`No Agent invocation for "${message}"`);
    const invocation = await waitForFakeClaudeInvocation(vendor.logPath, event => event.invocationId === inputEvent.invocationId);
    expect(invocation.argv, message).toContain(expected.modelId);
    const launch = JSON.stringify(invocation);
    expect(launch, message).toContain(sha256(new URL(expected.baseUrl).href));
    expect(launch.split(sha256(expected.key)), message).toHaveLength(2);
    return { text: fakeClaudeEchoResponseText(input), invocationId: inputEvent.invocationId };
  };
  const showsAnswer = async (read: () => string, answer: string, context: string) => {
    await waitFor(() => read().includes(answer), { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context });
  };
  const sendAndSee = async (execute: Person['executeAsPerson'], sessionId: string, read: () => string,
    message: string, expected: typeof privateProvider) => {
    await send(execute, sessionId, message);
    const answer = await answerFromProvider(message, expected);
    await showsAnswer(read, answer.text, message);
    return answer;
  };
  const readSession = (sessionId: string) => fetchSessionV2(fixture.server.baseUrl, guest.credentials.token, sessionId);

  const { sessionId, seen } = await guest.withPersonActionClient(async execute => {
    // The picker for that computer: the Provider is there and not enabled yet.
    expect((await listConnections(guest, execute)).find(row => row.connectionId === connectionId))
      .toMatchObject({ displayName: 'Guest own Provider', grants: { enabledMachineIds: [] } });
    // Looking at it, or testing it, before enabling it there uses no key there.
    expect(await readModels(execute).catch(() => [])).toEqual([]);
    expect(await settle(execute('providers.probe', { connectionId, machineId }), 'Test before enabling')).toMatchObject({ status: 'error' });
    expect(provider.listed).toEqual([]);
    expect(await settle(execute('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true,
      connectionId, machineId }), 'Enable')).toMatchObject({ status: 'success' });
    expect((await listConnections(guest, execute)).find(row => row.connectionId === connectionId)).toMatchObject({ grants: { enabledMachineIds: [machineId] } });
    // The guest's own computers don't include this one, so it says off until the guest turns it on here.
    const readPublic = async () => (await listConnections(guest, execute)).find(row => row.connectionId === publicConnectionId);
    expect(await readPublic()).toMatchObject({ scope: 'machine', authorized: false, grants: { accountEnabled: false, enabledMachineIds: [] } });
    expect(await settle(execute('providers.probe', { connectionId: publicConnectionId, machineId }), 'Test public Provider before enabling'))
      .toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
    expect(await settle(execute('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true,
      connectionId: publicConnectionId, machineId }), 'Enable public Provider')).toMatchObject({ status: 'success' });
    expect(await readPublic()).toMatchObject({ authorized: true, grants: { enabledMachineIds: [machineId] } });
    expect(await settle(execute('providers.probe', { connectionId, machineId }), 'Test'))
      .toMatchObject({ status: 'success', models: [{ id: MODEL_ID }, { id: SECOND_MODEL_ID }] });
    expect(provider.listed.length).toBeGreaterThan(0);
    expect(provider.listed).not.toContain('other');
    expect(await readModels(execute)).toContain(MODEL_ID);

    // The stand-in Agent calls nobody, so the public address only has to reach it.
    expect(await readModels(execute, publicConnectionId)).toContain(PUBLIC_MODEL_ID);
    const publicSessionId = await start(execute, publicConnectionId, PUBLIC_MODEL_ID);
    const publicMessage = 'First message in a new Session with my public Provider';
    await send(execute, publicSessionId, publicMessage);
    await answerFromProvider(publicMessage, publicProvider);
    await stop(execute, publicSessionId);


    const sessionId = await start(execute, connectionId);
    await send(execute, sessionId, 'First message with my own Provider');
    const first = await agentWithProvider(provider.baseUrl);
    const firstInput = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes('First message with my own Provider'));
    if (!plain) await fixture.assertSessionAgentOutput(guest, sessionId, fakeClaudeEchoResponseText(firstInput));
    const inherited = await delegate(execute, sessionId, [first.invocationId]);
    const seen = [first.invocationId, inherited, await delegate(execute, sessionId, [first.invocationId, inherited], connectionId)];
    expect(await filesContaining(testDir, key)).toEqual([]);
    if (plain) {
      for (const shutdown of ['crash', 'graceful'] as const) {
        const previousPid = machine.daemon.state.pid;
        await machine.restart(shutdown === 'graceful' ? 'graceful' : undefined);
        expect(machine.daemon.state.pid).not.toBe(previousPid);
        const message = shutdown === 'crash' ? 'Message after a daemon crash' : 'Message after a daemon restart';
        await send(execute, sessionId, message);
        await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(message), { invocationId: first.invocationId });
      }
    } else {
      await stop(execute, sessionId);
      await machine.restart();
      await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.credentials.token, sessionId)).active,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Session waits for the guest after service restart' });
      const message = 'Message after a restart';
      await send(execute, sessionId, message);
      const continued = await agentWithProvider(provider.baseUrl, ...seen).catch(async cause => {
        const session = await readSession(sessionId);
        const queue = await listPendingQueueV2({
          baseUrl: fixture.server.baseUrl, token: guest.credentials.token, sessionId, includeDiscarded: true,
        });
        throw new Error(`The Session did not wake after daemon restart: ${JSON.stringify({
          active: session.active,
          activationReason: PendingActivationFailureDetailsV1Schema.safeParse(session.pendingActivationFailureDetails).data?.runtimeReason,
          runtimeIssue: session.lastRuntimeIssue?.code,
          queueStatus: queue.status,
          launchRefusalStages: await scopedLaunchRefusalStages(sessionId),
          messages: queue.data.pending?.map(row => 'deliveryStatus' in row ? row.deliveryStatus : undefined),
        })}`, { cause });
      });
      const continuedInput = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(message),
        { invocationId: continued.invocationId });
      await fixture.assertSessionAgentOutput(guest, sessionId, fakeClaudeEchoResponseText(continuedInput));
      seen.push(continued.invocationId);
      seen.push(await delegate(execute, sessionId, seen));
    }
    expect(await filesContaining(testDir, key)).toEqual([]);
    await stop(execute, sessionId);
    return { sessionId, seen };
  });

  // A fresh App opens the same conversation and changes the Provider for its next turn.
  const publicAnswer = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    // An encrypted guest wakes the Session by sending the next message.
    if (plain) await settle(execute('session.open', { sessionId, intent: 'resume' }), 'Reopen');
    await send(execute, sessionId, 'Second message after reopening');
    const reopened = await agentWithProvider(provider.baseUrl, ...seen).catch(async cause => {
      const session = await readSession(sessionId);
      const queue = await listPendingQueueV2({
        baseUrl: fixture.server.baseUrl, token: guest.credentials.token, sessionId, includeDiscarded: true,
      });
      throw new Error(`The Session did not wake for the pre-switch turn: ${JSON.stringify({
        active: session.active,
        activationReason: PendingActivationFailureDetailsV1Schema.safeParse(session.pendingActivationFailureDetails).data?.runtimeReason,
        launch: await scopedLaunchRefusalStages(sessionId),
        messages: queue.data.pending?.map(row => 'deliveryStatus' in row ? row.deliveryStatus : undefined),
      })}`, { cause });
    });
    await waitForFakeClaudeUserText(vendor.logPath, text => text.includes('Second message after reopening'),
      { invocationId: reopened.invocationId });
    const page = await openSession(sessionId);
    try {
      expect(await settle(execute('session.model.set', { sessionId, modelId: PUBLIC_MODEL_ID,
        providerConnectionId: publicConnectionId }), 'Choose public Provider')).toMatchObject({
        ok: true, status: 'armed',
        activeSelection: { modelId: MODEL_ID, providerConnectionId: connectionId },
        requestedSelection: { modelId: PUBLIC_MODEL_ID, providerConnectionId: publicConnectionId },
      });
      const answer = await sendAndSee(execute, sessionId, page.text,
        'Next message with my public Provider in the same Session', publicProvider);
      await stop(execute, sessionId);
      return answer;
    } finally {
      page.close();
    }
  });

  // Start the same Session in a fresh App after stopping its Agent.
  const reopenedPublicAnswer = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const page = await openSession(sessionId);
    try {
      await showsAnswer(page.text, publicAnswer.text, 'A reopened Session shows the public Provider answer');
      const answer = await sendAndSee(execute, sessionId, page.text,
        'Message with my public Provider after stopping the Agent', publicProvider);
      expect(answer.invocationId).not.toBe(publicAnswer.invocationId);
      await stop(execute, sessionId);
      return answer;
    } finally {
      page.close();
    }
  });

  const previousPid = machine.daemon.state.pid;
  await machine.restart();
  expect(machine.daemon.state.pid).not.toBe(previousPid);

  const switchedBackAnswer = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const page = await openSession(sessionId);
    const ask = async (message: string, expected: typeof privateProvider) => {
      const answer = await sendAndSee(execute, sessionId, page.text, message, expected);
      await waitFor(async () => !(await page.status()).stop,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'The Agent finishes the turn' });
      return answer;
    };
    const enableOriginal = async (enabled: boolean) => {
      expect(await settle(execute('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled,
        connectionId, machineId }), enabled ? 'Enable the first Provider again' : 'Disable the first Provider'))
        .toMatchObject({ status: 'success' });
    };
    try {
      const answer = await ask('Message with my public Provider after restarting the daemon', publicProvider);
      expect(answer.invocationId).not.toBe(reopenedPublicAnswer.invocationId);
      await enableOriginal(false);
      expect(await settle(execute('session.model.set', { sessionId, modelId: MODEL_ID, providerConnectionId: connectionId }),
        'Choose the disabled Provider')).toMatchObject({ ok: true, status: 'armed' });
      const refusedMessage = 'Try to talk to my disabled Provider';
      const refusedLocalId = randomUUID();
      expect(await settle(execute('session.message.send', { sessionId, message: refusedMessage, localId: refusedLocalId, reply: 'none' }),
        'Send with the disabled Provider selected')).toMatchObject({ status: 'accepted' });
      await waitForApi(async () => {
        const { status, data } = await listPendingQueueV2({
          baseUrl: fixture.server.baseUrl, token: guest.credentials.token, sessionId, includeDiscarded: true,
        });
        expect(status).toBe(200);
        expect(data.pending?.find(row => row.localId === refusedLocalId)).toMatchObject({
          deliveryStatus: { status: 'discarded', reason: 'session_model_transition_apply_failed' },
        });
        expect((await readSession(sessionId)).lastRuntimeIssue).toMatchObject({ code: 'provider_not_enabled_on_machine' });
        return true;
      }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'The disabled Provider refuses this exact message' });
      await ask('Message after my first Provider was refused', publicProvider);
      expect(await readFile(vendor.logPath, 'utf8')).not.toContain(refusedMessage);

      await enableOriginal(true);
      expect(await settle(execute('session.model.set', { sessionId, modelId: MODEL_ID,
        providerConnectionId: connectionId }), 'Choose the first Provider again')).toMatchObject({
        ok: true, status: 'armed',
        activeSelection: { modelId: PUBLIC_MODEL_ID, providerConnectionId: publicConnectionId },
        requestedSelection: { modelId: MODEL_ID, providerConnectionId: connectionId },
      });
      const switchedBack = await ask('Message after switching back to my first Provider', privateProvider);
      await stop(execute, sessionId);
      return switchedBack;
    } finally {
      page.close();
    }
  });

  const publicAnswerBeforeDeletion = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const page = await openSession(sessionId);
    try {
      await showsAnswer(page.text, switchedBackAnswer.text, 'A reopened Session shows the first Provider answer');
      const answer = await sendAndSee(execute, sessionId, page.text,
        'Message with my first Provider after stopping the Agent', privateProvider);
      expect(answer.invocationId).not.toBe(switchedBackAnswer.invocationId);
      await waitFor(async () => !(await page.status()).stop,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'The Agent finishes the turn' });

      const agentLog = () => readFile(vendor.logPath, 'utf8');
      expect(await agentLog()).not.toContain(SECOND_MODEL_ID);
      expect(await settle(execute('session.model.set', { sessionId, modelId: SECOND_MODEL_ID, providerConnectionId: connectionId }),
        'Choose another model on the first Provider')).toMatchObject({ ok: true });
      const otherModelMessage = 'Message on another model of my first Provider';
      await send(execute, sessionId, otherModelMessage);
      const otherModelInput = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(otherModelMessage));
      expect(await agentLog()).toContain(SECOND_MODEL_ID);
      if (plain) {
        await stop(execute, sessionId);
        return null;
      }

      await showsAnswer(page.text, fakeClaudeEchoResponseText(otherModelInput), 'The second model answers');
      await waitFor(async () => !(await page.status()).stop,
        { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'The Agent finishes the turn' });
      expect(await settle(execute('session.model.set', { sessionId, modelId: PUBLIC_MODEL_ID,
        providerConnectionId: publicConnectionId }), 'Choose the public Provider again')).toMatchObject({
        ok: true, status: 'armed', requestedSelection: { modelId: PUBLIC_MODEL_ID, providerConnectionId: publicConnectionId },
      });
      const publicAnswer = await sendAndSee(execute, sessionId, page.text,
        'Message on my public Provider before deleting its key', publicProvider);
      await stop(execute, sessionId);
      return publicAnswer;
    } finally {
      page.close();
    }
  });

  // The computer's owner neither sees nor may use it, and somebody who was not chosen reaches nothing there.
  expect(await listConnections(owner)).toEqual([]);
  const requestsSoFar = provider.listed.length;
  const ownerTest = await owner.executeAsPerson('providers.probe', { connectionId, machineId });
  expect(ownerTest.ok && (ownerTest.result as { status?: unknown }).status === 'success').toBe(false);
  expect(provider.listed).toHaveLength(requestsSoFar);
  expect(await stranger.executeAsPerson('providers.connections.describe', { machineId })).toMatchObject({ ok: false });

  if (publicAnswerBeforeDeletion) {
    await guest.withPersonActionClient(async (execute, _compose, openSession) => {
      // The catalog must release the key before it can be deleted. This Session still holds the selected public Provider grant.
      expect(await settle(execute('providers.connections.secrets.bind', { action: 'bindSecret', scope: 'account',
        connectionId: publicConnectionId, credentialSlotId: 'apiKey', savedSecretId: secretRef }), 'Replace the public Provider key'))
        .toMatchObject({ status: 'success' });
      const { secretId } = publicSecret;
      const { secrets: [secret] } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.list'].parse(
        await settle(execute('secrets.list', { secretId }), 'Read the public Saved Secret revision'));
      if (!secret) throw new Error('The public Saved Secret is missing before deletion');
      expect(await settle(execute('secrets.delete', { secretId, expectedUpdatedAt: secret.updatedAt }), 'Delete the public Saved Secret'))
        .toMatchObject({ deleted: true });

      const page = await openSession(sessionId);
      try {
        await showsAnswer(page.text, publicAnswerBeforeDeletion.text, 'The conversation is still readable after deleting the key');
        const message = 'Try to reopen my Session after deleting my public Provider key';
        await send(execute, sessionId, message);
        await waitForApi(async () => {
          expect(await readSession(sessionId)).toMatchObject({
            active: false, pendingActivationFailureDetails: { reason: 'spawn-rejected', runtimeReason: 'saved_secret_unavailable' },
          });
          return true;
        }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Reopening needs the deleted Saved Secret' });
        expect(await readFile(vendor.logPath, 'utf8')).not.toContain(message);
      } finally {
        page.close();
      }
    });
  }

  // Each key was for one request: once the guest turns the Provider off there, nothing there can use it any more.
  expect(await settle(guest.executeAsPerson('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: false,
    connectionId, machineId }), 'Turn off')).toMatchObject({ status: 'success' });
  expect(await settle(guest.executeAsPerson('providers.probe', { connectionId, machineId }), 'Test after turning off'))
    .toMatchObject({ status: 'error', error: { code: 'provider_not_enabled_on_machine' } });
  expect(provider.listed).toHaveLength(requestsSoFar);

  // Neither the guest's Provider key nor their Account key crossed the Home readably.
  // The key was for those uses only: no file, log or transcript on the computer or at the Home has it.
  const crossed = fixture.requestProxy!.upgradedMessages().join('\n');
  for (const secret of [key, publicKey]) {
    expect(await filesContaining(testDir, secret)).toEqual([]);
    expect(crossed).not.toContain(secret);
  }
  if (!plain) {
    for (const secret of [guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]) {
      for (const encoding of ['base64', 'base64url', 'hex'] as const) expect(crossed).not.toContain(Buffer.from(secret).toString(encoding));
    }
  }
}

it.each(['plain', 'encrypted'] as const)('uses a guest\'s own Provider on a computer shared with them (%s)', mode => exerciseGuestProvider(mode));

it('recovers encrypted guest Start publication on a shared computer', () => exerciseGuestProvider('encrypted', 'start-publication'));

it('switches Agents with a guest’s own Provider on a shared computer (plain)', () => exerciseGuestProvider('plain', 'switch'));
