import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionBoardItemUpsertInputV1Schema, type SessionBoardActionRecoveryEvidenceV1, type SessionBoardItemUpsertInputV1 } from '@happier-dev/protocol/sessions/board/actions';
import { SessionSurfaceItemV1Schema, SessionSurfaceItemV1StoredSchema, type SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board/item';

/**
 * An equal-looking pre-request row is not proof that an acknowledgement-lost
 * upsert committed. Every Board upsert advances the item revision, so the
 * canonical refreshed row proves the exact intent only when both its strict
 * semantic content and its revision differ from the submitted CAS operand.
 */
export function isSessionBoardUpsertIntentCommitted(input: Readonly<{
    intent: SessionBoardItemUpsertInputV1;
    recovery?: SessionBoardActionRecoveryEvidenceV1 | null;
    revision: string | null;
    item: SessionSurfaceItemV1 | null;
}>): boolean {
    const submittedIntent = input.recovery?.actionId === 'session.board.item.upsert' ? input.recovery.intent : input.intent;
    if (input.revision === null || input.revision === submittedIntent.expectedItemRevision || input.item === null) {
        return false;
    }
    const intent = SessionBoardItemUpsertInputV1Schema.safeParse(submittedIntent);
    const observed = SessionSurfaceItemV1StoredSchema.safeParse(input.item);
    if (!intent.success || !('item' in intent.data) || !observed.success) return false;
    const submitted = SessionSurfaceItemV1Schema.safeParse(intent.data.item);
    if (!submitted.success) return false;
    // Creation uses the Action schema's canonical destination transform. Both
    // writers replace any authored destination on updates with the stored creation
    // destination, so reconciliation uses that same authoritative observed value.
    const destination = intent.data.expectedItemRevision === null
        ? intent.data.destination
        : observed.data.destination;
    const expected = SessionSurfaceItemV1Schema.safeParse({ ...submitted.data, destination });
    // Stored-read transforms may insert a retained destination after other fields.
    // Reparse both semantic bodies through the same strict owner before comparing.
    const canonicalObserved = SessionSurfaceItemV1Schema.safeParse(observed.data);
    return expected.success && canonicalObserved.success
        && isSameSessionBoardItemContent(canonicalObserved.data, expected.data);
}

/** Whose content it is comes from the host that stores the item, so a submitted item can't say it. */
export function isSameSessionBoardItemContent(left: SessionSurfaceItemV1, right: SessionSurfaceItemV1): boolean {
    return sameStrictJsonValue({ ...left, fromAnotherPerson: undefined }, { ...right, fromAnotherPerson: undefined }, { omitUndefinedObjectMembers: true });
}
