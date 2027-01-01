import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import type { PrepareAutomationArmingGrantV1Input } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationTriggerRevisionSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowTriggerArmInput } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import {
    BrokerPermissionEnrollmentSuccessV1Schema, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerRentalStartV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/acquireActionIdV1';
import type { CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { WorkflowBrokerRentalArmReferenceV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerArmReferenceV1';

import { readBrokerRentalRunTerms } from '@/sync/domains/machines/brokerRentalRunTerms';
import { bindUiBrokerAccountCustody, connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import type { SelectedBrokerEntry } from './actionAccountAutomationArming';
import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
} from './actionBrokerSchedulePermission';

type BoundBroker = NonNullable<ReturnType<typeof bindUiBrokerAccountCustody>>;
type HostedArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-workflow' }>;
type HostedTrigger = Extract<WorkflowTriggerArmInput, { presetTarget: object }>;
type ReviewedTrigger = NonNullable<HostedTrigger['scheduled'] | HostedTrigger['eventRental']>;

export async function withdrawBrokerRentalSchedule(
    bound: BoundBroker | null,
    accountId: string,
    arm: WorkflowBrokerRentalArmReferenceV1,
): Promise<void> {
    if (!bound || bound.pin.homeId !== arm.homeId || bound.pin.brokerId !== arm.brokerId || accountId !== arm.accountId) {
        return connectedAccountBrokerFailure('broker_scope_mismatch');
    }
    const scope = { v: 1 as const, homeId: arm.homeId, brokerId: arm.brokerId, ...arm.permission };
    const withdrawal = await signInstalledBrokerPermissionWithdrawal(
        { ...scope, ownerAccountId: arm.accountId }, arm.withdrawalSigningSeed);
    if (!withdrawal || !await verifyInstalledBrokerPermissionWithdrawal({ ...scope, receiptPublicKey: arm.permissionReceiptPublicKey },
        await bound.post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal))) {
        return connectedAccountBrokerFailure('broker_operation_outcome_uncertain');
    }
}

export function prepareBrokerRentalSchedule(
    bound: BoundBroker,
    home: HomeConnectionDescriptorV1,
    reviewed: ReviewedTrigger,
    providers: NonNullable<CloudComputerOfferV1['providers']>,
): NonNullable<HostedArm['brokerRental']> {
    return {
        wrappingKey: bound.pin.wrappingKey,
        async pinResources(resources) {
            return await Promise.all(resources.map(async resource => {
                if (resource.kind !== 'connectedService' || resource.teamCredentialResource
                    || resource.credentialRevision !== undefined) return resource;
                if (resource.ownerAccountId !== bound.account.accountId) return connectedAccountBrokerFailure('broker_scope_mismatch');
                const row = await bound.persistence.readBrokerCredentialSnapshot(resource.ref);
                if (row?.revisionSemantics !== 'revisioned') return connectedAccountBrokerFailure('connected_service_credential_reconnect_required');
                const { entryDigest, signedEntry: { entry } } = await bound.persistence.openBrokerCredential(row);
                if (entry.homeId !== bound.pin.homeId || entry.brokerId !== bound.pin.brokerId) {
                    return connectedAccountBrokerFailure('broker_scope_mismatch');
                }
                return { ...resource, brokerPin: { entryDigest, credentialRevision: row.credentialRevision } };
            }));
        },
        async enroll({ scope, funding, renterSigningPublicKey, renterEncryptionPublicKey, sealedOperand }) {
            const { brokerId } = bound.pin;
            const schedule = 'trigger' in reviewed ? reviewed : undefined;
            if (!bound.pin.rentalReceiptPublicKey) return null;
            const terms = readBrokerRentalRunTerms(providers);
            if (!terms) return null;
            const { durationMs } = terms;
            const entries = terms.entries.map(({ entryDigest, signedEntry }): SelectedBrokerEntry => ({ entryDigest, signedEntry }));
            const candidates = terms.entries.map(({ providerId, entryDigest }) => ({ providerId, entryDigest }));
            const request = BrokerRentalStartV1Schema.safeParse({
                kind: 'rental-start', entries: candidates, renterSigningPublicKey, renterEncryptionPublicKey,
                ...(schedule ? { withdrawalPublicKey: schedule.withdrawalPublicKey } : {}), funding,
                home, sealedOperand, retention: { kind: 'scheduled-run', durationMs },
            });
            if (!request.success) return null;
            // The person signs an event's permission after the save, when its trigger has the revision it is signed for.
            if (!schedule) return { brokerId, triggerId: reviewed.triggerId, presetId: scope.presetId, input: request.data };
            const { triggerId, trigger, withdrawalPublicKey } = schedule;
            const revision = AutomationTriggerRevisionSchema.safeParse(schedule.triggerRevision);
            if (!revision.success || !trigger.enabled) return null;
            const intervalStartsAt = trigger.schedule.kind === 'interval' ? Date.now() + trigger.schedule.everyMs : undefined;
            const permission = await prepareInstalledBrokerPermission(await bound.authority(), {
                actionId: MANAGED_ACQUIRE_ACTION_ID_V1, brokerId, wrappingKey: bound.pin.wrappingKey,
                entries, input: request.data,
                subject: { kind: 'schedule', automationId: scope.automationId, triggerId, triggerRevision: revision.data, schedule: trigger.schedule },
                endsAt: Number.MAX_SAFE_INTEGER,
                computer: { permissionId: scope.armingGrantId, startsAt: intervalStartsAt, withdrawalPublicKey },
            });
            if (!permission) return null;
            const enrolled = permission.enrollment.permission;
            if (!('computer' in enrolled) || enrolled.computer?.renterSigningPublicKey !== renterSigningPublicKey) return null;
            const accepted = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(
                await bound.post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment));
            if (!accepted.success || accepted.data.permissionId !== permission.ref.permissionId
                || accepted.data.permissionDigest !== permission.ref.permissionDigest) {
                return connectedAccountBrokerFailure('broker_operation_unavailable');
            }
            return { brokerId, permission: permission.ref, permissionReceiptPublicKey: permission.receiptPublicKey,
                triggerId, triggerRevision: revision.data, presetId: scope.presetId, input: request.data,
                ...(intervalStartsAt === undefined ? {} : { intervalStartsAt }) };
        },
    };
}
