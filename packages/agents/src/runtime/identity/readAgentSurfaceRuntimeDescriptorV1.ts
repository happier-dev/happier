import { readRuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol';

import { areSameAgentRoutingIdentity, normalizeBundledAgentRoutingId } from '../../agentRoutingIdentity.js';
import { resolveAgentIdFromSessionMetadata } from '../../resolveAgentIdFromSessionMetadata.js';
import { getRuntimeDescriptorReader } from './runtimeDescriptorReaderRegistry.js';
import { asRecord } from './runtimeDescriptorShared.js';

export function projectRuntimeDescriptorForAgentSurface(descriptor: RuntimeDescriptorV1): RuntimeDescriptorV1 {
  if (!Object.hasOwn(descriptor, 'nativeExternalTranscriptSource')) return descriptor;
  const { nativeExternalTranscriptSource: _hostNativeSource, ...agentDescriptor } = descriptor;
  return agentDescriptor;
}

function reEnvelopeGeneratedLegacyDescriptor(
  metadata: Record<string, unknown>,
  expectedAgentId?: string,
): RuntimeDescriptorV1 | null {
  const resolvedAgentId = expectedAgentId ?? resolveAgentIdFromSessionMetadata(metadata);
  if (!resolvedAgentId) return null;

  const agentId = normalizeBundledAgentRoutingId(resolvedAgentId);
  const generatedReader = getRuntimeDescriptorReader(agentId);
  const legacyDescriptor = generatedReader?.(metadata);
  if (!legacyDescriptor) return null;

  if (!areSameAgentRoutingIdentity(legacyDescriptor.agentId, agentId)) return null;
  const descriptor = legacyDescriptor as Readonly<Record<string, unknown>>;
  const {
    agentId: _agentId,
    runtimeKind: _runtimeKind,
    runtimeHandle: _runtimeHandle,
    providerId: _providerId,
    rawProvider: _rawProvider,
    ...agent
  } = descriptor;
  if (Object.keys(agent).length === 0) return null;

  return readRuntimeDescriptorV1({ v: 1, agentId, agent });
}

/**
 * Agent-surface ingress with one compatibility seam for predecessor Session
 * metadata. Current writers already persist `runtimeDescriptorV1`; the
 * generated reader registry recognizes bounded legacy fields emitted by
 * `remote-dev` at `ec4d3a29defa7fb094f4eb92909ddc74f172461b` and re-envelopes
 * them before an Agent surface sees them. Remove this fallback when supported
 * released/predecessor writers no longer emit those flat fields.
 */
export function readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata(
  metadata: unknown,
): RuntimeDescriptorV1 | null {
  const metadataRecord = asRecord(metadata);
  if (!metadataRecord) return null;

  const canonical = readRuntimeDescriptorV1FromMetadata(metadataRecord);
  return canonical ? projectRuntimeDescriptorForAgentSurface(canonical) : reEnvelopeGeneratedLegacyDescriptor(metadataRecord);
}

export function readAgentSurfaceRuntimeDescriptorV1ForAgentFromSessionMetadata(
  agentId: string,
  metadata: unknown,
): RuntimeDescriptorV1 | null {
  const metadataRecord = asRecord(metadata);
  if (!metadataRecord) return null;

  const canonical = readRuntimeDescriptorV1FromMetadata(metadataRecord);
  if (canonical) {
    if (!areSameAgentRoutingIdentity(canonical.agentId, agentId)) return null;
    return { ...projectRuntimeDescriptorForAgentSurface(canonical), agentId: normalizeBundledAgentRoutingId(canonical.agentId) };
  }
  return reEnvelopeGeneratedLegacyDescriptor(metadataRecord, agentId);
}
