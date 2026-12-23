import { projectAdmittedSessionOwnerCompatibilityViewV1, type OpenSessionOwnerMetadataEnvelopeV1Result, type SessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectComposerOptionsInputV1, type ComposerOptionsInputV1 } from '@happier-dev/protocol/embed/embedSessionOptionsV1';
import { MetadataSchema, type Metadata } from '@happier-dev/session-core/state';

import type { SessionContentAvailability } from './encryptedContentAvailability';
import { SESSION_OWNER_METADATA_PROJECTION, type SessionOwnerMetadataProjection } from './readSessionOwnerMetadataView';

/** One safe outcome when the layout-1 owner view cannot be opened or projected. */
export function buildSessionOwnerMetadataUnavailableShell<T extends Readonly<{
    metadata: unknown;
    ownerMetadataView?: unknown;
    composerOptionsInput?: unknown;
    agentState: unknown;
    encryptedContentAvailability?: SessionContentAvailability | null;
    [SESSION_OWNER_METADATA_PROJECTION]?: unknown;
}>>(session: T, reason: SessionLayout1OwnerMetadataUnavailable['reason'] | undefined): Omit<T, 'metadata' | 'ownerMetadataView' | 'composerOptionsInput' | 'agentState' | 'encryptedContentAvailability' | typeof SESSION_OWNER_METADATA_PROJECTION> & Readonly<{
    [SESSION_OWNER_METADATA_PROJECTION]: null;
    metadata: null;
    ownerMetadataView: null;
    composerOptionsInput: null;
    agentState: null;
    encryptedContentAvailability: 'encrypted_content_unavailable' | 'update_required';
}> {
    const {
        metadata: _metadata,
        ownerMetadataView: _ownerMetadataView,
        composerOptionsInput: _composerOptionsInput,
        agentState: _agentState,
        encryptedContentAvailability: _contentAvailability,
        [SESSION_OWNER_METADATA_PROJECTION]: _ownerMetadataProjection,
        ...safeSession
    } = session;
    return {
        ...safeSession,
        [SESSION_OWNER_METADATA_PROJECTION]: null,
        metadata: null,
        ownerMetadataView: null,
        composerOptionsInput: null,
        agentState: null,
        encryptedContentAvailability: reason === 'update_required' ? reason : 'encrypted_content_unavailable',
    };
}

export type SessionLayout1OwnerProjection =
    | Readonly<{ kind: 'recipient' }>
    | Readonly<{ kind: 'composer'; ownerMetadataView: null; composerOptionsInput: ComposerOptionsInputV1 | null }>
    | Readonly<SessionOwnerMetadataProjection & {
        ownerMetadataView: Metadata;
        composerOptionsInput: ComposerOptionsInputV1;
      }>
    | SessionLayout1OwnerMetadataUnavailable;

export type SessionLayout1OwnerMetadataUnavailable = Readonly<{
    kind: 'unavailable';
    reason:
        | 'access_unavailable'
        | 'account_currentness_unavailable'
        | Extract<OpenSessionOwnerMetadataEnvelopeV1Result, { ok: false }>['reason'];
}>;

export type SessionLayout1OwnerMetadataRead =
    | Readonly<{ kind: 'recipient' }>
    | Extract<SessionLayout1OwnerProjection, { kind: 'composer' }>
    | SessionOwnerMetadataProjection
    | SessionLayout1OwnerMetadataUnavailable;

function hasProjectedOwnerMetadata(read: SessionOwnerMetadataProjection): read is Extract<SessionLayout1OwnerProjection, { kind: 'owner' }> {
    return read.ownerMetadataView !== undefined && read.composerOptionsInput !== undefined;
}

export function projectSessionLayout1OwnerMetadata(params: Readonly<{
    sharedMetadata: SessionSharedMetadataV1;
    ownerMetadataRead: SessionLayout1OwnerMetadataRead;
    metadataVersion?: number;
}>): SessionLayout1OwnerProjection {
    if (params.ownerMetadataRead.kind !== 'owner') {
        return params.ownerMetadataRead;
    }
    const sharedMetadataSignature = JSON.stringify(params.sharedMetadata);
    // The existing owner read already admitted this envelope under current access,
    // mode and credentials. Reuse its full projection only for the same shared
    // content and tuple, not merely the presence of its Symbol.
    if (hasProjectedOwnerMetadata(params.ownerMetadataRead)
        && params.ownerMetadataRead.admittedMetadataVersion === params.metadataVersion
        && params.ownerMetadataRead.sharedMetadataSignature === sharedMetadataSignature) return params.ownerMetadataRead;
    const ownerMetadataView = MetadataSchema.safeParse(
        projectAdmittedSessionOwnerCompatibilityViewV1({
            sharedMetadata: params.sharedMetadata,
            ownerMetadata: params.ownerMetadataRead.ownerMetadata,
        }),
    );
    if (!ownerMetadataView.success) {
        return { kind: 'unavailable', reason: 'invalid_envelope' };
    }
    return {
        ...params.ownerMetadataRead,
        sharedMetadataSignature,
        admittedMetadataVersion: params.metadataVersion,
        ownerMetadataView: ownerMetadataView.data,
        composerOptionsInput: projectComposerOptionsInputV1(ownerMetadataView.data),
    };
}
