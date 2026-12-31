import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrokerMachinePermissionBatchSuccessV1Schema, HOME_BROKER_PERMISSIONS_PATH_V1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, type BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { BrokerConnectedAccountCredentialV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import type { QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createMachineInstallationBindingSigningInputV1, MachineInstallationBindingPayloadV1Schema,
    readOwnMachineExecutorKeyPinV1, verifyMachineInstallationBindingV1,
    type MachineInstallationBindingPayloadV1, type MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MANAGED_GUEST_MACHINE_ID_PREFIX } from '@happier-dev/protocol/machines/machineDisplayNames';
import { MACHINE_PREPARED_BIRTH_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { readConnectedMetadataProfileInContext } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { readMachineActionBootstrap, readMachineCensus, readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { getConnectedAccountAuthentication, getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareInstalledBrokerPermission, withdrawInstalledBrokerComputerPermission } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import type { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';

type Kept = BrokerConnectedAccountCredentialV1;
type Row = QualifiedConnectedAccountCredentialSnapshotV4;

/** App-side producer for standing permissions stored with the exact selected credential. */
export function createUiConnectedAccountComputerPermissions(input: Readonly<{
    account: LazyActionAccountContext;
    signal?: AbortSignal;
    brokerId: string;
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    authority: () => Promise<InstalledBrokerJobAuthority>;
    post: (path: string, value: unknown) => Promise<unknown>;
    persistence: ReturnType<typeof createUiConnectedAccountCredentialPersistence>;
    fail: (code: string) => never;
}>) {
    const { account, signal, brokerId, wrappingKey, authority, post, persistence, fail } = input;

    function renewable(ref: QualifiedConnectedAccountRef, modeId: string | null) {
        const authentication = getConnectedAccountAuthentication(ref.service, getConnectedServiceRegistrySnapshot(account.accountLifetime.scope));
        const mode = authentication?.modes.find(candidate => candidate.id === modeId);
        return mode && resolveConnectedAccountExportDeclarationV1(mode, 'oauth').accessOnlyExport;
    }

    const signBinding = async (payload: MachineInstallationBindingPayloadV1, seed: Uint8Array): Promise<MachineInstallationBindingV1> => ({
        ...payload, accountSignature: encodeBase64(await signAccountMlDsa65(
            createMachineInstallationBindingSigningInputV1(payload), seed, getRandomBytes), 'base64url'),
    });

    async function readBindings(signer: InstalledBrokerJobAuthority, kept: Kept) {
        const { rows } = await readMachineCensus({ request: account.request, headers: {}, fresh: true, signal });
        const machineIds = (rows ?? []).filter(machine => !machine.revokedAt && !machine.replacedByMachineId).map(machine => machine.id);
        if (!machineIds.length) return [];
        const machines = await readMachineRows({ request: account.request, machineIds, projection: MACHINE_PREPARED_BIRTH_PROJECTION_V1,
            includeAccessClass: true, fresh: true, signal });
        const remaining = [...machines.values()].filter((machine): machine is MachinePublishedRowV1 => Boolean(machine
            && !machine.revokedAt && !machine.replacedByMachineId && machine.accessClass === 'full'
            && machine.access?.custodian.accountId === account.accountId && machine.access.accessState === 'ready'
            && !kept.machinePermissions?.some(permission => permission.installationId === machine.installationId)));
        if (!remaining.length) return [];
        const { ownerSigningPublicKey } = kept.signedEntry.entry;
        const encrypted = signer.encryptionMode !== 'plain' ? (await account.resolveAccountEncryption(signal)).encryption : null;
        const contentRoot = await encrypted?.copyCurrentAccountContentRoot();
        try {
            return await withInstalledBrokerJobSigningSeed(signer, false, async (homeId, seed) => {
                if (encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') !== ownerSigningPublicKey) return [];
                const certified = await Promise.all(remaining.map(async machine => {
                    const expected = MachineInstallationBindingPayloadV1Schema.safeParse({
                        v: 1, homeId, accountId: account.accountId, machineId: machine.id, installationId: machine.installationId,
                        installationEd25519Pk: machine.installationPublicKey
                            && encodeBase64(decodeBase64(machine.installationPublicKey, 'base64'), 'base64url'),
                        installationXWingPk: machine.installationXWingPublicKey,
                    });
                    if (!expected.success) return null;
                    if (signer.encryptionMode === 'plain') {
                        return machine.access?.resourceMode === 'plain' ? signBinding(expected.data, seed) : null;
                    }
                    // Legacy managed approvals sign the key as well. Their signed Machine ID stays restricted.
                    if (machine.id.startsWith(MANAGED_GUEST_MACHINE_ID_PREFIX)) return null;
                    if (machine.installationBinding?.v === 1) {
                        const binding = await verifyMachineInstallationBindingV1({ binding: machine.installationBinding,
                            expected: expected.data, accountMlDsa65Pk: ownerSigningPublicKey });
                        if (binding?.v === 1) return binding;
                    }
                    const own = contentRoot && readOwnMachineExecutorKeyPinV1({ homeId, accountId: account.accountId, contentRoot, machine });
                    return own && own.installationXWingPublicKey === expected.data.installationXWingPk ? signBinding(expected.data, seed) : null;
                }));
                return certified.filter(binding => binding !== null);
            }) ?? fail('broker_signer_unavailable');
        } finally {
            contentRoot?.fill(0);
        }
    }

    async function enroll(signer: InstalledBrokerJobAuthority, targets: readonly { kept: Kept; binding: MachineInstallationBindingV1 }[]) {
        if (!targets.length) return new Map<Kept, Kept>();
        const prepared = await Promise.all(targets.map(({ kept, binding }) => prepareInstalledBrokerPermission(signer, {
            brokerId, wrappingKey, entries: [kept], subject: { kind: 'machine', binding },
        })));
        const enrollments = prepared.map(permission => permission ?? fail('broker_signer_unavailable'));
        const reply = BrokerMachinePermissionBatchSuccessV1Schema.safeParse(await post(HOME_BROKER_PERMISSIONS_PATH_V1, {
            machinePermissions: enrollments.map(permission => permission.enrollment),
        }));
        if (!reply.success || reply.data.permissions.length !== enrollments.length) return fail('broker_operation_unavailable');
        const updated = new Map<Kept, Kept>();
        targets.forEach(({ kept, binding }, index) => {
            const permission = reply.data.permissions[index]!;
            const { ref: expected, receiptPublicKey } = enrollments[index]!;
            if (permission.permissionId !== expected.permissionId || permission.permissionDigest !== expected.permissionDigest) {
                return fail('broker_operation_unavailable');
            }
            const existing = updated.get(kept)?.machinePermissions ?? kept.machinePermissions ?? [];
            updated.set(kept, { ...kept, machinePermissions: [...existing, { installationId: binding.installationId, permission, receiptPublicKey }] });
        });
        return updated;
    }

    async function forAllComputers(ref: QualifiedConnectedAccountRef, kept: Kept, readSigner: () => InstalledBrokerJobAuthority | Promise<InstalledBrokerJobAuthority>) {
        if (!renewable(ref, kept.signedEntry.entry.authenticationModeId)) return kept;
        const signer = await readSigner();
        const bindings = await readBindings(signer, kept);
        return (await enroll(signer, bindings.map(binding => ({ kept, binding })))).get(kept) ?? kept;
    }

    async function readStored() {
        const profile = await readConnectedMetadataProfileInContext(account);
        const rows = await Promise.all(profile.connectedAccountsV4.filter(candidate => candidate.secretLocation === 'broker'
            && candidate.kind === 'oauth').map(candidate => persistence.readBrokerCredentialSnapshot(candidate.ref)));
        return rows.filter(row => row !== null);
    }

    async function write(row: Row, kept: Kept) {
        await persistence.writeBrokerCredential({ ref: row.ref, kept, metadata: row.metadata,
            expectedCredentialRevision: row.credentialRevision, expectedConfigurationRevision: row.configurationRevision });
    }

    async function withdraw(signer: InstalledBrokerJobAuthority, permission: BrokerPermissionRefV1) {
        const withdrawn = await withdrawInstalledBrokerComputerPermission(signer, { ...permission, brokerId },
            request => post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, request)).catch(error => {
            const failure = parseActionExecuteFailure(error);
            if (failure?.errorCode === 'broker_permission_not_found') return failure;
            throw error;
        });
        if (withdrawn === null) fail('broker_signer_unavailable');
        if (withdrawn === false) fail('broker_operation_unavailable');
        return withdrawn;
    }

    async function withdrawMatching(row: Row, kept: Kept, matches: (installationId: string) => boolean) {
        const previous = kept.machinePermissions ?? [];
        const affected = previous.filter(({ installationId }) => matches(installationId));
        if (!affected.length) return;
        const signer = await authority();
        const results = await Promise.all(affected.map(({ permission }) => withdraw(signer, permission)));
        const confirmed = new Set(affected.filter((_, index) => results[index] === true)
            .map(({ permission }) => permission.permissionId));
        if (confirmed.size) {
            await write(row, { ...kept, machinePermissions: previous.filter(({ permission }) => !confirmed.has(permission.permissionId)) });
        }
        const unconfirmed = results.find(result => result !== true);
        if (unconfirmed) throw createActionExecuteFailureError(unconfirmed);
    }

    return {
        forAllComputers,
        async allowExisting(ref: QualifiedConnectedAccountRef) {
            const row = await persistence.readBrokerCredentialSnapshot(ref);
            if (!row || row.metadata.kind !== 'oauth' || !renewable(ref, row.authenticationModeId)) return;
            const kept = await persistence.openBrokerCredential(row);
            const signer = await authority();
            const previous = kept.machinePermissions ?? [];
            const results = await Promise.all(previous.map(({ permission }) => withdraw(signer, permission)));
            const unconfirmed = previous.filter((_, index) => results[index] !== true);
            const cleared = previous.length ? { ...kept, machinePermissions: [] } : kept;
            const enrolled = await forAllComputers(ref, cleared, () => signer);
            if (enrolled !== cleared || unconfirmed.length !== previous.length) {
                await write(row, { ...enrolled, machinePermissions: [...(enrolled.machinePermissions ?? []), ...unconfirmed] });
            }
        },
        async paired(payload: MachineInstallationBindingPayloadV1) {
            if (payload.accountId !== account.accountId || payload.homeId !== account.serverIdentityId
                || payload.machineId.startsWith(MANAGED_GUEST_MACHINE_ID_PREFIX)) return;
            const rows = (await readStored()).filter(row => renewable(row.ref, row.authenticationModeId));
            const targets = (await Promise.all(rows.map(async row => ({ row, kept: await persistence.openBrokerCredential(row) }))))
                .filter(({ kept }) => !kept.machinePermissions?.some(permission => permission.installationId === payload.installationId));
            if (!targets.length) return;
            const signer = await authority();
            const binding = await withInstalledBrokerJobSigningSeed(signer, false, (_homeId, seed) => signBinding(payload, seed));
            if (!binding) return fail('broker_signer_unavailable');
            const enrolled = await enroll(signer, targets.map(({ kept }) => ({ kept, binding })));
            await Promise.all(targets.map(({ row, kept }) => write(row, enrolled.get(kept) ?? kept)));
        },
        async prepareRemoval(machineId: string) {
            const rows = await readStored();
            if (!rows.length) return;
            const machine = await readMachineActionBootstrap({ request: account.request, machineId, includeAccessClass: true, signal });
            if (!machine?.installationId || machine.accessClass !== 'full' || machine.access?.custodian.accountId !== account.accountId) return;
            return async () => {
                await Promise.all(rows.map(async row =>
                    withdrawMatching(row, await persistence.openBrokerCredential(row), id => id === machine.installationId)));
            };
        },
        async end(ref: QualifiedConnectedAccountRef) {
            const row = await persistence.readBrokerCredentialSnapshot(ref);
            if (row) await withdrawMatching(row, await persistence.openBrokerCredential(row), () => true);
        },
    };
}
