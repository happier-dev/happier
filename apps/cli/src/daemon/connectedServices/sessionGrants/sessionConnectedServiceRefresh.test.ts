import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { MachineSessionSecretGrantSubjectV1, MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { sealMachineSessionSecretGrantV1, type SessionRefreshImportV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';

import { importSessionConnectedServiceRefreshes, refreshSessionConnectedServiceGrant } from './sessionConnectedServiceRefresh';

const issuer = { homeId: 'srv_refreshHome', accountId: 'account-issuer' };

async function recipientKeys() {
    const seed = new Uint8Array(randomBytes(32));
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    return { seed, publicKey: recipient.publicKey };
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
    it('keeps the Account copy current when the provider rotates refresh tokens', async () => {
        const installation = await recipientKeys();
        const account = await recipientKeys();
        const provider = createRotatingProvider();
        const subject: MachineSessionSecretGrantSubjectV1 = { v: 1, kind: 'session', machineId: 'machine', installationId: 'installation',
            sessionId: 'session-a', credential: { kind: 'connectedService', service: { pluginId: 'example.oauth', localId: 'mail' },
                accountId: 'acct-1' } };
        // The existing connected-service owner's Account copy, written only by the trusted importer.
        let accountCopy = { credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', values: { access_token: 'access-1', refresh_token: 'refresh-1' } };
        // Home boundary: the Session grant row and its pending Account refresh.
        let row: { grant: MachineSessionSecretGrantV1; accountRefreshEnvelope: string | null } = {
            grant: await sealMachineSessionSecretGrantV1({ issuer, subject, installationXWingPublicKey: installation.publicKey,
                randomBytes: length => new Uint8Array(randomBytes(length)),
                content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: accountCopy.credentialRevision,
                    payload: { v: 1, values: accountCopy.values } } }),
            accountRefreshEnvelope: null,
        };

        const refreshed = await refreshSessionConnectedServiceGrant({ issuer,
            grant: row.grant, sessionId: 'session-a',
            installation: { machineId: 'machine', installationId: 'installation',
                xWingSeed: installation.seed, xWingPublicKey: installation.publicKey },
            accountXWingPublicKey: account.publicKey,
            refreshProvider: values => provider.refresh(values),
            writeBack: async ({ grant, accountRefreshEnvelope }) => { row = { grant, accountRefreshEnvelope }; },
        });
        expect(refreshed?.payload.values.refresh_token).toBe('refresh-2');
        // The Account copy now holds a consumed token until the trusted device imports.
        expect(provider.live.has(accountCopy.values.refresh_token)).toBe(false);
        expect(row.accountRefreshEnvelope).not.toBeNull();
        expect(row.accountRefreshEnvelope).not.toContain('refresh-2');

        const settled: SessionRefreshImportV1[] = [];
        await importSessionConnectedServiceRefreshes({ issuer,
            accountXWingSeed: account.seed,
            listImports: async () => row.accountRefreshEnvelope ? [{ subject, accountRefreshEnvelope: row.accountRefreshEnvelope }] : [],
            writeAccountCredential: async ({ expectedCredentialRevision, payload }) => {
                expect(expectedCredentialRevision).toBe(accountCopy.credentialRevision);
                accountCopy = { credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', values: { ...payload.values } };
            },
            settle: async imported => { settled.push(imported); row.accountRefreshEnvelope = null; },
        });
        expect(settled).toHaveLength(1);
        // Another trusted device refreshing from the Account copy still succeeds: it is not stale.
        expect(await provider.refresh(accountCopy.values)).toEqual({ access_token: 'access-3', refresh_token: 'refresh-3' });
    });

    it('never refreshes a grant of another Session', async () => {
        const installation = await recipientKeys();
        const account = await recipientKeys();
        const provider = createRotatingProvider();
        const grant = await sealMachineSessionSecretGrantV1({ issuer, randomBytes: length => new Uint8Array(randomBytes(length)),
            subject: { v: 1, kind: 'session', machineId: 'machine', installationId: 'installation', sessionId: 'session-a',
                credential: { kind: 'connectedService', service: { pluginId: 'example.oauth', localId: 'mail' }, accountId: 'acct-1' } },
            installationXWingPublicKey: installation.publicKey,
            content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                payload: { v: 1, values: { access_token: 'access-1', refresh_token: 'refresh-1' } } } });
        let wrote = false;
        expect(await refreshSessionConnectedServiceGrant({ issuer, grant, sessionId: 'session-b',
            installation: { machineId: 'machine', installationId: 'installation', xWingSeed: installation.seed, xWingPublicKey: installation.publicKey },
            accountXWingPublicKey: account.publicKey, refreshProvider: values => provider.refresh(values),
            writeBack: async () => { wrote = true; } })).toBeNull();
        expect(wrote).toBe(false);
        expect(provider.live.has('refresh-1')).toBe(true);
    });
});
