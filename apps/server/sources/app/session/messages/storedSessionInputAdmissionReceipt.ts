import { SessionInputAdmissionReceiptV1Schema, type SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';

let resolvedStoredReceiptSchema: typeof SessionInputAdmissionReceiptV1Schema | null = null;
function getStoredReceiptSchema(): typeof SessionInputAdmissionReceiptV1Schema {
    if (resolvedStoredReceiptSchema === null) {
        const stored = createStoredReadSchema(SessionInputAdmissionReceiptV1Schema);
        void stored._zod;
        resolvedStoredReceiptSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof SessionInputAdmissionReceiptV1Schema;
    }
    return resolvedStoredReceiptSchema;
}

function isCanonicalAsciiAccountId(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const len = value.length;
    if (len === 0 || len > 191) return false;
    let hasNonSpace = false;
    for (let i = 0; i < len; i += 1) {
        const code = value.charCodeAt(i);
        // Printable ASCII (0x20..0x7e) is always 1 UTF-8 byte per code unit and NFC-normalized.
        if (code < 0x20 || code > 0x7e) return false;
        if (code !== 0x20) hasNonSpace = true;
    }
    return hasNonSpace;
}

function tryParseCanonicalStoredReceiptFast(value: unknown): SessionInputAdmissionReceiptV1 | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return undefined;
    const record = value as Record<string, unknown>;
    if (record.v !== 1) return undefined;
    if (record.issuer === 'authenticatedAccount') {
        const relationship = record.sessionRelationship;
        if (relationship !== 'owner' && relationship !== 'sharedEditor' && relationship !== 'sharedAdmin') {
            return undefined;
        }
        const actorAccountId = record.actorAccountId;
        if (!isCanonicalAsciiAccountId(actorAccountId)) return undefined;
        let keyCount = 0;
        for (const key in record) {
            if (key !== 'v' && key !== 'issuer' && key !== 'actorAccountId' && key !== 'sessionRelationship') {
                return undefined;
            }
            keyCount += 1;
        }
        if (keyCount !== 4) return undefined;
        return {
            v: 1,
            issuer: 'authenticatedAccount',
            actorAccountId,
            sessionRelationship: relationship,
        };
    }
    if (record.issuer === 'authenticatedMachine') {
        let keyCount = 0;
        for (const key in record) {
            if (key !== 'v' && key !== 'issuer') return undefined;
            keyCount += 1;
        }
        if (keyCount !== 2) return undefined;
        return { v: 1, issuer: 'authenticatedMachine' };
    }
    return undefined;
}

export function readStoredSessionInputAdmissionReceipt(value: unknown): SessionInputAdmissionReceiptV1 | undefined {
    if (value === null || value === undefined) return undefined;
    const fast = tryParseCanonicalStoredReceiptFast(value);
    if (fast !== undefined) return fast;
    const parsed = getStoredReceiptSchema().safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

export function readSessionInputSentWithLimitedAccess(receipt: SessionInputAdmissionReceiptV1 | undefined): true | undefined {
    return receipt?.sentByEmbedVisitor || (receipt?.issuer === 'authenticatedAccount'
        && receipt.sessionRelationship === 'owner' && receipt.callerInputConstraints) ? true : undefined;
}

/** Shared transcript readers receive attribution, never the native-only private rule proof. */
export function projectSessionInputAdmissionReceipt(
    value: unknown,
    options?: Readonly<{ nativeAdmission: true }>,
): Readonly<{ inputAdmissionReceipt?: SessionInputAdmissionReceiptV1 }> {
    if (value === null || value === undefined) return {};
    const fast = tryParseCanonicalStoredReceiptFast(value);
    if (fast !== undefined) return { inputAdmissionReceipt: fast };
    let publicReceipt: unknown = value;
    if (typeof value === 'object' && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if ('followSources' in record || 'followRelations' in record || 'verifiedPresentUser' in record
            || 'embedVisitorMayStartComputer' in record || 'startAskedByOwner' in record || 'preparedFirstMessageState' in record
            || 'mayWait' in record || 'collectionAccountId' in record) {
            // Only the current publisher receives the sender fact. Follow custody and
            // who may start a computer for an input remain private to Home even in that reply.
            const { followSources: _privateFollowSources, followRelations: _privateFollowRelations,
                embedVisitorMayStartComputer: _privateEmbedChoice, startAskedByOwner: _privateStartAsk,
                preparedFirstMessageState: _privatePreparedBirth, mayWait: _privateMayWait, collectionAccountId: _privateCollectionAccountId, verifiedPresentUser, ...attribution } = record;
            if (options?.nativeAdmission && 'verifiedPresentUser' in record) {
                publicReceipt = { ...attribution, verifiedPresentUser };
            } else if (record.issuer === 'authenticatedMachine' && 'verifiedPresentUser' in record) {
                const { actorAccountId: _actor, sessionRelationship: _relationship, ...machineAttribution } = attribution;
                publicReceipt = machineAttribution;
            } else {
                publicReceipt = attribution;
            }
        }
    }
    const receipt = getStoredReceiptSchema().parse(publicReceipt);
    if (!options?.nativeAdmission && receipt.issuer === 'authenticatedMachine'
        && (receipt.startedWorkReturn !== undefined || receipt.sessionSpawnFirstInput !== undefined)) {
        const { startedWorkReturn: _privateStartedWorkReturn, sessionSpawnFirstInput: _privateSessionSpawnFirstInput, ...attribution } = receipt;
        return { inputAdmissionReceipt: attribution };
    }
    return { inputAdmissionReceipt: receipt };
}
