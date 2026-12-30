import { resolveAccountContentSecretKey, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { ACCOUNT_NOTICE_DATA_KEY_PURPOSE, deriveDataKeySelfWrappingKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import { Platform } from 'react-native';

import { isDataKeyAuthCredentials, isLegacyAuthCredentials, isRotatedContentAuthCredentials, subscribeHomeCredentialMutations, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { subscribeAccountSettingsPersistenceMutations } from '@/sync/domains/state/accountSettingsPersistence';
import { subscribeLocalAttentionSettingsMutations } from '@/sync/domains/state/settingsPersistence';
import { subscribeAccountEncryptionModeCacheInvalidation } from '@/sync/api/account/apiAccountEncryptionMode';
import {
    clearActivityNotificationContext,
    prepareActivityNotificationContext,
    removeActivityNotificationContext,
} from '../../../../modules/happier-activity-notifications';

export type PreparedMachineOfflineNames = Readonly<Record<string, string>>;

type PreparedSessionPreviewKeys = Readonly<{
    sessionSelfWrappingKey?: string;
    /** Predecessor Accounts only. Opens Session envelopes only. */
    sessionLegacyEnvelopeKey?: string;
}>;

export type HomeRemoteAlertPreparedContextV2 = Readonly<{
    v: 2;
    serverId: string;
    apiEndpoint: string;
    homeServerIdentityId?: string;
    remoteAlertsAllowed?: boolean;
    accountId: string;
    credential:
        | Readonly<{ token: string; encryptionMode: 'plain' }>
        | (Readonly<{ token: string; encryptionMode: 'legacy_e2ee' | 'e2ee'; accountNoticeSelfWrappingKey?: string }> & PreparedSessionPreviewKeys);
    machineOfflineNames?: PreparedMachineOfflineNames;
    settingsVersion: number;
    accountEncryptionVersion: number;
    registrationId: string;
    pushToken: string;
    previewCeiling: 'status_only' | 'title_only' | 'include_preview';
}>;

export type HomeRemoteAlertPreparedContextEnvelopeV2 = Readonly<{
    v: 2;
    homes: readonly HomeRemoteAlertPreparedContextV2[];
}>;

type Mutation =
    | Readonly<{ kind: 'upsert'; context: HomeRemoteAlertPreparedContextV2 }>
    | Readonly<{ kind: 'remove'; serverId: string; accountId: string; registrationId?: string }>
    | Readonly<{ kind: 'remove_home'; serverId: string }>;

function text(value: unknown): string | null {
    return typeof value === 'string' && value.trim() === value && value.length > 0 ? value : null;
}

function parseCredential(value: unknown): HomeRemoteAlertPreparedContextV2['credential'] | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const token = text(row.token);
    if (!token) return null;
    const keys = Object.keys(row).sort().join(',');
    if (row.encryptionMode === 'plain' && keys === 'encryptionMode,token') {
        return { token, encryptionMode: 'plain' };
    }
    const { encryptionMode } = row;
    if (encryptionMode !== 'e2ee' && encryptionMode !== 'legacy_e2ee') return null;
    const sessionLegacyEnvelopeKey = text(row.sessionLegacyEnvelopeKey);
    const sessionSelfWrappingKey = text(row.sessionSelfWrappingKey);
    const accountNoticeSelfWrappingKey = text(row.accountNoticeSelfWrappingKey);
    const credential = { token, encryptionMode,
        ...(sessionLegacyEnvelopeKey ? { sessionLegacyEnvelopeKey } : {}),
        ...(sessionSelfWrappingKey ? { sessionSelfWrappingKey } : {}),
        ...(accountNoticeSelfWrappingKey ? { accountNoticeSelfWrappingKey } : {}) } satisfies HomeRemoteAlertPreparedContextV2['credential'];
    if (keys !== Object.keys(credential).sort().join(',')) return null;
    if (sessionSelfWrappingKey && readCanonicalPaddedBase64DecodedLength(sessionSelfWrappingKey) !== 32) return null;
    if (accountNoticeSelfWrappingKey && readCanonicalPaddedBase64DecodedLength(accountNoticeSelfWrappingKey) !== 32) return null;
    return credential;
}

function parseMachineOfflineNames(value: unknown): PreparedMachineOfflineNames | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const names: Array<[string, string]> = [];
    for (const [machineId, entry] of Object.entries(value)) {
        const name = text(entry);
        if (!text(machineId) || !name) return null;
        names.push([machineId, name]);
    }
    return Object.fromEntries(names);
}

function parseContext(value: unknown): HomeRemoteAlertPreparedContextV2 | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const { homeServerIdentityId: home, remoteAlertsAllowed, machineOfflineNames: rawNames, ...required } = row;
    if (Object.keys(required).sort().join(',') !== 'accountEncryptionVersion,accountId,apiEndpoint,credential,previewCeiling,pushToken,registrationId,serverId,settingsVersion,v') return null;
    const homeServerIdentityId = text(home);
    if ((Object.hasOwn(row, 'homeServerIdentityId') && !homeServerIdentityId)
        || (Object.hasOwn(row, 'remoteAlertsAllowed') && typeof remoteAlertsAllowed !== 'boolean')) return null;
    const serverId = text(row.serverId);
    const apiEndpoint = text(row.apiEndpoint);
    const accountId = text(row.accountId);
    const registrationId = text(row.registrationId);
    const pushToken = text(row.pushToken);
    const credential = parseCredential(row.credential);
    const machineOfflineNames = parseMachineOfflineNames(rawNames);
    const settingsVersion = typeof row.settingsVersion === 'number' && Number.isSafeInteger(row.settingsVersion) && row.settingsVersion >= 0
        ? row.settingsVersion : null;
    const accountEncryptionVersion = typeof row.accountEncryptionVersion === 'number'
        && Number.isSafeInteger(row.accountEncryptionVersion) && row.accountEncryptionVersion >= 0
        ? row.accountEncryptionVersion : null;
    const previewCeiling = row.previewCeiling === 'status_only' || row.previewCeiling === 'title_only' || row.previewCeiling === 'include_preview'
        ? row.previewCeiling : null;
    if (row.v !== 2 || !serverId || !apiEndpoint || !accountId || !registrationId || !pushToken || !credential
        || settingsVersion === null || accountEncryptionVersion === null || !previewCeiling) return null;
    if ((Object.hasOwn(row, 'machineOfflineNames') && (!machineOfflineNames || remoteAlertsAllowed !== true))
        || (credential.encryptionMode !== 'plain' && (credential.sessionLegacyEnvelopeKey || credential.sessionSelfWrappingKey)
            && remoteAlertsAllowed !== true)) return null;
    try {
        const url = new URL(apiEndpoint);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    } catch {
        return null;
    }
    return { v: 2, serverId, apiEndpoint, accountId, credential, settingsVersion, accountEncryptionVersion,
        registrationId, pushToken, previewCeiling,
        ...(machineOfflineNames ? { machineOfflineNames } : {}),
        ...(homeServerIdentityId ? { homeServerIdentityId } : {}),
        ...(typeof remoteAlertsAllowed === 'boolean' ? { remoteAlertsAllowed } : {}) };
}

export function parseHomeRemoteAlertPreparedContextEnvelope(value: unknown): HomeRemoteAlertPreparedContextEnvelopeV2 | null {
    let decoded = value;
    if (typeof decoded === 'string') {
        try {
            decoded = JSON.parse(decoded);
        } catch {
            return null;
        }
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
    const row = decoded as Record<string, unknown>;
    if (Object.keys(row).sort().join(',') !== 'homes,v' || row.v !== 2 || !Array.isArray(row.homes)) return null;
    const homes = row.homes.map(parseContext);
    if (homes.some((home) => home === null)) return null;
    const admitted = homes as HomeRemoteAlertPreparedContextV2[];
    const identities = new Set(admitted.map((home) => `${home.serverId}\u0000${home.accountId}`));
    return identities.size === admitted.length ? { v: 2, homes: admitted } : null;
}

export function applyHomeRemoteAlertPreparedContextMutation(
    current: HomeRemoteAlertPreparedContextEnvelopeV2 | null,
    mutation: Mutation,
): HomeRemoteAlertPreparedContextEnvelopeV2 | null {
    const homes = [...(current?.homes ?? [])].filter((row) => {
        if (mutation.kind === 'remove_home') return row.serverId !== mutation.serverId;
        const serverId = mutation.kind === 'upsert' ? mutation.context.serverId : mutation.serverId;
        const accountId = mutation.kind === 'upsert' ? mutation.context.accountId : mutation.accountId;
        return row.serverId !== serverId
            || row.accountId !== accountId
            || (mutation.kind === 'remove' && mutation.registrationId !== undefined && row.registrationId !== mutation.registrationId);
    });
    if (mutation.kind === 'upsert') homes.push(mutation.context);
    if (homes.length === 0) return null;
    homes.sort((a, b) => `${a.serverId}\u0000${a.accountId}`.localeCompare(`${b.serverId}\u0000${b.accountId}`));
    return { v: 2, homes };
}

/**
 * Atomically mutates the sole native derived projection. TokenStorage remains
 * authoritative; this exact-Home packet is revocable extension custody, not a
 * second credential registry or notification-specific key hierarchy.
 */
export function persistHomeRemoteAlertPreparedContext(mutation: Mutation): boolean {
    if (mutation.kind === 'upsert') {
        const context = mutation.context;
        if (Platform.OS === 'android') {
            const { token: _token, ...credential } = context.credential;
            if (prepareActivityNotificationContext(JSON.stringify({ v: 2, homes: [{ ...context, credential }] }))) return true;
            // A predecessor native reader cannot accept bearer-free bytes.
            // Retire that scoped projection while the native capability is unavailable.
            removeActivityNotificationContext(context.serverId, context.accountId);
            return false;
        }
        return prepareActivityNotificationContext(JSON.stringify({ v: 2, homes: [context] }));
    }
    return removeActivityNotificationContext(
        mutation.serverId,
        mutation.kind === 'remove' ? mutation.accountId : null,
        mutation.kind === 'remove' ? mutation.registrationId ?? null : null,
    );
}

export function buildHomeRemoteAlertPreparedCredential(
    credentials: AuthCredentials,
    accountEncryption: Pick<AccountEncryptionIdentity, 'mode' | 'rotatedContentKeyFingerprint'>,
    purpose: Readonly<{ accountNotice: boolean; sessionPreview: boolean }>,
): HomeRemoteAlertPreparedContextV2['credential'] | null {
    if (accountEncryption.mode === 'plain') return { token: credentials.token, encryptionMode: 'plain' };
    const storedRoot = isDataKeyAuthCredentials(credentials) ? credentials.encryption.contentRoot : undefined;
    if (storedRoot !== undefined && readCanonicalPaddedBase64DecodedLength(storedRoot) !== 32) return null;
    const rotated = Boolean(accountEncryption.rotatedContentKeyFingerprint
        || isRotatedContentAuthCredentials(credentials)
        || (isLegacyAuthCredentials(credentials) && credentials.recoveryLocator));
    let material: AccountScopedContentCryptoMaterial;
    try {
        material = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, rotated);
    } catch {
        return null;
    }

    const encryptionMode = material.type === 'legacy' ? 'legacy_e2ee' : 'e2ee';
    const contentRoot = material.contentRoot;
    let legacyKey: Uint8Array | undefined;
    let sessionKey: Uint8Array | undefined;
    let accountNoticeKey: Uint8Array | undefined;
    try {
        legacyKey = purpose.sessionPreview && !rotated && material.type !== 'contentRoot'
            ? resolveAccountContentSecretKey(material) : undefined;
        sessionKey = purpose.sessionPreview && contentRoot ? deriveDataKeySelfWrappingKeyV1(contentRoot, 'session') : undefined;
        accountNoticeKey = purpose.accountNotice && contentRoot
            ? deriveDataKeySelfWrappingKeyV1(contentRoot, ACCOUNT_NOTICE_DATA_KEY_PURPOSE)
            : undefined;
        return { token: credentials.token, encryptionMode,
            ...(legacyKey ? { sessionLegacyEnvelopeKey: encodeBase64(legacyKey, 'base64') } : {}),
            ...(sessionKey ? { sessionSelfWrappingKey: encodeBase64(sessionKey, 'base64') } : {}),
            ...(accountNoticeKey ? { accountNoticeSelfWrappingKey: encodeBase64(accountNoticeKey, 'base64') } : {}) };
    } finally {
        legacyKey?.fill(0);
        sessionKey?.fill(0);
        accountNoticeKey?.fill(0);
        contentRoot?.fill(0);
        if (material.type === 'legacy') material.secret.fill(0);
        else if (material.type === 'dataKey') material.machineKey.fill(0);
    }
}

// Credential mutation is the canonical revocation/rotation choke point. Any
// prepared generation for that exact Home becomes unusable immediately; the
// next push reconciliation can republish only after reading current credentials.
subscribeHomeCredentialMutations((event) => {
    try {
        persistHomeRemoteAlertPreparedContext({ kind: 'remove_home', serverId: event.serverId });
    } catch {
        // TokenStorage deliberately isolates observers from credential writes.
        // A failed local projection mutation cannot make removed credentials
        // usable by the Home, so the network boundary remains the final revoke.
    }
});

subscribeAccountSettingsPersistenceMutations((scope) => {
    try {
        persistHomeRemoteAlertPreparedContext({
            kind: 'remove', serverId: scope.serverId, accountId: scope.accountId,
        });
    } catch {
        // The current settings write remains authoritative; a native reader
        // that cannot be invalidated must fail its own loaded-context gate.
    }
});

subscribeLocalAttentionSettingsMutations(() => {
    clearActivityNotificationContext();
});

subscribeAccountEncryptionModeCacheInvalidation(({ home }) => {
    if (home) {
        persistHomeRemoteAlertPreparedContext({ kind: 'remove_home', serverId: home.profileId });
    } else {
        clearActivityNotificationContext();
    }
});
