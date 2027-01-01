import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { CapabilitiesDetectRequest, CapabilitiesDetectResponse, CapabilitiesInvokeRequest, CapabilitiesInvokeResponse } from '../types';
import { detectAgentSetupFacts } from '../snapshots/cliSnapshot';
import { createAcpAgentInventoryCapability } from './machineAgentsInventory';

export async function readColdMemberModels(request: CapabilitiesInvokeRequest): Promise<CapabilitiesInvokeResponse> {
  const agentId = request.id.slice(4);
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
