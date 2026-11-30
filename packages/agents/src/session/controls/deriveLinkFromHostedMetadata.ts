import {
  CompatibleLinkedExternalSessionV1Schema,
  resolveLinkedExternalSessionMetadataV1,
  type LinkedExternalSessionV1,
} from '@happier-dev/protocol/sessions/external/linked-metadata';
import { readLegacyAgentRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { areSameAgentRoutingIdentity } from '../../agentRoutingIdentity.js';
import { resolveAgentIdFromSessionMetadata } from '../../resolveAgentIdFromSessionMetadata.js';
import { readSessionMetadataRuntimeDescriptor } from '../../runtime/identity/readSessionMetadataRuntimeDescriptor.js';
import { resolveVendorResumeIdFromSessionMetadata } from './vendorResumePolicy.js';

function nonBlank(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Recovers a predecessor's native transcript address for read-only use.
 * Current plugin descriptors own their source identity. Persisted explicit
 * links stay authoritative for both current Sessions and predecessor Sessions.
 */
export function deriveLinkFromHostedMetadata(metadata: unknown): LinkedExternalSessionV1 | null {
  const linked = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
  if (linked.ok) return linked.linkedSession;
  if (linked.error !== 'linked_session_not_found' || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const record = metadata as Readonly<Record<string, unknown>>;
  if (Object.hasOwn(record, 'runtimeDescriptorV1')) return null;
  const agentId = resolveAgentIdFromSessionMetadata(record);
  const machineId = nonBlank(record.machineId)?.trim();
  if (!agentId || !machineId) return null;
  const descriptor = readLegacyAgentRuntimeDescriptorV1FromMetadata(record);
  if (descriptor && !areSameAgentRoutingIdentity(descriptor.agentId, agentId)) return null;
  if (Object.hasOwn(record, 'agentRuntimeDescriptorV1') && !descriptor) return null;

  let remoteSessionId = resolveVendorResumeIdFromSessionMetadata(agentId, record);
  let source: unknown;
  if (areSameAgentRoutingIdentity(agentId, 'claude')) {
    source = { kind: 'claudeConfig' };
  } else if (areSameAgentRoutingIdentity(agentId, 'codex')) {
    const affinity = descriptor?.agent ?? readSessionMetadataRuntimeDescriptor(record, agentId);
    const homePath = nonBlank(affinity?.homePath);
    const connectedServiceId = nonBlank(affinity?.connectedServiceId);
    const connectedServiceProfileId = nonBlank(affinity?.connectedServiceProfileId);
    const connectedServiceGroupId = nonBlank(affinity?.connectedServiceGroupId);
    const home = affinity?.home ?? 'user';
    if (home !== 'user' && (home !== 'connectedService' || !connectedServiceId || !(connectedServiceProfileId || connectedServiceGroupId))) return null;
    remoteSessionId = nonBlank(affinity?.providerSessionId) ?? remoteSessionId;
    source = {
      kind: 'codexHome', home,
      ...(homePath ? { homePath } : {}),
      ...(connectedServiceId ? { connectedServiceId } : {}),
      ...(connectedServiceProfileId ? { connectedServiceProfileId } : {}),
      ...(connectedServiceGroupId ? { connectedServiceGroupId } : {}),
    };
  } else if (areSameAgentRoutingIdentity(agentId, 'opencode')) {
    const directory = nonBlank(record.path);
    source = { kind: 'opencodeServer', ...(directory ? { directory } : {}) };
  } else if (areSameAgentRoutingIdentity(agentId, 'pi')) {
    source = { kind: 'piAgentDir' };
  } else {
    return null;
  }
  const result = CompatibleLinkedExternalSessionV1Schema.safeParse({
    v: 1, agentId, machineId, remoteSessionId, source,
    ...(descriptor ? { runtimeDescriptorV1: descriptor } : {}),
  });
  return result.success ? result.data : null;
}
