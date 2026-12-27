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

// The Agent's own program reports the installed model.
vi.mock('@/capabilities/probes/agentModelsProbe', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/capabilities/probes/agentModelsProbe')>(),
  probeAgentModelsBestEffort: async () => ({ provider: 'test', source: 'dynamic', supportsFreeform: false,
    availableModels: [{ id: 'summary-model', name: 'Summary model' }] }),
}));
import { ExecutionRunStartResponseSchema, FeaturesResponseSchema, type ExecutionRunPublicState, type SessionMessageV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { VoiceAgentTurnV1Schema } from '@happier-dev/protocol/messages/structured/voiceAgentTurnV1';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { resolveExecutionRunLaunchAuthority } from './requesterScope';

const askerId = 'guest-account';
const askerToken = `header.${Buffer.from(JSON.stringify({ sub: askerId })).toString('base64url')}.signature`;
const agentTargetKey = 'agent:test.c42.attribution/agent';

/** Auto picks among the Agents a person left on, so two people who chose differently get different summaries. */
it.each([
  { by: 'owner', outcome: 'summary' },
  { by: 'person', outcome: 'summary' },
  { by: 'agent', outcome: 'summary' },
  { by: 'person', outcome: 'disabled' },
  { by: 'person', outcome: 'failure' },
  { by: 'person', outcome: 'stop' },
] as const)('replays earlier Voice history for $by with summary outcome $outcome', async ({ by, outcome }) => {
  const isOwner = by === 'owner';
  const askerUsesAgent = outcome !== 'disabled';
  const previousSessionId = 'earlier-voice-carrier';
  const transcriptReaders: Array<string | undefined> = [];
  const published: ExecutionRunPublicState[] = [];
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
    accountSettings: settings(isOwner || !askerUsesAgent),
    ...(isOwner ? { agentNativeHome: true } : {}),
    parentModel: { modelId: 'carrier-model' },
    connectedAccounts: () => ({}),
    observePublicRunState: state => published.push(state),
    replayTranscript: { guestToken: askerToken, rows, observeRead: () => {} },
    registerHomeRoutes: (home, owner) => {
      home.get(`/v2/sessions/${previousSessionId}`, async () => ({ session: createSessionRecordFixture({
        id: previousSessionId, seq: 1, metadata: JSON.stringify({ machineId: 'earlier-machine' }), encryptionMode: 'plain',
      }) }));
      home.get(`/v1/sessions/${previousSessionId}/messages`, async request => {
        transcriptReaders.push(request.headers.authorization);
        return { messages: rows, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null };
      });
      home.get(`/v2/sessions/${previousSessionId}/system-records/latest`, async () => ({ record: null }));
      home.get(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, async request => (
        request.headers.authorization === `Bearer ${isOwner ? owner.token : askerToken}` ? {
          status: 'present', revision: 1, content: { t: 'plain', v: {
            key: 'purposes', value: { v: 1, bindings: [{
              purpose: { consumer: { pluginId: 'test.c42.attribution', localId: 'agent' }, purpose: 'upstream' },
              target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                accountId: 'asker-provider-account' } },
            }] },
          } },
        } : { status: 'absent' }
      ));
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
      const provider = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(request => provider.open(request));
      const requesterHomeId = 'asking-home';
      const admitted = isOwner ? null : await admitRequesterAccountActionContext({
        authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-voice', binding: {
          accountId: askerId, custodianAccountId: installed.accountId, admittedMachineRole: 'use',
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home',
          machineId: installed.machineId, installationId: installed.installationId, actionId: 'execution.run.start',
          requestId: 'voice-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: installed.machineId } } }),
        credentials: { token: askerToken, encryption: null }, serverId: requesterHomeId, serverIdentityId: 'fixture-home',
        serverHttpBaseUrl: fixture.serverHttpBaseUrl, isCurrent: async () => true });
      const rpc = { manager: bridge, isExecutionRunsEnabled: () => true, policy: resolveExecutionRunPolicy(),
        context: { cwd: fixture.directory, sessionId, machineId: installed.machineId,
          serverId: isOwner ? installed.serverId : requesterHomeId,
          serverUrl: isOwner ? fixture.serverHttpBaseUrl : 'http://installed-home.invalid',
          runtimeAccountId: installed.accountId, readPromptCredentials: () => fixture.credentials,
          readRequesterWorkAttributionV1: async () => installed,
          getServerFeaturesSnapshot: () => ({ status: 'ready',
            features: FeaturesResponseSchema.parse({ features: { voice: { enabled: true } } }) }),
        },
      } satisfies Parameters<typeof createExecutionRunRpcActionDeps>[0];
      const caller = by === 'person'
        ? { surface: 'voice', authority: 'present_user', actionCaller: { kind: 'host' } } as const
        : { surface: 'agent', authority: 'account_automation',
          actionCaller: { kind: 'session', sessionId: 'asker-agent-session', starterDepth: 0, turnDepth: 0 } } as const;
      const controller = new AbortController();
      if (isOwner) {
        vi.stubEnv('OPENAI_API_KEY', 'owner-sign-in');
        vi.stubEnv('EXAMPLE_HOST_VALUE', 'owner-environment');
      }
      try {
        const input = {
          sessionId,
          intent: 'voice_agent', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
          instructions: 'Listen.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          chatModelId: 'default', commitModelId: 'default', modelSelection: null, connectedServices: null,
          replay: { kind: 'voice_session.v1', previousSessionId, transcriptEpoch: 4,
            strategy: 'summary_plus_recent', summaryRunner: isOwner ? { v: 1, permissionMode: 'read_only',
              modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'summary-model' } }
              : { v: 1, mode: 'auto', permissionMode: 'read_only' } },
        };
        const starting = isOwner
          ? createExecutionRunRpcActionExecutor(rpc).execute('execution.run.start', input, {
            surface: 'rpc', authority: 'present_user', defaultSessionId: sessionId, runtimeAccountId: installed.accountId,
            rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId }, signal: controller.signal,
          }).then(result => result.ok ? ExecutionRunStartResponseSchema.parse(result.result) : result)
          : createExecutionRunRpcActionDeps(rpc).executionRunStart!(sessionId, input, {
            ...caller, externalActionExecutionAuthorization: admitted?.authorization, serverId: requesterHomeId, signal: controller.signal,
          });
        if (askerUsesAgent) {
          const entered = await Promise.race([provider.waitForInputs(1).then(() => true), starting.then(() => false)]);
          const child = published.find(run => run.intent === 'task');
          const childRun = child ? bridge.get(child.runId) ?? undefined : undefined;
          expect(childRun, entered ? undefined : JSON.stringify({ start: await starting,
            intents: published.map(run => run.intent), transcriptRead: transcriptReaders.length })).toBeDefined();
          expect(resolveExecutionRunLaunchAuthority({ run: childRun, installedAccountId: installed.accountId }))
            .toBe(isOwner ? 'installed_account' : 'requester');
          expect(entered).toBe(true);
          expect(provider.inputs[0]?.input.text).toContain('We agreed on the blue door.');
          expect(provider.opens[0]?.configuration?.model.value).toBe('summary-model');
          expect(childRun).toMatchObject({
            sessionId, requesterWorkAttributionV1: { accountId: isOwner ? installed.accountId : askerId,
              serverId: isOwner ? installed.serverId : requesterHomeId, machineId: installed.machineId },
          });
          if (isOwner) {
            const values = provider.opens[0]?.launchEnvironment?.values;
            expect(values?.OPENAI_API_KEY).toBe('owner-sign-in');
            expect(values?.EXAMPLE_HOST_VALUE).toBe('owner-environment');
          }
          if (outcome === 'stop') {
            controller.abort();
            expect(await starting).toMatchObject({ ok: false });
            expect(bridge.getPublic(child!.runId)?.status).toBe('cancelled');
            expect(provider.isDisposed()).toBe(true);
            expect(published.some(run => run.intent === 'voice_agent')).toBe(false);
            return;
          }
          if (outcome === 'failure') {
            provider.fail({ code: 'fixture_summary_failed', severity: 'error' });
          } else {
            provider.complete('Summary of the blue door');
          }
        }
        const started = await starting;
        expect(started, JSON.stringify(started)).toMatchObject({ runId: expect.any(String) });
        const { runId } = started as { runId: string };
        expect(provider.inputs).toHaveLength(askerUsesAgent ? 1 : 0);
        if (outcome === 'failure') {
          expect(published.findLast(run => run.intent === 'task')?.status).toBe('failed');
        }
        const context = bridge.get(runId)?.voiceAgentConfig?.initialContext ?? '';
        expect(context).toContain('We agreed on the blue door.');
        expect(context.includes('Summary of the blue door')).toBe(outcome === 'summary');
        expect(transcriptReaders).toEqual([`Bearer ${isOwner ? fixture.credentials.token : askerToken}`]);
      } finally {
        controller.abort();
        await admitted?.dispose();
      }
    } });
}, 75_000);
