import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrokerMachinePermissionBatchSuccessV1Schema, BrokerPermissionEnrollmentSuccessV1Schema, HOME_BROKER_PERMISSIONS_PATH_V1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, type BrokerPermissionRefV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveBrokerApiKeySigningPublicKeyV1, type BrokerConnectedAccountCredentialV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import type { QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createMachineInstallationBindingSigningInputV1, MachineInstallationBindingPayloadV1Schema,
    readOwnMachineExecutorKeyPinV1, verifyMachineInstallationBindingV1,
    type MachineInstallationBindingPayloadV1, type MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MANAGED_GUEST_MACHINE_ID_PREFIX } from '@happier-dev/protocol/machines/machineDisplayNames';
import { MACHINE_PREPARED_BIRTH_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readConnectedMetadataProfileInContext } from '@/sync/api/account/apiConnectedMetadataCatalog';
import { readMachineActionBootstrap, readMachineCensus, readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { getConnectedAccountAuthentication, getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareInstalledBrokerPermission, withdrawInstalledBrokerComputerPermission } from '@/sync/ops/actions/actionBrokerSchedulePermission';
import type { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';

type Kept = BrokerConnectedAccountCredentialV1;
type Row = QualifiedConnectedAccountCredentialSnapshotV4;

export type PendingApiKeyPermissionWithdrawal = Readonly<{
    ref: QualifiedConnectedAccountRef;
    tokenId: string;
    name: string;
}>;

const fingerprint = (installationMlDsa65Pk: string) => computeMachineInstallationKeyFingerprintV1(decodeBase64(installationMlDsa65Pk, 'base64url'));
/** A permission counts only for the key it names. One that names another key of the computer is made again. */
function hasPermission(kept: Kept, installationId: string | null | undefined, installationMlDsa65Pk: string): boolean {
    const permission = kept.machinePermissions?.find(candidate => candidate.installationId === installationId);
    return permission !== undefined && permission.installationKeyFingerprint === fingerprint(installationMlDsa65Pk);
}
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
        const remaining = [...machines.values()].filter((machine): machine is MachinePublishedRowV1 => Boolean(machine?.installationMlDsa65PublicKey
            && !machine.revokedAt && !machine.replacedByMachineId && machine.accessClass === 'full'
            && machine.access?.custodian.accountId === account.accountId && machine.access.accessState === 'ready'
            && !hasPermission(kept, machine.installationId, machine.installationMlDsa65PublicKey)));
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
                        installationMlDsa65Pk: machine.installationMlDsa65PublicKey,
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
                    return own ? signBinding(expected.data, seed) : null;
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
            const others = (updated.get(kept)?.machinePermissions ?? kept.machinePermissions ?? [])
                .filter(existing => existing.installationId !== binding.installationId);
            updated.set(kept, { ...kept, machinePermissions: [...others, { installationId: binding.installationId,
                installationKeyFingerprint: fingerprint(binding.installationMlDsa65Pk), permission, receiptPublicKey }] });
        });
        return updated;
    }

    async function forAllComputers(ref: QualifiedConnectedAccountRef, kept: Kept, readSigner: () => InstalledBrokerJobAuthority | Promise<InstalledBrokerJobAuthority>) {
        if (!renewable(ref, kept.signedEntry.entry.authenticationModeId)) return kept;
        const signer = await readSigner();
        const bindings = await readBindings(signer, kept);
        return (await enroll(signer, bindings.map(binding => ({ kept, binding })))).get(kept) ?? kept;
    }

    async function readStored(kind?: Row['metadata']['kind']) {
        const profile = await readConnectedMetadataProfileInContext(account);
        const rows = await Promise.all(profile.connectedAccountsV4.filter(candidate => candidate.secretLocation === 'broker'
            && (kind === undefined || candidate.kind === kind)).map(candidate => persistence.readBrokerCredentialSnapshot(candidate.ref)));
        return rows.filter(row => row !== null);
    }

    async function write(row: Row, kept: Kept) {
        await persistence.writeBrokerCredential({ ref: row.ref, kept, metadata: row.metadata,
            expectedCredentialRevision: row.credentialRevision, expectedConfigurationRevision: row.configurationRevision });
    }

    async function withdraw(signer: InstalledBrokerJobAuthority, permission: BrokerPermissionRefV1, receiptPublicKey?: string) {
        const withdrawn = await withdrawInstalledBrokerComputerPermission(signer, { ...permission, brokerId, receiptPublicKey },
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

    function removeSavedApiKeyPermissions(ref: QualifiedConnectedAccountRef, permissionIds: ReadonlySet<string>) {
        return persistence.reconcileCredentialMutation(ref, async current => {
            if (current?.metadata.secretLocation !== 'broker') return;
            const kept = await persistence.openBrokerCredential(current);
            const previous = kept.apiKeyPermissions ?? [];
            const remaining = previous.filter(item => !permissionIds.has(item.permission.permissionId));
            if (remaining.length !== previous.length) await write(current, { ...kept, apiKeyPermissions: remaining });
        });
    }

    async function allowApiKey(input: Readonly<{
        ref: QualifiedConnectedAccountRef;
        tokenId: string;
        name: string;
        wrappingSecret: Uint8Array;
    }>) {
        const { ref, tokenId, name } = input;
        const row = await persistence.readBrokerCredentialSnapshot(ref);
        if (!row) return fail('broker_credential_missing');
        const kept = await persistence.openBrokerCredential(row);
        const signer = await authority();
        const signingPublicKey = await deriveBrokerApiKeySigningPublicKeyV1(input.wrappingSecret);
        const prepared = await prepareInstalledBrokerPermission(signer, {
            brokerId, wrappingKey, entries: [kept],
            subject: { kind: 'apiKey', accountId: account.accountId, tokenId, signingPublicKey },
        });
        if (!prepared) return fail('broker_signer_unavailable');
        const { ref: permission, enrollment, receiptPublicKey } = prepared;
        // A lost response can leave the permission in effect. Keep the receipt pin before sending.
        await write(row, { ...kept, apiKeyPermissions: [...(kept.apiKeyPermissions ?? []),
            { tokenId, name, permission, receiptPublicKey }] });
        const answer = await post(HOME_BROKER_PERMISSIONS_PATH_V1, enrollment).catch(async (error: unknown) => {
            // A typed refusal before the enrollment write settles the attempt. A lost
            // or invalid reply leaves the saved permission available for withdrawal.
            if (parseActionExecuteFailure(error)?.effectAttempted === false) {
                const cleanup = removeSavedApiKeyPermissions(ref, new Set([permission.permissionId]));
                fireAndForget(cleanup, { tag: 'ConnectedAccount.removeRefusedApiKeyPermission', logError: false });
                await cleanup.catch(() => undefined);
            }
            throw error;
        });
        const response = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(answer);
        if (!response.success || response.data.permissionId !== permission.permissionId
            || response.data.permissionDigest !== permission.permissionDigest) return fail('broker_operation_unavailable');
        return permission;
    }

    async function withdrawApiKeyPermissions(
        rows: readonly (Row | null)[], matches: (tokenId: string) => boolean,
    ): Promise<readonly PendingApiKeyPermissionWithdrawal[]> {
        const pending: PendingApiKeyPermissionWithdrawal[] = [];
        let signingAuthority: ReturnType<typeof authority> | undefined;
        for (const original of rows) {
            if (!original) continue;
            const kept = await persistence.openBrokerCredential(original);
            const affected = kept.apiKeyPermissions?.filter(({ tokenId }) => matches(tokenId)) ?? [];
            const confirmed = new Set<string>();
            for (const item of affected) {
                try {
                    const result = await withdraw(await (signingAuthority ??= authority()), item.permission, item.receiptPublicKey);
                    if (result === true) confirmed.add(item.permission.permissionId);
                } catch {
                    // With no verified receipt, the saved record remains the source for retry.
                }
            }
            if (confirmed.size) {
                try {
                    await removeSavedApiKeyPermissions(original.ref, confirmed);
                } catch {
                    // The Account record still needs to settle even when the receipt was accepted.
                    confirmed.clear();
                }
            }
            for (const item of affected) {
                if (!confirmed.has(item.permission.permissionId)) pending.push({ ref: original.ref, tokenId: item.tokenId, name: item.name });
            }
        }
        return pending;
    }

    return {
        apiKeyPermissions: {
            allow: allowApiKey,
            async end(tokenIds: readonly string[], ref?: QualifiedConnectedAccountRef) {
                const wanted = new Set(tokenIds);
                const rows = ref ? [await persistence.readBrokerCredentialSnapshot(ref)] : await readStored();
                return withdrawApiKeyPermissions(rows, tokenId => wanted.has(tokenId));
            },
            async retry(readCurrentTokenIds: () => Promise<ReadonlySet<string>>) {
                // Capture the credential records before reading the Home's full key list. An enrollment
                // created after the list was read cannot become a withdrawal candidate.
                const rows = await readStored();
                const current = await readCurrentTokenIds();
                return withdrawApiKeyPermissions(rows, tokenId => !current.has(tokenId));
            },
        },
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
            const rows = (await readStored('oauth')).filter(row => renewable(row.ref, row.authenticationModeId));
            const targets = (await Promise.all(rows.map(async row => ({ row, kept: await persistence.openBrokerCredential(row) }))))
                .filter(({ kept }) => !hasPermission(kept, payload.installationId, payload.installationMlDsa65Pk));
            if (!targets.length) return;
            const signer = await authority();
            const binding = await withInstalledBrokerJobSigningSeed(signer, false, (_homeId, seed) => signBinding(payload, seed));
            if (!binding) return fail('broker_signer_unavailable');
            const enrolled = await enroll(signer, targets.map(({ kept }) => ({ kept, binding })));
            await Promise.all(targets.map(({ row, kept }) => write(row, enrolled.get(kept) ?? kept)));
        },
        async prepareRemoval(machineId: string) {
            const rows = await readStored('oauth');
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
