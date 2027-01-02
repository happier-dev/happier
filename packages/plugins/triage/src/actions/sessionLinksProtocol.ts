import { TriageEntrySessionTakeV1Schema, TriageTaskClaimReceiptV1Schema, type TriageTaskClaimReceiptV1 } from './taskTakeProtocol.js';
import {
    ProtocolComposerAttachmentAuthorValueV1Schema,
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    type ProtocolComposableSchema,
} from '@happier-dev/plugin-sdk/protocol';
import { SessionIdSchema, SessionTargetV1Schema } from '@happier-dev/plugin-sdk/sessions';
import {
    MAX_TRIAGE_TEXT_UTF8_BYTES_V1,
    TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
    TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
    TriageEntryLocatorV1Schema,
    TriageEntryRefV1Schema,
    TriageSourceInstanceIdV1Schema,
} from '@happier-dev/triage-protocol/v1';

/**
 * The strict contract of the one `session-links` writer Action.
 *
 * A mounted surface reaches no Account Collection of its own — the Host API it
 * holds exposes Actions, not storage — so this is the only transport between
 * the affordance that starts work on an entry and the canonical link writer.
 * Like the user-mark Actions it is declared here rather than in
 * `@happier-dev/triage-protocol`: publishing a link-writing shape cross-plugin
 * would invite a second authority over the relationship the corpus contract
 * gives exactly one owner.
 *
 * The minted link tag is deliberately absent from the result. A row id is
 * plaintext server metadata even on an E2EE Account, and nothing a surface
 * renders needs one: the Session cockpit reads its links through the declared
 * UI query, addressed by the mounted `SessionId` alone.
 */

const triageText = defineProtocolString({
    minLength: 1,
    maxLength: MAX_TRIAGE_TEXT_UTF8_BYTES_V1,
    pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
});

/**
 * The entry as the caller's device-local projection rendered it.
 *
 * The locator travels whole rather than pre-resolved to a path: which of its
 * members a link freezes — and what stands in when a source emitted none — is
 * the writer's decision, and a caller that resolved it first would be a second
 * place that rule lives.
 */
export const TriageEntrySessionLinkDisplayV1Schema = defineProtocolObject({
    locator: TriageEntryLocatorV1Schema,
    scopeLabel: triageText,
    /** The localized attachment label for a Task taken from this entry. */
    taskSourceLabel: triageText.optional(),
    /** What a Session made for this entry is called; the link itself keeps neither. */
    title: triageText.optional(),
    designation: triageText.optional(),
}, { policy: 'closed' });

const linkEntryFields = {
    v: defineProtocolLiteral(1),
    entryRef: TriageEntryRefV1Schema,
    sourceInstanceId: TriageSourceInstanceIdV1Schema.optional(),
    display: TriageEntrySessionLinkDisplayV1Schema,
};

export const TriageLinkExistingSessionInputV1Schema = defineProtocolObject({
    ...linkEntryFields,
    sessionId: SessionTargetV1Schema,
}, { policy: 'closed' });

export const TriageLinkEntryToSessionInputV1Schema = defineProtocolUnion([
    TriageLinkExistingSessionInputV1Schema,
    // A Task claim binds an exact planned ID. The live Session resolver still owns sessionId.
    defineProtocolObject({ ...linkEntryFields, claimSessionId: SessionIdSchema, take: TriageEntrySessionTakeV1Schema }, { policy: 'closed' }),
    defineProtocolObject({ ...linkEntryFields, claimSessionId: SessionIdSchema, release: TriageTaskClaimReceiptV1Schema }, { policy: 'closed' }),
]);
export type TriageLinkEntryToSessionInputV1 =
    ReturnType<typeof TriageLinkEntryToSessionInputV1Schema.parse>;

export type TriageLinkEntryToSessionActionResultV1 = Readonly<{
    v: 1;
    status: 'linked' | 'failed';
    taskClaim?: TriageTaskClaimReceiptV1;
    firstMessageAttachment?: Readonly<{
        attachmentLocalId: typeof TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.localId;
        value: ReturnType<typeof ProtocolComposerAttachmentAuthorValueV1Schema.parse>;
    }>;
}>;

export const TriageLinkEntryToSessionActionResultV1Schema: ProtocolComposableSchema<TriageLinkEntryToSessionActionResultV1> = defineProtocolObject({
    v: defineProtocolLiteral(1),
    /**
     * `linked` covers a fresh write and a repeat of the same relationship
     * alike: the link is idempotent by address, so a caller that pressed twice
     * has nothing different to be told. `failed` is the storage boundary
     * refusing or losing the write, and only that phase is retried.
     */
    status: defineProtocolUnion([
        defineProtocolLiteral('linked'),
        defineProtocolLiteral('failed'),
    ]),
    taskClaim: TriageTaskClaimReceiptV1Schema.optional(),
    firstMessageAttachment: defineProtocolObject({
        attachmentLocalId: defineProtocolLiteral(TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1.localId),
        value: ProtocolComposerAttachmentAuthorValueV1Schema,
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });

export {
    TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1,
    TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
    TriageReadSourceSessionLinksInputV1Schema, TriageSourceSessionLinksLaneV1Schema,
    TriageReadSourceSessionLinksResultV1Schema, TriageReadSourceSessionLinksActionResultV1Schema,
    normalizeTriageSourceSessionLinksCoverageV1,
} from '@happier-dev/triage-protocol/v1';
export type { TriageReadSourceSessionLinksInputV1, TriageSourceSessionLinksLaneV1,
    TriageReadSourceSessionLinksResultV1, TriageReadSourceSessionLinksActionResultV1 } from '@happier-dev/triage-protocol/v1';
