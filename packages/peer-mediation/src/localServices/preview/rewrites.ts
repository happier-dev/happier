import type { LocalServicePreviewResourceV1 } from "@happier-dev/protocol/local/services/preview/v1";
import { formatOriginRelativeLocation, isLoopbackHostname } from '@happier-dev/protocol/server/urls';
import { isPreviewAuthorityCookie, previewTargetUrl, PREVIEW_TRANSPORT_UNAVAILABLE_HEADER, readPreviewHeader } from "./headers.js";
import type { LocalServicePreviewHttpRequest } from "./httpAdapter.js";

type ResponseHeaderValue = string | readonly string[];
type ResponseHeaders = Readonly<Record<string, ResponseHeaderValue>>;

type PreviewRewriteRequest = Pick<LocalServicePreviewHttpRequest, "path" | "search" | "headers" | "externalProtocol">;

function headerName(value: string): string {
    return value.trim().toLowerCase();
}

function headerValues(value: ResponseHeaderValue): readonly string[] {
    return typeof value === "string" ? [value] : value;
}

function normalizedPath(value: string | null): string {
    if (!value || value.trim().length === 0) return "/";
    return value.startsWith("/") ? value : `/${value}`;
}

function rewriteSetCookieHeader(input: Readonly<{
    rawValue: string;
    policy: "isolate" | "rewrite";
    crossSiteEmbed: boolean;
    externalProtocol: PreviewRewriteRequest["externalProtocol"];
}>): string | null {
    const parts = input.rawValue.split(";").map((part) => part.trim()).filter(Boolean);
    const nameValue = parts.shift();
    if (!nameValue || !nameValue.includes("=")) return null;
    if (isPreviewAuthorityCookie(nameValue.split("=", 1)[0]!.trim())) return null;

    let upstreamPath: string | null = null;
    let upstreamSameSiteNone = false;
    const retainedCookieFlags = new Set<string>();
    const retainedAttributes: string[] = [];
    for (const attribute of parts) {
        const separator = attribute.indexOf("=");
        const name = headerName(separator >= 0 ? attribute.slice(0, separator) : attribute);
        if (name === "domain") continue;
        if (name === "path") {
            upstreamPath = separator >= 0 ? attribute.slice(separator + 1).trim() : null;
            continue;
        }
        if (name === "samesite") {
            upstreamSameSiteNone = separator >= 0 && attribute.slice(separator + 1).trim().toLowerCase() === "none";
            continue;
        }
        if (name === "secure" || name === "partitioned") {
            if (input.crossSiteEmbed || retainedCookieFlags.has(name)) continue;
            retainedCookieFlags.add(name);
        }
        retainedAttributes.push(attribute);
    }

    const path = input.policy === "isolate" ? "/" : upstreamPath;
    const upstreamOptedIntoPartitioning = input.externalProtocol === "https" && upstreamSameSiteNone
        && retainedCookieFlags.has("secure") && retainedCookieFlags.has("partitioned");
    const sameSite = upstreamOptedIntoPartitioning ? "SameSite=None" : "SameSite=Lax";
    return [
        nameValue,
        ...(path?.startsWith("/") ? [`Path=${path}`] : []),
        input.crossSiteEmbed ? "SameSite=None; Secure; Partitioned" : sameSite,
        ...retainedAttributes,
    ].join("; ");
}

function hostnamesMatch(left: string, right: string): boolean {
    const normalizedLeft = left.toLowerCase().replace(/\.$/u, "");
    const normalizedRight = right.toLowerCase().replace(/\.$/u, "");
    if (normalizedLeft === normalizedRight) return true;
    return isLoopbackHostname(normalizedLeft) && isLoopbackHostname(normalizedRight);
}

function targetPort(preview: LocalServicePreviewResourceV1): string {
    return String(preview.target.port);
}

function locationPathForPreviewTarget(input: Readonly<{
    rawValue: string;
    preview: LocalServicePreviewResourceV1;
    request: PreviewRewriteRequest;
}>): string | null {
    const base = `${previewTargetUrl(input.preview).origin}${normalizedPath(input.request.path)}${input.request.search}`;
    try {
        const parsed = new URL(input.rawValue, base);
        const protocol = parsed.protocol.replace(/:$/u, "");
        const port = parsed.port || (protocol === "https" ? "443" : "80");
        if (
            protocol !== input.preview.target.scheme
            || port !== targetPort(input.preview)
            || !hostnamesMatch(parsed.hostname, input.preview.target.host)
        ) {
            return null;
        }
        return formatOriginRelativeLocation(parsed);
    } catch {
        return null;
    }
}

function rewriteLocationHeader(input: Readonly<{
    rawValue: string;
    preview: LocalServicePreviewResourceV1;
    request: PreviewRewriteRequest;
}>): string {
    return locationPathForPreviewTarget(input) ?? input.rawValue;
}

export function rewritePreviewResponseHeaders(input: Readonly<{
    preview: LocalServicePreviewResourceV1;
    request: PreviewRewriteRequest;
    headers: ResponseHeaders;
}>): ResponseHeaders {
    const cookiePolicy = input.preview.policy?.cookiePolicy ?? "rewrite";
    const out: Record<string, ResponseHeaderValue> = {};

    for (const [name, value] of Object.entries(input.headers)) {
        const normalized = headerName(name);
        if (normalized === "connection" || normalized === "transfer-encoding"
            || normalized === PREVIEW_TRANSPORT_UNAVAILABLE_HEADER) continue;
        if (normalized === "set-cookie") {
            if (cookiePolicy === "drop") continue;
            // Only this header tells that the page around the frame is another site. Sec-Fetch-Site also says
            // "cross-site" for a frame in the preview's own tab that comes back through another site.
            const crossSiteEmbed = readPreviewHeader(input.request.headers, "sec-fetch-storage-access") !== undefined;
            const rewritten = headerValues(value).flatMap((rawValue) => {
                const cookie = rewriteSetCookieHeader({
                    rawValue,
                    policy: cookiePolicy,
                    crossSiteEmbed,
                    externalProtocol: input.request.externalProtocol,
                });
                return cookie ? [cookie] : [];
            });
            if (rewritten.length === 1) out[normalized] = rewritten[0]!;
            if (rewritten.length > 1) out[normalized] = rewritten;
            continue;
        }
        if (normalized === "location") {
            out[normalized] = rewriteLocationHeader({
                rawValue: headerValues(value)[0] ?? "",
                preview: input.preview,
                request: input.request,
            });
            continue;
        }
        out[normalized] = value;
    }

    return out;
}
