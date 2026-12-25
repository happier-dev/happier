import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => (
  createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>())
));

// The daemon's control route is another process; it answers with a prepared home.
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: async (input: { activationId?: string; connectedServices?: unknown }) => ({
    ok: true, result: { activationId: input.activationId ?? 'activation', env: {}, connectedServicesBindings: input.connectedServices } }),
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

// An Agent's own program answers for its models; this Agent has none.
vi.mock('@/capabilities/probes/agentModelsProbe', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/capabilities/probes/agentModelsProbe')>(),
  probeAgentModelsBestEffort: async () => ({ provider: 'test', source: 'dynamic', supportsFreeform: false,
    availableModels: [{ id: 'summary-model', name: 'Summary model' }] }),
}));
// It also declares no connected service, so the asker's own default account stands here as chosen.
vi.mock('@/session/services/agentConnectedDefaultRoutes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/session/services/agentConnectedDefaultRoutes')>();
  return { ...actual, readAgentConnectedDefaultRoutes: async (input: Parameters<typeof actual.readAgentConnectedDefaultRoutes>[0]) => ({
    purposeCatalog: null, selections: new Map(), dispositions: new Map(input.agentIds.map(id => [id, { kind: 'connected' }])) }) };
});

// The summary is a Run started through the Home, as the credentials it is given.
const { summaryStarts } = vi.hoisted(() => ({ summaryStarts: [] as Array<{ token: string; agent: unknown; model: unknown }> }));
vi.mock('@/session/actions/createCliActionExecutorFromCredentials', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/session/actions/createCliActionExecutorFromCredentials')>();
  return { ...actual, createCliActionExecutorFromCredentials: (params: Parameters<typeof actual.createCliActionExecutorFromCredentials>[0]) => {
    const executor = actual.createCliActionExecutorFromCredentials(params);
    return { ...executor, execute: async (...call: Parameters<typeof executor.execute>) => {
      if (call[0] !== 'execution.run.start') return await executor.execute(...call);
      const input = call[1] as { backendTarget: unknown; modelSelection?: { modelId: string }; modelId?: string };
      summaryStarts.push({ token: params.credentials.token, agent: input.backendTarget, model: input.modelSelection?.modelId ?? input.modelId });
      return { ok: true, result: { wait: { ok: true, status: 'succeeded', result: { latestToolResult: 'Summary of the blue door' } } } };
    } };
  } };
});

import { FeaturesResponseSchema, type SessionMessageV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { VoiceAgentTurnV1Schema } from '@happier-dev/protocol/messages/structured/voiceAgentTurnV1';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

const askerId = 'guest-account';
const askerToken = `header.${Buffer.from(JSON.stringify({ sub: askerId })).toString('base64url')}.signature`;
const agentTargetKey = 'agent:test.c42.attribution/agent';

/** Auto picks among the Agents a person left on, so two people who chose differently get different summaries. */
it.each([
  { asks: 'a person', by: 'person', askerUsesAgent: true },
  { asks: 'a person', by: 'person', askerUsesAgent: false },
  { asks: 'their Agent', by: 'agent', askerUsesAgent: true },
] as const)('summarizes earlier Voice history with the settings of the asking Account when $asks starts it (Agent on: $askerUsesAgent)', async ({ by, askerUsesAgent }) => {
  summaryStarts.length = 0;
  const rows: SessionMessageV1[] = [{ id: 'voice-1', seq: 1, createdAt: 1, sidechainId: null, content: { t: 'plain', v: {
    role: 'user', content: { type: 'text', text: 'We agreed on the blue door.' },
    meta: { happier: { kind: 'voice_agent_turn.v1', payload: VoiceAgentTurnV1Schema.parse({
      v: 1, epoch: 4, role: 'user', voiceAgentId: 'earlier-voice', ts: 1 }) } },
  } } }];
  const settings = (agentOn: boolean) => ({ backendEnabledByTargetKey: { [agentTargetKey]: agentOn } });
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: true },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) }),
    accountSettings: settings(!askerUsesAgent),
    replayTranscript: { guestToken: askerToken, rows, observeRead: () => {} },
    registerHomeRoutes: home => {
      home.addHook('preHandler', async (request, reply) => {
        if (request.url.startsWith('/v2/account/settings') && request.headers.authorization === `Bearer ${askerToken}`) {
          return reply.send({ content: { t: 'plain', v: settings(askerUsesAgent) }, version: 1 });
        }
      });
    },
    run: async fixture => {
      const installed = fixture.requesterWorkAttributionV1;
      const { sessionId } = fixture.session;
      const bridge = fixture.bridge!;
      const admitted = await admitRequesterAccountActionContext({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-voice', binding: {
          accountId: askerId, custodianAccountId: installed.accountId, admittedMachineRole: 'use',
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home',
          machineId: installed.machineId, installationId: installed.installationId, actionId: 'execution.run.start',
          requestId: 'voice-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: installed.machineId } } }),
        credentials: { token: askerToken, encryption: null }, serverId: installed.serverId, serverIdentityId: 'fixture-home',
        serverHttpBaseUrl: fixture.serverHttpBaseUrl, isCurrent: async () => true });
      if (!admitted) throw new Error('The requester was not admitted');
      const { executionRunStart } = createExecutionRunRpcActionDeps({ manager: bridge, isExecutionRunsEnabled: () => true, policy: resolveExecutionRunPolicy(),
        context: { cwd: fixture.directory, sessionId, machineId: installed.machineId, serverId: installed.serverId,
          serverUrl: fixture.serverHttpBaseUrl, runtimeAccountId: installed.accountId, readPromptCredentials: () => fixture.credentials,
          getServerFeaturesSnapshot: () => ({ status: 'ready',
            features: FeaturesResponseSchema.parse({ features: { voice: { enabled: true } } }) }),
          resolveProjectLaunchContext: async context => context.signal && (context.callerInputAuthorization
            || readRequesterAccountActionContext(context.externalActionExecutionAuthorization)) ? {
            ingress: { ...context, signal: context.signal, localActionContext: { ...context } }, isCurrent: () => !context.signal!.aborted,
            resolveRuntime: async () => { throw new Error('Voice prepares no Project here'); } } : null } });
      const caller = by === 'person'
        ? { surface: 'voice', authority: 'present_user', actionCaller: { kind: 'host' } } as const
        : { surface: 'agent', authority: 'account_automation',
          actionCaller: { kind: 'session', sessionId: 'asker-agent-session', starterDepth: 0, turnDepth: 0 } } as const;
      try {
        const started = await executionRunStart!(sessionId, {
          intent: 'voice_agent', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
          instructions: 'Listen.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          chatModelId: 'default', commitModelId: 'default', modelSelection: null, connectedServices: null,
          replay: { kind: 'voice_session.v1', previousSessionId: sessionId, transcriptEpoch: 4,
            strategy: 'summary_plus_recent', summaryRunner: { v: 1, mode: 'auto', permissionMode: 'read_only' } },
        }, { ...caller, externalActionExecutionAuthorization: admitted.authorization, serverId: installed.serverId,
          signal: new AbortController().signal });
        expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
        const { runId } = started as { runId: string };
        expect(summaryStarts).toEqual(askerUsesAgent ? [{ token: askerToken, model: 'summary-model',
          agent: { kind: 'agent', identity: fixture.agentIdentity } }] : []);
        const context = bridge.get(runId)?.voiceAgentConfig?.initialContext ?? '';
        expect(context).toContain('We agreed on the blue door.');
        expect(context.includes('Summary of the blue door')).toBe(askerUsesAgent);
      } finally {
        await admitted.dispose();
      }
    } });
}, 75_000);
