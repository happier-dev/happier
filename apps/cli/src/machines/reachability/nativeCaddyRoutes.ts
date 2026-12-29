import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { HealthCheckResultV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { nativeCaddyDnsResult, readNativeCaddyDnsReadiness, readNativeCaddyDnsChallenge } from './nativeCaddyDnsReadiness';
import tweetnacl from 'tweetnacl';
import { isNativeCaddySeedRoute, type NativeCaddyAdminExchange, type NativeCaddyObservationResult } from '@happier-dev/cli-common/machineSetup';
export { createNativeCaddyAdminExchange, type NativeCaddyAdminExchange } from '@happier-dev/cli-common/machineSetup';
import { nativeCaddyRemovalSigningBytes as removalBytes, nativeCaddyDomainRouteIdsV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { NativeCaddyRoutePlacement, NativeCaddyRemoval, DeploymentDomainNetworkExposureV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { DeploymentDomainCaddyFailureV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { isLoopbackHostname, normalizeHostnameForLoopbackCheck } from '@happier-dev/protocol/server/urls/loopbackHostname';
export type { NativeCaddyRoutePlacement, NativeCaddyRemoval } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { CaddyDomainMaterializationError, caddyPublicHttpServerId, materializeCaddyDomainRouteV1, materializeCaddyDomainRemovalV1, materializeCaddyDomainReplicaSetV1, materializeCaddyLocalReplicaProxy,
    type CaddyDomainRouteInput, type CaddyDomainRouteMaterial, type CaddyDomainRouteRemovalInput } from '@/deployments/targets/ownServer/caddyRouteMaterialization';

type NativeCaddyFailureDiagnostics = Readonly<{
    details?: { requiredFact: 'caddyAdminConfig'; failure: DeploymentDomainCaddyFailureV1; remedy: string };
    failureCause?: ActionFailureCauseV1;
}>;
export type NativeCaddyRouteResult = Readonly<{ kind: 'active'; networkExposure?: NativeCaddyExposureResult }> | Readonly<{ kind: 'absent' }>
    | Readonly<{ kind: 'conflict' | 'unknown' | 'unavailable' | 'cancelled'; reason: string }> & NativeCaddyFailureDiagnostics;
/** Credential-free installed facts. Listener role does not assert Internet reachability. */
export type NativeCaddyExposureResult = DeploymentDomainNetworkExposureV1 & NativeCaddyFailureDiagnostics;
const unavailableExposure = (reason: string, diagnostics: NativeCaddyFailureDiagnostics = {}): Extract<NativeCaddyExposureResult, { kind: 'unavailable' }> =>
    ({ ...projectDeploymentFailureRecoveryV1({ kind: 'unavailable' as const, reason, requiredFact: 'networkExposure' as const }), ...diagnostics });
type RouteRequest = Readonly<{ placement: NativeCaddyRoutePlacement; route: CaddyDomainRouteRemovalInput; signal?: AbortSignal }>;
type ActivationRequest = Omit<RouteRequest, 'route'> & Readonly<{ route: CaddyDomainRouteInput; captureExposure?: NativeCaddyObservationResult }>;
type InstalledListeners = Pick<Extract<NativeCaddyExposureResult, { kind: 'ready' }>, 'kind' | 'listener' | 'listeners'>
    | Extract<NativeCaddyExposureResult, { kind: 'unavailable' }>;
function installedListeners(request: RouteRequest, caddy: NativeCaddyObservationResult): InstalledListeners {
    if (caddy.status !== 'ready') return unavailableExposure(
        caddy.status === 'unavailable' ? caddy.reason : 'required_fact_unavailable');
    const server = caddy.servers.find(server => server.serverId === request.placement.nativeServer);
    if (!server) return unavailableExposure('required_fact_unavailable');
    const privateAddresses = new Set(caddy.privateOrigins?.flatMap(origin => origin.network.addresses)
        .map(normalizeHostnameForLoopbackCheck));
    const audience = (address: string): Extract<NativeCaddyExposureResult, { kind: 'ready' }>['listeners'][number]['endpoints'][number]['audience'] => {
        if (isLoopbackHostname(address)) return 'loopback';
        const normalized = normalizeHostnameForLoopbackCheck(address);
        if (normalized === '0.0.0.0' || normalized === '::') return 'wildcard';
        return privateAddresses.has(normalized) ? 'privateNetwork' : 'other';
    };
    const httpServerId = request.route.listener === 'public' ? caddyPublicHttpServerId(server.serverId) : undefined;
    return { kind: 'ready', listener: request.route.listener,
        listeners: caddy.servers.filter(item => item.serverId === server.serverId || item.serverId === httpServerId)
            .map(item => ({ tls: item.tls, automaticHttpsDisabled: item.automaticHttpsDisabled,
                endpoints: item.endpoints.map(endpoint => ({ audience: audience(endpoint.hostAddress),
                    hostPort: endpoint.hostPort, containerPort: endpoint.containerPort, protocol: 'tcp' as const })) })) };
}
function materialExposure(installed: InstalledListeners, material: CaddyDomainRouteMaterial): NativeCaddyExposureResult {
    return installed.kind === 'ready' ? { ...installed,
        localOrigin: material.replicaProxy !== undefined, fallback: material.fallbackRoute !== undefined } : installed;
}
export type NativeCaddyStartFirstLeg = Readonly<{
    placement: NativeCaddyRoutePlacement;
    route: Omit<CaddyDomainRouteInput, 'upstreams'>;
    observedReplicaNames: readonly [string, ...string[]];
}>;
type JsonRecord = Record<string, unknown>;
type ConfigRoot = Readonly<{ value: JsonRecord; etag: string; path: string }>;
type RootName = 'server' | 'http' | 'tls';
type Snapshot = Record<RootName, ConfigRoot | undefined>;
type Resource = Readonly<{ root: RootName; path: readonly string[]; id: string; desired?: unknown; expected?: unknown }>;
const object = (value: unknown): value is JsonRecord => value !== null && typeof value === 'object' && !Array.isArray(value);
function at(value: unknown, path: readonly (string | number)[]): unknown {
    for (const segment of path) value = typeof segment === 'number' ? Array.isArray(value) ? value[segment] : undefined
        : object(value) ? value[segment] : undefined;
    return value;
}
const id = (value: unknown) => object(value) && typeof value['@id'] === 'string' ? value['@id'] : undefined;
const serverPath = (placement: Pick<NativeCaddyRoutePlacement, 'nativeServer'>) => `/config/apps/http/servers/${encodeURIComponent(placement.nativeServer)}`;
function collection(snapshot: Snapshot, resource: Resource): unknown[] {
    let value: unknown = snapshot[resource.root]?.value;
    for (const segment of resource.path) value = object(value) ? value[segment] : undefined;
    if (!Array.isArray(value)) throw new Error('native_route_unavailable');
    return value;
}
function resources(request: RouteRequest, material: CaddyDomainRouteMaterial, expected?: CaddyDomainRouteMaterial): Resource[] {
    const ids = nativeCaddyDomainRouteIdsV1(request.route.domainId, request.route.listener);
    return [
        ...(material.tls ? [
            { root: 'tls' as const, path: ['certificates', 'load_pem'], id: ids.certificateId, desired: material.tls.certificate, expected: expected?.tls?.certificate },
            { root: 'tls' as const, path: ['automation', 'policies'], id: ids.automationPolicyId, desired: material.tls.automationPolicy, expected: expected?.tls?.automationPolicy },
            { root: 'server' as const, path: ['tls_connection_policies'], id: ids.tlsPolicyId, desired: material.tls.connectionPolicy, expected: expected?.tls?.connectionPolicy },
        ] : []),
        { root: 'server', path: ['errors', 'routes'], id: ids.fallbackId, desired: material.fallbackRoute, expected: expected?.fallbackRoute },
        { root: 'server', path: ['routes'], id: ids.routeId, desired: material.route, expected: expected?.route },
        ...(material.tls ? [{ root: 'http' as const, path: ['routes'], id: ids.redirectId, desired: material.tls.redirectRoute, expected: expected?.tls?.redirectRoute }] : []),
    ];
}
function matchesMaterial(current: unknown, resource: Resource, request: RouteRequest): boolean {
    if (isDeepStrictEqual(current, resource.desired)) return true;
    if (resource.root === 'server' && resource.path.length === 1 && resource.path[0] === 'routes'
        && request.route.basicAuth?.some(account => !account.bcryptHash)) {
        const comparable: unknown = structuredClone(current);
        // Only the codec's exact authentication account slots are opaque on
        // observe/remove. Every other byte, username and account count compares.
        const accounts = at(comparable, ['handle', 0, 'routes', 0, 'handle', 0, 'providers', 'http_basic', 'accounts']);
        if (!Array.isArray(accounts) || accounts.length !== request.route.basicAuth.length) return false;
        for (const [index, expected] of request.route.basicAuth.entries()) {
            const account: unknown = accounts[index];
            if (!object(account) || account.username !== expected.username || typeof account.password !== 'string') return false;
            if (!expected.bcryptHash) account.password = undefined;
        }
        return isDeepStrictEqual(comparable, resource.desired);
    }
    // Removing or observing an admitted custom certificate does not acquire a
    // withdrawn Saved Secret again. The protected native owner tag is custody.
    return request.route.publicTls?.kind === 'custom' && resource.root === 'tls' && resource.path[0] === 'certificates'
        && resource.desired === undefined && object(current) && id(current) === resource.id
        && isDeepStrictEqual(current.tags, [resource.id]) && typeof current.certificate === 'string' && typeof current.key === 'string';
}

class NativeRouteRefusal extends Error {
    constructor(readonly kind: 'conflict' | 'unavailable', readonly reason: string,
        readonly diagnostics: NativeCaddyFailureDiagnostics = {}) { super(reason); }
}

function hostMatches(pattern: string, hostname: string): boolean {
    const left = pattern.toLowerCase().split('.'), right = hostname.toLowerCase().split('.');
    return left.length === right.length && left.every((label, index) => label === '*' || label === right[index]);
}
function exactRegexPath(value: unknown): string | undefined {
    if (!object(value) || typeof value.pattern !== 'string' || !value.pattern.startsWith('^') || !value.pattern.endsWith('$')) return;
    let literal = '';
    const expression = value.pattern.slice(1, -1);
    for (let i = 0; i < expression.length; i++) {
        const character = expression[i]!;
        if (character === '\\') {
            const escaped = expression[++i];
            if (!escaped || !'.*+?^${}()|[]\\'.includes(escaped)) return;
            literal += escaped;
        } else {
            if ('.*+?^${}()|[]'.includes(character)) return;
            literal += character;
        }
    }
    return literal;
}
function matcherPaths(matcher: { path?: unknown; path_regexp?: unknown }): readonly string[] | undefined {
    if (Array.isArray(matcher.path) && matcher.path.every((path): path is string => typeof path === 'string')) return matcher.path;
    const exact = exactRegexPath(matcher.path_regexp);
    return exact === undefined ? undefined : [exact];
}
function pathsOverlap(left: string, right: string): boolean {
    if (left.toLowerCase() === right.toLowerCase()) return true;
    const prefix = (path: string) => path.endsWith('*') && !path.slice(0, -1).includes('*') ? path.slice(0, -1).toLowerCase() : undefined;
    const a = prefix(left), b = prefix(right);
    if (left.includes('*') && a === undefined || right.includes('*') && b === undefined) return true;
    return a !== undefined && right.toLowerCase().startsWith(a) || b !== undefined && left.toLowerCase().startsWith(b);
}
/** Native hostname ownership is decided here, once, before exact config effects. */
function foreignHostRoute(value: unknown, material: Pick<CaddyDomainRouteMaterial, 'route'>, hostname: string): boolean {
    if (!object(value) || id(value) === material.route['@id']) return false;
    // The seed's terminal 404 cannot serve a removed host as another app.
    if (!Array.isArray(value.match) || value.match.length === 0) return !isNativeCaddySeedRoute(value);
    return value.match.some(matcher => {
        if (!object(matcher)) return true;
        if (Array.isArray(matcher.host) && !matcher.host.some(host => typeof host !== 'string'
            || hostMatches(host, hostname) || hostMatches(hostname, host))) return false;
        const paths = matcherPaths(matcher);
        return paths === undefined || material.route.match?.some(own => {
            const ownPaths = matcherPaths(own);
            return ownPaths === undefined || ownPaths.some(left => paths.some(right => pathsOverlap(left, right)));
        }) === true;
    });
}

/** One finite native admission. DNS, TLS observation, app health and Home authorization retain their owners. */
function nativeCaddyConfigAccess(exchange: NativeCaddyAdminExchange) {
    const adminRefusal = (status: number, method: string, path: string) => {
        const writing = method !== 'GET';
        const phase = `deployment.domain.caddy.admin.${writing ? 'write' : 'read'}`;
        const errorCode = `HTTP_${status}`;
        // Caddy response bodies may contain rendered credentials/configuration.
        // Retain only the operation and status, never response text or values.
        logger.warnLocalFile('[Deployment] Caddy admin request refused', { phase, method, path, httpStatus: status });
        return new NativeRouteRefusal('unavailable', writing ? 'native_effect_failed' : 'native_route_unavailable', {
            details: { requiredFact: 'caddyAdminConfig', failure: { kind: writing ? 'native_effect_failed' : 'native_observation_unavailable',
                reason: writing ? 'native_effect_failed' : 'required_fact_unavailable', requiredFact: 'caddyAdminConfig', errorCode },
                remedy: writing
                    ? 'Caddy refused the address configuration. Inspect its admin error in the Machine logs, correct the configuration, then retry the address change.'
                    : 'Caddy could not return its address configuration. Restore its admin API on the Machine, then verify the address again.' },
            failureCause: { phase, errorClass: 'Error', errorCode, httpStatus: status },
        });
    };
    const readRoot = async (request: Pick<RouteRequest, 'signal'>, path: string): Promise<ConfigRoot> => {
        const response = await exchange({ method: 'GET', path, signal: request.signal });
        if (response.status !== 200) throw adminRefusal(response.status, 'GET', path);
        if (!object(response.value) || !response.etag) {
            throw new Error('native_route_unavailable');
        }
        return { value: response.value, etag: response.etag, path };
    };
    const write = async (request: Pick<RouteRequest, 'signal'>, snapshot: ConfigRoot, method: 'PUT' | 'PATCH' | 'DELETE', path: string, value?: unknown) => {
        request.signal?.throwIfAborted();
        const response = await exchange({ method, path, value, etag: snapshot.etag, signal: request.signal });
        if (response.status === 412) throw new NativeRouteRefusal('conflict', 'route_conflict');
        if (response.status < 200 || response.status >= 300) throw adminRefusal(response.status, method, path);
    };
    return { adminRefusal, readRoot, write };
}

/** A local project can renew its installed replica proxies using its exact
 * native names. The installed Domain, including authentication and TLS, stays
 * under the ordinary route owner. */
export async function renewNativeCaddyLocalCopies(input: Readonly<{
    exchange: NativeCaddyAdminExchange;
    servers: readonly string[];
    knownNames: ReadonlySet<string>;
    servingNames: readonly string[];
    signal?: AbortSignal;
}>): Promise<void> {
    const { readRoot, write, adminRefusal } = nativeCaddyConfigAccess(input.exchange);
    const changed: { previous: ConfigRoot; candidate: Record<string, unknown> }[] = [];
    try {
        for (const server of input.servers) {
            const path = `/config/apps/http/servers/${encodeURIComponent(server)}/routes`;
            const response = await input.exchange({ method: 'GET', path, signal: input.signal });
            if (response.status === 404) continue;
            if (response.status !== 200) throw adminRefusal(response.status, 'GET', path);
            if (!Array.isArray(response.value)) continue;
            for (const entry of response.value) {
                if (!object(entry)) continue;
                const routeId = id(entry);
                const match = routeId?.match(/^happier-route-(.+)-(privateOrigin|public)$/u);
                if (!match) continue;
                const ids = nativeCaddyDomainRouteIdsV1(match[1]!, match[2] === 'public' ? 'public' : 'privateOrigin');
                // The Domain codec marks a local proxy separately from a
                // redirect or forwarded private origin.
                const handles = at(entry, ['handle', 0, 'routes']);
                const installed = Array.isArray(handles) ? at(handles.at(-1), ['handle']) : undefined;
                if (!Array.isArray(installed) || !installed.some(handler => object(handler)
                    && handler.handler === 'vars' && handler.happierLocalProxy === ids.proxyId)) continue;
                const proxyPath = `/id/${encodeURIComponent(ids.proxyId)}`;
                const previous = await readRoot(input, proxyPath);
                if (id(previous.value) !== ids.proxyId) throw new NativeRouteRefusal('conflict', 'route_conflict');
                const candidate = materializeCaddyLocalReplicaProxy(previous.value, input.knownNames, input.servingNames);
                if (!candidate || isDeepStrictEqual(candidate, previous.value)) continue;
                await write(input, previous, 'PATCH', proxyPath, candidate);
                changed.push({ previous, candidate });
                if (!isDeepStrictEqual((await readRoot(input, proxyPath)).value, candidate)) {
                    throw new NativeRouteRefusal('conflict', 'route_conflict');
                }
            }
        }
    } catch (error) {
        for (const { previous, candidate } of changed.reverse()) {
            try {
                const current = await readRoot({}, previous.path);
                if (isDeepStrictEqual(current.value, candidate)) await write({}, current, 'PATCH', current.path, previous.value);
            } catch (cleanup) {
                logger.warnLocalFile('[Deployment] Caddy copy renewal cleanup failed',
                    readUnexpectedActionErrorDiagnosticV1(cleanup));
            }
        }
        throw error;
    }
}

export function createNativeCaddyRoutes(host: Readonly<{
    machineId: string; installationId: string; privateKey: Uint8Array; exchange: NativeCaddyAdminExchange;
}>) {
    const { adminRefusal, readRoot, write } = nativeCaddyConfigAccess(host.exchange);
    const read = async (request: RouteRequest): Promise<Snapshot> => {
        const [server, http, tls] = await Promise.all([
            readRoot(request, serverPath(request.placement)),
            request.route.listener === 'public' ? readRoot(request, serverPath({ ...request.placement,
                nativeServer: caddyPublicHttpServerId(request.placement.nativeServer) })) : undefined,
            request.route.listener === 'public' ? readRoot(request, '/config/apps/tls') : undefined,
        ]);
        return { server, http, tls };
    };
    const admitted = (request: RouteRequest): NativeCaddyRouteResult | undefined => {
        if (request.signal?.aborted) return { kind: 'cancelled', reason: 'cancelled' };
        if (request.placement.machineId !== host.machineId || request.placement.installationId !== host.installationId
            || request.route.domainId !== request.placement.domainId) return { kind: 'conflict', reason: 'target_mismatch' };
        return undefined;
    };
    const inspect = (snapshot: Snapshot, material: CaddyDomainRouteMaterial, request: RouteRequest): NativeCaddyRouteResult => {
        const changes = resources(request, material);
        if (changes.every(change => !collection(snapshot, change).some(value => id(value) === change.id))) return { kind: 'absent' };
        return changes.every(change => matchesMaterial(collection(snapshot, change).find(value => id(value) === change.id), change, request))
            ? { kind: 'active' } : { kind: 'conflict', reason: 'route_conflict' };
    };
    const ownedMaterial = (snapshot: Snapshot, request: RouteRequest) => {
        const ids = nativeCaddyDomainRouteIdsV1(request.route.domainId, request.route.listener);
        return materializeCaddyDomainRemovalV1(request.route, {
            route: collection(snapshot, { root: 'server', path: ['routes'], id: ids.routeId }).find(value => id(value) === ids.routeId),
            fallbackRoute: collection(snapshot, { root: 'server', path: ['errors', 'routes'], id: ids.fallbackId }).find(value => id(value) === ids.fallbackId),
        });
    };
    const hasRoutingInput = (route: CaddyDomainRouteRemovalInput | CaddyDomainRouteInput): route is CaddyDomainRouteInput =>
        'upstreams' in route && 'privateSourceRanges' in route;
    const readObservation = async (request: RouteRequest | ActivationRequest): Promise<Readonly<{
        result: NativeCaddyRouteResult; material?: CaddyDomainRouteMaterial;
    }>> => {
        const refusal = admitted(request); if (refusal) return { result: refusal };
        try {
            const snapshot = await read(request);
            const material = hasRoutingInput(request.route) ? materializeCaddyDomainRouteV1(request.route) : ownedMaterial(snapshot, request);
            return material ? { result: inspect(snapshot, material, request), material }
                : { result: { kind: 'conflict', reason: 'route_conflict' } };
        }
        catch (error) { return { result: failure(error, request.signal, false) }; }
    };
    const observe = async (request: RouteRequest | ActivationRequest): Promise<NativeCaddyRouteResult> =>
        (await readObservation(request)).result;
    const readExposure = async (request: RouteRequest & Readonly<{ caddy: NativeCaddyObservationResult }>): Promise<NativeCaddyExposureResult> => {
        const installed = installedListeners(request, request.caddy);
        if (installed.kind !== 'ready') return installed;
        const { result, material } = await readObservation(request);
        if (result.kind !== 'active' || !material) return unavailableExposure(
            result.kind === 'absent' ? 'route_absent' : 'reason' in result ? result.reason : 'required_fact_unavailable',
            'reason' in result ? { details: result.details, failureCause: result.failureCause } : {});
        return materialExposure(installed, material);
    };
    const failure = (error: unknown, signal: AbortSignal | undefined, issued: boolean): NativeCaddyRouteResult => {
        if (error instanceof CaddyDomainMaterializationError) return { kind: issued ? 'unknown' : 'unavailable', reason: error.code };
        if (error instanceof NativeRouteRefusal) return { kind: issued ? 'unknown' : error.kind, reason: error.reason, ...error.diagnostics };
        return { kind: !issued && signal?.aborted ? 'cancelled' : 'unknown', reason: 'native_route_unavailable' };
    };
    const dnsFailure = (error: unknown, signal: AbortSignal | undefined, phase: string): NativeCaddyRouteResult => {
        const result = failure(error, signal, false);
        if (!('reason' in result) || result.kind === 'cancelled' || error instanceof NativeRouteRefusal) return result;
        const native = error instanceof Error && error.cause instanceof Error ? error.cause : error;
        const { errorClass, errorCode, httpStatus } = readUnexpectedActionErrorDiagnosticV1(native);
        return { ...result, failureCause: { phase, errorClass, errorCode, httpStatus } };
    };
    /** A finite hostname proof through the existing public HTTP listener. It
     * creates no persistent state and removes only this invocation's exact route. */
    const checkDnsReadiness = async (request: Readonly<{ hostname: string; nativeServer: string;
        listener: 'public' | 'privateOrigin'; signal?: AbortSignal; expectedIpv4?: string | null }>) => {
        if (request.signal?.aborted) return { kind: 'cancelled', reason: 'cancelled' };
        const signal = request.signal ?? new AbortController().signal;
        const context = { observer: { machineId: host.machineId, installationId: host.installationId },
            vantage: 'sameMachine' as const, signal, startedAt: Date.now() };
        try { return await readNativeCaddyDnsReadiness(request.hostname, context, async () => {
            if (request.listener !== 'public') return nativeCaddyDnsResult(context, 'unknown', 'dns_private_listener_unavailable');
            const challenge = { id: `happier_dns_${randomUUID()}`, path: `/.well-known/happier-dns/${randomUUID()}`,
                token: randomBytes(32).toString('hex') };
            const challengeRoute = { '@id': challenge.id,
                match: [{ host: [request.hostname], path: [challenge.path] }],
                handle: [{ handler: 'static_response', status_code: 200, body: challenge.token,
                    headers: { 'Cache-Control': ['no-store'] } }], terminal: true };
            const path = serverPath({ nativeServer: caddyPublicHttpServerId(request.nativeServer) });
            let issued = false;
            let result: HealthCheckResultV1 | NativeCaddyRouteResult;
            try {
                const root = await readRoot(request, path);
                if (!Array.isArray(root.value.routes)) throw new Error('native_route_unavailable');
                try { await write(request, root, 'PUT', `${path}/routes/0`, challengeRoute); issued = true; }
                catch (error) { issued = !(error instanceof NativeRouteRefusal); throw error; }
                result = await readNativeCaddyDnsChallenge(request.hostname, challenge, context);
            } catch (error) { result = dnsFailure(error, signal, 'deployment.domain.dns.install'); }
            finally {
                if (issued) {
                    // Caller cancellation ends the probe, never its exact cleanup.
                    const cleanup = { ...request, signal: undefined };
                    try {
                        const root = await readRoot(cleanup, path);
                        if (!Array.isArray(root.value.routes)) throw new Error('native_route_unavailable');
                        const installed = root.value.routes.find(item => id(item) === challenge.id);
                        if (installed !== undefined) {
                            if (!isDeepStrictEqual(installed, challengeRoute)) throw new NativeRouteRefusal('conflict', 'route_conflict');
                            await write(cleanup, root, 'DELETE', `/id/${encodeURIComponent(challenge.id)}`);
                        }
                    } catch (error) { result = dnsFailure(error, undefined, 'deployment.domain.dns.cleanup'); }
                }
            }
            return result;
        }, request.expectedIpv4); } catch (error) { return dnsFailure(error, signal, 'deployment.domain.dns.resolve'); }
    };
    const activate = async (request: ActivationRequest & Readonly<{ expected?: CaddyDomainRouteMaterial }>): Promise<NativeCaddyRouteResult> => {
        const refusal = admitted(request); if (refusal) return refusal;
        let issued = false;
        try {
            const material = materializeCaddyDomainRouteV1(request.route);
            if (request.route.basicAuth?.some(account => !account.bcryptHash)) {
                return { kind: 'unavailable', reason: 'credential_unavailable' };
            }
            if (request.route.listener === 'public' && request.route.publicTls?.kind === 'custom' && !material.tls?.certificate) {
                return { kind: 'unavailable', reason: 'credential_unavailable' };
            }
            const snapshot = await read(request);
            const appRoutes = collection(snapshot, { root: 'server', path: ['routes'], id: '' });
            if (appRoutes.some(value => foreignHostRoute(value, material, request.route.domain.hostname))
                || material.tls && collection(snapshot, { root: 'http', path: ['routes'], id: '' }).some(value =>
                    foreignHostRoute(value, { route: material.tls!.redirectRoute }, request.route.domain.hostname))) {
                return { kind: 'conflict', reason: 'route_conflict' };
            }
            const changes = resources(request, material, request.expected);
            // Check the complete admitted old/new native material before the first effect.
            for (const change of changes) {
                const current = collection(snapshot, change).find(value => id(value) === change.id);
                if (current !== undefined && !matchesMaterial(current, change, request) && !isDeepStrictEqual(current, change.expected)) {
                    return { kind: 'conflict', reason: 'route_conflict' };
                }
            }
            for (const change of [...changes.filter(change => change.desired !== undefined), ...changes.filter(change => change.desired === undefined)]) {
                const current = collection(snapshot, change).find(value => id(value) === change.id);
                if (isDeepStrictEqual(current, change.desired)) continue;
                const root = snapshot[change.root]!;
                const collectionPath = `${root.path}/${change.path.join('/')}`;
                const method = change.desired === undefined ? 'DELETE' : current === undefined ? 'PUT' : 'PATCH';
                const path = current === undefined ? `${collectionPath}/0` : `/id/${encodeURIComponent(change.id)}`;
                try { await write(request, root, method, path, change.desired); }
                catch (error) {
                    // A native refusal means this call did not mutate; a lost reply may have.
                    if (!(error instanceof NativeRouteRefusal)) issued = true;
                    throw error;
                }
                issued = true;
                // The next shared-object mutation needs Caddy's new ETag. This is
                // native config concurrency, never a repeat Home/permission check.
                snapshot[change.root] = await readRoot(request, root.path);
            }
            const result = inspect(snapshot, material, request);
            return result.kind === 'active' && request.captureExposure
                ? { ...result, networkExposure: materialExposure(installedListeners(request, request.captureExposure), material) } : result;
        } catch (error) { return failure(error, request.signal, issued); }
    };
    const remove = async (request: RouteRequest): Promise<NativeCaddyRouteResult | NativeCaddyRemoval> => {
        const refusal = admitted(request); if (refusal) return refusal;
        let issued = false;
        try {
            const snapshot = await read(request);
            const material = ownedMaterial(snapshot, request);
            if (!material) return { kind: 'conflict', reason: 'route_conflict' };
            const removals = resources(request, material).reverse();
            for (const removal of removals) {
                const current = collection(snapshot, removal).find(value => id(value) === removal.id);
                if (current !== undefined && !matchesMaterial(current, removal, request)) return { kind: 'conflict', reason: 'route_conflict' };
            }
            for (const removal of removals) {
                if (!collection(snapshot, removal).some(value => id(value) === removal.id)) continue;
                const root = snapshot[removal.root]!;
                try { await write(request, root, 'DELETE', `/id/${encodeURIComponent(removal.id)}`); }
                catch (error) { if (!(error instanceof NativeRouteRefusal)) issued = true; throw error; }
                issued = true;
                snapshot[removal.root] = await readRoot(request, root.path);
            }
            // Native absence, including an earlier unknown deletion, settles this
            // same admitted request. There is no blind replay or cleanup ledger.
            if (inspect(snapshot, material, request).kind !== 'absent') return { kind: 'unknown', reason: 'removal_unproved' };
            const routeIds = material.removalIds;
            return { kind: 'removed', placement: request.placement, routeIds,
                proof: { version: 1, algorithm: 'ed25519', signature: Buffer.from(tweetnacl.sign.detached(
                    removalBytes(request.placement, routeIds), host.privateKey)).toString('base64url') } };
        } catch (error) { return failure(error, request.signal, issued); }
    };
    const readStartFirstLeg = async (request: RouteRequest): Promise<
        { kind: 'ready'; leg: NativeCaddyStartFirstLeg } | { kind: 'unchanged' } | NativeCaddyRouteResult> => {
        const refusal = admitted(request); if (refusal) return refusal;
        try {
            const snapshot = await read(request);
            const material = ownedMaterial(snapshot, request);
            if (!material) return { kind: 'conflict', reason: 'route_conflict' };
            const result = inspect(snapshot, material, request);
            if (result.kind !== 'active') return result;
            return material.replicaProxy && material.observedReplicaNames
                ? { kind: 'ready', leg: { placement: request.placement, route: material.observedRoute,
                    observedReplicaNames: material.observedReplicaNames } }
                : { kind: 'unchanged' };
        } catch (error) { return failure(error, request.signal, false); }
    };
    const switchReplicas = async (request: RouteRequest & Readonly<{
        expectedReplicaNames: readonly [string, ...string[]]; candidateReplicaNames: readonly [string, ...string[]];
    }>): Promise<NativeCaddyRouteResult> => {
        const refusal = admitted(request); if (refusal) return refusal;
        let issued = false;
        try {
            const snapshot = await read(request);
            const material = ownedMaterial(snapshot, request);
            if (!material) return { kind: 'conflict', reason: 'route_conflict' };
            const result = inspect(snapshot, material, request);
            if (result.kind !== 'active') return result;
            if (!material.replicaProxy) return { kind: 'conflict', reason: 'route_conflict' };
            const desired = materializeCaddyDomainReplicaSetV1(material, request.candidateReplicaNames);
            if (isDeepStrictEqual(material.replicaProxy, desired.replicaProxy)) return { kind: 'active' };
            const expected = materializeCaddyDomainReplicaSetV1(material, request.expectedReplicaNames);
            if (!isDeepStrictEqual(material.replicaProxy, expected.replicaProxy)) return { kind: 'conflict', reason: 'route_conflict' };
            const root = snapshot.server!;
            try { await write(request, root, 'PATCH', `/id/${encodeURIComponent(material.replicaProxy['@id'])}`, desired.replicaProxy); }
            catch (error) { if (!(error instanceof NativeRouteRefusal)) issued = true; throw error; }
            issued = true;
            snapshot.server = await readRoot(request, root.path);
            // Written, but Caddy shows something else: nobody knows where the address points.
            const written = inspect(snapshot, desired, { ...request, route: material.observedRoute });
            return written.kind === 'active' ? written : { kind: 'unknown', reason: 'native_route_unavailable' };
        } catch (error) {
            const result = failure(error, request.signal, issued);
            // Without a write the address still points where it did.
            return !issued && result.kind === 'unknown' ? { ...result, kind: 'unavailable' } : result;
        }
    };
    return { activate, observe, readExposure, checkDnsReadiness, remove, readStartFirstLeg, switchReplicas };
}
