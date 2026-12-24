import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { SessionAwarenessOriginV1Schema } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionMetadataOwnerPatchV1Schema, type SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { openWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { isAutomationApiErrorCode } from '@/sync/api/automations/apiAutomationHttp';
import { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { Encryption } from '@/sync/encryption/encryption';
import type { ServedSessionKeyRow } from '@/sync/encryption/readTransferableSessionDataKey';
import { emitSessionMetadataTuplePatch } from '@/sync/runtime/orchestration/serverScopedRpc/emitSessionMetadataUpdateWithServerScope';
import { fetchLiveOwnedMachineRows } from '@/sync/engine/machines/syncMachines';
import type { ServerFetch } from '@/sync/http/client';
import { readSessionAccessRole } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readServedSessionKeyRow } from './servedSessionKeyRow';
import type { BoundEnvelopeAuthority } from './sessionDataKeyEnvelopeTransport';

type StepSessionRow = ServedSessionKeyRow & Readonly<{ origin?: unknown; ownerMetadata?: unknown }>;

/** The Workflow Run a Session says it is a step of. Only the Run's key proves it. */
export function readStepSessionRunId(origin: unknown): string | null {
    const parsed = SessionAwarenessOriginV1Schema.safeParse(origin);
    return parsed.success && parsed.data.kind === 'run_step' ? parsed.data.runId ?? null : null;
}

/**
 * Opens a step Session that another person's computer started for this Account's own encrypted Run.
 * Its key must follow from the Run key, and the Run key must be one this Account sealed: the Home
 * can address a key to the Account, but it can't make either of those.
 */
async function openWorkflowStepSession(params: Readonly<{
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    encryption: Pick<Encryption, 'decryptEncryptionKey'>;
    request: ServerFetch;
    check: () => void;
    signal?: AbortSignal;
    sessionId: string;
    row: Pick<StepSessionRow, 'origin' | 'dataEncryptionKey' | 'ownerMetadata'>;
}>): Promise<Readonly<{ dataKey: Uint8Array; ownerMetadata: SessionOwnerMetadataV1 }> | null> {
    const { scope, credentials, encryption, request, check, signal, row, sessionId } = params;
    const runId = readStepSessionRunId(row.origin);
    if (!runId || typeof row.dataEncryptionKey !== 'string') return null;
    const opening = { serverId: scope.serverId, workClass: 'interactive', signal } as const;
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await createWorkflowRunAccountStorage({
        credentials, serverId: scope.serverId, request, assertCurrent: check,
    }).execute({ operation: 'run-key.census', runId }, { signal }));
    const runEnvelope = census.callerDataEncryptionKey;
    if (census.runId !== runId || census.ownerAccountId !== scope.accountId || !runEnvelope
        || readEncryptedDataKeyEnvelopeV1Base64Tag(runEnvelope) !== ENCRYPTED_DATA_KEY_SELF_TAG) return null;
    const runDataKey = await encryption.decryptEncryptionKey(runEnvelope, { ...opening, dataKeyPurpose: 'workflow-run' });
    const dataKey = await encryption.decryptEncryptionKey(row.dataEncryptionKey, { ...opening, dataKeyPurpose: 'session' });
    check();
    if (!runDataKey || !dataKey) return null;
    const ownerMetadata = openWorkflowStepSessionOwnerFactsV1({ runDataKey, sessionId, sessionDataKey: dataKey, ownerMetadata: row.ownerMetadata });
    const machineId = ownerMetadata?.workspace?.machineId;
    if (!ownerMetadata || !machineId) return null;
    // The other computer wrote these facts. They can't make the Session continue on one of the person's own computers.
    const own = await fetchLiveOwnedMachineRows({ credentials, accountId: scope.accountId, daemonStateScope: 'active', request, signal });
    check();
    return own.some(machine => machine.id === machineId) ? null : { dataKey, ownerMetadata };
}

/**
 * The owner facts of a step Session when the person turns encryption off and the Account's own key doesn't open them.
 * `null` stops the change. Without its Run the facts can't be recovered, so only then the Session goes on without its
 * folder and computer; it still has to be one whose key the person holds.
 */
export async function readStepSessionOwnerFactsForPlain(params: Parameters<typeof openWorkflowStepSession>[0]): Promise<SessionOwnerMetadataV1 | null> {
    const { scope, credentials, encryption, request, check, signal, row } = params;
    const runId = readStepSessionRunId(row.origin);
    if (!runId || typeof row.dataEncryptionKey !== 'string'
        || readEncryptedDataKeyEnvelopeV1Base64Tag(row.dataEncryptionKey) !== ENCRYPTED_DATA_KEY_OTHER_TAG) return null;
    // The key census answers for a missing Run as for one about to start, so ask for the Run itself. A failed or refused read stops the change.
    const runExists = await createWorkflowRunAccountStorage({ credentials, serverId: scope.serverId, request, assertCurrent: check })
        .execute({ operation: 'get', runId }, { signal })
        .then(() => true, error => { if (isAutomationApiErrorCode(error, 'run_not_found')) return false; throw error; });
    if (runExists) return (await openWorkflowStepSession(params))?.ownerMetadata ?? null;
    const dataKey = await encryption.decryptEncryptionKey(row.dataEncryptionKey, { serverId: scope.serverId, workClass: 'interactive', signal, dataKeyPurpose: 'session' });
    check();
    dataKey?.fill(0);
    return dataKey ? { v: 1 } : null;
}

/**
 * Seals the owner facts of such a Session for this Account. The key stays the received one: the other computer made it and
 * still has it, so nothing sealed with it may count as written by this Account.
 */
export async function claimWorkflowStepSession(params: BoundEnvelopeAuthority & Readonly<{ sessionId: string }>): Promise<boolean> {
    const { authority, guard, sessionId } = params;
    const { credentials, encryption } = authority.context;
    const row: (StepSessionRow & Readonly<{ metadataVersion?: unknown; agentState?: unknown; agentStateVersion?: unknown }>) | null =
        await readServedSessionKeyRow({ authority, sessionId, check: guard.check });
    if (!row || !credentials || !encryption || typeof row.dataEncryptionKey !== 'string'
        || readSessionAccessRole(row, { allowLegacy: true }) !== 'owner') return false;
    const opened = await openWorkflowStepSession({ scope: authority.scope, credentials, encryption, request: authority.request,
        check: guard.check, signal: guard.signal, sessionId, row });
    if (!opened) return false;
    const account = await resolveAccountScopedStorageContext(credentials, { encryption, request: authority.request,
        serverId: authority.scope.serverId, usage: 'fresh-authority', signal: guard.signal });
    if (account.mode !== 'e2ee') return false;
    const written = await emitSessionMetadataTuplePatch({ sessionId, request: authority.request, assertCurrent: guard.check,
        patch: SessionMetadataOwnerPatchV1Schema.parse({
            mode: 'owner', metadataLayoutVersion: 1,
            expectedOwnerMetadata: row.ownerMetadata,
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: account.material, writePolicy: account.writePolicy,
                ownerMetadata: opened.ownerMetadata, randomBytes: getRandomBytes }),
            sharedMetadata: { ciphertext: row.metadata, expectedVersion: row.metadataVersion },
            agentState: { ciphertext: row.agentState ?? null, expectedVersion: row.agentStateVersion },
        }) });
    // Another of the person's devices, or the running step, changed the row first: the next read decides.
    return written.result === 'success' || written.result === 'version-mismatch';
}
