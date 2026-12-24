import { resolveDesktopOAuthReturnScheme } from "@/app/api/routes/connect/oauthExternal/oauthExternalConfig";

export const DEFAULT_PLAN_RETURN_URL = "https://cloud.happier.dev/settings/plan";

export function classifyPlanReturnUrl(value: string): { url: URL; kind: "native" | "cloud" | "localhost" | "other_web" } | null {
    if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return null;
    const url = URL.parse(value);
    if (!url || url.username || url.password) return null;
    const { protocol, hostname, port } = url;
    if (resolveDesktopOAuthReturnScheme(protocol.slice(0, -1)) && !port) return { url, kind: "native" };
    if (protocol !== "https:" && protocol !== "http:") return null;
    if (hostname === "localhost" || hostname.endsWith(".localhost")) return { url, kind: "localhost" };
    if (protocol === "https:" && !port && (hostname === "cloud.happier.dev" || hostname === "app.happier.dev")) {
        return { url, kind: "cloud" };
    }
    return { url, kind: "other_web" };
}

export function parsePlanReturnUrl(value: string): URL | null {
    const target = classifyPlanReturnUrl(value);
    return target && target.kind !== "other_web" ? target.url : null;
}

/** Where a GitHub claim returns: a claim by supporter code can also come from another Home's own web address. */
export function parseSupporterClaimReturnUrl(value: string, claimedByCode: boolean): URL | null {
    const target = classifyPlanReturnUrl(value);
    return target && (claimedByCode || target.kind !== "other_web") ? target.url : null;
}

export function isWebPlanReturnUrl(url: URL): boolean {
    return url.protocol === "https:" || url.protocol === "http:";
}
