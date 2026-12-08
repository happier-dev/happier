/** A caller-declared diagnostic. The wire record never participates in admission or routing. */
export const REQUEST_ORIGIN_HEADER = 'x-happier-request-origin';

const processes = ['ui', 'cli', 'daemon', 'session-host', 'unattributed'] as const;
export type RequestOriginProcess = typeof processes[number];
export type RequestOriginDeclaration = Readonly<{
    owner: string;
    purpose: string;
    callSite: string;
}>;
export type RequestOrigin = Readonly<{
    process: RequestOriginProcess;
    owner: string;
    purpose: string;
    callSite?: string;
    traceId?: string;
}>;

const code = /^[a-z][a-z0-9]*(?:[-.:][a-z][a-z0-9]*)*$/u;
const site = /^(?:[a-z][a-z0-9_-]*\/)*[a-z][a-z0-9_.-]*\.[cm]?[jt]sx?(?:#[a-z][a-z0-9_]*|:[1-9]\d{0,7}:[1-9]\d{0,7})$/iu;
const knownTrace = /^(?:(?:rpc_|new-session-attempt-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64})$/iu;
const transportFrame = /(?:^|\/)(?:credentialAxios|requestOrigin|telemetryRequestOrigin|client|apiSocket|callSocketRpc|machineRpc|sessionRpc|serverReachabilityRuntimeFetch|createServerRequestWithServerScope|serverScopedMachineRpc|serverScopedSessionRpc)\.[cm]?[jt]sx?:/u;
const CODE_LIMIT = 72;
const SITE_LIMIT = 144;
const WIRE_LIMIT = 400;

// Only paths under owned source trees leave the stack boundary. Everything
// before the tree marker (including a dev-server address or home directory) is dropped.
export function compactRequestOriginFrame(frame: string): string | undefined {
    const source = /(?:apps\/(?:ui\/sources|cli\/src)|packages\/sync-client\/src)\/([^\s?#()]+:[1-9]\d{0,7}:[1-9]\d{0,7})(?:\)|$)/u
        .exec(frame.replace(/\\/gu, '/'))?.[1];
    return source && source.length <= SITE_LIMIT && site.test(source) && !transportFrame.test(source) ? source : undefined;
}

let missingOriginsSeen = 0;

export function createRequestOrigin(params: Readonly<{
    process: RequestOriginProcess;
    declaration?: RequestOriginDeclaration;
    traceId?: string;
    captureStack?: () => string | undefined;
}>): RequestOrigin {
    const declaration = params.declaration;
    let callSite = declaration?.callSite;
    // Capture one in sixteen unknown origins, starting with the first. Production
    // callers never supply the stack provider. Avoid changing global stack settings.
    if (!declaration && params.captureStack && (missingOriginsSeen++ & 15) === 0) {
        callSite = params.captureStack()?.split('\n').map(compactRequestOriginFrame).find(Boolean);
    }
    return {
        process: params.process,
        owner: declaration?.owner ?? 'unattributed',
        purpose: declaration?.purpose ?? 'unattributed',
        ...(callSite ? { callSite } : {}),
        ...(params.traceId && knownTrace.test(params.traceId) ? { traceId: params.traceId } : {}),
    };
}

/** Same compact value on HTTP and RPC so capture and logging share one parser. */
export function encodeRequestOrigin(origin: RequestOrigin): string {
    const traceId = origin.traceId && knownTrace.test(origin.traceId) ? origin.traceId : '';
    return ['1', origin.process, origin.owner, origin.purpose, origin.callSite ?? '', traceId].join(';');
}

export function readRequestOrigin(value: unknown): RequestOrigin | undefined {
    if (typeof value !== 'string' || value.length > WIRE_LIMIT) return undefined;
    const [version, process, owner, purpose, callSite, traceId, ...extra] = value.split(';');
    if (version !== '1' || extra.length || !processes.some(candidate => candidate === process)
        || !owner || owner.length > CODE_LIMIT || !code.test(owner)
        || !purpose || purpose.length > CODE_LIMIT || !code.test(purpose)
        || callSite === undefined || callSite.length > SITE_LIMIT || (callSite && !site.test(callSite))
        || traceId === undefined || (traceId && !knownTrace.test(traceId))) return undefined;
    return {
        process: process as RequestOriginProcess, owner, purpose,
        ...(callSite ? { callSite } : {}),
        ...(traceId ? { traceId } : {}),
    };
}

export function projectRequestOriginForLog(value: unknown): Omit<RequestOrigin, 'traceId'> | undefined {
    const parsed = readRequestOrigin(value);
    if (!parsed) return undefined;
    const { traceId: _traceId, ...codeOnly } = parsed;
    return codeOnly;
}
