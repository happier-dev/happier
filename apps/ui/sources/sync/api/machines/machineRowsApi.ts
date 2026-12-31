import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import type { ServerFetchOptions } from '@/sync/http/client';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, MACHINE_PREPARED_BIRTH_PROJECTION_V1, MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MACHINE_PAIRING_STATUS_QUERY_V1, MACHINE_RENTAL_WAKE_OWNER_QUERY_V1, MachinePublishedRowWireV1Schema, type MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import {
    MACHINE_CARETAKING_OBSERVATION_PROJECTION_V1,
    MACHINE_PRESENCE_EVENTS_PROJECTION_V1,
    type MachineCaretakingObservationV1,
    MachineCaretakingObservationV1Schema,
    MachinePresenceTransitionsV1Schema,
} from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { z } from 'zod/mini';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { requestHomeDomain, type HomeDomainResult } from '@/sync/api/home/homeServerActionTransport';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { createScopedBatchResolutionSingleFlight, createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { createNotAuthenticatedError, isAuthenticationResponseStatus } from '@/sync/runtime/connectivity/authErrors';
import { HappyError } from '@/utils/errors/errors';
import type { HomeTransportFields } from '@/sync/runtime/homeCarrier';
import { createServerRequestForExplicitServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { createRpcCallError } from '@/sync/runtime/rpcErrors';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { readMachineIdentityFields } from '@/sync/domains/machines/normalizePlainMachineRow';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

const machineBatchAnswer = answerReader(MachineReadBatchResponseV1Schema);
const machinePresenceTransitionsV1Answer = answerReader(MachinePresenceTransitionsV1Schema);
const machineRowAnswer = answerReader(MachinePublishedRowWireV1Schema);

const MACHINES_CENSUS_CACHE_NAMESPACE = 'machines-census';

const selectedReads = createScopedBatchResolutionSingleFlight<MachinePublishedRowV1 | null>();
type MachineCensus = Readonly<{ rows: readonly FetchedMachineRow[] | null; validator: string | null }>;
const censusReads = createScopedResolutionSingleFlight<MachineCensus>();
const explicitReads = createScopedResolutionSingleFlight<unknown>();

/** Unknown classes stay absent through row decoding; custody requires explicit Full. */
const machineAnswer = z.transform((body, ctx) => {
    const parsed = machineRowAnswer.safeParse(body);
    if (parsed.success) return parsed.data;
    ctx.issues.push({ code: 'custom', input: body, message: parsed.error.message });
    return z.NEVER;
});
function normalizeMachineBatchAccessClasses(value: unknown): unknown {
    if (!value || typeof value !== 'object' || !('results' in value) || !Array.isArray(value.results)) return value;
    return { ...value, results: value.results.map((result: unknown) => {
        if (!result || typeof result !== 'object' || !('machine' in result)
            || !result.machine || typeof result.machine !== 'object') return result;
        return { ...result, machine: { ...result.machine,
            accessClass: readMachineIdentityFields({ accessClass: Reflect.get(result.machine, 'accessClass') }).accessClass,
        } };
    }) };
}

/**
 * Machine reads opt into the access class only for a Home that advertises `machines.accessClassRead` (its CORS
 * allowance and projection). The last known answer is used, so a refresh never drops a class already shown.
 */
function readMachineAccessClassHeaders(serverId: string | undefined): Record<string, string> {
    const features = serverId ? getCachedServerFeaturesSnapshot({ serverId }) : null;
    return features?.status === 'ready' && readServerEnabledBit(features.features, 'machines.accessClassRead') === true
        ? { [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' } : {};
}

function machineRowTimeoutError() {
    return createRpcCallError({ error: 'Machine row request timed out', errorCode: 'MACHINE_RPC_TIMEOUT' });
}

/** Legacy explicit transports already capture their physical URL/carrier/credential inputs.
 * Unlike an arbitrary request callback, these arguments establish a neutral pending read.
 * Production captured Account readers use the selected batch above. */
export async function readExplicitMachineTransportRow(params: HomeTransportFields & Readonly<{
    authorityKey: string;
    serverUrl: string;
    token: string;
    machineId: string;
    includeAccessClass?: boolean;
    timeoutMs: number;
    signal: AbortSignal;
}>): Promise<unknown> {
    const deadlineAt = Date.now() + params.timeoutMs;
    const key = JSON.stringify([params.authorityKey, params.serverUrl, params.runtimeOrigin ?? null, params.includeAccessClass === true]);
    const read = async (): Promise<unknown> => {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs <= 0) throw machineRowTimeoutError();
        try {
            return await explicitReads.run(key, async sharedSignal => {
                const timeout = new AbortController();
                const merged = mergeAbortSignals([sharedSignal, timeout.signal]);
                const timer = setTimeout(() => timeout.abort(), Math.max(1, remainingMs));
                try {
                    const request = createServerRequestForExplicitServerScope({ ...params, timeoutMs: remainingMs });
                    const response = await request(`/v1/machines/${encodeURIComponent(params.machineId)}`, {
                        method: 'GET', headers: { 'Content-Type': 'application/json',
                            ...(params.includeAccessClass ? { [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' } : {}) }, signal: merged.signal,
                    });
                    if (response.status === 404) return null;
                    assertMachineReadResponse(response);
                    return await response.json() as unknown;
                } catch (error) {
                    if (timeout.signal.aborted) throw Object.assign(machineRowTimeoutError(), { physicalMachineRowTimeout: true });
                    throw error;
                } finally { clearTimeout(timer); merged.dispose(); }
            }, { scope: params.homeCarrier ?? params.certificateEndpoint?.endpoint ?? 'explicit-url', signal: params.signal });
        } catch (error) {
            // A shorter incumbent physical attempt cannot spend a later reader's
            // remaining budget. Other transport/auth failures never trigger this retry.
            if (!params.signal.aborted && error && typeof error === 'object' && 'physicalMachineRowTimeout' in error
                && error.physicalMachineRowTimeout === true && deadlineAt > Date.now()) return read();
            throw error;
        }
    };
    return read();
}

function assertMachineReadResponse(response: Response): void {
    if (response.ok) return;
    if (isAuthenticationResponseStatus(response.status)) throw createNotAuthenticatedError(response.status);
    throw new HappyError(`Machine row request failed (${response.status})`, response.status >= 500 || response.status === 429,
        { status: response.status, kind: response.status >= 500 ? 'server' : 'config' });
}

const machineDetailResponse = z.object({ machine: MachinePublishedRowWireV1Schema });

/** Read the narrow projection that includes the public recipient of one named computer. */
export async function readMachineActionBootstrap(params: ExactMachineRowRead): Promise<MachinePublishedRowV1 | null> {
    return await readExactPublishedMachineRow({ ...params, projection: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 });
}

type ExactMachineRowRead = Readonly<{
    request: MachineRowsRequest;
    machineId: string;
    includeAccessClass?: true;
    signal?: AbortSignal;
}>;

/** Read one Machine, including its stored content unless a narrower projection is requested. */
export async function readExactPublishedMachineRow(params: ExactMachineRowRead & Readonly<{
    projection?: typeof MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1;
}>): Promise<MachinePublishedRowV1 | null> {
    const response = await params.request(`/v1/machines/${encodeURIComponent(params.machineId)}`, {
        headers: { ...(params.projection ? { Accept: params.projection } : {}),
            ...(params.includeAccessClass ? { [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' } : {}) }, signal: params.signal,
    }, {
        requestOrigin: { owner: 'machine-rows', purpose: 'read-machine-rows',
            callSite: 'sync/api/machines/machineRowsApi.ts#readMachineActionBootstrap' },
    });
    if (response.status === 404) return null;
    assertMachineReadResponse(response);
    const { machine } = machineDetailResponse.parse(await response.json());
    if (machine.id !== params.machineId) throw new Error('Invalid Machine detail response');
    return machine;
}

const machineCaretakingResponse = z.object({
    machine: z.object({ id: z.string() }),
    caretakingObservation: z.optional(MachineCaretakingObservationV1Schema),
});

/** An absent observation leaves caretaking status unknown on an older Home. */
export async function readMachineCaretaking(params: Readonly<{
    request: MachineRowsRequest;
    machineId: string;
    signal?: AbortSignal;
}>): Promise<MachineCaretakingObservationV1 | null> {
    const response = await params.request(`/v1/machines/${encodeURIComponent(params.machineId)}`, {
        headers: { Accept: MACHINE_CARETAKING_OBSERVATION_PROJECTION_V1 }, signal: params.signal,
    }, {
        requestOrigin: { owner: 'machine-rows', purpose: 'read-machine-rows',
            callSite: 'sync/api/machines/machineRowsApi.ts#readMachineCaretaking' },
    });
    if (response.status === 404) return null;
    assertMachineReadResponse(response);
    const { machine, caretakingObservation } = machineCaretakingResponse.parse(await response.json());
    if (machine.id !== params.machineId) throw new Error('Invalid Machine detail response');
    return caretakingObservation ?? null;
}

/** Exact selected IDs, not ordinary discovery: ephemeral targets retain exact admission. */
type MachineRowsReadOptions = Readonly<{
    readTransport: CapturedServerReadTransport;
    signal?: AbortSignal;
    includeAccessClass?: boolean;
    includePairingStatus?: true;
    includeRentalWakeOwner?: true;
    projection?: typeof MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 | typeof MACHINE_PREPARED_BIRTH_PROJECTION_V1;
    /** Conditional mutation/readback witnesses must not borrow an older read. */
    fresh?: boolean;
}>;

/** Register the exact captured binding before awaiting Machine-specific preparation. */
export function prepareMachineRows(params: MachineRowsReadOptions) {
    const transportKey = params.readTransport.key;
    const projection = params.projection ?? MACHINE_PRESENCE_EVENTS_PROJECTION_V1;
    const reservation = selectedReads.reserve(JSON.stringify(['machine-exact-v1', transportKey, projection, params.includeAccessClass === true, params.includePairingStatus === true, params.includeRentalWakeOwner === true]), {
        scope: params.readTransport.scope ?? transportKey, signal: params.signal, fresh: params.fresh,
    });
    return {
        release: reservation.release,
        async read(machineIds: readonly string[], signal?: AbortSignal): Promise<ReadonlyMap<string, MachinePublishedRowV1 | null>> {
            try {
                return await reservation.run(machineIds,
                    (ids, sharedSignal) => readMachineRowsBatch(params, ids, sharedSignal), signal);
            } finally { reservation.release(); }
        },
    };
}

export type PreparedMachineRows = ReturnType<typeof prepareMachineRows>;

type MachineRowsRequest = (path: string, init: RequestInit, options?: ServerFetchOptions) => Promise<Response>;
type MachineRowsSource = Pick<MachineRowsReadOptions, 'projection' | 'includeAccessClass' | 'includePairingStatus' | 'includeRentalWakeOwner'> & (
    Readonly<{ readTransport: CapturedServerReadTransport; request?: MachineRowsRequest }>
    | Readonly<{ readTransport?: CapturedServerReadTransport; request: MachineRowsRequest }>
);

export async function readMachineRows(params: MachineRowsSource & Readonly<{ machineIds: readonly string[]; signal?: AbortSignal; fresh?: boolean }>): Promise<ReadonlyMap<string, MachinePublishedRowV1 | null>> {
    if (params.readTransport) {
        return await prepareMachineRows({ ...params, readTransport: params.readTransport }).read(params.machineIds);
    }
    // A request-only carrier proves equivalence for the same callable and exact selection.
    const key = JSON.stringify(['machine-exact-request-v1', params.projection ?? MACHINE_PRESENCE_EVENTS_PROJECTION_V1, params.machineIds, params.includeAccessClass === true, params.includePairingStatus === true, params.includeRentalWakeOwner === true]);
    return await selectedReads.run(key, params.machineIds, (ids, signal) => readMachineRowsBatch(params, ids, signal),
        { scope: params.request, signal: params.signal, fresh: params.fresh });
}

const REQUEST_ORIGIN = {
    owner: 'machine-rows', purpose: 'read-machine-rows',
    callSite: 'sync/api/machines/machineRowsApi.ts#readMachineRowsBatch',
} satisfies RequestOriginDeclaration;

async function readMachineRowsBatch(source: MachineRowsSource, ids: readonly string[], signal?: AbortSignal) {
    const emptyBody = { machineIds: [] as string[] };
    const batches: string[][] = [];
    let budget = createServerHttpRequestBodyItemBudgetV1(emptyBody);
    let batch: string[] = [];
    for (const id of ids) {
        if (!budget.tryAdmit(id)) {
            if (!batch.length) throw new Error('Machine id exceeds the HTTP request body limit');
            batches.push(batch);
            batch = [];
            budget = createServerHttpRequestBodyItemBudgetV1(emptyBody);
            if (!budget.tryAdmit(id)) throw new Error('Machine id exceeds the HTTP request body limit');
        }
        batch.push(id);
    }
    if (batch.length) batches.push(batch);
    const result = new Map<string, MachinePublishedRowV1 | null>();
    const accessClassHeaders = source.includeAccessClass
        ? { [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1' }
        : readMachineAccessClassHeaders(source.readTransport?.serverId);
    for (const machineIds of batches) {
        const input = MachineReadBatchRequestV1Schema.parse({ machineIds });
        const init = {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: source.projection ?? MACHINE_PRESENCE_EVENTS_PROJECTION_V1,
                ...accessClassHeaders },
            body: JSON.stringify(input), signal,
        };
        const consume = async (response: Response) => {
            assertMachineReadResponse(response);
            return machineBatchAnswer.parse(normalizeMachineBatchAccessClasses(await response.json()));
        };
        const query = new URLSearchParams();
        if (source.includePairingStatus) query.set(MACHINE_PAIRING_STATUS_QUERY_V1, '1');
        if (source.includeRentalWakeOwner) query.set(MACHINE_RENTAL_WAKE_OWNER_QUERY_V1, '1');
        const search = query.toString();
        const path = search ? `/v1/machines/read-batch?${search}` : '/v1/machines/read-batch';
        const body = source.readTransport
            ? await source.readTransport.read(path, init, { requestOrigin: REQUEST_ORIGIN }, consume)
            // Request-only API-token/embed Accounts have no shared read transport.
            : await consume(await source.request!(path, init, { requestOrigin: REQUEST_ORIGIN }));
        const expected = new Set(machineIds);
        for (const row of body.results) {
            if (!expected.delete(row.machineId) || (row.status === 'found' && row.machine.id !== row.machineId)) {
                throw new Error('Invalid Machine batch response');
            }
            result.set(row.machineId, row.status === 'found' ? row.machine : null);
        }
        if (expected.size) throw new Error('Incomplete Machine batch response');
    }
    return result;
}

/** The complete include-revoked census remains a different projection from exact selection. */
export async function readMachineCensus(params: Readonly<{
    readTransport?: CapturedServerReadTransport;
    request: (path: string, init: RequestInit) => Promise<Response>;
    headers: HeadersInit;
    signal?: AbortSignal;
    fresh?: boolean;
    validator?: string;
    compactRevoked?: true;
    includePairingStatus?: true;
    includeRentalWakeOwner?: true;
    daemonStateScope?: 'active';
    /** Shared Home+Account key for coalescing ambient census reads when no captured readTransport is supplied. */
    sharedScopeKey?: string;
}>): Promise<MachineCensus> {
    const query = new URLSearchParams({ includeRevoked: 'true' });
    if (params.compactRevoked) query.set('revokedProjection', 'compact');
    if (params.daemonStateScope) query.set('daemonStateScope', params.daemonStateScope);
    if (params.includePairingStatus) query.set(MACHINE_PAIRING_STATUS_QUERY_V1, '1');
    if (params.includeRentalWakeOwner) query.set(MACHINE_RENTAL_WAKE_OWNER_QUERY_V1, '1');
    const path = `/v1/machines?${query}`;
    const headers = new Headers(params.headers);
    const rawAuthorization = headers.get('Authorization');
    const bearerToken = rawAuthorization?.startsWith('Bearer ') ? rawAuthorization.slice(7).trim() : undefined;
    headers.set('Accept', MACHINE_PRESENCE_EVENTS_PROJECTION_V1);
    const accessClassHeaders = readMachineAccessClassHeaders(params.readTransport?.serverId);
    for (const [name, value] of Object.entries(accessClassHeaders)) {
        headers.set(name, value);
    }
    const conditionalScope = !params.fresh
        ? resolveHttpConditionalScope({
            namespace: MACHINES_CENSUS_CACHE_NAMESPACE,
            token: bearerToken,
            serverId: params.readTransport?.serverId,
            request: params.readTransport ?? params.request,
        })
        : null;
    const accessClassMarker = accessClassHeaders[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1] ?? '';
    const conditionalCacheKey = conditionalScope
        ? buildHttpConditionalCacheKey(
            conditionalScope,
            `${path}\0ac:${accessClassMarker}\0sk:${params.sharedScopeKey ?? ''}`,
        )
        : null;
    const cachedCensus = (!params.validator && conditionalCacheKey)
        ? readConditionalHttpCache<readonly FetchedMachineRow[]>(conditionalCacheKey)
        : undefined;
    const effectiveValidator = params.validator ?? cachedCensus?.etag;
    if (effectiveValidator) headers.set('If-None-Match', effectiveValidator);

    const consume = async (response: Response): Promise<MachineCensus> => {
        if (response.status === 304) {
            if (params.validator) return { rows: null, validator: params.validator };
            if (cachedCensus) {
                return {
                    rows: [...cachedCensus.value],
                    validator: response.headers?.get?.('ETag')?.trim() || cachedCensus.etag,
                };
            }
        }
        if (!response.ok && conditionalCacheKey && (response.status === 401 || response.status === 403 || response.status === 404)) {
            deleteConditionalHttpCacheEntry(conditionalCacheKey);
        }
        assertMachineReadResponse(response);
        // Incumbent census admission/opening validates these rows. This owner
        // shares only the physical observation, never a decrypted authority.
        const rawRows = await response.json() as FetchedMachineRow[];
        const rows = rawRows.map(({
            presenceTransitions, historicalContentOmitted: _clientState, ...row
        }): FetchedMachineRow => {
            // Full rows always have metadata, including when content is withheld.
            const machine = params.compactRevoked && row.revokedAt != null && !Object.hasOwn(row, 'metadata')
                ? { ...row, metadata: null, daemonState: null, historicalContentOmitted: true as const }
                : row;
            if (presenceTransitions === undefined) return machine;
            if (presenceTransitions === null) return { ...machine, presenceTransitions };
            const parsed = machinePresenceTransitionsV1Answer.safeParse(presenceTransitions);
            return parsed.success ? { ...machine, presenceTransitions: parsed.data } : machine;
        });
        const validator = response.headers.get('ETag');
        if (conditionalScope && conditionalCacheKey) {
            const trimmedEtag = validator?.trim();
            writeConditionalHttpCache(conditionalScope, conditionalCacheKey, trimmedEtag ? { etag: trimmedEtag, value: rows } : null);
        }
        return { validator, rows };
    };
    if (!params.readTransport) {
        if (!params.sharedScopeKey) return consume(await params.request(path, { headers, signal: params.signal }));
        return censusReads.run(
            JSON.stringify(['machine-census-include-revoked-v1', path, params.sharedScopeKey, params.validator]),
            signal => params.request(path, { headers, signal }).then(consume),
            { scope: 'shared-home-read', signal: params.signal, fresh: params.fresh },
        );
    }
    headers.delete('Authorization');
    const sharedKey = params.readTransport.sharedReadKey;
    const transportKey = sharedKey ?? params.readTransport.key;
    return censusReads.run(JSON.stringify(['machine-census-include-revoked-v1', path, transportKey, params.validator]), signal => params.readTransport!.read(path,
        { method: 'GET', headers, signal }, undefined, consume),
    { scope: sharedKey ? 'shared-home-read' : (params.readTransport.scope ?? transportKey), signal: params.signal, fresh: params.fresh });
}

/** Team discovery is an authoritative server query, separate from the Account census. */
export function readTeamSharedMachineRows(params: Readonly<{
    scope: ServerAccountScope; sharedWithTeamId: string; signal?: AbortSignal;
}>): Promise<HomeDomainResult<readonly MachinePublishedRowV1[]>> {
    return requestHomeDomain({ scope: params.scope,
        path: `/v1/machines?sharedWithTeamId=${encodeURIComponent(params.sharedWithTeamId)}&daemonStateScope=active`,
        method: 'GET', input: undefined, schema: z.array(machineAnswer),
        effect: 'read', signal: params.signal });
}

export function resetMachineRowReadsForTests(): void {
    selectedReads.reset();
    censusReads.reset();
    explicitReads.reset();
}
