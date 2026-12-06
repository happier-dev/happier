import type { Log } from "@sentry/node";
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

export function redactSentryEvent<T>(event: T, hint?: { originalException?: unknown }): T {
    const redacted = redactServerLogValue(event, hint?.originalException);
    if (!isPlainLogRecord(redacted)) return redacted as T;
    const request = redacted.request;
    if (isPlainLogRecord(request) && typeof request.url === "string") {
        redacted.request = { ...request, url: redactHttpRequestUrlForLog(request.url) };
    }
    if (Array.isArray(redacted.breadcrumbs)) {
        redacted.breadcrumbs = redacted.breadcrumbs.map(redactSentryBreadcrumbUrl);
    }
    return redacted as T;
}
