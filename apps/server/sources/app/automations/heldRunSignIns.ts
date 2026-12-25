import { randomBytes } from 'node:crypto';
import type { HostedRestrictedRunDeliveryV2 } from '@happier-dev/protocol/automations/automationApiV3';
import { listArmedRunSignInAccountsV1, sealAutomationRunSignInsV1 } from '@happier-dev/protocol/automations/automationRunSignInsV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { acquireHostedQualifiedCredential } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';
import { mintHeldRunSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx, readOwnedHomeCloudCredentialSelectionInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { deriveConnectedServiceCredentialStatus } from '@/app/api/routes/connect/credentialHealthMetadata';
import { readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { inTx, type Tx } from '@/storage/inTx';

type HeldAccount = WorkflowRunSignInsV1['accounts'][number];

/** The copy the person allowed Happier to read, as it is now, or why there is none. */
async function readHeldAccountInTx(tx: Tx, grant: HostedRestrictedRunDeliveryV2, ref: QualifiedConnectedAccountRef): Promise<HeldAccount['content']> {
    const { accountId } = grant;
    const account = await readQualifiedConnectedServiceCredential({ accountId, ref, tx });
    const label = account.status === 'resolved' && account.credential.metadata.displayName ? { label: account.credential.metadata.displayName } : {};
    // Allowing it again wouldn't help: the person signs in again first, as for a start by hand.
    const signInAgain = { refusal: 'connected_service_credential_reconnect_required' as const, ...label };
    if (account.status === 'unsupported_format'
        || account.status === 'resolved' && deriveConnectedServiceCredentialStatus(account.credential) === 'needs_reauth') return signInAgain;
    const selection = await readOwnedHomeCloudCredentialSelectionInTx(tx, { ownerAccountId: accountId, ref, accountEncryptionMode: 'e2ee' });
    const use = selection && mintHeldRunSecretUseInTx(tx, { grant, selection });
    const material = use ? await readHostedWorkerMaterialInTx(tx, use) : null;
    if (material?.ok && 'ref' in material.value) {
        const opened = await acquireHostedQualifiedCredential({ tx, ownerAccountId: accountId, ref, jobId: grant.runId, refreshOwnerId: grant.machineId,
            cloudSessionCredential: material.value.cloudSessionCredential,
            materialize: async ({ authenticationModeId, credentialValues }) => ({ authenticationModeId, values: Object.fromEntries(
                Object.entries(credentialValues).filter((entry): entry is [string, string] => entry[1] !== null)) }),
            refresh: async () => { throw new Error('A held copy is never refreshed'); } });
        if (opened.ok) return { kind: 'connectedService', authenticationModeId: opened.value.authenticationModeId,
            credentialRevision: opened.credentialRevision, payload: { v: 1, values: opened.value.values } };
        if (opened.error === 'reauth_required') return signInAgain;
    }
    return { refusal: 'hosted_worker_use_not_allowed', ...label };
}

/** The accounts the Run's signed start names, sealed to the computer that holds this Run now. */
export async function sealHeldRunSignIns(grant: HostedRestrictedRunDeliveryV2): Promise<string | undefined> {
    const refs = listArmedRunSignInAccountsV1(grant.originProof.delegation);
    if (refs.length === 0) return undefined;
    const held = await inTx(async tx => {
        const run = await tx.automationRun.findFirst({
            where: { id: grant.runId, accountId: grant.accountId, claimedByMachineId: grant.machineId, leaseExpiresAt: { gt: new Date() } },
            select: { claimedByMachine: { select: { installationId: true, installationXWingPublicKey: true } } },
        });
        const recipientXWingPublicKey = run?.claimedByMachine?.installationId === grant.installationId
            ? run.claimedByMachine.installationXWingPublicKey : null;
        if (!recipientXWingPublicKey) return null;
        const accounts: HeldAccount[] = [];
        for (const account of refs) accounts.push({ account, content: await readHeldAccountInTx(tx, grant, account) });
        return { accounts, recipientXWingPublicKey };
    });
    return held ? await sealAutomationRunSignInsV1({ ...held, grant, randomBytes }) : undefined;
}
