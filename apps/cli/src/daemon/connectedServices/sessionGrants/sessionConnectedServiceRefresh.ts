import { randomBytes } from 'node:crypto';
import type { SessionDataKeyCipher } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import type { MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    openMachineSessionRefreshForAccountV1,
    openMachineSessionSecretGrantV1,
    sealMachineSessionRefreshForAccountV1,
    sealMachineSessionSecretGrantV1,
    resolveMachineSessionRefreshRecipientV1,
    verifyMachineSessionRefreshGrantV1,
    type MachineSessionSecretGrantContentV1,
    type SessionRefreshImportV1,
    type SessionRefreshPairedAccountV1,
} from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

type ConnectedServiceContent = Extract<MachineSessionSecretGrantContentV1, { kind: 'connectedService' }>;
const random = (length: number) => new Uint8Array(randomBytes(length));

/**
 * Restricted Machine side of a Session connected-service refresh (owner decision 1, R6).
 * The Machine refreshes from its own Session grant only. It writes back through the
 * grant owner exactly two things: its re-sealed Session grant, and the refreshed
 * credential sealed write-only to the Account. It never writes Account storage.
 */
export async function refreshSessionConnectedServiceGrant(input: Readonly<{
    grant: MachineSessionSecretGrantV1;
    sessionId: string;
    sessionCipher: SessionDataKeyCipher | null;
    installation: Readonly<{
        machineId: string;
        installationId: string;
        xWingSeed: Uint8Array;
        xWingPublicKey: Uint8Array;
        binding: MachineInstallationBindingV1;
        ed25519SecretKey: Uint8Array;
    }>;
    pairedAccount: SessionRefreshPairedAccountV1;
    /** Read over the paired installation's authenticated Home transport; revoked installations return null. */
    readCurrentAccountRecipientProof(): Promise<unknown>;
    /** Provider boundary: returns replacement credential values, or null when the provider refuses. */
    refreshProvider(values: Readonly<Record<string, string>>): Promise<Readonly<Record<string, string>> | null>;
    /** Home boundary: the Session grant route's `refresh` operation. */
    writeBack(update: Readonly<{ grant: MachineSessionSecretGrantV1; accountRefreshEnvelope: string }>): Promise<void>;
}>): Promise<ConnectedServiceContent | null> {
    const current = await openMachineSessionSecretGrantV1({ issuer: input.pairedAccount, grant: input.grant, sessionId: input.sessionId,
        machineId: input.installation.machineId, installationId: input.installation.installationId,
        installationXWingSeed: input.installation.xWingSeed, sessionCipher: input.sessionCipher });
    if (current?.kind !== 'connectedService') return null;
    const { sealedContent: _previous, ...subject } = input.grant;
    if (!await verifyMachineSessionRefreshGrantV1({ issuer: input.pairedAccount, subject, content: current })) return null;
    const signer = { subject, binding: input.installation.binding, installationEd25519SecretKey: input.installation.ed25519SecretKey };
    const accountRecipientProof = await input.readCurrentAccountRecipientProof();
    const accountXWingPublicKey = await resolveMachineSessionRefreshRecipientV1({
        ...signer, pairedAccount: input.pairedAccount, accountRecipientProof,
    });
    if (!accountXWingPublicKey) return null;
    const values = await input.refreshProvider(current.payload.values);
    if (!values) return null;
    // The revision stays the Account revision this refresh consumed; the importer
    // writes the Account copy against it, so a concurrent Account change is not overwritten.
    const refreshed: ConnectedServiceContent = { ...current, payload: { v: 1, values: { ...current.payload.values, ...values } } };
    const [grant, accountRefreshEnvelope] = await Promise.all([
        sealMachineSessionSecretGrantV1({ issuer: input.pairedAccount, subject, installationXWingPublicKey: input.installation.xWingPublicKey,
            content: refreshed, sessionCipher: input.sessionCipher, randomBytes: random }),
        sealMachineSessionRefreshForAccountV1({ ...signer, accountXWingPublicKey,
            content: refreshed, randomBytes: random }),
    ]);
    await input.writeBack({ grant, accountRefreshEnvelope });
    return refreshed;
}

/**
 * Trusted-device importer: the only writer of the Account copy for refreshes made on
 * Restricted Machines. Each import is written through the existing connected-service
 * credential owner and then settled compare-and-clear at Home.
 */
export async function importSessionConnectedServiceRefreshes(input: Readonly<{
    accountXWingSeed: Uint8Array;
    pairedAccount?: SessionRefreshPairedAccountV1;
    isCurrentInstallation(binding: MachineInstallationBindingV1): Promise<boolean>;
    listImports(): Promise<readonly SessionRefreshImportV1[]>;
    writeAccountCredential(write: Readonly<{
        ref: Readonly<{ service: Readonly<{ pluginId: string; localId: string }>; accountId: string }>;
        authenticationModeId: string;
        expectedCredentialRevision: string;
        payload: ConnectedServiceContent['payload'];
    }>): Promise<void>;
    settle(imported: SessionRefreshImportV1): Promise<void>;
}>): Promise<Readonly<{ imported: number; unreadable: number }>> {
    let imported = 0;
    let unreadable = 0;
    for (const pending of await input.listImports()) {
        const { credential } = pending.subject;
        const content = credential.kind === 'connectedService' ? await openMachineSessionRefreshForAccountV1({
            subject: pending.subject, envelope: pending.accountRefreshEnvelope, accountXWingSeed: input.accountXWingSeed,
            pairedAccount: input.pairedAccount, isCurrentInstallation: input.isCurrentInstallation }) : null;
        // An unauthenticated or unreadable refresh stays pending for the caller to report.
        if (!content || credential.kind !== 'connectedService') { unreadable += 1; continue; }
        await input.writeAccountCredential({ ref: { service: credential.service, accountId: credential.accountId },
            authenticationModeId: content.authenticationModeId, expectedCredentialRevision: content.credentialRevision,
            payload: content.payload });
        await input.settle(pending);
        imported += 1;
    }
    return { imported, unreadable };
}
