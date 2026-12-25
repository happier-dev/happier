import { createConnection, isIPv4 } from 'node:net';

import { execFileWithDeadline } from '../process/execFileWithDeadline.js';
import { relayAccessProviderDescriptorsById, readBuiltinRelayAccessProviderId } from './catalog.js';
import { createRelayAccessDeadline } from './deadline.js';
import { getRelayAccessProvider } from './registry.js';
import type { AccessProviderRefV1 } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { RelayAccessDiagnosticV1, RelayAccessExecutionContext, RelayAccessProviderStatusOptions } from './types.js';

export type TemporaryRelayAccessOffer = Readonly<{
    provider: AccessProviderRefV1;
    title: string;
    audience: 'public' | 'tailnet';
    testOnly: boolean;
    tls: 'provider';
}>;

export type CloudflaredExecutableAvailability =
    | Readonly<{ ok: true; executablePath: string }>
    | Readonly<{ ok: false; errorCode: 'cloudflared_setup_required' | 'cloudflared_unsupported_platform' | 'cloudflared_install_conflict' }>;

export type TemporaryRelayAccessContext = Omit<RelayAccessExecutionContext, 'upstreamUrl' | 'route'> & Readonly<{
    resolveCloudflared?: () => Promise<CloudflaredExecutableAvailability>;
}>;

export type TemporaryRelayAccessUnavailable = Readonly<{
    kind: 'unavailable';
    reason: Extract<CloudflaredExecutableAvailability, { ok: false }>['errorCode']
        | RelayAccessDiagnosticV1['code']
        | 'provider_not_temporary' | 'invalid_origin' | 'origin_unreachable' | 'origin_stopped'
        | 'request_cancelled' | 'connector_start_failed' | 'tailscale_not_running'
        | 'tailscale_root_slot_conflict' | 'tailscale_serve_approval_required';
    diagnostic?: RelayAccessDiagnosticV1;
    approvalUrl?: string;
}>;

export type TemporaryRelayAccessRoute = TemporaryRelayAccessOffer & Readonly<{ url: string; originUrl: string }>;

export type TemporaryRelayAccessStopResult = Readonly<{
    kind: 'stopped';
    reason: 'stopped_by_request' | 'origin_stopped' | 'connector_exited';
    exitCode?: number;
}>;

export type TemporaryRelayAccessHandle = Readonly<{
    route: TemporaryRelayAccessRoute;
    settled: Promise<TemporaryRelayAccessStopResult>;
    stop(): Promise<TemporaryRelayAccessStopResult>;
}>;

export type TemporaryRelayAccessOpenResult = Readonly<{ kind: 'ready'; handle: TemporaryRelayAccessHandle }>
    | TemporaryRelayAccessUnavailable;

type ConnectorProgress = Readonly<{ kind: 'ready'; url: string }> | TemporaryRelayAccessUnavailable;
export type TemporaryRelayAccessConnector = Readonly<{
    command: string;
    args: readonly string[];
    env: NodeJS.ProcessEnv;
    stdout?: (line: string) => ConnectorProgress | undefined;
    stderr?: (line: string) => ConnectorProgress | undefined;
    /** Where to serve instead when the provider finds this place taken; null when none is left. */
    elsewhere?: () => Promise<TemporaryRelayAccessConnector | null>;
}>;

export type PrepareTemporaryRelayAccess = (params: Readonly<{
    ctx: TemporaryRelayAccessContext;
    origin: URL | null;
    address?: string;
}> & RelayAccessProviderStatusOptions) => Promise<Readonly<{ kind: 'available'; connector: TemporaryRelayAccessConnector | null }> | TemporaryRelayAccessUnavailable>;

type Options = Readonly<{ provider: AccessProviderRefV1; ctx: TemporaryRelayAccessContext }> & RelayAccessProviderStatusOptions;

export function getTemporaryRelayAccessOffer(provider: AccessProviderRefV1): TemporaryRelayAccessOffer | null {
    const id = readBuiltinRelayAccessProviderId(provider);
    if (!id) return null;
    const descriptor = relayAccessProviderDescriptorsById[id];
    return descriptor.temporary ? { provider: descriptor.provider, title: descriptor.title, ...descriptor.temporary, tls: 'provider' } : null;
}

/** An address on this machine the caller read itself: loopback or one of its containers, never a name. */
function parseOrigin(value: string): URL | null {
    try {
        const url = new URL(value);
        if (url.protocol === 'http:' && (isIPv4(url.hostname) || url.hostname === '[::1]')
            && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash && url.port !== '0') return url;
        // A Unix socket in a caller-private directory the caller removes when it stops serving:
        // unlike a loopback port, the path is never reused, so an orphaned connector reaches nothing.
        if (url.protocol === 'unix:' && process.platform !== 'win32' && !url.host && url.pathname.startsWith('/')
            && !url.search && !url.hash) return url;
    } catch {
        // Caller-owned service origin could not be parsed.
    }
    return null;
}

async function prepare(params: Options & Readonly<{ address?: string }>, origin: URL | null) {
    const offer = getTemporaryRelayAccessOffer(params.provider);
    const prepareTemporary = offer && getRelayAccessProvider(offer.provider).prepareTemporary;
    if (!offer || !prepareTemporary) return { kind: 'unavailable', reason: 'provider_not_temporary' } as const;
    const result = await prepareTemporary({ ...params, origin });
    return result.kind === 'available' ? { ...result, offer } as const : result;
}

/** A read-only demand. The service owner supplies the origin it can actually admit. */
export async function inspectTemporaryRelayAccess(params: Options & Readonly<{ originUrl?: string | null }>)
    : Promise<Readonly<{ kind: 'available'; offer: TemporaryRelayAccessOffer }> | TemporaryRelayAccessUnavailable> {
    const origin = params.originUrl == null ? null : parseOrigin(params.originUrl);
    if (params.originUrl != null && !origin) return { kind: 'unavailable', reason: 'invalid_origin' };
    const result = await prepare(params, origin);
    return result.kind === 'available' ? { kind: 'available', offer: result.offer } : result;
}

function proveReachable(origin: URL, signal: AbortSignal): Promise<boolean> {
    return new Promise(resolve => {
        const socket = origin.protocol === 'unix:'
            ? createConnection({ path: decodeURIComponent(origin.pathname), signal })
            : createConnection({ host: origin.hostname === '[::1]' ? '::1' : origin.hostname,
                port: Number(origin.port || 80), signal });
        socket.once('error', () => resolve(false));
        socket.once('connect', () => { socket.destroy(); resolve(true); });
    });
}

/** Only readiness events are read. Output is discarded once the route settles startup. */
function readLines(read: (line: string) => void, active: () => boolean) {
    let pending = '';
    return (chunk: string) => {
        if (!active()) return;
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
            if (!active()) break;
            read(line.trimEnd());
        }
    };
}

function launch(connector: TemporaryRelayAccessConnector, offer: TemporaryRelayAccessOffer, origin: URL, lifetime: AbortSignal, startup: AbortSignal,
    refused: () => TemporaryRelayAccessUnavailable): Promise<TemporaryRelayAccessOpenResult> {
    const processController = new AbortController();
    let stopReason: TemporaryRelayAccessStopResult['reason'] = 'connector_exited';
    let ready = false;
    let starting = true;
    const stop = (reason: TemporaryRelayAccessStopResult['reason']) => {
        if (processController.signal.aborted) return;
        stopReason = reason;
        processController.abort();
    };
    const originEnded = () => stop('origin_stopped');
    const startupEnded = () => stop('stopped_by_request');
    lifetime.addEventListener('abort', originEnded, { once: true });
    startup.addEventListener('abort', startupEnded, { once: true });

    let completeStartup!: (result: ConnectorProgress) => void;
    const first = new Promise<ConnectorProgress>(resolve => { completeStartup = resolve; });
    const readProgress = (parser: TemporaryRelayAccessConnector['stdout']) => parser && readLines(line => {
        const progress = parser(line);
        if (!progress) return;
        starting = false;
        if (progress.kind === 'ready') {
            ready = true;
            startup.removeEventListener('abort', startupEnded);
        } else {
            stop('stopped_by_request');
        }
        completeStartup(progress);
    }, () => starting && !processController.signal.aborted);

    const settled = execFileWithDeadline(connector.command, connector.args, {
        env: connector.env,
        signal: processController.signal,
        onStdoutChunk: readProgress(connector.stdout),
        onStderrChunk: readProgress(connector.stderr),
    }).then(() => undefined, (error: NodeJS.ErrnoException) => typeof error?.code === 'number' ? error.code : undefined)
        .then((exitCode): TemporaryRelayAccessStopResult => {
            starting = false;
            lifetime.removeEventListener('abort', originEnded);
            startup.removeEventListener('abort', startupEnded);
            if (!ready) completeStartup(startup.aborted ? refused() : { kind: 'unavailable', reason: 'connector_start_failed' });
            return { kind: 'stopped', reason: stopReason, ...(exitCode === undefined ? {} : { exitCode }) };
        });

    return first.then(async result => {
        if (result.kind === 'unavailable') {
            await settled;
            return result;
        }
        return { kind: 'ready', handle: {
            route: { ...offer, url: result.url, originUrl: origin.toString() },
            settled,
            stop: () => { stop('stopped_by_request'); return settled; },
        } };
    });
}

/** Start the explicitly selected provider for the caller's already admitted local origin. `address` is one the person
 * already has: a provider that can serves it again there and nowhere else, also while its app is still starting. */
export async function openTemporaryRelayAccess(params: Options & Readonly<{ origin: Readonly<{ url: string; signal: AbortSignal }>; address?: string }>)
    : Promise<TemporaryRelayAccessOpenResult> {
    const origin = parseOrigin(params.origin.url);
    if (!origin) return { kind: 'unavailable', reason: 'invalid_origin' };
    const deadline = params.deadline ?? (params.timeoutMs === undefined ? undefined : createRelayAccessDeadline({ timeoutMs: params.timeoutMs }));
    const remaining = deadline ? deadline.deadlineAt - deadline.now() : undefined;
    if (remaining !== undefined && remaining <= 0) return { kind: 'unavailable', reason: 'provider_command_timeout' };
    const timing = new AbortController();
    const timer = remaining === undefined ? undefined : setTimeout(() => timing.abort(), remaining);
    timer?.unref();
    const startup = AbortSignal.any([params.origin.signal, timing.signal, ...(params.signal ? [params.signal] : []),
        ...(deadline?.signal ? [deadline.signal] : [])]);
    const refused = (): TemporaryRelayAccessUnavailable => ({
        kind: 'unavailable',
        reason: params.origin.signal.aborted ? 'origin_stopped' : timing.signal.aborted ? 'provider_command_timeout' : 'request_cancelled',
    });
    try {
        if (startup.aborted) return refused();
        const reachable = params.address !== undefined || await proveReachable(origin, startup);
        if (startup.aborted) return refused();
        if (!reachable) return { kind: 'unavailable', reason: 'origin_unreachable' };
        const selection = await prepare({ ...params, deadline, signal: startup }, origin);
        if (startup.aborted) return refused();
        if (selection.kind === 'unavailable') return selection;
        if (!selection.connector) return { kind: 'unavailable', reason: 'connector_start_failed' };
        for (let connector = selection.connector; ;) {
            const result = await launch(connector, selection.offer, origin, params.origin.signal, startup, refused);
            if (result.kind === 'ready' || result.reason !== 'tailscale_root_slot_conflict') return result;
            const next = await connector.elsewhere?.();
            if (startup.aborted) return refused();
            if (!next) return result;
            connector = next;
        }
    } finally {
        clearTimeout(timer);
    }
}
