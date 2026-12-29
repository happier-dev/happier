import { isDeepStrictEqual } from 'node:util';

import { readSessionModelSelectionV2FromMetadata, resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createModelIntentV2MetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { SessionModelSelectionV2Schema, readSessionModelSelectionProviderConnectionId, type SessionModelSelection, type SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams';
import { isRequestedTeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { SessionTeamCredentialBindingRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';

import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { resolveExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import type { StoredCredentials } from '@/persistence';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

type AccountBinding = Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;

/** Whether the Home's record already names the account this start runs on. */
export function isSessionPoolTeamAccountCurrent(
    accepted: SessionTeamCredentialBindingIntentV1 | null | undefined, desired: AccountBinding | null,
): boolean {
    if (accepted?.slot.kind !== 'provider_model' || accepted.resourceId === null) return desired === null;
    if (!desired) return false;
    const model = accepted.providerModelSelection;
    return accepted.resourceId === desired.resourceId && accepted.teamId === desired.teamId
        && accepted.deliveryMode === desired.deliveryMode
        && accepted.expectedResourceRevision === desired.expectedResourceRevision
        && (!model || isRequestedTeamCredentialProviderModelSelectionV1(model, desired.providerModelSelection));
}

/**
 * Records at the Home which shared account a Session's pool runs on, or that it runs on none, through the
 * write a direct pick of that account makes. The person's saved choice stays the pool or gateway.
 */
export async function writeSessionPoolTeamAccount(input: Readonly<{
    credentials: StoredCredentials;
    sessionId: string;
    choice: SessionModelSelection;
    binding: AccountBinding | null;
    attach: SessionAttachFilePayload;
    signal?: AbortSignal;
}>): Promise<Readonly<{ choice: SessionModelSelectionV2; attach: SessionAttachFilePayload }>> {
    const { credentials, sessionId, signal } = input;
    // The Home takes the account beside the choice only in the epoch that names its source.
    const choice = input.choice.v === 2 ? input.choice : SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: input.choice.updatedAt,
        ref: input.choice.ref.providerConnectionId === null
            ? { source: 'native', agentTargetKey: input.choice.ref.agentTargetKey, modelId: input.choice.ref.modelId }
            : { source: 'account_provider_connection', ...input.choice.ref } });
    const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: credentials.token, sessionId, signal });
    if (!rawSession) throw Object.assign(new Error('The Session is unavailable'), { code: 'session_not_found' });
    const candidate = createModelIntentV2MetadataCasCandidate({ selection: choice });
    try {
        await updateSessionMetadataWithRetry({
            token: credentials.token, credentials, sessionId, rawSession,
            teamCredentialBindings: [input.binding ?? { v: 1, slot: { kind: 'provider_model' }, resourceId: null }],
            updater: metadata => {
                // A choice the person saved while this start was prepared wins; the start no longer describes it.
                const saved = readSessionModelSelectionV2FromMetadata(metadata)
                    ?? resolveModelSelectionIntentFromSessionMetadata(metadata, choice.ref.agentTargetKey);
                if (saved && saved.updatedAt > choice.updatedAt && !('ref' in saved && isDeepStrictEqual(saved.ref, choice.ref))) {
                    throw new SessionTeamCredentialLaunchUnavailableError();
                }
                return candidate.update(metadata);
            },
            ...(signal ? { currentness: { signal } } : {}),
        });
    } catch (error) {
        const reason = error instanceof Error && 'code' in error && error.code === 'session_team_credential_binding_rejected'
            ? SessionTeamCredentialBindingRejectionV1Schema.safeParse(Reflect.get(error, 'reason')) : null;
        throw reason?.success ? new SessionTeamCredentialBindingRejectedError(reason.data) : error;
    }
    const current = await resolveExistingSessionAttachContext({ token: credentials.token, sessionId, credentials });
    if (!current.ok || !current.attachPayload.snapshot) throw new SessionTeamCredentialLaunchUnavailableError();
    const { committedLaunchTuple: _replaced, ...snapshot } = input.attach.snapshot ?? {};
    return {
        choice: { ...choice, updatedAt: candidate.readState().updatedAt ?? choice.updatedAt },
        attach: { ...input.attach, snapshot: { ...snapshot, ...current.attachPayload.snapshot } },
    };
}
