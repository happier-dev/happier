import { redactDeploymentPageFileRequestPath } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import { redactPublicShareCapabilityUrl } from '@happier-dev/protocol/crypto/publicShareCapabilityUrl';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';

const REDACTED = '[redacted]';
const CREDENTIAL_KEY_VARIANTS = [
    'authorization',
    'cookie',
    'set-cookie',
    'password',
    'passwd',
    'authkey',
    'currentauthkey',
    'token',
    'secret',
    'apikey',
    'api_key',
    'api-key',
    'privatekey',
    'private_key',
    'private-key',
    'accesstoken',
    'access_token',
    'access-token',
    'refreshtoken',
    'refresh_token',
    'refresh-token',
    'refreshcredential',
    'refresh_credential',
    'refresh-credential',
    'bottoken',
    'bot_token',
    'bot-token',
    'clientsecret',
    'client_secret',
    'client-secret',
    'x-public-share-messages-access-token',
] as const;
const CREDENTIAL_KEY_LOWERCASE_SET: ReadonlySet<string> = new Set(CREDENTIAL_KEY_VARIANTS);
const CREDENTIAL_KEY = new RegExp(`^(?:${CREDENTIAL_KEY_VARIANTS.join('|')})$`, 'iu');

function isCredentialKey(key: string): boolean {
    const len = key.length;
    if (len < 5 || len > 36) return false;
    if (len > 14 && len !== 17 && len !== 18 && len !== 36) return false;
    const c0 = key.charCodeAt(0);
    if (c0 < 128) {
        // Every credential key starts with a, b, c, p, r, s, t, or x (case-insensitive).
        const l0 = c0 | 32;
        if (
            l0 !== 97 && l0 !== 98 && l0 !== 99 && l0 !== 112
            && l0 !== 114 && l0 !== 115 && l0 !== 116 && l0 !== 120
        ) {
            return false;
        }
    } else {
        return CREDENTIAL_KEY.test(key);
    }
    if (CREDENTIAL_KEY_LOWERCASE_SET.has(key)) return true;
    let hasUpper = c0 >= 65 && c0 <= 90;
    for (let i = 1; i < len; i += 1) {
        const c = key.charCodeAt(i);
        if (c >= 128) {
            return CREDENTIAL_KEY.test(key);
        }
        if (c >= 65 && c <= 90) {
            hasUpper = true;
        }
    }
    return hasUpper && CREDENTIAL_KEY_LOWERCASE_SET.has(key.toLowerCase());
}

/**
 * Single-pass slash-anchored literal precheck matching the exact case-sensitive path
 * prefixes of `redactPublicShareCapabilityUrl`: when none appear, all 8 RegExp passes
 * are mathematically guaranteed to be no-ops.
 */
export function mightContainPublicShareCapabilityPath(text: string): boolean {
    let idx = text.indexOf('/');
    const len = text.length;
    while (idx !== -1 && idx + 2 < len) {
        const c1 = text.charCodeAt(idx + 1);
        if (c1 === 115) { // s -> /s/ or /share/
            if (text.charCodeAt(idx + 2) === 47 || text.startsWith('/share/', idx)) return true;
        } else if (c1 === 97) { // a -> /a/ or /auth/
            if (text.charCodeAt(idx + 2) === 47 || text.startsWith('/auth/', idx)) return true;
        } else if (c1 === 106) { // j -> /join
            if (text.startsWith('/join', idx)) return true;
        } else if (c1 === 118) { // v -> /v1/public-share or /v1/plugins/
            if (
                text.charCodeAt(idx + 2) === 49
                && text.charCodeAt(idx + 3) === 47
                && text.charCodeAt(idx + 4) === 112
                && (text.startsWith('/v1/public-share', idx) || text.startsWith('/v1/plugins/', idx))
            ) {
                return true;
            }
        }
        idx = text.indexOf('/', idx + 1);
    }
    return false;
}

export function redactServerLogText(text: string): string {
    const withoutPageFiles = redactDeploymentPageFileRequestPath(text);
    const withRefreshRedacted = withoutPageFiles.includes('hpr1.') ? redactBugReportSensitiveText(withoutPageFiles) : withoutPageFiles;
    return withRefreshRedacted.includes('/') && mightContainPublicShareCapabilityPath(withRefreshRedacted)
        ? redactPublicShareCapabilityUrl(withRefreshRedacted)
        : withRefreshRedacted;
}

export function isPlainLogRecord(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function errorFields(error: Error): Record<string, unknown> {
    return {
        ...error,
        type: error.name,
        message: error.message,
        stack: error.stack,
        cause: error.cause,
        ...(error instanceof AggregateError ? { errors: error.errors } : {}),
    };
}

function readErrorCredentials(error: Error): string[] {
    const credentials = new Set<string>();
    const visited = new WeakSet<object>();

    function collect(value: unknown): void {
        if (!(value instanceof Error || isPlainLogRecord(value) || Array.isArray(value)) || visited.has(value)) return;
        visited.add(value);
        const fields = value instanceof Error ? errorFields(value) : value;
        for (const [key, field] of Object.entries(fields)) {
            if (isCredentialKey(key) && typeof field === 'string' && field.length > 0) {
                credentials.add(field);
            } else {
                collect(field);
            }
        }
    }

    collect(error);
    return [...credentials].sort((a, b) => b.length - a.length);
}

function redactString(input: string, credentials?: readonly string[]): string {
    let text = input;
    if (credentials !== undefined && credentials.length > 0) {
        for (let i = 0; i < credentials.length; i += 1) {
            text = text.replaceAll(credentials[i]!, REDACTED);
        }
    }
    return redactServerLogText(text);
}

function redactContainer(
    input: unknown,
    credentials: readonly string[] | undefined,
    active: WeakSet<object> | null,
    singleAncestor: object | null,
): unknown {
    if (typeof input === 'string') {
        return redactString(input, credentials);
    }
    if (input === null || typeof input !== 'object') {
        return input;
    }
    const isArray = Array.isArray(input);
    const isError = !isArray && input instanceof Error;
    if (!isArray && !isError && !isPlainLogRecord(input)) {
        return input;
    }

    if (active !== null) {
        if (active.has(input)) return '[Circular]';
    } else if (singleAncestor === input) {
        return '[Circular]';
    }

    // Lazily allocate a WeakSet only when nesting deeper than a single container.
    let nextActive = active;
    let nextSingleAncestor = singleAncestor;
    if (nextActive === null) {
        if (singleAncestor === null) {
            nextSingleAncestor = input;
        } else {
            nextActive = new WeakSet<object>();
            nextActive.add(singleAncestor);
            nextActive.add(input);
            nextSingleAncestor = null;
        }
    } else {
        nextActive.add(input);
    }

    try {
        if (isArray) {
            let clone: unknown[] | null = null;
            for (let i = 0; i < input.length; i += 1) {
                const item = input[i];
                let redactedItem: unknown;
                if (typeof item === 'string') {
                    redactedItem = redactString(item, credentials);
                } else if (item !== null && typeof item === 'object') {
                    redactedItem = redactContainer(item, credentials, nextActive, nextSingleAncestor);
                } else {
                    if (clone !== null) clone.push(item);
                    continue;
                }
                if (clone !== null) {
                    clone.push(redactedItem);
                } else if (redactedItem !== item) {
                    clone = input.slice(0, i);
                    clone.push(redactedItem);
                }
            }
            return clone ?? input;
        }

        if (isError) {
            const fields = errorFields(input);
            const knownCredentials = credentials ?? readErrorCredentials(input);
            const out: Record<string, unknown> = {};
            for (const key of Object.keys(fields)) {
                const field = fields[key];
                if (key === 'toJSON' && typeof field === 'function') continue;
                out[key] = isCredentialKey(key)
                    ? REDACTED
                    : redactContainer(field, knownCredentials, nextActive, nextSingleAncestor);
            }
            return out;
        }

        const record = input as Record<string, unknown>;
        let clone: Record<string, unknown> | null = null;
        for (const key in record) {
            const field = record[key];
            if (key === 'toJSON' && typeof field === 'function') {
                if (clone === null) {
                    clone = {};
                    for (const prevKey in record) {
                        if (prevKey === key) break;
                        clone[prevKey] = record[prevKey];
                    }
                }
                continue;
            }
            let redactedField: unknown;
            if (isCredentialKey(key)) {
                redactedField = REDACTED;
            } else if (typeof field === 'string') {
                redactedField = redactString(field, credentials);
            } else if (field !== null && typeof field === 'object') {
                redactedField = redactContainer(field, credentials, nextActive, nextSingleAncestor);
            } else {
                if (clone !== null) clone[key] = field;
                continue;
            }
            if (clone !== null) {
                clone[key] = redactedField;
            } else if (redactedField !== field) {
                clone = {};
                for (const prevKey in record) {
                    if (prevKey === key) break;
                    clone[prevKey] = record[prevKey];
                }
                clone[key] = redactedField;
            }
        }
        return clone ?? record;
    } finally {
        if (nextActive !== null) {
            nextActive.delete(input);
        }
    }
}

/**
 * Projects structured diagnostics for server sinks. For errors, redact known
 * credential values from their text as well as removing their structured
 * values. The SDK's original exception supplies that context after projection.
 */
export function redactServerLogValue(value: unknown, originalError?: unknown): unknown {
    if (value === null || value === undefined) return value;
    const type = typeof value;
    if (type !== 'object') {
        if (type !== 'string') return value;
        const credentials = originalError instanceof Error ? readErrorCredentials(originalError) : undefined;
        return redactString(value as string, credentials);
    }
    const credentials = originalError instanceof Error ? readErrorCredentials(originalError) : undefined;
    return redactContainer(value, credentials, null, null);
}
