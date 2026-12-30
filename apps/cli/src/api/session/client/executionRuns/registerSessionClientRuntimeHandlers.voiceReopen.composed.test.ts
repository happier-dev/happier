import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => (
  createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>())
));

import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { createActionExecutor, FeaturesResponseSchema } from '@happier-dev/protocol';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { writeExecutionRunActivityMarker } from '@/agent/runtime/bridges/executionRun/activityMarkers';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { gcExecutionRunMarkers } from '@/daemon/executionRunRegistry';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { admitRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

const homeIdentity = 'fixture-home';
const runId = 'voice-run';
/** The fixture Home's second person: the one who reopens the Run. */
const openerId = 'guest-account';
const tokenOf = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
const openerToken = tokenOf(openerId);
const requesterPrompt = 'REQUESTER-PRIVATE-VOICE-PROMPT';
const sessionPersonPrompt = 'SESSION-PERSON-PRIVATE-VOICE-PROMPT';

/** A Run a colleague started in somebody else's Session; the Agent's process then ended. */
async function retainColleagueRun(kind: 'Voice' | 'ordinary', sessionId: string, directory: string,
  requester: NonNullable<ExecutionRunState['requesterWorkAttributionV1']>): Promise<void> {
  const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
  const run: ExecutionRunState = {
    runId, callId: 'run-call', sidechainId: 'run-side', sessionId, depth: 0, intent: kind === 'Voice' ? 'voice_agent' : 'delegate',
    backendId: 'claude', backendTarget, instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1, launch: { cwd: directory, modelId: 'voice-model' },
    ...(kind === 'ordinary' ? { resumeHandle: { kind: 'provider_session.v1' as const,
      backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: 'run-thread' } } : {
      resumeHandle: { kind: 'voice_agent_sessions.v1' as const, backendTarget: readBackendTargetRefV2(backendTarget),
        chatProviderSessionId: 'voice-thread', commitProviderSessionId: 'voice-thread' },
      voiceAgentConfig: { chatModelId: 'voice-model', commitModelId: 'voice-model', commitIsolation: false, permissionIntent: 'read-only',
      idleTtlSeconds: 60, initialContext: '', initialContextMode: 'bootstrap', verbosity: 'short', disabledActionIds: [],
      transcript: { persistenceMode: 'ephemeral', epoch: 0 } } }),
    requesterWorkAttributionV1: requester,
  };
  await writeExecutionRunActivityMarker({ runId, nowMs: 10, opts: { force: true }, runs: new Map([[runId, run]]),
    controllers: new Map(), enqueueMarkerWrite: async (_id, write) => { await write(); } });
  await gcExecutionRunMarkers({ nowMs: 20, terminalTtlMs: 100, isPidAlive: () => false, isPidSafeHappyProcess: () => false });
}

it.each([
  { kind: 'Voice', opens: 'the colleague who started it', startedBy: openerId, isAdmitted: true, agentStarts: true, reopens: true },
  { kind: 'Voice', opens: 'the colleague, but the Agent does not start', startedBy: openerId, isAdmitted: true, agentStarts: false, reopens: false },
  { kind: 'Voice', opens: 'somebody else', startedBy: 'another-colleague', isAdmitted: true, agentStarts: true, reopens: false },
  { kind: 'Voice', opens: 'a request without an admission', startedBy: openerId, isAdmitted: false, agentStarts: true, reopens: false },
  { kind: 'ordinary', opens: 'the colleague who started it', startedBy: openerId, isAdmitted: true, agentStarts: true, reopens: true },
  { kind: 'new Voice', opens: 'a colleague who starts one', startedBy: openerId, isAdmitted: true, agentStarts: true, reopens: true },
  { kind: 'Voice', opens: 'the encrypted colleague who started it', startedBy: openerId, isAdmitted: true, agentStarts: true, reopens: true, encrypted: true },
  { kind: 'new Voice', opens: 'an encrypted colleague who starts one', startedBy: openerId, isAdmitted: true, agentStarts: true, reopens: true, encrypted: true },
  { kind: 'new Voice', opens: 'an encrypted colleague whose saved prompt is unavailable', startedBy: openerId, isAdmitted: true, agentStarts: true, reopens: true, encrypted: true, omittedPrompt: true },
] as const)('opens the $kind Run with the Account of its own requester only: $opens',
async (scenario) => {
  const { kind, startedBy, isAdmitted, agentStarts, reopens } = scenario;
  const mode = 'encrypted' in scenario ? 'e2ee' : 'plain';
  const readers = new Set<string>();
  const sessionKey = nacl.randomBytes(32);
  const machineId = 'voicerun29-fixture-machine';
  const requesterBearer = mode === 'e2ee' ? createOtherComputerSignInToken(openerId, machineId) : openerToken;
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true, machineId,
    replayTranscript: { guestToken: requesterBearer, rows: [], observeRead: () => {} },
    registerHomeRoutes: home => {
      home.addHook('preHandler', async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${requesterBearer}`) return;
        readers.add(request.url.split('?')[0]!);
        if (request.url.startsWith('/v1/account/encryption/currentness')) {
          return reply.send({ mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
        }
        if (request.url === '/v1/account/encryption') return reply.send({ mode, updatedAt: 1 });
        if (mode === 'e2ee' && request.url.startsWith('/v2/account/settings')) return reply.code(403).send({});
        if (request.url.startsWith('/v2/account/settings')) return reply.send({ content: { t: 'plain', v: {} }, version: 1 });
      });
    },
    run: async fixture => {
      const owner = fixture.requesterWorkAttributionV1;
      const { sessionId } = fixture.session;
      if (kind !== 'new Voice') await retainColleagueRun(kind, sessionId, fixture.directory, { ...owner, accountId: startedBy });
      const installation = mode === 'e2ee' ? await readOrCreateInstallationIdentity() : undefined;
      const actionId = kind === 'new Voice' ? 'execution.run.start' : 'execution.run.ensure';
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-reopen', binding: {
        accountId: openerId, custodianAccountId: owner.accountId, admittedMachineRole: 'use',
        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: mode, serverIdentityId: homeIdentity,
        machineId: owner.machineId, installationId: installation?.installationId ?? owner.installationId, actionId,
        requestId: 'voice-reopen', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: owner.machineId },
        ...(mode === 'e2ee' ? { fullRequesterStart: true } : {}) } });
      const common = { serverId: owner.serverId, serverIdentityId: homeIdentity,
        serverHttpBaseUrl: fixture.serverHttpBaseUrl, isCurrent: async () => true };
      const prepareEncryptedAdmission = async (identity: NonNullable<typeof installation>) => {
        const purpose = { kind: 'external_action' } as const;
        const sealed = sealExternalActionRequesterAccountContextV1({
          ...await readOwnInstallationRecipient(identity), authorization, purpose, credentials: { token: requesterBearer },
          transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
          invocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'present_user',
            requesterPolicy: { actionId, requestId: 'voice-reopen', approvalRequired: false } },
          runSignIns: { defaultsByAgentTargetKey: {}, accounts: [],
            ...('omittedPrompt' in scenario ? { startContentOmissions: ['prompt_library'] } : {
              startContent: { kind: 'direct', content: { prompts: { inheritedBlocks: [requesterPrompt], sessionBlocks: [] } } },
            }) },
          randomBytes: nacl.randomBytes,
        });
        return await prepareRequesterAccountActionContext({
          ...common, authorization: sealed, purpose, machineId: owner.machineId, installationId: identity.installationId,
          installationPrivateKey: Buffer.from(identity.privateKey, 'base64url'), isCustodyCurrent: async () => true,
          isRetainedCustodyCurrent: async () => true, createExecutor: () => createActionExecutor({}),
        });
      };
      const admitted = !isAdmitted ? null : installation ? await prepareEncryptedAdmission(installation)
        : await admitRequesterAccountActionContext({ ...common, authorization, credentials: { token: openerToken, encryption: null } });
      if (isAdmitted && !admitted) throw new Error('The opener was not admitted');

      // The daemon's admitted-facts read is the process boundary for the Session person's facts.
      const readAdmittedFacts = vi.fn(async () => ({ kind: 'session_voice_prompt',
        preparation: { systemAppendBlocks: [sessionPersonPrompt], memoryRecallGuidanceEnabled: false, disabledActionIds: [] } }));
      let manager: ExecutionRunHostBridge | undefined;
      const metadata = createTestMetadata({ path: fixture.directory, machineId: owner.machineId });
      const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
        setExecutionRunWorkerUpdateSource: source => { manager = source as unknown as ExecutionRunHostBridge; },
      } });
      const environment = { ...process.env };
      const unexpected = async (): Promise<never> => { throw new Error('Unexpected Session write'); };
      const registration = hostedSessionScope.run({
        environment, runtimeConfiguration: new SessionRuntimeConfiguration(environment), termination: undefined, sessionId,
        protectedRequesterLaunch: { projection: { accountId: 'session-person', serverId: owner.serverId, sessionId, versionFloor: 0,
          homeServerIdentityId: homeIdentity } },
      }, () => registerSessionClientRuntimeHandlers({
        rpcHandlerManager: session.rpcHandlerManager, token: tokenOf('session-person'), serverId: owner.serverId,
        serverUrl: fixture.serverHttpBaseUrl,
        sessionRuntimeControls: { resolveAccountSettingsSnapshot: Object.assign(unexpected, { readAdmittedFacts }) as never },
        readOwnerAccountCredentials: async () => null,
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}) },
        metadataPath: fixture.directory, metadata, sessionId, session, getSessionMetadata: () => metadata,
        enqueueSessionUserMessage: unexpected, enqueueUserTextMessageCommitted: unexpected,
        enqueueAgentMessageCommitted: unexpected, enqueueVoiceAgentTranscriptTurnCommitted: unexpected,
        sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }),
        getTranscriptQueryContext: () => mode === 'e2ee'
          ? { encryptionMode: mode, encryptionKey: sessionKey, encryptionVariant: 'dataKey' }
          : { encryptionMode: mode },
        persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
      }));
      try {
        if (!manager) throw new Error('Missing production Run host');
        const host = manager;
        // The native Agent process and its catalog are the external boundary.
        const delivered = Promise.withResolvers<string>();
        const native = host as unknown as { createExecutionRunRuntime: () => unknown; resolveExecutionRunProfileCatalog: () => Promise<unknown> };
        // Whose sign-in the Agent is launched with is read from the Run at this moment.
        const launchedFor: Array<string | undefined> = [];
        vi.spyOn(native, 'createExecutionRunRuntime').mockImplementation(() => {
          const opening = kind === 'new Voice' ? host.listPublic()[0]?.runId ?? runId : runId;
          launchedFor.push(host.get(opening)?.executionAuthorization?.binding.accountId);
          if (!agentStarts) throw new Error('The Agent did not start');
          return createTestExecutionRunHostRuntime({
            resumeSupported: true, replayResumeSupported: true, onSendPrompt: (_id, prompt) => { delivered.resolve(prompt); } });
        });
        vi.spyOn(native, 'resolveExecutionRunProfileCatalog').mockResolvedValue({
          profileCatalog: buildExecutionRunProfileCatalog(), engineRegistry: {} });
        const deps = createExecutionRunRpcActionDeps({ manager: host, isExecutionRunsEnabled: () => true, policy: resolveExecutionRunPolicy(),
          context: { cwd: fixture.directory, sessionId, machineId: owner.machineId, serverId: owner.serverId,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { voice: { enabled: true } } }) }) } });

        readers.clear();
        const request = { surface: 'voice', authority: 'present_user', actionCaller: { kind: 'host' },
          ...(admitted ? { externalActionExecutionAuthorization: admitted.authorization } : {}) } as const;
        const reopened = kind !== 'new Voice' ? await deps.executionRunEnsure!(sessionId, { runId, resume: true }, request)
          : await deps.executionRunStart(sessionId, ExecutionRunStartRequestSchema.parse({ intent: 'voice_agent',
            backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: '', modelId: 'voice-model',
            chatModelId: 'voice-model', commitModelId: 'voice-model', permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'streaming', connectedServices: { v: 2, bindingsByServiceId: {} },
            transcript: { persistenceMode: 'persistent', epoch: 7 } }),
          { ...request, runtimeAccountContext: { ...request, serverId: owner.serverId, runtimeAccountId: owner.accountId,
            actionCaller: { kind: 'host' } } });

        expect(readAdmittedFacts).not.toHaveBeenCalled();
        if (!reopens) {
          expect(reopened).toMatchObject({ ok: false, ...(agentStarts ? { errorCode: REQUESTER_ADMITTED_FACTS_UNAVAILABLE } : {}) });
          if (agentStarts) {
            expect(launchedFor).not.toContain(openerId);
            expect([...readers]).toEqual([]);
          }
          // A Run that is not open keeps nobody's sign-in.
          expect(host.get(runId)?.executionAuthorization).toBeUndefined();
          return;
        }
        expect(reopened, JSON.stringify(reopened)).toMatchObject(kind === 'new Voice' ? { runId: expect.any(String) } : { ok: true });
        const openedRunId = 'runId' in reopened && typeof reopened.runId === 'string' ? reopened.runId : runId;
        expect(new Set(launchedFor)).toEqual(new Set([openerId]));
        if (kind === 'ordinary') return;
        const opened = host.get(openedRunId);
        expect(opened?.status, opened?.error?.code).toBe('running');
        expect(opened?.voiceAgentConfig).toMatchObject({
          transcript: kind === 'new Voice'
            ? { persistenceMode: 'persistent', epoch: 7 }
            : { persistenceMode: 'ephemeral', epoch: 0 },
        });
        // The next words prepare the prompt again, for the same person.
        const turn = await host.startTurnStream(openedRunId, { message: 'Hello again' });
        expect(turn, JSON.stringify(turn)).toMatchObject({ ok: true });
        const prompt = await delivered.promise;
        expect(prompt).not.toContain(sessionPersonPrompt);
        if ('omittedPrompt' in scenario) expect(prompt).not.toContain(requesterPrompt);
        else if (mode === 'e2ee') expect(prompt).toContain(requesterPrompt);
        if (mode === 'plain') expect(readers.size).toBeGreaterThan(0);
        else expect(readers.has('/v2/account/settings')).toBe(false);
        expect(readAdmittedFacts).not.toHaveBeenCalled();
      } finally {
        await registration.disposeExecutionRuns();
        await registration.dispose();
        await admitted?.dispose();
      }
    } });
}, 75_000);
