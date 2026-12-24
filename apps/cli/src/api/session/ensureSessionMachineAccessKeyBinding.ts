import axios from '@/api/client/credentialAxios';
import { randomUUID } from 'node:crypto';

import { buildCurrentSessionRunnerCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus } from '@/api/client/httpStatusError';
import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

const accessKeyPath = (sessionId: string, machineId: string): string =>
    `/v1/access-keys/${encodeURIComponent(sessionId)}/${encodeURIComponent(machineId)}`;

/** Home's own record that this person's Session runs on this Machine. Home answers it only to that person. */
export async function readSessionMachineAccessKeyBinding(params: Readonly<{
    serverUrl: string; token: string; sessionId: string; machineId: string; signal?: AbortSignal;
}>): Promise<boolean> {
    const response = await axios.get(`${params.serverUrl}${accessKeyPath(params.sessionId, params.machineId)}`, {
        headers: { ...buildCurrentSessionRunnerCompatibilityHttpHeaders(), Authorization: `Bearer ${params.token}` },
        signal: params.signal, timeout: configuration.sessionControlHttpTimeoutMs, validateStatus: () => true,
    });
    if (response.status === 404) return false;
    if (response.status !== 200) throw createHttpStatusError(response.status, 'Session machine access-key lookup failed');
    return Boolean(response.data?.accessKey);
}

const ACCESS_KEY_BINDING_CACHE_TTL_MS = 30_000;
const MAX_ACCESS_KEY_BINDING_CACHE_ENTRIES = 2_048;

const accessKeyBindingInFlight = new Map<string, Promise<void>>();
const accessKeyBindingSuccessExpiresAt = new Map<string, number>();

function buildAccessKeyBindingCacheKey(params: Readonly<{
    serverUrl: string;
    sessionId: string;
    machineId: string;
}>): string {
    return `${params.serverUrl}\0${params.sessionId}\0${params.machineId}`;
}

function pruneAccessKeyBindingSuccessCache(now: number): void {
    for (const [key, expiresAt] of accessKeyBindingSuccessExpiresAt.entries()) {
        if (expiresAt <= now) accessKeyBindingSuccessExpiresAt.delete(key);
    }
    while (accessKeyBindingSuccessExpiresAt.size > MAX_ACCESS_KEY_BINDING_CACHE_ENTRIES) {
        const oldestKey = accessKeyBindingSuccessExpiresAt.keys().next().value as string | undefined;
        if (!oldestKey) return;
        accessKeyBindingSuccessExpiresAt.delete(oldestKey);
    }
}

export async function ensureSessionMachineAccessKeyBinding(params: Readonly<{
    serverUrl?: string;
    token: string;
    sessionId: string;
    machineId?: string;
    /** The caller's own create just committed this Session, so no binding can exist yet: write without a lookup. */
    sessionCreatedByCaller?: boolean;
    /** Host-private requester authorization; ordinary runners retain bearer auth. */
    authorizeRequest?: (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<void> {
    if (!params.machineId) return;
    const serverUrl = params.serverUrl ?? resolveServerHttpBaseUrl();
    const cacheKey = buildAccessKeyBindingCacheKey({
        serverUrl,
        sessionId: params.sessionId,
        machineId: params.machineId,
    });
    const now = Date.now();
    const cachedSuccessExpiresAt = accessKeyBindingSuccessExpiresAt.get(cacheKey);
    if (typeof cachedSuccessExpiresAt === 'number' && cachedSuccessExpiresAt > now) return;
    if (typeof cachedSuccessExpiresAt === 'number') accessKeyBindingSuccessExpiresAt.delete(cacheKey);

    const timeoutMs = configuration.sessionControlHttpTimeoutMs;
    const inFlightKey = `${cacheKey}\0${timeoutMs}`;
    const existingInFlight = accessKeyBindingInFlight.get(inFlightKey);
    if (existingInFlight) return await existingInFlight;

    const bindingPromise = ensureSessionMachineAccessKeyBindingUncached({ ...params, serverUrl, machineId: params.machineId, timeoutMs })
        .then(() => {
            const completedAt = Date.now();
            accessKeyBindingSuccessExpiresAt.set(cacheKey, completedAt + ACCESS_KEY_BINDING_CACHE_TTL_MS);
            pruneAccessKeyBindingSuccessCache(completedAt);
        })
        .finally(() => {
            if (accessKeyBindingInFlight.get(inFlightKey) === bindingPromise) accessKeyBindingInFlight.delete(inFlightKey);
        });
    accessKeyBindingInFlight.set(inFlightKey, bindingPromise);
    await bindingPromise;
}

async function ensureSessionMachineAccessKeyBindingUncached(params: Parameters<typeof ensureSessionMachineAccessKeyBinding>[0] & Readonly<{
    serverUrl: string;
    machineId: string;
    timeoutMs: number;
}>): Promise<void> {
    const path = accessKeyPath(params.sessionId, params.machineId);
    const requestConfig = (method: 'GET' | 'POST', body?: unknown) => {
        const authorizationHeaders = params.authorizeRequest
            ? params.authorizeRequest({ method, path, ...(body !== undefined ? { body } : {}) })
            : { Authorization: `Bearer ${params.token}` };
        if (!authorizationHeaders) throw createExternalActionHeaderRefusalError();
        return {
            headers: {
                'Content-Type': 'application/json',
                ...buildCurrentSessionRunnerCompatibilityHttpHeaders(),
                ...authorizationHeaders,
            },
            timeout: params.timeoutMs,
            validateStatus: () => true,
        };
    };
    const accessKeyUrl = `${params.serverUrl}${path}`;
    // The create route answers 200 (bound now) or 409 (already bound), so a fresh
    // Session needs no lookup; an existing one keeps the read-only fast path.
    if (!params.sessionCreatedByCaller) {
        const existing = await axios.get(accessKeyUrl, requestConfig('GET'));
        if (existing.status === 200 && existing.data?.accessKey) return;
        if (isAuthenticationStatus(existing.status)) {
            throw createAuthenticationHttpStatusError(existing.status, 'Authentication failed while binding session machine control', existing.data);
        }
        if (existing.status !== 200) throw createHttpStatusError(existing.status, 'Session machine access-key lookup failed');
    }

    const body = {
        data: `session-machine-control:${randomUUID()}`,
    };
    const created = await axios.post(accessKeyUrl, body, requestConfig('POST', body));
    if (isAuthenticationStatus(created.status)) {
        throw createAuthenticationHttpStatusError(created.status, 'Authentication failed while binding session machine control', created.data);
    }
    if (created.status === 200 || created.status === 409) return;
    throw createHttpStatusError(created.status, 'Session machine access-key binding failed');
}
