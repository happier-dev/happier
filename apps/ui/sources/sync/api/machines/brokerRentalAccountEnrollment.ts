import { ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveManagedRestrictedMachineIdV1, ManagedBrokerRentalEnrollmentActionV1Schema,
    ManagedBrokerRentalEnrollmentCredentialV1Schema, sealBrokerComputerSignIn,
    type BrokerComputerRegistrationV1, type ManagedBrokerRentalEnrollmentActionV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { sealMachineInstallationKeySelfBindingV1, signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachineActionOutputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isManagedMachineCreationEnded } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { PrivateProvisionBrokerOperationCompletionAcceptedV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { hasActiveTerminalRecoveryKey, requireRestrictedTerminalPairingAccount, resolveTerminalProvisioningMaterial } from '@/auth/terminal/resolveProvisioningMaterial';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { readAccountResourceSealCurrentness } from '@/sync/api/account/readAccountResourceSealRecipient';
import { inspectOwnMachineRecipientForAccountV1 } from '@/sync/ops/account/readOwnApiTokenComputers';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccountCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

import { openInstalledUiBrokerRentalReceipt } from './brokerRentalAccountStart';
import { readMachineActionBootstrap } from './machineRowsApi';
import { createUiManagedAccountHomeRequest } from './managedMachineAccountHome';
import { createManagedMachineActionClient } from './managedMachineActions';

type RentalRead = ManagedMachineActionOutputV1<typeof MANAGED_GET_ACTION_ID_V1>;
type Enrollment = Readonly<{ kind: 'none' | 'pending' }> | Readonly<{ kind: 'ready'; machineId: string }>;

// A foreground press and its sync notification can reach the same Home issuance together.
// Join only live work proven to address the same sign-in and verified installation.
const pendingEnrollments = createScopedResolutionSingleFlight<Enrollment>();

/** Repeat the admitted operation using the current device's Account key and the original signed Start. */
export async function settleUiBrokerRentalEnrollment({ account, managedId, operationId, signal, read }: Readonly<{
    account: LazyActionAccountContext;
    managedId: string;
    operationId?: string;
    signal?: AbortSignal;
    read?: RentalRead;
}>): Promise<Enrollment> {
    const { serverIdentityId: homeId, credentials, accountId } = account;
    if (!homeId) return { kind: 'none' };
    const assertCurrent = () => { signal?.throwIfAborted(); account.assertCurrent(); };
    assertCurrent();
    const readRental = (signal?: AbortSignal) => createManagedMachineActionClient({ request: account.request }).execute(
        MANAGED_GET_ACTION_ID_V1, { homeId, managedId }, { signal });
    read ??= await readRental(signal);
    if (!('machine' in read)) return { kind: 'none' };
    const { machine } = read;
    if (!read.brokerRental && !machine.brokerRentalPending) return { kind: 'none' };
    if (machine.homeId !== homeId || machine.id !== managedId || machine.custodianAccountId !== accountId) {
        throw new ManagedMachineControllerError('resource_mismatch');
    }
    if (isManagedMachineCreationEnded(machine)) throw new ManagedMachineControllerError(machine.startRefusal ?? 'enrollment_retired');
    if (!read.brokerRental) return { kind: 'pending' };
    const { job, answer } = read.brokerRental;
    const requestId = job.press.request.operationId;
    if (machine.creationRequestId !== requestId || answer.managedId !== managedId
        || (operationId !== undefined && operationId !== requestId)) {
        throw new ManagedMachineControllerError('resource_mismatch');
    }
    const bound = bindUiBrokerAccountCustody(account, signal);
    const rentalReceiptPublicKey = bound?.pin.rentalReceiptPublicKey;
    if (!bound || !rentalReceiptPublicKey) throw new ManagedMachineControllerError('encryption_inconsistent');
    const authority = await bound.authority();
    const recoveryCredentials = authority.encryptionMode === 'e2ee' && hasActiveTerminalRecoveryKey(credentials) ? credentials : null;
    if (authority.encryptionMode === 'e2ee' && !recoveryCredentials) throw new ManagedMachineControllerError('encryption_inconsistent');
    const receipt = await openInstalledUiBrokerRentalReceipt(authority, {
        pin: { ...bound.pin, rentalReceiptPublicKey }, job, sealedAnswer: answer.sealedAnswer, managedId,
    });
    if (!receipt) throw new ManagedMachineControllerError('resource_mismatch');

    const { installationId, installationEd25519Pk, installationXWingPk } = receipt.installation;
    const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId });
    if (machine.enrolledMachineId && machine.enrolledMachineId !== machineId) throw new ManagedMachineControllerError('resource_mismatch');
    const result = await pendingEnrollments.run(managedId, async signal => {
        const assertCurrent = () => { signal.throwIfAborted(); account.assertAccountCurrent(); };
        const encrypted = recoveryCredentials ? await (async () => {
            const currentness = await readAccountResourceSealCurrentness({ request: account.request, accountId, homeId, signal, assertCurrent });
            const material = await resolveTerminalProvisioningMaterial(recoveryCredentials, currentness);
            if (material.type === 'tokenOnly') throw new ManagedMachineControllerError('account_mode_mismatch');
            return { currentness, material, credentials: recoveryCredentials };
        })() : null;
        try {
            const readRegisteredMachine = async (): Promise<Enrollment> => {
                if (encrypted) {
                    const observed = await inspectOwnMachineRecipientForAccountV1({
                        request: account.request, homeId, accountId, machineId, contentRoot: encrypted.material.contentRoot, signal,
                    });
                    assertCurrent();
                    if (observed.kind === 'absent') return { kind: 'pending' };
                    if (observed.kind !== 'verified') throw new ManagedMachineControllerError('resource_mismatch');
                    const { recipient } = observed;
                    if (recipient.installationId !== installationId || recipient.installationPublicKey !== installationEd25519Pk
                        || recipient.installationXWingPublicKey !== installationXWingPk) throw new ManagedMachineControllerError('resource_mismatch');
                } else {
                    const row = await readMachineActionBootstrap({ request: account.request, machineId, includeAccessClass: true, signal });
                    assertCurrent();
                    if (!row) return { kind: 'pending' };
                    const publicKey = encodeBase64(decodeBase64(installationEd25519Pk, 'base64url'), 'base64');
                    if (row.storageMode !== 'plain' || row.accessClass !== 'restricted' || row.access?.custodian.accountId !== accountId
                        || row.revokedAt != null || row.replacedByMachineId != null || row.installationId !== installationId
                        || row.installationPublicKey !== publicKey || row.installationXWingPublicKey !== installationXWingPk) {
                        throw new ManagedMachineControllerError('resource_mismatch');
                    }
                }
                return { kind: 'ready', machineId };
            };
            const post = createUiManagedAccountHomeRequest({ account, signal, brokerRental: true });
            const confirmEnrolled = async (current: RentalRead, startAlreadyCompleted: boolean, observed?: Enrollment): Promise<Enrollment> => {
                assertCurrent();
                if (!('machine' in current)) return { kind: 'none' };
                const { machine: latest } = current;
                if (isManagedMachineCreationEnded(latest)) {
                    throw new ManagedMachineControllerError(latest.startRefusal ?? 'enrollment_retired');
                }
                if (!latest.enrolledMachineId) return { kind: 'pending' };
                if (latest.enrolledMachineId !== machineId) throw new ManagedMachineControllerError('resource_mismatch');
                const registered = observed ?? await readRegisteredMachine();
                if (registered.kind === 'ready' && latest.brokerRentalPending && !startAlreadyCompleted) {
                    await post('enrollment-context', ManagedBrokerRentalEnrollmentActionV1Schema.parse({
                        homeId, managedId, requestId, expectedIntentRevision: latest.intentRevision,
                        brokerRentalEnrollment: { kind: 'resume-start' },
                    }), PrivateProvisionBrokerOperationCompletionAcceptedV1Schema);
                }
                return registered;
            };
            if (machine.enrolledMachineId) return await confirmEnrolled(read, false);
            const registered = await readRegisteredMachine();
            if (registered.kind === 'ready') return await confirmEnrolled(await readRental(signal), false, registered);
            const correlation = { homeId, managedId, requestId, expectedIntentRevision: machine.intentRevision };
            const issue = (brokerRentalEnrollment: Extract<ManagedBrokerRentalEnrollmentActionV1['brokerRentalEnrollment'],
                { kind: 'issue' | 'issue-machine-plain' }>) => {
                assertCurrent();
                return post('enrollment-context', ManagedBrokerRentalEnrollmentActionV1Schema.parse({
                    ...correlation, brokerRentalEnrollment,
                }), ManagedBrokerRentalEnrollmentCredentialV1Schema);
            };
            const { recipient, expiresAt } = await (async (): Promise<{ recipient: BrokerComputerRegistrationV1; expiresAt: number }> => {
                if (!encrypted) {
                    const issued = await issue({ kind: 'issue-machine-plain', installation: receipt.installation });
                    return { expiresAt: issued.expiresAt, recipient: {
                        kind: 'hosted-plain', managedId, machineId, installationId, installationEd25519Pk, token: issued.token,
                    } };
                }
                const { currentness, material, credentials } = encrypted;
                const binding = await requireRestrictedTerminalPairingAccount({ credentials, homeId, currentness, contentRoot: material.contentRoot });
                const recoverySecret = decodeBase64(credentials.secret, 'base64url');
                const installationBinding = await (async () => {
                    try {
                        return await signMachineInstallationBindingV1({
                            payload: { v: 1, homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk },
                            recoverySecret, accountMlDsa65Pk: binding.mlDsa65Pk, randomBytes: getRandomBytes,
                        });
                    } finally { recoverySecret.fill(0); }
                })();
                if (!installationBinding) throw new ManagedMachineControllerError('resource_mismatch');
                const installationKeySelfBindingV1 = sealMachineInstallationKeySelfBindingV1({
                    contentRoot: material.contentRoot, randomBytes: getRandomBytes, restricted: true,
                    target: { homeId, accountId, machineId, installationId,
                        installationPublicKey: decodeBase64(installationEd25519Pk, 'base64url'),
                        installationXWingPublicKey: decodeBase64(installationXWingPk, 'base64url') },
                });
                const issued = await issue({ kind: 'issue', installationBinding, installationKeySelfBindingV1 });
                return { expiresAt: issued.expiresAt, recipient: {
                    kind: 'account-machine', managedId, installationId, token: issued.token, installationBinding,
                    accountMlDsa65Pk: binding.mlDsa65Pk, accountXWingPk: binding.xWingDraft11Pk,
                } };
            })();
            const registration = await sealBrokerComputerSignIn({ receipt, expiresAt, randomBytes: getRandomBytes, registration: recipient });
            if (!registration) throw new ManagedMachineControllerError('resource_mismatch');
            assertCurrent();
            await post('enrollment-context', ManagedBrokerRentalEnrollmentActionV1Schema.parse({
                ...correlation, brokerRentalEnrollment: { kind: 'complete', registration },
            }), PrivateProvisionBrokerOperationCompletionAcceptedV1Schema);
            return await confirmEnrolled(await readRental(signal), true);
        } finally {
            encrypted?.material.contentRoot.fill(0);
            if (encrypted?.material.type === 'dataKey') encrypted.material.key.fill(0);
        }
    }, { scope: [account.serverId, account.endpointUrl, homeId, accountId, resolveAuthCredentialsScopeKey(credentials),
        requestId, installationId, installationEd25519Pk, installationXWingPk], signal });
    assertCurrent();
    return result;
}

/** The current Home row (or the associated Machine record) wakes the foreground press. */
export async function waitForUiBrokerRentalEnrollment(input: Readonly<{
    account: LazyActionAccountContext;
    managedId: string;
    operationId: string;
    signal: AbortSignal;
}>): Promise<string> {
    const { account, managedId, signal } = input;
    let wake = () => {};
    const unsubscribe = subscribeHomeAccountChange(event => {
        if (event.managedMachineChangedIds?.includes(managedId)
            || event.managedMachineInventoryAffect !== false && !event.managedMachineChangedIds
            || event.machineResourcesAffect === true) wake();
    }, { serverIds: [account.serverId] });
    const onAbort = () => wake();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
        while (true) {
            signal.throwIfAborted();
            account.assertCurrent();
            const next = new Promise<void>(resolve => { wake = resolve; });
            const result = await settleUiBrokerRentalEnrollment(input);
            if (result.kind === 'ready') return result.machineId;
            if (result.kind === 'none') throw new ManagedMachineControllerError('resource_mismatch');
            signal.throwIfAborted();
            await next;
        }
    } finally {
        signal.removeEventListener('abort', onAbort);
        unsubscribe();
    }
}
