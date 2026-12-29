import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import type { PrepareAutomationArmingGrantV1Input } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationTriggerRevisionSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { WorkflowTriggerArmInput } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import {
    BrokerPermissionEnrollmentSuccessV1Schema, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerRentalStartV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/acquireActionIdV1';
import { BrokerHomeComputeTermsV1Schema, type CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { WorkflowBrokerRentalArmReferenceV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerArmReferenceV1';
import { PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { bindUiBrokerAccountCustody, connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import type { SelectedBrokerEntry } from './actionAccountAutomationArming';
import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
} from './actionBrokerSchedulePermission';

type BoundBroker = NonNullable<ReturnType<typeof bindUiBrokerAccountCustody>>;
type HostedArm = Extract<PrepareAutomationArmingGrantV1Input, { kind: 'hosted-workflow' }>;
type Schedule = NonNullable<Extract<WorkflowTriggerArmInput, { presetTarget: object }>['scheduled']>;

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
    reviewed: Schedule,
    providers: NonNullable<CloudComputerOfferV1['providers']>,
): NonNullable<HostedArm['brokerRental']> {
    return {
        wrappingKey: bound.pin.wrappingKey,
        async enroll({ scope, funding, renterSigningPublicKey, renterEncryptionPublicKey, sealedOperand }) {
            const { brokerId } = bound.pin;
            const { triggerId, trigger, withdrawalPublicKey, triggerRevision } = reviewed;
            const revision = AutomationTriggerRevisionSchema.safeParse(triggerRevision);
            if (!revision.success || !trigger.enabled || !bound.pin.rentalReceiptPublicKey) return null;
            const entries: SelectedBrokerEntry[] = [];
            const candidates: { providerId: string; entryDigest: string }[] = [];
            let durationMs = PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 * 1000;
            for (const { providerId, entryDigest, signedTerms } of providers) {
                if (!signedTerms || !entryDigest) break;
                const terms = BrokerHomeComputeTermsV1Schema.safeParse(signedTerms.entry.settings.rental);
                if (!terms.success || terms.data.provider.id !== providerId) return null;
                if (terms.data.maxRunMs !== undefined) durationMs = Math.min(durationMs, terms.data.maxRunMs);
                entries.push({ entryDigest, signedEntry: signedTerms });
                candidates.push({ providerId, entryDigest });
            }
            const request = BrokerRentalStartV1Schema.safeParse({
                kind: 'rental-start', entries: candidates, renterSigningPublicKey, renterEncryptionPublicKey, withdrawalPublicKey, funding,
                home, sealedOperand, retention: { kind: 'scheduled-run', durationMs },
            });
            if (!request.success) return null;
            const { schedule } = trigger;
            const intervalStartsAt = schedule.kind === 'interval' ? Date.now() + schedule.everyMs : undefined;
            const permission = await prepareInstalledBrokerPermission(await bound.authority(), {
                actionId: MANAGED_ACQUIRE_ACTION_ID_V1, brokerId, wrappingKey: bound.pin.wrappingKey,
                entries, input: request.data,
                subject: { kind: 'schedule', automationId: scope.automationId, triggerId, triggerRevision: revision.data, schedule },
                endsAt: Number.MAX_SAFE_INTEGER,
                computer: { permissionId: scope.armingGrantId, startsAt: intervalStartsAt, withdrawalPublicKey },
            });
            if (!permission || permission.enrollment.permission.computer?.renterSigningPublicKey !== renterSigningPublicKey) return null;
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
