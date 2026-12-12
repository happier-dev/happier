import { isCloudRuntimeDescriptor, readRuntimeDescriptorV1FromMetadata, writeRuntimeDescriptorV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import type { RuntimeDescriptorV1, SessionMetadata } from '@happier-dev/protocol';

import { areSameAgentRoutingIdentity } from '../../../agentRoutingIdentity.js';
import type { SessionStateBinding, SessionStateStoredValue } from './_types.js';

export function readRuntimeDescriptorSessionState(
  metadata: SessionMetadata,
): SessionStateStoredValue<'identity.runtimeDescriptor'> {
  return {
    value: readRuntimeDescriptorV1FromMetadata(metadata),
    updatedAt: null,
  };
}

export function writeRuntimeDescriptorSessionState<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  descriptor: RuntimeDescriptorV1 | null,
): TMetadata {
  if (!descriptor) return writeRuntimeDescriptorV1ToMetadata(metadata, null);
  const { nativeExternalTranscriptSource, ...identity } = descriptor;
  if (Object.hasOwn(descriptor, 'nativeExternalTranscriptSource')) {
    return writeRuntimeDescriptorV1ToMetadata(metadata, nativeExternalTranscriptSource === undefined ? identity : descriptor);
  }
  const previous = readRuntimeDescriptorV1FromMetadata(metadata);
  const recorded = previous?.nativeExternalTranscriptSource;
  // Runtime descriptor refreshes don't own native transcript identity.
  const preserve = previous && recorded && typeof recorded === 'object'
    && 'machineId' in recorded && recorded.machineId === metadata.machineId
    && areSameAgentRoutingIdentity(descriptor.agentId, previous.agentId)
    && !isCloudRuntimeDescriptor(descriptor);
  return writeRuntimeDescriptorV1ToMetadata(metadata, preserve
    ? { ...identity, nativeExternalTranscriptSource: recorded }
    : identity);
}

export const runtimeDescriptorBinding: SessionStateBinding<'identity.runtimeDescriptor'> = {
  read: readRuntimeDescriptorSessionState,
  write: (metadata, update) => writeRuntimeDescriptorSessionState(
    metadata as SessionMetadata & Record<string, unknown>,
    update.value,
  ) as SessionMetadata,
};
