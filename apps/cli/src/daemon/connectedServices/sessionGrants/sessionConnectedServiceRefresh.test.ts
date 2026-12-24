import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { MachineSessionSecretGrantSubjectV1, MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { sealMachineSessionRefreshForAccountV1, sealMachineSessionSecretGrantV1, type SessionRefreshImportV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { importSessionConnectedServiceRefreshes, refreshSessionConnectedServiceGrant } from './sessionConnectedServiceRefresh';


async function recipientKeys() {
    const seed = new Uint8Array(randomBytes(32));
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    return { seed, publicKey: recipient.publicKey };
}

async function pairedInstallation(accountXWingPublicKey: Uint8Array) {
    const installation = await recipientKeys();
    const ed25519 = deriveEd25519KeyPair(randomBytes(32));
    const recoverySecret = randomBytes(32);
    const accountSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
    const incumbent = deriveEd25519KeyPair(recoverySecret);
    const pairedAccount = { homeId: 'srv_home', accountId: 'account',
        accountMlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(accountSigningSeed)) };
    const accountBinding = { v: 1 as const, homeId: pairedAccount.homeId, accountId: pairedAccount.accountId,
        ed25519Pk: encodeCanonicalBase64Url(incumbent.publicKey), mlDsa65Pk: pairedAccount.accountMlDsa65Pk,
        xWingDraft11Pk: encodeCanonicalBase64Url(accountXWingPublicKey), predecessorInstallations: [] };
    const accountRecipientProof = {
        binding: accountBinding,
        incumbentSignature: encodeCanonicalBase64Url(signEd25519Message(createAccountPqEnrollmentSigningInput(accountBinding), incumbent.secretKey)),
        possessionSignature: encodeCanonicalBase64Url(await signAccountMlDsa65(
            createAccountPqPossessionSigningInput(accountBinding), accountSigningSeed, randomBytes,
        )),
    };
    const identity = { machineId: 'machine', installationId: 'installation' };
    const binding = await signMachineInstallationBindingV1({
        payload: { v: 1, ...identity, homeId: pairedAccount.homeId, accountId: pairedAccount.accountId,
            installationEd25519Pk: encodeCanonicalBase64Url(ed25519.publicKey),
            installationXWingPk: encodeCanonicalBase64Url(installation.publicKey) },
        recoverySecret, accountMlDsa65Pk: pairedAccount.accountMlDsa65Pk, randomBytes,
    });
    if (!binding) throw new Error('Expected the fixture Account to sign the installation binding');
    return { pairedAccount, accountRecipientProof, authorizeRefresh: { recoverySecret, accountMlDsa65Pk: pairedAccount.accountMlDsa65Pk },
        installation: { ...identity, xWingSeed: installation.seed, xWingPublicKey: installation.publicKey,
        binding, ed25519SecretKey: ed25519.secretKey } };
}

/** Provider boundary fixture whose refresh tokens are single-use and rotate on every refresh. */
function createRotatingProvider() {
    let generation = 1;
    const live = new Set(['refresh-1']);
    return {
        live,
        async refresh(values: Readonly<Record<string, string>>) {
            const presented = values.refresh_token;
            if (!presented || !live.delete(presented)) return null;
            generation += 1;
            live.add(`refresh-${generation}`);
            return { access_token: `access-${generation}`, refresh_token: `refresh-${generation}` };
        },
    };
}

describe('Session connected-service refresh on a Restricted Machine', () => {
    it('refuses a correctly signed installation refresh without Account grant issuance', async () => {
        const account = await recipientKeys();
        const { pairedAccount, installation } = await pairedInstallation(account.publicKey);
        const subject: MachineSessionSecretGrantSubjectV1 = { v: 1, kind: 'session', machineId: installation.machineId,
            installationId: installation.installationId, sessionId: 'session-a',
            credential: { kind: 'connectedService', service: { pluginId: 'example.oauth', localId: 'mail' }, accountId: 'acct-1' } };
        const accountRefreshEnvelope = await sealMachineSessionRefreshForAccountV1({ subject,
            binding: installation.binding, installationEd25519SecretKey: installation.ed25519SecretKey,
            accountXWingPublicKey: account.publicKey, randomBytes,
            content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                payload: { v: 1, values: { refresh_token: 'fixture-unissued-token' } } } });
        const writes: unknown[] = [];
        const result = await importSessionConnectedServiceRefreshes({ accountXWingSeed: account.seed, pairedAccount,
            isCurrentInstallation: async () => true,
            listImports: async () => [{ subject, accountRefreshEnvelope }],
            writeAccountCredential: async write => { writes.push(write); },
            settle: async () => {} });
        expect(result).toEqual({ imported: 0, unreadable: 1 });
        expect(writes).toEqual([]);
    });

    it('keeps the Account copy current when the provider rotates refresh tokens', async () => {
        const account = await recipientKeys();
        const { pairedAccount, accountRecipientProof, installation, authorizeRefresh } = await pairedInstallation(account.publicKey);
        const provider = createRotatingProvider();
        const subject: MachineSessionSecretGrantSubjectV1 = { v: 1, kind: 'session', machineId: 'machine', installationId: 'installation',
            sessionId: 'session-a', credential: { kind: 'connectedService', service: { pluginId: 'example.oauth', localId: 'mail' },
                accountId: 'acct-1' } };
        // The existing connected-service owner's Account copy, written only by the trusted importer.
        let accountCopy = { credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', values: { access_token: 'access-1', refresh_token: 'refresh-1' } };
        // Home boundary: the Session grant row and its pending Account refresh.
        let row: { grant: MachineSessionSecretGrantV1; accountRefreshEnvelope: string | null } = {
            grant: await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer: pairedAccount, subject, authorizeRefresh, installationXWingPublicKey: installation.xWingPublicKey,
                randomBytes: length => new Uint8Array(randomBytes(length)),
                content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: accountCopy.credentialRevision,
                    payload: { v: 1, values: accountCopy.values } } }),
            accountRefreshEnvelope: null,
        };

        const refreshed = await refreshSessionConnectedServiceGrant({
            sessionCipher: null, grant: row.grant, sessionId: 'session-a',
            installation, pairedAccount, readCurrentAccountRecipientProof: async () => accountRecipientProof,
            refreshProvider: values => provider.refresh(values),
            writeBack: async ({ grant, accountRefreshEnvelope }) => { row = { grant, accountRefreshEnvelope }; },
        });
        expect(refreshed?.payload.values.refresh_token).toBe('refresh-2');
        // The Account copy now holds a consumed token until the trusted device imports.
        expect(provider.live.has(accountCopy.values.refresh_token)).toBe(false);
        expect(row.accountRefreshEnvelope).not.toBeNull();
        expect(row.accountRefreshEnvelope).not.toContain('refresh-2');

        const unverified = await importSessionConnectedServiceRefreshes({
            accountXWingSeed: account.seed,
            isCurrentInstallation: async () => true,
            listImports: async () => row.accountRefreshEnvelope ? [{ subject, accountRefreshEnvelope: row.accountRefreshEnvelope }] : [],
            writeAccountCredential: async () => { throw new Error('Unverified installation must never reach the Account writer'); },
            settle: async () => { throw new Error('Unverified installation must remain unreadable'); },
        });
        expect(unverified).toEqual({ imported: 0, unreadable: 1 });

        const revoked = await importSessionConnectedServiceRefreshes({
            accountXWingSeed: account.seed, pairedAccount, isCurrentInstallation: async () => false,
            listImports: async () => row.accountRefreshEnvelope ? [{ subject, accountRefreshEnvelope: row.accountRefreshEnvelope }] : [],
            writeAccountCredential: async () => { throw new Error('Revoked installation must never reach the Account writer'); },
            settle: async () => { throw new Error('Revoked installation must remain unreadable'); },
        });
        expect(revoked).toEqual({ imported: 0, unreadable: 1 });

        const settled: SessionRefreshImportV1[] = [];
        await importSessionConnectedServiceRefreshes({
            accountXWingSeed: account.seed,
            pairedAccount,
            isCurrentInstallation: async binding => binding.accountSignature === installation.binding.accountSignature,
            listImports: async () => row.accountRefreshEnvelope ? [{ subject, accountRefreshEnvelope: row.accountRefreshEnvelope }] : [],
            writeAccountCredential: async ({ expectedCredentialRevision, payload }) => {
                expect(expectedCredentialRevision).toBe(accountCopy.credentialRevision);
                accountCopy = { credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', values: {
                    access_token: payload.values.access_token,
                    refresh_token: payload.values.refresh_token,
                } };
            },
            settle: async imported => { settled.push(imported); row.accountRefreshEnvelope = null; },
        });
        expect(settled).toHaveLength(1);
        // Another trusted device refreshing from the Account copy still succeeds: it is not stale.
        expect(await provider.refresh(accountCopy.values)).toEqual({ access_token: 'access-3', refresh_token: 'refresh-3' });
    });

    it('leaves the provider token intact when the Session or refresh trust checks fail', async () => {
        const account = await recipientKeys();
        const { pairedAccount, accountRecipientProof, installation, authorizeRefresh } = await pairedInstallation(account.publicKey);
        const provider = createRotatingProvider();
        const grant = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer: pairedAccount, authorizeRefresh, randomBytes: length => new Uint8Array(randomBytes(length)),
            subject: { v: 1, kind: 'session', machineId: 'machine', installationId: 'installation', sessionId: 'session-a',
                credential: { kind: 'connectedService', service: { pluginId: 'example.oauth', localId: 'mail' }, accountId: 'acct-1' } },
            installationXWingPublicKey: installation.xWingPublicKey,
            content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                payload: { v: 1, values: { access_token: 'access-1', refresh_token: 'refresh-1' } } } });
        let wrote = false;
        const input = { sessionCipher: null, grant, sessionId: 'session-a', installation, pairedAccount, readCurrentAccountRecipientProof: async () => accountRecipientProof,
            refreshProvider: provider.refresh, writeBack: async () => { wrote = true; } };
        expect(await refreshSessionConnectedServiceGrant({ ...input, sessionId: 'session-b' })).toBeNull();
        expect(await refreshSessionConnectedServiceGrant({ ...input,
            installation: { ...installation, ed25519SecretKey: deriveEd25519KeyPair(randomBytes(32)).secretKey } })).toBeNull();
        const substituted = await recipientKeys();
        expect(await refreshSessionConnectedServiceGrant({ ...input, readCurrentAccountRecipientProof: async () => ({ ...accountRecipientProof,
            binding: { ...accountRecipientProof.binding, xWingDraft11Pk: encodeCanonicalBase64Url(substituted.publicKey) } }) })).toBeNull();
        const revoked = { ...input, readCurrentAccountRecipientProof: async () => null };
        expect(await refreshSessionConnectedServiceGrant(revoked)).toBeNull();
        expect(wrote).toBe(false);
        expect(provider.live.has('refresh-1')).toBe(true);
    });
});
