import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { machineSecretGrantSubjectKey, type MachineSessionSecretGrantSubjectV1 } from './machineSecretGrantV1.js';
import {
    openMachineSessionRefreshForAccountV1,
    openMachineSessionSecretGrantV1,
    sealMachineSessionRefreshForAccountV1,
    sealMachineSessionSecretGrantV1,
} from './machineSessionSecretGrantV1.js';

async function recipientKeys() {
    const seed = new Uint8Array(randomBytes(32));
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    return { seed, publicKey: recipient.publicKey };
}

const random = (length: number) => new Uint8Array(randomBytes(length));
const recipientIds = { v: 1 as const, machineId: 'machine', installationId: 'installation' };
const issuer = { homeId: 'srv_grantHome', accountId: 'account-issuer' };
const savedSecret = { kind: 'savedSecret' as const, resourceId: 'resource', resourceRevision: 4 };
const connected = { kind: 'connectedService' as const, service: { pluginId: 'example.oauth', localId: 'mail' }, accountId: 'acct-1' };
const subjectFor = (sessionId: string, credential: MachineSessionSecretGrantSubjectV1['credential']): MachineSessionSecretGrantSubjectV1 =>
    ({ ...recipientIds, kind: 'session', sessionId, credential });

describe('Session-scoped Machine secret grants', () => {
    it('opens only for the exact Session it names on the admitted installation', async () => {
        const installation = await recipientKeys();
        const subject = subjectFor('session-a', savedSecret);
        const grant = await sealMachineSessionSecretGrantV1({ issuer, subject, installationXWingPublicKey: installation.publicKey,
            content: { kind: 'savedSecret', value: 'session-a-sentinel' }, randomBytes: random });
        expect(JSON.stringify(grant)).not.toContain('session-a-sentinel');
        const reader = { ...recipientIds, installationXWingSeed: installation.seed };
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader, sessionId: 'session-a', grant }))
            .toEqual({ kind: 'savedSecret', value: 'session-a-sentinel' });
        // A second Session on the same installation cannot read the first Session's grant.
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader, sessionId: 'session-b', grant })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader, sessionId: 'session-b', grant: { ...grant, sessionId: 'session-b' } }))
            .toBeNull();
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader, sessionId: 'session-a',
            grant: { ...grant, credential: { ...savedSecret, resourceRevision: 5 } } })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader, sessionId: 'session-a', installationId: 'replacement', grant }))
            .toBeNull();
        const other = await recipientKeys();
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader, sessionId: 'session-a', installationXWingSeed: other.seed, grant }))
            .toBeNull();
    });

    it('opens only on the Home and for the issuing Account it was sealed under', async () => {
        const installation = await recipientKeys();
        const account = await recipientKeys();
        const subject = subjectFor('session-a', connected);
        const content = { kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            payload: { v: 1 as const, values: { refresh_token: 'r' } } };
        const grant = await sealMachineSessionSecretGrantV1({ issuer, subject, installationXWingPublicKey: installation.publicKey,
            content, randomBytes: random });
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed, grant };
        expect(await openMachineSessionSecretGrantV1({ issuer, ...reader })).toEqual(content);
        expect(await openMachineSessionSecretGrantV1({ issuer: { ...issuer, homeId: 'srv_otherHome' }, ...reader })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ issuer: { ...issuer, accountId: 'account-other' }, ...reader })).toBeNull();

        const envelope = await sealMachineSessionRefreshForAccountV1({ issuer, subject, accountXWingPublicKey: account.publicKey,
            content, randomBytes: random });
        expect(await openMachineSessionRefreshForAccountV1({ issuer, subject, envelope, accountXWingSeed: account.seed })).toEqual(content);
        expect(await openMachineSessionRefreshForAccountV1({ issuer: { ...issuer, homeId: 'srv_otherHome' }, subject, envelope,
            accountXWingSeed: account.seed })).toBeNull();
    });

    it('gives each Session its own subject even for the same credential', () => {
        const first = machineSecretGrantSubjectKey(subjectFor('session-a', connected));
        expect(machineSecretGrantSubjectKey(subjectFor('session-b', connected))).not.toBe(first);
        expect(machineSecretGrantSubjectKey(subjectFor('session-a', savedSecret))).not.toBe(first);
        expect(machineSecretGrantSubjectKey(subjectFor('session-a', { ...connected, accountId: 'acct-2' }))).not.toBe(first);
    });

    it('carries a connected service refresh token and refuses a content kind that differs from the subject', async () => {
        const installation = await recipientKeys();
        const content = { kind: 'connectedService' as const, authenticationModeId: 'oauth',
            credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', payload: { v: 1 as const,
                values: { access_token: 'access-1', refresh_token: 'refresh-1' } } };
        const grant = await sealMachineSessionSecretGrantV1({ issuer, subject: subjectFor('session-a', connected),
            installationXWingPublicKey: installation.publicKey, content, randomBytes: random });
        expect(await openMachineSessionSecretGrantV1({ issuer, ...recipientIds, sessionId: 'session-a',
            installationXWingSeed: installation.seed, grant })).toEqual(content);
        await expect(sealMachineSessionSecretGrantV1({ issuer, subject: subjectFor('session-a', savedSecret),
            installationXWingPublicKey: installation.publicKey, content, randomBytes: random })).rejects.toThrow();
    });

    it('seals a rotated refresh write-only to the Account so only a trusted device can import it', async () => {
        const installation = await recipientKeys();
        const account = await recipientKeys();
        const subject = subjectFor('session-a', connected);
        const refreshed = { kind: 'connectedService' as const, authenticationModeId: 'oauth',
            credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', payload: { v: 1 as const,
                values: { access_token: 'access-2', refresh_token: 'refresh-2' } } };
        const envelope = await sealMachineSessionRefreshForAccountV1({ issuer, subject, accountXWingPublicKey: account.publicKey,
            content: refreshed, randomBytes: random });
        expect(envelope).not.toContain('refresh-2');
        expect(await openMachineSessionRefreshForAccountV1({ issuer, subject, envelope, accountXWingSeed: account.seed })).toEqual(refreshed);
        // The Machine's own installation key cannot read it back, and it opens only under its exact subject.
        expect(await openMachineSessionRefreshForAccountV1({ issuer, subject, envelope, accountXWingSeed: installation.seed })).toBeNull();
        expect(await openMachineSessionRefreshForAccountV1({ issuer, subject: subjectFor('session-b', connected), envelope,
            accountXWingSeed: account.seed })).toBeNull();
        await expect(sealMachineSessionRefreshForAccountV1({ issuer, subject: subjectFor('session-a', savedSecret),
            accountXWingPublicKey: account.publicKey, content: refreshed, randomBytes: random })).rejects.toThrow();
    });
});
