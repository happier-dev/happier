export const DEFAULT_PLAN_RETURN_URL = "https://cloud.happier.dev/settings/plan";

export function isCloudPlanReturnOrigin(url: URL): boolean {
    return url.protocol === "https:" && !url.port
        && (url.hostname === "cloud.happier.dev" || url.hostname === "app.happier.dev");
}

export function parsePlanReturnUrl(value: string): URL | null {
    if (!/^(?:https?|happier):\/\//i.test(value)) return null;
    const url = URL.parse(value);
    if (!url || url.username || url.password) return null;
    const { protocol, hostname, port } = url;
    if (protocol === "happier:" && hostname && !port) return url;
    if (protocol !== "https:" && protocol !== "http:") return null;
    if (hostname === "localhost" || hostname.endsWith(".localhost")) return url;
    if (isCloudPlanReturnOrigin(url)) return url;
    return null;
}
