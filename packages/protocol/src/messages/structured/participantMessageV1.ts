import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, hasRawComposerAttachmentSelectionV1, hasRawSessionAttachmentSelectionV1 } from '../../runtime/input/structuredInputV1.js';
import { readSessionAttachmentDescriptorsV1 } from './sessionAttachmentsInputV1.js';
import { FILE_REVIEW_NOTE_KIND } from './fileReviewNoteV1.js';
import { ExecutionRunIdSchema } from '../../sessions/idsV1.js';
import { QUESTION_CORRECTION_META_KIND_V1, WORKER_UPDATE_META_KIND_V1 } from './HappierMetaEnvelope.js';

/**
 * Provider-agnostic structured payload for user messages that are routed to a specific participant
 * (agent-team teammate/broadcast, or a running execution run).
 *
 * Transport:
 * - Stored on the session transcript user message under `meta.happier`.
 * - The backend may use this meta to perform provider-specific routing (e.g. Claude Agent Teams).
 */

const executionRunRecipient = z.object({
    kind: z.literal('execution_run'),
    runId: z.string().check(z.minLength(1)),
    label: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
  });
const teamMemberRecipient = z.object({
    kind: z.literal('agent_team_member'),
    teamId: z.string().check(z.minLength(1)),
    memberId: z.string().check(z.minLength(1)),
    memberLabel: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
  });
const teamBroadcastRecipient = z.object({
    kind: z.literal('agent_team_broadcast'),
    teamId: z.string().check(z.minLength(1)),
  });

export const ParticipantRecipientV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(executionRunRecipient),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(teamMemberRecipient),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(teamBroadcastRecipient),
]));
export type ParticipantRecipientV1 = z.infer<typeof ParticipantRecipientV1Schema>;

export const ParticipantExecutionRunRecipientRoutingIdentityV1Schema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(executionRunRecipient, { label: true }), { runId: ExecutionRunIdSchema }));
export type ParticipantExecutionRunRecipientRoutingIdentityV1 = z.infer<
  typeof ParticipantExecutionRunRecipientRoutingIdentityV1Schema
>;
export const ParticipantRecipientRoutingIdentityV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ParticipantExecutionRunRecipientRoutingIdentityV1Schema,
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(teamMemberRecipient, { memberLabel: true }), {
    teamId: z.string().check(z.trim(), z.minLength(1)), memberId: z.string().check(z.trim(), z.minLength(1)),
  })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(teamBroadcastRecipient, { teamId: z.string().check(z.trim(), z.minLength(1)) })),
]));
export type ParticipantRecipientRoutingIdentityV1 = z.infer<typeof ParticipantRecipientRoutingIdentityV1Schema>;

const authoredRecipientSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(executionRunRecipient), (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(teamMemberRecipient), (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(teamBroadcastRecipient),
]));

/** Known display labels may be consumed at authoring, but never enter operational routing. */
export function normalizeParticipantRecipientRoutingIdentityV1(input: unknown): ParticipantRecipientRoutingIdentityV1 {
  const recipient = authoredRecipientSchema.parse(input);
  if (recipient.kind === 'execution_run') {
    return ParticipantRecipientRoutingIdentityV1Schema.parse({ kind: recipient.kind, runId: recipient.runId });
  }
  if (recipient.kind === 'agent_team_member') {
    return ParticipantRecipientRoutingIdentityV1Schema.parse({ kind: recipient.kind, teamId: recipient.teamId, memberId: recipient.memberId });
  }
  return ParticipantRecipientRoutingIdentityV1Schema.parse(recipient);
}

/** Projects participant metadata unless canonical Pending routing already owns a typed Run input. */
export function withParticipantRecipientV1(
  meta: Record<string, unknown>,
  input: ParticipantRecipientV1 | undefined,
): Record<string, unknown> {
  if (input === undefined) return meta;
  const recipient = normalizeParticipantRecipientRoutingIdentityV1(input);
  let memberLabel = input.kind === 'agent_team_member' ? input.memberLabel : undefined;
  const content = meta.happier;
  // Attached Run routing lives in the canonical Pending target, independently
  // of the typed content envelope. Its owner still validates the content.
  if (recipient.kind === 'execution_run' && content !== null && typeof content === 'object'
    && 'kind' in content && (content.kind === 'review_comments.v1' || content.kind === 'attachments.v1'
      || content.kind === QUESTION_CORRECTION_META_KIND_V1 || content.kind === WORKER_UPDATE_META_KIND_V1)) {
    return meta;
  }
  if (meta.happier !== undefined) {
    const envelope = z.strictObject({
      kind: z.literal('participant_message.v1'),
      payload: z.strictObject({ recipient: authoredRecipientSchema }),
    }).parse(meta.happier);
    const existingRecipient = envelope.payload.recipient;
    const existing = normalizeParticipantRecipientRoutingIdentityV1(existingRecipient);
    if (JSON.stringify(existing) !== JSON.stringify(recipient)) {
      throw new Error('Session input recipient contradicts authored participant metadata');
    }
    if (existingRecipient.kind === 'agent_team_member') memberLabel = existingRecipient.memberLabel ?? memberLabel;
  }
  return { ...meta, happier: { kind: 'participant_message.v1', payload: {
    recipient: memberLabel === undefined ? recipient : { ...recipient, memberLabel },
  } } };
}

const ParticipantRecipientRoutingEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('participant_message.v1'),
    payload: z.strictObject({ recipient: ParticipantRecipientRoutingIdentityV1Schema }),
  }));

/** Fresh operational metadata stays closed; retained readers explicitly project known routing facts. */
export function readParticipantRecipientRoutingIdentityV1(
  meta: unknown,
  mode: 'input' | 'stored' = 'input',
): ParticipantRecipientRoutingIdentityV1 | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const parsed = (mode === 'stored' ? createStoredReadSchema(ParticipantRecipientRoutingEnvelopeV1Schema)
    : ParticipantRecipientRoutingEnvelopeV1Schema).safeParse((meta as Record<string, unknown>).happier);
  return parsed.success ? parsed.data.payload.recipient : null;
}

export const ParticipantMessageV1Schema = lazyZodSchema(() => z.looseObject({
  recipient: ParticipantRecipientV1Schema,
}));
export type ParticipantMessageV1 = z.infer<typeof ParticipantMessageV1Schema>;

export function parseParticipantMessageV1(input: unknown): ParticipantMessageV1 | null {
  const parsed = ParticipantMessageV1Schema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** Teammate messages carry text and its recipient, never attachment or review input. */
export function hasUnsupportedParticipantTeamMessageContentV1(meta: Record<string, unknown> | undefined): boolean {
  const participantContent = meta?.happier;
  const kind = participantContent && typeof participantContent === 'object' && 'kind' in participantContent
    ? participantContent.kind : undefined;
  const input = meta?.[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1];
  return kind === 'attachments.v1' || kind === 'review_comments.v1' || kind === FILE_REVIEW_NOTE_KIND
    || kind === 'session_media.v1' || meta?.happierMedia !== undefined
    || readSessionAttachmentDescriptorsV1(meta).length > 0
    || hasRawComposerAttachmentSelectionV1(meta) || hasRawSessionAttachmentSelectionV1(meta)
    || Boolean(input && typeof input === 'object' && (
      ('reviewComments' in input && input.reviewComments !== undefined)
      || ('imageInputs' in input && (!Array.isArray(input.imageInputs) || input.imageInputs.length > 0))
    ));
}
