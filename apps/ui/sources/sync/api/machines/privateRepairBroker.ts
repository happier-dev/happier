import { Platform } from 'react-native';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1, MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { AdmittedActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import {
    MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_HOME_REBOOT_HTTP_PATH_V1,
    MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1,
    MachineRepairBrokerPublicEnrollmentResultV1Schema,
    MachineRepairBrokerRebootResultV1Schema,
    MachineRepairBrokerWithdrawalResultV1Schema,
    type MachineRepairBrokerWithdrawalResultV1,
    type MachineRepairBrokerPublicEnrollmentV1,
    type MachineRepairBrokerRebootResultV1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';

import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { requestHomeDomain, type HomeDomainFailure, type HomeDomainRequestAuthority } from '@/sync/api/home/homeServerActionTransport';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { preparePrivateRepairBrokerReboot, preparePrivateRepairBrokerWithdrawal } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export function readMachineRepairBrokerEnrollment(scope: ServerAccountScope, machineId: string, signal?: AbortSignal,
    requestAuthority?: HomeDomainRequestAuthority) {
    return requestHomeDomain({ scope, path: MACHINE_REPAIR_BROKER_HOME_ENROLLMENT_HTTP_PATH_V1.replace(':id', encodeURIComponent(machineId)),
        method: 'GET', effect: 'read', input: undefined, schema: MachineRepairBrokerPublicEnrollmentResultV1Schema,
        errorSchema: ActionExecuteFailureSchema.shape.errorCode, signal, requestAuthority });
}

const signerUnavailable = { kind: 'unauthorized', retryable: false, code: 'broker_signer_unavailable' } as const;

type RepairActionId = typeof MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1 | typeof MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1;
type RepairAction = { [Id in RepairActionId]: Readonly<{ actionId: Id; input: AdmittedActionInputById[Id] }> }[RepairActionId];

export function bindMachineRepairBrokerAction(account: LazyActionAccountContext) {
    return async (request: RepairAction, signal?: AbortSignal) => {
        const { actionId, input } = request;
        const failure = (cause: HomeDomainFailure<string>) =>
            homeDomainActionFailureFromDomainFailure(actionId, cause);
        const scope = account.accountLifetime.scope;
        const status = await readMachineRepairBrokerEnrollment(scope, input.machineId, signal, account);
        if (!status.ok) return failure(status.failure);
        const reboot = actionId === MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1;
        if (reboot && status.value.kind !== 'active') return failure(signerUnavailable);
        if (status.value.kind === 'not_enrolled') return status.value;
        if (request.actionId === MACHINE_REPAIR_BROKER_WITHDRAW_ACTION_ID_V1) {
            if (request.input.retryCleanup && status.value.kind !== 'withdrawn') {
                return failure({ kind: 'conflict', retryable: false, code: 'repair_cleanup_not_pending' });
            }
            if (status.value.kind === 'withdrawn' && (!request.input.retryCleanup || status.value.remoteCleanup.kind === 'removed')) {
                return { kind: 'withdrawn' as const, remoteCleanup: status.value.remoteCleanup };
            }
        }
        const homeId = account.serverIdentityId;
        if (Platform.OS === 'web' || account.credentialAuthorityKind !== 'account' || !homeId) return failure(signerUnavailable);

        try {
            const { signedXWingRecipient } = await readAccountResourceSealRecipient({
                request: account.request, accountId: account.accountId, homeId, signal, assertCurrent: account.assertCurrent,
                readLocalXWingPublicKey: async () => (await account.resolveAccountEncryption(signal)).encryption?.readOwnAccountXWingPublicKey(),
            });
            const authority = { homeId, accountId: account.accountId, credentials: account.credentials,
                isCurrent: () => account.accountLifetime.isCurrent() && !signal?.aborted };
            const key = signedXWingRecipient.binding.mlDsa65Pk;
            const signed = request.actionId === MACHINE_REPAIR_BROKER_REBOOT_ACTION_ID_V1
                ? await preparePrivateRepairBrokerReboot(authority, status.value.enrollment, key, request.input)
                : await preparePrivateRepairBrokerWithdrawal(authority, status.value.enrollment, key, input.machineId);
            if (!signed) return failure(signerUnavailable);
            account.assertCurrent();
            const path = reboot ? MACHINE_REPAIR_BROKER_HOME_REBOOT_HTTP_PATH_V1 : MACHINE_REPAIR_BROKER_HOME_WITHDRAWAL_HTTP_PATH_V1;
            const response = await requestHomeDomain<MachineRepairBrokerRebootResultV1 | MachineRepairBrokerWithdrawalResultV1, string>({
                scope, requestAuthority: account, signal, path: path.replace(':id', encodeURIComponent(input.machineId)),
                method: 'POST', effect: 'write', input: signed,
                schema: reboot ? MachineRepairBrokerRebootResultV1Schema : MachineRepairBrokerWithdrawalResultV1Schema,
                errorSchema: ActionExecuteFailureSchema.shape.errorCode,
            });
            return response.ok ? response.value : failure(response.failure);
        } catch (error) {
            if (error instanceof AccountRecipientKeyUnavailableError) {
                return failure({ kind: 'invalid', retryable: false, code: error.code });
            }
            throw error;
        }
    };
}
