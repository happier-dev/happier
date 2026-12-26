import { parseSessionOwnerMetadataEnvelopeV1, resolveSessionOwnerMetadataModeV1, SESSION_METADATA_LAYOUT_VERSION_V1, type SessionOwnerMetadataEnvelopeV1, validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readRetainedCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';

export type SessionOwnerMetadataAccountMode = "plain" | "e2ee";

export type SessionOwnerMetadataStoredOrigin = Readonly<{
    encryptionMode?: string | null;
    originKind?: string;
    originRunId?: string | null;
}>;

/** Stored identity eligible to retain opaque owner metadata across Account modes. */
export function canRetainEncryptedStepSessionOwnerMetadata(session: SessionOwnerMetadataStoredOrigin): boolean {
    return session.encryptionMode === 'e2ee' && session.originKind === 'run_step' && Boolean(session.originRunId);
}

export function resolveStoredSessionOwnerMetadataMode(params: Readonly<{
    accountMode: SessionOwnerMetadataAccountMode;
    session: Readonly<{ id?: string; accountId: string; encryptionMode?: string | null; runtimeMachineTarget?: unknown }>;
}>): SessionOwnerMetadataAccountMode {
    const { accountMode, session } = params;
    const placement = session.encryptionMode === 'plain' && session.id !== undefined && session.runtimeMachineTarget != null
        ? readRetainedCommittedSessionInputMachineTarget({ ...session, id: session.id, runtimeMachineTarget: session.runtimeMachineTarget })
        : undefined;
    return resolveSessionOwnerMetadataModeV1({ accountMode, sessionMode: session.encryptionMode,
        runtimePlacement: placement && 'kind' in placement ? placement : undefined });
}

/**
 * Parses the persisted layout-1 owner envelope at the Server Session boundary.
 */
export function parsePersistedSessionOwnerMetadataEnvelopeV1(params: Readonly<{
    metadataLayoutVersion: number;
    accountMode: SessionOwnerMetadataAccountMode;
    ownerMetadata: string | null;
}>): SessionOwnerMetadataEnvelopeV1 | null {
    if (
        params.metadataLayoutVersion
            !== SESSION_METADATA_LAYOUT_VERSION_V1
        || params.ownerMetadata === null
    ) {
        return null;
    }
    const explicit = parseSessionOwnerMetadataEnvelopeV1(
        params.ownerMetadata,
    );
    if (explicit !== null) {
        return validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
            accountMode: params.accountMode,
            envelope: explicit,
        }).ok
            ? explicit
            : null;
    }
    return null;
}
