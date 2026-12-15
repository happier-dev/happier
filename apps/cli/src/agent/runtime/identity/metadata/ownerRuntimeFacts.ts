import { z } from 'zod/mini';

import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionCapabilityAgentFactsV1Schema } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { SessionActiveModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import {
  SessionWorkStateItemKindV1Schema,
  SessionWorkStateItemV1Schema,
  SessionWorkStateTruncationV1Schema,
} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import {
  buildSessionRollbackRangesV1,
  readSessionRollbackRangesV1FromMetadata,
  SessionRollbackRangeV1Schema,
  type SessionRollbackRangeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import {
  applySessionWorkStateSourcePublication,
  type SessionWorkStateSourcePublication,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionWorkStateMerge';
import { applyCapabilitySelectionApply, CapabilitySelectionApplyFactSchema } from '@/agent/runtime/capabilitySelectionApply';
import { SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import {
  SessionActivityHeadlineBundleV1Schema,
  type SessionActivityHeadlineBundleV1,
} from '@happier-dev/protocol/sessions/work/sessionActivityHeadlineBundleV1';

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
  /** One work-state source's normalized publication (goals, todos, tasks); the daemon merges it. */
  workState: z.optional(z.strictObject({
    sourceKey: z.string().check(z.minLength(1)),
    sourceFamily: z.string().check(z.minLength(1)),
    itemKinds: z.array(asHostProtocolZod(SessionWorkStateItemKindV1Schema)).check(z.minLength(1)),
    agentId: z.string().check(z.minLength(1)),
    observedAtMs: z.number().check(z.int(), z.nonnegative()),
    items: z.array(asHostProtocolZod(SessionWorkStateItemV1Schema)),
    primaryItemId: z.nullable(z.string().check(z.minLength(1))),
    truncation: z.optional(asHostProtocolZod(SessionWorkStateTruncationV1Schema)),
    transcriptSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
  })),
  /** The Agent's compact activity headlines; both keys are replaced together. */
  activityHeadline: z.optional(asHostProtocolZod(SessionActivityHeadlineBundleV1Schema)),
  /** Ranges a conversation rollback just removed; the daemon appends them. */
  rollbackRanges: z.optional(z.strictObject({
    ranges: z.array(asHostProtocolZod(SessionRollbackRangeV1Schema)).check(z.minLength(1)),
  })),
  /** One capability-selection marker write; the daemon runs its compare against the current owner layer. */
  capabilitySelectionApply: z.optional(CapabilitySelectionApplyFactSchema),
});

/** The work state is the merge input itself, so a runner hands over its readonly publication unchanged. */
export type SessionOwnerRuntimeFacts = Omit<z.infer<typeof SessionOwnerRuntimeFactsSchema>, 'workState'>
  & Readonly<{ workState?: SessionWorkStateSourcePublication | undefined }>;

export function applySessionOwnerRuntimeFacts(metadata: Metadata, facts: SessionOwnerRuntimeFacts): Metadata {
  const { agentRuntimeCapabilitiesV1, agentRuntimeFacetsV1, ...retained } = metadata;
  const capabilities = facts.agentRuntimeCapabilitiesV1 === undefined
    ? agentRuntimeCapabilitiesV1 : facts.agentRuntimeCapabilitiesV1;
  const facets = facts.agentRuntimeFacetsV1 === undefined
    ? agentRuntimeFacetsV1 : facts.agentRuntimeFacetsV1;
  const nextCapabilities = facts.capabilitySelection
    ? { ...capabilities, capabilitySelection: facts.capabilitySelection } : capabilities;
  let next: Metadata = {
    ...retained,
    ...(nextCapabilities ? { agentRuntimeCapabilitiesV1: nextCapabilities } : {}),
    ...(facets ? { agentRuntimeFacetsV1: facets } : {}),
    ...(facts.terminal ? { terminal: facts.terminal } : {}),
  };
  if (facts.workState) next = applySessionWorkStateSourcePublication(next, facts.workState);
  if (facts.rollbackRanges) next = appendSessionRollbackRanges(next, facts.rollbackRanges.ranges);
  if (facts.activityHeadline) next = applySessionActivityHeadlines(next, facts.activityHeadline);
  if (facts.capabilitySelectionApply) next = applyCapabilitySelectionApply(next, facts.capabilitySelectionApply);
  return next;
}

/**
 * A conversation rollback's metadata write, used by the runner and by its daemon.
 * A range an earlier-or-equal rollback already covers adds nothing, so replaying a
 * recovered range is a no-op and returns the same metadata.
 */
export function appendSessionRollbackRanges(metadata: Metadata, ranges: readonly SessionRollbackRangeV1[]): Metadata {
  const existing = readSessionRollbackRangesV1FromMetadata(metadata);
  const added = ranges.filter((candidate) => !existing?.ranges.some((range) => (
    range.rolledBackAt <= candidate.rolledBackAt
    && range.startSeqInclusive <= candidate.startSeqInclusive
    && range.endSeqInclusive >= candidate.endSeqInclusive
  )));
  if (added.length === 0) return metadata;
  return {
    ...metadata,
    sessionRollbackRangesV1: buildSessionRollbackRangesV1({
      updatedAt: added.reduce((latest, range) => Math.max(latest, range.rolledBackAt), existing?.updatedAt ?? 0),
      ranges: [...(existing?.ranges ?? []), ...added],
    }),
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

/** ONE merge, both keys; the workflow key keeps its exact released name and shape. */
export function applySessionActivityHeadlines(metadata: Metadata, bundle: SessionActivityHeadlineBundleV1): Metadata {
  // Both are flat owner keys the Metadata view doesn't declare; their readers parse them by name.
  const next = {
    ...metadata,
    sessionWorkflowActivityHeadlineV1: bundle.workflow,
    [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: bundle.agentActivity,
  };
  return next;
}
