import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { executeNativeSessionDirectoryPreparation, NativeSessionDirectoryCommandSchema } from '@/rpc/handlers/fileSystem/sessionDirectoryEffect';
import { readFile, writeFile } from 'node:fs/promises';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { WorkspaceAddressV2Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { z } from 'zod';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { ExecutionRunStartResponseSchema, SessionCapabilitySelectionV1Schema } from '@happier-dev/protocol';
import { EXECUTION_RUN_START_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { applySessionCrewRowEditV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { reconcileRetainedExecutionRunRecord, retainExecutionRunState, readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { REQUESTER_SESSION_CREDENTIAL_FILE_ENV } from '@/daemon/sessionEncryption/requesterSessionCustody';
import { readStoredCredentials, writeCredentialsTokenOnly } from '@/persistence';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { registerOwnPresets } from './testkit/presetHome';
import { runRequesterAttributionCase } from './testkit/admittedSessionRun.composed';

const home = 'srv_admitted_home';
const computerOwnerAccountId = 'computer-owner';
const method = SESSION_RPC_METHODS.EXECUTION_RUN_START;

it('settles a guest’s saved Run requests as their Session host opens', async () => {
  const runId = 'guest-lost-run';
  const requestId = (requestRunId: string, providerRequestId: string) => buildRunScopedExecutionPermissionRequestId({
    runId: requestRunId, controllerOccurrenceId: 'original-controller', providerRequestId,
  });
  const approval = requestId(runId, 'approval');
  const question = requestId(runId, 'question');
  const sibling = requestId('guest-sibling-run', 'approval');
  await runRequesterAttributionCase('protected child', false, {
    parentRuntime: true,
    computerOwnerAccountId,
    parentAgentState: { requests: {
      [approval]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1 },
      [question]: { tool: 'AskUserQuestion', arguments: { questions: [] }, createdAt: 1 },
      [sibling]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: 1 },
    } },
    async beforeHostStart() {
      await retainExecutionRunState({
        runId, callId: 'guest-lost-call', sidechainId: 'guest-lost-sidechain', sessionId: 'admitted-session',
        depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        backendId: 'codex', instructions: 'Delegate', permissionMode: 'default',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
      });
      await reconcileRetainedExecutionRunRecord(runId, { nowMs: Date.now(), isPidAlive: () => false });
    },
    async run(fixture) {
      expect(fixture.requesterWorkAttributionV1.accountId).not.toBe(computerOwnerAccountId);
      await vi.waitFor(() => {
        expect(fixture.session.getAgentStateSnapshot()).toMatchObject({
          completedRequests: { [approval]: { status: 'canceled' }, [question]: { status: 'canceled' } },
        });
        expect(Object.keys(fixture.session.getAgentStateSnapshot()?.requests ?? {})).toEqual([sibling]);
      });
    },
  });
});

/**
 * A guest's Session on somebody else's computer that runs its guests' work without a separate
 * system user. The Session process is signed in as the guest; only the daemon's private custody
 * says whose computer it is. The person starts a Run there from the App.
 */
it('starts the guest\'s Review and other Runs on somebody else\'s computer, and nobody else\'s', { timeout: 120_000 }, async () => {
  let encrypted = false;
  await runRequesterAttributionCase('protected child', false, { parentRuntime: true, computerOwnerAccountId, agentNativeHome: true,
    runtimePluginIds: ['happier.agent.custom-acp'],
    // The guest's device sent no Agent along, and the daemon says so.
    readBroughtAgents: async () => ({ brought: null }),
    acpCatalog: directory => AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'their-agent', name: 'their-agent', title: 'My Agent',
      launch: { kind: 'command', command: process.execPath, args: [writeAcpTestAgentScript({ dir: directory, fileName: 'their-agent.mjs', source: `
        import { createInterface } from 'node:readline';
        for await (const line of createInterface({ input: process.stdin })) {
          const request = JSON.parse(line);
          if (request.id === undefined) continue;
          const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
          if (request.method === 'session/prompt') send({ method: 'session/update', params: { sessionId: 'their-agent', update: {
            sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"summary":"Looked at it.","deliverables":[]}' } } } });
          send({ id: request.id, result: request.method === 'initialize'
            ? { protocolVersion: 1, authMethods: [] } : request.method === 'session/new' ? { sessionId: 'their-agent' }
            : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
        }` })] }, env: {}, createdAt: 1, updatedAt: 1,
      capabilities: { supportsLoadSession: false, supportsModes: 'no', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no' } }] }),
    // The Home confirms a signed start only for the guest it lets use this computer.
    registerHomeRoutes: routes => {
      routes.post('/v1/actions/:actionId/execution-authorization/verify', async () => ({ ok: true }));
      routes.addHook('preValidation', async (request, reply) => {
        if (encrypted && request.url === '/v1/account/encryption/currentness') return reply.send({ mode: 'e2ee', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1, settingsVersion: 1, accountScopedWriteV2At: 1 });
        if (!request.url.endsWith('/execution-authorization/verify')) return;
        const { binding } = (request.body as { body: { binding: { accountId: string } } }).body;
        return binding.accountId === 'bob' ? reply.send({ ok: true }) : reply.code(403).send({ error: 'access_denied' });
      });
    },
    run: async fixture => {
    const { sessionId } = fixture.session;
    const guest = fixture.requesterWorkAttributionV1;
    expect(guest.accountId).not.toBe(computerOwnerAccountId);
    const installation = await readOrCreateInstallationIdentity();
    const { installationId } = installation;
    const recipient = await readOwnInstallationRecipient(installation);
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    let requests = 0;
    const start = async (actionId: 'review.start' | 'subagents.delegate.start', input: Readonly<{
      accountId?: string; reportedOwner?: string; ownCommand?: boolean; asOwner?: boolean; ownAgent?: string; }> = {}) => {
      const requestId = `guest-run-${++requests}`;
      const accountId = input.accountId ?? guest.accountId;
      const custodianAccountId = input.reportedOwner ?? computerOwnerAccountId;
      const params = { sessionId, intent: actionId === 'review.start' ? 'review' : 'delegate', instructions: 'Look at the change.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        backendTarget: input.ownAgent ? { kind: 'configuredAcpBackend', backendId: input.ownAgent }
          : { kind: 'agent', identity: fixture.agentIdentity }, modelSelection: null, connectedServices: null };
      const callerInputAuthorization = sealExternalActionRequesterAccountContextV1({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
          accountId, custodianAccountId, admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: encrypted ? 'e2ee' : 'plain', serverIdentityId: home, machineId: guest.machineId, installationId, actionId,
          requestId, requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId } } }),
        credentials: { token: fixture.credentials.token }, purpose: { kind: 'machine_rpc', method, params },
        ...recipient, randomBytes: nacl.randomBytes });
      return await fixture.rpc.handleRequest({ method: `${sessionId}:${method}`, params, traceId: requestId,
        requestId: `rpc_1111111${requests}-1111-4111-8111-111111111111`, callerAuthority: 'present_user',
        // A command such as `happier session run start` is not signed: the Home's word for the Session's owner carries it.
        ...(input.ownCommand ? {} : { callerInputAuthorization }),
        authorization: input.asOwner === false ? { kind: 'session.write', sessionId }
          : resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId, { admittedAgentStart: true })!,
        machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId: guest.machineId, installationId,
          role: 'use', encryptionMode: 'plain' },
      }, undefined, 'authenticated_home_socket').catch((error: unknown) => ({ thrown: String(error) }));
    };
    const started = { runId: expect.any(String) };
    expect(await start('review.start')).toMatchObject(started);
    expect(await start('subagents.delegate.start')).toMatchObject(started);
    expect(await start('subagents.delegate.start', { ownCommand: true })).toMatchObject(started);
    // Somebody who only takes part in the guest's Session starts nothing on this computer.
    expect(await start('subagents.delegate.start', { ownCommand: true, asOwner: false, accountId: 'participant' }))
      .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    // The Home names another owner than the one this computer is installed for.
    expect(await start('review.start', { reportedOwner: 'somebody-else' })).toMatchObject({ effectAttempted: false,
      failureCause: { errorCode: 'target_not_local' } });
    expect(await start('review.start', { accountId: 'stranger' })).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false,
      failureCause: { phase: 'rpc.admission.requester_account_preparation' } });
    const settle = async (started: unknown, state: object) => {
      if (!started || typeof started !== 'object' || !('runId' in started)) throw new Error(JSON.stringify(started));
      await vi.waitFor(async () => expect(await readRetainedExecutionRunRecord(String(started.runId))).toMatchObject({ state }), { timeout: 20_000 });
    };
    // An Agent the guest set up themselves works here as it does on their own computer.
    await settle(await start('subagents.delegate.start', { ownAgent: 'their-agent' }), { status: 'succeeded' });
    encrypted = true;
    expect(await start('subagents.delegate.start')).toMatchObject(started);
    // The list of Agents the guest set up stays encrypted here, so the Run ends with a reason of its own.
    await settle(await start('subagents.delegate.start', { ownAgent: 'their-agent' }), {
      status: 'failed', error: { code: 'own_agent_unavailable_on_machine', inputDispatch: 'not_attempted' } });
  } });
});

it.each([
  { member: 'with a Preset', withPreset: true, actionId: EXECUTION_RUN_START_ACTION_ID_V1 },
  { member: 'without a Preset', withPreset: false, actionId: EXECUTION_RUN_START_ACTION_ID_V1 },
  { member: 'through delegation', withPreset: false, actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1 },
  { member: 'through delegation with a Preset', withPreset: true, actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1 },
])('runs the guest lead’s named Crew member $member with the requester’s configured ACP command', { timeout: 120_000 },
  async ({ withPreset, actionId }) => {
    const rowId = 'inspect';
    const presetId = 'inspector-preset';
    const definitionId = 'same-agent-id';
    const instructions = 'Identify the changed functions.';
    const backendTarget = { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId } as const;
    const ownerToken = `header.${Buffer.from(JSON.stringify({ sub: computerOwnerAccountId, session: 'installed-terminal' })).toString('base64url')}.signature`;
    const crew = applySessionCrewRowEditV1({}, 'admitted-session', { kind: 'upsert', row: {
      rowId, as: 'subagent', label: 'Inspector', job: 'Inspect the change.',
      setup: withPreset ? { kind: 'preset', presetId, presetName: 'Inspector Preset' }
        : { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({}) },
    } });
    const makeCatalog = (directory: string, accountId: string) => {
      const script = writeAcpTestAgentScript({ dir: directory, fileName: `${accountId}.mjs`, source: `
        import { appendFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        for await (const line of createInterface({ input: process.stdin })) {
          const request = JSON.parse(line);
          if (request.id === undefined) continue;
          const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
          if (request.method === 'session/prompt') {
            appendFileSync(${JSON.stringify(join(directory, 'crew-prompts.jsonl'))}, JSON.stringify({
              accountId: ${JSON.stringify(accountId)}, presetValue: process.env.CREW_TEST_VALUE ?? null,
              prompt: request.params.prompt,
            }) + '\\n');
            send({ method: 'session/update', params: { sessionId: 'inspector', update: {
              sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"summary":"Checked.","deliverables":[]}' } } } });
          }
          send({ id: request.id, result: request.method === 'initialize'
            ? { protocolVersion: 1, authMethods: [] } : request.method === 'session/new' ? { sessionId: 'inspector' }
            : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
        }` });
      return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: definitionId, name: definitionId, title: accountId,
        launch: { kind: 'command', command: process.execPath, args: [script] }, env: {}, createdAt: 1, updatedAt: 1,
        capabilities: { supportsLoadSession: false, supportsModes: 'no', supportsModels: 'unknown',
          supportsConfigOptions: 'unknown', promptImageSupport: 'no' } }] });
    };
    let installedCatalog: ReturnType<typeof makeCatalog>;
    let guestPresetRevision = 2;
    await runRequesterAttributionCase('protected child', false, {
      parentRuntime: true, nativeParentTurn: true, computerOwnerAccountId, agentNativeHome: true,
      runtimePluginIds: ['happier.agent.custom-acp'], parentMetadata: { ...crew, machineId: 'admitted-machine' },
      async readBroughtAgents() {
        // With no device-supplied definition, a read of the ambient catalog would see the installed sign-in.
        vi.stubEnv(REQUESTER_SESSION_CREDENTIAL_FILE_ENV, undefined);
        expect((await readStoredCredentials())?.token).toBe(ownerToken);
        return { brought: null };
      },
      acpCatalog(directory) {
        installedCatalog = makeCatalog(directory, computerOwnerAccountId);
        return makeCatalog(directory, 'bob');
      },
      acceptsHomeRequest: request => request.headers.authorization === `Bearer ${ownerToken}`
        && (request.url === ACP_CATALOG_ROWS_ROUTE_V1 || request.url.startsWith('/v1/account/encryption') || request.url === '/v2/account/settings'),
      registerHomeRoutes(home) {
        registerOwnPresets(presetId, 'CREW_TEST_VALUE', undefined, accountId => accountId === 'bob' ? guestPresetRevision : 99)(home);
        home.addHook('preValidation', async (request, reply) => {
          if (request.url === ACP_CATALOG_ROWS_ROUTE_V1 && request.headers.authorization === `Bearer ${ownerToken}`) {
            return reply.send({ status: 'present', revision: 1, content: { t: 'plain', v: installedCatalog } });
          }
        });
      },
      async run(fixture) {
        const { sessionId } = fixture.session;
        const { accountId } = fixture.requesterWorkAttributionV1;
        expect(accountId).not.toBe(computerOwnerAccountId);
        await fixture.submitLeadPrompt('Ask the Inspector to inspect.');
        const credentialFile = process.env[REQUESTER_SESSION_CREDENTIAL_FILE_ENV];
        await writeCredentialsTokenOnly({ token: ownerToken });
        const runInput = { sessionId, crewRowId: rowId, instructions, permissionMode: 'read_only',
          retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
        const delegate = actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1;
        try {
          const start = () => fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
            toolName: 'action_execute', toolCallId: crypto.randomUUID(),
            args: { actionId, input: delegate ? { ...runInput, backendTargetKeys: [buildBackendTargetKeyV2(backendTarget)] }
              : { ...runInput, intent: 'delegate', backendTarget } },
          });
          const started = await start();
          expect(started, JSON.stringify({ started, home: fixture.readHomeBoundary(), daemon: fixture.daemonObservations }))
            .toMatchObject({ ok: true, result: delegate ? { results: [{ ok: true, result: { runId: expect.any(String) } }] }
              : { runId: expect.any(String) } });
          const payload = (started as { result: unknown }).result;
          const { runId } = ExecutionRunStartResponseSchema.parse(delegate ? (payload as { results: [{ result: unknown }] }).results[0].result : payload);
          const retained = await vi.waitFor(async () => {
            const record = await readRetainedExecutionRunRecord(runId);
            expect(['succeeded', 'failed']).toContain(record?.state.status);
            return record;
          }, { timeout: 20_000 });
          expect(retained, JSON.stringify(retained?.state.error)).toMatchObject({ state: {
            status: 'succeeded',
            launch: { actionRequestAttributionV1: { requester: { accountId } },
              launchOrigin: { kind: 'session', sessionId, crewRowId: rowId } },
            ...(withPreset ? { launchProfileId: presetId, launchProfileRevision: { record: 2 } } : {}),
          } });
          const prompts = (await readFile(join(fixture.directory, 'crew-prompts.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
          expect(prompts).toEqual([{
            accountId, presetValue: withPreset ? `${accountId}-value` : null, prompt: expect.any(Array),
          }]);
          expect(JSON.stringify(prompts[0].prompt)).toContain(instructions);
          if (withPreset) {
            guestPresetRevision = 3;
            const next = await start();
            expect(next).toMatchObject({ ok: true, result: delegate ? { results: [{ ok: true, result: { runId: expect.any(String) } }] }
              : { runId: expect.any(String) } });
            const nextPayload = (next as { result: unknown }).result;
            const nextRunId = ExecutionRunStartResponseSchema.parse(delegate ? (nextPayload as { results: [{ result: unknown }] }).results[0].result : nextPayload).runId;
            await vi.waitFor(async () => expect(await readRetainedExecutionRunRecord(nextRunId)).toMatchObject({
              state: { status: 'succeeded', launchProfileId: presetId, launchProfileRevision: { record: 3 } },
            }), { timeout: 20_000 });
            expect(await readRetainedExecutionRunRecord(runId)).toMatchObject({
              state: { launchProfileRevision: { record: 2 } },
            });
          }
        } finally {
          vi.stubEnv(REQUESTER_SESSION_CREDENTIAL_FILE_ENV, credentialFile);
        }
      },
    });
  });

it.each(['own Preset', 'older brought environment'] as const)(
  'reopens the guest’s kept Run in their own Session after restarting the daemon (%s)', async launch => {
  await runRequesterAttributionCase('protected child', true, {
    computerOwnerAccountId,
    agentNativeHome: true,
    resume: true,
    registerHomeRoutes: registerOwnPresets('guest-preset', 'PRESET_CHOICE'),
    tools: { async executeAccountAction() { throw new Error('Unexpected Account Action'); } },
    async run(fixture) {
      const guest = fixture.requesterWorkAttributionV1;
      expect(guest.accountId).not.toBe(computerOwnerAccountId);
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
      if (!agentId) throw new Error('Missing fixture Agent identity');
      const backendTarget = { kind: 'builtInAgent' as const, agentId };
      const runId = 'guest-kept-run';
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      // The registry holds only the durable admission and the Agent's checkpoint.
      const previousSelection = { profileId: 'guest-preset' };
      await retainExecutionRunState({
        runId, callId: 'guest-kept-call', sidechainId: 'guest-kept-sidechain', sessionId: fixture.session.sessionId,
        depth: 0, intent: 'delegate', backendId: agentId, backendTarget, instructions: 'Continue the work.',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, requesterWorkAttributionV1: guest, launchProfileId: 'guest-preset',
        admittedAccountId: guest.accountId,
        nativeRequester: { kind: 'isolated', separationRequired: true, requester: guest },
        launch: { cwd: join(fixture.directory, 'child-workspace'), connectedServicesSelection: null,
          capabilitySelection: SessionCapabilitySelectionV1Schema.parse({ skills: { forceIncludeSkillIds: ['skill-child'] } }),
          ...(launch === 'older brought environment' ? { startEnvironment: { names: ['PRESET_CHOICE'], selection: previousSelection } } : {}) },
        resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget),
          providerSessionId: 'registry-native-session' },
      });
      await fixture.restartDaemon();

      const invoke = (rpcMethod: string, extra = {}) => fixture.rpc.invokeLocal(
        rpcMethod, { runId, ...extra }, { verifiedPeerAuthority: 'present_user' });
      const resumed = await invoke(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, { resume: true });
      if (launch === 'older brought environment') {
        expect(resumed).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable',
          error: "The saved secret for 'PRESET_CHOICE' is unavailable." });
        expect(native.opens).toHaveLength(0);
        return;
      }
      expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
      await native.waitForOpens(1);
      expect(native.opens[0]).toMatchObject({ kind: 'resume', providerSessionId: 'registry-native-session' });
      // The record names the Preset only; the values are the guest's current ones.
      expect(native.opens[0]?.launchEnvironment?.values.PRESET_CHOICE).toBe(`${guest.accountId}-value`);
      expect(native.opens[0]?.skills?.items).toEqual(expect.arrayContaining([expect.objectContaining({ skillId: 'skill-child' })]));
      expect(native.opens[0]?.mcpServers?.happier).toBeDefined();
      expect(await readRetainedExecutionRunRecord(runId)).toMatchObject({ state: { admittedAccountId: guest.accountId } });
      expect(await invoke(SESSION_RPC_METHODS.EXECUTION_RUN_STOP)).toMatchObject({ ok: true });
    },
  });
});

it('starts two direct helpers in one completed separate worktree and reopens their exact address', { timeout: 120_000 }, async () => {
  const requesterUid = 42424;
  const openedDirectories: string[] = [];
  await runRequesterAttributionCase('protected child', true, {
    computerOwnerAccountId,
    agentNativeHome: true,
    ...(process.platform === 'linux' ? { sharedWorktreeAgentIsolation: owner => ({
      read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }),
      async prepareMember({ requesterIdentity }) {
        expect(requesterIdentity.requester).toMatchObject({ accountId: owner.accountId, machineId: owner.machineId });
        expect(requesterIdentity.homeServerIdentityId).toBe(home);
        return { identity: { ...deriveAgentIsolationMemberIdentity(requesterIdentity), agentUid: requesterUid, agentGid: requesterUid },
          daemonObservation: { daemonIdentity: 'nonRoot', daemonUsername: 'test-daemon', daemonUid: 42423, daemonPrimaryGroup: 'test-daemon' } };
      },
    }) } : {}),
    async sharedWorktreeFilesystemEffect({ preparedIdentity, signal }) {
      // The RunAs process/pipe is the boundary here. The command still runs the
      // real Session directory preparation and Git, including post-checkout.
      expect(preparedIdentity.kind).toBe('member');
      expect(preparedIdentity.identity.agentUid).toBe(requesterUid);
      return {
        async request(raw) {
          const command = NativeSessionDirectoryCommandSchema.parse(raw);
          openedDirectories.push(command.request.checkoutCreationDraft?.displayName ?? '');
          const variable = 'HAPPIER_TEST_WORKTREE_USER';
          const previous = process.env[variable];
          try {
            process.env[variable] = 'requester';
            return await executeNativeSessionDirectoryPreparation(command, signal);
          } finally {
            if (previous === undefined) delete process.env[variable];
            else process.env[variable] = previous;
          }
        },
        dispose: async () => {},
      };
    },
    runtimePluginIds: ["happier.scm.backend.git"],
    resume: true,
    directOwner: true,
    tools: { async executeAccountAction() { throw new Error('Unexpected Account Action'); } },
    async run(fixture) {
      const { directory, session, requesterWorkAttributionV1: owner } = fixture;
      const git = (...args: string[]) => runScmExecutable(directory, 'git', args);
      git('init');
      git('config', 'user.name', 'Worktree fixture');
      git('config', 'user.email', 'worktree@example.invalid');
      await writeFile(join(directory, 'tracked.txt'), 'lead checkout\n');
      await writeFile(join(directory, '.gitignore'), 'setup.local\n');
      await writeFile(join(directory, '.worktreeinclude'), 'setup.local\n');
      await writeFile(join(directory, 'setup.local'), 'prepared on this Machine\n');
      git('add', 'tracked.txt', '.gitignore', '.worktreeinclude');
      git('commit', '-m', 'Create lead checkout');
      if (process.platform === 'linux') {
        await writeFile(join(directory, '.git', 'hooks', 'post-checkout'),
          '#!/bin/sh\nprintf "%s\\n" "${HAPPIER_TEST_WORKTREE_USER:-daemon}" > setup.checkout-user\n',
          { mode: 0o755 });
      }
      const { installationId } = await readOrCreateInstallationIdentity();
      const sessionId = session.sessionId;
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      let sequence = 0;
      const invoke = (method: string, params: unknown) => fixture.rpc.handleRequest({
        method: `${sessionId}:${method}`, params, traceId: `direct-worktree-${++sequence}`,
        requestId: `rpc_1111111${sequence}-1111-4111-8111-111111111111`, callerAuthority: 'present_user',
        authorization: resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId, { admittedAgentStart: true })!,
        machineAdmission: { actorAccountId: owner.accountId, custodianAccountId: computerOwnerAccountId,
          machineId: owner.machineId, installationId, role: 'use', encryptionMode: 'plain' },
      }, undefined, 'authenticated_home_socket');
      const execute = createActionExecutor({
        executionRunStart: (sessionId, request) =>
          invoke(SESSION_RPC_METHODS.EXECUTION_RUN_START, { ...request, sessionId }),
      });
      const context = { surface: 'ui' as const, authority: 'present_user' as const,
        defaultSessionId: sessionId, serverId: owner.serverId, runtimeAccountId: owner.accountId };
      const target = buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity });
      const result = await execute.execute(SUBAGENTS_DELEGATE_START_ACTION_ID_V1, {
        sessionId, backendTargetKeys: [target, target], instructions: 'Inspect the prepared files.',
        retentionPolicy: 'resumable', workspaceChoice: { kind: 'shared_new_worktree', displayName: 'shared-files' },
      }, context);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { results: [
        { ok: true, result: { runId: expect.any(String) } },
        { ok: true, result: { runId: expect.any(String) } },
      ] } });
      if (!result.ok) throw new Error(result.error);
      const starts = z.object({ results: z.array(z.object({ result: z.object({
        runId: z.string(), workspace: WorkspaceAddressV2Schema,
      }) })) }).parse(result.result).results.map(item => item.result);
      const first = starts[0]!;
      const second = starts[1]!;
      expect(second.runId).not.toBe(first.runId);
      expect(second.workspace).toEqual(first.workspace);
      expect(first.workspace).toMatchObject({ serverId: home, machineId: owner.machineId });
      expect(first.workspace.rootPath).not.toBe(directory);
      expect(await readFile(join(first.workspace.rootPath, 'setup.local'), 'utf8')).toBe('prepared on this Machine\n');
      if (process.platform === 'linux') {
        expect(await readFile(join(first.workspace.rootPath, 'setup.checkout-user'), 'utf8')).toBe('requester\n');
        expect(openedDirectories).toEqual(['shared-files']);
      }
      expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
      await vi.waitFor(async () => {
        if (native.opens.length !== 2) {
          const observations = await Promise.all(starts.map(({ runId }) =>
            invoke(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId })));
          expect(native.opens, JSON.stringify(observations)).toHaveLength(2);
        }
        expect(native.opens.map(request => request.cwd)).toEqual([first.workspace.rootPath, first.workspace.rootPath]);
      }, { timeout: 10_000 });
      const unavailableBase = await execute.execute(SUBAGENTS_DELEGATE_START_ACTION_ID_V1, {
        sessionId, backendTargetKeys: [target], instructions: 'Inspect the prepared files.',
        workspaceChoice: { kind: 'shared_new_worktree', displayName: 'missing-base', baseRef: 'no-such-ref' },
      }, context);
      expect(unavailableBase).toMatchObject({ ok: true, result: { results: [
        { ok: false, errorCode: 'checkout_failed', failureCause: { errorCode: 'ref_unavailable' } },
      ] } });
      expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(2);
      expect(session.getMetadataSnapshot()?.path).toBe(directory);
      expect(await readFile(join(directory, 'tracked.txt'), 'utf8')).toBe('lead checkout\n');
      for (const { runId } of starts) {
        expect(await invoke(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId })).toMatchObject({ ok: true });
      }
      const saved = await readRetainedExecutionRunRecord(first.runId);
      if (!saved?.state.launch || !('machineId' in first.workspace)) throw new Error('Missing retained Machine workspace');
      const otherMachineRunId = 'same-path-on-another-machine';
      // Represent the retained receipt from a different Machine where the path happens to match.
      await retainExecutionRunState({
        ...saved.state, runId: otherMachineRunId, launch: {
          ...saved.state.launch, workspace: { ...first.workspace, machineId: 'other-machine' },
        },
      }, undefined, saved.requesterWorkAttributionV1);
      const reopened = await fixture.restartRunHost();
      const scope = { scopedWorkProof: undefined, protectedObservationAccountId: owner.accountId };
      expect(await reopened.getForRequest(otherMachineRunId, sessionId, owner, scope)).toMatchObject({
        launch: { workspace: { ...first.workspace, machineId: 'other-machine' } },
      });

      const refused = await invoke(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
        sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
        instructions: 'Inspect the files.', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        modelSelection: null, connectedServices: null,
        sharedWorkspacePlacement: { kind: 'reuse_shared_worktree', producerRunId: otherMachineRunId },
      });
      expect(refused).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(native.opens).toHaveLength(2);

      for (const { runId, workspace } of starts) {
        expect(await reopened.getForRequest(runId, sessionId, owner, scope))
          .toMatchObject({ admittedAccountId: owner.accountId, launch: { workspace } });
        expect(reopened.getPublic(runId)).toMatchObject({ runId, workspace });
        expect(await reopened.getForRequest(runId, sessionId, { ...owner, accountId: computerOwnerAccountId }, {
          scopedWorkProof: undefined, protectedObservationAccountId: computerOwnerAccountId,
        })).toBeNull();
      }
    },
  });
});
