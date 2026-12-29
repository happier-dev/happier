import { expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { createAccountConnectionModelProjectionRequest } from '@/providers/broker/applicationProjection';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import * as pinnedHttp from '@/network/pinnedHttp';
import { bindBackgroundTaskBrokerRequest } from '@/providers/broker/backgroundTaskRequest';
import { readTrustedProviderBrokerApplicationResponseFailure } from '@/providers/broker/providerBrokerApplicationFailure';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readAccountSettingsSecretReadCustody } from '@/settings/secrets/settingsSecretsKey';
import { createRunnerExecutionRunSnapshotResolver } from '@/agent/runtime/session/process/runnerExecutionRunSnapshot';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunTranscriptPublisher } from '@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

it('carries Provider launch refusals from the daemon to Run Get and the Session transcript', { timeout: 60_000 }, async () => {
  const connectionId = ProviderConnectionIdSchema.parse('run-gateway');
  const modelId = 'example';
  const attached = await createAttachedManagedRunFixture({
    supportsReasoningEffort: true,
    browserStartup: { resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { providers: { enabled: true } },
    }) }) },
    providerConnectionsCatalog: ({ providerSettings }) => ({
      status: 'ready', revision: 2, catalog: splitProviderSettingsV1({ ...providerSettings,
        manualModelsByConnectionId: { [connectionId]: [{ id: modelId, addedAt: 1, reasoningEffortLevels: ['low', 'medium', 'high'] }] },
      }).catalog,
    }),
  });
  const sessionId = 'parent-session';
  const { fixture } = attached;
  try {
    const authority = await createSessionDaemonAuthorityFixture({ sessionId, retainedAgent: attached.context.retainedAgent,
      execute: async () => { throw new Error('Unexpected parent Action'); },
      dispatchService: request => attached.dispatchRequest(request),
    });
    try {
      const published: Parameters<ExecutionRunTranscriptPublisher>[1][] = [];
      const readSettings = () => getActiveAccountSettingsSnapshot()?.settings ?? null;
      const manager = new ExecutionRunHostBridge({
        parentProvider: 'codex', cwd: fixture.happyHomeDir, happyHomeDir: fixture.happyHomeDir,
        machineId: fixture.machineId, runtimeAccountId: 'account', resolveAccountSettings: readSettings,
        resolveProvidersFeatureEnabled: () => true,
        resolveRunReportPolicy: async () => ({ preset: 'important' }),
        resolveAccountSettingsSnapshot: async () => attached.snapshot,
        sendAcp: async (_provider, body) => { published.push(body); },
        resolveExecutionRunProfileCatalog: createRunnerExecutionRunSnapshotResolver({ sessionId, machineId: fixture.machineId }),
      });
      const executor = createActionExecutor({
        ...createExecutionRunRpcActionDeps({ manager, context: { sessionId, cwd: fixture.happyHomeDir, runtimeAccountId: 'account', resolveAccountSettings: readSettings },
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
          isExecutionRunsEnabled: () => true }),
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'execution.run.start': ['cli'] } }),
      });
      try {
        const backendTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.managed-run', localId: 'agent' } };
        const context = { surface: 'cli' as const, authority: 'present_user' as const, runtimeAccountId: 'account', defaultSessionId: sessionId,
          executionRunLaunchOrigin: { kind: 'session' as const, sessionId } };
        for (const [pickedConnection, reasoningEffort, code] of [
          [connectionId, 'xhigh', 'provider_model_config_option_unsupported'],
          ['missing-provider', 'high', 'provider_connection_not_found'],
        ] as const) {
          const started = await executor.execute('execution.run.start', {
            sessionId, intent: 'agent', backendTarget, instructions: 'Inspect the project.', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            modelSelection: { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: pickedConnection, modelId },
            configOptions: { reasoning_effort: reasoningEffort },
          }, context);
          expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
          if (!started.ok) throw new Error('Expected an admitted Run');
          const { runId, callId } = started.result as { runId: string; callId: string };
          await manager.waitForTerminal(runId);
          const read = await executor.execute('execution.run.get', { sessionId, runId, includeStructured: true }, context);
          const message = describeProviderRefusalV1(createProviderErrorV1(code));
          expect.soft(read).toMatchObject({ ok: true, result: { run: { status: 'failed', error: { code, message } },
            latestToolResult: { summary: message } } });
          expect.soft(published).toContainEqual(expect.objectContaining({ type: 'tool-result', callId, isError: true,
            output: expect.objectContaining({ summary: message }) }));
        }
      } finally { await manager.dispose(); }
    } finally { await authority.close(); }
  } finally { await attached.cleanup(); }
});

it.each([
  { task: 'voice', issuedRequester: false, custodianSelection: false },
  { task: 'voice', issuedRequester: true, custodianSelection: false },
  { task: 'voice', issuedRequester: true, custodianSelection: true },
  { task: 'commit message', issuedRequester: false, custodianSelection: false },
  { task: 'voice', issuedRequester: false, custodianSelection: false, turnRefusal: 'shutdown' },
  { task: 'voice', issuedRequester: false, custodianSelection: false, turnRefusal: 'account_key_changed' },
])('uses the admitted $task Provider (separate requester: $issuedRequester, custodian selection: $custodianSelection, turn refusal: $turnRefusal)', { timeout: 60_000 }, async ({ task, issuedRequester, custodianSelection, turnRefusal }) => {
  const connectionId = ProviderConnectionIdSchema.parse('custom-voice');
  const modelId = 'models/example';
  const endpointUrl = 'https://1.1.1.1/v1beta/openai';
  const admissionDrain = createDaemonAdmissionDrain();
  let connectionSecurityFingerprint: string | undefined;
  const fixture = await createAttachedManagedRunFixture({ issuedRequester,
    ...(issuedRequester ? { requesterAccountId: 'voice-requester' } : {}),
    browserStartup: { admissionDrain, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
      features: { providers: { enabled: true } },
    }) }) },
    providerConnectionsCatalog: ({ agentId, agentTargetKey, machineId, contributes, lease }) => {
      const base = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [{ v: 1, id: connectionId, role: 'named', revision: 1, createdAt: 1, updatedAt: 1,
          displayName: 'Custom Voice', displayNameMode: 'custom', source: { kind: 'custom', template: {
            v: 1, name: 'Custom Voice', endpointTemplates: [{ id: 'api', protocol: 'openai-responses', baseUrl: endpointUrl,
              capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
            catalog: { source: 'probe', manualModelPolicy: 'allowed', probes: [{ endpointTemplateId: 'api', path: '/v1beta/openai/models', parser: 'openai-models' }] },
          } } }], manualModelsByConnectionId: { [connectionId]: [{ id: modelId, addedAt: 1 }] },
      });
      const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: base,
        registry: contributes, requiresMachineGrant: issuedRequester, dnsEvidenceByEndpointUrl: new Map([[endpointUrl, ['1.1.1.1']]]) });
      const adapter = readLeasedAgentProviderBindingAdapter({ agentId, lease });
      if (resolved.status !== 'resolved' || !adapter) throw new Error('Expected installed Agent and custom source');
      connectionSecurityFingerprint = resolved.record.connectionSecurityFingerprint;
      const consent = { v: 1 as const, connectionId, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 };
      // Someone else's computer needs the guest's yes for that computer.
      const settings = ProviderSettingsV1Schema.parse({ ...base, ...(issuedRequester
        ? { machineGrants: [{ ...consent, machineId, endpointSetFingerprint: resolved.record.endpointSetFingerprint }] }
        : { accountGrants: [consent] }) });
      return { status: 'ready', revision: 2, catalog: splitProviderSettingsV1(settings).catalog };
    },
  });
  // The actual RPC handler receives requests that leave the Daemon for its Home.
  const remote = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(input =>
    fixture.projectProviderModels(DaemonProviderModelProjectionRequestV1Schema.parse(input.request), input.signal, {
      signal: input.signal,
      machineAdmission: { actorAccountId: issuedRequester ? 'voice-requester' : 'account', custodianAccountId: 'account',
        machineId: fixture.fixture.machineId, installationId: 'installation', role: 'use', encryptionMode: 'plain' },
    }));
  try {
    if (!issuedRequester) {
      if (!connectionSecurityFingerprint) throw new Error('Expected authorized Provider Connection');
      // The unbound source catalog cannot project an executable application
      // for a custom connection. The attached launch must use the Worker.
      const sourceProjection = await fixture.projectProviderModels({ ...createAccountConnectionModelProjectionRequest({
        machineId: fixture.fixture.machineId, agentTargetKey: fixture.fixture.agentTargetKey, connectionId,
        expectedConnectionSecurityFingerprint: connectionSecurityFingerprint, refreshPolicy: 'current_only',
      }), sourceCatalog: true });
      expect(sourceProjection).toMatchObject({ status: 'error', error: { code: 'provider_incompatible_with_agent' } });
    }
    const backendTarget = { kind: 'backend' as const, backendId: fixture.fixture.agentId };
    const launch = {
      selection: { agentTargetKey: fixture.fixture.agentTargetKey,
        providerConnectionId: custodianSelection ? 'run-gateway' : connectionId,
        modelId: custodianSelection ? 'example' : modelId },
      agentId: fixture.fixture.agentId, runId: fixture.proof.executionRunId,
      controllerOccurrenceId: fixture.proof.executionRunOccurrenceId,
      expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey,
    };
    if (task === 'commit message') {
      const authority = await createSessionDaemonAuthorityFixture({ sessionId: 'parent-session', retainedAgent: fixture.context.retainedAgent,
        execute: async () => { throw new Error('Unexpected parent Action'); },
        dispatchService: request => fixture.dispatchRequest(request),
      });
      const suggestion = 'Add harbor notes';
      const transport = vi.spyOn(pinnedHttp, 'openPinnedHttpStream').mockImplementation(async request => {
        expect(request.url).toBe(`${endpointUrl}/responses`);
        const payload = JSON.parse(Buffer.from(request.body!).toString());
        expect(payload).toMatchObject({ model: modelId });
        const limited = payload.input === 'Try another suggestion';
        if (!limited) expect(payload.input).toBe('Summarize harbor.txt');
        const body = Buffer.from(JSON.stringify(limited ? {} : { status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: suggestion }] }] }));
        return { status: limited ? 429 : 200, headers: { 'content-type': 'application/json' }, contentLength: body.length,
          read: vi.fn<() => Promise<Uint8Array | null>>().mockResolvedValueOnce(body).mockResolvedValue(null), cancel: () => {} };
      });
      try {
        const snapshot = await createRunnerExecutionRunSnapshotResolver({ sessionId: 'parent-session', machineId: fixture.fixture.machineId })(
          { kind: 'builtInAgent', agentId: fixture.fixture.agentId });
        try {
          const provider = await snapshot.providerLaunch!.prepareLaunch({ ...launch, backgroundTaskDirect: true,
            backendTarget: { kind: 'builtInAgent', agentId: fixture.fixture.agentId } });
          try {
            expect(provider.generateBackgroundTaskText).toBeTypeOf('function');
            const signal = new AbortController().signal;
            await expect(provider.generateBackgroundTaskText!('Summarize harbor.txt', signal)).resolves.toBe(suggestion);
            await expect(provider.generateBackgroundTaskText!('Try another suggestion', signal)).rejects.toMatchObject({
              executionRunErrorCode: 'provider_endpoint_rate_limited',
              message: describeProviderRefusalV1(createProviderErrorV1('provider_endpoint_rate_limited')),
              details: { providerError: { code: 'provider_endpoint_rate_limited' } },
            });
          } finally { await provider.cleanupOnExit?.(); }
        } finally { await snapshot.release?.(); }
      } finally { transport.mockRestore(); await authority.close(); }
      return;
    }
    const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Expected Run snapshot');
    const snapshotId = acquired.result.snapshotId;
    try {
      const context = { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId };
      const prepared = await fixture.dispatchRequest({ v: 1, context, operation: {
        kind: 'execution_run.provider.prepare_v1', backgroundTaskDirect: 'voice_auto', backendTarget, ...launch,
      } });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: custodianSelection
        ? { kind: 'execution_run.provider.prepared', ok: false, providerError: { code: 'provider_connection_not_found' } }
        : { kind: 'execution_run.provider.prepared', ok: true,
          voiceStreamingEndpoint: { modelId, route: { kind: 'openai_responses' } }, environmentOverlay: [] } });
      expect(remote).not.toHaveBeenCalled();
      if (turnRefusal) {
        if (!prepared.ok || prepared.result.kind !== 'execution_run.provider.prepared' || !prepared.result.ok || !prepared.result.voiceStreamingEndpoint) {
          throw new Error('Expected the direct Voice application endpoint');
        }
        const request = bindBackgroundTaskBrokerRequest(prepared.result.voiceStreamingEndpoint);
        const sendTurn = (words: string) => request('/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: modelId, input: words, stream: true }) });
        const upstream = vi.spyOn(pinnedHttp, 'openPinnedHttpStream').mockImplementation(async upstreamRequest => {
          expect(upstreamRequest.url).toBe(`${endpointUrl}/responses`);
          expect(JSON.parse(Buffer.from(upstreamRequest.body!).toString())).toMatchObject({ input: 'Before the refusal', stream: true });
          return { status: 200, headers: { 'content-type': 'text/event-stream' },
            read: vi.fn<() => Promise<Uint8Array | null>>().mockResolvedValue(null), cancel: () => {} };
        });
        try {
          const working = await sendTurn('Before the refusal');
          expect(working.status).toBe(200);
          await working.text();
          if (turnRefusal === 'shutdown') {
            admissionDrain.beginShutdown();
          } else {
            const snapshot = getActiveAccountSettingsSnapshot();
            if (!snapshot) throw new Error('Expected installed Account Settings');
            const keyCustody = readAccountSettingsSecretReadCustody({ token: fixture.credentials.token,
              encryption: { type: 'legacy', secret: new Uint8Array(32).fill(42) } });
            setActiveAccountSettingsSnapshot({ ...snapshot, ...keyCustody, settingsVersion: snapshot.settingsVersion + 1 });
          }
          const refused = await sendTurn('Words that must never go upstream');
          const failure = await readTrustedProviderBrokerApplicationResponseFailure(refused.status,
            Object.fromEntries(refused.headers), () => refused.json());
          expect(upstream).toHaveBeenCalledTimes(1);
          expect(failure).toMatchObject(turnRefusal === 'shutdown'
            ? { ok: false, reasonCode: 'execution_run_authority_unavailable' }
            : { ok: false, reasonCode: 'provider_authorization_changed' });
        } finally { upstream.mockRestore(); }
      }
    } finally { await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId }); }
  } finally { remote.mockRestore(); await fixture.cleanup(); }
});
