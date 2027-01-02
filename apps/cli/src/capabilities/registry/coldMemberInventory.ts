import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { CapabilitiesDetectRequest, CapabilitiesDetectResponse, CapabilitiesInvokeRequest, CapabilitiesInvokeResponse } from '../types';
import type { AgentPreflightInventoryRequest } from '../probes/resolveModelProbeRuntimeTarget';
import { detectAgentSetupFacts } from '../snapshots/cliSnapshot';
import { createAcpAgentInventoryCapability } from './machineAgentsInventory';

/** Null leaves the refusal standing: the App keeps an empty catalog for as long as its message field lives, and asks again after a refusal. */
export async function readColdMemberPreflight(request: AgentPreflightInventoryRequest): Promise<CapabilitiesInvokeResponse | null> {
  if (request.method === 'probeCatalogs') return null;
  const agentId = request.id.slice(4);
  if (request.method === 'probeModes') return { ok: true, result: { agentId, source: 'static', availableModes: [] } };
  if (request.method === 'probeConfigOptions') return { ok: true, result: { agentId, source: 'static', configOptions: [] } };

  const rawDescriptor = request.params?.runtimeDescriptorV1;
  if (rawDescriptor != null) {
    const descriptor = RuntimeDescriptorV1Schema.safeParse(rawDescriptor);
    if (!descriptor.success || !areSameAgentRoutingIdentity(descriptor.data.agentId, agentId)) {
      return { ok: false, error: { code: 'invalid_params', message: 'The model descriptor must identify the selected Agent.' } };
    }
  }
  const { resolveStaticFallback } = await import('../probes/agentModelsProbe');
  // A cold member can see the declaration even though no native catalog exists yet.
  return { ok: true, result: { ...resolveStaticFallback(agentId), source: 'static', cacheable: false,
    ...(rawDescriptor != null ? { runtimeDescriptorV1Accepted: true } : {}) } };
}

/** An absent member home has no personal installs to probe. Publish declared
 * setup options without reading the daemon's home or starting native setup. */
export async function readColdMemberInventory(request: CapabilitiesDetectRequest,
  accountId: string | undefined): Promise<CapabilitiesDetectResponse> {
  const results: CapabilitiesDetectResponse['results'] = {};
  const checkedAt = Date.now();
  for (const item of request.requests ?? []) {
    if (item.id.startsWith('cli.')) {
      const facts = await detectAgentSetupFacts(item.id.slice(4), false, true);
      results[item.id] = { ok: true, checkedAt, data: {
        ...facts, available: false, installed: false, preparation: 'member_not_prepared',
        version: null, latestVersion: null, update: { supported: false, command: null },
        install: { ...facts.install, executionScope: 'member' },
      } };
    } else if (item.id === 'tool.acpAgentInventory') {
      results[item.id] = { ok: true, checkedAt, data: await createAcpAgentInventoryCapability().detect({
        request: item, context: { cliSnapshot: null, accountId, agentInstallExecutionScope: 'member', memberNotPrepared: true },
      }) };
    } else {
      results[item.id] = { ok: false, checkedAt,
        error: { code: 'member_not_prepared', message: 'Private execution has not been prepared' } };
    }
  }
  return { protocolVersion: 1, results };
}
