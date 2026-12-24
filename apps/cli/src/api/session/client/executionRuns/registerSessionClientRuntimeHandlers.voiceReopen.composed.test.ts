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
import { FeaturesResponseSchema } from '@happier-dev/protocol';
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
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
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
] as const)('opens the $kind Run with the Account of its own requester only: $opens',
async ({ kind, startedBy, isAdmitted, agentStarts, reopens }) => {
  const readers = new Set<string>();
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
    replayTranscript: { guestToken: openerToken, rows: [], observeRead: () => {} },
    registerHomeRoutes: home => {
      home.addHook('preHandler', async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${openerToken}`) return;
        readers.add(request.url.split('?')[0]!);
        if (request.url.startsWith('/v2/account/settings')) return reply.send({ content: { t: 'plain', v: {} }, version: 1 });
      });
    },
    run: async fixture => {
      const owner = fixture.requesterWorkAttributionV1;
      const { sessionId } = fixture.session;
      if (kind !== 'new Voice') await retainColleagueRun(kind, sessionId, fixture.directory, { ...owner, accountId: startedBy });
      const admitted = !isAdmitted ? null : await admitRequesterAccountActionContext({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-reopen', binding: {
          accountId: openerId, custodianAccountId: owner.accountId, admittedMachineRole: 'use',
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId: homeIdentity,
          machineId: owner.machineId, installationId: owner.installationId, actionId: kind === 'new Voice' ? 'execution.run.start' : 'execution.run.ensure',
          requestId: 'voice-reopen', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: owner.machineId } } }),
        credentials: { token: openerToken, encryption: null }, serverId: owner.serverId, serverIdentityId: homeIdentity,
        serverHttpBaseUrl: fixture.serverHttpBaseUrl, isCurrent: async () => true });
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
        getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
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
        const request = { surface: 'voice', authority: 'present_user',
          ...(admitted ? { externalActionExecutionAuthorization: admitted.authorization } : {}) } as const;
        const reopened = kind !== 'new Voice' ? await deps.executionRunEnsure!(sessionId, { runId, resume: true }, request)
          : await deps.executionRunStart(sessionId, ExecutionRunStartRequestSchema.parse({ intent: 'voice_agent',
            backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: '', modelId: 'voice-model',
            chatModelId: 'voice-model', commitModelId: 'voice-model', permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'streaming', connectedServices: { v: 2, bindingsByServiceId: {} } }),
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
        // The next words prepare the prompt again, for the same person.
        const turn = await host.startTurnStream(openedRunId, { message: 'Hello again' });
        expect(turn, JSON.stringify(turn)).toMatchObject({ ok: true });
        expect(await delivered.promise).not.toContain(sessionPersonPrompt);
        expect(readers.size).toBeGreaterThan(0);
        expect(readAdmittedFacts).not.toHaveBeenCalled();
      } finally {
        await registration.disposeExecutionRuns();
        await registration.dispose();
        await admitted?.dispose();
      }
    } });
}, 75_000);
