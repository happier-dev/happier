import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema, createBrokerPressSigningInputV1,
    verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1, BrokerRentalManualCompletionV1Schema } from '@happier-dev/protocol/broker/brokerRentalManualCompletionV1';
import { BrokerRentalRetentionV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { ManagedBrokerRentalAnswerV1Schema, type BrokerRentalManagedReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedBrokerRentalEnrollmentActionV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { PrivateProvisionBrokerOperationCompletionAcceptedV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { routeHomeBrokerRentalHold } from '@/app/deployments/privateBroker/admitHomeBrokerRental';
import { recordHomeBrokerRentalLease } from '@/app/deployments/privateBroker/homeBrokerRentalLifecycle';
import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { normalizeHttpUrl, resolveConfiguredCanonicalServerUrl, resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { requireManagedEnrollmentRowInTx } from './managedMutations';
import { cancelManagedCreationInTx } from './managedRead';
import { NEVER_REPORTED_MACHINE } from './managedMachineProjection';
import { acquireManagedMachinePublicationAccountsInTx, inManagedMachinePublicationTx, invalidateManagedMachineInTx,
    ManagedMachineError, readManagedAdmissionState, readManagedBrokerRental,
    readManagedEnrollmentAccountId, readManagedJsonEqualityOperand, readManagedMachineInTx, sameManagedInput } from './managedRows';
import { issueRestrictedBrokerRentalEnrollmentInTx } from './restrictedControllerEnrollment';

type RentalJob = BrokerRentalManagedReadV1['job'];

export class ManagedBrokerRentalRefusal extends Error {
    constructor(readonly status: number, readonly code: string, readonly details?: unknown) { super(code); }
}

function throwRentalRefusal(response: { status: number; body: unknown }): never {
    const failure = ActionExecuteFailureSchema.safeParse(response.body).data;
    throw new ManagedBrokerRentalRefusal(failure && response.status >= 400 ? response.status : 409,
        failure?.errorCode ?? 'broker_operation_outcome_uncertain', failure?.details);
}

export async function requireManagedBrokerRentalPress(input: Readonly<{
    job: RentalJob; homeId: string; accountId: string; requestId: string; funding: RentalJob['input']['funding'] | undefined;
    resolveHomeConnectionDescriptor?(): Promise<HomeConnectionDescriptorV1 | undefined>;
}>) {
    const { job, homeId, accountId, requestId, funding } = input;
    const { request, signature } = job.press;
    const retention = BrokerRentalRetentionV1Schema.safeParse(job.input.retention).data;
    if (request.actionId !== MANAGED_ACQUIRE_ACTION_ID_V1 || request.operationId !== requestId
        || request.homeId !== homeId || job.input.home.homeServerIdentityId !== homeId
        || request.requester.accountId !== accountId || request.requester.sessionId !== null || !retention
        || !sameManagedInput(job.input.funding, funding)
        || request.inputDigest !== computeActionInputApprovalDigestV1(request.actionId, job.input)
        || !sameManagedInput(request.entries, job.input.entries.map(({ entryDigest }) => ({ entryDigest }))
            .sort((left, right) => left.entryDigest < right.entryDigest ? -1 : 1))) {
        throw new ManagedMachineError('permission_denied');
    }
    const { renterSigningPublicKey, renterEncryptionPublicKey } = job.input;
    const matchesRenterMode = renterEncryptionPublicKey === undefined
        ? await inReadSnapshot(async tx => Boolean(await tx.account.findFirst({
            where: { id: accountId, status: 'active', encryptionMode: 'plain' },
            select: { id: true },
        })), { singleStatementRead: true })
        : await inReadSnapshot(async tx => {
            const account = await readCurrentAccountPqBindingInTx(tx, accountId);
            return account?.binding.mlDsa65Pk === renterSigningPublicKey
                && account.binding.xWingDraft11Pk === renterEncryptionPublicKey;
        });
    // For Plain Accounts the Broker verifies this signer against the signed entry or member permission.
    if (!matchesRenterMode
        || !await verifyBrokerOwnerSignatureV1(renterSigningPublicKey, signature, createBrokerPressSigningInputV1(request))) {
        throw new ManagedMachineError('permission_denied');
    }
    const descriptor = await input.resolveHomeConnectionDescriptor?.();
    const trustedUrl = descriptor ? resolveDescriptorApplicationOrigin(descriptor, 'remote')
        : resolveConfiguredPublicServerUrl(process.env) ?? resolveConfiguredCanonicalServerUrl(process.env);
    const pressedUrl = resolveDescriptorApplicationOrigin(job.input.home, 'remote');
    if (!trustedUrl || !pressedUrl || normalizeHttpUrl(trustedUrl) !== normalizeHttpUrl(pressedUrl)) {
        throw new ManagedMachineError('permission_denied');
    }
    if (!readPrivateDeploymentBrokerOrigin()) throw new ManagedMachineError('broker_operation_unavailable');
}

export async function submitManagedBrokerRental(input: Readonly<{
    job: RentalJob; homeId: string; accountId: string; requestId: string; signal: AbortSignal;
    admitInTx(tx: Tx, managedId: string): Promise<void>;
}>) {
    const { job, homeId, accountId, requestId, signal } = input;
    const { entries, funding } = job.input;
    const retention = BrokerRentalRetentionV1Schema.parse(job.input.retention);
    const routed = await routeHomeBrokerRentalHold({ homeId, accountId, operationId: requestId, entries, funding, retention }, signal, {
        admitInTx: input.admitInTx,
        submit: rentalRouting => submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1,
            { ...job, rentalRouting }, BrokerJobSuccessV1Schema, signal),
        onDefiniteAbsenceInTx: async (tx, managedId, { tryNext }) => {
            await acquireManagedMachinePublicationAccountsInTx(tx, { homeId, managedId }, { intent: 'serializing' });
            const row = await readManagedMachineInTx(tx, { homeId, managedId });
            if (row.archivedAt) return;
            if (!tryNext) {
                await cancelManagedCreationInTx(tx, row, accountId, row.intentRevision, { admittedCreationRecovery: true, onlyIfUnsubmitted: true });
                return;
            }
            const updated = await tx.managedMachine.updateMany({
                where: { id: managedId, homeId, admittedActionRequestId: requestId, allocation: 'unsubmitted', archivedAt: null },
                data: { allocation: 'confirmed-absent', creationState: 'canceled', archivedAt: new Date(), admittedActionRequestId: managedId },
            });
            if (updated.count !== 1) throw new ManagedMachineError('request_conflict');
            await invalidateManagedMachineInTx(tx, row);
        },
    });
    const parsed = BrokerJobSuccessV1Schema.safeParse(routed.response.body).data;
    const answer = parsed && ManagedBrokerRentalAnswerV1Schema.safeParse(parsed.result).data;
    const hold = 'hold' in routed ? routed.hold : undefined;
    const confirmed = routed.response.status === 200 && hold && answer?.managedId === hold.managedMachineId
        && answer.endsAt === (retention.kind === 'run' ? retention.endsAt : null);
    if (hold) {
        await recordHomeBrokerRentalLease(homeId, hold, Boolean(confirmed))
            .catch(() => warn({ module: 'home-broker-rental' }, 'Could not reconcile the Home rental hold'));
        emitHostedPresetWake({ kind: 'lifecycle' });
    }
    if (!confirmed || !answer) throwRentalRefusal(routed.response);
    await inManagedMachinePublicationTx({ homeId, managedId: answer.managedId }, async tx => {
        const row = await tx.managedMachine.findUnique({ where: { homeId_admittedActionRequestId: {
            homeId, admittedActionRequestId: requestId,
        } } });
        if (!row || row.id !== answer.managedId || row.custodianAccountId !== accountId) throw new ManagedMachineError('request_conflict');
        const admitted = readManagedAdmissionState(row.admittedInput);
        if (admitted.brokerRentalAnswer) {
            if (!sameManagedInput(admitted.brokerRentalAnswer, answer)) throw new ManagedMachineError('request_conflict');
            return;
        }
        const updated = await tx.managedMachine.updateMany({
            where: { id: row.id, intentRevision: row.intentRevision, desired: 'start', allocation: 'unsubmitted',
                creationState: 'active', archivedAt: null, admittedInput: { equals: readManagedJsonEqualityOperand(row.admittedInput) } },
            data: { allocation: 'bound', admittedInput: { ...admitted, brokerRentalAnswer: answer } },
        });
        if (updated.count !== 1) throw new ManagedMachineError('request_conflict');
        await invalidateManagedMachineInTx(tx, row);
    }, { intent: 'serializing', transactionClass: 'managed-machine-broker-rental-answer' });
}

export async function enrollManagedBrokerRental(input: Readonly<{
    accountId: string; body: ManagedBrokerRentalEnrollmentActionV1; signal: AbortSignal;
    resolveEnrollmentExpiry(): Promise<number>;
}>) {
    const { accountId, body: { brokerRentalEnrollment: action, ...correlation }, signal } = input;
    async function readPending(tx: Tx) {
        const retained = await readManagedMachineInTx(tx, correlation);
        if (retained.custodianAccountId !== accountId || readManagedEnrollmentAccountId(retained) !== accountId) {
            throw new ManagedMachineError('managed_not_found');
        }
        const admitted = readManagedAdmissionState(retained.admittedInput);
        const job = readManagedBrokerRental(admitted);
        if (!job || !admitted.brokerRentalAnswer || retained.admittedActionRequestId !== correlation.requestId
            || retained.desired !== 'start') throw new ManagedMachineError('enrollment_retired');
        const row = await requireManagedEnrollmentRowInTx(tx, retained, correlation, accountId);
        return { row, job, answer: admitted.brokerRentalAnswer, enrollment: admitted.brokerRentalEnrollment };
    }

    async function readEnrollmentContext(tx: Tx, job: RentalJob) {
        const { renterEncryptionPublicKey, renterSigningPublicKey } = job.input;
        if (!renterEncryptionPublicKey) {
            const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
            if (account?.encryptionMode !== 'plain') throw new ManagedMachineError('permission_denied');
            return { kind: 'machine-plain' as const };
        }
        const account = await readCurrentAccountPqBindingInTx(tx, accountId);
        if (!account || account.binding.xWingDraft11Pk !== renterEncryptionPublicKey
            || account.binding.mlDsa65Pk !== renterSigningPublicKey) throw new ManagedMachineError('permission_denied');
        return { kind: 'machine' as const, accountBinding: account.proof };
    }

    if (action.kind === 'prepare') {
        return inReadSnapshot(async tx => {
            const { row, job } = await readPending(tx);
            if (row.enrolledMachineId) throw new ManagedMachineError('enrollment_retired');
            return readEnrollmentContext(tx, job);
        }, { transactionClass: 'managed-machine-broker-rental-context' });
    }
    if (action.kind === 'issue' || action.kind === 'issue-machine-plain') {
        const deadline = await input.resolveEnrollmentExpiry();
        return inTx(async tx => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'serializing');
            const { row, job, answer } = await readPending(tx);
            if (row.enrolledMachineId) throw new ManagedMachineError('enrollment_retired');
            const context = await readEnrollmentContext(tx, job);
            const expiresAt = Math.min(deadline, answer.endsAt ?? deadline);
            if (expiresAt <= Date.now()) throw new ManagedMachineError('enrollment_retired');
            if (action.kind === 'issue-machine-plain' && context.kind === 'machine-plain') {
                return issueRestrictedBrokerRentalEnrollmentInTx(tx, { row, expiresAt, ...action });
            }
            if (action.kind === 'issue' && context.kind === 'machine') {
                return issueRestrictedBrokerRentalEnrollmentInTx(tx, { row, expiresAt, ...action, accountBinding: context.accountBinding });
            }
            throw new ManagedMachineError('permission_denied');
        }, { transactionClass: 'managed-machine-broker-rental-enrollment' });
    }

    const registration = action.kind === 'complete' ? action.registration : undefined;
    const completion = await inReadSnapshot(async tx => {
        const { row, job, enrollment } = await readPending(tx);
        if (!enrollment) throw new ManagedMachineError('resource_mismatch');
        const installation = 'installation' in enrollment ? enrollment.installation : enrollment.installationBinding;
        if (!installation) throw new ManagedMachineError('resource_mismatch');
        const { expiresAt } = enrollment;
        if (registration && (registration.homeId !== row.homeId || registration.managedId !== row.id
            || registration.operationId !== row.admittedActionRequestId || registration.expiresAt !== expiresAt
            || registration.machineId !== installation.machineId || registration.installationId !== installation.installationId
            || registration.installationEd25519Pk !== installation.installationEd25519Pk
            || registration.installationXWingPk !== installation.installationXWingPk)) throw new ManagedMachineError('resource_mismatch');
        if (row.enrolledMachineId && row.enrolledMachineId !== installation.machineId) throw new ManagedMachineError('enrollment_retired');
        const target = {
            v: 1, brokerId: job.press.request.brokerId, homeId: row.homeId, operationId: row.admittedActionRequestId,
            managedId: row.id, intentRevision: row.intentRevision,
        };
        if (row.enrolledMachineId) {
            const machine = await tx.machine.findUnique({
                where: { id: row.enrolledMachineId, ...NEVER_REPORTED_MACHINE }, select: { id: true },
            });
            if (!machine) return null;
            const { machineId, installationId, installationEd25519Pk, installationXWingPk } = installation;
            return BrokerRentalManualCompletionV1Schema.parse({
                ...target, resumeStart: { machineId, installationId, installationEd25519Pk, installationXWingPk },
            });
        }
        if (!registration || expiresAt <= Date.now()) throw new ManagedMachineError('enrollment_retired');
        return BrokerRentalManualCompletionV1Schema.parse({ ...target, registration });
    }, { transactionClass: 'managed-machine-broker-rental-completion' });
    if (!completion) return { state: 'completed' as const };
    const response = await submitPrivateBrokerRequestWithStatus(BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1, completion,
        PrivateProvisionBrokerOperationCompletionAcceptedV1Schema, signal);
    const accepted = PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.safeParse(response.body).data;
    if (response.status !== 200 || !accepted) throwRentalRefusal(response);
    return accepted;
}
