import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { ConnectedServiceBindingsV2IngressSchema, type ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { CapabilitiesInvokeRequest } from '../types';

export type AgentPreflightInventoryRequest = CapabilitiesInvokeRequest & {
  method: 'probeModels' | 'probeModes' | 'probeConfigOptions' | 'probeCatalogs';
};

/** What New Session reads before a start. The capability service already admitted and expanded the effective request. */
export function readAgentPreflightInventoryRequest(method: string, input: unknown): AgentPreflightInventoryRequest | null {
  if (method !== RPC_METHODS.CAPABILITIES_INVOKE) return null;
  const request = input as CapabilitiesInvokeRequest;
  if (!request.id.startsWith('cli.')) return null;
  const probe = request.method.trim();
  if (probe !== 'probeModels' && probe !== 'probeModes' && probe !== 'probeConfigOptions' && probe !== 'probeCatalogs') return null;
  if (probe === 'probeModels' && resolveModelProbeRuntimeTarget(request.id.slice(4), request.params).kind !== 'native') return null;
  return { ...request, method: probe };
}

export type CloudModelProbeRuntimeTarget = Readonly<{
    kind: 'cloud';
    connectedServices: ConnectedServiceBindingsV2 | null;
}>;

/** Qualify a hosted target before choosing the credential-only or member execution path. */
export function resolveModelProbeRuntimeTarget(agentId: string, params?: Record<string, unknown>):
    CloudModelProbeRuntimeTarget | { kind: 'native' } | { kind: 'invalid'; message: string } {
    const raw = params?.runtimeDescriptorV1;
    if (!isRecord(raw) || !isRecord(raw.agent) || raw.agent.source !== 'cloud') return { kind: 'native' };
    const descriptor = RuntimeDescriptorV1Schema.safeParse(raw);
    if (!descriptor.success || !areSameAgentRoutingIdentity(descriptor.data.agentId, agentId)) {
        return { kind: 'invalid', message: 'The Cloud model descriptor must identify the selected Agent.' };
    }
    if (params?.connectedServices === undefined) return { kind: 'cloud', connectedServices: null };
    const connectedServices = ConnectedServiceBindingsV2IngressSchema.safeParse(params.connectedServices);
    return connectedServices.success
        ? { kind: 'cloud', connectedServices: connectedServices.data }
        : { kind: 'invalid', message: 'Invalid Connected Account selection for the Cloud model catalog.' };
}
