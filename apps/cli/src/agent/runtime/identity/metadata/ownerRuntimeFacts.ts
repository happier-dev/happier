import { z } from 'zod/mini';

import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionCapabilityAgentFactsV1Schema } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { SessionActiveModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import type { ApiSessionClient } from '@/api/session/sessionClient';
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
  /** The terminal host this runner bound; written at the first message, after Open. */
  terminal: z.optional(asHostProtocolZod(runtime.terminal._zod.def.innerType)),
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
    ...(facts.terminal ? { terminal: facts.terminal } : {}),
  };
}

/**
 * The one choice for a runner's owner facts: write them itself when it holds the owner key,
 * otherwise send them to its daemon, which seals them with the person's key.
 */
export async function writeSessionOwnerRuntimeFacts(input: Readonly<{
  session: Pick<ApiSessionClient, 'canWriteOwnerMetadata'>;
  facts: SessionOwnerRuntimeFacts;
  writeLocally: () => Promise<void>;
  publishToDaemon?: ((facts: SessionOwnerRuntimeFacts) => Promise<void>) | undefined;
}>): Promise<void> {
  if (input.session.canWriteOwnerMetadata() || !input.publishToDaemon) {
    await input.writeLocally();
    return;
  }
  await input.publishToDaemon(input.facts);
}
