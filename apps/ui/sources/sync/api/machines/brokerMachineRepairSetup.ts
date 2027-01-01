import {
    BrokerPermissionEnrollmentSuccessV1Schema, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import {
    MACHINE_MAINTENANCE_GET_ACTION_ID_V1, MachineMaintenanceGetResultV1Schema,
    type MachineRepairPermissionPinV1, type MaintenanceWindowV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { computeSshHostKeyFingerprint } from '@happier-dev/protocol/ssh/hostTrust';
import { prepareInstalledBrokerPermission, withdrawInstalledBrokerComputerPermission } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import { plainBrokerSignerOnAnotherDevice, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import { connectedAccountBrokerFailure } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1, HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1,
    BrokerMachineRepairRestartSuccessV1Schema, brokerMachineRepairRestartSigningInputV1,
    type BrokerMachineRepairTargetV1,
} from '@happier-dev/protocol/broker/brokerMachineRepairV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { withInstalledBrokerJobSigningSeed } from '@/sync/ops/actions/actionAccountAutomationArming';
import { bindUiBrokerAccount } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import {
    BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1, BrokerMachineRepairSetupAnswerV1Schema, BrokerMachineRepairSetupReplyV1Schema,
    brokerMachineRepairOperandContextV1, brokerMachineRepairSetupSigningInputV1, type BrokerMachineRepairScopeV1, type BrokerMachineRepairSetupV1,
} from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { sealBrokerOperandV1 } from '@happier-dev/protocol/broker/brokerOperandV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

/** What a person runs on the server. sudo doesn't search ~/.local/bin, where Happier's installer puts the command. */
export const repairAccessCommand = (args: string) => `sudo "$(command -v happier)" machine repair-access ${args}`;

export async function prepareBrokerMachineRepairSetup(input: Readonly<{
    scope: BrokerMachineRepairScopeV1;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    operationId: string;
    brokerId: string;
    signingPublicKey: string;
    sign: (bytes: Uint8Array) => Promise<string>;
    issuedAt: number;
    expiresAt: number;
    randomBytes: (length: number) => Uint8Array;
    post: (request: BrokerMachineRepairSetupV1) => Promise<unknown>;
}>) {
    const { scope, wrappingKey, operationId, randomBytes } = input;
    const refusal = { ok: false as const, error: 'setup_proof_invalid' as const };
    const request = { ...scope, operationId, brokerId: input.brokerId, signingPublicKey: input.signingPublicKey,
        issuedAt: input.issuedAt, expiresAt: input.expiresAt };
    const answerKey = randomBytes(32);
    try {
        const sealedOperand = await sealBrokerOperandV1({
            wrappingKey, value: { answerKey: encodeBase64(answerKey, 'base64url') }, randomBytes,
            context: keyId => brokerMachineRepairOperandContextV1(request, keyId),
        });
        if (!sealedOperand) return refusal;
        const signed = { ...request, sealedOperand };
        const signature = await input.sign(brokerMachineRepairSetupSigningInputV1(signed));
        const reply = BrokerMachineRepairSetupReplyV1Schema.safeParse(await input.post({ ...signed, signature }));
        if (!reply.success) return refusal;
        const checked = openBrokerAnswerV1(answerKey, operationId, BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1,
            reply.data.sealedAnswer, BrokerMachineRepairSetupAnswerV1Schema);
        if (!checked || checked.homeId !== scope.homeId || checked.accountId !== scope.accountId
            || checked.machineId !== scope.machineId || checked.publicKey !== reply.data.publicKey) return refusal;
        return { ok: true as const, publicKey: checked.publicKey, command: repairAccessCommand(`install '${checked.publicKey}'`) };
    } finally {
        answerKey.fill(0);
    }
}

async function bindRepairAccount(scope: ServerAccountScope, signal: AbortSignal) {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    const binding = bindUiBrokerAccount(account, signal);
    if (binding.kind === 'bound') return binding.broker;
    account.dispose();
    return null;
}

export async function beginBrokerMachineRepairSetup(scope: ServerAccountScope, machineId: string, signal: AbortSignal) {
    const binding = await bindRepairAccount(scope, signal);
    if (!binding) return null;
    const authority = await binding.authority();
    const { wrappingKey, brokerId, proofLifetimeMs } = binding.pin;
    return withInstalledBrokerJobSigningSeed(authority, true, async (homeId, seed) => {
        const issuedAt = Date.now();
        return prepareBrokerMachineRepairSetup({
            scope: { homeId, accountId: authority.accountId, machineId },
            wrappingKey, brokerId, operationId: randomUUID(), issuedAt, expiresAt: issuedAt + proofLifetimeMs,
            signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'),
            sign: async bytes => encodeBase64(await signAccountMlDsa65(bytes, seed, getRandomBytes), 'base64url'),
            randomBytes: getRandomBytes,
            post: request => binding.post(HOME_BROKER_MACHINE_REPAIR_SETUP_PATH_V1, request),
        });
    });
}

export async function restartBrokerMachine(scope: ServerAccountScope,
    input: { machineId: string; installationId: string; target: BrokerMachineRepairTargetV1 }, signal: AbortSignal) {
    const binding = await bindRepairAccount(scope, signal);
    if (!binding) return null;
    const authority = await binding.authority();
    const { brokerId, proofLifetimeMs } = binding.pin;
    return withInstalledBrokerJobSigningSeed(authority, false, async (homeId, seed) => {
        const issuedAt = Date.now();
        const press = { ...input, brokerId, homeId, accountId: authority.accountId, operationId: randomUUID(),
            issuedAt, expiresAt: issuedAt + proofLifetimeMs };
        const signature = encodeBase64(await signAccountMlDsa65(brokerMachineRepairRestartSigningInputV1(press), seed, getRandomBytes), 'base64url');
        return BrokerMachineRepairRestartSuccessV1Schema.parse(await binding.post(HOME_BROKER_MACHINE_REPAIR_RESTART_PATH_V1, { ...press, signature })).result;
    });
}

export async function readBrokerMachineRepairPermission(scope: ServerAccountScope, machineId: string, signal?: AbortSignal) {
    const execute = scopedHomeActionExecutor(scope);
    const answer = await execute(MACHINE_MAINTENANCE_GET_ACTION_ID_V1, { machineId, includeServiceRestart: true },
        { authority: 'present_user', surface: 'ui', signal });
    if (!answer.ok) return connectedAccountBrokerFailure(answer.errorCode ?? answer.error);
    return MachineMaintenanceGetResultV1Schema.parse(answer.result).policy.repairPermission;
}

export async function withdrawBrokerMachineRepairPermission(
    scope: ServerAccountScope, pin: MachineRepairPermissionPinV1, signal: AbortSignal,
) {
    const binding = await bindRepairAccount(scope, signal);
    if (!binding) return connectedAccountBrokerFailure('broker_operation_unavailable');
    try {
        if (pin.brokerId !== binding.pin.brokerId) return connectedAccountBrokerFailure('broker_operation_unavailable');
        const signer = await binding.authority();
        const withdrawn = await withdrawInstalledBrokerComputerPermission(signer, pin,
            request => binding.post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, request));
        if (withdrawn === null) return unavailableRepairSigner(signer);
        if (!withdrawn) return connectedAccountBrokerFailure('broker_operation_unavailable');
    } finally {
        binding.account.dispose();
    }
}

function unavailableRepairSigner(signer: InstalledBrokerJobAuthority) {
    return signer.encryptionMode === 'plain' ? plainBrokerSignerOnAnotherDevice(signer) : connectedAccountBrokerFailure('broker_signer_unavailable');
}

export async function enrollBrokerMachineRepairPermission(
    scope: ServerAccountScope,
    input: { machineId: string; installationId: string; target: Omit<BrokerMachineRepairTargetV1, 'fingerprint'>;
        window: MaintenanceWindowV1 | null; previous?: MachineRepairPermissionPinV1 },
    signal: AbortSignal,
): Promise<MachineRepairPermissionPinV1> {
    const binding = await bindRepairAccount(scope, signal);
    if (!binding) return connectedAccountBrokerFailure('broker_operation_unavailable');
    try {
        const fingerprint = computeSshHostKeyFingerprint(input.target.hostKey.split(' ')[1] ?? '');
        if (!fingerprint) return connectedAccountBrokerFailure('target_mismatch');
        const signer = await binding.authority();
        const { brokerId, wrappingKey } = binding.pin;
        const { previous, machineId, installationId, target, window } = input;
        const prepared = await prepareInstalledBrokerPermission(signer, {
            brokerId, wrappingKey, entries: [],
            subject: { kind: 'repair', actionId: BROKER_MACHINE_REPAIR_AUTOMATIC_ACTION_ID_V1,
                machineId, installationId, target: { ...target, fingerprint }, window },
            ...(previous ? { replaces: { permissionId: previous.permissionId, permissionDigest: previous.permissionDigest } } : {}),
        });
        if (!prepared) return unavailableRepairSigner(signer);
        const { enrollment, ref, receiptPublicKey } = prepared;
        const answer = BrokerPermissionEnrollmentSuccessV1Schema.parse(await binding.post(HOME_BROKER_PERMISSIONS_PATH_V1, enrollment));
        if (answer.permissionId !== ref.permissionId || answer.permissionDigest !== ref.permissionDigest) {
            return connectedAccountBrokerFailure('broker_operation_unavailable');
        }
        return { ...ref, brokerId, receiptPublicKey };
    } finally {
        binding.account.dispose();
    }
}
