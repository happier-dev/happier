import { expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc/providers';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { resolveProviderModelCompatibility } from '@/providers/catalog/compatibility';
import { createAccountConnectionModelProjectionRequest } from '@/providers/broker/applicationProjection';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

it.each([
  { issuedRequester: false, custodianSelection: false },
  { issuedRequester: true, custodianSelection: false },
  { issuedRequester: true, custodianSelection: true },
])('uses the admitted Voice Provider catalog (separate requester: $issuedRequester, custodian selection: $custodianSelection)', { timeout: 60_000 }, async ({ issuedRequester, custodianSelection }) => {
  const connectionId = ProviderConnectionIdSchema.parse('custom-voice');
  const modelId = 'models/example';
  const endpointUrl = 'https://1.1.1.1/v1beta/openai';
  let connectionSecurityFingerprint: string | undefined;
  const fixture = await createAttachedManagedRunFixture({ issuedRequester,
    ...(issuedRequester ? { requesterAccountId: 'voice-requester' } : {}),
    browserStartup: { resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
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
        registry: contributes, dnsEvidenceByEndpointUrl: new Map([[endpointUrl, ['1.1.1.1']]]) });
      const adapter = readLeasedAgentProviderBindingAdapter({ agentId, lease });
      if (resolved.status !== 'resolved' || !adapter) throw new Error('Expected installed Agent and custom source');
      connectionSecurityFingerprint = resolved.record.connectionSecurityFingerprint;
      const compatibility = resolveProviderModelCompatibility({ record: resolved.record, providerSettings: base,
        agentTargetKey, model: { id: modelId, name: modelId }, support: adapter.support, adapterVersion: adapter.adapter.adapterVersion });
      const settings = ProviderSettingsV1Schema.parse({ ...base, accountGrants: [{ v: 1, connectionId,
        connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1 }],
        ...(compatibility.result.status === 'experimental' ? { experimentalBindingConfirmations: [{ v: 1, connectionId, agentTargetKey,
          modelId: compatibility.result.confirmationScope.kind === 'connection' ? null : modelId,
          compatibilityFingerprint: compatibility.compatibilityFingerprint, confirmedAt: 1 }] } : {}),
      });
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
      expect(sourceProjection).toMatchObject({ status: 'success', groups: [] });
    }
    const backendTarget = { kind: 'backend' as const, backendId: fixture.fixture.agentId };
    const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Expected Run snapshot');
    const snapshotId = acquired.result.snapshotId;
    try {
      const context = { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId };
      const prepared = await fixture.dispatchRequest({ v: 1, context, operation: {
        kind: 'execution_run.provider.prepare_v1', backgroundTaskDirect: 'voice_auto', backendTarget,
        selection: { agentTargetKey: fixture.fixture.agentTargetKey,
          providerConnectionId: custodianSelection ? 'run-gateway' : connectionId,
          modelId: custodianSelection ? 'example' : modelId },
        agentId: fixture.fixture.agentId, runId: fixture.proof.executionRunId,
        controllerOccurrenceId: fixture.proof.executionRunOccurrenceId,
        expectedAccountSettingsScopeKey: fixture.proof.expectedAccountSettingsScopeKey,
      } });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: custodianSelection
        ? { kind: 'execution_run.provider.prepared', ok: false, providerError: { code: 'provider_connection_not_found' } }
        : { kind: 'execution_run.provider.prepared', ok: true,
          voiceStreamingEndpoint: { modelId, route: { kind: 'openai_responses' } }, environmentOverlay: [] } });
      expect(remote).not.toHaveBeenCalled();
    } finally { await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId }); }
  } finally { remote.mockRestore(); await fixture.cleanup(); }
});
