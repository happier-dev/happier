import { z } from 'zod/mini';

import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionCapabilityAgentFactsV1Schema } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { SessionActiveModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import type { Metadata } from '@/api/types';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';

const runtime = SessionOwnerMetadataV1Schema.shape.runtime._zod.def.innerType.shape;
export const SessionOwnerRuntimeFactsSchema = z.strictObject({
  /** The same facts an owner-capable runner writes through applyActiveModelFacts. */
  activeModel: z.optional(z.strictObject({
    modelId: z.string().check(z.minLength(1)),
    activeSelectionV1: z.nullable(asHostProtocolZod(SessionActiveModelSelectionSchema)),
    sessionBindingMetadata: z.nullable(asHostProtocolZod(SessionProviderBindingMetadataV1Schema)),
  })),
  capabilitySelection: z.optional(asHostProtocolZod(SessionCapabilityAgentFactsV1Schema)),
  agentRuntimeCapabilitiesV1: z.optional(z.nullable(asHostProtocolZod(runtime.agentRuntimeCapabilitiesV1._zod.def.innerType))),
  agentRuntimeFacetsV1: z.optional(z.nullable(asHostProtocolZod(runtime.agentRuntimeFacetsV1._zod.def.innerType))),
});

export type SessionOwnerRuntimeFacts = z.infer<typeof SessionOwnerRuntimeFactsSchema>;

export function applySessionOwnerRuntimeFacts(metadata: Metadata, facts: SessionOwnerRuntimeFacts): Metadata {
  const { agentRuntimeCapabilitiesV1, agentRuntimeFacetsV1, ...retained } = metadata;
  const capabilities = facts.agentRuntimeCapabilitiesV1 === undefined
    ? agentRuntimeCapabilitiesV1 : facts.agentRuntimeCapabilitiesV1;
  const facets = facts.agentRuntimeFacetsV1 === undefined
    ? agentRuntimeFacetsV1 : facts.agentRuntimeFacetsV1;
  const nextCapabilities = facts.capabilitySelection
    ? { ...capabilities, capabilitySelection: facts.capabilitySelection } : capabilities;
  return {
    ...retained,
    ...(nextCapabilities ? { agentRuntimeCapabilitiesV1: nextCapabilities } : {}),
    ...(facets ? { agentRuntimeFacetsV1: facets } : {}),
  };
}
