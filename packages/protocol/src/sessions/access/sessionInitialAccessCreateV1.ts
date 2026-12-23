import { sealPreparedSessionGrantRecipientV1, SessionRecipientEnvelopeBindingError } from './sessionRecipientEnvelopeBindingV1.js';
import { addSessionShareRecipientsV1 } from '../metadata/sessionMetadataSchemasV1.js';
import { readShareStatementRecipientV1 } from '../../teams/shareStatementV1.js';
import { SessionInitialAccessMaterializedV1Schema, type SessionInitialAccessDraftV1, type SessionInitialAccessMaterializedV1 } from './sessionInitialAccessDraftV1.js';

export class SessionInitialAccessEnvelopeHostError extends Error {
  constructor(
    readonly code:
      | 'not_authenticated'
      | 'credential_scope_denied'
      | 'recipient_key_unavailable'
      | 'session_access_invalid_recipient_envelope'
      | 'session_access_request_failed'
      | 'session_access_subject_not_found'
      | 'session_data_key_unavailable'
      | 'unsupported_action',
    readonly status?: number,
  ) {
    super(code);
    this.name = 'SessionInitialAccessEnvelopeHostError';
  }
}

/** A creator's E2EE grants carry their share statement from birth. */
export function addSessionInitialAccessShareStatement<T extends Readonly<Record<string, unknown>>>(
  metadata: T,
  fields: Readonly<{ initialAccess?: SessionInitialAccessDraftV1; primaryTeamId?: string | null }>,
  sessionEncryptionMode: 'e2ee' | 'plain',
): T {
  if (sessionEncryptionMode === 'plain') return metadata;
  return addSessionShareRecipientsV1(metadata, [
    ...(fields.primaryTeamId ? [{ kind: 'team' as const, teamId: fields.primaryTeamId }] : []),
    ...(fields.initialAccess?.grants ?? []).map(({ subject }) => readShareStatementRecipientV1(subject)),
  ]);
}

/** Materializes direct-recipient grants using the canonical verified recipient-key adapter. */
export async function materializeSessionInitialAccessCreateFields(params: Readonly<{
  fields: Readonly<{ initialAccess?: SessionInitialAccessDraftV1; primaryTeamId?: string | null }>;
  sessionEncryptionMode: 'e2ee' | 'plain';
  sessionDataKey: Uint8Array | null;
  randomBytes(length: number): Uint8Array;
  homeId?: string | null;
  readRecipient(accountId: string): Promise<unknown>;
}>): Promise<Readonly<{ initialAccess?: SessionInitialAccessMaterializedV1; primaryTeamId?: string | null }>> {
  if (params.sessionEncryptionMode === 'plain' || params.fields.initialAccess === undefined) {
    return params.fields;
  }

  const grants = await Promise.all(params.fields.initialAccess.grants.map(async (grant) => {
    if (grant.subject.kind !== 'account') return grant;
    // Caller-authored creation remains key-free. If an internal caller carries
    // stale physical material, replace it from current server readiness rather
    // than turning the caller into a second key-currentness authority.
    const keyFreeGrant = {
      subject: grant.subject,
      accessLevel: grant.accessLevel,
      canApprovePermissions: grant.canApprovePermissions,
    };
    if (params.sessionDataKey === null) throw new SessionInitialAccessEnvelopeHostError('session_data_key_unavailable');
    const accountId = grant.subject.accountId;
    try {
      const accountEnvelopeInput = await sealPreparedSessionGrantRecipientV1({
        prepared: await params.readRecipient(accountId), accountId, homeId: params.homeId,
        dataKey: params.sessionDataKey, randomBytes: params.randomBytes,
      });
      return accountEnvelopeInput ? { ...keyFreeGrant, accountEnvelopeInput } : keyFreeGrant;
    } catch (error) {
      if (error instanceof SessionRecipientEnvelopeBindingError) throw new SessionInitialAccessEnvelopeHostError(error.code);
      throw error;
    }
  }));

  return {
    ...params.fields,
    initialAccess: SessionInitialAccessMaterializedV1Schema.parse({ grants }),
  };
}

