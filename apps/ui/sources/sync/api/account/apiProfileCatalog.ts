import { createRoleArtifactStoreV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import type { RetainedProfileAttachmentConversionV1 } from '@happier-dev/protocol/profiles/convertRetainedProfileAttachmentsV1';
import { isLaunchUsable, whenLaunchUsable } from '@/boot/launchCurtain';
import {
    PROFILE_ROWS_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileReferenceGuardReadResponseV1Schema, ProfileRowsListResponseV1Schema,
    ProfileRowMutationResponseV1Schema, ProfileRowMutationV1Schema, sealProfileRecordContentV1, ProfileSecretPromotionRequiredError,
    parseProfileRecordForMutationV1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowReadWithTransferV1Schema,
    type ProfileRecordV1, type ProfileRowMutationV1, type ProfileRowsListResponseV1,
} from '@happier-dev/protocol/profiles/profileRecordV1';
import { loadProfileCatalogV1, openActiveProfileCatalogRecordV1, type ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy, ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { isLegacyProfileSourcePreservingCloneV1, loadAiLaunchProfileArtifacts, readAiLaunchProfileEnabledV1, removeProfilePreferenceReferencesV1, readLegacyProfileRecordsV1,
    readAiLaunchProfileRecords, resolveProfileCatalogAuthorityV1, readEffectiveProfileSecretBindingsV1,
    type AiLaunchProfile, type AiLaunchProfileReadDiagnostic, type LegacyProfileRecordPreparationV1 } from '@happier-dev/protocol/profiles/read';
import { prepareBuiltinProfileAttachmentV1, readAdmittedProfileRecordV1 } from '@happier-dev/protocol/profiles/profileOperations';
import { transferLegacyProfilesV1, cleanupTransferredProfileSourcesV1,
    type LegacyProfileTransferResultV1, type ProfileTransferSourceCleanupResultV1 } from '@happier-dev/protocol/profiles/transferLegacyProfilesV1';
import { normalizeAccountSettingsHistoryAfterTransfer } from '@/sync/engine/settings/accountSettingsHistoryRestore';
import { readCurrentAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { sealAccountSettingsCleanup } from '@/sync/engine/settings/sealAccountSettingsCleanup';
import { parseSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { readSavedSecretCatalogMetadataInContext } from './apiSavedSecretCatalog';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { getStorage } from '@/sync/domains/state/storageStore';
import { applyAcknowledgedProfileRecord } from '@/sync/store/settings/profileCatalogSnapshot';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { readCatalogStackSkillHeaders } from './readCatalogStackSkillHeaders';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema, ProfileTransferMutationV1Schema,
    ProfileTransferMutationResponseV1Schema, assertProfileTransferContentForModeV1,
    type ProfileTransferMutationV1, type ProfileTransferMutationResponseV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { readUiVisibleProfileCatalogSnapshot, readUiSelectedProfileCatalogProfile } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { readAuthoringMemoryLastUsedProfileInContext } from './apiAuthoringMemory';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { prepareLegacyProfileMigrationSource } from '@/providers/rpc/client';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForServerAccount,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

const PROFILE_ROWS_CACHE_NAMESPACE = 'profile-rows';

export type ProfileRowMutationResponseV1 = ReturnType<typeof ProfileRowMutationResponseV1Schema.parse>;

export class ProfileRowOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) {
        super(code);
        this.name = 'ProfileRowOperationError';
    }
}

export type ProfileAccountContext = Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>;

export async function admitProfileAccount<T>(context: ProfileAccountContext,
    operation: (context: ProfileAccountContext, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory?: ReadAccountScopedPredecessorHistory) => Promise<T>,
    usage: 'identity' | 'fresh-authority' = 'fresh-authority'): Promise<T> {
    const { encryption } = await context.resolveAccountEncryption();
    // This admission also serves transfer/skill-migration writers. Those paths
    // must not replace their sealing authority with an observed socket identity.
    const storage = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage });
    context.assertCurrent();
    return operation(context, storage.mode, storage.material, storage.writePolicy, storage.mode === 'e2ee' ? storage.readPredecessorHistory : undefined);
}

/** The incumbent Action context captures Home, Account, credential and key lifetime once. */
export async function withProfileAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    operation: (context: ProfileAccountContext, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory?: ReadAccountScopedPredecessorHistory) => Promise<T>,
    usage: 'identity' | 'fresh-authority' = 'fresh-authority'): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope.serverId, signal);
    try {
        if (context.accountId !== scope.accountId) throw new ProfileRowOperationError('scope-retired');
        return await admitProfileAccount(context, operation, usage);
    } finally {
        context.dispose();
    }
}

async function readResponse(context: ProfileAccountContext, path: string, signal?: AbortSignal): Promise<unknown> {
    const scope = resolveHttpConditionalScope({
        namespace: PROFILE_ROWS_CACHE_NAMESPACE,
        token: context.credentials.token,
        credentials: context.credentials,
        serverId: context.serverId,
        accountId: context.accountId,
        endpointUrl: context.endpointUrl,
        request: context.request,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, path);
    const value = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal) => {
        const cached = readConditionalHttpCache<unknown>(cacheKey);
        const response = await context.request(path, {
            method: 'GET',
            ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
            signal: sharedSignal,
        }, { retry: 'none' });
        if (response.status === 304 && cached) {
            return cached.value;
        }
        if (response.status === 401) {
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new ProfileRowOperationError('unauthorized');
        }
        if (response.status === 403) {
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new ProfileRowOperationError('forbidden');
        }
        if (response.status === 404) {
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new ProfileRowOperationError('unsupported');
        }
        if (response.status >= 500 || response.status === 408 || response.status === 429) throw new ProfileRowOperationError('unreachable');
        const json: unknown = await response.json();
        const etag = response.headers?.get?.('etag')?.trim();
        writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: json } : null);
        return json;
    }, signal);
    context.assertCurrent();
    return value;
}

function prepareProfileAttachmentConversion(context: ProfileAccountContext, signal?: AbortSignal): RetainedProfileAttachmentConversionV1 {
    return { accountId: context.accountId, artifactStore: createRoleArtifactStoreV1(context.workflowArtifacts), signal,
        readArtifactHeaders: refs => readCatalogStackSkillHeaders(context, refs, signal),
    };
}

/** Full opened inventory; partial data can be displayed but cannot authorize a write or conversion. */
async function readCapturedProfileCatalog(context: ProfileAccountContext, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null,
    readPredecessorHistory: ReadAccountScopedPredecessorHistory | undefined, signal?: AbortSignal, readSource?: () => Promise<unknown>, onPage?: (page: ProfileRowsListResponseV1) => void,
    migrateSkills = false, disclosure: 'final' | 'projection' = 'final',
    beforeSkillMigration?: (catalog: Extract<ProfileCatalogSnapshotV1, { status: 'partial' }>) => Promise<boolean>): Promise<ProfileCatalogSnapshotV1> {
    const catalog = await loadProfileCatalogV1({ mode, material, readPredecessorHistory, signal,
        ...(readSource ? { readSource } : {}),
        ...(migrateSkills ? { attachmentMigration: {
            ...prepareProfileAttachmentConversion(context, signal),
            beforeWrite: beforeSkillMigration,
            writeRecord: async (record: ProfileRecordV1, expectedRevision: number) => {
                // A descriptive read becomes a migration write only here.
                return await admitProfileAccount(context, async (captured, currentMode, currentMaterial, writePolicy, readPredecessorHistory) => {
                    if (currentMode !== mode) return { status: 'unavailable' as const };
                    const written = await writeCapturedProfileRecord(captured, currentMode, currentMaterial, writePolicy, readPredecessorHistory,
                        { record, expectedRevision, operation: 'update' }, signal);
                    return written.status === 'updated' ? { status: 'updated' as const, revision: written.revision }
                        : { status: written.status === 'conflict' ? 'conflict' as const : 'unavailable' as const };
                });
            },
        } } : {}),
        readPage: async cursor => {
            const page = ProfileRowsListResponseV1Schema.parse(await readResponse(context,
                `${PROFILE_ROWS_ROUTE_V1}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, signal));
            // Exact row readback consumers observe the same page the canonical
            // loader admits; this observation alone is never a complete census.
            onPage?.(page);
            return page;
        },
        readReferenceGuard: async () => ProfileReferenceGuardReadResponseV1Schema.parse(await readResponse(context,
            PROFILE_REFERENCE_GUARD_ROUTE_V1, signal)),
        readTransfer: async () => ProfileTransferRowReadResponseV1Schema.parse(await readResponse(context,
            PROFILE_TRANSFER_ROUTE_V1, signal)),
    });
    // Projection keeps these rows private until its own final check after Artifact opening.
    if (disclosure === 'projection') return catalog;
    const { encryption } = await context.resolveAccountEncryption();
    const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
    context.assertCurrent();
    return current.mode === mode ? catalog : { status: 'unavailable', reason: 'account-mode-mismatch' };
}
function catalogFailure(error: unknown, signal?: AbortSignal): ProfileCatalogSnapshotV1 {
    return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
}
export async function readProfileCatalog(scope: ServerAccountScope, signal?: AbortSignal): Promise<ProfileCatalogSnapshotV1> {
    try {
        return await withProfileAccount(scope, signal, async (context, mode, material, _writePolicy, readPredecessorHistory) => {
            const catalog = await readCapturedProfileCatalog(context, mode, material, readPredecessorHistory, signal);
            context.assertCurrent();
            return catalog;
        }, 'identity');
    } catch (error) {
        return catalogFailure(error, signal);
    }
}

export type ProfileCatalogProjection = Readonly<{
    catalog: ProfileCatalogSnapshotV1;
    artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
    source: 'destination' | 'legacy' | null;
    legacyProfiles?: readonly AiLaunchProfile[];
    legacyDiagnostics?: readonly (AiLaunchProfileReadDiagnostic | LegacyProfileRecordPreparationV1['diagnostics'][number])[];
    transfer?: LegacyProfileTransferResultV1;
    cleanup?: ProfileTransferSourceCleanupResultV1;
}>;
/** UI projection loads granted Artifacts at the very same captured Home, never the focused store. */
type ProfileReadPublication = Readonly<{
    onReady?: (projection: ProfileCatalogProjection, isAccountCurrent: () => boolean) => void;
    hasPendingCleanup?: () => boolean;
    deferCleanup?: boolean;
    /** An addressed Start can lend the selected Machine to legacy source preparation. */
    legacySourceMachineId?: string;
    /** Definition-only operations do not consume or migrate private runtime attachments. */
    migrateSkills?: boolean;
}>;
export async function readProfileCatalogProjection(scope: ServerAccountScope, signal?: AbortSignal,
    publication?: ProfileReadPublication): Promise<ProfileCatalogProjection> {
    try {
        return await withProfileAccount(scope, signal, (context, mode, material, _writePolicy, readPredecessorHistory) => readCapturedProfileCatalogProjection(context, mode, material, readPredecessorHistory, signal, publication), 'identity');
    } catch (error) { return { catalog: catalogFailure(error, signal), artifactsById: new Map(), source: null }; }
}
async function readCapturedProfileCatalogProjection(context: ProfileAccountContext, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null,
    readPredecessorHistory: ReadAccountScopedPredecessorHistory | undefined, signal?: AbortSignal, publication?: ProfileReadPublication): Promise<ProfileCatalogProjection> {
    const migrateSkills = publication?.migrateSkills !== false;
    const beforeSkillMigration = publication?.onReady && !isLaunchUsable()
        ? async (catalog: Extract<ProfileCatalogSnapshotV1, { status: 'partial' }>) => {
            if (isLaunchUsable()) return true;
            const { read, readMany } = context.workflowArtifacts;
            const artifactsById = await loadAiLaunchProfileArtifacts(catalog.records.map(row => row.record), { read, readMany }, signal);
            const { encryption } = await context.resolveAccountEncryption();
            const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
            context.assertCurrent();
            if (current.mode !== mode) return false;
            const pending = publication.hasPendingCleanup?.();
            publication.onReady?.({ catalog, artifactsById, source: catalog.source ?? null }, context.accountLifetime.isCurrent);
            if (pending) return false;
            await whenLaunchUsable();
            throwIfAborted(signal);
            context.assertCurrent();
            return true;
        } : undefined;
    const capturedSource: { baseline: Awaited<ReturnType<typeof readProfileTransferSourceInContext>> | null } = { baseline: null };
    let catalog = await readCapturedProfileCatalog(context, mode, material, readPredecessorHistory, signal, async () => {
        capturedSource.baseline = await readProfileTransferSourceInContext(context, 'identity');
        return capturedSource.baseline.source.raw;
    }, undefined, migrateSkills, 'projection', beforeSkillMigration);
    if (catalog.status !== 'ready' && catalog.status !== 'partial') return { catalog, artifactsById: new Map(), source: null };
    // An opened active control is destination authority even when stale source roots remain.
    // Every other case needs the genuine baseline; row presence never decides the source.
    if (!catalog.source) return { catalog: { status: 'unavailable', reason: 'invalid-stored-content' }, artifactsById: new Map(), source: null };
    const baseline = capturedSource.baseline;
    let source = catalog.source;
    const references = [...catalog.records.map(row => row.record),
        ...(source === 'legacy' && Array.isArray(baseline?.source.raw.profiles) ? baseline.source.raw.profiles : [])];
    const artifactsById = await loadAiLaunchProfileArtifacts(references, context.workflowArtifacts, signal);
    context.assertCurrent();
    let transfer: LegacyProfileTransferResultV1 | undefined;
    let cleanup: ProfileTransferSourceCleanupResultV1 | undefined;
    const project = async (): Promise<ProfileCatalogProjection> => {
        const { encryption } = await context.resolveAccountEncryption();
        const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
        context.assertCurrent();
        if (current.mode !== mode) return { catalog: { status: 'unavailable', reason: 'account-mode-mismatch' }, artifactsById: new Map(), source: null };
        if (catalog.status !== 'ready' && catalog.status !== 'partial') return { catalog, artifactsById: new Map(), source: null };
        const openedLegacy = source === 'legacy' && baseline ? readLegacyProfileRecordsV1(baseline.source.raw, { artifactsById }) : null;
        const legacy = openedLegacy ? readAiLaunchProfileRecords(openedLegacy.records, { artifactsById, includeShared: true }) : null;
        return { catalog: { ...catalog, source }, artifactsById, source,
            ...(legacy && openedLegacy ? { legacyProfiles: legacy.entries.flatMap(entry => entry.kind === 'opaque' ? [] : [entry.profile]),
                legacyDiagnostics: [...openedLegacy.diagnostics, ...legacy.diagnostics] } : {}),
            ...(transfer ? { transfer } : {}), ...(cleanup ? { cleanup } : {}) };
    };
    let publishedLegacyBeforeActivation = false;
    if (source === 'legacy' && baseline && catalog.status === 'ready') {
        if (publication?.onReady && !isLaunchUsable()) {
            const hasPendingActivation = publication.hasPendingCleanup?.();
            const projection = await project();
            publication.onReady(projection, context.accountLifetime.isCurrent);
            if (hasPendingActivation || projection.source !== 'legacy') return projection;
            publishedLegacyBeforeActivation = true;
            await whenLaunchUsable();
            context.assertCurrent();
        }
        const legacySourceMachineId = publication?.legacySourceMachineId;
        transfer = await admitProfileAccount(context, async (_captured, writeMode, writeMaterial, writePolicy, writeHistory) => {
            if (writeMode !== mode) throw new ProfileRowOperationError('account-mode-mismatch');
            return transferLegacyProfilesV1({ source: baseline.source, catalog, artifactsById,
                attachmentConversion: prepareProfileAttachmentConversion(context, signal),
                // Classification and credential promotion belong to the Machine's Provider owner.
                providerContributions: null,
                legacySourcePreparation: legacySourceMachineId ? {
                    prepare: ({ expectedSettingsVersion }) => prepareLegacyProfileMigrationSource({
                        serverId: context.serverId, accountId: context.accountId, signal,
                        request: { machineId: legacySourceMachineId, expectedSettingsVersion },
                    }),
                    reloadSource: async () => (await readProfileTransferSourceInContext(context)).source,
                } : undefined,
                homeServerId: context.serverId, mode: writeMode, material: writeMaterial, writePolicy, assertCurrent: context.assertCurrent, signal, randomBytes: getRandomBytes,
                readSavedSecretRevisions: async refs => {
                    const metadata = await readSavedSecretCatalogMetadataInContext(context, signal);
                    context.assertCurrent();
                    if (!metadata.ok) return { status: 'unavailable' };
                    const resourcesByRef = new Map<string, Readonly<{ resourceId: string; revision: number }>>();
                    for (const ref of refs) {
                        const parsed = parseSavedSecretCatalogReferenceV1(ref);
                        const resource = parsed?.kind === 'shared_resource'
                            ? metadata.resources.find(row => row.materialStatus === 'ready' && row.ref === ref) : undefined;
                        if (!parsed || parsed.kind !== 'shared_resource' || !resource || resource.materialStatus !== 'ready'
                            || !resource.capabilities.use || resource.revision === null) return { status: 'partial' };
                        resourcesByRef.set(ref, { resourceId: parsed.id, revision: resource.revision });
                    }
                    return { status: 'ready', resourcesByRef };
                },
                readArtifactRevisions: async ids => {
                    const resourcesByRef = new Map<string, Readonly<{ headerVersion: number; bodyVersion: number }>>();
                    for (const id of ids) {
                        // Definition bodies were already authorized at this exact composite version.
                        const artifact = artifactsById.get(id) ?? await context.workflowArtifacts.read(id, { signal });
                        context.assertCurrent();
                        if (!artifact?.revision) return { status: 'partial' };
                        resourcesByRef.set(id, artifact.revision);
                    }
                    return { status: 'ready', resourcesByRef };
                },
                mutateTransfer: mutation => mutateProfileTransferInContext(context, mutation, signal),
                reloadCatalog: () => readCapturedProfileCatalog(context, writeMode, writeMaterial, writeHistory, signal),
            });
        });
        context.assertCurrent();
        if (transfer.status === 'active') {
            catalog = await readCapturedProfileCatalog(context, mode, material, readPredecessorHistory, signal, undefined, undefined, migrateSkills, 'projection');
            if (catalog.status !== 'ready' || catalog.control?.record.phase !== 'active'
                || catalog.control.revision !== transfer.revision) return { catalog: { status: 'unavailable', reason: 'reference-conflict' }, artifactsById: new Map(), source: null };
            source = resolveProfileCatalogAuthorityV1({ rawSettings: undefined, control: catalog.control.record });
        }
    }
    // Resume pending source/history cleanup on later demand too. Destination edits
    // do not undo historical activation; the shared owner never rewrites those rows.
    if ((catalog.status === 'ready' || catalog.status === 'partial') && catalog.control?.record.phase === 'active') {
        if (publication?.onReady && !publishedLegacyBeforeActivation) publication.onReady(await project(), context.accountLifetime.isCurrent);
        if (!publication?.deferCleanup && !publication?.hasPendingCleanup?.()) cleanup = await cleanupTransferredProfileSourcesV1({ control: catalog.control, assertCurrent: context.assertCurrent, signal,
            reloadCatalog: () => readCapturedProfileCatalog(context, mode, material, readPredecessorHistory, signal),
            readSource: async () => (await readProfileTransferSourceInContext(context)).source,
            replaceSource: input => context.mutateRawSettings(() => ({ ...input.raw }), {
                expectedSettingsVersion: input.expectedVersion, expectedProfileTransferRevision: input.expectedProfileTransferRevision,
                rebaseOnConflict: false, observeOutcome: true,
            }),
            normalizeHistory: async input => {
                const { encryption } = await context.resolveAccountEncryption();
                return normalizeAccountSettingsHistoryAfterTransfer({ credentials: context.credentials, encryption,
                    settingsScope: { serverId: context.serverId, accountId: context.accountId },
                    destinationAuthority: { activeTransferredRoots: input.activeTransferredRoots },
                    expectedProfileTransferRevision: input.expectedProfileTransferRevision,
                    requestContext: { request: context.request, isCurrent: () => context.accountLifetime.isCurrent() } });
            },
        });
    }
    const projection = await project();
    // Native/inactive and retained predecessor reads have no cleanup phase,
    // but still carry the same captured Account guard as early active reads.
    if ((catalog.status === 'ready' || catalog.status === 'partial') && catalog.control?.record.phase !== 'active') {
        publication?.onReady?.(projection, context.accountLifetime.isCurrent);
    }
    return projection;
}

async function mutateWithContext(context: ProfileAccountContext, mutation: ProfileRowMutationV1, signal?: AbortSignal,
    admittedRecord?: ProfileRecordV1 | null): Promise<ProfileRowMutationResponseV1> {
    const input = ProfileRowMutationV1Schema.parse(mutation);
    const result = await requestProfileMutation(context, PROFILE_RECORDS_ROUTE_V1, input,
        value => { const parsed = ProfileRowMutationResponseV1Schema.safeParse(value); return parsed.success ? parsed.data : null; }, signal);
    if (result.status === 'updated' && admittedRecord !== undefined) {
        applyAcknowledgedProfileRecord(context.accountLifetime.scope,
            { id: input.id, revision: result.revision, record: admittedRecord, referenceGuardRevision: result.referenceGuardRevision }, context.accountLifetime.isCurrent());
    }
    if (result.status === 'updated' && input.settingsCleanup && context.accountLifetime.isCurrent()
        && areAccountSettingsScopesEqual(getStorage().getState().settingsScope, context.accountLifetime.scope)) {
        try {
            fireAndForget(getSyncSingleton().refreshAccountSettingsFromServer(input.settingsCleanup.expectedSettingsVersion + 1,
                context.accountLifetime.scope), { tag: 'profileCatalog.afterAcknowledgedSettingsCleanup' });
        } catch {
            // A source reload failure cannot retract the durable transaction ACK.
        }
    }
    return result;
}
async function requestProfileMutation<T>(context: ProfileAccountContext, path: string, input: unknown,
    parse: (value: unknown) => T | null, signal?: AbortSignal): Promise<T> {
    context.assertCurrent();
    const invalidate = () => invalidateConditionalHttpCacheForServerAccount(
        PROFILE_ROWS_CACHE_NAMESPACE,
        context.serverId,
        context.accountId,
    );
    invalidate();
    let response: Response;
    try {
        response = await context.request(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
        }, { retry: 'none' });
    } catch (error) {
        invalidate();
        const outcome = classifyHttpMutationRequestFailure({ error, issued: true, signal });
        throw new ProfileRowOperationError(outcome === 'not_dispatched' ? 'unreachable' : outcome, error);
    }
    invalidate();
    const parsed = parse(await response.json().catch(() => null));
    if (parsed === null) throw new ProfileRowOperationError(response.ok ? 'outcome_unknown' : `profile_row_http_${response.status}`);
    return parsed;
}

/** Transfer orchestration owns the proof; this owner admits and dispatches the actual Account carrier. */
export function mutateProfileTransferInContext(context: ProfileAccountContext, mutation: ProfileTransferMutationV1,
    signal?: AbortSignal): Promise<ProfileTransferMutationResponseV1> {
    return admitProfileAccount(context, (captured, mode) => {
        const input = ProfileTransferMutationV1Schema.parse(mutation);
        assertProfileTransferContentForModeV1(input.content, mode);
        return requestProfileMutation(captured, PROFILE_TRANSFER_ROUTE_V1, input,
            value => { const parsed = ProfileTransferMutationResponseV1Schema.safeParse(value); return parsed.success ? parsed.data : null; }, signal);
    });
}

/** Authority reads stay genuine HTTP; initial discovery may borrow both identity and Sync's current document before later admission. */
export function readProfileTransferSourceInContext(context: ProfileAccountContext,
    usage: 'identity' | 'fresh-authority' = 'fresh-authority'): Promise<Readonly<{
    source: Readonly<{ raw: Readonly<Record<string, unknown>>; version: number }>;
    mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null;
}>> {
    return admitProfileAccount(context, async (captured, mode, material) => {
        const readBaseline = async () => {
            const { encryption } = await captured.resolveAccountEncryption();
            const baseline = await readAccountSettingsBaseline({ credentials: captured.credentials, encryption, accountMode: mode,
                request: (path, init) => captured.request(path, init, { retry: 'none' }) });
            return { raw: baseline.raw ?? {}, version: baseline.version };
        };
        // Only a passive discovery read may borrow Sync's document; transactions keep a genuine read.
        const source = usage === 'identity'
            ? await readCurrentAccountSettingsRawSnapshot({ serverId: captured.serverId, accountId: captured.accountId },
                { credentials: captured.credentials, request: captured.request, readBaseline })
            : await readBaseline();
        captured.assertCurrent();
        return { source: { raw: source.raw, version: source.version }, mode, material };
    }, usage);
}

/** For composite resource operations whose canonical owner already sealed its row change. */
export async function mutateProfileRow(scope: ServerAccountScope, mutation: ProfileRowMutationV1, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    return withProfileAccount(scope, signal, context => mutateWithContext(context, mutation, signal));
}

/** Actions reuse their admitted context; this never acquires a second Home or credential capture. */
export async function readProfileCatalogInContext(context: ProfileAccountContext, signal?: AbortSignal,
    options?: Readonly<{ readSourceBaseline?: true; onPage?: (page: ProfileRowsListResponseV1) => void }>): Promise<ProfileCatalogSnapshotV1> {
    try { return await admitProfileAccount(context, (captured, mode, material, _writePolicy, readPredecessorHistory) => readCapturedProfileCatalog(captured, mode, material, readPredecessorHistory, signal,
        options?.readSourceBaseline ? async () => (await readProfileTransferSourceInContext(captured)).source.raw : undefined, options?.onPage), 'identity'); }
    catch (error) { return catalogFailure(error, signal); }
}
export async function readProfileCatalogProjectionInContext(context: ProfileAccountContext, signal?: AbortSignal,
    options?: Pick<ProfileReadPublication, 'deferCleanup' | 'legacySourceMachineId' | 'migrateSkills'>): Promise<ProfileCatalogProjection> {
    try { return await admitProfileAccount(context, (captured, mode, material, _writePolicy, readPredecessorHistory) => readCapturedProfileCatalogProjection(captured, mode, material, readPredecessorHistory, signal, options), 'identity'); }
    catch (error) { return { catalog: catalogFailure(error, signal), artifactsById: new Map(), source: null }; }
}

/** Captured-Account selection shares visibility and enablement; memory is consumed only for a hidden selection. */
export async function captureAddressedActiveProfileRecordInContext(context: ProfileAccountContext, id: string, signal?: AbortSignal) {
    return admitProfileAccount(context, async (captured, mode, material, _writePolicy, readPredecessorHistory) => {
        const response = await captured.request(PROFILE_RECORD_READ_ROUTE_V1, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, includeTransferControl: true }), signal,
        }, { retry: 'none' });
        captured.assertCurrent();
        if (response.status === 400 || response.status === 404) return null;
        if (!response.ok) throw new ProfileRowOperationError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : 'unreachable');
        const opened = await openActiveProfileCatalogRecordV1({ id, mode, material, readPredecessorHistory,
            capture: ProfileRowReadWithTransferV1Schema.parse(await response.json()) });
        captured.assertCurrent();
        if (opened.status === 'catalog-required') return null;
        if (opened.status === 'opened' && opened.row.record.promptStack.some(entry => entry.enabled && entry.skillMigrationV1 !== true)) return null;
        return opened;
    }, 'identity');
}

export async function readAddressedActiveProfileInContext(context: ProfileAccountContext, id: string, signal?: AbortSignal) {
    const opened = await captureAddressedActiveProfileRecordInContext(context, id, signal);
    if (!opened || opened.status === 'unavailable') return opened;
    const { read, readMany } = context.workflowArtifacts;
    const artifacts = await loadAiLaunchProfileArtifacts([opened.row.record], { read, readMany }, signal);
    context.assertCurrent();
    return readAdmittedProfileRecordV1(opened.row, artifacts);
}

export async function readSelectedProfileCatalogProfileInContext(context: ProfileAccountContext, profileId: string,
    options: Readonly<{ signal?: AbortSignal; assertCurrent?: () => void }> = {}): Promise<AiLaunchProfile | null> {
    const assertCurrent = options.assertCurrent ?? (() => { throwIfAborted(options.signal); context.assertCurrent(); });
    const addressed = await readAddressedActiveProfileInContext(context, profileId, options.signal);
    assertCurrent();
    if (addressed) {
        return addressed.status === 'present' && readAiLaunchProfileEnabledV1(addressed.profile, {}) ? addressed.profile : null;
    }
    const profile = await readProfileCatalogProjectionInContext(context, options.signal);
    assertCurrent();
    let rawSettings = await context.readRawSettings();
    assertCurrent();
    let admitted = readUiVisibleProfileCatalogSnapshot(profile, rawSettings, { lastUsedProfile: null });
    if (!admitted.available || admitted.unreadableCount > 0) return null;
    let selected = readUiSelectedProfileCatalogProfile(admitted, rawSettings, profileId);
    if (!selected && !admitted.profiles.some(candidate => candidate.id === profileId)) {
        const lastUsedProfile = await readAuthoringMemoryLastUsedProfileInContext(context, options.signal);
        rawSettings = await context.readRawSettings();
        assertCurrent();
        admitted = readUiVisibleProfileCatalogSnapshot(profile, rawSettings, { lastUsedProfile });
        selected = readUiSelectedProfileCatalogProfile(admitted, rawSettings, profileId);
    }
    return selected;
}
export function mutateProfileRowInContext(context: ProfileAccountContext, mutation: ProfileRowMutationV1, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    return admitProfileAccount(context, captured => mutateWithContext(captured, mutation, signal));
}

type ProfileWriteInput = Readonly<{ record: ProfileRecordV1; expectedRevision: number | 'absent'; operation: Exclude<ProfileRowMutationV1['operation'], 'remove' | 'import'>;
    expectedArtifactRevision?: ArtifactRevisionV1;
    savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions']; legacyCloneSource?: ProfileRowMutationV1['legacyCloneSource']; }>;
type ProfileSealInput = Omit<ProfileWriteInput, 'operation'> & Readonly<{
    operation: Exclude<ProfileRowMutationV1['operation'], 'remove'>;
    settingsCleanup?: ProfileRowMutationV1['settingsCleanup'];
}>;
function readProfileMutationReferences(record: ProfileRecordV1, artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>) {
    const bindings = readEffectiveProfileSecretBindingsV1(record, { artifactsById });
    if (!bindings) throw new ProfileRowOperationError('invalid-reference');
    const referencedSavedSecretIds = [...new Set(Object.values(bindings))];
    if (record.definition.kind !== 'artifact') return { referencedSavedSecretIds, artifactRevision: null };
    const artifactId = record.definition.artifactId;
    const resource = artifactsById.get(artifactId);
    if (!resource?.revision) throw new ProfileRowOperationError('invalid-reference');
    return { referencedSavedSecretIds, artifactRevision: { artifactId,
        headerVersion: resource.revision.headerVersion, bodyVersion: resource.revision.bodyVersion } };
}
type ProfileMutationReferences = ReturnType<typeof readProfileMutationReferences>;
async function writeCapturedProfileRecord(context: ProfileAccountContext, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null,
    writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory: ReadAccountScopedPredecessorHistory | undefined, input: ProfileWriteInput, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    let record = input.record;
    let settingsCleanup: ProfileRowMutationV1['settingsCleanup'];
    if (input.operation === 'clone-legacy') {
        const capture = input.legacyCloneSource;
        if (!capture) throw new ProfileRowOperationError('invalid-reference');
        const catalog = await readCapturedProfileCatalog(context, mode, material, readPredecessorHistory, signal);
        context.assertCurrent();
        if (catalog.status !== 'ready' || catalog.source !== 'destination') throw new ProfileRowOperationError('invalid-reference');
        const source = catalog.records.find(row => row.record.id === capture.id);
        if (!source || source.revision !== capture.revision) throw new ProfileRowOperationError('reference-conflict');
        const artifactsById = await loadAiLaunchProfileArtifacts([source.record], {
            read: (id, options) => context.workflowArtifacts.read(id, options),
        }, signal);
        context.assertCurrent();
        const artifact = source.record.definition.kind === 'artifact' ? artifactsById.get(source.record.definition.artifactId) : undefined;
        if (source.record.definition.kind === 'artifact' ? (!capture.artifactRevision || !artifact?.revision
            || capture.artifactRevision.artifactId !== artifact.artifactId || capture.artifactRevision.headerVersion !== artifact.revision.headerVersion
            || capture.artifactRevision.bodyVersion !== artifact.revision.bodyVersion) : capture.artifactRevision !== undefined)
            throw new ProfileRowOperationError('reference-conflict');
        if (!isLegacyProfileSourcePreservingCloneV1({ source: source.record, record, artifactsById }))
            throw new ProfileRowOperationError('invalid-reference');
    }
    if (input.operation === 'attach-builtin') {
        const { encryption } = await context.resolveAccountEncryption();
        const baseline = await readAccountSettingsBaseline({ credentials: context.credentials, encryption, accountMode: mode,
            request: (path, init) => context.request(path, { ...init, signal }, { retry: 'none' }) });
        context.assertCurrent();
        const prepared = prepareBuiltinProfileAttachmentV1(record, baseline.raw ?? {});
        record = prepared.record;
        if (mode === 'e2ee' && !material) throw new ProfileRowOperationError('encryption-material-unavailable');
        settingsCleanup = sealAccountSettingsCleanup(mode, material, writePolicy, baseline.version, prepared.nextSettings);
    }
    const artifactsById = record.definition.kind === 'artifact'
        ? await loadAiLaunchProfileArtifacts([record], { read: (id, options) => context.workflowArtifacts.read(id, options) }, signal)
        : new Map<string, ArtifactSharingResourceV1>();
    context.assertCurrent();
    const references = readProfileMutationReferences(record, artifactsById);
    if (input.expectedArtifactRevision && (!references.artifactRevision
        || input.expectedArtifactRevision.headerVersion !== references.artifactRevision.headerVersion
        || input.expectedArtifactRevision.bodyVersion !== references.artifactRevision.bodyVersion))
        throw new ProfileRowOperationError('reference-conflict');
    const savedSecretRevisions = await resolveProfileSecretRevisions(context, [references], input.savedSecretRevisions, false, false, signal);
    return mutateWithContext(context, sealProfileMutation(mode, material, writePolicy, { ...input, record, settingsCleanup, savedSecretRevisions }, references), signal, record);
}
/** The resource catalog owns reference decoding, usability and current revision admission. */
async function resolveProfileSecretRevisions(context: ProfileAccountContext, references: readonly ProfileMutationReferences[],
    capturedRevisions: ProfileRowMutationV1['savedSecretRevisions'], allowCreatedResource: boolean, allowPersonalStaging: boolean,
    signal?: AbortSignal): Promise<NonNullable<ProfileRowMutationV1['savedSecretRevisions']>> {
    const ids = new Set<string>();
    for (const reference of references) for (const ref of reference.referencedSavedSecretIds) {
        const parsed = parseSavedSecretCatalogReferenceV1(ref);
        if (!parsed || (parsed.kind === 'personal' && !allowPersonalStaging)) throw new ProfileRowOperationError('invalid-reference');
        if (parsed.kind === 'shared_resource') ids.add(parsed.id);
    }
    if (ids.size === 0) return [];
    const catalog = await readSavedSecretCatalogMetadataInContext(context, signal);
    context.assertCurrent();
    if (!catalog.ok) throw new ProfileRowOperationError('invalid-reference', catalog.failure);
    const resources = new Map(catalog.resources.flatMap(resource => {
        if (resource.materialStatus !== 'ready') return [];
        const parsed = parseSavedSecretCatalogReferenceV1(resource.ref);
        return parsed?.kind === 'shared_resource' ? [[parsed.id, resource] as const] : [];
    }));
    const overrides = new Map(capturedRevisions?.map(proof => [proof.resourceId, proof.expectedRevision]));
    return [...ids].map(resourceId => {
        const resource = resources.get(resourceId);
        const selected = overrides.get(resourceId);
        if (!resource && allowCreatedResource && selected === 1) return { resourceId, expectedRevision: selected };
        if (!resource || resource.materialStatus !== 'ready' || !resource.capabilities.use
            || resource.revision === null) throw new ProfileRowOperationError('invalid-reference');
        if (selected !== undefined && selected !== resource.revision) throw new ProfileRowOperationError('reference-conflict');
        return { resourceId, expectedRevision: resource.revision };
    });
}
function sealProfileMutation(mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, input: ProfileSealInput,
    references: ProfileMutationReferences): ProfileRowMutationV1 {
    const record = parseProfileRecordForMutationV1({ operation: input.operation, record: input.record });
    let content: ReturnType<typeof sealProfileRecordContentV1>;
    try { content = sealProfileRecordContentV1({ mode, material, writePolicy, record, randomBytes: getRandomBytes }); }
    catch (error) {
        if (error instanceof ProfileSecretPromotionRequiredError) throw new ProfileRowOperationError(error.code, error);
        throw error;
    }
    return ProfileRowMutationV1Schema.parse({
        id: record.id, operation: input.operation, expectedRevision: input.expectedRevision,
        content,
        ...references,
        ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}),
        ...(input.legacyCloneSource ? { legacyCloneSource: input.legacyCloneSource } : {}),
        ...(input.settingsCleanup ? { settingsCleanup: input.settingsCleanup } : {}),
    });
}
/** Resource owners seal their composite row changes through this same captured crypto boundary. */
export function prepareProfileRecordMutationsInContext(context: ProfileAccountContext, input: Readonly<{
    catalog: Extract<ProfileCatalogSnapshotV1, { status: 'ready' }>;
    artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
    records: readonly Readonly<{ record: ProfileRecordV1; revision: number }>[];
    expectedMode: 'plain' | 'e2ee';
    savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions'];
}>): Promise<readonly ProfileRowMutationV1[]> {
    return admitProfileAccount(context, async (captured, mode, material, writePolicy) => {
        if (mode !== input.expectedMode) throw new ProfileRowOperationError('account-mode-mismatch');
        const catalog = input.catalog;
        if (catalog.status !== 'ready' || !catalog.source || (input.records.length > 0 && catalog.referenceGuardRevision === 'absent')
            || (catalog.control && catalog.control.revision !== catalog.controlRevision)
            || (catalog.control?.record.phase === 'active'
                ? catalog.authority !== 'active' || catalog.source !== 'destination'
                : catalog.authority !== 'inactive')
            || (catalog.control?.record.phase === 'prepared' && catalog.source !== 'legacy')) {
            throw new ProfileRowOperationError('invalid-reference');
        }
        const rows = new Map(catalog.records.map(row => [row.record.id, row]));
        for (const { record, revision } of input.records) {
            if (rows.get(record.id)?.revision !== revision) throw new ProfileRowOperationError('reference-conflict');
        }
        const operation = catalog.source === 'legacy' ? 'import' : 'update';
        const rowsWithReferences = input.records.map(row => ({ row, references: readProfileMutationReferences(row.record, input.artifactsById) }));
        const revisions = await resolveProfileSecretRevisions(captured, rowsWithReferences.map(({ references }) => references), input.savedSecretRevisions,
            true, operation === 'import');
        captured.assertCurrent();
        return rowsWithReferences.map(({ row: { record, revision }, references }) => sealProfileMutation(mode, material, writePolicy,
            { record, expectedRevision: revision, operation, savedSecretRevisions: revisions }, references));
    });
}
export function writeProfileRecordInContext(context: ProfileAccountContext, input: ProfileWriteInput, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    return admitProfileAccount(context, (captured, mode, material, writePolicy, readPredecessorHistory) => writeCapturedProfileRecord(captured, mode, material, writePolicy, readPredecessorHistory, input, signal));
}

export async function writeProfileRecord(scope: ServerAccountScope, input: ProfileWriteInput, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    return withProfileAccount(scope, signal, (context, mode, material, writePolicy, readPredecessorHistory) => writeCapturedProfileRecord(context, mode, material, writePolicy, readPredecessorHistory, input, signal));
}

type ProfileDeleteInput = Readonly<{
    id: string; expectedRevision: number; previousDefinition: ProfileRecordV1['definition'];
    settingsCleanup?: ProfileRowMutationV1['settingsCleanup'];
}>;
async function deleteCapturedProfileRecord(context: ProfileAccountContext, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null,
    writePolicy: AdmittedAccountWritePolicy, input: ProfileDeleteInput, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
        let settingsCleanup = input.settingsCleanup;
        if (!settingsCleanup) {
            const { encryption } = await context.resolveAccountEncryption();
            const baseline = await readAccountSettingsBaseline({ credentials: context.credentials, encryption, accountMode: mode,
                request: (path, init) => context.request(path, init, { retry: 'none' }) });
            context.assertCurrent();
            const raw = removeProfilePreferenceReferencesV1(baseline.raw ?? {}, input.id, input.previousDefinition);
            if (JSON.stringify(raw) !== JSON.stringify(baseline.raw ?? {})) {
                settingsCleanup = sealAccountSettingsCleanup(mode, material, writePolicy, baseline.version, raw);
            }
        }
        return mutateWithContext(context, {
            id: input.id, operation: 'remove', expectedRevision: input.expectedRevision, content: null,
            referencedSavedSecretIds: [], ...(settingsCleanup ? { settingsCleanup } : {}),
        }, signal, null);
}
export function deleteProfileRecordInContext(context: ProfileAccountContext, input: ProfileDeleteInput, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    return admitProfileAccount(context, (captured, mode, material, writePolicy) => deleteCapturedProfileRecord(captured, mode, material, writePolicy, input, signal));
}
export function deleteProfileRecord(scope: ServerAccountScope, input: ProfileDeleteInput, signal?: AbortSignal): Promise<ProfileRowMutationResponseV1> {
    return withProfileAccount(scope, signal, (context, mode, material, writePolicy) => deleteCapturedProfileRecord(context, mode, material, writePolicy, input, signal));
}
