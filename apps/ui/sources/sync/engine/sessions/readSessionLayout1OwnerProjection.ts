import { projectSessionLayout1OwnerMetadata, type SessionLayout1OwnerMetadataRead, type SessionLayout1OwnerProjection } from '@/sync/domains/session/projectSessionLayout1OwnerMetadata';
export { buildSessionOwnerMetadataUnavailableShell, projectSessionLayout1OwnerMetadata, type SessionLayout1OwnerMetadataRead, type SessionLayout1OwnerProjection } from '@/sync/domains/session/projectSessionLayout1OwnerMetadata';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createSessionOwnerMetadataResultOpenerV1, openAdmittedSessionOwnerMetadataEnvelopeV1, openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import {
    StoredSessionSharedMetadataV1Schema,
    resolveSessionOwnerMetadataModeV1,
    validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1,
    validateSessionOwnerMetadataEnvelopeForAccountModeV1,
    type SessionOwnerMetadataEnvelopeV1,
    type SessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { projectAccountEncryptionIdentity, sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';

import { isSessionAccessOwner, type NormalizedSessionAccessProjection } from './normalizeSessionAccessProjection';
import { ComposerOptionsInputV1Schema, projectComposerOptionsInputV1, type ComposerOptionsInputV1 } from '@happier-dev/protocol/embed/embedSessionOptionsV1';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { isDataKeyAuthCredentials, isRotatedContentAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { MetadataSchema, type Metadata } from '@happier-dev/session-core/state';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { isSessionContentReadable, type SessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionMetadataLayoutVersion } from './parsePlainSessionPayload';
import { SESSION_OWNER_METADATA_PROJECTION, type SessionOwnerMetadataAuthority, type SessionOwnerMetadataProjection } from '@/sync/domains/session/readSessionOwnerMetadataView';

/** Full AgentState is owner-private in layout 1, including presentation commands. */
export function isSessionAgentStateVisible(params: Readonly<{
    metadataLayoutVersion?: unknown;
    access?: NormalizedSessionAccessProjection | null;
    accessLevel?: unknown;
    /** Established by the owner-envelope reader or its retained opened projection. */
    ownerMetadataAvailable: boolean;
    contentAvailability: SessionContentAvailability | null;
}>): boolean {
    const layout = readSessionMetadataLayoutVersion(params.metadataLayoutVersion);
    if (layout === 0) return true;
    return layout === 1
        && isSessionAccessOwner(params.access, params.accessLevel)
        && params.ownerMetadataAvailable
        && isSessionContentReadable(params.contentAvailability);
}

/**
 * Owner-private identity/visibility that remains usable when the Session DEK is unavailable.
 *
 * `systemSessionV1` lives in the Account-encrypted owner envelope, not in Session-encrypted shared
 * metadata. An authenticated owner can therefore still classify a locked Session without making
 * the fact Home-readable or publishing it to recipients. Absence in a successfully opened strict
 * owner envelope proves this is not a hidden system Session. Its explicit name has the same
 * Account custody: displaying it does not require opening Session-encrypted shared content.
 * Other private workspace/runtime fields stay out of this locked projection.
 */
export function projectSessionLayout1LockedOwnerVisibility(
    ownerMetadataRead: SessionLayout1OwnerMetadataRead | null,
): Metadata | null {
    if (ownerMetadataRead?.kind !== 'owner') return null;
    const systemSessionV1 = ownerMetadataRead.ownerMetadata.system?.systemSessionV1;
    const name = ownerMetadataRead.ownerMetadata.workspace?.name;
    const parsed = MetadataSchema.safeParse(
        { ...(systemSessionV1 ? { systemSessionV1 } : {}), ...(name === undefined ? {} : { name }) },
    );
    return parsed.success ? parsed.data : null;
}

export function readSessionLayout1OwnerMetadata(params: Readonly<{
    access: NormalizedSessionAccessProjection | null;
    accountMode?: AccountEncryptionCurrentnessResponse['mode'];
    session?: Pick<V2SessionRecord, 'encryptionMode' | 'runtimePlacement'>;
    accountCurrentness?: AccountEncryptionCurrentnessResponse | AccountEncryptionIdentity;
    /** The containing finite Account read has already bound this material to its identity. */
    readAccountMaterial?: () => AccountScopedContentCryptoMaterial | null;
    /** A finite list read can reuse the same owner-domain key across its validated ciphertexts. */
    openAccountOwnerMetadata?: (material: AccountScopedContentCryptoMaterial, ciphertext: string) => ReturnType<ReturnType<typeof createSessionOwnerMetadataResultOpenerV1>>;
    onStoredOwnerMetadata?: (value: unknown) => void;
    credentials: AuthCredentials;
    composerOptionsInput?: ComposerOptionsInputV1 | null;
    composerOptionsGrant?: ApiTokenGrantV1 | null;
    previousProjection?: SessionOwnerMetadataProjection | null;
}> & (
    | Readonly<{ ownerMetadataAdmission: 'stored'; ownerMetadataEnvelope: SessionOwnerMetadataEnvelopeV1 | null | undefined }>
    | Readonly<{ ownerMetadataAdmission?: undefined; ownerMetadataEnvelope: unknown }>
)): SessionLayout1OwnerMetadataRead {
    if (!params.access) return { kind: 'unavailable', reason: 'access_unavailable' };
    const ownerMetadataMode = params.accountMode && resolveSessionOwnerMetadataModeV1({ accountMode: params.accountMode,
        sessionMode: params.session?.encryptionMode, runtimePlacement: params.session?.runtimePlacement });
    if (params.composerOptionsInput !== undefined) {
        if (params.composerOptionsInput !== null) {
            const parsed = ComposerOptionsInputV1Schema.safeParse(params.composerOptionsInput);
            return parsed.success
                ? { kind: 'composer', ownerMetadataView: null, composerOptionsInput: parsed.data }
                : { kind: 'unavailable', reason: 'invalid_envelope' };
        }
        if (ownerMetadataMode !== 'plain' || params.access.role === 'recipient' || params.ownerMetadataEnvelope == null) {
            return { kind: 'composer', ownerMetadataView: null, composerOptionsInput: null };
        }
        const opened = params.ownerMetadataAdmission === 'stored'
            ? openAdmittedSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: params.ownerMetadataEnvelope, material: null })
            : openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: params.ownerMetadataEnvelope, material: null });
        if (!opened.ok) return { kind: 'unavailable', reason: opened.reason };
        return { kind: 'composer', ownerMetadataView: null, composerOptionsInput: projectComposerOptionsInputV1(opened.ownerMetadata.runtime, params.composerOptionsGrant ?? null) };
    }
    if (params.access.role === 'recipient') {
        return { kind: 'recipient' };
    }
    if (params.ownerMetadataEnvelope === null || params.ownerMetadataEnvelope === undefined) {
        return { kind: 'unavailable', reason: 'invalid_envelope' };
    }
    if (!ownerMetadataMode) {
        return {
            kind: 'unavailable',
            reason: 'account_currentness_unavailable',
        };
    }

    if (ownerMetadataMode === 'e2ee' && !params.onStoredOwnerMetadata && params.previousProjection?.canReuse?.(params)) return params.previousProjection;

    const validated = params.ownerMetadataAdmission === 'stored'
        ? validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
            accountMode: ownerMetadataMode, envelope: params.ownerMetadataEnvelope,
        })
        : validateSessionOwnerMetadataEnvelopeForAccountModeV1({
            accountMode: ownerMetadataMode, envelope: params.ownerMetadataEnvelope,
        });
    if (!validated.ok) {
        return { kind: 'unavailable', reason: validated.reason };
    }
    const material = validated.envelope.t === 'encrypted'
        ? (() => {
            try {
                if (params.readAccountMaterial) return params.readAccountMaterial();
                return params.accountCurrentness && !params.accountCurrentness.rotatedContentKeyFingerprint
                    ? resolveCurrentAccountScopedCryptoMaterialSnapshot({ credentials: params.credentials, accountCurrentness: params.accountCurrentness,
                        includeContentRoot: validated.envelope.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX) })?.material ?? null
                    : null;
            } catch {
                return null;
            }
        })()
        : null;
    let ownerMetadata;
    if (validated.envelope.t === 'plain') {
        ownerMetadata = validated.envelope.v;
    } else {
        const ciphertext = validated.envelope.c;
        if (!material || (ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX) && !material.contentRoot)) {
            return { kind: 'unavailable', reason: 'material_unavailable' };
        }
        // The envelope and persisted mode were admitted above. Open its ciphertext without
        // sending the parsed envelope through the raw-input reader again.
        const opened = params.openAccountOwnerMetadata
            ? params.openAccountOwnerMetadata(material, ciphertext)
            : createSessionOwnerMetadataResultOpenerV1(material)(ciphertext, params.onStoredOwnerMetadata !== undefined);
        if (!opened.ok) return { kind: 'unavailable', reason: opened.reason };
        ownerMetadata = opened.ownerMetadata;
        params.onStoredOwnerMetadata?.(opened.rawOwnerMetadata);
    }
    // Reuse equal plain owner facts only under the same captured Account authority.
    if (validated.envelope.t === 'plain' && params.previousProjection?.ownerMetadataEnvelope.t === 'plain'
        && params.previousProjection.isCurrentAuthority?.(params)
        && (params.previousProjection.ownerMetadata === ownerMetadata || sameStrictJsonValue(params.previousProjection.ownerMetadata, ownerMetadata, { omitUndefinedObjectMembers: true }))) return params.previousProjection;
    const { credentials, accountMode } = params;
    const ciphertext = validated.envelope.t === 'encrypted' ? validated.envelope.c : null;
    const token = credentials.token;
    const secret = 'secret' in credentials ? credentials.secret : undefined;
    const machineKey = isDataKeyAuthCredentials(credentials) ? credentials.encryption.machineKey : undefined;
    const publicKey = isDataKeyAuthCredentials(credentials) ? credentials.encryption.publicKey : undefined;
    const rotatedRoot = isRotatedContentAuthCredentials(credentials) ? credentials.rotatedContent.contentRoot : undefined;
    const accountEncryptionIdentity = params.accountCurrentness
        ? 'version' in params.accountCurrentness ? projectAccountEncryptionIdentity(params.accountCurrentness) : params.accountCurrentness
        : undefined;
    const matchesCredentials = (candidate: AuthCredentials) => candidate.token === token
        && ('secret' in candidate ? candidate.secret : undefined) === secret
        && (isDataKeyAuthCredentials(candidate) ? candidate.encryption.machineKey : undefined) === machineKey
        && (isDataKeyAuthCredentials(candidate) ? candidate.encryption.publicKey : undefined) === publicKey
        && (isRotatedContentAuthCredentials(candidate) ? candidate.rotatedContent.contentRoot : undefined) === rotatedRoot;
    const isCurrentAuthority = (next: SessionOwnerMetadataAuthority) => (next.accountMode ?? next.accountCurrentness?.mode) === accountMode
        && matchesCredentials(credentials) && matchesCredentials(next.credentials)
        && (accountEncryptionIdentity
            ? Boolean(next.accountCurrentness && sameAccountEncryptionIdentity(accountEncryptionIdentity, next.accountCurrentness))
            : next.accountCurrentness === undefined);
    return {
        kind: 'owner',
        ownerMetadataEnvelope: validated.envelope,
        ownerMetadata,
        isCurrentAuthority,
        accountEncryptionIdentity,
        ...(ciphertext === null ? {} : { canReuse: (next: Parameters<NonNullable<SessionOwnerMetadataProjection['canReuse']>>[0]) => {
            if (!isCurrentAuthority(next)) return false;
            const envelope = next.ownerMetadataEnvelope;
            // Identity comparison only: unknown extensions still take the canonical strict reader.
            return envelope !== null && typeof envelope === 'object' && !Array.isArray(envelope)
                && Object.keys(envelope).length === 2
                && Object.keys(envelope).every(key => key === 't' || key === 'c')
                && 't' in envelope && envelope.t === 'encrypted'
                && 'c' in envelope && envelope.c === ciphertext;
        } }),
    };
}

/**
 * A layout-1 tuple frame leaves out an owner envelope it did not change (docs/protocol.md,
 * `update-session`). The retained owner read then stays exact for the next shared revision:
 * re-project it with the frame's shared metadata instead of re-reading the Session.
 * Only the immediately following revision qualifies; a gap, a present envelope or any
 * unreadable input returns null and the caller keeps its canonical targeted re-read.
 */
export function carrySessionLayout1OwnerProjection(params: Readonly<{
    previous: Readonly<{
        metadataLayoutVersion?: unknown;
        metadataVersion: number;
        [SESSION_OWNER_METADATA_PROJECTION]?: SessionOwnerMetadataProjection | null;
    }>;
    frame: Readonly<{ ownerMetadata?: unknown; metadataLayoutVersion?: unknown; metadataVersion: number }>;
    sharedMetadata: unknown;
}>): Extract<SessionLayout1OwnerProjection, { kind: 'owner' }> | null {
    const retained = params.previous[SESSION_OWNER_METADATA_PROJECTION];
    if (params.frame.ownerMetadata !== undefined || !retained?.ownerMetadataView
        || readSessionMetadataLayoutVersion(params.previous.metadataLayoutVersion) !== 1
        || readSessionMetadataLayoutVersion(params.frame.metadataLayoutVersion) !== 1
        || retained.admittedMetadataVersion !== params.previous.metadataVersion
        || params.frame.metadataVersion !== params.previous.metadataVersion + 1) return null;
    const sharedMetadata = StoredSessionSharedMetadataV1Schema.safeParse(params.sharedMetadata);
    if (!sharedMetadata.success) return null;
    const carried = projectSessionLayout1OwnerMetadata({
        sharedMetadata: sharedMetadata.data,
        ownerMetadataRead: retained,
        metadataVersion: params.frame.metadataVersion,
    });
    return carried.kind === 'owner' ? carried : null;
}
