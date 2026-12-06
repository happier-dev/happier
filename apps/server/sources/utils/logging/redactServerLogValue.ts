import { redactPublicShareCapabilityUrl } from '@happier-dev/protocol/crypto/publicShareCapabilityUrl';

const REDACTED = '[redacted]';
const CREDENTIAL_KEY =
    /^(?:authorization|cookie|set-cookie|password|passwd|token|secret|(?:api|private)[_-]?key|(?:access|refresh|bot)[_-]?token|client[_-]?secret|x-public-share-messages-access-token)$/iu;

export function redactServerLogText(text: string): string {
    return text.includes('/') ? redactPublicShareCapabilityUrl(text) : text;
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
            if (CREDENTIAL_KEY.test(key) && typeof field === 'string' && field.length > 0) {
                credentials.add(field);
            } else {
                collect(field);
            }
        }
    }

    collect(error);
    return [...credentials].sort((a, b) => b.length - a.length);
}

/**
 * Projects structured diagnostics for server sinks. For errors, redact known
 * credential values from their text as well as removing their structured
 * values. The SDK's original exception supplies that context after projection.
 */
export function redactServerLogValue(value: unknown, originalError?: unknown): unknown {
    const active = new WeakSet<object>();

    function redact(input: unknown, credentials?: readonly string[]): unknown {
        if (typeof input === 'string') {
            let text = input;
            for (const credential of credentials ?? []) {
                text = text.replaceAll(credential, REDACTED);
            }
            return redactServerLogText(text);
        }
        if (!(input instanceof Error || isPlainLogRecord(input) || Array.isArray(input))) return input;
        if (active.has(input)) return '[Circular]';
        active.add(input);
        try {
            if (Array.isArray(input)) return input.map((item) => redact(item, credentials));
            const fields = input instanceof Error ? errorFields(input) : input;
            const knownCredentials = credentials ?? (input instanceof Error ? readErrorCredentials(input) : undefined);
            return Object.fromEntries(Object.entries(fields)
                .filter(([key, field]) => key !== 'toJSON' || typeof field !== 'function')
                .map(([key, field]) => [key, CREDENTIAL_KEY.test(key) ? REDACTED : redact(field, knownCredentials)]));
        } finally {
            active.delete(input);
        }
    }

    return redact(value, originalError instanceof Error ? readErrorCredentials(originalError) : undefined);
}
