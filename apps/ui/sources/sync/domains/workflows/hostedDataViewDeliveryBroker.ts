import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1, BrokerDataViewRunResultPayloadV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import {
    EncryptedHostedDataViewBrokerReviewV1Schema, HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND as reviewContentKind,
    HostedDataViewBrokerReviewAddressV1Schema, HostedDataViewBrokerReviewReadingGrantsV1Schema as readingGrantsSchema,
    HostedDataViewBrokerReviewReadingGrantV1Schema,
} from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import type { HostedDataViewReadResultV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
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
import {
    BrokerDataViewDeliverySchedulePressV1Schema, createBrokerPressSigningInputV1,
    deriveBrokerDataViewDeliverySchedulePressOperationIdV1, verifyBrokerOwnerSignatureV1,
    type BrokerDataViewDeliverySchedulePressV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerDataViewDeliverySchedulePressJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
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
import { listAutomationDefinitionDetails, listAutomationDefinitions, requireEveryAutomationRow } from '@/sync/api/automations/apiAutomations';
import { createActivePluginCollectionClientForContractRef } from '@/sync/api/plugins/data/activePluginCollectionClient';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { prepareInstalledBrokerPermission } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import {
    installedBrokerScheduleStopFields, postInstalledBrokerScheduleEnrollment, postInstalledBrokerScheduleWithdrawal,
    sameInstalledBrokerSchedulePermission, type InstalledBrokerScheduleStop, type InstalledBrokerScheduleWithdrawal,
} from '@/sync/ops/actions/installedBrokerSchedule';
import { withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { createUiConnectedAccountContent } from '@/sync/ops/connectedAccounts/connectedAccountContent';

import { WorkflowActionError } from './workflowActionError';

const deliveryFields = {
    destination: asProtocolZod(ConversationNotificationDestinationV1Schema),
    credential: HostedWorkerSecretPinV1Schema,
};
const alertFields = { kind: z.literal('alert'), condition: WorkflowSeriesConditionV1Schema };
const deliverySchema = z.union([
    z.strictObject({ kind: z.literal('read'), destination: z.optional(z.never()), credential: z.optional(z.never()) }),
    z.strictObject({ ...deliveryFields, kind: z.literal('digest') }),
    z.strictObject({ ...deliveryFields, ...alertFields }),
    z.strictObject({ ...alertFields, destination: z.optional(z.never()), credential: z.optional(z.never()) }),
]);
export type HostedDataViewAutomationDelivery = z.output<typeof deliverySchema>;

type ReadingGrant = z.output<typeof HostedDataViewBrokerReviewReadingGrantV1Schema>;
const reviewAddressFields = HostedDataViewBrokerReviewAddressV1Schema.shape;
const reviewSchema = z.strictObject({
    ...installedBrokerScheduleStopFields,
    ...reviewAddressFields,
    target: z.strictObject({ dataViewId: z.string(), revision: z.number() }),
    delivery: deliverySchema,
    scheduleCredential: z.optional(HostedWorkerSecretPinV1Schema),
    name: z.optional(z.string()),
    readingGrants: z.optional(readingGrantsSchema),
});
const historyReviewSchema = z.strictObject({
    ...reviewAddressFields,
    permission: installedBrokerScheduleStopFields.permission,
    readingGrants: readingGrantsSchema,
});
const reviewPayloadSchema = z.union([reviewSchema, historyReviewSchema]);
const reviewEnvelopeSchema = z.union([
    z.strictObject({ t: z.literal('plain'), v: reviewSchema, signature: z.string() }),
    z.strictObject({ t: z.literal('plain'), v: historyReviewSchema }),
    EncryptedHostedDataViewBrokerReviewV1Schema,
]);
/**
 * What a saved schedule sends and where, as its list row already carries it: for display only, nothing here is
 * verified. An encrypted Account's review stays closed until the schedule is opened, so this is null there.
 */
export function readListedHostedDataViewDelivery(review: string | undefined): HostedDataViewAutomationDelivery | null {
    if (review === undefined) return null;
    try {
        const envelope = reviewEnvelopeSchema.safeParse(JSON.parse(review));
        return envelope.success && envelope.data.t === 'plain' && 'delivery' in envelope.data.v ? envelope.data.v.delivery : null;
    } catch {
        return null;
    }
}
function reviewSigningInput(payload: z.input<typeof reviewSchema>) {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({ domain: 'happier.data-view-delivery.review.v1', payload }));
}
type ReviewPayload = z.output<typeof reviewPayloadSchema>;
type ReviewWriteStorage = { mode: 'plain' } | Pick<Extract<AccountScopedStorageContext, { mode: 'e2ee' }>, 'mode' | 'material' | 'writePolicy'>;
type PlainReviewAuthority = () => Promise<InstalledBrokerJobAuthority>;

async function sealHostedDataViewBrokerReview(payload: ReviewPayload, storage: ReviewWriteStorage,
    readAuthority: PlainReviewAuthority, enrollPlainSigner = false): Promise<string> {
    const sealPlain = async () => {
        if (!('delivery' in payload)) return { t: 'plain' as const, v: payload };
        return withInstalledBrokerJobSigningSeed({ ...await readAuthority(), encryptionMode: 'plain' }, enrollPlainSigner, async (_homeId, seed) => ({
            t: 'plain' as const, v: payload,
            signature: encodeBase64(await signAccountMlDsa65(reviewSigningInput(payload), seed, getRandomBytes), 'base64url'),
        }));
    };
    const envelope = storage.mode === 'plain' ? await sealPlain()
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
    scheduleCredential?: z.output<typeof HostedWorkerSecretPinV1Schema>;
    telegram?: DeliveryOperand['telegram'];
    entries: readonly SavedSecretBrokerEntryV1[];
    schedule: z.output<typeof AutomationScheduleSchema>;
    startsAt: number;
    triggerRevision: number;
    predecessor?: InstalledBrokerScheduleStop;
    readingGrants?: ReviewPayload['readingGrants'];
    name?: string;
}>) {
    const { pin: { brokerId, homeId, wrappingKey }, persistence } = broker;
    const { delivery, source, scheduleCredential, telegram, entries, schedule, startsAt, triggerRevision, predecessor, readingGrants, name, ...address } = request;
    const triggerId = AutomationTriggerIdSchema.safeParse(address.triggerId);
    const { keyId, publicKey } = wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!triggerId.success || !recipientPublicKey) brokerRefusal('broker_signer_unavailable');

    const authority = await broker.authority();
    const storage = await persistence.content.readStorage('fresh-authority', authority.encryptionMode);
    const permissionId = randomUUID();
    const privateAnalyticsAddress = source.kind === 'analytics_view'
        ? { projectId: source.projectId, environmentId: source.environmentId } : undefined;
    const answerBytes = delivery.kind === 'digest' || storage.mode === 'plain' ? undefined : getRandomBytes(32);
    const answerKey = answerBytes && encodeBase64(answerBytes, 'base64url');
    answerBytes?.fill(0);
    const operand = BrokerDataViewDeliveryOperandV1Schema.safeParse({
        view: { id: address.target.dataViewId, revision: address.target.revision }, source,
        ...(telegram ? { telegram } : {}),
        ...(answerKey ? { answerKey } : {}),
        delivery: delivery.kind !== 'alert' ? { kind: delivery.kind } : {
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
    const privateAnalytics = privateAnalyticsAddress
        ? { address: privateAnalyticsAddress, sealedInput: input.sealedOperand }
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
        ...address, delivery, ...stop, ...(scheduleCredential ? { scheduleCredential } : {}),
        ...(answerKey ? { readingGrants: { ...readingGrants, [permissionId]: { answerKey, brokerId, homeId, triggerRevision } } }
            : readingGrants ? { readingGrants } : {}),
        ...(!telegram && storage.mode === 'e2ee' && name !== undefined ? { name } : {}),
    });
    if (!payload.success) brokerRefusal('data_view_invalid_request');
    return {
        brokerDelivery: { brokerId, permission: prepared.ref, input } satisfies BrokerDataViewDeliveryPinV1,
        brokerDeliveryReview: await sealHostedDataViewBrokerReview(payload.data, storage, async () => authority),
        enrollment: prepared.enrollment, databaseLogin,
        stop,
        ...(storage.mode === 'plain' && name !== undefined ? { displayName: name } : {}),
    };
}

export async function enrollHostedDataViewBrokerDelivery(broker: BoundBroker, prepared: Awaited<ReturnType<typeof prepareHostedDataViewBrokerDelivery>>) {
    try {
        await postInstalledBrokerScheduleEnrollment(broker, prepared.brokerDelivery.permission, prepared.enrollment, brokerRefusal, prepared.stop);
    } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (!failure) throw error;
        if (failure.errorCode === 'broker_signer_unavailable') refuseSigner(prepared.databaseLogin);
        throw new WorkflowActionError({
            rawCode: failure.errorCode, message: failure.error, rawDetails: failure.details, actionFailure: failure,
        });
    }
}

function retainOnlyReadingGrants({ automationId, triggerId, artifactId, permission, readingGrants }: ReviewPayload) {
    return readingGrants ? { automationId, triggerId, artifactId, permission, readingGrants } : null;
}

type BrokerDeliveryReviewPin = Pick<BrokerDataViewDeliveryPinV1, 'brokerId' | 'permission'>;
type ReviewReadStorage = { mode: 'plain' } | Pick<Extract<AccountScopedStorageContext, { mode: 'e2ee' }>, 'mode' | 'material' | 'readPredecessorHistory'>;

async function openHostedDataViewBrokerReviewEnvelope(brokerDelivery: Pick<BrokerDataViewDeliveryPinV1, 'permission'>, review: string,
    readStorage: () => Promise<ReviewReadStorage>,
    plainReview?: { kind: 'signed'; readAuthority: PlainReviewAuthority; retainReadingGrants?: true } | { kind: 'history' },
) {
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
    if (storage.mode === 'plain' && value.t === 'plain') {
        if (plainReview?.kind === 'history' || !('signature' in value)) {
            payload = retainOnlyReadingGrants(value.v);
        } else if (plainReview?.kind === 'signed') {
            const authority = { ...await plainReview.readAuthority(), encryptionMode: 'plain' as const };
            try {
                payload = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => {
                    const publicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
                    return await verifyBrokerOwnerSignatureV1(publicKey, value.signature, reviewSigningInput(value.v)) ? value.v : null;
                });
            } catch (error) {
                if (!(error instanceof WorkflowActionError) || error.rawCode !== 'broker_signer_unavailable') throw error;
            }
            if (!payload && plainReview.retainReadingGrants) payload = retainOnlyReadingGrants(value.v);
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
    const parsed = reviewPayloadSchema.safeParse(payload);
    return parsed.success && sameInstalledBrokerSchedulePermission(parsed.data.permission, brokerDelivery.permission)
        ? parsed.data : null;
}

/** Opens a listed review with the Account's captured encrypted storage context. */
export async function openListedHostedDataViewDelivery(
    brokerDelivery: Pick<BrokerDataViewDeliveryPinV1, 'permission'>, review: string,
    storage: Extract<AccountScopedStorageContext, { mode: 'e2ee' }>, address: Omit<ReviewAddress, 'target'>,
): Promise<HostedDataViewAutomationDelivery | null> {
    return (await openSavedHostedDataViewBrokerReview(brokerDelivery, review, async () => storage, address))?.delivery ?? null;
}

export async function openSavedHostedDataViewBrokerReview(
    brokerDelivery: Pick<BrokerDataViewDeliveryPinV1, 'permission'>, review: string,
    readStorage: () => Promise<ReviewReadStorage>, address: Omit<ReviewAddress, 'target'>, readAuthority?: PlainReviewAuthority,
) {
    const opened = await openHostedDataViewBrokerReviewEnvelope(brokerDelivery, review, readStorage,
        readAuthority ? { kind: 'signed', readAuthority, retainReadingGrants: true } : { kind: 'history' });
    if (opened?.automationId !== address.automationId || opened.triggerId !== address.triggerId || opened.artifactId !== address.artifactId) return null;
    const { readingGrants } = opened;
    return 'delivery' in opened
        ? { delivery: opened.delivery, name: opened.name, target: opened.target, scheduleCredential: opened.scheduleCredential, readingGrants }
        : { delivery: undefined, name: undefined, target: undefined, scheduleCredential: undefined, readingGrants };
}

async function openHostedDataViewBrokerReview(broker: BoundBroker, brokerDelivery: BrokerDeliveryReviewPin, review: string) {
    if (brokerDelivery.brokerId !== broker.pin.brokerId) brokerRefusal('data_view_rearm_required');
    const payload = await openHostedDataViewBrokerReviewEnvelope(brokerDelivery, review,
        () => broker.persistence.content.readStorage('fresh-authority'), { kind: 'signed', readAuthority: broker.authority });
    if (!payload) brokerRefusal('data_view_rearm_required');
    return payload;
}

export async function resealHostedDataViewBrokerReview(input: Readonly<{
    brokerDelivery: Pick<BrokerDataViewDeliveryPinV1, 'permission'>; review: string;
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
        async () => input.source, { kind: 'signed', readAuthority, retainReadingGrants: true });
    assertCurrent();
    if (!payload) return null;
    let sealed: string;
    try {
        sealed = await sealHostedDataViewBrokerReview(payload, input.target, readAuthority, input.target.mode === 'plain');
    } catch (error) {
        if (!(error instanceof WorkflowActionError) || error.rawCode !== 'broker_signer_unavailable') throw error;
        const history = retainOnlyReadingGrants(payload);
        if (!history || input.target.mode !== 'plain') throw error;
        // A device without a plain signer can preserve settled readings only.
        sealed = await sealHostedDataViewBrokerReview(history, input.target, readAuthority);
    }
    assertCurrent();
    return sealed;
}

export async function readHostedDataViewBrokerReviewForRearm(
    broker: BoundBroker, brokerDelivery: BrokerDeliveryReviewPin, review: string, address: ReviewAddress,
) {
    const opened = await openHostedDataViewBrokerReview(broker, brokerDelivery, review);
    if (opened.automationId !== address.automationId || opened.triggerId !== address.triggerId
        || opened.artifactId !== address.artifactId) brokerRefusal('data_view_rearm_required');
    if (!('delivery' in opened)) return { readingGrants: opened.readingGrants, scheduleCredential: undefined };
    if (opened.target.dataViewId !== address.target.dataViewId || opened.target.revision !== address.target.revision) {
        brokerRefusal('data_view_rearm_required');
    }
    const { delivery, name, readingGrants, scheduleCredential, permission, receiptPublicKey, withdrawalSeed, predecessor } = opened;
    return { delivery, name, readingGrants, scheduleCredential, stop: { permission, receiptPublicKey, withdrawalSeed, ...(predecessor ? { predecessor } : {}) } };
}

export async function readHostedDataViewBrokerReview(
    broker: BoundBroker, brokerDelivery: BrokerDeliveryReviewPin, review: string, address: ReviewAddress,
) {
    const selection = await readHostedDataViewBrokerReviewForRearm(broker, brokerDelivery, review, address);
    if (!selection.delivery) brokerRefusal('data_view_rearm_required');
    return selection;
}

export async function prepareHostedCheckPress(broker: BoundBroker, { row, triggerId, idempotencyKey, requester }: Readonly<{
    row: AutomationDefinitionDetail;
    triggerId: string;
    idempotencyKey?: string;
    requester: BrokerDataViewDeliverySchedulePressV1['requester'];
}>): Promise<BrokerDataViewDeliverySchedulePressJobV1> {
    if (requester.accountId !== broker.account.accountId) brokerRefusal('target_unavailable');
    const { hostedDataViewArtifactId: artifactId, hostedDataViewDeliveryReview: review } = row;
    const savedPin = row.observationOnly?.brokerDelivery;
    if (!artifactId || !savedPin?.input || review?.kind !== 'broker_delivery') brokerRefusal('data_view_rearm_required');
    await readHostedDataViewBrokerReview(broker, savedPin, review.brokerDeliveryReview, {
        automationId: row.id, triggerId, artifactId, target: review.target,
    });

    const { input, permission } = savedPin;
    const { brokerId, homeId, proofLifetimeMs } = broker.pin;
    const operationId = idempotencyKey === undefined ? randomUUID() : deriveBrokerDataViewDeliverySchedulePressOperationIdV1({
        brokerId, homeId, accountId: requester.accountId, idempotencyKey,
    });
    const job = await withInstalledBrokerJobSigningSeed(await broker.authority(), false, async (_homeId, seed) => {
        const issuedAt = Date.now();
        const parsed = BrokerDataViewDeliverySchedulePressV1Schema.safeParse({
            v: 1, brokerId, homeId, requester, operationId, entries: [], issuedAt, expiresAt: issuedAt + proofLifetimeMs,
            actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1,
            inputDigest: computeActionInputApprovalDigestV1(HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, input),
            schedulePermission: permission,
        });
        if (!parsed.success) brokerRefusal('data_view_invalid_request');
        const request = parsed.data;
        const signature = encodeBase64(await signAccountMlDsa65(createBrokerPressSigningInputV1(request), seed, getRandomBytes), 'base64url');
        if (Date.now() >= request.expiresAt) brokerRefusal('broker_signer_unavailable');
        return { press: { request, signature }, input };
    });
    if (!job) brokerRefusal('broker_signer_unavailable');
    return job;
}

function createHostedDataViewHistoryStorageReader(account: LazyActionAccountContext, signal?: AbortSignal) {
    const content = createUiConnectedAccountContent(account, signal);
    let storage: Promise<AccountScopedStorageContext> | undefined;
    return () => storage ??= content.readStorage('identity').then(storage => {
        if (storage.mode === 'plain' || !storage.readPredecessorHistory) return storage;
        const { readPredecessorHistory } = storage;
        return { ...storage, readPredecessorHistory: async () => {
            try {
                return await readPredecessorHistory();
            } catch {
                signal?.throwIfAborted();
                account.assertCurrent();
                // This Check's historical key is unavailable for this read.
                return null;
            }
        } };
    });
}

/** Reading material belongs to the retained review, even when its grant can no longer run. */
export async function readHostedDataViewReadingGrants({ account, checks, signal }: Readonly<{
    account: LazyActionAccountContext;
    checks: readonly { automationId: string; triggerId: string }[];
    signal?: AbortSignal;
}>): Promise<ReadonlyMap<string, ReadonlyMap<string, ReadingGrant>>> {
    const result = new Map<string, ReadonlyMap<string, ReadingGrant>>();
    if (!checks.length) return result;
    const automationIds = [...new Set(checks.map(check => check.automationId))];
    const requestedTriggers = new Map(checks.map(check => [check.triggerId, check.automationId]));
    const batchSize = AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS;
    const pages = [];
    for (let offset = 0; offset < automationIds.length; offset += batchSize) {
        pages.push(listAutomationDefinitionDetails(account.credentials, { automationIds: automationIds.slice(offset, offset + batchSize) },
            { ...account, invocationSignal: signal ?? account.invocationSignal }));
    }
    const readStorage = createHostedDataViewHistoryStorageReader(account, signal);
    for (const { automations } of await Promise.all(pages)) {
        for (const row of automations) {
            const { brokerDelivery, brokerDeliveryReview } = row.observationOnly ?? {};
            if (!brokerDelivery || !brokerDeliveryReview || !row.hostedDataViewArtifactId) continue;
            // A settled result is addressed by its retained review even after the trigger is removed.
            // Plain Accounts expose the review material to the Home. The history reader uses it only to
            // authenticate a sealed answer for this exact Check. Arming and withdrawal still verify the signer.
            const opened = await openHostedDataViewBrokerReviewEnvelope(brokerDelivery, brokerDeliveryReview, readStorage, { kind: 'history' });
            if (!opened?.readingGrants || opened.automationId !== row.id || opened.artifactId !== row.hostedDataViewArtifactId
                || requestedTriggers.get(opened.triggerId) !== row.id) continue;
            const ownGrants = Object.entries(opened.readingGrants).filter(([, grant]) => grant.homeId === account.serverIdentityId);
            result.set(opened.triggerId, new Map(ownGrants));
        }
    }
    signal?.throwIfAborted();
    account.assertCurrent();
    return result;
}

export async function withdrawMigratedHostedDataViewBrokerAlert(
    broker: Pick<BoundBroker, 'pin' | 'post'>, accountId: string, automationId: string,
    brokerDelivery: BrokerDeliveryReviewPin, review: string,
    storage: Extract<ReviewReadStorage, { mode: 'e2ee' }>,
): Promise<void> {
    if (brokerDelivery.brokerId !== broker.pin.brokerId) return;
    const opened = await openHostedDataViewBrokerReviewEnvelope(brokerDelivery, review, async () => storage);
    if (!opened || !('delivery' in opened) || opened.automationId !== automationId || opened.delivery.kind !== 'alert') return;
    await postInstalledBrokerScheduleWithdrawal(broker, accountId, opened, brokerRefusal, 'schedule', 'background');
}

export async function withdrawHostedDataViewBrokerDelivery(
    broker: BoundBroker, accountId: string, brokerDelivery: BrokerDeliveryReviewPin, review: string,
    identity: Readonly<{ automationId: string; triggerId: string }>,
    withdrawalTarget?: InstalledBrokerScheduleWithdrawal,
) {
    const opened = await openHostedDataViewBrokerReview(broker, brokerDelivery, review);
    if (!('delivery' in opened) || opened.automationId !== identity.automationId || opened.triggerId !== identity.triggerId) brokerRefusal('data_view_rearm_required');
    await postInstalledBrokerScheduleWithdrawal(broker, accountId, opened, brokerRefusal, withdrawalTarget);
}

type Operation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal }>;

export function brokerRefusal(code: string): never {
    throw new WorkflowActionError({ rawCode: code, message: code });
}

export function requireInstalledDataViewBrokerClient({ accountLifetime, signal }: Operation) {
    if (readInstalledBrokerClient() === null) brokerRefusal('broker_signer_unavailable');
    signal?.throwIfAborted();
    if (!accountLifetime.isCurrent()) brokerRefusal('action_account_scope_changed');
}

export async function disarmHostedDataViewTriggers(
    definition: Pick<AutomationDefinitionDetail, 'id' | 'observationOnly'> & Readonly<{
        triggers: readonly Readonly<{ id: string; revision: number; kind: string; enabled: boolean }>[];
    }>,
    removesEffect: (triggerId: string) => boolean,
    operation: Operation,
) {
    const { brokerDelivery, brokerDeliveryReview } = definition.observationOnly ?? {};
    const missingReview = brokerDelivery !== undefined && brokerDeliveryReview === undefined;
    const retiredPermission = brokerDelivery !== undefined && brokerDelivery.input === undefined;
    const affected = definition.triggers.filter(trigger =>
        trigger.kind === 'schedule' && (trigger.enabled || missingReview || retiredPermission) && removesEffect(trigger.id));
    if (affected.length === 0 || !brokerDelivery) return;
    const notWithdrawn = { brokerPermissionWithdrawal: 'not_withdrawn' } as const;
    if (!brokerDeliveryReview) return notWithdrawn;
    if (affected.length !== 1) brokerRefusal('data_view_rearm_required');
    const { accountLifetime, signal } = operation;
    const { scope } = accountLifetime;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const custody = bindUiBrokerAccount(account, signal);
        if (custody.kind !== 'bound') {
            requireInstalledDataViewBrokerClient(operation);
            brokerRefusal('broker_scope_mismatch');
        }
        await withdrawHostedDataViewBrokerDelivery(custody.broker, scope.accountId, brokerDelivery, brokerDeliveryReview,
            { automationId: definition.id, triggerId: affected[0]!.id });
        return;
    } catch (error) {
        if (!retiredPermission) throw error;
        signal?.throwIfAborted();
        account.assertCurrent();
        return notWithdrawn;
    } finally {
        account.dispose();
    }
}

export async function disarmHostedDataViewBrokerForArtifact(artifactId: string, operation: Operation) {
    const { accountLifetime, signal } = operation;
    const account = await captureLazyActionAccountContext(accountLifetime.scope.serverId, signal, undefined, accountLifetime.scope);
    try {
        let cursor: string | null = null;
        do {
            // Disarming must reach every Automation of the Artifact; an unreadable one refuses rather than staying armed.
            const page: Awaited<ReturnType<typeof listAutomationDefinitions>> = requireEveryAutomationRow(await listAutomationDefinitions(account.credentials,
                { hostedDataViewArtifactId: artifactId, ...(cursor ? { cursor } : {}) }, account));
            account.assertCurrent();
            signal?.throwIfAborted();
            for (const definition of page.automations) {
                if (definition.hostedDataViewArtifactId !== artifactId) brokerRefusal('broker_scope_mismatch');
                const receipt = await disarmHostedDataViewTriggers(definition, () => true, operation);
                if (receipt?.brokerPermissionWithdrawal === 'not_withdrawn') brokerRefusal('data_view_rearm_required');
            }
            cursor = page.nextCursor;
        } while (cursor !== null);
    } finally {
        account.dispose();
    }
}

/** Only the Account that retained the signed schedule review can open the report. */
export async function openHostedDataViewRunResult(
    result: Extract<HostedDataViewReadResultV1, { ok: true; sealedProjection: unknown }>,
    { accountLifetime, signal }: Operation,
): Promise<Extract<HostedDataViewReadResultV1, { ok: true; projection: unknown }> | null> {
    const { scope } = accountLifetime;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const { sealedProjection: { permissionId, plannedAt, sealedAnswer }, automationId, triggerId, review } = result;
        if (!review) return null;
        const opened = await openHostedDataViewBrokerReviewEnvelope(review, review.sealedReview,
            createHostedDataViewHistoryStorageReader(account, signal), { kind: 'history' });
        signal?.throwIfAborted();
        account.assertCurrent();
        if (!opened || opened.automationId !== automationId || opened.triggerId !== triggerId || opened.artifactId !== review.artifactId) return null;
        const grant = opened.readingGrants?.[permissionId];
        if (!grant || grant.homeId !== account.serverIdentityId) return null;
        const key = decodeCanonicalBase64UrlFixedLength(grant.answerKey, 32);
        if (!key) return null;
        try {
            const operationId = deriveBrokerScheduledJobOperationIdV1({
                brokerId: grant.brokerId, homeId: grant.homeId, accountId: scope.accountId, triggerId,
                triggerRevision: grant.triggerRevision, permissionId, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1,
                scheduledFor: plannedAt,
            });
            const answer = openBrokerAnswerV1(key, operationId, BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1,
                sealedAnswer, BrokerDataViewRunResultPayloadV1Schema);
            if (!answer) return null;
            const { sourceKind, sourceRevision, projection, reportSnapshot } = answer.projection;
            const { runId, viewId, viewRevision } = result;
            const snapshot = reportSnapshot?.snapshot;
            return { ok: true, runId, viewId, viewRevision, sourceKind, sourceRevision, projection, rowCount: answer.rowCount,
                ...(sourceKind === 'analytics_view' && snapshot?.view.id === viewId && snapshot.view.revision === viewRevision
                    ? { reportSnapshot: snapshot } : {}) };
        } finally {
            key.fill(0);
        }
    } finally {
        account.dispose();
    }
}
