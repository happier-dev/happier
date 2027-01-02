import type { SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { readSavedSecretCatalogInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1,
    isBrokerHostedSavedSecretConsentV1,
    isHostedDeploymentSavedSecretConsentV1,
    readBrokerSavedSecretConsentV1,
    type BrokerHostedSavedSecretConsentV1,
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
    prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, verifyInstalledBrokerWithdrawalReceipt, type InstalledBrokerJobAuthority,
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
    return consents?.some(isBrokerHostedSavedSecretConsentV1) === true;
}

export function readSavedSecretBrokerEntry(content: SavedSecretResourceContentV1 | null) {
    return content?.v === 1 || content?.v === 4 ? content.brokerEntry : undefined;
}

type BrokerSavedSecretPin = Readonly<{
    resourceId: string;
    resourceRevision: number;
    /** Omitting consent defaults to deployment. Withdrawal may open an entry for any purpose. */
    consent?: BrokerHostedSavedSecretConsentV1 | null;
}>;

/** Whether its owner allowed this key for deployments. The stored consent says it without opening the value. */
export function isSavedSecretAllowedForDeployments(resource: SavedSecretResourceMaterialV1 | undefined): boolean {
    const stored = resource && 'resourceId' in resource ? resource.storedContent : null;
    if (!stored) return false;
    if (stored.broker) return isHostedDeploymentSavedSecretConsentV1(readBrokerSavedSecretConsentV1(stored.broker));
    return stored.t === 'plain' && (stored.v.v === 1 || stored.v.v === 3)
        && stored.v.hostedWorkerConsents?.some(isHostedDeploymentSavedSecretConsentV1) === true;
}

export async function readSelectedDeploymentSavedSecret(account: LazyActionAccountContext, pin: BrokerSavedSecretPin, signal?: AbortSignal) {
    const { resourceId, resourceRevision: expectedRevision } = pin;
    const catalog = await readSavedSecretCatalogInContext(account, signal, { resourceId, expectedRevision });
    account.assertCurrent();
    if (!catalog.ok) return deploymentSavedSecretBrokerFailure(homeDomainFailureCode(catalog.failure));
    return catalog.resources.find(item => 'resourceId' in item && item.resourceId === resourceId);
}

/** Open the selected owner's entry without disclosing the provider value to the caller. */
export async function readOwnedDeploymentSavedSecretBrokerEntry(account: LazyActionAccountContext, pin: BrokerSavedSecretPin, signal?: AbortSignal) {
    const resource = await readSelectedDeploymentSavedSecret(account, pin, signal);
    return openOwnedDeploymentSavedSecretBrokerEntry(account, pin, resource, signal);
}

/** Identify the owner of the pinned credential without returning its readable value. */
export async function readHostedDeploymentSavedSecretCustody(account: LazyActionAccountContext, pin: BrokerSavedSecretPin, signal?: AbortSignal) {
    const resource = await readSelectedDeploymentSavedSecret(account, pin, signal);
    const entry = await openOwnedDeploymentSavedSecretBrokerEntry(account, pin, resource, signal);
    if (entry) return { kind: 'broker', entry } as const;
    if (resource && 'resourceId' in resource && resource.entry.relationship === 'owner' && resource.entry.revision === pin.resourceRevision
        && resource.encryptionMode === 'plain' && resource.storedContent?.t === 'plain' && resource.storedContent.v.v === 1) {
        return { kind: 'home' } as const;
    }
    return { kind: 'unavailable' } as const;
}

export async function readCurrentOwnedDeploymentSavedSecretBrokerEntry(
    account: LazyActionAccountContext, resourceId: string, signal?: AbortSignal, consent?: BrokerSavedSecretPin['consent'],
) {
    const catalog = await readSavedSecretCatalogInContext(account, signal, { resourceId });
    account.assertCurrent();
    if (!catalog.ok) return deploymentSavedSecretBrokerFailure(homeDomainFailureCode(catalog.failure));
    const resource = catalog.resources.find(
        (item): item is Extract<SavedSecretResourceMaterialV1, { resourceId: string }> =>
            'resourceId' in item && item.resourceId === resourceId,
    );
    if (!resource) return null;
    const resourceRevision = resource.entry.revision;
    if (resourceRevision === null) return deploymentSavedSecretBrokerFailure('broker_signer_unavailable');
    const entry = await openOwnedDeploymentSavedSecretBrokerEntry(account, { resourceId, resourceRevision, consent }, resource, signal);
    return entry && { entry, resourceRevision };
}

export async function readOwnedDeploymentSavedSecretBrokerShare(account: LazyActionAccountContext, pin: BrokerSavedSecretPin, signal?: AbortSignal) {
    return openOwnedDeploymentSavedSecretBrokerShare(account, pin, await readSelectedDeploymentSavedSecret(account, pin, signal), signal);
}

export async function openOwnedDeploymentSavedSecretBrokerEntry(account: LazyActionAccountContext, pin: BrokerSavedSecretPin, resource: SavedSecretResourceMaterialV1 | undefined, signal?: AbortSignal,
    admittedEncryption?: Awaited<ReturnType<LazyActionAccountContext['resolveAccountEncryption']>>) {
    return (await openOwnedDeploymentSavedSecretBrokerShare(account, pin, resource, signal, admittedEncryption))?.entry ?? null;
}

async function openOwnedDeploymentSavedSecretBrokerShare(account: LazyActionAccountContext, pin: BrokerSavedSecretPin, resource: SavedSecretResourceMaterialV1 | undefined, signal?: AbortSignal,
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
        if (!content || !entry || !ref || !('savedSecret' in ref) || ref.savedSecret !== resourceId) {
            return deploymentSavedSecretBrokerFailure('broker_signer_unavailable');
        }
        const expected = pin.consent === undefined ? HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 : pin.consent;
        if (expected && readBrokerSavedSecretConsentV1(ref).purpose !== expected.purpose) {
            return deploymentSavedSecretBrokerFailure('hosted_worker_use_not_allowed');
        }
        return { entry, name: content.name };
    } finally { dataKey?.fill(0); }
}

export async function consentDeploymentSavedSecretWithBroker(broker: SavedSecretBroker, input: Readonly<{
    mode: 'plain' | 'e2ee';
    resourceId: string;
    revision: number;
    name: string;
    kind: InlineSecret['kind'];
    value: string;
    consent: BrokerHostedSavedSecretConsentV1;
    previous?: SavedSecretBrokerEntryV1;
}>): Promise<InlineSecret | BrokerSecret> {
    const { brokerId, wrappingKey } = broker.pin;
    const { mode, resourceId, revision, name, kind, value, consent } = input;
    const ref = { savedSecret: resourceId, revision,
        ...(consent.purpose !== HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose ? { purpose: consent.purpose } : {}) };
    const authority = await broker.authority();
    const prepared = await prepareInstalledBrokerEntry(authority, {
        brokerId, wrappingKey, secret: value,
        renews: Boolean(input.previous),
        entry: { entryVersion: 1, entryId: randomUUID(), ref,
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

export async function prepareDeploymentSavedSecretBrokerWithdrawal(
    broker: SavedSecretBroker, entry: SavedSecretBrokerEntryV1, replacementEntryDigest?: string,
) {
    const authority = await broker.authority();
    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, { ...broker.pin, entry, replacementEntryDigest });
    if (!withdrawal) return null;
    return {
        withdrawal,
        // A later approval result can reach this App after the original invocation has ended.
        verify: (receipt: unknown) => verifyInstalledBrokerWithdrawalReceipt({ ...authority, signal: undefined }, withdrawal, receipt),
    };
}
