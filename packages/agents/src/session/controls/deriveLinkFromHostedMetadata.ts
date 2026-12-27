import {
  CompatibleLinkedExternalSessionV1Schema,
  resolveLinkedExternalSessionMetadataV1,
  type LinkedExternalSessionV1,
} from '@happier-dev/protocol/sessions/external/linked-metadata';
import {
  EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY,
  SessionForkV1Schema,
} from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { readLegacyAgentRuntimeDescriptorV1FromMetadata, readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { areSameAgentRoutingIdentity } from '../../agentRoutingIdentity.js';
import { resolveAgentIdFromSessionMetadata } from '../../resolveAgentIdFromSessionMetadata.js';
import { readSessionMetadataRuntimeDescriptor } from '../../runtime/identity/readSessionMetadataRuntimeDescriptor.js';
import type { AgentId } from '../../types.js';
import { resolveAgentNativeTranscriptPathFromSessionMetadata, resolveVendorResumeIdFromSessionMetadata } from './vendorResumePolicy.js';

function nonBlank(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Returns a recorded native address or a predecessor hint for read-only use.
 * Only recorded addresses can admit a transcript on the owning Machine.
 */
export function deriveLinkFromHostedMetadata(
  metadata: unknown,
  options: Readonly<{ requireExactSource?: boolean }> = {},
): LinkedExternalSessionV1 | null {
  const linked = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
  if (linked.ok && !options.requireExactSource) return linked.linkedSession;
  if ((!linked.ok && linked.error !== 'linked_session_not_found') || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const record = metadata as Readonly<Record<string, unknown>>;
  const agentId = resolveAgentIdFromSessionMetadata(record, linked.ok ? linked.linkedSession : null);
  const machineId = nonBlank(record.machineId)?.trim();
  if (!agentId || !machineId) return null;
  if (linked.ok && linked.source === 'canonical' && linked.linkedSession.linkedAtMs !== undefined) {
    const fork = SessionForkV1Schema.safeParse(record.forkV1);
    const address = linked.linkedSession;
    if (fork.success && fork.data.strategy === EXTERNAL_NATIVE_IMPORT_FORK_STRATEGY
      && address.machineId === machineId && areSameAgentRoutingIdentity(address.agentId, agentId)
      && address.remoteSessionId === resolveVendorResumeIdFromSessionMetadata(agentId, record)) {
      return address;
    }
  }
  if (Object.hasOwn(record, 'runtimeDescriptorV1')) {
    const descriptor = readRuntimeDescriptorV1FromMetadata(record);
    if (!descriptor || !areSameAgentRoutingIdentity(descriptor.agentId, agentId)) return null;
    const address = descriptor.nativeExternalTranscriptSource;
    if (!address || typeof address !== 'object' || Array.isArray(address)) return null;
    const exact = CompatibleLinkedExternalSessionV1Schema.safeParse({ ...address, v: 1, agentId });
    const nativeId = resolveVendorResumeIdFromSessionMetadata(agentId, record);
    return exact.success && exact.data.machineId === machineId && exact.data.remoteSessionId === nativeId
      ? exact.data
      : null;
  }
  if (options.requireExactSource) return null;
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

/**
 * The exact file this Session last ran on, as a hint for the resume check: the
 * Agent's declared log-path field, or the file inside its recorded native
 * address. The resume check still proves the file itself.
 */
export function resolveNativeResumeFileHintFromSessionMetadata(agentId: AgentId, metadata: unknown): string | null {
  const declared = resolveAgentNativeTranscriptPathFromSessionMetadata(agentId, metadata);
  if (declared) return declared;
  const link = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
  if (!link || !areSameAgentRoutingIdentity(link.agentId, agentId)) return null;
  const source: Readonly<Record<string, unknown>> = link.source;
  return nonBlank(source.kind === 'codexHome' ? source.rolloutPath
    : source.kind === 'piAgentDir' ? source.sessionFile : undefined) ?? null;
}
