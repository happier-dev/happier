import {
    StoredJsonContentEnvelopeSchema,
    TaskResourceStoredJsonContentEnvelopeSchema,
    type StoredJsonContentEnvelope,
    type TaskResourceStoredJsonContentEnvelope,
} from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { ACCOUNT_JSON_KV_MODE_KEYS, classifyAccountJsonKvKey, classifyAccountJsonKvModeKey, type AccountJsonKvNamespace } from '@happier-dev/protocol/account/accountJsonKv';
import { decodeBase64, encodeBase64, readPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';

const utf8Decoder = new TextDecoder();

export type AccountJsonKvStoredContentClassification =
    | Readonly<{ domain: "generic" }>
    | Readonly<{
        domain: AccountJsonKvNamespace;
        keyKind: "index" | "item";
        representation:
            | "legacy_encrypted"
            | "malformed_marker"
            | "current_encrypted"
            | "current_resource_encrypted"
            | "current_plain";
    }>;

export type AccountJsonKvStoredContentClassificationWithDecoded =
    | Readonly<{ classification: Readonly<{ domain: "generic" }>; decoded?: undefined }>
    | Readonly<{
        classification: Readonly<{
            domain: AccountJsonKvNamespace;
            keyKind: "index" | "item";
            representation: "current_resource_encrypted";
        }>;
        decoded: TaskResourceStoredJsonContentEnvelope;
    }>
    | Readonly<{
        classification: Readonly<{
            domain: AccountJsonKvNamespace;
            keyKind: "index" | "item";
            representation: "current_plain" | "current_encrypted";
        }>;
        decoded: StoredJsonContentEnvelope;
    }>
    | Readonly<{
        classification: Readonly<{
            domain: AccountJsonKvNamespace;
            keyKind: "index" | "item";
            representation: "legacy_encrypted" | "malformed_marker";
        }>;
        decoded?: undefined;
    }>;

export function projectRawAccountJsonKvCiphertext(
    stored: AccountJsonKvStoredContentClassificationWithDecoded,
    value: Uint8Array,
): string | null {
    const { classification, decoded } = stored;
    if (classification.domain === 'generic') return null;
    if (classification.representation === 'legacy_encrypted') return encodeBase64(value);
    return classification.representation === 'current_encrypted' && decoded?.t === 'encrypted' ? decoded.c : null;
}

export class AccountJsonKvStoredContentUpgradeRequiredError extends Error {
    constructor() {
        super("Current account stored-content protocol is required for this Account JSON value");
        this.name = "AccountJsonKvStoredContentUpgradeRequiredError";
    }
}

export class AccountJsonKvStoredContentModeMismatchError extends Error {
    constructor() {
        super("Account JSON stored-content representation does not match its owning mode");
        this.name = "AccountJsonKvStoredContentModeMismatchError";
    }
}

function hasOwnProperty(value: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

/** The negotiated raw KV compatibility contract remains scoped to the released prefixes. */
export function usesAccountJsonKvStoredContentCompatibility(key: string): boolean {
    return classifyAccountJsonKvKey(key) !== null;
}

function accountJsonKvRepresentationMatchesMode(
    representation: Extract<
        AccountJsonKvStoredContentClassification,
        { domain: AccountJsonKvNamespace }
    >["representation"],
    mode: "plain" | "e2ee",
    usage?: "task_resource" | "task_plan",
): boolean {
    if (representation === "malformed_marker") return false;
    if (representation === "current_resource_encrypted") {
        return usage === "task_resource" && mode === "e2ee";
    }
    return mode === "plain"
        ? representation === "current_plain"
        : representation === "legacy_encrypted"
            || representation === "current_encrypted";
}

export function assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode(
    params: Readonly<{
        key: string;
        value: Uint8Array;
        accountMode: "plain" | "e2ee";
        usage?: "task_resource";
    }>,
): AccountJsonKvStoredContentClassificationWithDecoded {
    const result = classifyAndDecodeAccountJsonKvStoredContent({
        key: params.key,
        value: params.value,
    });
    if (
        result.classification.domain !== "generic"
        && !accountJsonKvRepresentationMatchesMode(
            result.classification.representation,
            params.accountMode,
            params.usage,
        )
    ) {
        throw new AccountJsonKvStoredContentModeMismatchError();
    }
    return result;
}

export function assertAccountJsonKvStoredContentMatchesAccountMode(
    params: Readonly<{
        key: string;
        value: Uint8Array;
        accountMode: "plain" | "e2ee";
        usage?: "task_resource";
    }>,
): void {
    assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode(params);
}

/** Database selection for the complete active Account-mode conversion census. */
export function accountJsonKvModeKeysWhere(namespace: AccountJsonKvNamespace) {
    const { exact, prefixes } = ACCOUNT_JSON_KV_MODE_KEYS[namespace];
    return { OR: [...exact.map(key => ({ key })), ...prefixes.map(prefix => ({ key: { startsWith: prefix } }))] };
}

function startsWithJsonObjectByte(bytes: Uint8Array): boolean {
    const len = bytes.byteLength;
    let offset = 0;
    if (len >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        offset = 3;
    }
    while (offset < len) {
        const b = bytes[offset]!;
        if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break;
        offset += 1;
    }
    return offset < len && bytes[offset] === 0x7b;
}

/**
 * Classifies and decodes the Account-json portion of the public KV namespace in a single pass.
 * Other keys remain opaque, regardless of whether their bytes resemble a
 * canonical stored-content envelope.
 */
export function classifyAndDecodeAccountJsonKvStoredContent(params: Readonly<{
    key: string;
    value: Uint8Array;
}>): AccountJsonKvStoredContentClassificationWithDecoded {
    const domain = classifyAccountJsonKvModeKey(params.key);
    if (domain === null) {
        return { classification: { domain: "generic" } };
    }
    const privateTodoRecord = domain === 'todo'
        && (params.key === 'todo.index' || classifyAccountJsonKvKey(params.key) !== 'todo');
    return decodeAccountJsonKvContent(params.value, domain, privateTodoRecord ? 'index' : 'item');
}

function decodeAccountJsonKvContent(
    value: Uint8Array,
    domain: AccountJsonKvNamespace,
    keyKind: 'index' | 'item',
): AccountJsonKvStoredContentClassificationWithDecoded {
    if (!startsWithJsonObjectByte(value)) {
        return {
            classification: {
                domain,
                keyKind,
                representation: "legacy_encrypted",
            },
        };
    }

    try {
        const decoded: unknown = JSON.parse(
            utf8Decoder.decode(value),
        );
        if (decoded !== null && typeof decoded === "object" && hasOwnProperty(decoded, "k")) {
            const parsedTask = domain === "todo" && keyKind === "item"
                ? TaskResourceStoredJsonContentEnvelopeSchema.safeParse(decoded)
                : null;
            if (parsedTask?.success) {
                return {
                    classification: {
                        domain,
                        keyKind,
                        representation: "current_resource_encrypted",
                    },
                    decoded: parsedTask.data,
                };
            }
            return {
                classification: {
                    domain,
                    keyKind,
                    representation: "malformed_marker",
                },
            };
        }
        const parsed = StoredJsonContentEnvelopeSchema.safeParse(decoded);
        if (parsed.success) {
            const hasRequiredPayload = decoded !== null
                && typeof decoded === "object"
                && (parsed.data.t === "plain"
                    ? hasOwnProperty(decoded, "v")
                    : hasOwnProperty(decoded, "c"));
            if (!hasRequiredPayload) {
                return {
                    classification: {
                        domain,
                        keyKind,
                        representation: "malformed_marker",
                    },
                };
            }
            return {
                classification: {
                    domain,
                    keyKind,
                    representation: parsed.data.t === "plain"
                        ? "current_plain"
                        : "current_encrypted",
                },
                decoded: parsed.data,
            };
        }
        if (
            decoded !== null
            && typeof decoded === "object"
            && !Array.isArray(decoded)
            && hasOwnProperty(decoded, "t")
        ) {
            return {
                classification: {
                    domain,
                    keyKind,
                    representation: "malformed_marker",
                },
            };
        }
    } catch {
        // Released Account JSON values are opaque account ciphertext, not JSON envelopes.
    }

    return {
        classification: {
            domain,
            keyKind,
            representation: "legacy_encrypted",
        },
    };
}

/**
 * Classifies the Account-json portion of the public KV namespace.
 * Other keys remain opaque, regardless of whether their bytes resemble a
 * canonical stored-content envelope.
 */
export function classifyAccountJsonKvStoredContent(params: Readonly<{
    key: string;
    value: Uint8Array;
}>): AccountJsonKvStoredContentClassification {
    return classifyAndDecodeAccountJsonKvStoredContent(params).classification;
}

/** Returns a replacement Base64 value when an admitted Task-plan envelope is stored raw. */
export function assertAccountJsonKvMutationStoredContent(params: Readonly<{
    key: string;
    persistedValue: Uint8Array | null;
    nextValue: Uint8Array | null;
    accountMode: "plain" | "e2ee" | null;
    supportsCurrentProtocol: boolean;
    usage?: "task_resource" | "task_resource_promotion" | "task_plan" | undefined;
    /** Authorized by the owning Account write-policy fence. */
    replacingLegacyAccountCipherWithV2?: boolean;
}>, classified = params.nextValue === null
    ? null : classifyAndDecodeAccountJsonKvStoredContent({ key: params.key, value: params.nextValue }),
): string | undefined {
    const next = classified?.classification ?? null;
    const usesStoredContentCompatibility = usesAccountJsonKvStoredContentCompatibility(params.key);
    // Standalone controls use the Account mode without the negotiated prefix representation rules.
    const persisted = params.persistedValue === null || !usesStoredContentCompatibility
        ? null
        : classifyAccountJsonKvStoredContent({
            key: params.key,
            value: params.persistedValue,
        });
    const accountJson = persisted && persisted.domain !== "generic"
        ? persisted
        : next && next.domain !== "generic"
            ? next
            : null;
    if (accountJson === null) {
        return;
    }

    const persistedRepresentation = persisted && persisted.domain !== "generic"
        ? persisted.representation
        : null;
    const nextRepresentation = next && next.domain !== "generic"
        ? next.representation
        : null;
    const touchesCurrentRepresentation =
        persistedRepresentation?.startsWith("current_") === true
        || nextRepresentation?.startsWith("current_") === true;
    const createsForPlainAccount =
        persistedRepresentation === null
        && nextRepresentation !== null
        && params.accountMode === "plain";

    if (
        usesStoredContentCompatibility
        && !params.supportsCurrentProtocol
        && (touchesCurrentRepresentation || createsForPlainAccount)
    ) {
        throw new AccountJsonKvStoredContentUpgradeRequiredError();
    }
    // Only the task grant transaction may change an Account-sealed task into
    // resource-key ciphertext; ordinary mutations retain their representation.
    if (params.usage === "task_resource_promotion") {
        if (accountJson.domain !== "todo" || accountJson.keyKind !== "item"
            || params.accountMode !== "e2ee"
            || (persistedRepresentation !== "legacy_encrypted" && persistedRepresentation !== "current_encrypted")
            || nextRepresentation !== "current_resource_encrypted") {
            throw new AccountJsonKvStoredContentModeMismatchError();
        }
        return;
    }
    if (persistedRepresentation !== null) {
        if (
            params.accountMode === null
            || !accountJsonKvRepresentationMatchesMode(
                persistedRepresentation,
                params.accountMode,
                params.usage,
            )
        ) {
            throw new AccountJsonKvStoredContentModeMismatchError();
        }
    }
    if (nextRepresentation !== null) {
        if (
            params.accountMode === null
            || !accountJsonKvRepresentationMatchesMode(
                nextRepresentation,
                params.accountMode,
                params.usage,
            )
        ) {
            throw new AccountJsonKvStoredContentModeMismatchError();
        }
    }

    // The admitted predecessor envelope has the same Account mode as its raw form.
    if (params.usage === "task_plan" && !params.replacingLegacyAccountCipherWithV2
        && next?.domain === "todo" && nextRepresentation === "current_encrypted"
        && (persistedRepresentation === null || persistedRepresentation === "legacy_encrypted")
        && classified?.decoded?.t === "encrypted") {
        const ciphertext = classified.decoded.c;
        if (readPaddedBase64DecodedLength(ciphertext) === null) throw new AccountJsonKvStoredContentModeMismatchError();
        const bytes = decodeBase64(ciphertext);
        // The Home has no key: it refuses content it can recognise as unencrypted, nothing more.
        if (bytes[0] === 0) return ciphertext; // NUL cannot start JSON.
        try {
            JSON.parse(utf8Decoder.decode(bytes));
        } catch {
            return ciphertext;
        }
        throw new AccountJsonKvStoredContentModeMismatchError();
    }

    if (
        persistedRepresentation !== null
        && nextRepresentation !== null
        && persistedRepresentation !== nextRepresentation
        && !(params.replacingLegacyAccountCipherWithV2
            && persistedRepresentation === 'legacy_encrypted' && nextRepresentation === 'current_encrypted')
    ) {
        throw new AccountJsonKvStoredContentModeMismatchError();
    }
    return undefined;
}

/**
 * The Account transition owner may replace an exact, versioned Account JSON row across
 * modes after it has validated the complete migration inventory. This assertion
 * remains narrower than public KV mutation admission: it requires an existing
 * Account JSON value, a non-null replacement, and an actual transition to `toMode`.
 */
export function assertAccountJsonKvAccountEncryptionTransitionStoredContent(
    params: Readonly<{
        key: string;
        persistedValue: Uint8Array;
        nextValue: Uint8Array;
        fromMode: "plain" | "e2ee";
        toMode: "plain" | "e2ee";
    }>,
): void {
    const persisted = classifyAccountJsonKvStoredContent({
        key: params.key,
        value: params.persistedValue,
    });
    const next = classifyAccountJsonKvStoredContent({
        key: params.key,
        value: params.nextValue,
    });
    if (persisted.domain === "generic" || next.domain === "generic") {
        throw new AccountJsonKvStoredContentModeMismatchError();
    }

    if (
        params.fromMode === params.toMode
        || !accountJsonKvRepresentationMatchesMode(
            persisted.representation,
            params.fromMode,
        )
        || !accountJsonKvRepresentationMatchesMode(
            next.representation,
            params.toMode,
        )
    ) {
        throw new AccountJsonKvStoredContentModeMismatchError();
    }
}
