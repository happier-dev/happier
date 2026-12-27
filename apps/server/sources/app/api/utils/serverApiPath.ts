export function isServerApiPathname(pathname: string): boolean {
    const normalized = pathname.toLowerCase();
    return /^\/v\d+(?:\/|$)/.test(normalized)
        || normalized === "/api"
        || normalized.startsWith("/api/");
}
