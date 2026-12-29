import { randomBytes } from 'node:crypto';
import type { HostedRestrictedRunDeliveryV2 } from '@happier-dev/protocol/automations/automationApiV3';
import { listArmedRunProviderKeysV1, listArmedRunSignInAccountsV1, sealAutomationRunSignInsV1 } from '@happier-dev/protocol/automations/automationRunSignInsV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { RunProviderKeyV1, WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { acquireHostedQualifiedCredential } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';
import { mintHeldRunSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx, readOwnedHostedCredentialPinInTx, readOwnedHomeCloudCredentialSelectionInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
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
    if (selection && 'error' in selection) return { refusal: selection.error, ...label };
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
        if (opened.error === 'broker_operation_unavailable') return { refusal: opened.error, ...label };
        if (opened.error === 'reauth_required') return signInAgain;
    }
    return { refusal: 'hosted_worker_use_not_allowed', ...label };
}

/** One Provider key the person allowed this Home to read, as it is now, or why there is none. */
async function readHeldProviderKeyInTx(tx: Tx, grant: HostedRestrictedRunDeliveryV2, resourceId: string): Promise<RunProviderKeyV1['content']> {
    const { accountId } = grant;
    const saved = await tx.savedSecretResource.findUnique({ where: { id: resourceId, ownerAccountId: accountId }, select: { displayName: true } });
    if (!saved) return { refusal: 'provider_secret_unavailable' };
    const pin = await readOwnedHostedCredentialPinInTx(tx, { requesterAccountId: accountId, resourceId, purpose: 'cloud_session' });
    if (!pin.ok && pin.error === 'broker_operation_unavailable') return { refusal: pin.error };
    const material = pin.ok ? await readHostedWorkerMaterialInTx(tx, mintHeldRunSecretUseInTx(tx, { grant, selection: pin.value })) : null;
    return material?.ok && 'secretValue' in material.value ? { value: material.value.secretValue }
        : { refusal: 'hosted_worker_use_not_allowed', ...(saved.displayName ? { label: saved.displayName } : {}) };
}

/** The accounts and Provider keys the Run's signed start names, sealed to the computer that holds this Run now. */
export async function sealHeldRunSignIns(grant: HostedRestrictedRunDeliveryV2): Promise<string | undefined> {
    const refs = listArmedRunSignInAccountsV1(grant.originProof.delegation);
    const keys = listArmedRunProviderKeysV1(grant.originProof.delegation);
    if (refs.length === 0 && keys.length === 0) return undefined;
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
        const providerKeys: RunProviderKeyV1[] = [];
        for (const { resourceId, ref } of keys) providerKeys.push({ ref, content: await readHeldProviderKeyInTx(tx, grant, resourceId) });
        return { signIns: { accounts, providerKeys }, recipientXWingPublicKey };
    });
    return held ? await sealAutomationRunSignInsV1({ ...held, grant, randomBytes }) : undefined;
}
