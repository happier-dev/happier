import { Platform } from 'react-native';
import { readAccountNameFromLegacyProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { AccountModeDowngradeUnverifiedError, admitReportedAccountMode } from '@happier-dev/sync-client';

import { deletePushToken as deletePushTokenApi, fetchPushTokenRegistrationProjection, registerPushToken as registerPushTokenApi } from '@/sync/api/session/apiPush';
import type { Encryption } from '@/sync/encryption/encryption';
import type { Profile } from '@/sync/domains/profiles/profile';
import { profileParse, tryParseProfile } from '@/sync/domains/profiles/profile';
import { SUPPORTED_SCHEMA_VERSION } from '@/sync/domains/settings/settings';
import {
    areAccountSettingsScopesEqual,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import {
    AccountSettingsStoredContentUnavailableError,
    normalizeAccountSettingsForLocalStorage,
    createAccountSettingsStoredContentReader,
} from '@/sync/domains/settings/accountSettingsNormalization';
import { isRotatedContentAuthCredentials, readAccountE2eeCustody, TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import {
    areServerProfileIdentifiersEquivalent,
    listServerProfiles,
    resolveServerProfileScopeId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { isExpoPushNotificationChannelEnabled } from '@happier-dev/protocol/account/settings/accountSettings';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import {
    clearLastRegisteredExpoPushToken,
    loadExpoPushTokensToUnregister,
    loadRegisteredExpoPushTokenState,
    saveExpoPushTokenGeneration,
    saveLastRegisteredExpoPushToken,
} from '@/sync/domains/state/pushTokenRegistration';
import {
    readExpoPushToken,
    readPushPermission,
    subscribeExpoPushTokenChanges,
} from '@/activity/notifications/permission/pushNotificationAccess';
import {
    loadAccountSettings,
    subscribeAccountSettingsPersistenceMutations,
} from '@/sync/domains/state/accountSettingsPersistence';
import { createAccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { parseToken } from '@/utils/auth/parseToken';
import { createServerRequestForExplicitServerScope, runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { fetchAccountEncryptionMode, getCachedAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { createEncryptionFromAuthCredentials, holdsReplacedAccountKeys } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { homeTransportFields, type HomeTransportFields } from '@/sync/runtime/homeCarrier';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import {
    reconcileHomeRemoteAlertEnrollment,
} from '@/sync/engine/account/homeRemoteAlertEnrollment';
import { config } from '@/config';
import { log as appLog } from '@/log';
import { clearActivityNotificationContext } from '../../../../modules/happier-activity-notifications';
import { persistHomeRemoteAlertPreparedContext } from './homeRemoteAlertPreparedContext';
import { refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { subscribeLocalAttentionSettingsMutations } from '@/sync/domains/state/settingsPersistence';
import { readRetainedAccountSettingsRawSnapshot, retainAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    lendHttpConditionalTransportScope,
    readConditionalHttpCache,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import {
    invalidateAccountProfileHttpCache,
    resolveAccountProfileHttpCacheScope,
} from '@/sync/api/account/accountProfileHttpCache';
import { readHomeAccountDepartures } from '@/sync/runtime/orchestration/homeAccountChange';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

export { invalidateAccountProfileHttpCache };

type HomeNotificationSettingsTarget = Readonly<{
    id: string;
    serverUrl: string;
    serverIdentityId?: string | null;
    legacyServerIds?: readonly string[];
}> & HomeTransportFields;

function areCredentialsCurrent(
    expected: AuthCredentials,
    current: AuthCredentials | null,
): boolean {
    if (!current || current.token !== expected.token) return false;
    if ('secret' in expected || 'secret' in current) {
        return 'secret' in expected
            && 'secret' in current
            && expected.secret === current.secret;
    }
    if ('encryption' in expected || 'encryption' in current) {
        return 'encryption' in expected
            && 'encryption' in current
            && expected.encryption.publicKey === current.encryption.publicKey
            && expected.encryption.machineKey === current.encryption.machineKey;
    }
    if (isRotatedContentAuthCredentials(expected) || isRotatedContentAuthCredentials(current)) {
        return isRotatedContentAuthCredentials(expected)
            && isRotatedContentAuthCredentials(current)
            && expected.rotatedContent.contentRoot === current.rotatedContent.contentRoot;
    }
    return true;
}

async function isPushRegistrationStillCurrent(params: Readonly<{
    profile: ServerProfile;
    profileScopeId: string;
    credentials: AuthCredentials;
    settingsScope: AccountSettingsScope | null;
    readScopedActiveAccountSettings: (scope: AccountSettingsScope | null) => unknown | undefined;
    knownAccountSettings: unknown | null;
}>): Promise<boolean> {
    const currentProfile = listServerProfiles().find((candidate) => (
        areServerProfileIdentifiersEquivalent(resolveServerProfileScopeId(candidate), params.profileScopeId)
        && candidate.serverUrl === params.profile.serverUrl
    ));
    if (!currentProfile) return false;
    const currentCredentials = await TokenStorage.getCredentialsForServerUrl(
        currentProfile.serverUrl,
        { serverId: resolveServerProfileScopeId(currentProfile) },
    ).catch(() => null);
    if (!currentCredentials || !areCredentialsCurrent(params.credentials, currentCredentials)) return false;
    let isProfileCurrentlyActive = false;
    try {
        isProfileCurrentlyActive = areServerProfileIdentifiersEquivalent(
            params.profileScopeId,
            String(getActiveServerSnapshot().serverId ?? ''),
        );
    } catch {
        isProfileCurrentlyActive = false;
    }
    const activeSettings = isProfileCurrentlyActive
        ? params.readScopedActiveAccountSettings(params.settingsScope)
        : undefined;
    if (activeSettings !== undefined) return isExpoPushNotificationChannelEnabled(activeSettings);
    // An explicit exact-Home reread that is unavailable cannot be replaced by
    // an older persisted projection after the registration mutation.
    if (params.knownAccountSettings === null) return false;
    try {
        const scope = params.settingsScope;
        if (!scope) return isExpoPushNotificationChannelEnabled(params.knownAccountSettings);
        const cached = loadAccountSettings(scope);
        if (!isProfileCurrentlyActive && cached.version !== null) {
            return isExpoPushNotificationChannelEnabled(cached.settings);
        }
    } catch {
        // Fall through to the exact-Home value resolved by this reconciliation.
    }
    return isExpoPushNotificationChannelEnabled(params.knownAccountSettings);
}

/**
 * Resolve one Home's notification consent.
 *
 * The Home's live Account Settings are authoritative and are read through an
 * explicit Home-targeted request (never the active-server transport). Only
 * when that live read is unavailable — offline, unsupported, or a fail-closed
 * unreadable envelope — does the Home's canonical persisted scoped projection
 * apply as the last-known value. Null means neither source is available and
 * therefore cannot authorize a registration mutation for that Home.
 */
export async function fetchHomeNotificationSettings(
    home: HomeNotificationSettingsTarget,
    credentials: AuthCredentials,
): Promise<unknown | null> {
    // Live first: this Home answers for its own Account Settings through an
    // explicit Home-targeted request. The mode comes from that Home's endpoint;
    // it is never inferred from the credential or the envelope, and an E2EE
    // envelope without usable material fails closed instead of opening.
    try {
        const request = createServerRequestForExplicitServerScope({
            serverUrl: home.serverUrl,
            ...homeTransportFields(home),
            token: credentials.token,
            // A read: borrow this Home's admitted socket observation when one is held.
            accountEncryptionObservation: captureAccountEncryptionObservationForHome({
                serverId: resolveServerProfileScopeId(home), endpointUrl: home.serverUrl, credentials,
            }),
        });
        const encryptionMode = await fetchAccountEncryptionMode(credentials, { request, usage: 'identity' });
        const accountMode = encryptionMode.mode === 'plain' ? 'plain' : 'e2ee';
        // Settings a Home hasn't re-sealed since a recovery-key replacement need the Account's key history.
        const encryption = accountMode !== 'e2ee' ? null : holdsReplacedAccountKeys(credentials)
            ? await resolveScopedAccountEncryption({ serverId: resolveServerProfileScopeId(home), serverUrl: home.serverUrl, credentials })
            : await createEncryptionFromAuthCredentials(credentials);
        const baseline = await readAccountSettingsBaseline({
            request,
            credentials,
            encryption,
            accountMode,
        });
        return baseline.raw ?? {};
    } catch {
        // Live read unavailable: fall through to the last-known scoped value.
    }
    try {
        const serverId = resolveServerProfileScopeId(home);
        const scope = createAccountSettingsScope(serverId, parseToken(credentials.token));
        if (!scope) return null;
        const cached = loadAccountSettings(scope);
        return cached.version === null ? null : cached.settings;
    } catch {
        return null;
    }
}

export async function handleUpdateAccountSocketUpdate(params: {
    accountUpdate: any;
    updateCreatedAt: number;
    updateSeq?: number;
    recordPushedAccountSettingsCursor?: (credentials: AuthCredentials, cursor: number, settingsVersion: number) => void;
    currentProfile: Profile;
    encryption: Encryption | null;
    credentials?: AuthCredentials | null;
    settingsSecretsKey?: Uint8Array | null;
    settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
    applyProfile: (profile: Profile) => void;
    applySettings: (settings: any, version: number) => void;
    settingsScope?: AccountSettingsScope | null;
    applySettingsForScope?: (scope: AccountSettingsScope, settings: any, version: number) => void;
    getLocalSettings?: () => unknown;
    shouldContinue?: () => boolean;
    log: { log: (message: string) => void };
}): Promise<void> {
    const {
        accountUpdate,
        updateCreatedAt,
        currentProfile,
        encryption,
        applyProfile,
        applySettings,
        settingsScope,
        applySettingsForScope,
        getLocalSettings,
        log,
    } = params;
    const settingsSecretsKey = params.settingsSecretsKey ?? null;
    const settingsSecretsReadKeys = params.settingsSecretsReadKeys
        ?? (settingsSecretsKey ? [settingsSecretsKey] : []);

    const applyAccountSettings = (settings: any, version: number) => {
        if (settingsScope && applySettingsForScope) {
            applySettingsForScope(settingsScope, settings, version);
            return;
        }
        applySettings(settings, version);
    };

    const hasQualifiedConnectedAccountsUpdate =
        accountUpdate.connectedAccountsV4 !== undefined
        || accountUpdate.connectedAccountGroupsV4 !== undefined;
    const qualifiedConnectedAccountsProjection = hasQualifiedConnectedAccountsUpdate
        ? tryParseProfile({
            ...currentProfile,
            connectedAccountsV4: accountUpdate.connectedAccountsV4 !== undefined
                ? accountUpdate.connectedAccountsV4
                : currentProfile.connectedAccountsV4,
            connectedAccountGroupsV4: accountUpdate.connectedAccountGroupsV4 !== undefined
                ? accountUpdate.connectedAccountGroupsV4
                : currentProfile.connectedAccountGroupsV4,
        })
        : null;
    if (hasQualifiedConnectedAccountsUpdate && !qualifiedConnectedAccountsProjection) {
        log.log('Ignored invalid Connected Accounts V4 profile update');
    }

    const firstName = accountUpdate.firstName !== undefined ? accountUpdate.firstName : currentProfile.firstName;
    const lastName = accountUpdate.lastName !== undefined ? accountUpdate.lastName : currentProfile.lastName;
    const hasLegacyNameUpdate = accountUpdate.firstName !== undefined || accountUpdate.lastName !== undefined;
    const hasProfileFieldUpdate =
        accountUpdate.name !== undefined
        || hasLegacyNameUpdate
        || accountUpdate.username !== undefined
        || accountUpdate.avatar !== undefined
        || accountUpdate.linkedProviders !== undefined
        || accountUpdate.connectedServices !== undefined
        || accountUpdate.connectedServicesV2 !== undefined
        || accountUpdate.connectedServiceCredentialRevisionsV1 !== undefined
        || qualifiedConnectedAccountsProjection !== null;

    if (hasProfileFieldUpdate) {
        // Legacy events omit name; decode merged parts without inheriting the stale canonical name.
        const updatedProfile: Profile = {
            ...currentProfile,
            name: accountUpdate.name !== undefined
                ? accountUpdate.name
                : hasLegacyNameUpdate
                    ? readAccountNameFromLegacyProfileV1({ firstName, lastName })
                    : currentProfile.name,
            firstName,
            lastName,
            username: accountUpdate.username !== undefined ? accountUpdate.username : currentProfile.username,
            avatar: accountUpdate.avatar !== undefined ? accountUpdate.avatar : currentProfile.avatar,
            linkedProviders:
                accountUpdate.linkedProviders !== undefined ? accountUpdate.linkedProviders : currentProfile.linkedProviders,
            connectedServices:
                accountUpdate.connectedServices !== undefined
                    ? accountUpdate.connectedServices
                    : currentProfile.connectedServices,
            connectedServicesV2:
                accountUpdate.connectedServicesV2 !== undefined
                    ? accountUpdate.connectedServicesV2
                    : currentProfile.connectedServicesV2,
            connectedServiceCredentialRevisionsV1:
                accountUpdate.connectedServiceCredentialRevisionsV1 !== undefined
                    ? accountUpdate.connectedServiceCredentialRevisionsV1
                    : currentProfile.connectedServiceCredentialRevisionsV1,
            connectedAccountsV4:
                qualifiedConnectedAccountsProjection?.connectedAccountsV4
                    ?? currentProfile.connectedAccountsV4,
            connectedAccountGroupsV4:
                qualifiedConnectedAccountsProjection?.connectedAccountGroupsV4
                    ?? currentProfile.connectedAccountGroupsV4,
            timestamp: updateCreatedAt, // Update timestamp to latest
        };

        // Apply the updated profile to storage
        applyProfile(updatedProfile);
        if (params.credentials || settingsScope || updatedProfile.id) {
            invalidateAccountProfileHttpCache({
                credentials: params.credentials,
                accountId: updatedProfile.id || settingsScope?.accountId,
                serverId: settingsScope?.serverId,
            });
        }
    }

    const applyStoredAccountSettings = async (paramsForSettings: Readonly<{
        content: unknown;
        version: number;
        hasExplicitVersion: boolean;
        source: 'v1' | 'v2';
    }>): Promise<void> => {
        if (params.shouldContinue && !params.shouldContinue()) return;
        const credentials = params.credentials;
        if (!credentials) {
            throw new HappyError('Account encryption observation unavailable', false, {
                kind: 'config',
                code: 'account-encryption-currentness-unavailable',
            });
        }
        const content = paramsForSettings.content;
        const heldMode = getCachedAccountEncryptionMode(credentials, settingsScope?.serverId);
        // A predecessor Home has no currentness observation. Admit its Plain
        // envelope with the same custody decision used by the observation.
        const expectedMode = heldMode ?? (
            content && typeof content === 'object' && 't' in content && content.t === 'plain'
                ? admitReportedAccountMode({ reported: 'plain', custody: readAccountE2eeCustody(credentials) })
                : paramsForSettings.source === 'v1' ? 'e2ee' : undefined
        );
        const reader = createAccountSettingsStoredContentReader(encryption);
        const opened = await reader.open({ content, expectedMode }).finally(reader.dispose);
        if (params.shouldContinue?.() === false) return;
        const retained = settingsScope && readRetainedAccountSettingsRawSnapshot(settingsScope);
        if (retained && retained.version > paramsForSettings.version) return;
        const localSettings = getLocalSettings?.();
        const pushWasEnabled = isExpoPushNotificationChannelEnabled(localSettings);
        const normalizedSettings = normalizeAccountSettingsForLocalStorage({
            raw: opened.raw,
            mode: opened.mode,
            settingsSecretsKey,
            settingsSecretsReadKeys,
            localSettings,
        });
        const settingsSchemaVersion = normalizedSettings.schemaVersion ?? 1;
        if (settingsSchemaVersion > SUPPORTED_SCHEMA_VERSION) {
            console.warn(
                `⚠️ Received settings schema v${settingsSchemaVersion}, `
                    + `we support v${SUPPORTED_SCHEMA_VERSION}. Update app for full functionality.`,
            );
        }
        applyAccountSettings(normalizedSettings, paramsForSettings.version);
        // The socket carries the full document: catalog wakes for this write read it here, not over HTTP.
        if (settingsScope) retainAccountSettingsRawSnapshot(settingsScope, paramsForSettings.version, opened.raw);
        if (
            params.shouldContinue?.() !== false
            && paramsForSettings.hasExplicitVersion
            && params.updateSeq !== undefined
            && params.updateSeq > 0
        ) {
            params.recordPushedAccountSettingsCursor?.(credentials, params.updateSeq, paramsForSettings.version);
        }
        if (pushWasEnabled !== isExpoPushNotificationChannelEnabled(normalizedSettings)) {
            if (settingsScope) schedulePushTokenReconciliationForHome(settingsScope.serverId);
            else schedulePushTokenReconciliation();
        }
        log.log(
            paramsForSettings.source === 'v2'
                ? `📋 Settings synced from server (v2, version ${paramsForSettings.version})`
                : `📋 Settings synced from server (schema v${settingsSchemaVersion}, version ${paramsForSettings.version})`,
        );
    };

    const reportSettingsSyncFailure = (source: 'v1' | 'v2', error: unknown): void => {
        const reason = error instanceof AccountModeDowngradeUnverifiedError
            || error instanceof AccountSettingsStoredContentUnavailableError
            || error instanceof HappyError
            ? `${error.code ?? error.name}: ${error.message}`
            : error instanceof Error ? error.message : String(error);
        log.log(`Failed to process settings${source === 'v2' ? ' v2' : ''} update: ${reason}`);
    };

    // Handle settings updates (new for profile sync)
    if (accountUpdate.settingsV2?.content || accountUpdate.settingsV2?.content === null) {
        try {
            await applyStoredAccountSettings({
                content: accountUpdate.settingsV2.content,
                version: Number(accountUpdate.settingsV2.version ?? 0),
                hasExplicitVersion: typeof accountUpdate.settingsV2.version === 'number',
                source: 'v2',
            });
        } catch (error) {
            reportSettingsSyncFailure('v2', error);
        }
    } else if (accountUpdate.settings?.value) {
        try {
            await applyStoredAccountSettings({
                content: {
                    t: 'encrypted',
                    c: accountUpdate.settings.value,
                },
                version: accountUpdate.settings.version,
                hasExplicitVersion: typeof accountUpdate.settings.version === 'number',
                source: 'v1',
            });
        } catch (error) {
            reportSettingsSyncFailure('v1', error);
        }
    }
}

const ACCOUNT_PROFILE_PATH = '/v1/account/profile';

function requestAccountProfile(request: ServerFetch, credentials: AuthCredentials, path: string, signal?: AbortSignal, etag?: string): Promise<Response> {
    return request(path, {
        headers: {
            'Authorization': `Bearer ${credentials.token}`,
            'Content-Type': 'application/json',
            ...(etag ? { 'If-None-Match': etag } : {}),
        },
        signal,
    }, { includeAuth: false });
}

async function parseAccountProfileResponse(response: Response, signal?: AbortSignal): Promise<Profile> {
    if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
            throw new HappyError(`Failed to fetch profile (${response.status})`, false);
        }
        throw new Error(`Failed to fetch profile: ${response.status}`);
    }
    const data = await response.json();
    throwIfAborted(signal);
    return profileParse(data);
}

/** Admission reads have their own lifetime and never publish a background profile snapshot. */
export async function readAccountProfileForAdmission(credentials: AuthCredentials, request: ServerFetch, signal?: AbortSignal): Promise<Profile> {
    const response = await requestAccountProfile(request, credentials, ACCOUNT_PROFILE_PATH, signal);
    throwIfAborted(signal);
    return parseAccountProfileResponse(response, signal);
}

export async function fetchAndApplyProfile(params: {
    credentials: AuthCredentials;
    applyProfile: (profile: Profile) => void;
    includeDeploymentArrival?: boolean;
    includeRepairCandidates?: boolean;
    request?: ServerFetch;
    shouldContinue?: () => boolean;
    signal?: AbortSignal;
    serverId?: string | null;
    accountId?: string;
    endpointUrl?: string | null;
    transferCarrierCustody?: () => () => Promise<void>;
}): Promise<void> {
    const { credentials, applyProfile } = params;
    const shouldContinue = params.shouldContinue ?? (() => true);
    if (!shouldContinue()) return;

    const request = params.request ?? serverFetch;
    const query = new URLSearchParams();
    if (params.includeDeploymentArrival) query.set('includeDeploymentArrival', '1');
    if (params.includeRepairCandidates) query.set('includeRepairCandidates', '1');
    const search = query.toString();
    const path = search ? `${ACCOUNT_PROFILE_PATH}?${search}` : ACCOUNT_PROFILE_PATH;
    const scope = resolveAccountProfileHttpCacheScope({
        credentials,
        ...(params.accountId !== undefined ? { accountId: params.accountId } : {}),
        ...(params.serverId !== undefined ? { serverId: params.serverId } : {}),
        ...(params.endpointUrl !== undefined ? { endpointUrl: params.endpointUrl } : {}),
        request,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, path);
    const departuresServerId = scope.serverId || null;

    const parsedProfile = await runCoalescedConditionalHttpRequest<Profile | null>(
        cacheKey,
        async (sharedSignal, isCurrent) => {
            const releaseCarrier = params.transferCarrierCustody?.();
            try {
                throwIfAborted(sharedSignal);
                const departuresBefore = readHomeAccountDepartures(departuresServerId);
                const cached = readConditionalHttpCache<Profile>(cacheKey);
                const response = await requestAccountProfile(request, credentials, path, sharedSignal, cached?.etag);
                throwIfAborted(sharedSignal);

                if (response.status === 304 && cached) {
                    return isCurrent() ? cached.value : null;
                }

                if (isCurrent() && (response.status === 401 || response.status === 403 || response.status === 404)) {
                    deleteConditionalHttpCacheEntry(cacheKey);
                }
                const parsed = await parseAccountProfileResponse(response, sharedSignal);
                const etag = response.headers?.get?.('etag')?.trim();
                const departed = readHomeAccountDepartures(departuresServerId) !== departuresBefore;
                if (!isCurrent()) {
                    return null;
                }
                writeConditionalHttpCache(scope, cacheKey, etag && !departed ? { etag, value: parsed } : null);
                return parsed;
            } finally {
                await releaseCarrier?.().catch(() => {});
            }
        },
        params.signal,
    );
    if (!shouldContinue() || !parsedProfile) return;

    // Apply profile to storage
    applyProfile(parsedProfile);
}

/** Foreground recovery for a caller waiting on the Account profile, without Sync's background retries. */
export async function refreshAccountProfileOnce(
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
    applyProfile: (profile: Profile) => void,
): Promise<void> {
    await runWithServerRequestAuthorityForServerAccountScope({ scope: lifetime.scope, signal, activeRequest: serverFetch },
        async ({ context, request, transferCarrierCustody }) => {
            const scopedRequest = lendHttpConditionalTransportScope(
                (path: string, init?: RequestInit) => request(path, init, { retry: 'none', timeoutMs: context.timeoutMs }),
                request,
            );
            await fetchAndApplyProfile({
                credentials: context.credentials ?? { token: context.token },
                serverId: lifetime.scope.serverId,
                accountId: lifetime.scope.accountId,
                request: scopedRequest,
                signal,
                transferCarrierCustody,
                shouldContinue: () => lifetime.isCurrent() && !signal.aborted,
                applyProfile: profile => {
                    if (profile.id === lifetime.scope.accountId) applyProfile(profile);
                },
            });
        });
}

/**
 * Read the live account settings without giving this sync-engine module a load-time dependency on
 * the store graph. An unreadable store (early boot, isolated test) must not silently disable push,
 * so it degrades to the schema default rather than to "disabled".
 */
function readAccountSettingsProjectionFromStore(): Readonly<{
    settings: unknown;
    scope: AccountSettingsScope | null;
}> {
    try {
        const { storage } = require('@/sync/domains/state/storageStore') as typeof import('@/sync/domains/state/storageStore');
        const state = storage.getState();
        return { settings: state.settings, scope: state.settingsScope };
    } catch {
        return { settings: null, scope: null };
    }
}

/** This device's own notification settings, read through the same non-load-bearing seam. */
function readLocalSettingsFromStore(): unknown {
    try {
        const { storage } = require('@/sync/domains/state/storageStore') as typeof import('@/sync/domains/state/storageStore');
        return storage.getState().localSettings;
    } catch {
        return null;
    }
}

type HomePushTransportProfile = Pick<ServerProfile,
    | 'serverUrl'
    | 'canonicalServerUrl'
    | 'publicServerUrl'
    | 'serverIdentityId'
    | 'homeConnectionDescriptor'
>;

async function deletePushTokenThroughHomeTransport(params: Readonly<{
    credentials: AuthCredentials;
    token: string;
    transport: Awaited<ReturnType<typeof resolveServerScopedTransport>>;
}>): Promise<boolean> {
    try {
        await deletePushTokenApi(params.credentials, params.token, {
            apiEndpoint: params.transport.canonicalServerUrl,
            ...homeTransportFields(params.transport),
        });
        return true;
    } catch {
        return false;
    }
}

export async function unregisterPushTokenForHomeBestEffort(params: Readonly<{
    credentials: AuthCredentials;
    token: string | null | undefined;
    serverUrl: string;
    profile?: HomePushTransportProfile;
}>): Promise<boolean> {
    const token = String(params.token ?? '').trim();
    const serverUrl = String(params.serverUrl ?? '').trim();
    if (!token || !serverUrl) return true;
    const transport = await resolveServerScopedTransport({
        profile: params.profile ?? { serverUrl },
        credentials: params.credentials,
    }).catch(() => null);
    if (!transport) return false;
    try {
        return await deletePushTokenThroughHomeTransport({
            credentials: params.credentials,
            token,
            transport,
        });
    } finally {
        await transport.release().catch(() => undefined);
    }
}

type RegisteredDevicePushHome = Readonly<{
    credential: string;
    token: string;
    url: string;
}>;
let registeredDevicePushHomes = new Map<string, RegisteredDevicePushHome>();

export async function registerPushTokenIfAvailable(params: {
    credentials?: AuthCredentials | null;
    log: { log: (message: string) => void };
    serverIds?: ReadonlySet<string>;
    getAccountSettings?: () => unknown;
    getLocalSettings?: () => unknown;
    getHomeAccountSettings?: (
        home: HomeNotificationSettingsTarget,
        credentials: AuthCredentials,
    ) => Promise<unknown | null | undefined>;
}): Promise<void> {
    const { log } = params;
    if (Platform.OS === 'web') return;
    const confirmedRegistrations = registeredDevicePushHomes;

    const readAccountSettingsProjection = params.getAccountSettings
        ? () => ({ settings: params.getAccountSettings?.(), scope: null })
        : readAccountSettingsProjectionFromStore;
    const readLocalSettings = params.getLocalSettings ?? readLocalSettingsFromStore;
    const getHomeAccountSettings = params.getHomeAccountSettings ?? fetchHomeNotificationSettings;
    const permission = await readPushPermission();
    if (!permission.ok) {
        log.log(`Push notification runtime unavailable (${permission.reason}); skipping push token registration`);
        return;
    }
    if (!permission.permission.granted) {
        confirmedRegistrations.clear();
        clearActivityNotificationContext();
        const tokens = loadExpoPushTokensToUnregister();
        if (tokens.length > 0) {
            let cleanupFailed = false;
            const profiles = listServerProfiles();
            let allHomesReachable = profiles.length > 0;
            const cleanupResults = await Promise.allSettled(profiles.map(async (profile) => {
                const profileScopeId = resolveServerProfileScopeId(profile);
                const serverCredentials = await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, {
                    serverId: profileScopeId,
                }).catch(() => null);
                if (!serverCredentials) {
                    allHomesReachable = false;
                    return;
                }
                for (const token of tokens) {
                    const cleaned = await unregisterPushTokenForHomeBestEffort({
                        credentials: serverCredentials,
                        token,
                        serverUrl: profile.serverUrl,
                        profile,
                    });
                    cleanupFailed = cleanupFailed || !cleaned;
                }
            }));
            if (cleanupResults.some((result) => result.status === 'rejected')) {
                cleanupFailed = true;
            }
            if (allHomesReachable && !cleanupFailed) clearLastRegisteredExpoPushToken();
        }
        log.log(`Push notification permission not granted (${permission.permission.status}); remote registrations withdrawn where reachable`);
        return;
    }
    const tokenOutcome = await readExpoPushToken();
    if (!tokenOutcome.ok) {
        log.log(`Unable to read an Expo push token (${tokenOutcome.reason}); skipping push token registration`);
        return;
    }

    try {
        const token = tokenOutcome.token;
        const previousState = loadRegisteredExpoPushTokenState();
        if (previousState.current !== token) {
            confirmedRegistrations.clear();
            if (previousState.current) clearActivityNotificationContext();
        }
        const cleanupPendingToken = previousState.current && previousState.current !== token
            ? previousState.current
            : previousState.cleanupPending;
        saveExpoPushTokenGeneration({ current: token, cleanupPending: cleanupPendingToken });
        const allProfiles = listServerProfiles();
        const knownIds = new Set(allProfiles.map(resolveServerProfileScopeId));
        for (const id of confirmedRegistrations.keys()) {
            if (!knownIds.has(id)) confirmedRegistrations.delete(id);
        }
        // A rotated device token and unfinished cleanup affect every Home.
        const requested = params.serverIds;
        const profiles = requested && previousState.current === token && !cleanupPendingToken
            ? allProfiles.filter(profile => [...requested].some(id =>
                areServerProfileIdentifiersEquivalent(resolveServerProfileScopeId(profile), id)))
            : allProfiles;

        let activeServerId: string | null = null;
        try {
            const activeServer = getActiveServerSnapshot();
            activeServerId = String(activeServer.serverId ?? '').trim() || null;
        } catch {
            activeServerId = null;
        }

        let didRegisterAnyServer = false;
        let didEnabledRegistrationFail = false;
        let didTokenCleanupFail = false;
        let didProcessAnyHome = false;

        const reconciliationResults = await Promise.allSettled(profiles.map(async (profile) => {
            const profileScopeId = resolveServerProfileScopeId(profile);
            const isActiveProfile = activeServerId !== null
                && areServerProfileIdentifiersEquivalent(profileScopeId, activeServerId);
            const serverCredentials = await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, {
                serverId: profileScopeId,
            }).catch(() => null);
            if (!serverCredentials) {
                confirmedRegistrations.delete(profileScopeId);
                return;
            }
            didProcessAnyHome = true;

            let settingsScope: AccountSettingsScope | null = null;
            try {
                settingsScope = createAccountSettingsScope(profileScopeId, parseToken(serverCredentials.token));
            } catch {
                settingsScope = null;
            }
            const readScopedActiveAccountSettings = (expectedScope: AccountSettingsScope | null): unknown | undefined => {
                const projection = readAccountSettingsProjection();
                // Explicit test callers predate scoped storage and supply the
                // focused Home projection directly. Production projections are
                // admitted only with the exact Home+Account scope.
                if (params.getAccountSettings) return isActiveProfile ? projection.settings : undefined;
                return expectedScope && areAccountSettingsScopesEqual(projection.scope, expectedScope)
                    ? projection.settings
                    : undefined;
            };

            const transport = await resolveServerScopedTransport({ profile, credentials: serverCredentials }).catch((error: unknown) => {
                log.log(`Push token registration transport unavailable for Home ${profile.serverUrl}: ${error instanceof Error ? error.name : typeof error}`);
                return null;
            });
            if (!transport) {
                didEnabledRegistrationFail = true;
                return;
            }
            try {
                // Focused settings include the user's synchronous local write even while its
                // server flush is pending. Other Homes have no active local writer, so they
                // continue through their explicit scoped read/cache owner.
                let homeSettings: unknown = readScopedActiveAccountSettings(settingsScope);
                if (!isActiveProfile || homeSettings == null) {
                    try {
                        homeSettings = await getHomeAccountSettings({
                            id: profile.id,
                            serverUrl: transport.canonicalServerUrl,
                            serverIdentityId: profile.serverIdentityId,
                            legacyServerIds: profile.legacyServerIds,
                            ...homeTransportFields(transport),
                        }, serverCredentials);
                    } catch {
                        homeSettings = undefined;
                    }
                }
                if (homeSettings == null) {
                    homeSettings = readScopedActiveAccountSettings(settingsScope);
                    if (homeSettings == null) {
                        // An unavailable live read with no exact scoped projection
                        // is not permission. Leave any existing registration alone,
                        // retain cleanup custody, and continue the other Homes.
                        didEnabledRegistrationFail = true;
                        log.log(`Push notification consent unavailable for Home ${profile.serverUrl}; skipping this reconciliation cycle`);
                        return;
                    }
                }

                if (!isExpoPushNotificationChannelEnabled(homeSettings)) {
                    confirmedRegistrations.delete(profileScopeId);
                    log.log(`Push notifications disabled for Home ${profile.serverUrl}; skipping push token registration`);
                    const cleanedCurrentToken = await deletePushTokenThroughHomeTransport({
                        credentials: serverCredentials,
                        token,
                        transport,
                    });
                    didTokenCleanupFail = didTokenCleanupFail || !cleanedCurrentToken;
                    if (cleanupPendingToken && cleanupPendingToken !== token) {
                        const cleanedPendingToken = await deletePushTokenThroughHomeTransport({
                            credentials: serverCredentials,
                            token: cleanupPendingToken,
                            transport,
                        });
                        didTokenCleanupFail = didTokenCleanupFail || !cleanedPendingToken;
                    }
                    if (settingsScope) {
                        persistHomeRemoteAlertPreparedContext({
                            kind: 'remove',
                            serverId: profileScopeId,
                            accountId: settingsScope.accountId,
                        });
                    }
                    return;
                }

                try {
                    const registrationBasis = {
                        profile,
                        profileScopeId,
                        credentials: serverCredentials,
                        settingsScope,
                        readScopedActiveAccountSettings,
                    };
                    const readCurrentHomeSettings = async (): Promise<unknown | null> => {
                        const activeSettings = readScopedActiveAccountSettings(settingsScope);
                        if (activeSettings != null) return activeSettings;
                        try {
                            return (await getHomeAccountSettings({
                                id: profile.id,
                                serverUrl: transport.canonicalServerUrl,
                                serverIdentityId: profile.serverIdentityId,
                                legacyServerIds: profile.legacyServerIds,
                                ...homeTransportFields(transport),
                            }, serverCredentials)) ?? null;
                        } catch {
                            return null;
                        }
                    };
                    if (!await isPushRegistrationStillCurrent({
                        ...registrationBasis,
                        knownAccountSettings: homeSettings,
                    })) return;
                    const previousRegistration = confirmedRegistrations.get(profileScopeId);
                    const registration = {
                        credential: serverCredentials.token, token,
                        url: transport.canonicalServerUrl,
                    };
                    const previouslyConfirmed = previousRegistration?.credential === registration.credential
                        && previousRegistration.token === registration.token
                        && previousRegistration.url === registration.url;
                    // A confirmation can outlive the row after delivery cleanup
                    // or a Home restore. Both V1 and V2 can confirm the exact token.
                    const projection = previouslyConfirmed ? await fetchPushTokenRegistrationProjection(
                        serverCredentials,
                        createServerRequestForExplicitServerScope({
                            serverUrl: transport.canonicalServerUrl,
                            ...homeTransportFields(transport),
                            token: serverCredentials.token,
                        }),
                    ) : null;
                    const alreadyRegistered = projection?.tokens.some(row => row.token === token) === true;
                    if (!alreadyRegistered) {
                        if (previouslyConfirmed) {
                            confirmedRegistrations.delete(profileScopeId);
                            if (settingsScope) {
                                persistHomeRemoteAlertPreparedContext({
                                    kind: 'remove', serverId: profileScopeId, accountId: settingsScope.accountId,
                                });
                            }
                            const currentPermission = await readPushPermission();
                            if (!currentPermission.ok || !currentPermission.permission.granted
                                || !await isPushRegistrationStillCurrent({
                                    ...registrationBasis,
                                    knownAccountSettings: await readCurrentHomeSettings(),
                                })) return;
                        }
                        await registerPushTokenApi(serverCredentials, token, {
                            serverId: profileScopeId,
                            apiEndpoint: transport.canonicalServerUrl,
                            ...homeTransportFields(transport),
                            clientServerUrl: transport.canonicalServerUrl,
                            retry: 'none',
                        });
                    }
                    const currentHomeSettings = await readCurrentHomeSettings();
                    if (!await isPushRegistrationStillCurrent({
                        ...registrationBasis,
                        knownAccountSettings: currentHomeSettings,
                    })) {
                        // Withdraw the token on this Home if its registration
                        // is no longer current. A prior token may still be there. Keep the
                        // device-level cleanup hint until a later cycle can
                        // re-establish exact-Home consent/currentness and
                        // complete every outstanding withdrawal.
                        didEnabledRegistrationFail = true;
                        confirmedRegistrations.delete(profileScopeId);
                        const compensated = await deletePushTokenThroughHomeTransport({
                            credentials: serverCredentials,
                            token,
                            transport,
                        });
                        didTokenCleanupFail = didTokenCleanupFail || !compensated;
                        return;
                    }
                    confirmedRegistrations.set(profileScopeId, registration);
                    didRegisterAnyServer = true;
                    if (cleanupPendingToken && cleanupPendingToken !== token) {
                        const cleanedPendingToken = await deletePushTokenThroughHomeTransport({
                            credentials: serverCredentials,
                            token: cleanupPendingToken,
                            transport,
                        });
                        didTokenCleanupFail = didTokenCleanupFail || !cleanedPendingToken;
                    }
                    // Native enrollment requires this device's exact row and
                    // current Home consent, credential and permission.
                    const featureSnapshot = await refreshAuthenticatedServerFeaturesSnapshot({
                        credentials: serverCredentials,
                        serverId: profileScopeId,
                        scopedTransport: transport,
                    }).catch(() => null);
                    const remoteAlertsEnabled = featureSnapshot?.status === 'ready'
                        && readServerEnabledBit(featureSnapshot.features, 'sessions.following') === true;
                    const pushHomeIdentity = featureSnapshot?.status === 'ready'
                        ? featureSnapshot.serverIdentityId
                        : null;
                    if (!remoteAlertsEnabled && !pushHomeIdentity) {
                        if (settingsScope) {
                            persistHomeRemoteAlertPreparedContext({
                                kind: 'remove',
                                serverId: profileScopeId,
                                accountId: settingsScope.accountId,
                            });
                        }
                        return;
                    }
                    await reconcileHomeRemoteAlertEnrollment({
                        credentials: serverCredentials,
                        token,
                        apiEndpoint: transport.canonicalServerUrl,
                        ...homeTransportFields(transport),
                        serverId: profileScopeId,
                        remoteAlertsEnabled,
                        ...(pushHomeIdentity ? { homeServerIdentityId: pushHomeIdentity } : {}),
                        accountId: settingsScope?.accountId ?? '',
                        accountSettings: currentHomeSettings,
                        accountConsentKnown: true,
                        localSettings: readLocalSettings(),
                        readCurrentPolicyInputs: async () => {
                            const accountSettings = await readCurrentHomeSettings();
                            if (accountSettings == null) return null;
                            return { accountSettings, localSettings: readLocalSettings() };
                        },
                        scheduleReconciliation: () => schedulePushTokenReconciliationForHome(profileScopeId),
                        ...(alreadyRegistered ? { registrationProjection: projection } : {}),
                        isStillCurrent: () => isPushRegistrationStillCurrent({
                            ...registrationBasis,
                            knownAccountSettings: currentHomeSettings,
                        }),
                        log,
                    });
                } catch (error) {
                    didEnabledRegistrationFail = true;
                    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
                    log.log(`Failed to register push token for ${profile.serverUrl}: ${message}`);
                }
            } finally {
                await transport.release().catch(() => undefined);
            }
        }));
        for (let index = 0; index < reconciliationResults.length; index += 1) {
            const result = reconciliationResults[index];
            if (result?.status !== 'rejected') continue;
            didEnabledRegistrationFail = true;
            const message = result.reason instanceof Error
                ? (result.reason.stack ?? result.reason.message)
                : String(result.reason);
            log.log(`Failed to reconcile push token for ${profiles[index]?.serverUrl ?? 'unknown Home'}: ${message}`);
        }

        if (didProcessAnyHome && !didEnabledRegistrationFail && !didTokenCleanupFail) {
            saveLastRegisteredExpoPushToken(token);
        }
        log.log(didRegisterAnyServer
            ? 'Push token registered successfully'
            : 'Failed to register push token: no Home registration succeeded');
    } catch (error) {
        const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
        log.log('Failed to register push token: ' + message);
    }
}

let devicePushReconcilerStarted = false;
let devicePushReconcileTimer: ReturnType<typeof setTimeout> | null = null;
let devicePushReconcileInFlight = false;
// null means the next pass covers all Homes.
let pendingDevicePushHomes: Set<string> | null = new Set();
let expoPushTokenChangeUnsubscribe: (() => void) | null = null;
let expoPushTokenChangeSubscriptionStart: Promise<void> | null = null;

function ensureExpoPushTokenChangeSubscription(): void {
    if (expoPushTokenChangeUnsubscribe || expoPushTokenChangeSubscriptionStart) return;
    expoPushTokenChangeSubscriptionStart = subscribeExpoPushTokenChanges(() => {
        // The event payload is not registration authority. Re-read permission and
        // the current Expo token through the canonical reconciler.
        schedulePushTokenReconciliation();
    }).then((unsubscribe) => {
        if (!unsubscribe) return;
        if (!devicePushReconcilerStarted) {
            unsubscribe();
            return;
        }
        expoPushTokenChangeUnsubscribe = unsubscribe;
    }).catch(() => undefined).finally(() => {
        expoPushTokenChangeSubscriptionStart = null;
    });
}

async function runDevicePushTokenReconciliation(): Promise<void> {
    if (!devicePushReconcilerStarted || devicePushReconcileInFlight) return;
    devicePushReconcileInFlight = true;
    const homes = pendingDevicePushHomes;
    pendingDevicePushHomes = new Set();
    try {
        if (!__DEV__ || config.enableDevPushTokenRegistration === true) {
            await registerPushTokenIfAvailable({ credentials: null, log: appLog, serverIds: homes ?? undefined });
        }
    } catch (error) {
        const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
        appLog.log(`Failed to reconcile device push registration: ${message}`);
    } finally {
        devicePushReconcileInFlight = false;
        if (pendingDevicePushHomes === null || pendingDevicePushHomes.size > 0) queueDevicePushTokenReconciliation();
    }
}

export function startPushTokenReconciliation(): void {
    devicePushReconcilerStarted = true;
    ensureExpoPushTokenChangeSubscription();
}

export function stopPushTokenReconciliation(): void {
    devicePushReconcilerStarted = false;
    pendingDevicePushHomes = new Set();
    registeredDevicePushHomes = new Map();
    if (devicePushReconcileTimer) {
        clearTimeout(devicePushReconcileTimer);
        devicePushReconcileTimer = null;
    }
    expoPushTokenChangeUnsubscribe?.();
    expoPushTokenChangeUnsubscribe = null;
}

export function schedulePushTokenReconciliation(): void {
    if (!devicePushReconcilerStarted) return;
    pendingDevicePushHomes = null;
    queueDevicePushTokenReconciliation();
}

export function schedulePushTokenReconciliationForHome(serverId: string, credentialRemoved = false): void {
    if (credentialRemoved) {
        for (const id of registeredDevicePushHomes.keys()) {
            if (areServerProfileIdentifiersEquivalent(id, serverId)) registeredDevicePushHomes.delete(id);
        }
    }
    if (!devicePushReconcilerStarted) return;
    pendingDevicePushHomes?.add(serverId);
    queueDevicePushTokenReconciliation();
}

function queueDevicePushTokenReconciliation(): void {
    if (!devicePushReconcilerStarted || devicePushReconcileInFlight || devicePushReconcileTimer) return;
    devicePushReconcileTimer = setTimeout(() => {
        devicePushReconcileTimer = null;
        void runDevicePushTokenReconciliation();
    }, 0);
}

// Device and persisted Account privacy/quiet-hours mutations invalidate prepared
// native context before they reach these subscribers, then re-enter the one
// existing push enrollment reconciler. Its in-flight/rerun state coalesces
// bursts; these signals own no timer or enrollment state.
subscribeLocalAttentionSettingsMutations(schedulePushTokenReconciliation);
// Native preview admission checks the full Account Settings version. Even a
// preference-only save needs to refresh that Home's prepared context.
subscribeAccountSettingsPersistenceMutations(scope => schedulePushTokenReconciliationForHome(scope.serverId));
