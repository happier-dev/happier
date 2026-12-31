import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks';
import { readBrokerOwnerV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerScheduledPermissionSubjectV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, BrokerRentalScheduledCompletionV1Schema, BrokerRentalScheduledDeliveryV1Schema,
    BrokerRentalScheduledOperandV1Schema,
} from '@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1';
import type { BrokerMachineCredentialJobV1 } from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import type { BrokerRentalStartV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { listArmedRunSignInAccountsV1 } from '@happier-dev/protocol/automations/automationRunSignInsV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { verifyRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    derivePrivateProvisionBrokerIdsV1, PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import type { FastifyInstance } from 'fastify';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { runHostedGuestBootstrap } from '@/app/workers/hostedMachineProviderEffectHost';

import { openBrokerEntrySecret, type BrokerEntryWrappingKey } from './privateBrokerEntrySecret';
import { readPinnedBrokerReceiptSeed } from './privateBrokerReceiptSigning';
import { readBrokerRentals } from './privateBrokerRentalStore';
import type { BrokerRentalSettings, openRentalProvider } from './privateBrokerRentals';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { describeBrokerRentalGuest } from './privateBrokerRentalGuest';
import { openPrivateProvisionBoundGuest } from './privateProvisionBrokerEffect';
import { brokerFailure, brokerUnavailable, brokerUncertain } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

export async function readAuthorizedRentalWorkflow(input: Readonly<{
    store: Store; body: BrokerRentalStartV1; wrapping: BrokerEntryWrappingKey; operandContext: Uint8Array; brokerId: string;
    homeId: string; accountId: string; permissionId: string; subject: BrokerScheduledPermissionSubjectV1; scheduledFor: number;
}>) {
    const { store, body, wrapping, operandContext, brokerId, homeId, accountId, permissionId, subject, scheduledFor } = input;
    const opened = await openBrokerEntrySecret(wrapping, operandContext, body.sealedOperand, BrokerRentalScheduledOperandV1Schema);
    if (!opened) return null;
    const { material, armingDelegation } = opened;
    const { scope, runKeyCensus: { ownerWriteRecipient } } = material;
    if (armingDelegation.homeId !== homeId || armingDelegation.accountId !== accountId
        || armingDelegation.automationId !== subject.automationId || armingDelegation.armingGrantId !== permissionId
        || armingDelegation.delegate.kind !== 'home' || armingDelegation.delegate.keyId !== permissionId
        || scope.homeId !== homeId || scope.accountId !== accountId
        || scope.automationId !== subject.automationId || scope.armingGrantId !== permissionId
        || scope.templateVersion !== armingDelegation.templateVersion || scope.presetId !== armingDelegation.presetId
        || !body.renterEncryptionPublicKey || ownerWriteRecipient?.kind !== 'other'
        || ownerWriteRecipient.publicKey !== encodeBase64(decodeBase64(body.renterEncryptionPublicKey, 'base64url'))
        || material.hostedWakeCredential !== undefined
        || !await verifyRestrictedArmingDelegationV1({ delegation: armingDelegation, accountMlDsa65Pk: body.renterSigningPublicKey })) {
        return null;
    }
    // A schedule can no longer obtain a first-start sign-in by naming only its Account row.
    if (listArmedRunSignInAccountsV1(armingDelegation).length > 0) return null;
    const pins = armingDelegation.resources.flatMap(resource =>
        resource.kind === 'connectedService' && resource.brokerPin ? [{ resource, pin: resource.brokerPin }] : []);
    const rows = pins.length ? await store.readEntries(pins.map(({ pin }) => pin.entryDigest)) : [];
    // The entry store resolves only the successor authorized by Broker activation.
    const rowsByPin = new Map(rows.map(row => [row.pinned_digest, row]));
    const pinnedSignIns = [];
    for (const { resource, pin } of pins) {
        const row = rowsByPin.get(pin.entryDigest);
        if (!row) return null;
        const owner = readBrokerOwnerV1(row.scope);
        if (resource.ownerAccountId !== accountId || owner.kind !== 'account' || owner.accountId !== accountId
            || row.scope.homeId !== homeId || row.scope.brokerId !== brokerId
            || row.scope.ownerSigningPublicKey !== body.renterSigningPublicKey || !('service' in row.scope.ref)
            || !sameQualifiedConnectedAccountRef(resource.ref, row.scope.ref)) return null;
        if (row.credential_failure) return brokerFailure(row.credential_failure);
        if (row.withdrawn || !row.envelope) return null;
        pinnedSignIns.push({ row, account: resource.ref, credentialRevision: pin.credentialRevision });
    }
    const delegateSigningSeed = await readPinnedBrokerReceiptSeed(opened.delegateSigningSeed, armingDelegation.delegate.mlDsa65Pk);
    if (!delegateSigningSeed) return null;
    const { runId } = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: permissionId }, scheduledFor);
    return { kind: 'scheduled' as const, material, armingDelegation, delegateSigningSeed, runId, triggerId: subject.triggerId, pinnedSignIns };
}

async function readRetainedRentalDelivery(store: Store, startOperationId: string, managedId: string) {
    const operation = BrokerJobSuccessV1Schema.safeParse((await store.readOutcome(startOperationId))?.result);
    const delivery = BrokerRentalScheduledDeliveryV1Schema.safeParse(operation.data?.result);
    return delivery.success && delivery.data.managedId === managedId ? delivery.data : null;
}

/** The settled start is the Broker's authority for which installation and credential pins this Run received. */
export async function readScheduledRentalCredentialBinding(
    store: Store,
    delivery: Extract<BrokerMachineCredentialJobV1['delivery'], { run: unknown }>,
    now: number,
) {
    const { run: { managedId, runId }, homeId, accountId, permission, entryDigest } = delivery;
    const [rental] = await readBrokerRentals(store.pool, homeId, [managedId]);
    if (!rental || rental.account_id !== accountId || !rental.renter_encryption_public_key
        || rental.retention.kind !== 'run') return null;
    const retained = await readRetainedRentalDelivery(store, rental.start_operation_id, managedId);
    if (!retained || retained.hostedRunDelivery.runId !== runId) return null;
    const { installationBinding } = retained;
    const { delegation } = installationBinding;
    if (delegation.armingGrantId !== permission.permissionId || !delegation.resources.some(
        resource => resource.kind === 'connectedService' && resource.ownerAccountId === accountId
            && resource.brokerPin?.entryDigest === entryDigest,
    )) return null;
    return {
        binding: installationBinding,
        active: !rental.gone && !rental.abandoned && rental.paused_at === null && rental.native_result?.kind === 'bound'
            && now < Math.min(Number(rental.ends_at), rental.retention.endsAt),
    };
}

/** The authenticated Home may complete only the live allocation whose own Broker delivery it retained. */
export function registerScheduledRentalCompletion(app: FastifyInstance, store: Store, settings: BrokerRentalSettings, open: typeof openRentalProvider) {
    app.post(BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const parsed = BrokerRentalScheduledCompletionV1Schema.safeParse(request.body);
        if (!parsed.success || parsed.data.homeId !== settings.authenticatedHome(request) || parsed.data.brokerId !== settings.brokerId) {
            return reply.code(403).send(brokerUnavailable());
        }
        const { homeId, managedId, token, intentRevision } = parsed.data;
        const [rental] = await readBrokerRentals(store.pool, homeId, [managedId]);
        if (!rental || !rental.renter_encryption_public_key || rental.gone || rental.abandoned || rental.native_result?.kind !== 'bound'
            || rental.retention.kind !== 'run' || !rental.home_descriptor) return reply.code(409).send(brokerUnavailable());
        const { retention, home_descriptor: descriptor } = rental;
        const deadlineAt = Math.min(Number(rental.ends_at), retention.endsAt);
        const homeUrl = resolveDescriptorApplicationOrigin(descriptor, 'remote');
        if (!homeUrl || Date.now() >= deadlineAt) return reply.code(409).send(brokerUnavailable());
        const delivery = await readRetainedRentalDelivery(store, rental.start_operation_id, managedId);
        if (!delivery) return reply.code(409).send(brokerUnavailable());
        const { installationBinding, hostedRunDelivery } = delivery;
        const { installationId, installationEd25519Pk, installationXWingPk } = installationBinding;
        const [entry] = await store.readEntries([rental.entry_digest]);
        if (!entry) return reply.code(409).send(brokerFailure('credential_unavailable'));
        const signal = createRequestAbortSignal(reply);
        try {
            const provider = await open(settings, entry, rental.provider);
            if (!provider) return reply.code(409).send(brokerFailure('credential_unavailable'));
            const provisioned = await openPrivateProvisionBoundGuest({
                ...provider, choices: rental.choices, managedId, requestId: rental.start_operation_id,
                retention: { kind: 'deadline', at: retention.endsAt, effect: 'stop' },
                fetch: settings.fetchProvider ?? globalThis.fetch, signal, retainedResult: rental.native_result,
                guest: describeBrokerRentalGuest(settings, provider, {
                    preset: { v: 1, name: rental.provider.localId, funding: rental.funding },
                    descriptor, applicationUrl: homeUrl, accountId: rental.account_id, installed: true,
                    correlation: { homeId, managedId, expectedIntentRevision: intentRevision, requestId: hostedRunDelivery.runId },
                }),
                installation: { installationId, installationEd25519Pk, installationXWingPk },
            });
            if (!provisioned) return reply.code(409).send(brokerFailure('resource_mismatch'));
            try {
                await runHostedGuestBootstrap({
                    executor: provisioned.nativeExecutor, service: provisioned.service,
                    homeTargetInput: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
                    managedEnrollment: { homeId, managedId, expectedIntentRevision: intentRevision, requestId: hostedRunDelivery.runId },
                    registration: { kind: 'hosted', installationBinding,
                        privateProvisionTrust: { accountMlDsa65Pk: rental.renter_signing_public_key }, token },
                    assertCurrent: async () => {
                        if (Date.now() >= deadlineAt) throw new ManagedMachineNativeRefusal('target_unavailable');
                    },
                    signal,
                });
                return PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.parse({ state: 'completed' });
            } finally {
                await provisioned.close?.();
            }
        } catch (error) {
            return error instanceof ManagedMachineNativeRefusal || error instanceof SystemTaskExecutionError || isPluginError(error)
                ? reply.code(409).send(brokerFailure(error.code)) : reply.code(503).send(brokerUncertain());
        }
    });
}
