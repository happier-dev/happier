import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks';
import { BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1, BrokerRentalManualCompletionV1Schema } from '@happier-dev/protocol/broker/brokerRentalManualCompletionV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { PrivateProvisionBrokerOperationCompletionAcceptedV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import type { FastifyInstance } from 'fastify';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { runHostedGuestBootstrap, startEnrolledHostedGuest } from '@/app/workers/hostedMachineProviderEffectHost';

import { readBrokerRentals } from './privateBrokerRentalStore';
import type { BrokerRentalSettings, openRentalProvider } from './privateBrokerRentals';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { describeBrokerRentalGuest } from './privateBrokerRentalGuest';
import { openPrivateProvisionBoundGuest } from './privateProvisionBrokerEffect';
import { brokerFailure, brokerUnavailable, brokerUncertain } from './runPrivateBrokerOperation';

type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

export function registerManualRentalCompletion(app: FastifyInstance, store: Store, settings: BrokerRentalSettings, open: typeof openRentalProvider) {
    app.post(BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const parsed = BrokerRentalManualCompletionV1Schema.safeParse(request.body);
        if (!parsed.success || parsed.data.homeId !== settings.authenticatedHome(request) || parsed.data.brokerId !== settings.brokerId) {
            return reply.code(403).send(brokerUnavailable());
        }
        const { homeId, managedId, operationId, intentRevision } = parsed.data;
        const registration = 'registration' in parsed.data ? parsed.data.registration : undefined;
        if (registration && (registration.homeId !== homeId || registration.managedId !== managedId || registration.operationId !== operationId)) {
            return reply.code(409).send(brokerFailure('machine_identity_mismatch'));
        }
        const [rental] = await readBrokerRentals(store.pool, homeId, [managedId]);
        if (!rental || rental.press_operation_id !== operationId || rental.gone || rental.abandoned || rental.paused_at !== null
            || rental.native_result?.kind !== 'bound' || !rental.home_descriptor || !rental.installation) {
            return reply.code(409).send(brokerUnavailable());
        }
        const { retention, home_descriptor: descriptor, installation } = rental;
        const target = 'registration' in parsed.data ? parsed.data.registration : parsed.data.resumeStart;
        const deadlineAt = Math.min(Number(rental.ends_at), registration?.expiresAt ?? Infinity, retention.kind === 'run' ? retention.endsAt : Infinity);
        const homeUrl = resolveDescriptorApplicationOrigin(descriptor, 'remote');
        if (!homeUrl || Date.now() >= deadlineAt) return reply.code(409).send(brokerUnavailable());
        const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId: rental.account_id, managedId, installationId: installation.installationId });
        if (target.machineId !== machineId || target.installationId !== installation.installationId
            || target.installationMlDsa65Pk !== installation.installationMlDsa65Pk
            || target.installationXWingPk !== installation.installationXWingPk) {
            return reply.code(409).send(brokerFailure('machine_identity_mismatch'));
        }
        const operation = await store.readOutcome(rental.start_operation_id);
        if (!BrokerJobSuccessV1Schema.safeParse(operation?.result).success) return reply.code(409).send(brokerUnavailable());
        const [entry] = await store.readEntries([rental.entry_digest]);
        if (!entry) return reply.code(409).send(brokerFailure('credential_unavailable'));
        const signal = createRequestAbortSignal(reply);
        try {
            const provider = await open(settings, entry, rental.provider);
            if (!provider) return reply.code(409).send(brokerFailure('credential_unavailable'));
            const provisioned = await openPrivateProvisionBoundGuest({
                ...provider, choices: rental.choices, managedId, requestId: rental.start_operation_id,
                retention: retention.kind === 'run' ? { kind: 'deadline', at: retention.endsAt, effect: 'stop' } : { kind: 'until-delete' },
                fetch: settings.fetchProvider ?? globalThis.fetch, signal, retainedResult: rental.native_result,
                guest: describeBrokerRentalGuest(settings, provider, {
                    preset: { v: 1, name: rental.provider.localId, funding: rental.funding },
                    descriptor, applicationUrl: homeUrl, accountId: rental.account_id, installed: true,
                    correlation: { homeId, managedId, expectedIntentRevision: intentRevision, requestId: operationId },
                }),
                installation,
            });
            if (!provisioned) return reply.code(409).send(brokerFailure('machine_identity_mismatch'));
            try {
                const assertCurrent = async () => {
                    if (Date.now() >= deadlineAt) throw new ManagedMachineNativeRefusal('target_unavailable');
                };
                const guestStart = { executor: provisioned.nativeExecutor, service: provisioned.service, signal };
                if (registration) {
                    const seed = settings.rentalReceiptSeed;
                    const rentalBroker = seed ? { brokerId: settings.brokerId,
                        receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') } : undefined;
                    await runHostedGuestBootstrap({
                        ...guestStart,
                        homeTargetInput: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
                        managedEnrollment: { homeId, managedId, expectedIntentRevision: intentRevision, requestId: operationId },
                        registration: { ...registration, rentalBroker, renterTrust: rental.renter_encryption_public_key === null ? { kind: 'plain' } : {
                            accountMlDsa65Pk: rental.renter_signing_public_key,
                            accountXWingPk: rental.renter_encryption_public_key,
                        } },
                        assertCurrent,
                    });
                } else {
                    await assertCurrent();
                    await startEnrolledHostedGuest(guestStart);
                }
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
