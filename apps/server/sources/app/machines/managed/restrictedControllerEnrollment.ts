import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import type { AccountArmedWorkflowGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { verifyHostedRestrictedRunGrantOriginV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1, type ManagedRestrictedEnrollmentActionV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { readCurrentArmedWorkflowGrantForRunInTx } from '@/app/automations/automationArmingGrant';
import { readAutomationRunPresetPlacement } from '@/app/automations/automationRunPresetPlacement';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import type { Tx } from '@/storage/inTx';
import { ManagedMachineError, readManagedEnrollmentAccountId, type StoredManagedMachine } from './managedRows';

type Issue = Extract<z.infer<typeof ManagedRestrictedEnrollmentActionV1Schema>['restrictedEnrollment'], { kind: 'issue' }>;
type InstallationBinding = Issue['installationBinding'];

/** This private lookup follows the already authenticated and validated controller enrollment origin. */
export async function readRestrictedControllerEnrollmentInTx(tx: Tx, row: StoredManagedMachine, requestId: string,
    controller: Readonly<{ machineId: string; installationId: string }>) {
    if (row.admittedActionRequestId !== requestId || readManagedEnrollmentAccountId(row) !== row.custodianAccountId
        || (row.controllerMachineId !== null && (row.controllerMachineId !== controller.machineId
            || row.controllerInstallationId !== controller.installationId))) {
        throw new ManagedMachineError('permission_denied');
    }
    const accountId = row.custodianAccountId;
    const account = await tx.account.findUniqueOrThrow({ where: { id: accountId }, select: { cloudMachineDefaultAccess: true } });
    if (account.cloudMachineDefaultAccess === 'full') return { kind: 'full' as const };
    if (!pqcWriterActivationEnabled) throw new ManagedMachineError('admission_unavailable');
    const fullController = await tx.machine.findFirst({ where: {
        id: controller.machineId, installationId: controller.installationId, accountId, accessClass: 'full',
        revokedAt: null, replacedByMachineId: null,
    }, select: { id: true } });
    if (!fullController) throw new ManagedMachineError('no_trusted_machine_online');
    const run = await tx.automationRun.findFirst({ where: { id: requestId, accountId },
        select: { automationId: true, admittedPresetPlacement: true, state: true, attempt: true } });
    const accountBinding = await readCurrentAccountPqBindingInTx(tx, accountId);
    if (!run) {
        if (!accountBinding) throw new ManagedMachineError('no_trusted_machine_online');
        return { kind: 'machine' as const, accountBinding: accountBinding.proof };
    }
    const placement = readAutomationRunPresetPlacement(run);
    if (run.state !== 'queued' || run.attempt !== 0 || !run.automationId || !placement
        || !row.presetId || !row.controllerMachineId || !row.controllerInstallationId
        || placement.homeId !== row.homeId || placement.presetId !== row.presetId
        || placement.controllerMachineId !== row.controllerMachineId || placement.controllerInstallationId !== row.controllerInstallationId) {
        throw new ManagedMachineError('permission_denied');
    }
    const current = await readCurrentArmedWorkflowGrantForRunInTx(tx, {
        homeId: row.homeId, accountId, presetId: row.presetId, automationId: run.automationId, runId: requestId, automationRunId: requestId,
        templateVersion: placement.templateVersion, controllerMachineId: row.controllerMachineId, controllerInstallationId: row.controllerInstallationId,
    });
    if (current.status !== 'available' || !accountBinding) throw new ManagedMachineError('automation_rearm_required');
    return { kind: 'restricted' as const, grant: current.grant,
        accountBinding: accountBinding.proof, frozenInputs: current.frozenInputs };
}

export async function issueRestrictedControllerMachineEnrollmentInTx(tx: Tx, input: Readonly<{
    homeId: string; accountId: string; managedId: string; requestId: string;
    accountBinding: AccountPqCurrentBindingProof; installationBinding: InstallationBinding;
}>) {
    const { homeId, accountId, managedId, requestId, accountBinding, installationBinding } = input;
    const { installationId, installationEd25519Pk, installationXWingPk } = installationBinding;
    const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId });
    const expected = { v: 1 as const, homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk };
    if (!await verifyMachineInstallationBindingV1({ binding: installationBinding, expected, accountMlDsa65Pk: accountBinding.binding.mlDsa65Pk })) {
        throw new ManagedMachineError('permission_denied');
    }
    return await mintRestrictedControllerEnrollmentInTx(tx, { homeId, accountId, managedId, requestId, installationBinding, armingGrantId: null });
}

/** Mint an exact installation bearer only for a currently armed, Account-signed delivery. */
export async function issueRestrictedControllerEnrollmentInTx(tx: Tx, input: Readonly<{
    grant: AccountArmedWorkflowGrantV1;
    accountBinding: AccountPqCurrentBindingProof;
    managedId: string;
    runId: string;
    registration: Omit<Issue, 'kind'>;
}>) {
    const { grant, accountBinding, runId, managedId, registration } = input;
    const { installationBinding, restrictedRunGrant } = registration;
    const { installationId, installationEd25519Pk, installationXWingPk, machineId } = installationBinding;
    const { homeId, accountId, automationId, templateVersion, armingGrantId } = grant;
    const expected = { v: 1 as const, homeId, accountId, machineId, installationId, installationEd25519Pk, installationXWingPk };
    const { v: _version, ...recipient } = expected;
    const scope = { ...recipient, automationId, templateVersion, armingGrantId, runId, automationRunId: runId, managedId };
    const { v, sealedContent, originProof, ...observedScope } = restrictedRunGrant;
    const { installationEd25519Pk: _ed25519, installationXWingPk: _xWing, ...expectedScope } = scope;
    const accountMlDsa65Pk = accountBinding.binding.mlDsa65Pk;
    if (v !== 1 || !isDeepStrictEqual(observedScope, expectedScope)
        || !await verifyMachineInstallationBindingV1({ binding: installationBinding, expected, accountMlDsa65Pk })
        || !await verifyHostedRestrictedRunGrantOriginV1({ scope, sealedContent, proof: originProof, accountMlDsa65Pk })) {
        throw new ManagedMachineError('permission_denied');
    }
    return await mintRestrictedControllerEnrollmentInTx(tx, { homeId, accountId, managedId, requestId: runId, installationBinding, armingGrantId });
}

async function mintRestrictedControllerEnrollmentInTx(tx: Tx, input: Readonly<{
    homeId: string; accountId: string; managedId: string; requestId: string;
    installationBinding: InstallationBinding; armingGrantId: string | null;
}>) {
    const { homeId, accountId, managedId, requestId, installationBinding, armingGrantId } = input;
    const { machineId, installationId, installationEd25519Pk, installationXWingPk } = installationBinding;
    // Replayed issuance for the same attempt and immutable recipient reuses the sign-in.
    const signInId = `managed_restricted_${createHash('sha256').update(JSON.stringify([homeId, accountId, requestId,
        managedId, armingGrantId, machineId, installationId, installationEd25519Pk, installationXWingPk])).digest('hex')}`;
    const retained = await tx.accountSignIn.findUnique({ where: { id: signInId }, select: { id: true } });
    if (!retained) {
        // Reissuing a revoked sign-in must never replace a registered installation.
        if (await tx.machine.findUnique({ where: { id: machineId }, select: { id: true } })) throw new ManagedMachineError('enrollment_retired');
        await createAccountSignInInTx(tx, { id: signInId, accountId, kind: 'terminal', method: 'restricted_managed_enrollment' });
    }
    const token = await auth.createTokenInTx(tx, accountId, { restrictedMachine: { v: 1, homeId, machineId, installationId, managedEnrollment: { managedId, requestId } } }, {
        signIn: { existing: signInId }, kind: 'restricted_machine', authority: 'account_automation',
    });
    return { token };
}
