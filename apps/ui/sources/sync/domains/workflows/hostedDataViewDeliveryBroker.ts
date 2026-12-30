import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationScheduleSchema } from '@happier-dev/protocol/automations/automationSchedule';
import {
    BrokerDataViewDeliveryOperandV1Schema, createBrokerDataViewDeliveryOperandContextV1,
} from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { BrokerDataViewDeliveryInputV1Schema, type BrokerDataViewDeliveryPinV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryPinV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import {
    ConversationNotificationDestinationV1Schema, HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1,
    type ConversationNotificationDestinationV1,
} from '@happier-dev/channels-protocol/v1';
import { CHANNEL_STATE_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { projectHostedChannelsDeliveryConnection } from '@happier-dev/plugins-channels/happier-plugin-ui/channels-account-runtime';
import {
    HostedWorkerSecretPinV1Schema, type SavedSecretBrokerEntryV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { WorkflowSeriesConditionV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { AccountScopedContentRootRequiredError, openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { createActivePluginCollectionClientForContractRef } from '@/sync/api/plugins/data/activePluginCollectionClient';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { prepareInstalledBrokerPermission } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import {
    installedBrokerScheduleStopFields, postInstalledBrokerScheduleEnrollment, postInstalledBrokerScheduleWithdrawal,
    sameInstalledBrokerSchedulePermission, type InstalledBrokerScheduleStop, type InstalledBrokerScheduleWithdrawal,
} from '@/sync/ops/actions/installedBrokerSchedule';
import { withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import { brokerRefusal } from './hostedDataViewBroker';
import { WorkflowActionError } from './workflowActionError';

const deliveryFields = {
    destination: asProtocolZod(ConversationNotificationDestinationV1Schema),
    credential: HostedWorkerSecretPinV1Schema,
};
const alertFields = { kind: z.literal('alert'), condition: WorkflowSeriesConditionV1Schema };
const deliverySchema = z.union([
    z.strictObject({ ...deliveryFields, kind: z.literal('digest') }),
    z.strictObject({ ...deliveryFields, ...alertFields }),
    z.strictObject({ ...alertFields, destination: z.optional(z.never()), credential: z.optional(z.never()) }),
]);
export type HostedDataViewAutomationDelivery = z.output<typeof deliverySchema>;

const reviewSchema = z.strictObject({
    ...installedBrokerScheduleStopFields,
    automationId: z.string(),
    triggerId: z.string(),
    artifactId: z.string(),
    target: z.strictObject({ dataViewId: z.string(), revision: z.number() }),
    delivery: deliverySchema,
    name: z.optional(z.string()),
});
const reviewEnvelopeSchema = z.discriminatedUnion('t', [
    z.strictObject({ t: z.literal('plain'), v: reviewSchema, signature: z.string() }),
    z.strictObject({ t: z.literal('encrypted'), c: z.string() }),
]);
/**
 * What a saved schedule sends and where, as its list row already carries it: for display only, nothing here is
 * verified. An encrypted Account's review stays closed until the schedule is opened, so this is null there.
 */
export function readListedHostedDataViewDelivery(review: string | undefined): HostedDataViewAutomationDelivery | null {
    if (review === undefined) return null;
    try {
        const envelope = reviewEnvelopeSchema.safeParse(JSON.parse(review));
        return envelope.success && envelope.data.t === 'plain' ? envelope.data.v.delivery : null;
    } catch {
        return null;
    }
}
function reviewSigningInput(payload: z.input<typeof reviewSchema>) {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({ domain: 'happier.data-view-delivery.review.v1', payload }));
}
const reviewContentKind = 'plugin_collection_private_payload';
type ReviewPayload = z.output<typeof reviewSchema>;
type ReviewWriteStorage = { mode: 'plain' } | Pick<Extract<AccountScopedStorageContext, { mode: 'e2ee' }>, 'mode' | 'material' | 'writePolicy'>;
type PlainReviewAuthority = () => Promise<InstalledBrokerJobAuthority>;

async function sealHostedDataViewBrokerReview(payload: ReviewPayload, storage: ReviewWriteStorage,
    readAuthority: PlainReviewAuthority, enrollPlainSigner = false): Promise<string> {
    const envelope = storage.mode === 'plain'
        ? await withInstalledBrokerJobSigningSeed({ ...await readAuthority(), encryptionMode: 'plain' }, enrollPlainSigner, async (_homeId, seed) => ({
            t: 'plain' as const, v: payload,
            signature: encodeBase64(await signAccountMlDsa65(reviewSigningInput(payload), seed, getRandomBytes), 'base64url'),
        }))
        : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            kind: reviewContentKind, material: storage.material, writePolicy: storage.writePolicy, payload, randomBytes: getRandomBytes,
        }) };
    if (!envelope) brokerRefusal('broker_signer_unavailable');
    return JSON.stringify(envelope);
}

type ReviewAddress = Pick<z.output<typeof reviewSchema>, 'automationId' | 'triggerId' | 'artifactId' | 'target'>;
type BoundBroker = Extract<ReturnType<typeof bindUiBrokerAccount>, { kind: 'bound' }>['broker'];
export const HOSTED_DATA_VIEW_TELEGRAM_CONSENT = { service: 'always_on', purpose: 'telegram_automation_result' } as const;

type DeliveryOperand = z.output<typeof BrokerDataViewDeliveryOperandV1Schema>;

export async function readHostedDataViewTelegramDestination(
    account: LazyActionAccountContext, destination: ConversationNotificationDestinationV1, signal: AbortSignal,
) {
    const { accountLifetime } = account;
    const pluginId = CONVERSATION_CORE_PLUGIN_ID_V1;
    await ensureAddressedPluginAccountAvailability(accountLifetime, pluginId);
    const admission = readPluginAccountAvailability(accountLifetime.scope).readCurrentCollectionContract({
        pluginId, collectionId: CHANNEL_STATE_COLLECTION_ID,
    });
    if (admission.kind !== 'available') brokerRefusal(admission.code);
    const collection = await createActivePluginCollectionClientForContractRef({ ref: admission.ref, accountLifetime, signal });
    if (collection.status !== 'ready') brokerRefusal('offline_delivery_destination_mismatch');
    const { connectionId, endpoint } = destination;
    const selected = await collection.client.get(connectionId, { signal }, true);
    if (selected.status !== 'ready' || !selected.row) brokerRefusal('offline_delivery_destination_mismatch');
    const connection = projectHostedChannelsDeliveryConnection(selected.row, {
        connectionId, connectionRevision: selected.row.revision, providerPluginId: HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1.pluginId,
    });
    if (!connection) brokerRefusal('offline_delivery_destination_mismatch');
    return { connection, endpoint };
}

/** A device without a signer and a database login tied to an earlier key can't be told apart, so the refusal says whether a login is involved. */
function refuseSigner(databaseLogin: boolean): never {
    const code = 'broker_signer_unavailable';
    throw new WorkflowActionError({ rawCode: code, message: code, ...(databaseLogin ? { rawDetails: { databaseLogin } } : {}) });
}

export async function prepareHostedDataViewBrokerDelivery(broker: BoundBroker, request: ReviewAddress & Readonly<{
    delivery: HostedDataViewAutomationDelivery;
    source: DeliveryOperand['source'];
    telegram?: DeliveryOperand['telegram'];
    entries: readonly SavedSecretBrokerEntryV1[];
    schedule: z.output<typeof AutomationScheduleSchema>;
    startsAt: number;
    triggerRevision: number;
    predecessor?: InstalledBrokerScheduleStop;
    name?: string;
}>) {
    const { pin: { brokerId, wrappingKey }, persistence } = broker;
    const { delivery, source, telegram, entries, schedule, startsAt, triggerRevision, predecessor, name, ...address } = request;
    const triggerId = AutomationTriggerIdSchema.safeParse(address.triggerId);
    const { keyId, publicKey } = wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!triggerId.success || !recipientPublicKey) brokerRefusal('broker_signer_unavailable');

    const authority = await broker.authority();
    const storage = await persistence.content.readStorage('fresh-authority', authority.encryptionMode);
    const permissionId = randomUUID();
    const operand = BrokerDataViewDeliveryOperandV1Schema.safeParse({
        view: { id: address.target.dataViewId, revision: address.target.revision }, source,
        ...(telegram ? { telegram } : {}),
        delivery: delivery.kind === 'digest' ? { kind: 'digest' } : {
            kind: 'alert', condition: delivery.condition,
            ...(storage.mode === 'plain' ? { includeFacts: true } : {}),
        },
    });
    if (!operand.success) brokerRefusal('data_view_invalid_request');
    const kem = await loadXWingDraft11();
    const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput(operand.data));
    let ciphertext: string;
    try {
        ciphertext = encodeBase64(sealXWingBoxV1({
            plaintext, recipientPublicKey, purpose: 'private-deployment-broker',
            context: createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), kem, randomBytes: getRandomBytes,
        }), 'base64url');
    } finally {
        plaintext.fill(0);
    }
    const input = BrokerDataViewDeliveryInputV1Schema.parse({ sealedOperand: { keyId, ciphertext } });
    const privateAnalytics = source.kind === 'analytics_view' && !telegram && delivery.kind === 'alert'
        ? { address: { projectId: source.projectId, environmentId: source.environmentId }, sealedInput: input.sealedOperand }
        : undefined;
    if (startsAt <= Date.now()) brokerRefusal('hosted_data_view_schedule_start_past');
    const prepared = await prepareInstalledBrokerPermission(authority, {
        brokerId, wrappingKey, entries, permissionId, startsAt, endsAt: Number.MAX_SAFE_INTEGER,
        actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, input, privateAnalytics,
        ...(predecessor ? { replaces: predecessor.permission, withdrawsPredecessor: true } : {}),
        subject: { kind: 'schedule', automationId: address.automationId, triggerId: triggerId.data, triggerRevision, schedule },
    });
    const databaseLogin = source.kind === 'database_query';
    if (!prepared?.withdrawalSeed) refuseSigner(databaseLogin);
    const stop = {
        permission: prepared.ref, receiptPublicKey: prepared.receiptPublicKey, withdrawalSeed: prepared.withdrawalSeed,
        ...(predecessor ? { predecessor } : {}),
    };
    const payload = reviewSchema.safeParse({
        ...address, delivery, ...stop,
        ...(!telegram && storage.mode === 'e2ee' && name !== undefined ? { name } : {}),
    });
    if (!payload.success) brokerRefusal('data_view_invalid_request');
    return {
        brokerDelivery: { brokerId, permission: prepared.ref, input } satisfies BrokerDataViewDeliveryPinV1,
        brokerDeliveryReview: await sealHostedDataViewBrokerReview(payload.data, storage, async () => authority),
        enrollment: prepared.enrollment, databaseLogin,
        stop,
        ...(delivery.kind === 'alert' && storage.mode === 'plain' && name !== undefined ? { displayName: name } : {}),
    };
}

export async function enrollHostedDataViewBrokerDelivery(broker: BoundBroker, prepared: Awaited<ReturnType<typeof prepareHostedDataViewBrokerDelivery>>) {
    try {
        await postInstalledBrokerScheduleEnrollment(broker, prepared.brokerDelivery.permission, prepared.enrollment, brokerRefusal, prepared.stop);
    } catch (error) {
        if (error instanceof Error && 'errorCode' in error && error.errorCode === 'broker_signer_unavailable') refuseSigner(prepared.databaseLogin);
        throw error;
    }
}

async function openHostedDataViewBrokerReviewEnvelope(brokerDelivery: BrokerDataViewDeliveryPinV1, review: string,
    readStorage: () => Promise<AccountScopedStorageContext>, readAuthority?: PlainReviewAuthority) {
    let candidate: unknown;
    try {
        candidate = JSON.parse(review);
    } catch (error) {
        if (error instanceof SyntaxError) return null;
        throw error;
    }
    const envelope = reviewEnvelopeSchema.safeParse(candidate);
    if (!envelope.success) return null;
    const storage = await readStorage();
    const value = envelope.data;
    let payload: unknown;
    if (storage.mode === 'plain' && value.t === 'plain' && readAuthority) {
        const authority = { ...await readAuthority(), encryptionMode: 'plain' as const };
        try {
            payload = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => {
                const publicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
                return await verifyBrokerOwnerSignatureV1(publicKey, value.signature, reviewSigningInput(value.v)) ? value.v : null;
            });
        } catch (error) {
            if (!(error instanceof WorkflowActionError) || error.rawCode !== 'broker_signer_unavailable') throw error;
        }
    } else if (storage.mode === 'e2ee' && value.t === 'encrypted') {
        try {
            payload = (await openAccountScopedBlobCiphertextWithHistory({
                kind: reviewContentKind, ciphertext: value.c, material: storage.material,
                readPredecessorHistory: storage.readPredecessorHistory,
            }))?.value;
        } catch (error) {
            if (!(error instanceof AccountScopedContentRootRequiredError)) throw error;
        }
    }
    const parsed = reviewSchema.safeParse(payload);
    return parsed.success && sameInstalledBrokerSchedulePermission(parsed.data.permission, brokerDelivery.permission)
        ? parsed.data : null;
}

/** Opens a listed review with the Account's captured encrypted storage context. */
export async function openListedHostedDataViewDelivery(
    brokerDelivery: BrokerDataViewDeliveryPinV1, review: string,
    storage: Extract<AccountScopedStorageContext, { mode: 'e2ee' }>, address: Omit<ReviewAddress, 'target'>,
): Promise<HostedDataViewAutomationDelivery | null> {
    const opened = await openHostedDataViewBrokerReviewEnvelope(brokerDelivery, review, async () => storage);
    return opened?.automationId === address.automationId && opened.triggerId === address.triggerId
        && opened.artifactId === address.artifactId ? opened.delivery : null;
}

async function openHostedDataViewBrokerReview(broker: BoundBroker, brokerDelivery: BrokerDataViewDeliveryPinV1, review: string) {
    if (brokerDelivery.brokerId !== broker.pin.brokerId) brokerRefusal('data_view_rearm_required');
    const payload = await openHostedDataViewBrokerReviewEnvelope(brokerDelivery, review,
        () => broker.persistence.content.readStorage('fresh-authority'), () => broker.authority());
    if (!payload) brokerRefusal('data_view_rearm_required');
    return payload;
}

export async function resealHostedDataViewBrokerReview(input: Readonly<{
    brokerDelivery: BrokerDataViewDeliveryPinV1; review: string;
    source: AccountScopedStorageContext; target: ReviewWriteStorage; plainAuthority: InstalledBrokerJobAuthority;
}>): Promise<string | null> {
    const { plainAuthority } = input;
    const assertCurrent = () => {
        plainAuthority.signal?.throwIfAborted();
        if (!plainAuthority.isCurrent()) brokerRefusal('action_account_scope_changed');
    };
    assertCurrent();
    if (!plainAuthority.homeId) brokerRefusal('broker_scope_mismatch');
    const readAuthority = async () => plainAuthority;
    const payload = await openHostedDataViewBrokerReviewEnvelope(input.brokerDelivery, input.review,
        async () => input.source, readAuthority);
    assertCurrent();
    if (!payload) return null;
    const sealed = await sealHostedDataViewBrokerReview(payload, input.target, readAuthority, input.target.mode === 'plain');
    assertCurrent();
    return sealed;
}

export async function readHostedDataViewBrokerReview(
    broker: BoundBroker, brokerDelivery: BrokerDataViewDeliveryPinV1, review: string, address: ReviewAddress,
) {
    const opened = await openHostedDataViewBrokerReview(broker, brokerDelivery, review);
    if (opened.automationId !== address.automationId || opened.triggerId !== address.triggerId
        || opened.artifactId !== address.artifactId || opened.target.dataViewId !== address.target.dataViewId
        || opened.target.revision !== address.target.revision) brokerRefusal('data_view_rearm_required');
    const { delivery, name, permission, receiptPublicKey, withdrawalSeed, predecessor } = opened;
    return { delivery, name, stop: { permission, receiptPublicKey, withdrawalSeed, ...(predecessor ? { predecessor } : {}) } };
}

export async function withdrawHostedDataViewBrokerDelivery(
    broker: BoundBroker, accountId: string, brokerDelivery: BrokerDataViewDeliveryPinV1, review: string,
    identity: Readonly<{ automationId: string; triggerId: string }>,
    withdrawalTarget?: InstalledBrokerScheduleWithdrawal,
) {
    const opened = await openHostedDataViewBrokerReview(broker, brokerDelivery, review);
    if (opened.automationId !== identity.automationId || opened.triggerId !== identity.triggerId) brokerRefusal('data_view_rearm_required');
    await postInstalledBrokerScheduleWithdrawal(broker, accountId, opened, brokerRefusal, withdrawalTarget);
}
