import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { ManagedServiceRequest } from '@happier-dev/plugin-sdk/managed-services';
import type { ProviderCredentialTransportV1 } from '@happier-dev/protocol';

import { createManagedProviderAuthorityError } from '@/daemon/agentRuntime/managedProviderAuthorityError';
import { renderProviderProbeCredential } from '@/providers/spawn/runtimeCredential';
import type { ProviderBrokerRequestHandler } from './providerBrokerRequestHandler';
import { sanitizeProviderBrokerRequestV1 } from './requestPolicyV1';
import { bindBackgroundTaskBrokerRequest } from './backgroundTaskRequest';

/** Placement carries bytes to this admitted consumer; it never chooses another upstream. */
export type ExposeManagedProviderConsumerEndpoint = (input: Readonly<{
    endpointUrl: string;
    signal: AbortSignal;
}>) => Promise<Readonly<{ endpointUrl: string; cleanup(): Promise<void> }>>;

type ConsumerTransport = Pick<ProviderCredentialTransportV1, 'destination'>;
type ConsumerApplicationInput = Readonly<{
    signal: AbortSignal;
    endpointUrl: string;
    credentialTransport: ConsumerTransport | null;
    agentProtocol?: string;
    exposeEndpoint?: ExposeManagedProviderConsumerEndpoint;
    request(request: ManagedServiceRequest & Readonly<{ signal: AbortSignal }>): ReturnType<ProviderBrokerRequestHandler>;
}>;
type ConsumerApplication = Readonly<{
    endpointUrl: string;
    backgroundTaskRequest: ReturnType<typeof bindBackgroundTaskBrokerRequest>;
    isCurrent(): boolean;
    cleanup(): Promise<void>;
}>;
type ConsumerCredentials<T extends string | null> = Readonly<{ credential: T; renderedCredential: T }>;

/** Stable consumer delivery only; its request port retains source admission and upstream custody. */
export function startManagedProviderConsumerApplication(input: ConsumerApplicationInput & { credentialTransport: ConsumerTransport }):
    Promise<ConsumerApplication & ConsumerCredentials<string>>;
export function startManagedProviderConsumerApplication(input: ConsumerApplicationInput):
    Promise<ConsumerApplication & (ConsumerCredentials<string> | ConsumerCredentials<null>)>;
export async function startManagedProviderConsumerApplication(input: ConsumerApplicationInput) {
    const transport = input.credentialTransport;
    if (transport && transport.destination.kind !== 'httpHeader') {
        throw createManagedProviderAuthorityError('consumer_application', 'credential_transport');
    }
    input.signal.throwIfAborted();
    const credential = transport ? randomBytes(32).toString('base64url') : null;
    const auth = transport && credential !== null ? {
        header: transport.destination.name.toLowerCase(),
        credential,
        renderedCredential: renderProviderProbeCredential(credential, transport).value,
    } : null;
    const lifetime = new AbortController();
    const isCurrent = () => !input.signal.aborted && !lifetime.signal.aborted;
    // The HTTP application (Fastify) is needed only once a shared Provider run starts;
    // runners import this module on every start, so the server stack loads here.
    const { startProviderBrokerApplicationServer } = await import('./providerBrokerApplicationServer');
    const server = await startProviderBrokerApplicationServer({
        handler: async () => ({ ok: false, reasonCode: 'transport_identity_mismatch' }),
        localConsumer: {
            agentProtocol: input.agentProtocol,
            authorize(headers) {
                if (!isCurrent()) return false;
                if (!auth) return true;
                const presented = Buffer.from(headers[auth.header] ?? '', 'utf8');
                const expected = Buffer.from(auth.renderedCredential, 'utf8');
                return presented.length === expected.length && timingSafeEqual(presented, expected);
            },
            request: async request => {
                const headers = Object.fromEntries(Object.entries(request.headers ?? {}).flatMap(([name, value]) => {
                    if (name.toLowerCase() === auth?.header || name.toLowerCase() === 'x-happier-machine-local-capability') return [];
                    // Downstream access credentials never reach any upstream
                    // transport; source-owned headers are added by that owner.
                    return [[name, value]];
                }));
                const signal = AbortSignal.any([input.signal, lifetime.signal, ...(request.signal ? [request.signal] : [])]);
                const sanitized = sanitizeProviderBrokerRequestV1({ ...request, headers, signal });
                return sanitized
                    ? input.request({ ...sanitized, signal })
                    : { ok: false, reasonCode: 'request_malformed' };
            },
        },
    });
    // This owner requested localConsumer above, so the server always supplies it.
    const localEndpointUrl = server.localConsumerEndpointUrl!;
    let exposure: Awaited<ReturnType<ExposeManagedProviderConsumerEndpoint>> | undefined;
    let cleanup: Promise<void> | null = null;
    const close = (): Promise<void> => {
        lifetime.abort();
        input.signal.removeEventListener('abort', onAbort);
        cleanup ??= Promise.all([exposure?.cleanup(), server.close()]).then(() => undefined);
        return cleanup;
    };
    const onAbort = () => { void close().catch(() => undefined); };
    try {
        exposure = auth ? await input.exposeEndpoint?.({ endpointUrl: localEndpointUrl,
            signal: AbortSignal.any([input.signal, lifetime.signal]) }) : undefined;
        input.signal.addEventListener('abort', onAbort, { once: true });
        input.signal.throwIfAborted();
        const endpointUrl = `${exposure?.endpointUrl ?? localEndpointUrl}${new URL(input.endpointUrl).pathname}`;
        return Object.freeze({
            endpointUrl,
            backgroundTaskRequest: bindBackgroundTaskBrokerRequest(auth
                ? { endpointUrl, credentialHeader: auth.header, credentialValue: auth.renderedCredential } : { endpointUrl }),
            ...(auth ? { credential: auth.credential, renderedCredential: auth.renderedCredential }
                : { credential: null, renderedCredential: null }),
            isCurrent,
            cleanup: close,
        });
    } catch (error) {
        await close();
        throw error;
    }
}
