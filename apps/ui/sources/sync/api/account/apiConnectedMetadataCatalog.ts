import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { isLaunchUsable, whenLaunchUsable } from '@/boot/launchCurtain';
import { connectedMetadataSourceNeedsCleanupV1, loadConnectedMetadataCatalogV1, type ConnectedMetadataCatalogV1 } from '@happier-dev/protocol/connect/connectedMetadataCatalogV1';
import {
    CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
    ConnectedPresentationRowReadResponseV1Schema, ConnectedAcknowledgementsRowReadResponseV1Schema,
    ConnectedPresentationRowMutationV1Schema, ConnectedAcknowledgementsRowMutationV1Schema,
    ConnectedMetadataRowMutationResponseV1Schema, sealConnectedPresentationContentV1, sealConnectedAcknowledgementsContentV1,
    applyConnectedPresentationMutationV1, applyConnectedSubscriptionPriceMutationV1, applyConnectedAcknowledgementMutationV1, removeConnectedMetadataSubjectV1,
    removeLegacyConnectedMetadataSubjectV1,
    connectedEntitySubjectKeyV1,
    type ConnectedPresentationRecordV1, type ConnectedAcknowledgementsRecordV1,
    type QualifiedConnectedEntityRef, type QualifiedAcknowledgementSubject, type LegacyConnectedMetadataInventoryV1,
} from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import type { CapturedAccountSettingsRequest } from './accountSettingsRequest';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext, type AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { readCurrentAccountSettingsRawSnapshot, readRetainedAccountSettingsRaw } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { normalizeAccountSettingsHistoryAfterTransfer } from '@/sync/engine/settings/accountSettingsHistoryRestore';
import { fetchAndApplyProfile } from '@/sync/engine/account/syncAccount';
import type { Profile } from '@/sync/domains/profiles/profile';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import type { ServerFetchOptions } from '@/sync/http/client';
import { AGENT_IDS, BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { applyAcknowledgedConnectedMetadata, getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { createScopedResolutionSingleFlight, type ScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { fetchAccountEncryptionIdentity, type AccountEncryptionReadUsage } from './apiAccountEncryptionMode';

export type ConnectedMetadataAccountContext = Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>;
const CONNECTED_METADATA_CACHE_NAMESPACE = 'connected-metadata-v1';

type CapturedRead = Pick<CapturedAccountSettingsRequest, 'request' | 'isCurrent'> & Readonly<{
    readTransport?: CapturedServerReadTransport;
    fresh?: boolean;
    purpose?: 'publish-catalog' | 'open-catalog' | 'mutation-baseline';
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
}>;
const presentationRowReads = createScopedResolutionSingleFlight<ReturnType<typeof ConnectedPresentationRowReadResponseV1Schema.parse>>();
const acknowledgementRowReads = createScopedResolutionSingleFlight<ReturnType<typeof ConnectedAcknowledgementsRowReadResponseV1Schema.parse>>();
type MutationResult = ReturnType<typeof ConnectedMetadataRowMutationResponseV1Schema.parse>;
export class ConnectedMetadataRowOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) { super(code); this.name = 'ConnectedMetadataRowOperationError'; }
}
function resolveConnectedMetadataConditionalScope(params: Readonly<{
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
    request?: object;
}>): ResolvedHttpConditionalScope | null {
    const token = params.token ?? params.credentials?.token;
    const accountId = params.accountId;
    if (!token && !accountId) return null;
    return resolveHttpConditionalScope({
        namespace: CONNECTED_METADATA_CACHE_NAMESPACE,
        token,
        credentials: params.credentials,
        accountId,
        serverId: params.serverId,
        endpointUrl: params.endpointUrl,
        request: params.request,
    });
}
function assertReadCurrent(captured: CapturedRead): void {
    if (!captured.isCurrent()) throw new ConnectedMetadataRowOperationError('scope-retired');
}
async function rawRead<T>(captured: CapturedRead, route: string, parse: (value: unknown) => T,
    reads: ScopedResolutionSingleFlight<T>, signal?: AbortSignal): Promise<T> {
    assertReadCurrent(captured);
    throwIfAborted(signal);
    const options = { retry: 'none', recoveryRead: false, requestOrigin: {
        owner: 'connected-metadata-catalog', purpose: captured.purpose ?? 'migration-source',
        callSite: 'sync/api/account/apiConnectedMetadataCatalog.ts#rawRead',
    } } satisfies ServerFetchOptions;
    const transport = captured.readTransport;
    const scope = resolveConnectedMetadataConditionalScope({
        accountId: captured.accountId,
        serverId: captured.serverId,
        token: captured.token,
        credentials: captured.credentials,
        endpointUrl: captured.endpointUrl,
        request: transport ?? captured.request,
    });
    const cacheKey = scope ? buildHttpConditionalCacheKey(scope, route) : null;
    const runRequest = async (
        sharedSignal: AbortSignal | undefined,
        canWriteCache: () => boolean,
        send: (init: RequestInit, consume: (response: Response) => Promise<T>) => Promise<T>,
    ): Promise<T> => {
        const cached = cacheKey ? readConditionalHttpCache<T>(cacheKey) : undefined;
        const consume = async (response: Response): Promise<T> => {
            if (response.status === 304) {
                if (cached) {
                    if (scope && cacheKey && canWriteCache()) {
                        const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                        if (nextEtag !== cached.etag) {
                            writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                        }
                    }
                    return cached.value;
                }
                if (cacheKey) deleteConditionalHttpCacheEntry(cacheKey);
                throw new ConnectedMetadataRowOperationError('unreachable');
            }
            if (!response.ok) {
                if (scope && (response.status === 401 || response.status === 403)) {
                    invalidateConditionalHttpCacheForScope(scope);
                } else if (scope && cacheKey && canWriteCache() && response.status === 404) {
                    writeConditionalHttpCache(scope, cacheKey, null);
                }
                throw new ConnectedMetadataRowOperationError(response.status === 401 ? 'unauthorized'
                    : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
            }
            const parsed = parse(await response.json());
            if (scope && cacheKey && canWriteCache()) {
                const etag = response.headers?.get?.('etag')?.trim();
                writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
            }
            return parsed;
        };
        const init: RequestInit = {
            method: 'GET',
            ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
            signal: sharedSignal,
        };
        return await send(init, consume);
    };
    let value: T;
    if (transport) {
        const key = transport.key;
        value = await reads.run(JSON.stringify([key, route]), sharedSignal => (
            cacheKey
                ? runCoalescedConditionalHttpRequest(
                    cacheKey,
                    (coalescedSignal, isRequestCurrent) => runRequest(
                        coalescedSignal,
                        isRequestCurrent,
                        (init, consume) => transport.read(route, init, options, consume),
                    ),
                    sharedSignal,
                    { fresh: captured.fresh },
                )
                : runRequest(
                    sharedSignal,
                    () => false,
                    (init, consume) => transport.read(route, init, options, consume),
                )
        ), { scope: transport.scope ?? key, signal, fresh: captured.fresh });
    } else if (cacheKey) {
        value = await runCoalescedConditionalHttpRequest(
            cacheKey,
            (sharedSignal, isRequestCurrent) => runRequest(
                sharedSignal,
                isRequestCurrent,
                async (init, consume) => consume(await captured.request(route, init, options)),
            ),
            signal,
            { fresh: captured.fresh },
        );
    } else {
        value = await runRequest(
            signal,
            () => false,
            async (init, consume) => consume(await captured.request(route, init, options)),
        );
    }
    throwIfAborted(signal);
    assertReadCurrent(captured);
    return value;
}
/** Conversion borrows its initiating Home request; these readers never recapture ambient state. */
export async function apiReadConnectedPresentationRow(captured: CapturedRead, signal?: AbortSignal) {
    return rawRead(captured, CONNECTED_PRESENTATION_ROWS_ROUTE_V1, ConnectedPresentationRowReadResponseV1Schema.parse, presentationRowReads, signal);
}
export async function apiReadConnectedAcknowledgementsRow(captured: CapturedRead, signal?: AbortSignal) {
    return rawRead(captured, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, ConnectedAcknowledgementsRowReadResponseV1Schema.parse, acknowledgementRowReads, signal);
}
type CatalogStorage = AccountScopedStorageContext;
async function readCatalogStorage(context: ConnectedMetadataAccountContext, usage: AccountEncryptionReadUsage,
    signal?: AbortSignal): Promise<CatalogStorage> {
    const { encryption } = await context.resolveAccountEncryption();
    const storage = await resolveAccountScopedStorageContext(context.credentials, {
        encryption, request: context.request, serverId: context.serverId, signal, usage,
        ...(usage === 'identity' && context.credentialAuthorityKind !== 'api_token' && !context.prepareRequest
            ? { readIdentity: () => context.withAccountEncryptionReadRequest(signal, (request, readSignal) => fetchAccountEncryptionIdentity(context.credentials, {
                request, readTransport: context.readTransport, signal: readSignal, usage,
            })) } : {}),
    });
    context.assertCurrent();
    return storage;
}
/** Opening a catalog resolves the Account's keys; that same answer says how its rows are stored. Disclosure asks again. */
async function readOpeningCatalogStorage(context: ConnectedMetadataAccountContext, signal?: AbortSignal): Promise<CatalogStorage> {
    const { encryption, identity } = await context.resolveAccountEncryption(signal);
    if (!identity) return readCatalogStorage(context, 'identity', signal);
    const storage = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request,
        serverId: context.serverId, signal, usage: 'identity', readIdentity: async () => identity });
    context.assertCurrent();
    return storage;
}
/** Before a source write: fresh authority. */
async function assertModeCurrent(context: ConnectedMetadataAccountContext, mode: 'plain' | 'e2ee'): Promise<void> {
    const current = await readCatalogStorage(context, 'fresh-authority');
    if (current.mode !== mode) throw new ConnectedMetadataRowOperationError('account-mode-mismatch');
}
/** Before disclosing a read catalog: the connection's admitted observation (one cheap still-active check). */
async function assertModeCurrentForDisclosure(context: ConnectedMetadataAccountContext, mode: 'plain' | 'e2ee', signal?: AbortSignal): Promise<void> {
    const current = await readCatalogStorage(context, 'identity', signal);
    if (current.mode !== mode) throw new ConnectedMetadataRowOperationError('account-mode-mismatch');
}
async function withAccount<T>(scope: ServerAccountScope | undefined,
    operation: (context: ConnectedMetadataAccountContext) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope?.serverId ?? getActiveServerSnapshot().serverId, signal);
    try {
        if (scope && context.accountId !== scope.accountId) throw new ConnectedMetadataRowOperationError('scope-retired');
        return await operation(context);
    } finally { context.dispose(); }
}
/** Only a freshly admitted complete Account profile can qualify legacy subjects or a new label. */
export async function readConnectedMetadataProfileInContext(context: ConnectedMetadataAccountContext): Promise<Profile> {
    const capture: { profile: Profile | null } = { profile: null };
    await fetchAndApplyProfile({ credentials: context.credentials, request: context.request,
        serverId: context.serverId, accountId: context.accountId, endpointUrl: context.endpointUrl,
        shouldContinue: context.accountLifetime.isCurrent, applyProfile: profile => { capture.profile = profile; } });
    context.assertCurrent();
    const profile = capture.profile;
    if (!profile || profile.id !== context.accountId) throw new ConnectedMetadataRowOperationError('inventory-unavailable');
    return profile;
}
async function readInventory(context: ConnectedMetadataAccountContext): Promise<LegacyConnectedMetadataInventoryV1> {
    const profile = await readConnectedMetadataProfileInContext(context);
    return { entities: [
        ...profile.connectedAccountsV4.map(account => ({ kind: 'account' as const, account: account.ref })),
        ...profile.connectedAccountGroupsV4.map(group => ({ kind: 'group' as const, ...group.ref })),
    ], agents: AGENT_IDS.flatMap(legacyAgentId => {
        const target = AgentExecutionTargetV1Schema.safeParse({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[legacyAgentId] });
        // Contribution templates without a configured definition are not legacy executable targets.
        return target.success ? [{ legacyAgentId, agentTargetKey: buildBackendTargetKeyV2(target.data) }] : [];
    }) };
}
type Write<Record> = Readonly<{ record: Record; expectedRevision: number | 'absent'; sourceSettingsVersion?: number }>;
async function writeRow(context: ConnectedMetadataAccountContext, route: string, body: unknown, signal?: AbortSignal): Promise<MutationResult> {
    context.assertCurrent();
    const cacheScope = resolveConnectedMetadataConditionalScope({
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
        request: context.readTransport ?? context.request,
    });
    if (cacheScope) invalidateConditionalHttpCacheForScope(cacheScope);
    try {
        let response: Response;
        try {
            response = await context.request(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body), signal }, { retry: 'none' });
        } catch (error) {
            throw new ConnectedMetadataRowOperationError(classifyHttpMutationRequestFailure({ error, issued: true, signal }), error);
        }
        const result = ConnectedMetadataRowMutationResponseV1Schema.safeParse(await response.json().catch(() => null));
        if (!result.success) throw new ConnectedMetadataRowOperationError(response.ok || response.status >= 500 ? 'outcome_unknown' : `connected_metadata_http_${response.status}`);
        return result.data;
    } finally {
        if (cacheScope) invalidateConditionalHttpCacheForScope(cacheScope);
        // A lost acknowledgement can have committed too. Later reads cannot
        // borrow a pre-write observation while the Account socket wake is pending.
        if (context.readTransport) {
            const scope = context.readTransport.scope ?? context.readTransport.key;
            presentationRowReads.invalidate(scope);
            acknowledgementRowReads.invalidate(scope);
        }
    }
}
function writePresentation(context: ConnectedMetadataAccountContext, input: Write<ConnectedPresentationRecordV1>, signal?: AbortSignal,
    readAuthority = () => readCatalogStorage(context, 'fresh-authority', signal)) {
    return readAuthority().then(({ mode, material, writePolicy }) => writeRow(context, CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
        ConnectedPresentationRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision,
            content: sealConnectedPresentationContentV1({ mode, material, writePolicy, record: input.record, randomBytes: getRandomBytes }),
            ...(input.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: input.sourceSettingsVersion }) }), signal)).then(result => {
        if (result.status === 'updated') {
            try { applyAcknowledgedConnectedMetadata(context.accountLifetime.scope, { kind: 'presentation', record: input.record },
                result.revision, context.accountLifetime.isCurrent()); }
            catch { /* Display publication cannot retract the durable row receipt. */ }
        }
        return result;
    });
}
function writeAcknowledgements(context: ConnectedMetadataAccountContext, input: Write<ConnectedAcknowledgementsRecordV1>, signal?: AbortSignal,
    readAuthority = () => readCatalogStorage(context, 'fresh-authority', signal)) {
    return readAuthority().then(({ mode, material, writePolicy }) => writeRow(context, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
        ConnectedAcknowledgementsRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision,
            content: sealConnectedAcknowledgementsContentV1({ mode, material, writePolicy, record: input.record, randomBytes: getRandomBytes }),
            ...(input.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: input.sourceSettingsVersion }) }), signal)).then(result => {
        if (result.status === 'updated') {
            try { applyAcknowledgedConnectedMetadata(context.accountLifetime.scope, { kind: 'acknowledgements', record: input.record },
                result.revision, context.accountLifetime.isCurrent()); }
            catch { /* Display publication cannot retract the durable row receipt. */ }
        }
        return result;
    });
}
type Publication = Readonly<{ onReady?: (projection: ConnectedMetadataCatalogV1, isCurrent: () => boolean) => void; hasPendingCleanup?: () => boolean;
    /** This Account's previous read left its source or history cleanup pending. */
    sourceCleanupPending?: boolean; mayMaintain?: () => boolean; presentationOnly?: boolean }>;
export async function readConnectedMetadataCatalogInContext(context: ConnectedMetadataAccountContext, signal?: AbortSignal,
    publication?: Publication, maintenance = true): Promise<ConnectedMetadataCatalogV1> {
    return readConnectedMetadataCatalog(context, signal, publication, maintenance);
}
async function readConnectedMetadataCatalog(context: ConnectedMetadataAccountContext, signal?: AbortSignal,
    publication?: Publication, maintenance = true, fresh = false): Promise<ConnectedMetadataCatalogV1> {
    return withActionAccountRequestSignal(context, signal, async signal => {
        const storage = await readOpeningCatalogStorage(context, signal);
        const { mode } = storage;
        const captured: CapturedRead = {
            request: context.request,
            isCurrent: context.accountLifetime.isCurrent,
            readTransport: context.readTransport,
            fresh,
            purpose: fresh ? 'mutation-baseline' : publication ? 'publish-catalog' : 'open-catalog',
            accountId: context.accountId,
            serverId: context.serverId,
            credentials: context.credentials,
            endpointUrl: context.endpointUrl,
        };
        // The two absent rows are initialized in parallel from the same
        // Settings snapshot. Admit their sealing authority once at that step.
        let initializationAuthority: Promise<CatalogStorage> | undefined;
        const readInitializationAuthority = () => initializationAuthority ??= readCatalogStorage(context, 'fresh-authority', signal);
        let disclosed: ConnectedMetadataCatalogV1 | undefined;
        const onReady = publication?.onReady;
        const mayMaintain = publication?.mayMaintain;
        const sourceCleanupPending = publication?.sourceCleanupPending === true;
        const publish = onReady ? async (catalog: ConnectedMetadataCatalogV1) => {
            await assertModeCurrentForDisclosure(context, mode, signal);
            onReady(catalog, context.accountLifetime.isCurrent);
            disclosed = catalog;
        } : undefined;
        const result = await loadConnectedMetadataCatalogV1({ ...storage, signal, presentationOnly: publication?.presentationOnly,
        readPresentationRow: () => apiReadConnectedPresentationRow(captured, signal),
        readAcknowledgementsRow: () => apiReadConnectedAcknowledgementsRow(captured, signal),
        hasPendingCleanup: publication?.hasPendingCleanup,
        ...(publish ? { onReadyBeforeCleanup: publish } : {}),
        ...(publish || mayMaintain ? {
            beforeMaintenance: async projection => {
                if (mayMaintain && !mayMaintain()) return false;
                if (isLaunchUsable()) return true;
                const hasPendingCleanup = publication?.hasPendingCleanup?.();
                if (projection && publish) await publish(projection);
                if (hasPendingCleanup) return false;
                await whenLaunchUsable();
                throwIfAborted(signal);
                context.assertCurrent();
                return true;
            },
        } : {}),
        ...(maintenance ? { transfer: {
            sourceCleanupPending,
            needsSourceCleanup: () => connectedMetadataSourceNeedsCleanupV1({
                rawSettings: readRetainedAccountSettingsRaw({ serverId: context.serverId, accountId: context.accountId }),
                cleanupPending: sourceCleanupPending }),
            readSourceSnapshot: async () => {
                const readBaseline = async () => {
                    const source = await readAccountSettingsBaseline({ credentials: context.credentials, encryption: (await context.resolveAccountEncryption()).encryption,
                        accountMode: mode, request: (path, init) => context.request(path, init, { retry: 'none' }) });
                    context.assertCurrent(); return { raw: source.raw ?? {}, version: source.version };
                };
                const source = fresh
                    ? await readBaseline()
                    : await readCurrentAccountSettingsRawSnapshot({ serverId: context.serverId, accountId: context.accountId }, {
                        credentials: context.credentials, request: context.request, signal, readBaseline,
                    });
                context.assertCurrent(); return source;
            },
            readInventory: () => readInventory(context),
            initializePresentation: input => writePresentation(context, input, signal, readInitializationAuthority),
            initializeAcknowledgements: input => writeAcknowledgements(context, input, signal, readInitializationAuthority),
            replaceSource: async input => {
                context.assertCurrent();
                const result = await context.mutateRawSettings(() => ({ ...input.raw }), {
                    expectedSettingsVersion: input.expectedVersion, rebaseOnConflict: false, observeOutcome: true,
                });
                context.assertCurrent(); return result;
            },
            normalizeHistory: async authority => normalizeAccountSettingsHistoryAfterTransfer({
                credentials: context.credentials, encryption: (await context.resolveAccountEncryption()).encryption,
                settingsScope: { serverId: context.serverId, accountId: context.accountId }, destinationAuthority: authority,
                requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
            }),
        } } : {}),
        });
        if (result === disclosed) {
            // No cleanup result to disclose. The publisher already admitted this object.
            throwIfAborted(signal);
            context.assertCurrent();
        } else {
            await assertModeCurrentForDisclosure(context, mode, signal);
        }
        return result;
    });
}
async function readForMutation(context: ConnectedMetadataAccountContext, domain: 'presentation' | 'acknowledgements', signal?: AbortSignal) {
    const current = await readConnectedMetadataCatalog(context, signal, undefined, false, true);
    const snapshot = current[domain];
    return snapshot.status === 'unavailable' && snapshot.reason === 'authority-not-confirmed'
        ? readConnectedMetadataCatalog(context, signal, undefined, true, true) : current;
}
export async function readConnectedMetadataCatalogProjection(scope: ServerAccountScope, signal?: AbortSignal,
    assertCurrent?: () => void, publication?: Publication): Promise<ConnectedMetadataCatalogV1> {
    try {
        assertCurrent?.();
        return await withAccount(scope, context => { assertCurrent?.(); return readConnectedMetadataCatalogInContext(context, signal, publication); }, signal);
    } catch (error) {
        const reason = classifyAccountStorageReadFailure(error, signal);
        return { presentation: { status: 'unavailable', reason }, acknowledgements: { status: 'unavailable', reason } };
    }
}
function requireUpdated(result: MutationResult): Extract<MutationResult, { status: 'updated' }> {
    if (result.status !== 'updated') throw new ConnectedMetadataRowOperationError(result.status, result);
    return result;
}
async function retainReceipt(context: ConnectedMetadataAccountContext): Promise<void> {
    try {
        const { retainAcknowledgedConnectedMetadataCatalog } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
        if (context.accountLifetime.isCurrent()) retainAcknowledgedConnectedMetadataCatalog(context.accountLifetime.scope);
    } catch { /* Projection failure does not erase a durable receipt. */ }
}
async function publishReceipt(context: ConnectedMetadataAccountContext): Promise<void> {
    try {
        const { invalidateConnectedMetadataCatalogAfterAcknowledgedMutation } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
        fireAndForget(invalidateConnectedMetadataCatalogAfterAcknowledgedMutation(context.accountLifetime.scope, context.assertAccountCurrent),
            { tag: 'connectedMetadataCatalog.afterAcknowledgedMutation' });
    } catch { /* Projection failure does not erase a durable receipt. */ }
}
export async function setConnectedLabelInContext(context: ConnectedMetadataAccountContext,
    input: Readonly<{ subject: QualifiedConnectedEntityRef; label: string | null }>, signal?: AbortSignal): Promise<void> {
    if (input.label !== null) {
        const inventory = await readInventory(context);
        if (!inventory.entities.some(subject => connectedEntitySubjectKeyV1(subject) === connectedEntitySubjectKeyV1(input.subject))) {
            throw new ConnectedMetadataRowOperationError('connected_metadata_subject_not_owned');
        }
    }
    const catalog = await readForMutation(context, 'presentation', signal);
    if (catalog.presentation.status !== 'ready') throw new ConnectedMetadataRowOperationError('incomplete-catalog');
    requireUpdated(await writePresentation(context, { expectedRevision: catalog.presentation.revision,
        record: applyConnectedPresentationMutationV1({ v: 1, entries: [...catalog.presentation.entries] }, input) }, signal));
    await retainReceipt(context);
}
export async function setConnectedSubscriptionPriceInContext(context: ConnectedMetadataAccountContext,
    input: Readonly<{ account: import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence').QualifiedConnectedAccountRef;
        price: Omit<import('@happier-dev/protocol/connect/accountSubscription').ProviderAccountSubscriptionMonthlyPriceV1, 'enteredAtMs'> | null }>,
    signal?: AbortSignal): Promise<void> {
    const profile = await readConnectedMetadataProfileInContext(context);
    const subject = { kind: 'account' as const, account: input.account };
    if (profile.connectedAccountsV4.filter(account => connectedEntitySubjectKeyV1({ kind: 'account', account: account.ref })
        === connectedEntitySubjectKeyV1(subject)).length !== 1) {
        throw new ConnectedMetadataRowOperationError('connected_metadata_subject_not_owned');
    }
    const catalog = await readForMutation(context, 'presentation', signal);
    if (catalog.presentation.status !== 'ready') throw new ConnectedMetadataRowOperationError('incomplete-catalog');
    requireUpdated(await writePresentation(context, { expectedRevision: catalog.presentation.revision,
        record: applyConnectedSubscriptionPriceMutationV1({ v: 1, entries: [...catalog.presentation.entries] }, {
            account: input.account, price: input.price ? { ...input.price, enteredAtMs: Date.now() } : null,
        }) }, signal));
    await retainReceipt(context);
}
export async function setConnectedAcknowledgementInContext(context: ConnectedMetadataAccountContext,
    input: Readonly<{ subject: QualifiedAcknowledgementSubject; acknowledged: boolean | null }>, signal?: AbortSignal): Promise<void> {
    if (input.acknowledged !== null && input.subject.kind === 'adoption') {
        const inventory = await readInventory(context);
        const subject: QualifiedConnectedEntityRef = { kind: 'group', service: input.subject.service, groupId: input.subject.groupId };
        if (!inventory.entities.some(candidate => connectedEntitySubjectKeyV1(candidate) === connectedEntitySubjectKeyV1(subject))) {
            throw new ConnectedMetadataRowOperationError('connected_metadata_subject_not_owned');
        }
    }
    const catalog = await readForMutation(context, 'acknowledgements', signal);
    if (catalog.acknowledgements.status !== 'ready') throw new ConnectedMetadataRowOperationError('incomplete-catalog');
    requireUpdated(await writeAcknowledgements(context, { expectedRevision: catalog.acknowledgements.revision,
        record: applyConnectedAcknowledgementMutationV1({ v: 1, entries: [...catalog.acknowledgements.entries] }, input) }, signal));
    await retainReceipt(context);
}
/** Invocation-local capture, not a persisted cleanup ledger or a new authority. */
export type PreparedConnectedMetadataCleanup = Readonly<{
    subjectKey: string;
    source?: Readonly<{ originalRaw: Readonly<Record<string, unknown>>; raw: Readonly<Record<string, unknown>>;
        version: number; mode: 'plain' | 'e2ee'; incomplete: boolean }>;
    failure?: unknown;
}>;
export async function prepareConnectedMetadataCleanupInContext(context: ConnectedMetadataAccountContext,
    subject: QualifiedConnectedEntityRef, signal?: AbortSignal): Promise<PreparedConnectedMetadataCleanup> {
    const subjectKey = connectedEntitySubjectKeyV1(subject);
    try {
        const inventory = await readInventory(context);
        // Establish absent row authority while the subject can still be qualified.
        const catalog = await readConnectedMetadataCatalog(context, signal, undefined, true, true);
        const failure = catalog.cleanup?.status === 'cleanup-pending'
            ? new ConnectedMetadataRowOperationError(catalog.cleanup.reason) : undefined;
        const { mode } = await readCatalogStorage(context, 'fresh-authority', signal);
        const source = await context.readRawSettingsSnapshot();
        context.assertCurrent();
        const next = removeLegacyConnectedMetadataSubjectV1({ raw: source.raw, inventory, subject });
        return { subjectKey, source: { originalRaw: source.raw, raw: next.raw,
            version: source.version, mode, incomplete: next.diagnostics.length > 0 },
            ...(failure ? { failure } : {}) };
    } catch (failure) {
        return { subjectKey, failure };
    }
}
export async function cleanupConnectedMetadataInContext(context: ConnectedMetadataAccountContext,
    subject: QualifiedConnectedEntityRef, signal?: AbortSignal, prepared?: PreparedConnectedMetadataCleanup): Promise<void> {
    // Never seed or requalify historical subjects after their identity disappeared.
    const catalog = await readConnectedMetadataCatalog(context, signal, undefined, false, true);
    const oldPresentation: ConnectedPresentationRecordV1 = { v: 1,
        entries: catalog.presentation.status === 'ready' ? [...catalog.presentation.entries] : [] };
    const oldAcknowledgements: ConnectedAcknowledgementsRecordV1 = { v: 1,
        entries: catalog.acknowledgements.status === 'ready' ? [...catalog.acknowledgements.entries] : [] };
    const next = removeConnectedMetadataSubjectV1({ presentation: oldPresentation, acknowledgements: oldAcknowledgements, subject });
    let presentationRevision = catalog.presentation.status === 'ready' ? catalog.presentation.revision : undefined;
    let acknowledgementsRevision = catalog.acknowledgements.status === 'ready' ? catalog.acknowledgements.revision : undefined;
    let failure: unknown = catalog.presentation.status === 'ready' && catalog.acknowledgements.status === 'ready'
        ? null : new ConnectedMetadataRowOperationError('incomplete-catalog');
    if (catalog.presentation.status === 'ready' && JSON.stringify(next.presentation) !== JSON.stringify(oldPresentation)) {
        try { presentationRevision = requireUpdated(await writePresentation(context,
            { record: next.presentation, expectedRevision: catalog.presentation.revision }, signal)).revision; }
        catch (error) { failure = error; }
    }
    if (catalog.acknowledgements.status === 'ready' && JSON.stringify(next.acknowledgements) !== JSON.stringify(oldAcknowledgements)) {
        try { acknowledgementsRevision = requireUpdated(await writeAcknowledgements(context,
            { record: next.acknowledgements, expectedRevision: catalog.acknowledgements.revision }, signal)).revision; }
        catch (error) { failure ??= error; }
    }
    let settingsChanged = false;
    try {
        if (!prepared || prepared.subjectKey !== connectedEntitySubjectKeyV1(subject)) {
            throw new ConnectedMetadataRowOperationError('connected_metadata_cleanup_not_prepared');
        }
        context.assertCurrent();
        if (prepared.source) {
            const source = prepared.source;
            if (JSON.stringify(source.raw) !== JSON.stringify(source.originalRaw)) {
                await assertModeCurrent(context, source.mode);
                const receipt = await context.mutateRawSettings(() => ({ ...source.raw }), {
                    expectedSettingsVersion: source.version, rebaseOnConflict: false, observeOutcome: true,
                });
                if (receipt.status !== 'applied') throw new ConnectedMetadataRowOperationError(receipt.status, receipt);
                settingsChanged = true;
            }
            if (source.incomplete) throw new ConnectedMetadataRowOperationError('connected_metadata_source_incomplete');
            if (prepared.failure !== undefined) throw prepared.failure;
        } else throw prepared.failure ?? new ConnectedMetadataRowOperationError('connected_metadata_cleanup_not_prepared');
    } catch (error) { failure ??= error; }
    const retained = getConnectedMetadataCatalog(context.accountLifetime.scope);
    if (!failure && !settingsChanged && retained.cleanup?.status !== 'cleanup-pending'
        && presentationRevision !== undefined && retained.presentation.status === 'ready'
        && retained.presentation.revision >= presentationRevision
        && acknowledgementsRevision !== undefined && retained.acknowledgements.status === 'ready'
        && retained.acknowledgements.revision >= acknowledgementsRevision) {
        await retainReceipt(context);
    } else await publishReceipt(context);
    if (failure) throw failure;
}
export function setConnectedLabel(input: Readonly<{ subject: QualifiedConnectedEntityRef; label: string | null }>, scope?: ServerAccountScope): Promise<void> {
    return withAccount(scope, context => setConnectedLabelInContext(context, input));
}
