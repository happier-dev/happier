import { z } from 'zod/mini';

import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { areSessionCapabilitySelectionsEquivalentV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import {
  clearCapabilitySelectionApplyV1,
  patchCapabilitySelectionApplyV1,
  readPendingCapabilityRuleApplyV1,
  readSessionCapabilitySelectionFromMetadataV1,
  resolveSelectionRestartMarkersForStartupV1,
} from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';

import type { Metadata } from '@/api/types';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';

const runtime = SessionOwnerMetadataV1Schema.shape.runtime._zod.def.innerType.shape;
const mcpSelection = asHostProtocolZod(runtime.mcpSelectionV1._zod.def.innerType);
const skillSelection = asHostProtocolZod(runtime.skillSelectionV1._zod.def.innerType);
const applyStatus = runtime.capabilitySelectionApplyV1._zod.def.innerType;
const applyReason = asHostProtocolZod(applyStatus.shape.mcp._zod.def.innerType);

/** The capability-selection owner keys a Session-key-only runner reads through its daemon, and nothing else. */
export const CapabilitySelectionOwnerMetadataSchema = z.strictObject({
  mcpSelectionV1: z.optional(mcpSelection),
  mcpSelectionRestartRequiredV1: z.optional(asHostProtocolZod(runtime.mcpSelectionRestartRequiredV1._zod.def.innerType)),
  skillSelectionV1: z.optional(skillSelection),
  skillSelectionRestartRequiredV1: z.optional(asHostProtocolZod(runtime.skillSelectionRestartRequiredV1._zod.def.innerType)),
  capabilitySelectionApplyV1: z.optional(asHostProtocolZod(applyStatus)),
});
export type CapabilitySelectionOwnerMetadata = z.infer<typeof CapabilitySelectionOwnerMetadataSchema>;

const kindStatus = <T extends z.core.$ZodType>(selection: T) => z.optional(z.strictObject({
  /** The runtime's applied baseline, restored if an offline desired write carried no marker. */
  applied: selection,
  /** The desired selection the refusal was decided for; a newer desired selection keeps its own status. */
  captured: selection,
  /** Whether a rule change is pending; absent when the runner could not observe its rules. */
  rulePending: z.optional(z.boolean()),
}));

/** The synchronizer's three marker writes, as the input each one decides from. */
export const CapabilitySelectionApplyFactSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status'), status: applyReason, mcp: kindStatus(mcpSelection), skills: kindStatus(skillSelection) }),
  z.strictObject({ op: z.literal('clear'), kind: z.enum(['mcp', 'skills']) }),
  z.strictObject({ op: z.literal('skills_applied'), skills: skillSelection }),
]);
export type CapabilitySelectionApplyFact = z.infer<typeof CapabilitySelectionApplyFactSchema>;

/** The one compare for each marker write, run by an owner-capable runner and by a protected runner's daemon. */
export function applyCapabilitySelectionApply(metadata: Metadata, fact: CapabilitySelectionApplyFact): Metadata {
  if (fact.op === 'clear') return clearCapabilitySelectionApplyV1(metadata, fact.kind);
  if (fact.op === 'skills_applied') {
    return resolveSelectionRestartMarkersForStartupV1({ current: metadata, applied: { skills: fact.skills } });
  }
  const withAppliedBaseline = resolveSelectionRestartMarkersForStartupV1({ current: metadata, applied: {
    ...(fact.mcp ? { mcp: fact.mcp.applied } : {}), ...(fact.skills ? { skills: fact.skills.applied } : {}),
  } });
  const current = readSessionCapabilitySelectionFromMetadataV1(withAppliedBaseline);
  const status = (kind: 'mcp' | 'skills') => {
    const entry = fact[kind];
    if (!entry || !areSessionCapabilitySelectionsEquivalentV1({ [kind]: entry.captured }, { [kind]: current[kind] })) return {};
    const rulePending = entry.rulePending ?? readPendingCapabilityRuleApplyV1(metadata, kind);
    return { [kind]: { ...fact.status, ...(rulePending ? { source: 'rules' as const } : {}) } };
  };
  return patchCapabilitySelectionApplyV1(withAppliedBaseline, { ...status('mcp'), ...status('skills') });
}

/**
 * Only the capability-selection key set, each value parsed with its owner schema. A value its schema
 * refuses is left out, as the metadata readers already treat it as absent.
 */
export function projectCapabilitySelectionOwnerMetadata(metadata: object): CapabilitySelectionOwnerMetadata {
  const record: Readonly<Record<string, unknown>> = { ...metadata };
  const shape = CapabilitySelectionOwnerMetadataSchema.shape;
  const projection: Record<string, unknown> = {};
  for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
    const parsed = shape[key].safeParse(record[key]);
    if (parsed.success && parsed.data !== undefined) projection[key] = parsed.data;
  }
  return CapabilitySelectionOwnerMetadataSchema.parse(projection);
}
