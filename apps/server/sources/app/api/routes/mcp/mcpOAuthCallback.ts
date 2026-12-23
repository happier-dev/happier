const CALLBACK_URI = /^(https?):\/\/([^/?]+)([/?].*)?$/iu;
const LOOPBACK_AUTHORITY = /^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/u;

export type McpOAuthCallback = Readonly<{ host: string; loopback: boolean; loopbackKey?: string }>;

export function parseMcpOAuthCallback(rawUri: string): McpOAuthCallback | null {
    if (/[\\#\s\p{Cc}\p{Cs}]/u.test(rawUri)) return null;
    const parts = CALLBACK_URI.exec(rawUri);
    if (!parts) return null;
    const [, scheme, authority, suffix = ""] = parts;
    if (authority.includes("@")) return null;
    const loopbackHost = LOOPBACK_AUTHORITY.exec(authority)?.[1];
    const nativeCallback = scheme === "http" && loopbackHost !== undefined;
    if (!nativeCallback && scheme.toLowerCase() !== "https") return null;
    let url: URL;
    try {
        url = new URL(rawUri);
    } catch {
        return null;
    }
    if (!url.hostname || url.username || url.password) return null;
    return {
        host: url.host,
        loopback: loopbackHost !== undefined,
        // Port is the only removable part of an admitted native HTTP callback.
        ...(nativeCallback ? { loopbackKey: `http://${loopbackHost}${suffix}` } : {}),
    };
}

export function matchMcpOAuthCallback(registeredCallbacks: readonly string[], rawUri: string): McpOAuthCallback | null {
    const callback = parseMcpOAuthCallback(rawUri);
    if (!callback) return null;
    if (registeredCallbacks.includes(rawUri)) return callback;
    const { loopbackKey } = callback;
    if (loopbackKey === undefined) return null;
    return registeredCallbacks.some((registered) => parseMcpOAuthCallback(registered)?.loopbackKey === loopbackKey)
        ? callback
        : null;
}
