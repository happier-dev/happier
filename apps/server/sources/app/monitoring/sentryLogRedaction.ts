import type { Log } from "@sentry/node";
import { readUnexpectedActionErrorDiagnosticV1 } from "@happier-dev/protocol/actions/actionExecutionResult";
import { redactHttpRequestUrlForLog } from "@/utils/logging/redactHttpRequestUrlForLog";
import { isPlainLogRecord, redactServerLogText, redactServerLogValue } from "@/utils/logging/redactServerLogValue";

export function redactSentryLogAttributes(attributes: Log["attributes"] | undefined): Log["attributes"] | undefined {
    if (!attributes) return attributes;
    return redactServerLogValue(attributes) as Log["attributes"];
}

export function redactSentryLog(log: Log): Log {
    return {
        ...log,
        message: redactServerLogText(String(log.message)),
        attributes: redactSentryLogAttributes(log.attributes),
    };
}

/**
 * Routes Sentry's canonical URL-shaped projections through the shared
 * request-URL log owner so their query strings and fragments are removed
 * universally, not just for capability paths. Arbitrary string fields keep
 * capability-only redaction so sentence-like text is not mangled.
 */
function redactSentryBreadcrumbUrl(breadcrumb: unknown): unknown {
    if (!isPlainLogRecord(breadcrumb)) return breadcrumb;
    const { data } = breadcrumb;
    if (!isPlainLogRecord(data) || typeof data.url !== "string") return breadcrumb;
    return { ...breadcrumb, data: { ...data, url: redactHttpRequestUrlForLog(data.url) } };
}

function redactSentrySpanPath(span: unknown): unknown {
    if (!isPlainLogRecord(span)) return span;
    const { data } = span;
    if (!isPlainLogRecord(data) || typeof data["url.path"] !== "string") return span;
    return { ...span, data: { ...data, "url.path": redactHttpRequestUrlForLog(data["url.path"]) } };
}

function readLinkedException(parent: unknown, source: unknown): unknown {
    if (!parent || typeof parent !== "object") return undefined;
    try {
        if (source === "cause" && "cause" in parent) return parent.cause;
        const index = typeof source === "string" ? /^errors\[(\d+)\]$/u.exec(source)?.[1] : undefined;
        if (index !== undefined && "errors" in parent && Array.isArray(parent.errors)) {
            return parent.errors[Number(index)];
        }
    } catch {
        // Fall back to the SDK's exception type if an error accessor throws.
    }
    return undefined;
}

function redactSentryRequestExceptions(exception: unknown, originalException: unknown): unknown {
    if (!isPlainLogRecord(exception) || !Array.isArray(exception.values)) return exception;
    const originals = new Map<number, unknown>();
    // LinkedErrors puts each cause before its parent, with the original error last.
    const values = [...exception.values].reverse().map((entry, index) => {
        if (!isPlainLogRecord(entry)) return entry;
        const mechanism = isPlainLogRecord(entry.mechanism) ? entry.mechanism : undefined;
        const original = typeof mechanism?.parent_id === "number"
            ? readLinkedException(originals.get(mechanism.parent_id), mechanism.source)
            : index === 0 ? originalException : undefined;
        if (typeof mechanism?.exception_id === "number") originals.set(mechanism.exception_id, original);
        const { errorClass, errorCode } = readUnexpectedActionErrorDiagnosticV1(original ?? { name: entry.type });
        return { ...entry, type: errorClass, value: errorCode ? `${errorClass} (${errorCode})` : errorClass };
    }).reverse();
    return { ...exception, values };
}

export function redactSentryEvent<T>(event: T, hint?: { originalException?: unknown }): T {
    const redacted = redactServerLogValue(event, hint?.originalException);
    if (!isPlainLogRecord(redacted)) return redacted as T;
    const eventForSend = { ...redacted };
    const request = eventForSend.request;
    if (isPlainLogRecord(request)) {
        // The SDK can attach a raw HTTP body even with default PII disabled.
        const { data: _body, ...metadata } = request;
        if (typeof metadata.url === "string") metadata.url = redactHttpRequestUrlForLog(metadata.url);
        eventForSend.request = metadata;
    }
    const { tags, extra } = eventForSend;
    const isHttpEvent = isPlainLogRecord(request) || (isPlainLogRecord(tags) && typeof tags["http.method"] === "string");
    if (isHttpEvent) {
        if (eventForSend.exception) {
            eventForSend.exception = redactSentryRequestExceptions(eventForSend.exception, hint?.originalException);
        }
        if (isPlainLogRecord(extra) && "__serialized__" in extra) {
            const { __serialized__: _serialized, ...safeExtra } = extra;
            eventForSend.extra = safeExtra;
        }
    }
    if (Array.isArray(redacted.breadcrumbs)) {
        eventForSend.breadcrumbs = redacted.breadcrumbs.map(redactSentryBreadcrumbUrl);
    }
    if (Array.isArray(redacted.spans)) eventForSend.spans = redacted.spans.map(redactSentrySpanPath);
    return eventForSend as T;
}
