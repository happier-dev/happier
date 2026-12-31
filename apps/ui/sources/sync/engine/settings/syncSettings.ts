import { isHomeCredentialCurrent } from '@/sync/runtime/orchestration/homeAccountChange';
import type { AccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { hasReleasedThemeProfileMigrationInput, migrateReleasedThemeProfiles, type WithThemeProfileLibrary } from './themeProfileMigration';
import { runAccountSettingsMutation } from './accountSettingsMutationOrder';
import { applySettings, settingsParse, type Settings } from '@/sync/domains/settings/settings';
import {
    normalizeVoiceSettingsLocalDelta,
    normalizeVoiceSettingsServerDelta,
    projectVoiceSettingsServerDelta,
} from '@/sync/domains/settings/voiceSettingsPersistence';
import { summarizeSettings, summarizeSettingsDelta, dbgSettings, isSettingsSyncDebugEnabled } from '@/sync/domains/settings/debugSettings';
import {
    stripDerivedAccountSettingsProjections,
    stripLocalOnlyAccountSettings,
    stripReadOnlyAccountSettingsDelta,
} from '@/sync/domains/settings/localOnlyAccountSettings';
import {
    MIGRATED_SESSION_ORGANIZATION_ACCOUNT_SETTING_KEYS,
    stripMigratedSessionOrganizationSettings,
} from '@/sync/domains/settings/parse/accountSettingsLegacyCleanup';
import {
    areAccountSettingsScopesEqual,
    accountSettingsScopeKeySuffix,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import {
    readActiveServerTransportFields,
    getActiveServerSnapshot,
} from '@/sync/domains/server/serverRuntime';
import {
    getServerProfileById,
    getServerProfileLegacyServerIds,
    resolveServerProfileScopeId,
} from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { loadPendingSettings } from '@/sync/domains/state/persistence';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { migrateFavoriteModelPresentationsFromSettings } from '@/sync/domains/state/favoriteModelPresentationUiState';
import { getStorage as getSessionOrganizationStorage } from '@/sync/domains/state/storageStore';
import {
    loadAccountSettings,
    loadPendingAccountSettings,
    readPendingAccountSettingsChoices,
} from '@/sync/domains/state/accountSettingsPersistence';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { Encryption } from '@/sync/encryption/encryption';
import {
    sealSecretsDeep,
} from '@/sync/encryption/secretSettings';
import {
    normalizeAccountSettingsForLocalStorage,
    normalizeAccountSettingsForServerStorage,
    createAccountSettingsStoredContentReader,
    AccountSettingsStoredContentUnavailableError,
    type ReadAccountSettingsStoredContent,
} from '@/sync/domains/settings/accountSettingsNormalization';
import { createServerFetchAtEndpoint, type ServerFetch } from '@/sync/http/client';
import { hasAccountEncryptionObservationSource, lendAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { readAccountSettingsOpeningMaterial, readAccountSettingsWriteMaterial } from './accountSettingsWriteMaterial';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { applyAccountSettingMutationV1, type AccountSettingMutationV1 } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
import { AccountScopedWritePolicyChangedResponseSchema, type AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resealAccountSettingsSecretsForWrite } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import {
    readAccountSettingsBaseline,
    readRemoteAlertPolicyStatusHeader,
    type AccountSettingsBaselineContent,
} from './accountSettingsBaseline';
import { emitAccountSettingChangedEvents } from '@/track/settingsAnalytics/emitSettingChangedEvent';
import type { SettingsAnalyticsSource } from '@/track/settingsAnalytics/types';
import {
    isServerIssuedIdentityId,
    migrateAccountSettingsServerIdentityKeys,
} from '@/sync/domains/settings/serverIdentityKeyMigration';
import { fetchSessionOrganizationSnapshot } from '@/sync/api/session/sessionOrganizationApi';
import {
    buildLegacySessionOrganizationImportPlan,
    stripImportedLegacySessionOrganizationSettingsForServer,
} from '@/sync/domains/session/organization/legacyImportPlan';
import { importLegacySessionOrganization as importLegacySessionOrganizationOp } from '@/sync/ops/sessionOrganization/importLegacySessionOrganization';
import {
    mergePendingSettingsIntoRawBaseline,
    removeCommittedPendingSettings,
} from './writeback/accountSettingsRawDeltaMerge';
import { areAccountSettingsRawObjectsEqual } from './writeback/accountSettingsRawEquality';
import { confirmAccountSettingsHead, readRetainedAccountSettingsRawSnapshot, retainAccountSettingsRawSnapshot } from './accountSettingsRawSnapshot';
import { deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { createRemoteAlertPolicyWriteback } from './writeback/remoteAlertPolicyWriteback';
import { ACCOUNT_SETTINGS_WRITE_ATTEMPTS, accountSettingsDocumentRefused, isAccountSettingsDocumentRefused, postAccountSettingsV2 } from './writeback/postAccountSettingsV2';
import { assertUiAccountEncryptionModeAllowed } from '@/sync/domains/settings/clientEncryptionRequirement';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { composeProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { isLegacyHomeAccountToken } from '@/auth/context/credentialAuthority';
import { isExplicitlyRetryableError, readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { AccountSettingsUpgradeRefused, AccountSettingsUpgradeUnreachable, publishAccountSettingsUpgradeFailure,
    type AccountSettingsUpgradeOpening } from './accountSettingsUpgradeOpening';

function readAdmittedVoiceProviderSettings(scope: AccountSettingsScope | null | undefined) {
    const snapshot = getProviderCatalogSnapshot(scope);
    return snapshot?.status === 'ready' && !snapshot.stale && snapshot.data
        ? composeProviderSettingsV1(snapshot.data, {}) : null;
}

function legacySessionOrganizationImportMarkerKey(scope: AccountSettingsScope): string {
    return `session-organization:legacy-import:v1:${accountSettingsScopeKeySuffix(scope)}`;
}

function hasCompletedLegacySessionOrganizationImport(scope: AccountSettingsScope): boolean {
    return getPersistenceStorage().getString(legacySessionOrganizationImportMarkerKey(scope)) === '1';
}

function markLegacySessionOrganizationImportComplete(scope: AccountSettingsScope): void {
    getPersistenceStorage().set(legacySessionOrganizationImportMarkerKey(scope), '1');
}

function pickMigratedSessionOrganizationSettings(settings: Record<string, unknown>): Record<string, unknown> {
    const picked: Record<string, unknown> = {};
    for (const key of MIGRATED_SESSION_ORGANIZATION_ACCOUNT_SETTING_KEYS) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
            picked[key] = settings[key];
        }
    }
    return picked;
}

export type OneShotAccountSettingsMutationResult<T> =
    | Readonly<{
        status: 'applied';
        settingsVersion: number;
        value: T;
        /** Requested owner projection of the exact raw document transition. */
        captured?: unknown;
    }>
    | Readonly<{
        status: 'conflict';
        currentSettingsVersion: number;
    }>
    | Readonly<{
        status: 'invalid';
        reason: 'invalidPreparedMutation';
    }>
    | Readonly<{
        /** The one-shot write may have reached storage without its durable result. */
        status: 'outcomeUnknown';
        lastKnownSettingsVersion: number;
        /** Present only when this owner completed its one safe canonical readback. */
        safeSnapshotVersion?: number;
    }>;

export type OneShotAccountSettingsPreparedCommitResult =
    | Readonly<{ status: 'applied'; settingsVersion: number }>
    | Readonly<{ status: 'conflict' }>
    | Readonly<{ status: 'outcomeUnknown' }>
    | Readonly<{ status: 'rejected'; error: Error }>;

export type AccountSettingsMutationCapture = Readonly<{
    before: Readonly<Record<string, unknown>>;
    applied: Readonly<Record<string, unknown>>;
    beforeVersion: number;
}>;

export function requireOneShotAccountSettingsMutationApplied(
    result: Exclude<OneShotAccountSettingsMutationResult<unknown>, Readonly<{ status: 'applied' }>>,
): never;
export function requireOneShotAccountSettingsMutationApplied<T>(
    result: OneShotAccountSettingsMutationResult<T>,
): Extract<OneShotAccountSettingsMutationResult<T>, Readonly<{ status: 'applied' }>>;
export function requireOneShotAccountSettingsMutationApplied<T>(
    result: OneShotAccountSettingsMutationResult<T>,
): Extract<OneShotAccountSettingsMutationResult<T>, Readonly<{ status: 'applied' }>> {
    if (result.status === 'applied') return result;
    const code = result.status === 'conflict'
        ? 'account_settings_mutation_conflict'
        : result.status === 'invalid'
            ? 'account_settings_mutation_invalid'
            : 'account_settings_mutation_outcome_unknown';
    throw Object.assign(
        new Error(`Account Settings mutation did not settle: ${result.status}`, {
            cause: { ok: false, errorCode: code, error: code },
        }),
        { code, result },
    );
}

function isPlainSettingsRecord(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

export type SyncSettingsParams<TOneShotMutationValue = never> = {
    signal?: AbortSignal;
    credentials: AuthCredentials;
    encryption: Encryption | null;
    settingsScope?: AccountSettingsScope | null;
    withThemeProfileLibrary?: WithThemeProfileLibrary;
    upgradeReleasedSettings?: AccountSettingsUpgradeOpening;
    pendingSettings: Partial<Settings>;
    /** Latest intents for this captured scope, including those awaiting the quiet disk flush. */
    getPendingSettings?: () => Partial<Settings>;
    clearPendingSettings: (nextPendingSettings: Partial<Settings>) => void;
    settingsSecretsKey?: Uint8Array | null;
    settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
    /**
     * A caller-captured request for the same explicit Account Settings scope.
     * History restore uses this to keep its snapshot read and one-shot CAS on
     * one endpoint/credential capture across every await.
     */
    requestContext?: Readonly<{
        scope: AccountSettingsScope;
        endpointUrl: string;
        request: ServerFetch;
        readTransport?: CapturedServerReadTransport;
        /** The read lifetime already borrowed by an explicit Settings history restore. */
        readStoredContent?: ReadAccountSettingsStoredContent;
        /** Restore has already admitted opening. Pre-seal authority is read separately. */
        admittedOpeningCurrentness?: AccountEncryptionCurrentnessResponse;
        /** Already opened on this captured transport; fresh identity is verified before sealing. */
        admittedBaseline?: Readonly<{
            accountMode: 'plain' | 'e2ee';
            value: AccountSettingsBaselineContent;
        }>;
    }>;
    /** Immutable set/reset operations reapplied to each fetched CAS winner. */
    accountSettingsMutation?: AccountSettingMutationV1;
    /**
     * One explicit semantic mutation against one Account Settings version.
     * By default the callback is never replayed after a version conflict;
     * pure field-level intents may opt into the bounded CAS rebase below.
     */
    oneShotServerSettingsMutation?: Readonly<{
        /** A rebasing intent may arrive before the local version has hydrated. */
        expectedSettingsVersion: number | null;
        expectedProfileTransferRevision?: number | 'absent';
        /** Replay a deterministic field-level intent against the latest CAS winner. */
        rebaseOnConflict?: boolean;
        /** Pure, idempotent intent whose presence in readback is sufficient for success. */
        readbackIntent?: (raw: Readonly<Record<string, unknown>>) => Record<string, unknown> | Promise<Record<string, unknown>>;
        /** The person's own direct edit, reportable only after the Home accepts it. */
        analyticsSource?: SettingsAnalyticsSource;
        /** The explicit Refresh intent and the observed policy version for Homes without status headers. */
        repairRemoteAlertPolicy?: Readonly<{ observedStaleVersion: number }>;
        /** Runs before issuance, after canonical normalization, at each CAS candidate. */
        capture?: (transition: AccountSettingsMutationCapture) => unknown;
        mutate: (
            raw: Readonly<Record<string, unknown>>,
        ) => Readonly<{
            settings: Record<string, unknown>;
            value: TOneShotMutationValue;
        }> | Promise<Readonly<{
            settings: Record<string, unknown>;
            value: TOneShotMutationValue;
        }>>;
        /**
         * Lets another Home transaction commit the canonical prepared Settings
         * envelope. Promotion uses this seam so resource creation and every
         * Settings reference rewrite share one server transaction.
         */
        commitPrepared?: (input: Readonly<{
            content: AccountSettingsStoredContentEnvelope;
            expectedSettingsVersion: number;
            accountMode: 'plain' | 'e2ee';
            remoteAlertPolicy?: AccountRemoteAlertPolicyV1 | null;
        }>) => Promise<OneShotAccountSettingsPreparedCommitResult>;
    }>;
};

/** The version at which the Home confirmed an "off" this device then had no room to store as accepted. */
const confirmedVersionByScope = new Map<string, number | null>();

export function syncSettings<TOneShotMutationValue>(
    params: SyncSettingsParams<TOneShotMutationValue> & Required<Pick<SyncSettingsParams<TOneShotMutationValue>, 'oneShotServerSettingsMutation'>>,
): Promise<OneShotAccountSettingsMutationResult<TOneShotMutationValue>>;
export function syncSettings<TOneShotMutationValue = never>(
    params: SyncSettingsParams<TOneShotMutationValue>,
): Promise<OneShotAccountSettingsMutationResult<TOneShotMutationValue> | void>;
export async function syncSettings<TOneShotMutationValue = never>(
    params: SyncSettingsParams<TOneShotMutationValue>,
): Promise<OneShotAccountSettingsMutationResult<TOneShotMutationValue> | void> {
    // Admitted Actions already hold this order. Ordinary writeback joins it so
    // migration cleanup cannot overtake a newer edit's durable pending handoff.
    if (params.settingsScope && !params.accountSettingsMutation && !params.oneShotServerSettingsMutation) {
        return runAccountSettingsMutation(params.settingsScope,
            () => syncSettingsUnlocked(params),
            params.signal ?? new AbortController().signal);
    }
    return syncSettingsUnlocked(params);
}

async function syncSettingsUnlocked<TOneShotMutationValue>(params: SyncSettingsParams<TOneShotMutationValue>): Promise<OneShotAccountSettingsMutationResult<TOneShotMutationValue> | void> {
    const { credentials, encryption, pendingSettings, clearPendingSettings } = params;
    const settingsScope = params.settingsScope ?? null;
    const settingsSecretsKey = params.settingsSecretsKey ?? null;
    const settingsSecretsReadKeys = params.settingsSecretsReadKeys ?? (settingsSecretsKey ? [settingsSecretsKey] : []);
    const requestContext = params.requestContext;
    if (requestContext && !areAccountSettingsScopesEqual(settingsScope, requestContext.scope)) {
        throw new Error('Account settings request scope does not match the settings scope');
    }
    const legacyServerIdsForSettingsKeys = settingsScope
        ? getServerProfileLegacyServerIds(settingsScope.serverId)
        : [];

    const activeServerSnapshot = requestContext ? null : getActiveServerSnapshot();
    const scopedProfile = settingsScope ? getServerProfileById(settingsScope.serverId) : null;
    const scopedProfileMatches = Boolean(
        settingsScope
        && scopedProfile
        && resolveServerProfileScopeId(scopedProfile) === settingsScope.serverId,
    );
    const activeSnapshotMatches = settingsScope && activeServerSnapshot
        ? activeServerSnapshot.serverId === settingsScope.serverId
        : true;
    const settingsEndpointUrl = String(
        requestContext?.endpointUrl
        ?? (scopedProfileMatches
            ? scopedProfile?.canonicalServerUrl ?? scopedProfile?.serverUrl
            : activeSnapshotMatches
                ? activeServerSnapshot?.serverUrl
                : ''),
    ).trim();
    if (!settingsEndpointUrl) {
        throw new Error('Account settings endpoint is unavailable for the captured scope');
    }
    // Runtime-origin and browser-Iroh carrier publication are active-Home
    // capabilities today. Never borrow them for another captured scope: a
    // non-active scope uses its canonical URL when reachable, otherwise its
    // pending delta remains scoped and retries when that Home becomes active.
    const capturedRequest = requestContext?.request ?? createServerFetchAtEndpoint({
        endpointUrl: settingsEndpointUrl,
        ...(activeSnapshotMatches ? readActiveServerTransportFields() : {}),
        credentials,
        serverId: settingsScope?.serverId ?? activeServerSnapshot?.serverId ?? '',
        signal: params.signal,
    });
    let oneShotWriteIssued = false;
    const request = lendAccountEncryptionObservation<ServerFetch>((path, init) => {
        if (params.signal?.aborted) throw new Error('Account Settings request was cancelled before issuance');
        if (init?.method === 'POST' && (path === '/v1/account/settings' || path === '/v2/account/settings')) {
            oneShotWriteIssued = true;
        }
        return capturedRequest(path, init, { includeAuth: false });
    }, capturedRequest);
    const remoteAlertPolicyWriteback = createRemoteAlertPolicyWriteback({ credentials, request });
    const maxRetries = ACCOUNT_SETTINGS_WRITE_ATTEMPTS;
    let retryCount = 0;
    let lastVersionMismatch: { expectedVersion: number; currentVersion: number; pendingKeys: string[] } | null = null;
    const pendingAccountSettings = stripReadOnlyAccountSettingsDelta(stripLocalOnlyAccountSettings(pendingSettings)) as Record<string, unknown>;
    const pendingLegacySessionOrganizationSettings = pickMigratedSessionOrganizationSettings(pendingAccountSettings);
    let pendingServerSettings = stripMigratedSessionOrganizationSettings(pendingAccountSettings) as Partial<Settings>;
    let submittedChoices = readWaitingChoices();
    let legacySessionOrganizationImportCompletedThisRun = false;

    if (params.accountSettingsMutation && params.oneShotServerSettingsMutation) {
        throw new Error('Account settings mutation cannot be both replaying and one-shot');
    }
    if (params.oneShotServerSettingsMutation) {
        if (Object.keys(pendingServerSettings).length > 0) {
            throw new Error('One-shot Account Settings mutation requires pending settings to be flushed first');
        }
        const expected = params.oneShotServerSettingsMutation.expectedSettingsVersion;
        if (expected === null
            ? params.oneShotServerSettingsMutation.rebaseOnConflict !== true
            : !Number.isInteger(expected) || expected < 0) {
            throw new Error('One-shot Account Settings mutation requires a valid expected version');
        }
        if (params.oneShotServerSettingsMutation.rebaseOnConflict === true
            && params.oneShotServerSettingsMutation.commitPrepared) {
            throw new Error('Prepared Account Settings mutations cannot be rebased after conflict');
        }
    }

    const themeProfileTransfer = settingsScope && params.withThemeProfileLibrary
        && !params.accountSettingsMutation && !params.oneShotServerSettingsMutation
        ? { scope: settingsScope, withThemeProfileLibrary: params.withThemeProfileLibrary } : null;

    const admittedBaseline = requestContext?.admittedBaseline;
    // The admitted path initializes material at the fresh pre-seal boundary below.
    let writeMaterial!: Awaited<ReturnType<typeof readAccountSettingsWriteMaterial>>;
    const materialRequest = { credentials, encryption, request, readTransport: requestContext?.readTransport, signal: params.signal };
    const openingScope = Object.keys(pendingServerSettings).length === 0
        && !params.accountSettingsMutation && !params.oneShotServerSettingsMutation ? settingsScope : null;
    const resolveAccountMode = async () => {
        if (admittedBaseline) return admittedBaseline.accountMode;
        writeMaterial ??= await (openingScope
            ? readAccountSettingsOpeningMaterial(materialRequest, openingScope)
            : readAccountSettingsWriteMaterial({ ...materialRequest, admittedWriteCurrentness: requestContext?.admittedOpeningCurrentness }));
        return writeMaterial.identity.mode;
    };
    // A cold read has to fetch the document. Read it on the captured carrier
    // and admit mode at opening, when a socket that connected in the meantime
    // can supply the witness without an extra HTTP currentness read.
    const coldBaseline = openingScope && !admittedBaseline && hasAccountEncryptionObservationSource(capturedRequest)
        && !readRetainedAccountSettingsRawSnapshot(openingScope)
        ? await readAccountSettingsBaseline({ request, credentials, encryption, accountMode: resolveAccountMode,
            readStoredContent: requestContext?.readStoredContent })
        : undefined;
    const accountMode = await resolveAccountMode();
    const accountIdentity = admittedBaseline ? undefined : writeMaterial.identity;
    const refreshWriteMaterial = async () => {
        writeMaterial = await readAccountSettingsWriteMaterial({ ...materialRequest,
            ...(admittedBaseline ? { expectedMode: accountMode } : { expectedIdentity: accountIdentity }) });
    };

    function isSettingsScopeActive(): boolean {
        if (!settingsScope) return true;
        return areAccountSettingsScopesEqual(storage.getState().settingsScope, settingsScope);
    }

    function loadSettingsForCapturedScope(): { settings: Settings; version: number | null } {
        if (!settingsScope || isSettingsScopeActive()) {
            const currentState = storage.getState();
            return {
                settings: currentState.settings,
                version: currentState.settingsVersion,
            };
        }
        const loaded = loadAccountSettings(settingsScope);
        return {
            settings: settingsParse(loaded.settings),
            version: loaded.version,
        };
    }

    function readWaitingChoices(): Readonly<Record<string, unknown>> {
        return settingsScope ? readPendingAccountSettingsChoices(settingsScope) : {};
    }

    function loadPendingSettingsForCapturedScope(): Partial<Settings> {
        if (params.getPendingSettings) return params.getPendingSettings();
        // Pre-auth/bootstrap calls may not have a captured account scope yet. Authenticated
        // sync paths always pass a scope and therefore use scoped pending settings.
        return settingsScope ? loadPendingAccountSettings(settingsScope) : loadPendingSettings();
    }

    function applySettingsForCapturedScope(nextSettings: Settings, nextVersion: number,
        remoteAlertPolicyStatus?: AccountSettingsBaselineContent['remoteAlertPolicyStatus'], pendingSettings?: Partial<Settings>): boolean {
        if (settingsScope) {
            return storage.getState().applySettingsForScope(settingsScope, nextSettings, nextVersion, remoteAlertPolicyStatus, pendingSettings);
        }
        storage.getState().applySettings(nextSettings, nextVersion, remoteAlertPolicyStatus);
        return true;
    }

    /** The envelope and its cipher format are opened at the read seam; the write loop reads only the document. */
    type AccountSettingsWriteBaseline = Omit<AccountSettingsBaselineContent, 'content' | 'format'>;
    type AccountSettingsServerBaseline = AccountSettingsWriteBaseline & {
        serverIdentityKeysChanged: boolean;
    };

    const expectedProfileTransferRevision = params.oneShotServerSettingsMutation?.expectedProfileTransferRevision;
    async function updateSettingsV2(params: { content: unknown; expectedVersion: number; before: Readonly<Record<string, unknown>> | null; raw: Readonly<Record<string, unknown>> }): Promise<unknown> {
        const remotePolicy = await remoteAlertPolicyWriteback.prepare(params.before, params.raw, initialBaseline.remoteAlertPolicyWriteSupported);
        return postAccountSettingsV2({
            request, credentials,
            update: {
                content: params.content,
                expectedVersion: params.expectedVersion,
                ...(expectedProfileTransferRevision === undefined ? {} : { expectedProfileTransferRevision }),
                ...remotePolicy,
            },
        });
    }

    async function updateSettingsV1(params: { settings: string | null; expectedVersion: number }): Promise<any> {
        const response = await request('/v1/account/settings', {
            method: 'POST',
            body: JSON.stringify({
                settings: params.settings,
                expectedVersion: params.expectedVersion,
            }),
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
            },
        });

        const data: any = await response.json().catch(() => null);
        if (response.status === 409) {
            const policyChanged = AccountScopedWritePolicyChangedResponseSchema.safeParse(data);
            if (policyChanged.success) return policyChanged.data;
        }
        if (!data || typeof data !== 'object') {
            throw new Error(`Failed to update settings (v1): ${response.status}`);
        }

        if (response.ok && data.success === true && typeof data.version === 'number') {
            return { ...data, remoteAlertPolicyStatus: readRemoteAlertPolicyStatusHeader(response.headers) };
        }
        if (response.ok && data.success === false && data.error === 'version-mismatch' && typeof data.currentVersion === 'number') {
            return data;
        }
        throw new Error(`Failed to update settings (v1): ${response.status}`);
    }

    function migrateRawServerIdentityKeys(raw: Record<string, unknown> | null): {
        raw: Record<string, unknown> | null;
        changed: boolean;
    } {
        if (!raw || !settingsScope) return { raw, changed: false };
        const migrated = migrateAccountSettingsServerIdentityKeys({
            settings: raw,
            currentServerId: settingsScope.serverId,
            legacyServerIds: legacyServerIdsForSettingsKeys,
            rewriteUnknownServerIds: isServerIssuedIdentityId(settingsScope.serverId),
        });
        return { raw: migrated.settings, changed: migrated.changed };
    }

    function mergePendingLegacySessionOrganizationSettings(
        raw: Record<string, unknown> | null,
    ): Record<string, unknown> | null {
        if (Object.keys(pendingLegacySessionOrganizationSettings).length === 0) return raw;
        const merged = {
            ...(raw ?? {}),
            ...pendingLegacySessionOrganizationSettings,
        };
        return migrateRawServerIdentityKeys(merged).raw;
    }

    async function fetchAccountSettingsBaseline(admitted?: Readonly<{ value: AccountSettingsWriteBaseline }>): Promise<AccountSettingsServerBaseline> {
        // The wire read and envelope opening live in the shared baseline seam;
        // this wrapper adds only the captured-scope identity-key migration and
        // its local normalization side effect.
        const fetched = admitted?.value ?? await readAccountSettingsBaseline({
            request,
            credentials,
            encryption,
            accountMode,
            readStoredContent: requestContext?.readStoredContent,
        });
        const migrated = migrateRawServerIdentityKeys(fetched.raw);
        if (accountMode === 'plain') {
            assertUiAccountEncryptionModeAllowed({
                mode: 'plain',
                syncedSettings: migrated.raw ?? {},
                localSettings: loadSettingsForCapturedScope().settings,
            });
        }
        return { ...fetched, raw: migrated.raw, serverIdentityKeysChanged: migrated.changed };
    }

    async function baselineFromVersionMismatch(data: any): Promise<AccountSettingsServerBaseline> {
        const currentContent = (data.currentContent ??
            (typeof data.currentSettings === 'string' || data.currentSettings === null
                ? (data.currentSettings ? { t: 'encrypted', c: data.currentSettings } : null)
                : null)) as AccountSettingsStoredContentEnvelope | null;
        const opening = { content: currentContent, expectedMode: accountMode };
        const readStoredContent = requestContext?.readStoredContent;
        const reader = readStoredContent
            ? { open: readStoredContent, dispose() {} }
            : createAccountSettingsStoredContentReader(encryption, params.signal);
        const opened = await reader.open(opening).finally(reader.dispose);
        params.signal?.throwIfAborted();
        writeMaterial.assertCurrent();
        const retained = settingsScope && readRetainedAccountSettingsRawSnapshot(settingsScope);
        const newer = retained && retained.version > data.currentVersion ? retained : undefined;
        const migrated = migrateRawServerIdentityKeys(newer ? newer.raw : opened.raw);
        if (opened.mode === 'plain') {
            assertUiAccountEncryptionModeAllowed({
                mode: 'plain',
                syncedSettings: migrated.raw ?? {},
                localSettings: loadSettingsForCapturedScope().settings,
            });
        }
        return {
            api: data.currentContent !== undefined ? 'v2' : 'v1',
            version: newer?.version ?? data.currentVersion,
            remoteAlertPolicyStatus: newer ? undefined : data.remoteAlertPolicyStatus,
            raw: migrated.raw,
            serverIdentityKeysChanged: migrated.changed,
        };
    }

    function migrateFavoritePresentationsForCapturedScope(raw: Record<string, unknown>): Record<string, unknown> {
        if (!settingsScope) return raw;
        return migrateFavoriteModelPresentationsFromSettings(settingsScope, raw) as Record<string, unknown>;
    }

    function normalizeSettingsForLocalStorage(params: {
        raw: Record<string, unknown> | null;
        mode: 'plain' | 'e2ee';
    }): Settings {
        const localSettings = loadSettingsForCapturedScope().settings;
        return normalizeAccountSettingsForLocalStorage({
            raw: params.raw && migrateFavoritePresentationsForCapturedScope(params.raw),
            mode: params.mode,
            settingsSecretsKey,
            settingsSecretsReadKeys,
            localSettings,
            normalizeServerRaw: stripMigratedSessionOrganizationSettingsForImportedScope,
        });
    }

    function normalizeSettingsForServerStorageResult(params: {
        raw: Settings | Record<string, unknown>;
        mode: 'plain' | 'e2ee';
        current?: Readonly<Record<string, unknown>>;
    }): { value: Record<string, unknown>; changed: boolean } {
        writeMaterial.assertCurrent();
        const strippedLocalOnly = stripLocalOnlyAccountSettings(params.raw) as Record<string, unknown>;
        const favoritesMigrated = migrateFavoritePresentationsForCapturedScope(strippedLocalOnly);
        const stripped = stripMigratedSessionOrganizationSettingsForImportedScope(favoritesMigrated);
        const migratedOrganizationStripped = !areAccountSettingsRawObjectsEqual(
            favoritesMigrated,
            stripped,
        );
        // Enforce Voice persistence compatibility at the final write boundary.
        // This also covers crash-recovered pending deltas created by an older
        // build and every CAS conflict retry baseline.
        const providerSettings = readAdmittedVoiceProviderSettings(settingsScope);
        const voiceNormalized = normalizeVoiceSettingsServerDelta(stripped, params.current, providerSettings);
        const voiceChanged = !areAccountSettingsRawObjectsEqual(
            stripped,
            voiceNormalized as Record<string, unknown>,
        );
        const normalized = normalizeAccountSettingsForServerStorage({
            raw: favoritesMigrated,
            mode: params.mode,
            settingsSecretsKey,
            settingsSecretsReadKeys,
            normalizeServerRaw: (raw) =>
                normalizeVoiceSettingsServerDelta(
                    stripMigratedSessionOrganizationSettingsForImportedScope(raw),
                    params.current,
                    providerSettings,
                ) as Record<string, unknown>,
        });
        return {
            value: normalized.value,
            changed: favoritesMigrated !== strippedLocalOnly || migratedOrganizationStripped || voiceChanged || normalized.secretsChanged,
        };
    }

    function createSettingsContentForWrite(raw: Record<string, unknown>, stored: Record<string, unknown> | null): {
        content: AccountSettingsStoredContentEnvelope;
        v1Settings: string | null;
        sealedRaw: Record<string, unknown>;
    } {
        writeMaterial.assertCurrent();
        if (accountMode === 'plain') {
            assertUiAccountEncryptionModeAllowed({
                mode: 'plain',
                syncedSettings: raw,
                localSettings: loadSettingsForCapturedScope().settings,
            });
            return { content: { t: 'plain', v: raw }, v1Settings: null, sealedRaw: raw };
        }
        if (!writeMaterial.material) throw new AccountSettingsStoredContentUnavailableError(
            'account_settings_encryption_material_unavailable', 'Account settings encryption material is unavailable');
        const sealMaterial = { material: writeMaterial.material, writePolicy: writeMaterial.writePolicy, randomBytes: getRandomBytes };
        let sealedRaw = raw;
        if (writeMaterial.writePolicy.writeRule === 'current') {
            const sealed = resealAccountSettingsSecretsForWrite(raw, stored, { ...sealMaterial, localReadKeys: settingsSecretsReadKeys });
            if (!sealed) throw new AccountSettingsStoredContentUnavailableError(
                'account_settings_content_unreadable', 'Account settings contain an unreadable sealed secret');
            sealedRaw = sealed;
        }
        const ciphertext = sealAccountScopedBlobCiphertext({
            ...sealMaterial, kind: 'account_settings', payload: sealedRaw,
        });
        return { content: { t: 'encrypted', c: ciphertext }, v1Settings: ciphertext, sealedRaw };
    }

    type AcceptedSettingsProjection = Readonly<{
        raw: Record<string, unknown> | null;
        version: number;
        /** Defaults to everything still waiting for this Account. */
        remainingPendingSettings?: Partial<Settings>;
        remoteAlertPolicyStatus?: AccountSettingsBaselineContent['remoteAlertPolicyStatus'];
        remoteAlertPolicyWriteSupported?: true;
    }>;

    /** `stored` is false if this device could not store them. */
    function applyRawSettingsProjection(params: AcceptedSettingsProjection): { settings: Settings; stored: boolean } {
        if (settingsScope) retainAccountSettingsRawSnapshot(
            settingsScope, params.version, params.raw, params.remoteAlertPolicyWriteSupported,
        );
        const parsedSettings = params.raw
            ? normalizeSettingsForLocalStorage({ raw: params.raw, mode: accountMode })
            : normalizeAccountSettingsForLocalStorage({
                raw: null,
                mode: accountMode,
                settingsSecretsKey,
                settingsSecretsReadKeys,
                localSettings: loadSettingsForCapturedScope().settings,
            });
        const stored = applySettingsForCapturedScope(parsedSettings, params.version, params.remoteAlertPolicyStatus,
            params.remainingPendingSettings ?? loadPendingSettingsForCapturedScope());
        return { settings: parsedSettings, stored };
    }

    async function recoverOneShotOutcomeUnknown(
        lastKnownSettingsVersion: number,
        attempt?: Readonly<{ value: TOneShotMutationValue }>,
    ): Promise<OneShotAccountSettingsMutationResult<TOneShotMutationValue>> {
        let safeSnapshotVersion: number | undefined;
        try {
            // The POST may have committed even though its acknowledgement was lost.
            // Read once through the canonical reader and compare the admitted intent locally.
            const readback = await fetchAccountSettingsBaseline();
            applyRawSettingsProjection({
                raw: readback.raw,
                version: readback.version,
                remoteAlertPolicyStatus: readback.remoteAlertPolicyStatus,
                remoteAlertPolicyWriteSupported: readback.remoteAlertPolicyWriteSupported,
            });
            safeSnapshotVersion = readback.version;
            const intent = params.oneShotServerSettingsMutation?.readbackIntent;
            const raw = readback.raw ?? {};
            if (attempt && intent && areAccountSettingsRawObjectsEqual(raw, await intent(raw))) {
                return Object.freeze({ status: 'applied', settingsVersion: readback.version, value: attempt.value });
            }
        } catch {
            // The outcome stays unknown if the Settings could not be read or compared.
        }
        return Object.freeze({
            status: 'outcomeUnknown',
            lastKnownSettingsVersion: safeSnapshotVersion ?? lastKnownSettingsVersion,
            ...(safeSnapshotVersion === undefined ? {} : { safeSnapshotVersion }),
        });
    }

    type ClearPendingOptions = Readonly<{ preserveMigratedSessionOrganizationSettings?: boolean }>;

    function readPendingSettingsWithout(submittedPendingSettings: Partial<Settings>, options?: ClearPendingOptions): Partial<Settings> {
        const currentPendingSettings = loadPendingSettingsForCapturedScope();
        const mergedCurrentPendingSettings = {
            ...(params.getPendingSettings ? {} : pendingSettings),
            ...currentPendingSettings,
        } as Partial<Settings>;
        const waitingChoices = readWaitingChoices();
        // The same value chosen again later is another choice.
        const answered = Object.fromEntries(Object.entries(submittedPendingSettings)
            .filter(([key]) => waitingChoices[key] === submittedChoices[key])) as Partial<Settings>;
        const nextRawPendingSettings = removeCommittedPendingSettings(mergedCurrentPendingSettings, answered) as Record<string, unknown>;
        return options?.preserveMigratedSessionOrganizationSettings
            ? nextRawPendingSettings as Partial<Settings>
            : stripMigratedSessionOrganizationSettings(nextRawPendingSettings) as Partial<Settings>;
    }

    function clearCommittedPendingSettings(submittedPendingSettings: Partial<Settings>, options?: ClearPendingOptions): Partial<Settings> {
        const nextPendingSettings = readPendingSettingsWithout(submittedPendingSettings, options);
        clearPendingSettings(nextPendingSettings);
        return nextPendingSettings;
    }

    /** The Home has the submitted changes. They stop waiting once this device has stored its answer. */
    function applyCommittedSettings(projection: AcceptedSettingsProjection, legacySessionOrganizationImported: boolean): Settings {
        const options = { preserveMigratedSessionOrganizationSettings: Object.keys(pendingLegacySessionOrganizationSettings).length > 0
            && !legacySessionOrganizationImported };
        const { settings, stored } = applyRawSettingsProjection({ ...projection,
            remainingPendingSettings: readPendingSettingsWithout(pendingServerSettings, options) });
        clearCommittedPendingSettings(stored ? pendingServerSettings : readReleasablePendingSettings(), options);
        if (settingsScope) confirmedVersionByScope.set(accountSettingsScopeKeySuffix(settingsScope), stored ? null : projection.version);
        return settings;
    }

    /**
     * What the Home holds at this moment proves nothing about an opposite choice still on its way from another tab, so a
     * waiting choice is always sent: the Home's version check then settles which came last. Already confirmed there is only
     * the person's own "off" that waits because this device could not store the answer.
     */
    function hasUnconfirmedPendingSettings(version: number): boolean {
        if (Object.keys(pendingServerSettings).length === 0) return false;
        return !settingsScope || Object.keys(readReleasablePendingSettings()).length > 0
            || confirmedVersionByScope.get(accountSettingsScopeKeySuffix(settingsScope)) !== version;
    }

    /** Submitted changes that may stop waiting without the Home or this device keeping them: all but the person's own "off" for reporting. */
    function readReleasablePendingSettings(): Partial<Settings> {
        return Object.fromEntries(Object.entries(pendingServerSettings).filter(([key, value]) =>
            !((key === 'analyticsOptOut' || key === 'crashReportsOptOut') && value === true))) as Partial<Settings>;
    }

    /** A refused change no longer waits. */
    function withdrawRefusedPendingSettings(raw: Record<string, unknown> | null, version: number): void {
        const remainingPendingSettings = clearCommittedPendingSettings(readReleasablePendingSettings(), { preserveMigratedSessionOrganizationSettings: true });
        applyRawSettingsProjection({ raw, version, remainingPendingSettings });
    }

    function shouldStripMigratedSessionOrganizationSettings(): boolean {
        return settingsScope
            ? legacySessionOrganizationImportCompletedThisRun || hasCompletedLegacySessionOrganizationImport(settingsScope)
            : false;
    }

    function stripMigratedSessionOrganizationSettingsForImportedScope<TSettings extends Record<string, unknown>>(settings: TSettings): TSettings {
        if (!settingsScope || !shouldStripMigratedSessionOrganizationSettings()) return settings;
        return stripImportedLegacySessionOrganizationSettingsForServer({
            serverId: settingsScope.serverId,
            rawSettings: settings,
        });
    }

    let legacyImportRequested = false;
    async function maybeImportLegacySessionOrganization(rawSettings: Record<string, unknown> | null): Promise<boolean> {
        if (!settingsScope || !rawSettings) return false;
        if (hasCompletedLegacySessionOrganizationImport(settingsScope)) {
            legacySessionOrganizationImportCompletedThisRun = true;
            return true;
        }

        try {
            const { serverId } = settingsScope;
            let legacySettings = rawSettings;
            let initialPlan = buildLegacySessionOrganizationImportPlan({ serverId, rawSettings: legacySettings });
            const fromHistory = !initialPlan.hasLegacyOrganizationSettings;
            if (fromHistory) {
                const opening = params.upgradeReleasedSettings;
                if (opening?.state !== 'ready' || opening.earlierTagsAsked) return false;
                opening.earlierTagsAsked = true;
                // 0.2 took these choices out of Settings at every save, also when the Home had refused them. The person's
                // earlier Settings still hold them. The answer is kept on this device like a finished import.
                const { readNewestAccountSettingsHistory } = await import('./accountSettingsHistoryRestore');
                const earlier = await readNewestAccountSettingsHistory({ credentials, encryption, settingsScope, signal: params.signal, isCurrent: isSettingsScopeActive,
                    request: (path, init) => request(path, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${credentials.token}` } }),
                    matches: raw => buildLegacySessionOrganizationImportPlan({ serverId, rawSettings: migrateRawServerIdentityKeys(raw).raw }).request.tags.length > 0 });
                legacySettings = (earlier && migrateRawServerIdentityKeys(earlier).raw) ?? {};
                initialPlan = buildLegacySessionOrganizationImportPlan({ serverId, rawSettings: legacySettings });
            }
            if (!initialPlan.hasImportableLegacyOrganization) {
                markLegacySessionOrganizationImportComplete(settingsScope);
                legacySessionOrganizationImportCompletedThisRun = true;
                return true;
            }

            const snapshotRequest = {
                includeFolders: true,
                includeTags: true,
                includeLabels: true,
                includeAllFolderAssignments: true,
                includeAllTagAssignments: true,
            } as const;
            legacyImportRequested = true;
            const existing = await fetchSessionOrganizationSnapshot({
                credentials,
                requestAtEndpoint: request,
                request: snapshotRequest,
            });
            const { openSessionOrganizationSnapshotDisplayEnvelopes } = await import('@/sync/ops/sessionOrganization/sessionOrganizationDisplayEnvelope');
            const existingSnapshot = await openSessionOrganizationSnapshotDisplayEnvelopes({
                credentials, serverId: settingsScope.serverId, request, snapshot: existing.snapshot,
            });
            // Tags are found again by name. While their names can't be opened, a later sync brings them, not twice.
            if (existingSnapshot.tags.some(tag => tag.displayState.status === 'locked' && tag.displayState.reason === 'account_key_unavailable')) {
                throw new Error('Session tag names are not open yet');
            }
            const plan = buildLegacySessionOrganizationImportPlan({ serverId, rawSettings: legacySettings, existingSnapshot });
            // Everything is brought in one step. Earlier Settings whose tags are on the Home, even one of them, were brought.
            const alreadyBrought = fromHistory && plan.request.tags.length < initialPlan.request.tags.length;
            if (plan.hasImportableLegacyOrganization && !alreadyBrought) {
                if (openingScope) await refreshWriteMaterial();
                await importLegacySessionOrganizationOp({
                    credentials,
                    serverId: settingsScope.serverId,
                    requestAtEndpoint: request,
                    request: plan.request,
                });
            } else if (isHomeCredentialCurrent(settingsScope.serverId, credentials)) {
                getSessionOrganizationStorage().getState().applySessionOrganizationSnapshot(
                    settingsScope.serverId,
                    existing.snapshot,
                    snapshotRequest,
                );
            }
            markLegacySessionOrganizationImportComplete(settingsScope);
            legacySessionOrganizationImportCompletedThisRun = true;
            return true;
        } catch (error) {
            dbgSettings('syncSettings: legacy session organization import skipped', {
                endpoint: settingsEndpointUrl,
                error: error instanceof Error ? error.message : String(error),
            });
            return false;
        }
    }

    /** The Home's document governs the App as soon as it is read, so every caller applies it before this starts; `applyFirst` does it here. */
    async function upgradeSettingsBaseline(baseline: AccountSettingsServerBaseline, applyFirst = false): Promise<AccountSettingsServerBaseline> {
        const opening = params.upgradeReleasedSettings;
        if (!opening || !settingsScope) return baseline;
        if (opening.state === 'awaiting-sign-in' && !isLegacyHomeAccountToken(credentials.token)) opening.state = 'pending';
        if (opening.state !== 'pending') return baseline;
        if (applyFirst) applyRawSettingsProjection({ raw: baseline.raw, version: baseline.version,
            remoteAlertPolicyStatus: baseline.remoteAlertPolicyStatus, remoteAlertPolicyWriteSupported: baseline.remoteAlertPolicyWriteSupported,
            remainingPendingSettings: loadPendingSettingsForCapturedScope() });
        const { keySetupSettled, releasedGithubAccountId } = opening;
        let result: Awaited<ReturnType<typeof import('./upgradeAccountSettings').upgradeAccountSettings>>;
        try {
            const { upgradeAccountSettings } = await import('./upgradeAccountSettings');
            result = baseline.raw || releasedGithubAccountId ? await upgradeAccountSettings({ scope: settingsScope, version: baseline.version,
                raw: baseline.raw ?? {}, releasedGithubAccountId, mode: accountMode, material: writeMaterial.material,
                encryption, signal: params.signal, settingsSecretsReadKeys,
                admitWrite: async () => {
                    await refreshWriteMaterial();
                    return { material: writeMaterial.material, writePolicy: writeMaterial.writePolicy };
                },
                seal: async next => {
                    await refreshWriteMaterial();
                    return createSettingsContentForWrite(next, baseline.raw);
                },
            }) : { status: 'unchanged' };
        } catch (error) {
            params.signal?.throwIfAborted();
            // The Account's key setup ran beside this attempt, so it decided nothing. The end of that setup starts the next one.
            if (!keySetupSettled) return opening.keySetupSettled ? await upgradeSettingsBaseline(baseline) : baseline;
            if (!(error instanceof AccountSettingsUpgradeUnreachable) && !isExplicitlyRetryableError(error) && !readServerUnreachableFetchCode(error)) opening.state = error instanceof AccountSettingsUpgradeRefused && error.code === 'present_user_required'
                && isLegacyHomeAccountToken(credentials.token) ? 'awaiting-sign-in' : 'deferred';
            publishAccountSettingsUpgradeFailure(settingsScope, error instanceof AccountSettingsUpgradeRefused ? 'refused' : 'unavailable');
            return baseline;
        }
        params.signal?.throwIfAborted();
        if (result.status === 'conflict') {
            publishAccountSettingsUpgradeFailure(settingsScope, 'changed');
            return baseline;
        }
        // The profile may have named the account while this ran; the sync it asked for stores it.
        if (opening.releasedGithubAccountId === releasedGithubAccountId) opening.state = 'ready';
        publishAccountSettingsUpgradeFailure(settingsScope, null);
        if (result.status !== 'applied') return baseline;
        // Pending preferences may need this newly admitted head on the same sync pass.
        applyRawSettingsProjection({ raw: result.raw, version: result.version,
            remainingPendingSettings: loadPendingSettingsForCapturedScope() });
        return { ...baseline, raw: result.raw, version: result.version };
    }

    // A refresh with nothing to write only exists to catch up. When the Home's head is the version
    // Sync already admitted and applied, the document is known: no whole-blob read, no republication.
    // The remote-alert status is a pure function of the policy binding and Settings version, every
    // change of which moves the head, so a known status cannot be stale here. An unknown one (an older
    // Home omits it) keeps the consumer's exact-version re-read below.
    if (settingsScope && isSettingsScopeActive() && !admittedBaseline && Object.keys(pendingServerSettings).length === 0
        && !(themeProfileTransfer && hasReleasedThemeProfileMigrationInput(themeProfileTransfer.scope, readRetainedAccountSettingsRawSnapshot(settingsScope)?.raw ?? null))
        && !params.accountSettingsMutation && !params.oneShotServerSettingsMutation
        && storage.getState().settingsRemoteAlertPolicyStatus != null) {
        const admitted = readRetainedAccountSettingsRawSnapshot(settingsScope);
        if (admitted && admitted.version === loadSettingsForCapturedScope().version
            && writeMaterial.settingsVersion === admitted.version) {
            confirmAccountSettingsHead(settingsScope, admitted.version);
            const opened = await upgradeSettingsBaseline({ api: 'v2', version: admitted.version, raw: { ...admitted.raw }, serverIdentityKeysChanged: false,
                remoteAlertPolicyStatus: storage.getState().settingsRemoteAlertPolicyStatus ?? undefined,
                remoteAlertPolicyWriteSupported: admitted.remoteAlertPolicyWriteSupported });
            await maybeImportLegacySessionOrganization(opened.raw);
            return;
        }
    }

    // A write at the head this attempt's fresh witness reports starts from the document Sync already
    // admitted at that version instead of reading the whole blob again. The CAS write still binds that
    // version, and a mover's version-mismatch answer carries the document to rebase on.
    const writes = (Object.keys(pendingServerSettings).length > 0 || params.accountSettingsMutation) && !params.oneShotServerSettingsMutation;
    const retainedAtWitnessHead = writes && !admittedBaseline && settingsScope ? readRetainedAccountSettingsRawSnapshot(settingsScope) : undefined;
    const headBaseline: AccountSettingsWriteBaseline | undefined = retainedAtWitnessHead
        && retainedAtWitnessHead.version === writeMaterial.settingsVersion
        ? { api: 'v2', version: retainedAtWitnessHead.version, raw: { ...retainedAtWitnessHead.raw },
            remoteAlertPolicyStatus: storage.getState().settingsRemoteAlertPolicyStatus ?? undefined,
            remoteAlertPolicyWriteSupported: retainedAtWitnessHead.remoteAlertPolicyWriteSupported }
        : undefined;
    const prefetchedBaseline = coldBaseline ?? headBaseline;
    let initialBaseline = await fetchAccountSettingsBaseline(admittedBaseline
        ?? (prefetchedBaseline ? { value: prefetchedBaseline } : undefined));
    let prefetchedFinalBaseline: AccountSettingsServerBaseline | null = initialBaseline;

    // Apply pending settings
    if (Object.keys(pendingServerSettings).length > 0
        || (themeProfileTransfer && hasReleasedThemeProfileMigrationInput(themeProfileTransfer.scope, initialBaseline.raw))
        || params.accountSettingsMutation
        || params.oneShotServerSettingsMutation) {
        dbgSettings('syncSettings: pending detected; will POST', {
            endpoint: settingsEndpointUrl,
            pendingKeys: Object.keys(pendingServerSettings).sort(),
            pendingSummary: summarizeSettingsDelta(pendingServerSettings as Partial<Settings>),
            base: summarizeSettings(storage.getState().settings, { version: storage.getState().settingsVersion }),
        });

        // A write starts from the converted document.
        initialBaseline = await upgradeSettingsBaseline(initialBaseline, initialBaseline.version !== loadSettingsForCapturedScope().version);
        let baseline = initialBaseline;
        prefetchedFinalBaseline = null;
        let pendingLegacySessionOrganizationImported = params.oneShotServerSettingsMutation ? false
            : await maybeImportLegacySessionOrganization(mergePendingLegacySessionOrganizationSettings(baseline.raw));
        while (retryCount < maxRetries) {
            const version = baseline.version;
            if (params.oneShotServerSettingsMutation
                && version !== params.oneShotServerSettingsMutation.expectedSettingsVersion
                && params.oneShotServerSettingsMutation.rebaseOnConflict !== true) {
                applyRawSettingsProjection({
                    raw: baseline.raw,
                    version,
                    remoteAlertPolicyStatus: baseline.remoteAlertPolicyStatus,
                    remoteAlertPolicyWriteSupported: baseline.remoteAlertPolicyWriteSupported,
                });
                return Object.freeze({
                    status: 'conflict',
                    currentSettingsVersion: version,
                });
            }
            const oneShotMutation = params.oneShotServerSettingsMutation
                ? await params.oneShotServerSettingsMutation.mutate(baseline.raw ?? {})
                : null;
            if (params.oneShotServerSettingsMutation
                && (!isPlainSettingsRecord(oneShotMutation)
                    || !Object.hasOwn(oneShotMutation, 'settings')
                    || !isPlainSettingsRecord(oneShotMutation.settings))) {
                return Object.freeze({ status: 'invalid', reason: 'invalidPreparedMutation' });
            }
            // Preparation may await a key change. Re-admit before importing legacy
            // organization data, normalizing secrets or sealing this attempt. A first
            // attempt that awaited nothing since its witness (baseline at the witnessed
            // head, no mutation or import) seals under that same witness.
            if (!(retryCount === 0 && headBaseline && !params.oneShotServerSettingsMutation
                && !legacyImportRequested)) await refreshWriteMaterial();
            const policyRepair = params.oneShotServerSettingsMutation?.repairRemoteAlertPolicy;
            if (params.oneShotServerSettingsMutation && !policyRepair) {
                pendingLegacySessionOrganizationImported = await maybeImportLegacySessionOrganization(
                    mergePendingLegacySessionOrganizationSettings(baseline.raw),
                ) || pendingLegacySessionOrganizationImported;
            }
            const immutableMutation = params.accountSettingsMutation
                ? applyAccountSettingMutationV1(
                    baseline.raw ?? {},
                    params.accountSettingsMutation,
                )
                : null;
            if (immutableMutation?.status === 'invalid') {
                throw Object.assign(
                    new Error(`Invalid Account Settings mutation: ${immutableMutation.reason}`),
                    {
                        code: 'account_settings_mutation_invalid',
                        reason: immutableMutation.reason,
                    },
                );
            }
            const preparedBaseline = oneShotMutation
                ? oneShotMutation.settings
                : immutableMutation?.raw ?? baseline.raw;
            const migratedThemes = themeProfileTransfer && hasReleasedThemeProfileMigrationInput(themeProfileTransfer.scope, baseline.raw)
                ? await migrateReleasedThemeProfiles({ ...themeProfileTransfer, profiles: baseline.raw?.themeProfiles, signal: params.signal }) : null;
            const mutationBaseline = migratedThemes ? { ...preparedBaseline } : preparedBaseline;
            if (migratedThemes && mutationBaseline) delete mutationBaseline.themeProfiles;
            // Another tab may have changed or sent these meanwhile: the last choice on this device counts.
            if (params.getPendingSettings && !params.oneShotServerSettingsMutation) {
                submittedChoices = readWaitingChoices();
                pendingServerSettings = stripMigratedSessionOrganizationSettings(stripReadOnlyAccountSettingsDelta(
                    stripLocalOnlyAccountSettings(params.getPendingSettings())) as Record<string, unknown>) as Partial<Settings>;
            }
            const pendingProjection = projectVoiceSettingsServerDelta(
                pendingServerSettings, mutationBaseline ?? {}, readAdmittedVoiceProviderSettings(settingsScope),
            );
            const merged = mergePendingSettingsIntoRawBaseline({
                rawBaseline: mutationBaseline,
                pendingSettings: pendingProjection.delta as Partial<Settings>,
                removedPersistedKeys: pendingProjection.removedPersistedKeys,
                normalizeForPersistedStorage: (raw) => normalizeSettingsForServerStorageResult({ raw, mode: accountMode, current: baseline.raw ?? {} }),
            });
            const normalizedUnmutatedBaseline = normalizeSettingsForServerStorageResult({
                raw: baseline.raw ?? {},
                mode: accountMode,
                current: baseline.raw ?? {},
            }).value;
            const captured = params.oneShotServerSettingsMutation?.capture?.({
                before: baseline.raw ?? {}, applied: merged.outgoingRaw, beforeVersion: version,
            });
            const serverMutationChanged = !areAccountSettingsRawObjectsEqual(
                normalizedUnmutatedBaseline,
                merged.comparisonRaw,
            );
            const repairNeeded = policyRepair && baseline.api === 'v2'
                && (baseline.remoteAlertPolicyStatus === 'stale'
                    || (baseline.remoteAlertPolicyStatus === undefined && policyRepair.observedStaleVersion === version))
                && deriveAccountRemoteAlertPolicyV1(baseline.raw) !== null;
            if (policyRepair ? !repairNeeded : (
                !params.oneShotServerSettingsMutation?.commitPrepared
                && !hasUnconfirmedPendingSettings(version)
                && !baseline.serverIdentityKeysChanged
                && !serverMutationChanged
                && !merged.comparisonChanged
                && areAccountSettingsRawObjectsEqual(merged.comparisonRaw, merged.outgoingRaw)
            )) {
                dbgSettings('syncSettings: pending merge produced no server change; skipped POST', {
                    endpoint: settingsEndpointUrl,
                    serverVersion: version,
                    pendingKeys: Object.keys(pendingServerSettings).sort(),
                });
                applyCommittedSettings({
                    raw: baseline.raw,
                    version,
                    remoteAlertPolicyStatus: baseline.remoteAlertPolicyStatus,
                    remoteAlertPolicyWriteSupported: baseline.remoteAlertPolicyWriteSupported,
                }, pendingLegacySessionOrganizationImported);
                migratedThemes?.complete();
                return oneShotMutation
                    ? Object.freeze({
                        status: 'applied',
                        settingsVersion: version,
                        value: oneShotMutation.value,
                        ...(captured === undefined ? {} : { captured }),
                    })
                    : undefined;
            }

            const { content, v1Settings, sealedRaw } = createSettingsContentForWrite(merged.outgoingRaw, baseline.raw);
            dbgSettings('syncSettings: POST attempt', {
                endpoint: settingsEndpointUrl,
                attempt: retryCount + 1,
                expectedVersion: version,
                merged: summarizeSettings(merged.outgoingRaw as any, { version }),
            });

            let data: any;
            let preparedCommitResult: OneShotAccountSettingsPreparedCommitResult | null = null;
            try {
                // From this point the one-shot external mutation may have
                // reached storage. Missing or malformed acknowledgement is
                // reconciled once, never retried as another mutation.
                if (params.oneShotServerSettingsMutation?.commitPrepared) {
                    preparedCommitResult = await params.oneShotServerSettingsMutation.commitPrepared({
                        content,
                        expectedSettingsVersion: version,
                        accountMode,
                        ...await remoteAlertPolicyWriteback.prepare(baseline.raw, merged.outgoingRaw, initialBaseline.remoteAlertPolicyWriteSupported),
                    });
                    data = preparedCommitResult.status === 'applied'
                        ? { success: true, version: preparedCommitResult.settingsVersion }
                        : null;
                } else {
                    data = baseline.api === 'v2'
                        ? await updateSettingsV2({ content, expectedVersion: version, before: baseline.raw, raw: merged.outgoingRaw })
                        : await updateSettingsV1({ settings: v1Settings, expectedVersion: version });
                }
            } catch (error) {
                if (oneShotMutation) {
                    if (!oneShotWriteIssued) throw error;
                    return await recoverOneShotOutcomeUnknown(version, oneShotMutation);
                }
                if (isAccountSettingsDocumentRefused(error)) withdrawRefusedPendingSettings(baseline.raw, version);
                throw error;
            }

            if (preparedCommitResult?.status === 'outcomeUnknown') {
                return await recoverOneShotOutcomeUnknown(version);
            }
            if (preparedCommitResult?.status === 'rejected') {
                throw preparedCommitResult.error;
            }
            if (preparedCommitResult?.status === 'conflict') {
                const current = await fetchAccountSettingsBaseline();
                applyRawSettingsProjection({ raw: current.raw, version: current.version,
                    remoteAlertPolicyStatus: current.remoteAlertPolicyStatus,
                    remoteAlertPolicyWriteSupported: current.remoteAlertPolicyWriteSupported });
                return Object.freeze({
                    status: 'conflict' as const,
                    currentSettingsVersion: current.version,
                });
            }

            if (data.success) {
                dbgSettings('syncSettings: POST success; pending cleared', {
                    endpoint: settingsEndpointUrl,
                    expectedVersion: version,
                    responseVersion: data.version,
                });
                const nextSettings = applyCommittedSettings({
                    raw: sealedRaw,
                    version: data.version,
                    remoteAlertPolicyStatus: data.remoteAlertPolicyStatus,
                    remoteAlertPolicyWriteSupported: baseline.remoteAlertPolicyWriteSupported,
                }, pendingLegacySessionOrganizationImported);
                migratedThemes?.complete();
                const analyticsSource = params.oneShotServerSettingsMutation?.analyticsSource;
                if (analyticsSource && serverMutationChanged && isSettingsScopeActive()) {
                    emitAccountSettingChangedEvents({
                        previousSettings: normalizeSettingsForLocalStorage({ raw: baseline.raw, mode: accountMode }),
                        nextSettings,
                        source: analyticsSource,
                    });
                }
                return oneShotMutation
                    ? Object.freeze({
                        status: 'applied',
                        settingsVersion: data.version,
                        value: oneShotMutation.value,
                        ...(captured === undefined ? {} : { captured }),
                    })
                    : undefined;
            }

            if (data.error === 'profile-transfer-mismatch' && params.oneShotServerSettingsMutation) {
                // A transfer changed authority without changing the source Settings
                // version. Never replay the old opened control or its root claims.
                const current = await fetchAccountSettingsBaseline();
                applyRawSettingsProjection({ raw: current.raw, version: current.version,
                    remoteAlertPolicyStatus: current.remoteAlertPolicyStatus,
                    remoteAlertPolicyWriteSupported: current.remoteAlertPolicyWriteSupported });
                return Object.freeze({ status: 'conflict', currentSettingsVersion: current.version });
            }

            if (data.error === 'account_scoped_write_policy_changed') {
                baseline = await fetchAccountSettingsBaseline();
                if (params.oneShotServerSettingsMutation && params.oneShotServerSettingsMutation.rebaseOnConflict !== true) {
                    applyRawSettingsProjection({
                        raw: baseline.raw,
                        version: baseline.version,
                        remoteAlertPolicyStatus: baseline.remoteAlertPolicyStatus,
                        remoteAlertPolicyWriteSupported: baseline.remoteAlertPolicyWriteSupported,
                    });
                    return Object.freeze({ status: 'conflict', currentSettingsVersion: baseline.version });
                }
                retryCount++;
                continue;
            }

            if (data.error === 'version-mismatch') {
                lastVersionMismatch = {
                    expectedVersion: version,
                    currentVersion: data.currentVersion,
                    pendingKeys: Object.keys(pendingServerSettings).sort(),
                };
                if (params.signal?.aborted && params.oneShotServerSettingsMutation
                    && params.oneShotServerSettingsMutation.rebaseOnConflict !== true) {
                    // The Home refused this write. Nobody shows the current document any more.
                    return Object.freeze({ status: 'conflict', currentSettingsVersion: data.currentVersion });
                }
                baseline = await baselineFromVersionMismatch(data);
                if (!params.oneShotServerSettingsMutation) {
                    pendingLegacySessionOrganizationImported = await maybeImportLegacySessionOrganization(
                        mergePendingLegacySessionOrganizationSettings(baseline.raw),
                    ) || pendingLegacySessionOrganizationImported;
                }
                if (params.oneShotServerSettingsMutation?.rebaseOnConflict === true) {
                    dbgSettings('syncSettings: one-shot version-mismatch rebase', {
                        endpoint: settingsEndpointUrl,
                        expectedVersion: version,
                        currentVersion: data.currentVersion,
                        pendingKeys: Object.keys(pendingServerSettings).sort(),
                    });
                    retryCount++;
                    continue;
                }
                if (params.oneShotServerSettingsMutation) {
                    applyRawSettingsProjection({
                        raw: baseline.raw,
                        version: baseline.version,
                        remoteAlertPolicyStatus: baseline.remoteAlertPolicyStatus,
                        remoteAlertPolicyWriteSupported: baseline.remoteAlertPolicyWriteSupported,
                    });
                    return Object.freeze({
                        status: 'conflict',
                        currentSettingsVersion: baseline.version,
                    });
                }
                dbgSettings('syncSettings: version-mismatch merge', {
                    endpoint: settingsEndpointUrl,
                    expectedVersion: version,
                    currentVersion: data.currentVersion,
                    pendingKeys: Object.keys(pendingServerSettings).sort(),
                    serverRawKeys: Object.keys(baseline.raw ?? {}).sort(),
                });
                retryCount++;
                continue;
            }

            // The Home says "too large" with a 200: for a waiting change that is a final refusal too.
            if (data.error === 'invalid' && !params.oneShotServerSettingsMutation) {
                withdrawRefusedPendingSettings(baseline.raw, version);
                throw accountSettingsDocumentRefused(`Failed to sync settings: ${data.error}`);
            }
            throw new Error(`Failed to sync settings: ${data.error}`);
        }
    } else if (Object.keys(pendingSettings).length > 0) {
        // Pending keys can include UI-local server-selection fields, which are intentionally local-only.
        // Drop them from pending storage to avoid unnecessary sync attempts.
        if (Object.keys(pendingLegacySessionOrganizationSettings).length > 0) {
            if (settingsScope) {
                const baseline = initialBaseline;
                prefetchedFinalBaseline = baseline;
                const imported = await maybeImportLegacySessionOrganization(
                    mergePendingLegacySessionOrganizationSettings(baseline.raw),
                );
                if (imported) {
                    clearCommittedPendingSettings(pendingSettings);
                } else {
                    dbgSettings('syncSettings: kept pending legacy session organization settings after failed import', {
                        endpoint: settingsEndpointUrl,
                        pendingKeys: Object.keys(pendingSettings).sort(),
                    });
                }
            } else {
                dbgSettings('syncSettings: kept pending legacy session organization settings without account scope', {
                    endpoint: settingsEndpointUrl,
                    pendingKeys: Object.keys(pendingSettings).sort(),
                });
            }
        } else {
            clearCommittedPendingSettings(pendingSettings);
            dbgSettings('syncSettings: cleared local-only pending settings keys', {
                endpoint: settingsEndpointUrl,
                pendingKeys: Object.keys(pendingSettings).sort(),
            });
        }
    }

    // If exhausted retries, throw to trigger outer backoff delay
    if (retryCount >= maxRetries) {
        const mismatchHint = lastVersionMismatch
            ? ` (expected=${lastVersionMismatch.expectedVersion}, current=${lastVersionMismatch.currentVersion}, pendingKeys=${lastVersionMismatch.pendingKeys.join(',')})`
            : '';
        throw new Error(`Settings sync failed after ${maxRetries} retries due to version conflicts${mismatchHint}`);
    }

    const fetched = prefetchedFinalBaseline ?? await fetchAccountSettingsBaseline();
    const decryptedSettings = fetched.raw;

    // Merge any locally-pending settings deltas before applying server settings.
    //
    // Why:
    // - Local writes apply immediately but do not bump `settingsVersion`.
    // - A concurrent sync tick can fetch/apply a newer server version (e.g. migrations/other clients)
    //   and accidentally clobber recent local edits before the pending POST flush runs.
    // - Read the captured scope's latest intents from Sync, including those awaiting the quiet
    //   disk flush. Other callers fall back to the persisted pending settings for that scope.
    const pendingLatest = loadPendingSettingsForCapturedScope();
    const { settings: nextSettings } = applyRawSettingsProjection({
        raw: decryptedSettings,
        version: fetched.version,
        remoteAlertPolicyStatus: fetched.remoteAlertPolicyStatus,
        remoteAlertPolicyWriteSupported: fetched.remoteAlertPolicyWriteSupported,
        remainingPendingSettings: pendingLatest,
    });
    // A write already converted, before it was sent.
    if (prefetchedFinalBaseline) await upgradeSettingsBaseline(prefetchedFinalBaseline);
    await maybeImportLegacySessionOrganization(decryptedSettings);

    dbgSettings('syncSettings: GET applied', {
        endpoint: settingsEndpointUrl,
        serverVersion: fetched.version,
        parsed: summarizeSettings(nextSettings, { version: fetched.version }),
    });

    // Reading may project retained formats locally. Persist normalization only with
    // the next deliberate mutation above; a GET must not rewrite another writer's document.
}

/** Works out what this tab shows again after another tab changed what waits. Nothing changed here, so nothing is saved. */
export function reprojectPendingAccountSettings(pendingSettings: Partial<Settings>): void {
    storage.getState().applySettingsLocal({}, true, pendingSettings);
}

export function applySettingsLocalDelta(params: {
    expectedSettingsScope: AccountSettingsScope | null;
    delta: Partial<Settings>;
    settingsSecretsKey: Uint8Array | null;
    getPendingSettings: () => Partial<Settings>;
    setPendingSettings: (next: Partial<Settings>) => void;
    trySavePendingSettings?: (next: Partial<Settings>) => boolean;
    schedulePendingSettingsFlush: () => void;
    source?: SettingsAnalyticsSource;
}): boolean {
    const { settingsSecretsKey, getPendingSettings, setPendingSettings, schedulePendingSettingsFlush } = params;
    let { delta } = params;

    const currentScope = storage.getState().settingsScope;
    const isExpectedScopeActive = (currentScope === null && params.expectedSettingsScope === null)
        || areAccountSettingsScopesEqual(currentScope, params.expectedSettingsScope);
    if (!isExpectedScopeActive) {
        dbgSettings('applySettings skipped (account settings scope changed)', {
            expectedSettingsScope: params.expectedSettingsScope,
            currentSettingsScope: currentScope,
        });
        return false;
    }

    // Generic writes cannot name runtime-derived keys in TypeScript, and this
    // boundary also drops stale/untyped deltas before local or pending writes.
    delta = stripDerivedAccountSettingsProjections(delta);

    const currentState = storage.getState();
    const hasServerBackedDelta = Object.keys(stripLocalOnlyAccountSettings(delta)).length > 0;
    if (hasServerBackedDelta
        && (currentState.settingsScope === null || currentState.settingsVersion === null)) {
        dbgSettings('applySettings skipped (account settings not hydrated)', {
            delta: summarizeSettingsDelta(delta),
        });
        return false;
    }

    // Seal secret settings fields before any persistence.
    const currentSettings = currentState.settings;
    delta = sealSecretsDeep(delta, settingsSecretsKey);

    const hasRealChangeAgainstCurrent = (candidate: Partial<Settings>): boolean => {
        const entries = Object.entries(candidate) as Array<[keyof Settings, unknown]>;
        return entries.some(([key, next]) => {
            const prev = currentSettings[key];
            if (Object.is(prev, next)) return false;

            const prevIsObj = prev !== null && typeof prev === 'object';
            const nextIsObj = next !== null && typeof next === 'object';
            if (prevIsObj || nextIsObj) {
                return !areAccountSettingsJsonValuesEqual(prev, next);
            }
            return true;
        });
    };

    const confirmNoOp = (): boolean => {
        const pending = getPendingSettings();
        const chosenAgain = Object.fromEntries(Object.entries(delta).filter(([key]) => Object.hasOwn(pending, key)));
        if (!params.trySavePendingSettings || Object.keys(chosenAgain).length === 0) return true;
        if (!params.trySavePendingSettings({ ...pending, ...chosenAgain })) return false;
        schedulePendingSettingsFlush();
        return true;
    };

    // Preserve the no-op contract before compatibility projection. A rebuilt
    // equal voice object must not become a write merely because an older local
    // snapshot has not yet acquired the canonical diagnostics root field.
    if (!hasRealChangeAgainstCurrent(delta)) {
        dbgSettings('applySettings skipped (no-op delta)', {
            delta: summarizeSettingsDelta(delta),
            base: summarizeSettings(currentSettings, { version: storage.getState().settingsVersion }),
        });
        return confirmNoOp();
    }

    delta = normalizeVoiceSettingsLocalDelta(delta, currentSettings) as Partial<Settings>;

    // Avoid no-op writes. Settings writes cause:
    // - local persistence writes
    // - pending delta persistence
    // - a server POST (eventually)
    //
    // So we must not write when nothing actually changed.
    const hasRealChange = hasRealChangeAgainstCurrent(delta);
    if (!hasRealChange) {
        dbgSettings('applySettings skipped (no-op delta)', {
            delta: summarizeSettingsDelta(delta),
            base: summarizeSettings(currentSettings, { version: storage.getState().settingsVersion }),
        });
        return confirmNoOp();
    }

    if (isSettingsSyncDebugEnabled()) {
        const stack = (() => {
            try {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const s = (new Error('settings-sync trace') as any)?.stack;
                return typeof s === 'string' ? s.split('\n').slice(0, 10).join('\n') : null;
            } catch {
                return null;
            }
        })();
        const st = storage.getState();
        dbgSettings('applySettings called', {
            delta: summarizeSettingsDelta(delta),
            base: summarizeSettings(st.settings, { version: st.settingsVersion }),
            stack,
        });
    }

    const nextSettings = applySettings(currentSettings, delta);
    const deltaForServer = stripLocalOnlyAccountSettings(
        normalizeVoiceSettingsServerDelta(delta, currentSettings, readAdmittedVoiceProviderSettings(currentScope)) as Partial<Settings>,
    );
    const nextPending = Object.keys(deltaForServer).length > 0 ? { ...getPendingSettings(), ...deltaForServer } : null;
    const trySave = params.trySavePendingSettings;
    if (nextPending && trySave && !trySave(nextPending)) return false;
    storage.getState().applySettingsLocal(delta, Boolean(nextPending && trySave), nextPending ?? getPendingSettings());
    emitAccountSettingChangedEvents({
        previousSettings: currentSettings,
        nextSettings,
        source: params.source,
    });

    if (!nextPending) {
        dbgSettings('applySettings: local-only delta (no pending sync)', {
            delta: summarizeSettingsDelta(delta),
        });
        return true;
    }
    if (!trySave) setPendingSettings(nextPending);
    dbgSettings('applySettings: pendingSettings updated', {
        pendingKeys: Object.keys(nextPending).sort(),
    });

    schedulePendingSettingsFlush();
    return true;
}
