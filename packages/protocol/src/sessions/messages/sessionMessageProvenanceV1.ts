import { isRecord } from '../../inputs/inputRecords.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readConversationTurnOriginV1FromMessageMeta } from '../../messages/structured/conversationTurnOriginV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionLocalIdSchema } from '../../plugins/contributionIdentity.js';
import { PluginIdSchema } from '../../plugins/pluginId.js';
import { preservedBoundedNfcString } from '../../strings/preservedBoundedNfcString.js';
import { WorkflowTurnPurposeV1Schema } from '../../workflows/workflowTurnPurposeV1.js';
import { WorkflowInvocationRecordIdSchema } from '../../workflows/workflowIdsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionWorkDepthV1Schema } from '../creation/sessionWorkDepthV1.js';
import { SessionIdSchema } from '../idsV1.js';
import { SourceRefSchema, SourceRevisionOrEpochSchema } from './sessionInputSourceIdentityV1.js';

export const SESSION_MESSAGE_PROVENANCE_META_KEY = 'happierProvenanceV1' as const;
const UTF8_ENCODER = new TextEncoder();
const MAX_PROVENANCE_BYTES = 4 * 1024;
export const SessionInputAccountIdSchema = preservedBoundedNfcString(191, 'Account ids');

export const DisplayNameSnapshotSchema = lazyZodSchema(() => z.string().check(z.refine((value) => value === value.normalize('NFC'), 'Display-name snapshots must be NFC-normalized'), z.refine((value) => Array.from(value).length <= 128, 'Display-name snapshots must contain at most 128 Unicode code points')));

export const BoundedAutomationIdSchema = preservedBoundedNfcString(191, 'Automation ids');
export const BoundedAutomationRunIdSchema = preservedBoundedNfcString(191, 'Automation run ids');

export const PLUGIN_INVOCATION_SURFACES_V1 = [
  'cli',
  'mcp',
  'agent',
  'ui',
  'background',
] as const;

export const PluginInvocationSurfaceV1Schema = lazyZodSchema(() => z.enum(PLUGIN_INVOCATION_SURFACES_V1));
export type PluginInvocationSurfaceV1 = z.infer<typeof PluginInvocationSurfaceV1Schema>;

export const ExternalActorV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['human', 'bot']),
  displayNameSnapshot: z.optional(DisplayNameSnapshotSchema),
}));
export type ExternalActorV1 = z.infer<typeof ExternalActorV1Schema>;

export const ContentProvenanceV1Schema = lazyZodSchema(() => z.enum(['original', 'forwarded', 'viaBot']));
export type ContentProvenanceV1 = z.infer<typeof ContentProvenanceV1Schema>;

export function requireCoPresentExternalProvenance(
  value: Readonly<{
    externalActor?: unknown;
    contentProvenance?: unknown;
  }>,
  context: z.core.$RefinementCtx,
): void {
  if ((value.externalActor === undefined) === (value.contentProvenance === undefined)) return;
  context.addIssue({
    code: 'custom',
    path: value.externalActor === undefined ? ['externalActor'] : ['contentProvenance'],
    message: 'External actor and content provenance must be supplied together',
  });
}

const HappierAppProvenanceSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('happierApp'),
  actor: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('owner') }),
    z.strictObject({ kind: z.literal('sharedCollaborator') }),
    /** Host-stamped question answerer; no grant or relationship is inferred. */
    z.strictObject({ kind: z.literal('person'), accountId: SessionInputAccountIdSchema }),
  ]),
}));

const PluginSessionProvenanceSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('pluginSession'),
  pluginId: asProtocolZod(PluginIdSchema),
  contributionLocalId: asProtocolZod(PluginContributionLocalIdSchema),
  surface: z.union([PluginInvocationSurfaceV1Schema, z.literal('unspecified')]),
  sourceRef: z.optional(SourceRefSchema),
  sourceRevisionOrEpoch: z.optional(SourceRevisionOrEpochSchema),
  displayNameSnapshot: z.optional(DisplayNameSnapshotSchema),
  externalActor: z.optional(ExternalActorV1Schema),
  contentProvenance: z.optional(ContentProvenanceV1Schema),
}).check(z.superRefine((value, context) => {
  if ((value.sourceRef === undefined) !== (value.sourceRevisionOrEpoch === undefined)) {
    context.addIssue({
      code: 'custom',
      path: ['sourceRef'],
      message: 'Plugin Session provenance requires sourceRef and sourceRevisionOrEpoch together',
    });
  }
  requireCoPresentExternalProvenance(value, context);
})));

const MessageProvenanceUnionSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  HappierAppProvenanceSchema,
  z.strictObject({ v: z.literal(1), kind: z.literal('cli') }),
  z.strictObject({ v: z.literal(1), kind: z.literal('voice') }),
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('happierSession'),
    sourceSessionId: asProtocolZod(SessionIdSchema),
    via: z.enum(['action', 'mcp']),
    callerDepth: z.optional(SessionWorkDepthV1Schema),
  }),
  PluginSessionProvenanceSchema,
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('automation'),
    automationId: BoundedAutomationIdSchema,
    runId: BoundedAutomationRunIdSchema,
  }),
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('host'),
    producer: SessionRoleUserProducerKindV1Schema,
  }),
]));

export const SessionMessageProvenanceV1Schema = lazyZodSchema(() => MessageProvenanceUnionSchema.check(z.superRefine((value, context) => {
  if (UTF8_ENCODER.encode(JSON.stringify(value)).byteLength > MAX_PROVENANCE_BYTES) {
    context.addIssue({
      code: 'custom',
      message: 'Session message provenance exceeds its encoded 4 KiB limit',
    });
  }
})));
export type SessionMessageProvenanceV1 = z.infer<typeof SessionMessageProvenanceV1Schema>;

/**
 * The step's visible number, stamped by the host that runs it from `workflowBlockOrdinalV1` (the same
 * owner the step's heading, map node and Session title read). A transcript shows it as written; it
 * never recomputes a number it has no definition for.
 */
export const WorkflowStepOrdinalV1Schema = z.string().check(z.regex(/^[1-9][0-9]*$/u));

export const SessionMessageProvenanceV2Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    v: z.literal(2), kind: z.literal('workflow_invocation'),
    runId: BoundedAutomationRunIdSchema,
    invocationRecordId: WorkflowInvocationRecordIdSchema,
    workDepth: z.optional(SessionWorkDepthV1Schema),
    stepOrdinal: z.optional(WorkflowStepOrdinalV1Schema),
    turnPurpose: z.optional(WorkflowTurnPurposeV1Schema),
  }),
]).check(z.superRefine((value, context) => {
  if (UTF8_ENCODER.encode(JSON.stringify(value)).byteLength > MAX_PROVENANCE_BYTES) {
    context.addIssue({ code: 'custom', message: 'Session message provenance exceeds its encoded 4 KiB limit' });
  }
})));
export type SessionMessageProvenanceV2 = z.infer<typeof SessionMessageProvenanceV2Schema>;
export const SessionMessageProvenanceSchema = lazyZodSchema(() => z.union([SessionMessageProvenanceV1Schema, SessionMessageProvenanceV2Schema]));
export type SessionMessageProvenance = z.infer<typeof SessionMessageProvenanceSchema>;

export const SESSION_ROLE_USER_PRODUCER_KINDS_V1 = [
  'happierApp',
  'cli',
  'sessionAction',
  'happierMcp',
  'pluginSession',
  'automation',
  'voiceInput',
  'externalSessionHistory',
  'runtimeTranscript',
  'executionRunVoice',
  'agentRuntimeFirstInput',
  'hostOnboarding',
] as const;

export const SessionRoleUserProducerKindV1Schema = lazyZodSchema(() => z.enum(SESSION_ROLE_USER_PRODUCER_KINDS_V1));
export type SessionRoleUserProducerKindV1 = z.infer<typeof SessionRoleUserProducerKindV1Schema>;

export function readSessionMessageProvenanceV1(meta: unknown, mode: 'input' | 'stored' = 'input'): SessionMessageProvenanceV1 | null {
  if (!isRecord(meta)) return null;

  if (Object.hasOwn(meta, SESSION_MESSAGE_PROVENANCE_META_KEY)) {
    const parsed = (mode === 'stored' ? createStoredReadSchema(SessionMessageProvenanceV1Schema) : SessionMessageProvenanceV1Schema).safeParse(meta[SESSION_MESSAGE_PROVENANCE_META_KEY]);
    return parsed.success ? parsed.data : null;
  }

  const predecessorOrigin = readConversationTurnOriginV1FromMessageMeta(meta, mode);
  if (!predecessorOrigin?.source) return null;
  const projected = SessionMessageProvenanceV1Schema.safeParse({
    v: 1,
    kind: 'pluginSession',
    pluginId: predecessorOrigin.source.pluginId,
    contributionLocalId: predecessorOrigin.source.contributionId,
    surface: 'unspecified',
  });
  return projected.success ? projected.data : null;
}

export function readSessionMessageProvenance(meta: unknown, mode: 'input' | 'stored' = 'input'): SessionMessageProvenance | null {
  if (!isRecord(meta)) return null;
  if (!Object.hasOwn(meta, SESSION_MESSAGE_PROVENANCE_META_KEY)) return readSessionMessageProvenanceV1(meta, mode);
  const parsed = (mode === 'stored' ? createStoredReadSchema(SessionMessageProvenanceSchema) : SessionMessageProvenanceSchema).safeParse(meta[SESSION_MESSAGE_PROVENANCE_META_KEY]);
  return parsed.success ? parsed.data : null;
}
