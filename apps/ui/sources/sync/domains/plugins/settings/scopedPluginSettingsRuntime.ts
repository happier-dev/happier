import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { eraseAccountSettingsPluginSecretBindings, listUnreferencedPluginCreatedSecretResources, PLUGIN_SECRET_BINDINGS_SETTINGS_KEY } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PluginAccountSettingsMutationResponseV1Schema, PluginAccountSettingsReadResponseV1Schema, PluginAccountSettingsStorageUnavailableV1Schema, PluginAccountSettingsValuesV1Schema, PluginAccountSettingsValuesV1StoredSchema } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedStorageContext, type AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { createSavedSecretResource, deleteSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { withProfileAccount, readProfileTransferSourceInContext } from '@/sync/api/account/apiProfileCatalog';
import { readSavedSecretCatalogInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { runTeamAction } from '@/sync/ops/teams/teamActionClient';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import {
    captureActiveServerAccountScopeLifetime,
    getActiveServerAccountScope,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileLegacyServerIds,
    resolveServerProfileForPortableIdentity,
} from '@/sync/domains/server/serverProfiles';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { serverFetch, type ExpectedActiveServerFetchBasis, type ServerFetch } from '@/sync/http/client';
import { bindAccountEncryptionObservation, captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import {
    machinePluginSecretDelete,
    machinePluginSecretSet,
    machinePluginSecretStatus,
    machinePluginSettingsGet,
    machinePluginSettingsSet,
    watchMachinePluginSettingsChanges,
} from '@/sync/ops/machineContributionRegistryProjection';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import {
    createAccountScopedPluginSettingsTransport,
    createScopedPluginSettingsAdapter,
    withoutScopedPluginSettingsWriteSnapshot,
    type ScopedPluginSettingsAccountRecordBoundary,
    type ScopedPluginSettingsAccountRecordRead,
    type ScopedPluginSettingsAccountRecordWriteResult,
    type ScopedPluginSettingsAccountReadInput,
    type ScopedPluginSettingsAccountTarget,
    type ScopedPluginSettingsAdapter,
    type ScopedPluginSettingsReadInput,
    type ScopedPluginSettingsReadResult,
    type ScopedPluginSettingsWriteInput,
    type ScopedPluginSettingsWriteResult,
    type ScopedPluginSettingsWatch,
    type ScopedPluginSettingsWatchInput,
} from './scopedPluginSettingsAdapter';
import {
    cleanupAccountPluginSecretResources,
    createAccountPluginSecretSettingsAdapter,
    eraseAccountPluginSecretSettingsBindings,
    projectAccountPluginSecretSettingsSnapshot,
    type AccountPluginSecretSettingsBoundary,
    type AccountPluginSecretSettingsEraseResult,
    type AccountPluginSecretSettingsSnapshot,
    type AccountPluginSecretSettingsWriteResult,
} from './scopedPluginAccountSecretSettingsAdapter';
import { publishAcknowledgedScopedPluginSettingsChange, watchActiveScopedPluginSettingsChanges } from './scopedPluginSettingsChangeWatch';
import { createScopedPluginSettingsActionAdapter } from './scopedPluginSettingsActionAdapter';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type ActiveAccountRequestContext = Readonly<{
    target: ScopedPluginSettingsAccountTarget;
    lifetime: ActiveServerAccountScopeLifetime;
    expectedActiveServer: ExpectedActiveServerFetchBasis;
    request: ServerFetch;
    token: string;
    credentials: AuthCredentials;
    encryption: NonNullable<typeof sync.encryption> | null;
}>;

type AccountRecordReadContext = Readonly<{
    request: ServerFetch;
    isCurrent(): boolean;
    readStorage(signal?: AbortSignal): Promise<AccountScopedStorageContext>;
    readConditionalScope(): ResolvedHttpConditionalScope;
}>;

function encodePluginId(pluginId: string): string {
    return encodeURIComponent(pluginId);
}

/**
 * Maps an already-selected device-local profile id to its portable identity.
 * It does not select a profile, invent an identity, or permit an unknown
 * routing id to become Account state.
 */
export function resolveScopedPluginSettingsServerIdentity(
    serverId: string | null | undefined,
): string | null {
    return resolvePortableServerIdentityForRoutingId(serverId);
}

/**
 * The Account route can only serve the currently authenticated Account. A
 * portable target may identify another configured server, but it never causes
 * the UI to route an authenticated request there behind the user's back.
 */
function captureActiveAccountRequestContext(
    target: ScopedPluginSettingsAccountTarget,
): ActiveAccountRequestContext | null {
    const lifetime = captureActiveServerAccountScopeLifetime();
    const snapshot = getActiveServerSnapshot();
    const resolved = resolveServerProfileForPortableIdentity(target.serverIdentityId);
    const credentials = sync.getCredentials();
    if (
        !lifetime
        || resolved.kind !== 'resolved'
        || !areServerProfileIdentifiersEquivalent(resolved.profile.id, snapshot.serverId)
        || !credentials?.token
    ) {
        return null;
    }
    const expectedActiveServer = { serverId: snapshot.serverId, generation: snapshot.generation };
    const request: ServerFetch = (path, init, options) => serverFetch(path, init, {
        ...options, includeAuth: false, retry: 'none', expectedActiveServer,
    });
    const context: ActiveAccountRequestContext = {
        target,
        lifetime,
        expectedActiveServer,
        request,
        token: credentials.token,
        credentials,
        encryption: sync.encryption,
    };
    bindAccountEncryptionObservation(request, captureAccountEncryptionObservationForHome({
        serverId: snapshot.serverId,
        endpointUrl: snapshot.serverUrl,
        credentials,
        isCurrent: () => isCurrent(context),
    }));
    return context;
}

function isCurrent(context: ActiveAccountRequestContext): boolean {
    const snapshot = getActiveServerSnapshot();
    const credentials = sync.getCredentials();
    if (
        !context.lifetime.isCurrent()
        || snapshot.serverId !== context.expectedActiveServer.serverId
        || snapshot.generation !== context.expectedActiveServer.generation
        || credentials?.token !== context.token
    ) {
        return false;
    }
    const resolved = resolveServerProfileForPortableIdentity(context.target.serverIdentityId);
    return resolved.kind === 'resolved'
        && areServerProfileIdentifiersEquivalent(resolved.profile.id, snapshot.serverId);
}

function isExactAccountTarget(
    left: ScopedPluginSettingsAccountTarget,
    right: ScopedPluginSettingsAccountTarget,
): boolean {
    return left.serverIdentityId === right.serverIdentityId;
}

/**
 * Reads the current in-memory winner only after the active Account lifetime,
 * selected portable identity, and persisted Account scope still agree. Raw
 * Settings stay below the Protocol SavedSecret boundary that consumes them.
 */
function readAccountPluginSecretSettingsSnapshot(
    context: ActiveAccountRequestContext,
): AccountPluginSecretSettingsSnapshot | null {
    if (!isCurrent(context)) return null;
    const state = storage.getState();
    const settingsVersion = state.settingsVersion;
    if (
        !areAccountSettingsScopesEqual(state.settingsScope, context.lifetime.scope)
        || typeof settingsVersion !== 'number'
        || !Number.isInteger(settingsVersion)
        || settingsVersion < 0
    ) {
        return null;
    }
    return {
        revision: settingsVersion,
        // The Protocol SavedSecret owner gets the exact Account Settings raw
        // baseline; this module never projects it to a Settings renderer.
        settings: state.settings,
    };
}

function createAccountPluginSecretSettingsBoundary(
    context: ActiveAccountRequestContext,
    signal?: AbortSignal,
): AccountPluginSecretSettingsBoundary {
    const assertCurrent = () => {
        signal?.throwIfAborted();
        if (!isCurrent(context)) throw new Error('plugin_settings_target_not_current');
    };
    return Object.freeze({
        async createResource(input) {
            assertCurrent();
            const result = await createSavedSecretResource({ scope: context.lifetime.scope, name: input.name, kind: 'other', value: input.value,
                accountGrants: [], teamGrants: [], groupGrants: [],
                executeAdmittedMutation: async mutation => { assertCurrent(); return runTeamAction(mutation); } });
            if (!result.ok) throw new Error('plugin_secret_resource_unavailable');
            return result.resourceRef;
        },
        deleteResource: ref => deletePluginCreatedResource(context.lifetime.scope, ref, assertCurrent),
        readSnapshot({ target }) {
            return !signal?.aborted && isExactAccountTarget(target, context.target)
                ? readAccountPluginSecretSettingsSnapshot(context)
                : null;
        },
        async writeOnce(input): Promise<AccountPluginSecretSettingsWriteResult> {
            if (signal?.aborted || !isExactAccountTarget(input.target, context.target) || !isCurrent(context)) {
                return { status: 'unavailable' };
            }
            const controller = new AbortController();
            const abort = () => controller.abort();
            const retirement = context.lifetime.onRetire(abort);
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) abort();
            try {
                if (controller.signal.aborted || !isCurrent(context)) return { status: 'unavailable' };
                const result = await sync.mutateAccountSettingsOnce({
                    signal: controller.signal,
                    expectedSettingsScope: context.lifetime.scope,
                    expectedSettingsVersion: input.expectedRevision,
                    mutate(raw) {
                        if (controller.signal.aborted || !isCurrent(context)) {
                            throw new Error('Account Settings scope changed while mutating a plugin secret');
                        }
                        return { settings: input.mutate(raw), value: null };
                    },
                });
                const snapshot = controller.signal.aborted ? null : readAccountPluginSecretSettingsSnapshot(context);
                if (result.status === 'conflict') {
                    return { status: 'conflict', snapshot };
                }
                if (result.status === 'outcomeUnknown') {
                    const safeSnapshot = result.safeSnapshotVersion === undefined
                        ? null
                        : snapshot?.revision === result.safeSnapshotVersion
                            ? snapshot
                            : null;
                    return { status: 'outcomeUnknown', snapshot: safeSnapshot };
                }
                return {
                    status: 'applied',
                    revision: result.settingsVersion,
                    snapshot: snapshot?.revision === result.settingsVersion ? snapshot : null,
                };
            } catch {
                return { status: 'unavailable' };
            } finally {
                signal?.removeEventListener('abort', abort);
                retirement.dispose();
            }
        },
    });
}

async function deletePluginCreatedResource(scope: ServerAccountScope, reference: string, assertCurrent: () => void): Promise<void> {
    const ref = parseSavedSecretRefV1(reference);
    if (ref.kind !== 'shared_resource') return;
    try {
        assertCurrent();
        await withProfileAccount(scope, undefined, async account => {
            const catalog = await readSavedSecretCatalogInContext(account);
            assertCurrent();
            if (!catalog.ok) throw new Error('plugin_secret_resource_unavailable');
            const resource = catalog.resources.find(row => 'resourceId' in row && row.resourceId === ref.resourceId);
            if (!resource) return;
            if (!('resourceId' in resource) || resource.entry.relationship !== 'owner' || resource.entry.revision === null) {
                throw new Error('plugin_secret_resource_unavailable');
            }
            const source = await readProfileTransferSourceInContext(account);
            assertCurrent();
            const result = await deleteSavedSecretResource({ scope, resourceId: ref.resourceId, expectedRevision: resource.entry.revision,
                expectedSettingsVersion: source.source.version, onlyIfUnshared: true,
                executeAdmittedMutation: async mutation => { assertCurrent(); return runTeamAction(mutation); } });
            if (!result.ok && result.reason !== 'in_use') throw new Error('plugin_secret_resource_cleanup_unavailable');
        });
    } catch (error) {
        // A retired Account cannot authorize cleanup. Preserve the known
        // binding/erase response and leave its private resource with the owner.
        try { assertCurrent(); } catch { return; }
        throw error;
    }
}

/**
 * The single Settings/SavedSecret arm for a user-initiated plugin erase.
 * Callers provide only an already-selected Account target and plugin id; this
 * owner captures the live Account lifetime, performs at most one whole-
 * Settings CAS, and never exposes raw Settings or SavedSecret identifiers.
 */
export async function eraseCurrentAccountPluginSecretBindings(input: Readonly<{
    pluginId: string;
    target: ScopedPluginSettingsAccountTarget;
    signal?: AbortSignal;
    accountContext?: Pick<LazyActionAccountContext, 'serverIdentityId' | 'accountLifetime' | 'assertCurrent' | 'mutateRawSettings'>;
}>): Promise<AccountPluginSecretSettingsEraseResult> {
    const account = input.accountContext;
    if (account) {
        if (input.signal?.aborted || !account.accountLifetime.isCurrent()
            || account.serverIdentityId !== input.target.serverIdentityId) return { status: 'unavailable' };
        try {
            account.assertCurrent();
            let changed = false;
            let resourcesToDelete: readonly string[] = [];
            const result = await account.mutateRawSettings(raw => {
                input.signal?.throwIfAborted();
                account.assertCurrent();
                const erased = eraseAccountSettingsPluginSecretBindings(raw, input.pluginId);
                changed = erased.removedBindingCount > 0;
                resourcesToDelete = listUnreferencedPluginCreatedSecretResources(raw, erased.settings);
                return { ...erased.settings };
            }, { rebaseOnConflict: false, observeOutcome: true });
            if (result.status === 'conflict') return { status: 'conflict' };
            if (result.status === 'outcomeUnknown') return { status: 'outcomeUnknown' };
            const cleanup = await cleanupAccountPluginSecretResources(resourcesToDelete, ref =>
                deletePluginCreatedResource(account.accountLifetime.scope, ref, () => {
                    input.signal?.throwIfAborted();
                    account.assertCurrent();
                }));
            return { status: 'completed', changed, ...cleanup };
        } catch {
            return { status: 'unavailable' };
        }
    }
    const context = captureActiveAccountRequestContext(input.target);
    if (!context) return { status: 'unavailable' };
    return eraseAccountPluginSecretSettingsBindings({
        boundary: createAccountPluginSecretSettingsBoundary(context, input.signal),
        target: input.target,
        pluginId: input.pluginId,
    });
}

const unavailableAccountPluginSecretBoundary: AccountPluginSecretSettingsBoundary = Object.freeze({
    readSnapshot: () => null,
    async writeOnce(): Promise<AccountPluginSecretSettingsWriteResult> {
        return { status: 'unavailable' };
    },
});

const unavailableScopedPluginSettingsWatch: ScopedPluginSettingsWatch = Object.freeze({
    dispose(): void {},
});

function createRuntimeAccountPluginSecretSettingsAdapter(
    input: ScopedPluginSettingsReadInput | ScopedPluginSettingsWriteInput,
): ScopedPluginSettingsAdapter {
    const context = input.target.kind === 'account'
        ? captureActiveAccountRequestContext(input.target)
        : null;
    return createAccountPluginSecretSettingsAdapter(
        context
            ? createAccountPluginSecretSettingsBoundary(context, input.signal)
            : unavailableAccountPluginSecretBoundary,
    );
}

/**
 * Canonical Account-secret reader/writer for declaration-backed plugin
 * Settings. It projects only configured/missing state and delegates binding,
 * CAS, encryption, and persistence to the incumbent Account Settings owners.
 */
/** A retained Account's record wakes from its own Home even while another Home holds focus. */
function watchRetainedAccountSettings(
    input: ScopedPluginSettingsWatchInput & Readonly<{ target: ScopedPluginSettingsAccountTarget }>,
    lifetime: NonNullable<ScopedPluginSettingsWatchInput['accountLifetime']>,
): ScopedPluginSettingsWatch {
    if (resolveScopedPluginSettingsServerIdentity(lifetime.scope.serverId) !== input.target.serverIdentityId) {
        return unavailableScopedPluginSettingsWatch;
    }
    return watchActiveScopedPluginSettingsChanges({
        pluginId: input.pluginId,
        target: input.target,
        lifetime,
        ...(lifetime !== captureActiveServerAccountScopeLifetime() ? { observeHome: true } : {}),
        onInvalidated: input.onInvalidated,
    });
}

const rawScopedPluginAccountSecretSettingsAdapter: ScopedPluginSettingsAdapter = Object.freeze({
    async read(input: ScopedPluginSettingsReadInput): Promise<ScopedPluginSettingsReadResult> {
        const { accountLifetime, signal, target } = input;
        if (!accountLifetime) return createRuntimeAccountPluginSecretSettingsAdapter(input).read(input);
        const unavailable = { status: 'unavailable', reason: 'transport' } as const;
        if (!accountLifetime.isCurrent() || signal?.aborted) return unavailable;
        if (areAccountSettingsScopesEqual(getActiveServerAccountScope(), accountLifetime.scope)) {
            return createRuntimeAccountPluginSecretSettingsAdapter(input).read(input);
        }
        if (input.scope.kind !== 'account' || target.kind !== 'account') return { status: 'unavailable', reason: 'scope-mismatch' };
        try {
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
            try {
                if (account.serverIdentityId !== target.serverIdentityId) return { status: 'unavailable', reason: 'target-mismatch' };
                const { raw, version } = await account.readRawSettingsSnapshot();
                return accountLifetime.isCurrent() && !signal?.aborted
                    ? projectAccountPluginSecretSettingsSnapshot(input, { settings: raw, revision: version })
                    : unavailable;
            } finally {
                account.dispose();
            }
        } catch {
            return unavailable;
        }
    },
    write(input: ScopedPluginSettingsWriteInput): Promise<ScopedPluginSettingsWriteResult> {
        return createRuntimeAccountPluginSecretSettingsAdapter(input).write(input);
    },
    watch(input: ScopedPluginSettingsWatchInput): ScopedPluginSettingsWatch {
        if (input.scope.kind !== 'account' || input.target.kind !== 'account') {
            return unavailableScopedPluginSettingsWatch;
        }
        const lifetime = input.accountLifetime ?? captureActiveAccountRequestContext(input.target)?.lifetime;
        if (!lifetime?.isCurrent() || typeof storage.subscribe !== 'function'
            || resolveScopedPluginSettingsServerIdentity(lifetime.scope.serverId) !== input.target.serverIdentityId) {
            return unavailableScopedPluginSettingsWatch;
        }
        const unsubscribeHome = input.accountLifetime && lifetime !== captureActiveServerAccountScopeLifetime()
            ? subscribeHomeAccountChange(event => {
                if (event.accountSettingsAffects === false || !lifetime.isCurrent()
                    || areAccountSettingsScopesEqual(getActiveServerAccountScope(), lifetime.scope)) return;
                input.onInvalidated();
            }, { serverIds: [lifetime.scope.serverId] })
            : null;
        let disposed = false;
        let unsubscribe: (() => void) | null = null;
        let retirement: Readonly<{ dispose(): void }> | null = null;
        const dispose = () => {
            if (disposed) return;
            disposed = true;
            unsubscribe?.();
            unsubscribe = null;
            unsubscribeHome?.();
            retirement?.dispose();
            retirement = null;
        };
        retirement = lifetime.onRetire(dispose);
        try {
            unsubscribe = storage.subscribe((next) => {
                if (disposed || !lifetime.isCurrent()) return;
                if (!areAccountSettingsScopesEqual(next.settingsScope, lifetime.scope)) return;
                try {
                    input.onInvalidated();
                } catch {
                    // A record subscriber cannot corrupt the canonical Account
                    // Settings store or its captured active lifetime.
                }
            }, { settings: ['secrets', PLUGIN_SECRET_BINDINGS_SETTINGS_KEY] });
        } catch {
            dispose();
            return unavailableScopedPluginSettingsWatch;
        }
        return Object.freeze({ dispose });
    },
});

function requestHeaders(context: ActiveAccountRequestContext): Readonly<Record<string, string>> {
    return {
        Authorization: `Bearer ${context.token}`,
        'Content-Type': 'application/json',
    };
}

function readPluginSettingsAccountStorage(
    context: ActiveAccountRequestContext,
    usage: AccountEncryptionReadUsage,
) {
    return resolveAccountScopedStorageContext(context.credentials, {
        usage, request: context.request, encryption: context.encryption, serverId: context.expectedActiveServer.serverId,
    });
}

async function readAccountRecord(
    input: Readonly<{ pluginId: string; target: ScopedPluginSettingsAccountTarget; signal?: AbortSignal }>,
    context: AccountRecordReadContext | null,
): Promise<ScopedPluginSettingsAccountRecordRead> {
    if (!context?.isCurrent()) return { status: 'unavailable' };
    try {
        const account = await context.readStorage(input.signal);
        if (!context.isCurrent()) return { status: 'unavailable' };
        const path = `/v1/account/plugin-settings/${encodePluginId(input.pluginId)}`;
        const conditionalScope = context.readConditionalScope();
        const conditionalKey = buildHttpConditionalCacheKey(conditionalScope, path);
        const wireData = await runCoalescedConditionalHttpRequest(conditionalKey, async (sharedSignal) => {
            const cached = readConditionalHttpCache<ReturnType<typeof PluginAccountSettingsReadResponseV1Schema.parse>>(conditionalKey);
            const response = await context.request(
                path,
                {
                    method: 'GET',
                    signal: sharedSignal,
                    ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
                },
                { retry: 'none' },
            );
            throwIfAborted(sharedSignal);
            if (response.status === 304 && cached) {
                return cached.value;
            }
            if (!response.ok) {
                if (response.status === 401 || response.status === 403 || response.status === 404) {
                    deleteConditionalHttpCacheEntry(conditionalKey);
                }
                return null;
            }
            const body = await response.json().catch(() => null);
            throwIfAborted(sharedSignal);
            const parsedWire = PluginAccountSettingsReadResponseV1Schema.safeParse(body);
            if (!parsedWire.success) return null;
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(conditionalScope, conditionalKey, etag ? { etag, value: parsedWire.data } : null);
            return parsedWire.data;
        }, input.signal);
        if (!context.isCurrent() || !wireData) return { status: 'unavailable' };
        const parsed = { success: true as const, data: wireData };
        if (parsed.data.status === 'absent') return { status: 'absent' };
        if (parsed.data.status === 'deleted') return { status: 'deleted', revision: parsed.data.revision };
        if (parsed.data.content.t === 'plain') {
            if (account.mode !== 'plain') return { status: 'unavailable' };
            const values = PluginAccountSettingsValuesV1StoredSchema.safeParse(parsed.data.content.v);
            return values.success
                ? { status: 'present', revision: parsed.data.revision, values: values.data.values }
                : { status: 'unavailable' };
        }
        if (account.mode !== 'e2ee') return { status: 'unavailable' };
        const opened = await openAccountScopedBlobCiphertextWithHistory({
            kind: 'plugin_declarative_settings',
            material: account.material,
            ciphertext: parsed.data.content.c,
            readPredecessorHistory: account.readPredecessorHistory,
        });
        if (!context.isCurrent()) return { status: 'unavailable' };
        const values = opened ? PluginAccountSettingsValuesV1StoredSchema.safeParse(opened.value) : null;
        return values?.success
            ? { status: 'present', revision: parsed.data.revision, values: values.data.values }
            : { status: 'unavailable' };
    } catch {
        return { status: 'unavailable' };
    }
}

async function writeAccountRecord(input: Readonly<{
    pluginId: string;
    target: ScopedPluginSettingsAccountTarget;
    expectedRevision: number | 'absent';
    values: Readonly<Record<string, unknown>>;
    isCurrent?: () => boolean;
}>, context: ActiveAccountRequestContext | null): Promise<ScopedPluginSettingsAccountRecordWriteResult> {
    if (!context || !isCurrent(context)) return { status: 'unavailable' };
    let issued = false;
    try {
        const values = PluginAccountSettingsValuesV1Schema.safeParse({ v: 1, values: input.values });
        if (!values.success) return { status: 'unavailable' };
        const account = await readPluginSettingsAccountStorage(context, 'fresh-authority');
        if (!isCurrent(context)) return { status: 'unavailable' };
        const content = account.mode === 'plain'
            ? { t: 'plain' as const, v: values.data }
            : {
                t: 'encrypted' as const,
                c: sealAccountScopedBlobCiphertext({
                    writePolicy: account.writePolicy,
                    kind: 'plugin_declarative_settings',
                    material: account.material,
                    payload: values.data,
                    randomBytes: getRandomBytes,
                }),
            };
        const body = JSON.stringify({ expectedRevision: input.expectedRevision, content });
        if (!isCurrent(context) || (input.isCurrent && !input.isCurrent())) return { status: 'unavailable' };
        issued = true;
        const response = await serverFetch(
            `/v1/account/plugin-settings/${encodePluginId(input.pluginId)}`,
            {
                method: 'POST',
                headers: requestHeaders(context),
                body,
            },
            {
                includeAuth: false,
                retry: 'none',
                expectedActiveServer: context.expectedActiveServer,
            },
        );
        if (response.status < 200 || response.status >= 300) {
            if (response.status !== 503) return { status: 'outcomeUnknown' };
            const unavailableBody = await response.json().catch(() => null);
            if (PluginAccountSettingsStorageUnavailableV1Schema.safeParse(unavailableBody).success) {
                // The route's typed storage-unavailable response proves no record
                // mutation was produced, unlike a lost/malformed acknowledgement.
                return { status: 'unavailable' };
            }
            return { status: 'outcomeUnknown' };
        }
        const responseBody = await response.json().catch(() => null);
        const parsed = PluginAccountSettingsMutationResponseV1Schema.safeParse(responseBody);
        if (parsed.success) {
            const conditionalScope = resolveHttpConditionalScope({
                namespace: 'plugin-account-settings',
                token: context.token,
                credentials: context.credentials,
                serverId: context.expectedActiveServer.serverId,
                generation: context.expectedActiveServer.generation,
                request: context.request,
            });
            deleteConditionalHttpCacheEntry(
                buildHttpConditionalCacheKey(conditionalScope, `/v1/account/plugin-settings/${encodePluginId(input.pluginId)}`),
            );
            if (isCurrent(context)) publishAcknowledgedScopedPluginSettingsChange({
                pluginId: input.pluginId, target: input.target, lifetime: context.lifetime,
            });
            return parsed.data;
        }
        return { status: 'outcomeUnknown' };
    } catch {
        return issued
            ? { status: 'outcomeUnknown' }
            : { status: 'unavailable' };
    }
}

function createAccountRecordReadContext(context: ActiveAccountRequestContext): AccountRecordReadContext {
    return {
        request(path, init, options) {
            const headers = { ...Object.fromEntries(new Headers(init?.headers)), ...requestHeaders(context) };
            return context.request(path, { ...init, headers }, options);
        },
        isCurrent: () => isCurrent(context),
        readStorage: () => readPluginSettingsAccountStorage(context, 'identity'),
        readConditionalScope: () => resolveHttpConditionalScope({
            namespace: 'plugin-account-settings',
            token: context.token,
            credentials: context.credentials,
            serverId: context.expectedActiveServer.serverId,
            generation: context.expectedActiveServer.generation,
            request: context.request,
        }),
    };
}

function createAccountRecordTransport(readContext: AccountRecordReadContext | null, writeContext: ActiveAccountRequestContext | null) {
    const boundary: ScopedPluginSettingsAccountRecordBoundary = {
        readRecord: (input) => readAccountRecord(input, readContext),
        writeRecord: (input) => writeAccountRecord(input, writeContext),
    };
    return createAccountScopedPluginSettingsTransport(boundary, {
        resolveLegacyServerIdentityIds: (selected) => getServerProfileLegacyServerIds(selected.serverIdentityId),
    });
}

function createAccountTransport(target: ScopedPluginSettingsAccountTarget) {
    // One logical operation, including migration and settlement readback, must
    // never recapture another Account between its record read and CAS write.
    const context = captureActiveAccountRequestContext(target);
    const transport = createAccountRecordTransport(context ? createAccountRecordReadContext(context) : null, context);
    return {
        async read(input: Parameters<typeof transport.read>[0]): Promise<ScopedPluginSettingsReadResult> {
            const result = await transport.read(input);
            return context && isCurrent(context) ? result : { status: 'unavailable', reason: 'transport' };
        },
        async write(input: Parameters<typeof transport.write>[0]): Promise<ScopedPluginSettingsWriteResult> {
            const result = await transport.write(input);
            return context && isCurrent(context) ? result : withoutScopedPluginSettingsWriteSnapshot(result);
        },
    };
}

async function readScopedAccountPluginSettings(
    input: ScopedPluginSettingsAccountReadInput,
): Promise<ScopedPluginSettingsReadResult> {
    const { accountLifetime, signal, target } = input;
    if (!accountLifetime) return createAccountTransport(target).read(input);
    const unavailable = { status: 'unavailable', reason: 'transport' } as const;
    if (!accountLifetime.isCurrent() || signal?.aborted) return unavailable;
    if (areAccountSettingsScopesEqual(getActiveServerAccountScope(), accountLifetime.scope)) {
        return createAccountTransport(target).read(input);
    }
    try {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
        try {
            if (account.serverIdentityId !== target.serverIdentityId) return { status: 'unavailable', reason: 'target-mismatch' };
            const context: AccountRecordReadContext = {
                request: account.request,
                isCurrent: () => accountLifetime.isCurrent() && account.accountLifetime.isCurrent() && !signal?.aborted,
                readStorage: signal => resolveAccountScopedStorageContext(account.credentials, {
                    usage: 'identity', request: account.request, serverId: account.serverId, serverUrl: account.endpointUrl, signal,
                }),
                readConditionalScope: () => resolveHttpConditionalScope({
                    namespace: 'plugin-account-settings', credentials: account.credentials, serverId: account.serverId,
                    endpointUrl: account.endpointUrl, request: account.request,
                }),
            };
            const result = await createAccountRecordTransport(context, null).read(input);
            return context.isCurrent() ? result : unavailable;
        } finally {
            account.dispose();
        }
    } catch {
        return unavailable;
    }
}

/** The single live owner consumed by all host-rendered plugin Settings. */
const runtimeScopedPluginSettingsAdapter = createScopedPluginSettingsAdapter({
    daemonSecretStatus: machinePluginSecretStatus,
    daemonSecretSet: machinePluginSecretSet,
    daemonSecretDelete: machinePluginSecretDelete,
    daemonGet: machinePluginSettingsGet,
    daemonSet: machinePluginSettingsSet,
    accountRead: readScopedAccountPluginSettings,
    accountWrite: (input) => createAccountTransport(input.target).write(input),
});

const rawScopedPluginSettingsAdapter: ScopedPluginSettingsAdapter = Object.freeze({
    ...runtimeScopedPluginSettingsAdapter,
    watch(input: ScopedPluginSettingsWatchInput): ScopedPluginSettingsWatch {
        if (input.scope.kind === 'daemon' && input.target.kind === 'daemon') {
            return watchMachinePluginSettingsChanges(input.target.machineId, {
                serverId: input.target.serverId,
                serverIdentityId: input.target.serverIdentityId,
                pluginId: input.pluginId,
                onInvalidated: input.onInvalidated,
                onTerminated: input.onTerminated,
            });
        }
        if (input.scope.kind !== 'account' || input.target.kind !== 'account') {
            return unavailableScopedPluginSettingsWatch;
        }
        if (input.accountLifetime) return watchRetainedAccountSettings({ ...input, target: input.target }, input.accountLifetime);
        const context = captureActiveAccountRequestContext(input.target);
        if (!context) return unavailableScopedPluginSettingsWatch;
        return watchActiveScopedPluginSettingsChanges({
            pluginId: input.pluginId,
            target: input.target,
            lifetime: context.lifetime,
            onInvalidated: input.onInvalidated,
        });
    },
});

/** Raw transport seam for the owner-level runtime tests; product consumers use the Action-routed adapter below. */
export const scopedPluginSettingsStorageAdapterForTests = rawScopedPluginSettingsAdapter;
export const scopedPluginSettingsAdapter = createScopedPluginSettingsActionAdapter({
    adapter: rawScopedPluginSettingsAdapter,
    accountLifetime: captureActiveServerAccountScopeLifetime,
});
export const scopedPluginAccountSecretSettingsAdapter = createScopedPluginSettingsActionAdapter({
    adapter: rawScopedPluginAccountSecretSettingsAdapter,
    accountLifetime: captureActiveServerAccountScopeLifetime,
});

/** Delete a raw Account value after the settings Action has admitted an undeclared reset. */
export async function resetUndeclaredPluginWorkSetting(input: Readonly<{
    pluginId: string;
    fieldId: string;
    target: ScopedPluginSettingsAccountTarget;
    accountLifetime: ScopedPluginSettingsWatchInput['accountLifetime'];
    expectedRevision?: number | 'absent';
    isCurrent: () => boolean;
    signal?: AbortSignal;
}>): Promise<ScopedPluginSettingsWriteResult> {
    const context = captureActiveAccountRequestContext(input.target);
    if (!context || !input.accountLifetime?.isCurrent()
        || !areAccountSettingsScopesEqual(context.lifetime.scope, input.accountLifetime.scope)) {
        return { status: 'unavailable', reason: 'transport' };
    }
    const transport = createAccountRecordTransport(createAccountRecordReadContext(context), context);
    const result = await transport.resetStoredField(input);
    return isCurrent(context) ? result : withoutScopedPluginSettingsWriteSnapshot(result);
}

/** Read an admitted work setting's own value before any declared default is applied. */
export function readPluginWorkSettingOwnSnapshot(input: ScopedPluginSettingsReadInput) {
    return rawScopedPluginSettingsAdapter.read(input);
}

/** Only the admitted Action port reaches the incumbent storage writers directly. */
export async function executePluginSettingsAdministrationStorageAction(
    input: Omit<Parameters<typeof import('@/sync/ops/actions/pluginSettingsAdministrationAction').executeScopedPluginSettingsAdministrationAction>[0],
        'adapter' | 'secretAdapter'>,
) {
    const { executeScopedPluginSettingsAdministrationAction } = await import('@/sync/ops/actions/pluginSettingsAdministrationAction');
    return executeScopedPluginSettingsAdministrationAction({ ...input, adapter: rawScopedPluginSettingsAdapter,
        secretAdapter: rawScopedPluginAccountSecretSettingsAdapter });
}
