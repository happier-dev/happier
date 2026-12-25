import type {
    AgentExternalSessionSource,
    AgentExternalSessionsManagedEndpointReadRequest,
    AgentExternalSessionsManagedEndpointReadResponse,
} from '@happier-dev/plugin-sdk/sessions/external';

import type { AgentExternalSessionsManagedEndpointReadHost } from '@/session/external/agentExternalSessionsInvocation';

/**
 * An Agent that keeps its conversations behind its own server is read through
 * that server. The daemon alone starts and holds it, so a background service in
 * its own process asks the daemon for each read. A stream does not cross the
 * process boundary: the answer travels as bytes.
 */
export type OpenBackgroundServiceManagedEndpointRead = (request: Readonly<{
    agentId: string;
    occurrenceId: string;
    source: AgentExternalSessionSource;
    signal: AbortSignal;
}>) => Promise<Readonly<{
    read(request: AgentExternalSessionsManagedEndpointReadRequest): Promise<
        Omit<AgentExternalSessionsManagedEndpointReadResponse, 'body'> & Readonly<{ body: Uint8Array | null }>
    >;
    dispose(): Promise<void>;
}>>;

type HostInput = Parameters<AgentExternalSessionsManagedEndpointReadHost>[0];

async function readAllBytes(body: NonNullable<AgentExternalSessionsManagedEndpointReadResponse['body']>): Promise<Uint8Array> {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
        const next = await reader.read();
        if (next.done) return new Uint8Array(Buffer.concat(chunks));
        chunks.push(next.value);
    }
}

/** Daemon side: one binding of the Agent's own endpoint, held for one operation of the child. */
export async function openBackgroundServiceManagedEndpointRead(
    host: AgentExternalSessionsManagedEndpointReadHost,
    input: Omit<HostInput, 'retainCleanup'>,
): ReturnType<OpenBackgroundServiceManagedEndpointRead> {
    const cleanups: Parameters<NonNullable<HostInput['retainCleanup']>>[0][] = [];
    const dispose = async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup.dispose())); };
    try {
        const read = await host({ ...input, retainCleanup: cleanup => { cleanups.push(cleanup); } });
        return {
            async read(request) {
                const { ok, status, statusText, headers, body } = await read(request);
                return { ok, status, statusText, headers: { ...headers },
                    body: body ? await readAllBytes(body) : null };
            },
            dispose,
        };
    } catch (error) {
        await dispose();
        throw error;
    }
}

/** Child side: the reader's endpoint host, answered by the daemon. */
export function createBackgroundServiceManagedEndpointReadHost(
    open: OpenBackgroundServiceManagedEndpointRead,
): AgentExternalSessionsManagedEndpointReadHost {
    return async ({ identity, source, signal, retainCleanup }) => {
        const endpoint = await open({ agentId: identity.agentId, occurrenceId: identity.occurrenceId, source, signal });
        retainCleanup?.(endpoint);
        return async request => {
            const response = await endpoint.read(request);
            return Object.freeze({ ...response, body: response.body ? new Response(new Uint8Array(response.body)).body : null });
        };
    };
}
