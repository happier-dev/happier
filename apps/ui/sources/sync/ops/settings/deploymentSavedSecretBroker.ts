import type { SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { BrokerSavedSecretWithdrawalInputV1Schema } from '@happier-dev/protocol/broker/brokerSavedSecretWithdrawalV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { readSavedSecretCatalogInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    isHostedDeploymentSavedSecretConsentV1,
    type HostedWorkerSecretConsentV1,
    type SavedSecretBrokerEntryV1,
    type SavedSecretResourceContentV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import {
    BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, BrokerEntrySuccessV1Schema,
    HOME_BROKER_ENTRIES_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { randomUUID } from '@/platform/randomUUID';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerPress, type InstalledBrokerJobAuthority,
} from '@/sync/ops/actions/actionAccountAutomationArming';

type InlineSecret = Extract<SavedSecretResourceContentV1, { v: 1 }>;
type BrokerSecret = Extract<SavedSecretResourceContentV1, { v: 4 }>;

export type SavedSecretBroker = Readonly<{
    authority(): Promise<InstalledBrokerJobAuthority>;
    pin: Readonly<{
        brokerId: string;
        proofLifetimeMs: number;
        wrappingKey: Parameters<typeof prepareInstalledBrokerEntry>[1]['wrappingKey'];
    }>;
    post(path: string, value: unknown): Promise<unknown>;
}>;

export function deploymentSavedSecretBrokerFailure(code: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

export function wantsDeploymentSavedSecretBroker(consents: readonly HostedWorkerSecretConsentV1[] | undefined): boolean {
    return consents?.some(isHostedDeploymentSavedSecretConsentV1) === true;
}

export function readSavedSecretBrokerEntry(content: SavedSecretResourceContentV1 | null) {
    return content?.v === 1 || content?.v === 4 ? content.brokerEntry : undefined;
}

/** Open the selected owner's entry without disclosing the provider value to the caller. */
export async function readOwnedDeploymentSavedSecretBrokerEntry(account: LazyActionAccountContext, pin: Readonly<{
    resourceId: string; resourceRevision: number;
}>, signal?: AbortSignal) {
    const { resourceId, resourceRevision: expectedRevision } = pin;
    const catalog = await readSavedSecretCatalogInContext(account, signal, { resourceId, expectedRevision });
    account.assertCurrent();
    if (!catalog.ok) return deploymentSavedSecretBrokerFailure(homeDomainFailureCode(catalog.failure));
    const resource = catalog.resources.find(item => 'resourceId' in item && item.resourceId === resourceId);
    return openOwnedDeploymentSavedSecretBrokerEntry(account, pin, resource, signal);
}

export async function openOwnedDeploymentSavedSecretBrokerEntry(account: LazyActionAccountContext, pin: Readonly<{
    resourceId: string; resourceRevision: number;
}>, resource: SavedSecretResourceMaterialV1 | undefined, signal?: AbortSignal,
    admittedEncryption?: Awaited<ReturnType<LazyActionAccountContext['resolveAccountEncryption']>>) {
    const { resourceId, resourceRevision: expectedRevision } = pin;
    signal?.throwIfAborted();
    if (!resource || !('resourceId' in resource) || resource.resourceId !== resourceId || !resource.storedContent?.broker) return null;
    if (resource.entry.relationship !== 'owner') return deploymentSavedSecretBrokerFailure('broker_credential_owner_required');
    if (resource.entry.revision !== expectedRevision) return deploymentSavedSecretBrokerFailure('broker_signer_unavailable');
    const { encryptionMode: mode, storedContent, recipientEnvelope } = resource;
    let dataKey: Uint8Array | null = null;
    try {
        if (mode === 'e2ee' && recipientEnvelope) {
            const { encryption } = admittedEncryption ?? await account.resolveAccountEncryption(signal);
            dataKey = await encryption?.decryptEncryptionKey(recipientEnvelope.encryptedDataKey, {
                ...account.accountLifetime.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive',
            }) ?? null;
        }
        account.assertCurrent();
        const content = mode === 'plain' ? openSavedSecretResourceStoredContentV1({ mode, resourceId, storedContent })
            : dataKey && openSavedSecretResourceStoredContentV1({ mode, resourceId, storedContent, resourceDataKey: dataKey });
        const entry = readSavedSecretBrokerEntry(content);
        const ref = entry?.signedEntry.entry.ref;
        if (!entry || !ref || !('savedSecret' in ref) || ref.savedSecret !== resourceId) {
            return deploymentSavedSecretBrokerFailure('broker_signer_unavailable');
        }
        return entry;
    } finally { dataKey?.fill(0); }
}

export async function consentDeploymentSavedSecretWithBroker(broker: SavedSecretBroker, input: Readonly<{
    mode: 'plain' | 'e2ee';
    resourceId: string;
    revision: number;
    name: string;
    kind: InlineSecret['kind'];
    value: string;
}>): Promise<InlineSecret | BrokerSecret> {
    const { brokerId, wrappingKey } = broker.pin;
    const { mode, resourceId, revision, name, kind, value } = input;
    const authority = await broker.authority();
    const prepared = await prepareInstalledBrokerEntry(authority, {
        brokerId, wrappingKey, secret: value,
        entry: { entryVersion: 1, entryId: randomUUID(), ref: { savedSecret: resourceId, revision },
            authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, destination: null, settings: {} },
    });
    if (!prepared) return deploymentSavedSecretBrokerFailure('broker_signer_unavailable');

    const enrolled = BrokerEntrySuccessV1Schema.safeParse(await broker.post(HOME_BROKER_ENTRIES_PATH_V1, prepared.enrollment));
    if (!enrolled.success || enrolled.data.entryDigest !== prepared.entryDigest) {
        return deploymentSavedSecretBrokerFailure('broker_operation_unavailable');
    }
    const brokerEntry = { signedEntry: prepared.signedEntry, entryDigest: prepared.entryDigest };
    return mode === 'plain' ? { v: 4, name, kind, brokerEntry } : { v: 1, name, kind, value, brokerEntry };
}

export async function prepareDeploymentSavedSecretBrokerWithdrawal(broker: SavedSecretBroker, entry: SavedSecretBrokerEntryV1) {
    const { brokerId, proofLifetimeMs } = broker.pin;
    return prepareInstalledBrokerPress(await broker.authority(), {
        brokerId, proofLifetimeMs, entries: [entry],
        actionId: DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1,
        input: BrokerSavedSecretWithdrawalInputV1Schema.parse({ kind: 'saved-secret-withdrawal' }),
    });
}
