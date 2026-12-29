import { lookup } from "node:dns/promises";
import { createConnection, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";

// The declared package's physical entry: Bun (and Bun.build for the light server) maps a
// bare `undici` to a builtin whose fetch ignores the dispatcher, so the pinned connector
// below would never run. Undici publishes no `exports` map; Node resolves the same file.
import { Agent, buildConnector, fetch as undiciFetch } from "undici/index.js";

import { parseIpAddress } from "@/app/net/addressPolicy";
import {
    evaluateOutboundAddresses,
    evaluateOutboundUrl,
    evaluateOutboundTcpTarget,
    normalizeOutboundHostname,
    OutboundIdentityEndpointError,
    redactEndpoint,
    type OutboundIdentityNetworkPolicy,
    type OutboundNetworkPolicy,
} from "@/app/net/outboundIdentityNetworkPolicy";

/**
 * The single outbound HTTP boundary for administrator-defined identity endpoints.
 *
 * `createOutboundIdentityFetch` returns a Fetch-compatible function that is handed
 * to `openid-client` at discovery, which retains it for JWKS, token, refresh, and
 * UserInfo. No identity code performs its own `fetch`, so there is one place where
 * scheme, port, DNS answers, connected peer, redirects, response size, and the
 * cancellation-aware timeout are enforced.
 *
 * The peer pin is literal: the connector connects to a policy-approved resolved
 * address and passes the original hostname as TLS SNI, so certificate hostname
 * verification is unchanged and no second DNS lookup can select a different peer.
 */

export type OutboundIdentityFetch = Readonly<{
    fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
    close: () => Promise<void>;
}>;

export type ResolveAddresses = (hostname: string) => Promise<readonly string[]>;

export const publicMonitorNetworkPolicy = {
    address: { kind: "publicOnly" }, allowedPorts: "any", allowLoopbackHttp: false, allowPublicHttp: true,
} as const satisfies OutboundNetworkPolicy;

export type CreateOutboundIdentityFetchInput = Readonly<{
    policy: OutboundIdentityNetworkPolicy;
    /** DNS boundary. Defaults to the server resolver returning every A and AAAA answer. */
    resolveAddresses?: ResolveAddresses;
    /** TLS trust boundary supplied by the real controlled-server test fixture. */
    tlsOptions?: Parameters<typeof buildConnector>[0];
}>;

export type CreateOutboundFetchInput = Omit<CreateOutboundIdentityFetchInput, "policy"> & Readonly<{
    policy: OutboundNetworkPolicy;
    /** Return the original response's status without its headers, body or redirects. */
    statusOnly?: true;
    /** Let the caller's HTTP adapter own streaming and response-body limits. */
    streamBody?: true;
    /** Network fixture used after the real URL and resolved-address checks. */
    fetchAtBoundary?: typeof globalThis.fetch;
}>;

const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

export function createOutboundIdentityFetch(input: CreateOutboundIdentityFetchInput): OutboundIdentityFetch {
    return createOutboundFetch(input);
}

/** Shared peer-pinned transport; consumer-owned bounds are applied only when supplied. */
export function createOutboundFetch(input: CreateOutboundFetchInput): OutboundIdentityFetch {
    const { policy } = input;
    const resolveAddresses = input.resolveAddresses ?? defaultResolveAddresses;
    const connect = buildConnector({ ...input.tlsOptions });
    /** canonical hostname -> this request's validated dial list and cancellation lifetime. */
    const pinnedAddresses = new Map<string, Readonly<{ addresses: readonly string[]; signal: AbortSignal }>>();
    let closed = false;

    const dispatcher = new Agent({
        maxHeaderSize: policy.maxHeaderBytes,
        connect(options, callback) {
            const originalHostname = String(options.hostname ?? "").replace(/^\[|\]$/g, "").toLowerCase();
            const hostname = normalizeOutboundHostname(originalHostname);
            const authorization = pinnedAddresses.get(hostname);
            if (!authorization?.addresses.length) {
                callback(new OutboundIdentityEndpointError("outbound_address_forbidden", originalHostname, "address was not validated"), null);
                return;
            }

            let index = 0;
            const connectNext = (lastError?: Error): void => {
                if (closed || authorization.signal.aborted) {
                    callback(cancellationError(authorization.signal), null);
                    return;
                }
                const pinned = authorization.addresses[index];
                index += 1;
                if (!pinned) {
                    callback(lastError ?? new OutboundIdentityEndpointError("outbound_transport_failed", originalHostname), null);
                    return;
                }
                connect({ ...options, hostname: pinned, servername: options.servername ?? originalHostname }, (error, socket) => {
                    if (closed || authorization.signal.aborted) {
                        socket?.destroy();
                        callback(cancellationError(authorization.signal), null);
                        return;
                    }
                    if (error || !socket) {
                        connectNext(error ?? new OutboundIdentityEndpointError("outbound_transport_failed", originalHostname));
                        return;
                    }
                    if (!matchesPinnedPeer(socket.remoteAddress, pinned)) {
                        socket.destroy();
                        callback(new OutboundIdentityEndpointError("outbound_peer_mismatch", originalHostname, "connected peer is not the validated address"), null);
                        return;
                    }
                    callback(null, socket);
                });
            };
            connectNext();
        },
    });

    async function boundedFetch(target: string | URL, init?: RequestInit): Promise<Response> {
        const url = target instanceof URL ? target : safeParseUrl(target);
        const endpoint = redactEndpoint(url);

        const urlDecision = evaluateOutboundUrl(policy, url);
        if (!urlDecision.allowed) {
            throw new OutboundIdentityEndpointError(urlDecision.code, endpoint, urlDecision.reason);
        }

        const controller = new AbortController();
        const timer = policy.timeoutMs === undefined ? undefined : setTimeout(() => {
            controller.abort(new OutboundIdentityEndpointError("outbound_timeout", endpoint, `exceeded ${policy.timeoutMs}ms`));
        }, policy.timeoutMs);
        const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;

        try {
            const addresses = await resolveOutboundTargetAddresses({
                policy, hostname: urlDecision.hostname, endpoint, signal, resolveAddresses,
                requiresLoopbackAddresses: urlDecision.requiresLoopbackAddresses,
            });
            pinnedAddresses.set(urlDecision.hostname, { addresses, signal });

            const options = { ...init, signal, redirect: "manual" as const };
            const response = input.fetchAtBoundary
                ? await input.fetchAtBoundary(url, options)
                : await undiciFetch(url, { ...options, dispatcher } as Parameters<typeof undiciFetch>[1]);

            if (input.statusOnly) {
                await response.body?.cancel();
                return new Response(null, { status: response.status });
            }

            if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
                await response.body?.cancel();
                throw new OutboundIdentityEndpointError("outbound_unexpected_redirect", endpoint, "redirects are not followed for identity endpoints");
            }

            const body = input.streamBody
                // Undici supplies the same web stream at runtime via the Node type declaration.
                ? response.body as ReadableStream<Uint8Array> | null
                : await readBoundedBody(response, policy.maxResponseBytes, endpoint);
            // The dispatcher's `undici` instance is not the one backing the global
            // `Response`, so headers are copied as entries rather than handed over.
            return new Response(NULL_BODY_STATUSES.has(response.status) ? null : body, {
                status: response.status,
                statusText: response.statusText,
                headers: [...response.headers.entries()],
            });
        } catch (error) {
            throw toOutboundError(error, endpoint, controller.signal, init?.signal);
        } finally {
            clearTimeout(timer);
        }
    }

    return Object.freeze({
        fetch: boundedFetch,
        close: async () => {
            closed = true;
            pinnedAddresses.clear();
            await dispatcher.destroy();
        },
    });
}

function matchesPinnedPeer(peer: string | undefined, pinned: string): boolean {
    const address = peer && parseIpAddress(peer);
    return !!address && address.address === parseIpAddress(pinned)?.address;
}

async function resolveOutboundTargetAddresses(input: Readonly<{
    policy: OutboundNetworkPolicy; hostname: string; endpoint: string; signal: AbortSignal;
    resolveAddresses?: ResolveAddresses; requiresLoopbackAddresses: boolean;
}>): Promise<readonly string[]> {
    input.signal.throwIfAborted();
    const literal = parseIpAddress(input.hostname);
    const answers = literal ? [literal.address] : await resolveHostnameOrThrow(
        input.resolveAddresses ?? defaultResolveAddresses, input.hostname, input.endpoint, input.signal,
    );
    const decision = evaluateOutboundAddresses(input.policy, answers, input);
    if (!decision.allowed) throw new OutboundIdentityEndpointError(decision.code, input.endpoint, decision.reason);
    return decision.addresses.map(({ address }) => address);
}

/** Connect a TCP status probe to a literal address admitted by the same policy as HTTP. */
export async function probeOutboundTcp(input: Readonly<{
    host: string; port: number; signal: AbortSignal;
}>): Promise<void> {
    const endpoint = "<tcp probe>";
    const address = await resolvePublicMonitorAddress(input.host, input.signal);
    input.signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
        const socket = createConnection({ host: address, port: input.port, signal: input.signal });
        socket.once("connect", () => {
            const pinned = matchesPinnedPeer(socket.remoteAddress, address);
            socket.destroy();
            if (pinned) resolve();
            else reject(new OutboundIdentityEndpointError("outbound_peer_mismatch", endpoint));
        });
        socket.once("error", (error) => { socket.destroy(); reject(error); });
    });
}

/** Return a peer-pinned socket for a caller-owned TCP protocol, including its cancel socket. */
export async function openOutboundTcp(input: Readonly<{
    host: string;
    port: number;
    signal: AbortSignal;
    policy: OutboundNetworkPolicy & Readonly<{ allowedPorts: readonly number[] }>;
    resolveAddresses?: ResolveAddresses;
}>): Promise<Socket> {
    const endpoint = '<tcp connection>';
    const target = evaluateOutboundTcpTarget(input.policy, input.host, input.port);
    if (!target.allowed) throw new OutboundIdentityEndpointError(target.code, endpoint, target.reason);
    const addresses = await resolveOutboundTargetAddresses({
        policy: input.policy, hostname: target.hostname, endpoint, signal: input.signal,
        resolveAddresses: input.resolveAddresses, requiresLoopbackAddresses: false,
    });
    input.signal.throwIfAborted();
    const pinned = addresses[0];
    if (!pinned) throw new OutboundIdentityEndpointError('outbound_dns_unresolved', endpoint);
    try {
        return await new Promise<Socket>((resolve, reject) => {
            const socket = createConnection({ host: pinned, port: input.port, signal: input.signal });
            socket.once('connect', () => {
                if (!matchesPinnedPeer(socket.remoteAddress, pinned)) {
                    socket.destroy();
                    reject(new OutboundIdentityEndpointError('outbound_peer_mismatch', endpoint));
                    return;
                }
                resolve(socket);
            });
            socket.once('error', error => { socket.destroy(); reject(error); });
        });
    } catch (error) {
        if (input.signal.aborted) throw cancellationError(input.signal);
        if (error instanceof OutboundIdentityEndpointError) throw error;
        throw new OutboundIdentityEndpointError('outbound_transport_failed', endpoint);
    }
}

export function assertPublicMonitorAddresses(addresses: readonly string[], endpoint: string): void {
    const decision = evaluateOutboundAddresses(publicMonitorNetworkPolicy, addresses, { requiresLoopbackAddresses: false });
    if (!decision.allowed) throw new OutboundIdentityEndpointError(decision.code, endpoint, decision.reason);
}

/** Resolve under the public monitor policy and return the literal address to dial. */
export async function resolvePublicMonitorAddress(host: string, signal: AbortSignal): Promise<string> {
    const hostname = normalizeOutboundHostname(host);
    const endpoint = "<monitor host>";
    if (!hostname) throw new OutboundIdentityEndpointError("outbound_host_forbidden", endpoint);
    const [address] = await resolveOutboundTargetAddresses({
        hostname, endpoint, signal, requiresLoopbackAddresses: false, policy: publicMonitorNetworkPolicy,
    });
    if (!address) throw new OutboundIdentityEndpointError("outbound_dns_unresolved", endpoint);
    return address;
}

/** Whether the monitor policy refuses where a host points. A name without an answer is not refused: that is a failing check. */
export async function isMonitorHostRefused(host: string, signal: AbortSignal): Promise<boolean> {
    try {
        await resolvePublicMonitorAddress(host, signal);
        return false;
    } catch (error) {
        return error instanceof OutboundIdentityEndpointError && error.code === "outbound_address_forbidden";
    }
}

/** Read the peer's certificate on a public, hostname-verified TLS connection. */
export async function probeOutboundTls(url: URL, signal: AbortSignal) {
    const endpoint = redactEndpoint(url);
    const decision = evaluateOutboundUrl(publicMonitorNetworkPolicy, url);
    if (!decision.allowed) throw new OutboundIdentityEndpointError(decision.code, endpoint, decision.reason);
    if (url.protocol !== "https:") throw new OutboundIdentityEndpointError("outbound_scheme_forbidden", endpoint);
    const [address] = await resolveOutboundTargetAddresses({
        ...decision, policy: publicMonitorNetworkPolicy, endpoint, signal,
    });
    signal.throwIfAborted();
    return await new Promise<{ url: string; fingerprint256: string; notBefore: number; notAfter: number }>((resolve, reject) => {
        const socket = connectTls({
            host: address,
            port: Number(url.port || 443),
            servername: parseIpAddress(decision.hostname) ? undefined : decision.hostname,
            rejectUnauthorized: true,
        });
        const abort = () => { socket.destroy(); reject(cancellationError(signal)); };
        signal.addEventListener("abort", abort, { once: true });
        socket.once("close", () => signal.removeEventListener("abort", abort));
        socket.once("secureConnect", () => {
            const pinned = matchesPinnedPeer(socket.remoteAddress, address);
            const peer = socket.getPeerCertificate();
            socket.destroy();
            if (!pinned) {
                reject(new OutboundIdentityEndpointError("outbound_peer_mismatch", endpoint));
            } else {
                resolve({ url: url.href, fingerprint256: peer.fingerprint256,
                    notBefore: Date.parse(peer.valid_from), notAfter: Date.parse(peer.valid_to) });
            }
        });
        socket.once("error", error => {
            socket.destroy();
            reject(new OutboundIdentityEndpointError("outbound_transport_failed", endpoint, extractSafeErrorCode(error)));
        });
    });
}

function cancellationError(signal: AbortSignal): Error {
    return signal.reason instanceof Error
        ? signal.reason
        : new OutboundIdentityEndpointError("outbound_canceled", "<canceled>");
}

async function defaultResolveAddresses(hostname: string): Promise<readonly string[]> {
    const results = await lookup(hostname, { all: true, verbatim: true });
    return results.map((entry) => entry.address);
}

async function resolveHostnameOrThrow(
    resolveAddresses: ResolveAddresses,
    hostname: string,
    endpoint: string,
    signal: AbortSignal,
): Promise<readonly string[]> {
    try {
        return await settleBeforeAbort(resolveAddresses(hostname), signal);
    } catch (error) {
        if (signal.aborted) throw signal.reason ?? error;
        throw new OutboundIdentityEndpointError("outbound_dns_unresolved", endpoint, "hostname could not be resolved");
    }
}

export async function settleBeforeAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
    return await new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
        pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}

function safeParseUrl(raw: string): URL {
    try {
        return new URL(raw);
    } catch {
        throw new OutboundIdentityEndpointError("outbound_scheme_forbidden", "<unparseable>", "target is not a valid absolute URL");
    }
}

async function readBoundedBody(
    response: Awaited<ReturnType<typeof undiciFetch>> | Response,
    maxBytes: number | undefined,
    endpoint: string,
): Promise<Buffer<ArrayBuffer> | null> {
    if (!response.body) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (maxBytes !== undefined && total > maxBytes) {
            await reader.cancel();
            throw new OutboundIdentityEndpointError("outbound_response_too_large", endpoint, `response exceeded ${maxBytes} bytes`);
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

/** Safe transport diagnostics only: an uppercase system/TLS error code, never a message or payload. */
function extractSafeErrorCode(error: unknown): string | undefined {
    for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
        const record = current as { code?: unknown; cause?: unknown };
        if (typeof record.code === "string" && /^[A-Z][A-Z0-9_]*$/.test(record.code)) return record.code;
        current = record.cause;
    }
    return undefined;
}

function toOutboundError(
    error: unknown,
    endpoint: string,
    timeoutSignal: AbortSignal,
    callerSignal: AbortSignal | null | undefined,
): OutboundIdentityEndpointError {
    if (error instanceof OutboundIdentityEndpointError) return error;
    for (let current: unknown = error, depth = 0; current && depth < 4; depth += 1) {
        const cause = (current as { cause?: unknown }).cause;
        if (cause instanceof OutboundIdentityEndpointError) return cause;
        current = cause;
    }
    if (timeoutSignal.aborted && timeoutSignal.reason instanceof OutboundIdentityEndpointError) {
        return timeoutSignal.reason;
    }
    if (callerSignal?.aborted) {
        return new OutboundIdentityEndpointError("outbound_canceled", endpoint);
    }
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
        return new OutboundIdentityEndpointError("outbound_canceled", endpoint);
    }
    const safeCode = extractSafeErrorCode(error);
    if (safeCode === "UND_ERR_HEADERS_OVERFLOW") {
        return new OutboundIdentityEndpointError("outbound_response_too_large", endpoint, "response headers exceeded the configured limit");
    }
    return new OutboundIdentityEndpointError("outbound_transport_failed", endpoint, safeCode);
}
