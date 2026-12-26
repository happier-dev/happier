import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';
import { isMachineRetiredForKeyPreparationV1 } from '@happier-dev/protocol/machines/prepareMachineDataKeyEnvelopesV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionMetadataOwnerPatchV1Schema, type SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { matchesArmedWorkflowRunKeyV1, openWorkflowStepSessionOwnerFactsV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { isAutomationApiErrorCode } from '@/sync/api/automations/apiAutomationHttp';
import { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import { readMachineRows } from '@/sync/api/machines/machineRowsApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { readStepSessionRunId } from '@/sync/domains/session/readStepSessionRunId';
import { resolveAccountScopedStorageContext, type AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { Encryption } from '@/sync/encryption/encryption';
import type { ServedSessionKeyRow } from '@/sync/encryption/readTransferableSessionDataKey';
import { emitSessionMetadataTuplePatch } from '@/sync/runtime/orchestration/serverScopedRpc/emitSessionMetadataUpdateWithServerScope';
import { isMachineRowOwnedBy } from '@/sync/engine/machines/syncMachines';
import type { ServerFetch } from '@/sync/http/client';
import { readSessionAccessRole } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readServedSessionKeyRow } from './servedSessionKeyRow';
import type { BoundEnvelopeAuthority } from './sessionDataKeyEnvelopeTransport';

type StepSessionRow = ServedSessionKeyRow & Readonly<{ origin?: unknown; ownerMetadata?: unknown }>;

export type StepSessionOwnerFactsForPlain = SessionOwnerMetadataV1 | 'retain' | null;

/**
 * Opens a step Session that a computer without the Account's sign-in started for its own encrypted Run.
 * The Account's device seals the Run key or authorizes it when saving an armed trigger.
 */
async function openWorkflowStepSession(params: Readonly<{
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    encryption: Encryption;
    request: ServerFetch;
    check: () => void;
    signal?: AbortSignal;
    sessionId: string;
    row: Pick<StepSessionRow, 'origin' | 'dataEncryptionKey' | 'ownerMetadata'>;
}>, parent?: Readonly<{ response: unknown }>): Promise<Readonly<{
    ownerMetadata: SessionOwnerMetadataV1;
    account?: Extract<AccountScopedStorageContext, { mode: 'e2ee' }>;
}> | 'retain' | null> {
    const { scope, credentials, encryption, request, check, signal, row, sessionId } = params;
    const runId = readStepSessionRunId(row.origin);
    if (!runId || typeof row.dataEncryptionKey !== 'string') return null;
    const opening = { serverId: scope.serverId, workClass: 'interactive', signal } as const;
    const storage = createWorkflowRunAccountStorage({ credentials, serverId: scope.serverId, request, assertCurrent: check });
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await storage.execute({ operation: 'run-key.census', runId }, { signal }));
    const runEnvelope = census.callerDataEncryptionKey;
    if (census.runId !== runId || census.ownerAccountId !== scope.accountId || !runEnvelope) return null;
    const runTag = readEncryptedDataKeyEnvelopeV1Base64Tag(runEnvelope);
    if (runTag !== ENCRYPTED_DATA_KEY_SELF_TAG && runTag !== ENCRYPTED_DATA_KEY_OTHER_TAG) return null;
    const runDataKey = await encryption.decryptEncryptionKey(runEnvelope, { ...opening, dataKeyPurpose: 'workflow-run' });
    const dataKey = await encryption.decryptEncryptionKey(row.dataEncryptionKey, { ...opening, dataKeyPurpose: 'session' });
    check();
    if (!runDataKey || !dataKey) return null;
    const ownerMetadata = openWorkflowStepSessionOwnerFactsV1({ runDataKey, sessionId, sessionDataKey: dataKey, ownerMetadata: row.ownerMetadata });
    const machineId = ownerMetadata?.workspace?.machineId;
    if (!ownerMetadata || !machineId) return null;
    let account: Extract<AccountScopedStorageContext, { mode: 'e2ee' }> | undefined;
    if (runTag === ENCRYPTED_DATA_KEY_OTHER_TAG) {
        const response = parent ? parent.response : await storage.execute({ operation: 'get', runId }, { signal });
        const run = WorkflowRunSummaryV1Schema.safeParse(response && typeof response === 'object' && 'run' in response ? response.run : undefined);
        if (!run.success || run.data.id !== runId || run.data.ownerAccountId !== scope.accountId || run.data.origin.kind !== 'automation') return null;
        const { automationId } = run.data.origin;
        const homeId = resolvePortableServerIdentityForRoutingId(scope.serverId);
        if (!homeId) return null;
        const current = await resolveAccountScopedStorageContext(credentials, { encryption, request,
            serverId: scope.serverId, usage: 'fresh-authority', signal });
        if (current.mode !== 'e2ee' || !current.material.contentRoot) return null;
        const runScope = { homeId, accountId: scope.accountId, automationId, runId };
        const matchesRunKey = (root: Uint8Array) => matchesArmedWorkflowRunKeyV1(root, { ...runScope, machineId }, runDataKey)
            || matchesArmedWorkflowRunKeyV1(root, runScope, runDataKey);
        if (!matchesRunKey(current.material.contentRoot)) {
            const history = createRecoverySelectedResealHistoryReader(current.readPredecessorHistory);
            try {
                const predecessor = await history.read();
                check();
                // Older hosted schedules supplied a random Run key. Its facts cannot
                // become Account-owned, but conversion can preserve their ciphertext.
                if (!predecessor?.predecessorContentRoots.some(matchesRunKey)) return 'retain';
            } finally {
                history.dispose();
            }
        }
        account = current;
    }
    const machine = (await readMachineRows({ request, machineIds: [machineId], includeAccessClass: true, signal })).get(machineId);
    check();
    // A scoped or Run-only start carries no Account sign-in, even when the person owns the computer.
    // The writer's workspace facts must never route the Session onto one of the person's Full computers.
    if (machine && isPersistentMachine(machine) && !isMachineRetiredForKeyPreparationV1(machine)
        && isMachineRowOwnedBy(machine, scope.accountId) && machine.access?.sessionStart === undefined) return null;
    return { ownerMetadata, account };
}

/**
 * The owner facts of a step Session when the person turns encryption off and the Account's own key doesn't open them.
 * `retain` preserves an opaque Session owner tuple. `null` stops the change.
 */
export async function readStepSessionOwnerFactsForPlain(params: Parameters<typeof openWorkflowStepSession>[0]): Promise<StepSessionOwnerFactsForPlain> {
    const { scope, credentials, request, check, signal, row } = params;
    const runId = readStepSessionRunId(row.origin);
    if (!runId || typeof row.dataEncryptionKey !== 'string'
        || readEncryptedDataKeyEnvelopeV1Base64Tag(row.dataEncryptionKey) !== ENCRYPTED_DATA_KEY_OTHER_TAG) return null;
    // The key census answers for a missing Run as for one about to start, so ask for the Run itself. A failed or refused read stops the change.
    const parent = await createWorkflowRunAccountStorage({ credentials, serverId: scope.serverId, request, assertCurrent: check })
        .execute({ operation: 'get', runId }, { signal })
        .then(response => ({ response }), error => { if (isAutomationApiErrorCode(error, 'run_not_found')) return null; throw error; });
    if (!parent) return 'retain';
    const opened = await openWorkflowStepSession(params, parent);
    return opened === 'retain' ? opened : opened?.ownerMetadata ?? null;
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
    if (!opened || opened === 'retain') return false;
    const account = opened.account ?? await resolveAccountScopedStorageContext(credentials, { encryption, request: authority.request,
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
