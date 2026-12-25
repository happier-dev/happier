import axios, { AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { isSessionSignInToken } from '@/api/client/sessionSignInToken';
import { readRestrictedSessionRuntimeCallSessionIdV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

type RestrictedSessionRuntime = Readonly<{
    sessionId: string;
    serverUrl: string;
    token: string;
    proof: Readonly<Record<string, string>>;
}>;

const runtimes = new Map<string, RestrictedSessionRuntime>();
let installed = false;

/**
 * Another person's Session process holds the Machine's bearer and the proof of its live connection. It adds that
 * proof to its own Session's declared Home calls (`RESTRICTED_SESSION_RUNTIME_CALLS_V1`), and to nothing else,
 * whichever module sends them.
 */
export function addRestrictedSessionRuntimeCallProof(runtime: RestrictedSessionRuntime): void {
    runtimes.set(runtime.sessionId, runtime);
    if (installed) return;
    installed = true;
    axios.interceptors.request.use(addProofToDeclaredCall);
}

function addProofToDeclaredCall(config: InternalAxiosRequestConfig): InternalAxiosRequestConfig {
    for (const runtime of runtimes.values()) {
        const path = readPathUnderServer(config, runtime.serverUrl);
        if (path === undefined) continue;
        const sessionId = readRestrictedSessionRuntimeCallSessionIdV1((config.method ?? 'get').toUpperCase(), path);
        const headers = AxiosHeaders.from(config.headers);
        // An open Session's request already carries the computer's renewed sign-in here.
        const bearer = String(headers.get('Authorization') ?? '').replace(/^Bearer /u, '');
        if (sessionId !== runtime.sessionId || !isSessionSignInToken(runtime.token, bearer)) continue;
        for (const [name, value] of Object.entries(runtime.proof)) headers.set(name, value);
        config.headers = headers;
        return config;
    }
    return config;
}

function readPathUnderServer(config: InternalAxiosRequestConfig, serverUrl: string): string | undefined {
    let target: URL;
    let server: URL;
    try {
        server = new URL(serverUrl);
        target = new URL(config.url ?? '', config.baseURL ?? serverUrl);
    } catch {
        return undefined;
    }
    const base = server.pathname.replace(/\/+$/u, '');
    if (target.origin !== server.origin || !target.pathname.startsWith(`${base}/`)) return undefined;
    return target.pathname.slice(base.length);
}
