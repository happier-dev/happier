import { z } from 'zod/mini';
import { nullable, omit } from 'zod/mini';

import { ComposerAgentContinuationIntentV1Schema, SessionAgentTransitionInputV1Schema } from '@happier-dev/protocol/sessions/agentTransition';
import { ComposerAttachmentDraftV1Schema, MAX_COMPOSER_ATTACHMENT_INSTANCES_V1, type ComposerAttachmentDraftV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { DiscussionSelectionSourceV1Schema, type DiscussionSelectionSourceV1 } from '@happier-dev/protocol/discussions/content';
import type { ComposerReferenceMentionPayloadV1 } from '@happier-dev/protocol/runtime/input/composerReferenceProviderV1';
import { ParticipantRecipientV1Schema, type ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { PendingMessageRequestedActionV1Schema, type PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

type DeepReadonly<T> = T extends string | number | boolean | bigint | symbol | null | undefined
    ? T
    : T extends (...args: never[]) => unknown
        ? T
        : T extends readonly (infer TItem)[]
            ? readonly DeepReadonly<TItem>[]
            : T extends object
                ? { readonly [TKey in keyof T]: DeepReadonly<T[TKey]> }
                : T;

/**
 * Canonical declaration of a composer structured-input mention (SB-4, D-19).
 *
 * The persisted schema is the single owner of the shape: the composer's own
 * `ComposerStructuredInputMention` types are inferred from it. They used to be
 * declared a second time as hand-written TS in
 * `components/sessions/agentInput/structuredInputMentions.ts`, and the two
 * drifted — the skill arm here omitted `id`, `projectionRef`, `backendId` and
 * `agentId`, which the skill suggestion payload emits and the envelope writer
 * reads. Because `z.object` strips undeclared keys, a skill mention held in a
 * draft lost its provider context on the persist/restore round trip, so the
 * same composer content sent a DIFFERENT envelope after an app restart. Both
 * declarations were mutually assignable (every drifted field is optional), so
 * the type system could never see it. One declaration is the fix.
 */

/**
 * Editable Composer custody binds a mention to one exact UTF-16 `[start, end)` occurrence.
 * The Message wire deliberately remains positionless: the send adapter validates this range
 * against the exact draft snapshot, then projects only `{ kind, ref, token }` downstream.
 */
const StructuredInputMentionBaseSchema = z.object({
    tokenText: z.string().check(z.minLength(1)),
    start: z.number().check(z.int(), z.minimum(0)),
    end: z.number().check(z.int(), z.minimum(1)),
});

export const ComposerVendorPluginMentionSchema = z.extend(StructuredInputMentionBaseSchema, {
    kind: z.literal('vendorPlugin'),
    vendorPluginRef: z.string().check(z.minLength(1)),
    label: z.optional(z.string().check(z.minLength(1))),
    backendId: z.optional(z.string().check(z.minLength(1))),
    agentId: z.optional(z.string().check(z.minLength(1))),
});
export type ComposerVendorPluginMention = Readonly<z.infer<typeof ComposerVendorPluginMentionSchema>>;

/**
 * Every field here is emitted by the skill suggestion payload
 * (`components/autocomplete/composerSuggestionKinds.ts`). `projectionRef`,
 * `backendId` and `agentId` are read by the envelope writer, and `id` is the
 * catalog identity a send-time resolver needs; none of them may be dropped by
 * the draft round trip.
 */
export const ComposerSkillMentionSchema = z.extend(StructuredInputMentionBaseSchema, {
    kind: z.literal('skill'),
    id: z.optional(z.string().check(z.minLength(1))),
    name: z.string().check(z.minLength(1)),
    path: z.optional(z.string().check(z.minLength(1))),
    displayName: z.optional(z.string().check(z.minLength(1))),
    description: z.optional(z.string().check(z.minLength(1))),
    origin: z.optional(z.string().check(z.minLength(1))),
    projectionKind: z.optional(z.string().check(z.minLength(1))),
    projectionRef: z.optional(z.string().check(z.minLength(1))),
    backendId: z.optional(z.string().check(z.minLength(1))),
    agentId: z.optional(z.string().check(z.minLength(1))),
});
export type ComposerSkillMention = Readonly<z.infer<typeof ComposerSkillMentionSchema>>;

const KNOWN_COMPOSER_MENTION_KINDS: ReadonlySet<string> = new Set(['vendorPlugin', 'skill']);

/**
 * INV-4: a well-formed mention of a kind this build does not know survives load, save and
 * transmission inert. It is never reinterpreted as a known kind, and a *malformed* known
 * kind is not laundered into it either — the arm refuses the known kind names outright.
 */
export const ComposerUnknownMentionSchema = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(StructuredInputMentionBaseSchema, {
    kind: z.string().check(z.minLength(1), z.refine((kind) => !KNOWN_COMPOSER_MENTION_KINDS.has(kind), {
        message: 'Known mention kinds must satisfy their own schema',
    })),
}));
/**
 * Declared without the passthrough catch-all so the union keeps discriminating
 * property access; the *runtime* schema still preserves a newer build's extra
 * fields, which is what INV-4 is about.
 */
export type ComposerUnknownMention = Readonly<{
    kind: string;
    /**
     * Protocol-owned opaque identity for a newer reference kind. The persisted
     * schema remains passthrough so an older UI preserves fields it does not
     * understand; exposing these two known members lets the outbound adapter
     * retain the reference without teaching the UI what the kind means.
     */
    ref?: string;
    label?: string;
    /**
     * The one Protocol-owned companion identity whose current writer must
     * preserve for a public composer reference. Other unknown fields
     * remain persistence-compatible but are not inferred as transport data.
     */
    composerReference?: ComposerReferenceMentionPayloadV1['composerReference'];
    composerReferenceTrigger?: '@' | '$' | '/';
    tokenText: string;
    start: number;
    end: number;
}>;

/** The Protocol-owned provider payload plus the composer's own token. */
export type ComposerReferenceMention = Readonly<
    ComposerReferenceMentionPayloadV1
    & Pick<ComposerUnknownMention, 'tokenText' | 'start' | 'end'>
>;

export const ComposerStructuredInputMentionSchema = z.union([
    ComposerVendorPluginMentionSchema,
    ComposerSkillMentionSchema,
    ComposerUnknownMentionSchema,
]).check(z.refine((mention) => mention.end > mention.start, {
    path: ['end'],
    message: 'Mention end must be greater than start.',
}));
export type ComposerStructuredInputMention =
    | ComposerVendorPluginMention
    | ComposerSkillMention
    | ComposerReferenceMention
    | ComposerUnknownMention;

export type ComposerStructuredInputMentionsForText = Readonly<{
    mentions: readonly ComposerStructuredInputMention[];
    /** Every stored entry was a current, exact, canonically ordered occurrence. */
    fullyDecoded: boolean;
}>;

/**
 * Reads the persisted editable-draft shape against its exact text snapshot.
 *
 * Exact ranges are the only occurrence identity. A positionless, stale, overlapping, or
 * out-of-order entry is dropped rather than silently rebound to another equal token.
 */
export function parseComposerStructuredInputMentionsForText(
    value: unknown,
    text: string,
): ComposerStructuredInputMentionsForText {
    if (!Array.isArray(value)) return { mentions: [], fullyDecoded: false };

    const mentions: ComposerStructuredInputMention[] = [];
    let boundary = 0;
    let fullyDecoded = true;

    for (const entry of value) {
        const parsed = ComposerStructuredInputMentionSchema.safeParse(entry);
        if (
            !parsed.success
            || parsed.data.start < boundary
            || parsed.data.end > text.length
            || text.slice(parsed.data.start, parsed.data.end) !== parsed.data.tokenText
        ) {
            fullyDecoded = false;
            continue;
        }
        mentions.push(parsed.data);
        boundary = parsed.data.end;
    }

    return { mentions, fullyDecoded };
}

/**
 * A composer mention WITHOUT its token — what a suggestion carries before it is
 * placed in the text. Derived from the same union so a new kind is never
 * declared twice (SB-4).
 */
export type ComposerStructuredInputMentionPayload =
    | Omit<ComposerVendorPluginMention, 'tokenText' | 'start' | 'end'>
    | Omit<ComposerSkillMention, 'tokenText' | 'start' | 'end'>
    | ComposerReferenceMentionPayloadV1
    /**
     * The selection-time half of an open Protocol reference. It does not
     * duplicate the transmitted shape: `AgentInput` supplies the exact token
     * and range when the candidate is inserted.
     */
    | Readonly<{
        kind: ComposerUnknownMention['kind'];
        ref: NonNullable<ComposerUnknownMention['ref']>;
        label?: ComposerUnknownMention['label'];
    }>;

/**
 * Element-wise (D-14). The previous whole-array parse discarded **every** draft mention when
 * a single element failed, which is silent user-data loss on the one field that survives an
 * app restart. A malformed element now drops alone.
 */
export const ComposerStructuredInputMentionsSchema = (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value) => {
        if (!Array.isArray(value)) return value;
        const surviving = value.filter((entry) => ComposerStructuredInputMentionSchema.safeParse(entry).success);
        // A stored list where nothing at all survives is an unreadable field, not an empty
        // draft, so it is dropped exactly as before. Partial corruption keeps its survivors.
        return value.length > 0 && surviving.length === 0 ? undefined : surviving;
    }), z.array(ComposerStructuredInputMentionSchema));

/**
 * The nested Agent-continuation draft holds the reader's next-message choice —
 * the wire intent plus the catalog row it was chosen from, so a Session with
 * several rows resolving to the same Agent restores the row that was tapped.
 *
 * It lives in the Session draft because it is one half of a single composer
 * decision whose other half — the draft text — already survives a remount.
 * Keeping the two at different lifetimes is what let a reader navigate away and
 * come back to their message with the Agent choice silently gone.
 *
 * A submitted localId and its exact canonical user-message request stay inside
 * this one draft value. The draft envelope already owns its timestamps,
 * revisions, cleanup and Account/server scope, so splitting the snapshot into
 * a second field would give one composer decision two lifetimes.
 *
 * The composer values whose exact currentness lets a later mount remove only
 * the input that actually reached canonical custody. The transition request
 * carries the wire-ready projection; this preserves the composer-facing values
 * that cannot be reconstructed from a post-dispatch screen (notably raw text
 * and attachment draft identities) without introducing another draft record.
 */
const SessionArmedAgentContinuationSubmissionCurrentnessSourceSchema = z.strictObject({
    text: z.string(),
    // Read with the sibling exact text so stale ranges cannot regain custody.
    mentions: z.array(z.unknown()),
    composerAttachments: z.array(ComposerAttachmentDraftV1Schema).check(z.maxLength(MAX_COMPOSER_ATTACHMENT_INSTANCES_V1)),
    attachmentDraftIds: z.array(z.string().check(z.trim(), z.minLength(1))).check(z.maxLength(MAX_COMPOSER_ATTACHMENT_INSTANCES_V1)),
    nextPromptPermissionModeMutationId: z.optional(z.string().check(z.minLength(1))),
});

/**
 * The nested submission snapshot consumes the same exact-range reader as the
 * top-level editable draft; it never reconstructs occurrence identity from text.
 */
export const SessionArmedAgentContinuationSubmissionCurrentnessSchema =
    z.pipe(SessionArmedAgentContinuationSubmissionCurrentnessSourceSchema, z.transform((currentness) => ({
        ...currentness,
        mentions: parseComposerStructuredInputMentionsForText(
            currentness.mentions,
            currentness.text,
        ).mentions,
    })));
export type SessionArmedAgentContinuationSubmissionCurrentness = DeepReadonly<
    z.infer<typeof SessionArmedAgentContinuationSubmissionCurrentnessSchema>
>;

export const SessionArmedAgentContinuationSubmissionSchema = z.strictObject({
    localId: z.string().check(z.trim(), z.minLength(1)),
    input: SessionAgentTransitionInputV1Schema,
    currentness: z.optional(SessionArmedAgentContinuationSubmissionCurrentnessSchema),
}).check(z.superRefine((submission, context) => {
    if (submission.input.localId === submission.localId) return;
    context.addIssue({
        code: "custom",
        path: ['input', 'localId'],
        message: 'The submitted input must carry the armed continuation localId.',
    });
}));
export type SessionArmedAgentContinuationSubmission = DeepReadonly<
    z.infer<typeof SessionArmedAgentContinuationSubmissionSchema>
>;

export const SessionArmedAgentContinuationSchema = z.strictObject({
    backendTargetKey: z.string().check(z.trim(), z.minLength(1)),
    intent: ComposerAgentContinuationIntentV1Schema,
    /**
     * What the detail pane called the chosen model, when the composer's engine chip
     * names it. Optional because a target on its own defaults has no model to name,
     * and because the intent — not this display snapshot — is what gets sent.
     */
    modelLabel: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    /**
     * Written before dispatch so a remount retries the same logical message.
     * This is the exact user-message snapshot, not a transition receipt,
     * acknowledgement or persisted result state.
     */
    submission: z.optional(SessionArmedAgentContinuationSubmissionSchema),
});
export type SessionArmedAgentContinuation = DeepReadonly<z.infer<typeof SessionArmedAgentContinuationSchema>>;

export type SessionDraftValueByFieldId = Readonly<{
    'routing.recipient': ParticipantRecipientV1 | null;
    /** The armed target Agent for the next message; see the schema above. */
    'routing.agentContinuation': SessionArmedAgentContinuation;
    'routing.executionRunRequestedAction': PendingMessageRequestedActionV1;
    /**
     * Contentless plugin attachment drafts remain source data until the
     * canonical submission owner prepares them after stable Message identity.
     */
    'structuredInput.composerAttachments': readonly ComposerAttachmentDraftV1[];
    'structuredInput.mentions': readonly ComposerStructuredInputMention[];
    /** Descriptive origin retained with selected Discussion text until accepted handoff. */
    'structuredInput.sessionDiscussionSelectionSourceV1': Omit<DiscussionSelectionSourceV1, 'draftCorrelationId'>;
}>;

export type SessionDraftValueFieldId = keyof SessionDraftValueByFieldId;

export const SESSION_DRAFT_VALUE_SCHEMAS = {
    'routing.recipient': nullable(ParticipantRecipientV1Schema),
    'routing.agentContinuation': SessionArmedAgentContinuationSchema,
    'routing.executionRunRequestedAction': PendingMessageRequestedActionV1Schema,
    'structuredInput.composerAttachments': z.array(ComposerAttachmentDraftV1Schema).check(z.maxLength(MAX_COMPOSER_ATTACHMENT_INSTANCES_V1)),
    'structuredInput.mentions': ComposerStructuredInputMentionsSchema,
    'structuredInput.sessionDiscussionSelectionSourceV1': omit(DiscussionSelectionSourceV1Schema, { draftCorrelationId: true }),
} satisfies Readonly<Record<SessionDraftValueFieldId, z.core.$ZodType>>;

export type SessionDraftValueEnvelope<FieldId extends SessionDraftValueFieldId = SessionDraftValueFieldId> = Readonly<{
    v: 1;
    updatedAt: number;
    lastEditedAt: number;
    value: SessionDraftValueByFieldId[FieldId];
}>;
