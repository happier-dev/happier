import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { assertUiSessionEncryptionModeAllowed, resolveUiClientEncryptionRequirementForScope } from '@/sync/domains/settings/clientEncryptionRequirement';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { SessionDraftContext } from '@/sync/encryption/sessionDraftEncryption';
import type { SessionContentReader } from '@/sync/encryption/scopedAccountEncryption';

/** A draft cipher uses the exact Home's held Session mode and Account's Session reader. */
export function readSessionDraftContext(
    scope: ServerAccountScope,
    sessionId: string,
    encryption: Pick<SessionContentReader, 'getSessionEncryption'> | null,
    resolvedMode?: 'plain' | 'e2ee',
): SessionDraftContext {
    const state = readRegisteredStorageState();
    const held = state?.sessions[sessionId];
    const mode = resolvedMode ?? (held && areServerProfileIdentifiersEquivalent(held.serverId, scope.serverId)
        ? held.encryptionMode
        : state && readSessionListRowForServerId(state.sessionListRowsByServerId, scope.serverId, sessionId)?.encryptionMode);
    if (!mode) return null;
    assertUiSessionEncryptionModeAllowed({
        mode,
        requirement: resolveUiClientEncryptionRequirementForScope({ scope, focusedSettings: state?.settings ?? {} }),
    });
    return mode === 'plain' ? { mode } : { mode, encryption: encryption?.getSessionEncryption(sessionId) ?? null };
}
