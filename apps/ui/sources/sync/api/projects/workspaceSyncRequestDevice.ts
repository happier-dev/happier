import { prepareWorkspaceSyncRequestV1, type PreparedWorkspaceSyncRequestV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { randomUUID } from '@/platform/randomUUID';
import { MACHINE_ENDPOINT_PROOF_REQUIRED, MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readOwnMachineRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { StoredMachinePublishedDaemonStateV1Schema, verifyMachineEndpointProofV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { resolvePublishedMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { readExactPublishedMachineRow } from '@/sync/api/machines/machineRowsApi';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveAccountProofKeys } from '@/sync/ops/actions/requesterSessionSpawnPreparation';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';

/** Open and verify this Account's own destination before lending its endpoint to the source. */
export async function readWorkspaceSyncTargetEndpointOnDevice(
    account: LazyActionAccountContext, machineId: string, signal?: AbortSignal,
): Promise<string | undefined> {
    const accountKeys = resolveAccountProofKeys(account.credentials);
    const { accountId, serverIdentityId: homeId } = account;
    if (!homeId || (!accountKeys.contentRoot && !accountKeys.contentKey)) return undefined;

    return await withActionAccountRequestSignal(account, signal, async ownedSignal => {
        const { accountMode, encryption } = await account.resolveAccountEncryption(ownedSignal);
        if (accountMode !== 'e2ee' || !encryption) return undefined;
        const machine = await readExactPublishedMachineRow({ request: account.request, machineId, signal: ownedSignal });
        if (!machine?.daemonState || machine.access?.custodian.accountId !== accountId
            || machine.access.resourceMode !== 'e2ee') return undefined;

        const scope = { accountId, signal: ownedSignal };
        const key = machine.dataEncryptionKey ? await encryption.decryptEncryptionKey(machine.dataEncryptionKey,
            { ...scope, dataKeyPurpose: 'machine', workClass: 'interactive' }) : null;
        const opening = await resolvePublishedMachineDataEncryptionKeyV1({ machine, openedDataEncryptionKey: key,
            expectedAccountMode: accountMode, viewerAccountId: accountId });
        let value: unknown;
        if (opening.status === 'e2ee') {
            const codec = await encryption.openEncryption(opening.dataKey, scope);
            [value] = await codec.decrypt([decodeBase64(machine.daemonState)], { signal: ownedSignal });
        } else if (opening.status === 'legacy') {
            const legacy = encryption.beginLegacyMachineStoredContentRead(scope);
            try { value = await legacy.read(machine.daemonState); }
            finally { legacy.dispose(); }
        }
        const { verifyMachineInstallationStatement } = await import('@happier-dev/protocol/machines/identity/installationSignature');
        account.assertCurrent();
        ownedSignal?.throwIfAborted();

        const state = StoredMachinePublishedDaemonStateV1Schema.safeParse(value);
        const iroh = state.success ? state.data.peerMediation?.iroh : undefined;
        if (!iroh) return undefined;
        const { endpoint: { endpointId }, endpointProof: proof } = iroh;
        if (verifyMachineEndpointProofV1({
            facts: { accountId, machineId, endpointId }, proof, accountKeys,
            verifyStatement: verifyMachineInstallationStatement,
            readInstallationMlDsa65PublicKey: () => accountKeys.contentRoot
                ? readOwnMachineRecipientV1({ homeId, accountId, contentRoot: accountKeys.contentRoot, machine })?.installationMlDsa65PublicKey
                : undefined,
        })) return endpointId;
        throw createActionExecuteFailureError({ ok: false, errorCode: MACHINE_ENDPOINT_PROOF_REQUIRED,
            error: MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE, effectAttempted: false });
    });
}

/** This device holds the person's keys, so it opens and writes their rows for a Sync on another person's computer. */
export async function prepareWorkspaceSyncRequestOnDevice(input: Readonly<{
    account: Parameters<typeof createUiProjectAccountRowsClient>[0];
    actionId: string; actionInput: unknown; requestId: string; signal?: AbortSignal;
}>): Promise<PreparedWorkspaceSyncRequestV1> {
    input.signal?.throwIfAborted();
    const rows = createUiProjectAccountRowsClient(input.account);
    return await prepareWorkspaceSyncRequestV1({ actionId: input.actionId, actionInput: input.actionInput, requestId: input.requestId, device: {
        createId: randomUUID, nowMs: Date.now,
        read: () => rows.read(input.signal),
        // A started change finishes even when the screen stops waiting, so the Account and the computer agree.
        write: change => rows.mutateSnapshot(change),
    } });
}
