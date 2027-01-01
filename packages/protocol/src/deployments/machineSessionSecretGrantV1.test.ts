import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '../crypto/sessionDataKeyBundleWebCrypto.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { computeTeamCredentialSourceMemberKeyV1 } from '../teams/credentials/directMaterialV1.js';
import { machineSecretGrantSubjectKey, type MachineSessionSecretGrantSubjectV1 } from './machineSecretGrantV1.js';
import {
    openMachineSessionSecretGrantV1,
    readTeamConnectedAccountSessionGrantEnvelopeV1,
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

const teamCredential = { kind: 'teamCredential' as const, teamId: 'team-1', resourceId: 'team-resource-1', resourceRevision: 0 };
const teamPayload = {
    v: 1 as const,
    domain: 'happier.team-credential-direct-material' as const,
    homeServerIdentityId: issuer.homeId,
    teamId: 'team-1',
    resourceId: 'team-resource-1',
    resourceRevision: 0,
    recipientAccountId: issuer.accountId,
    sourceMember: { kind: 'connected_account' as const, service: { pluginId: 'happier.provider', localId: 'claude' },
        connectedAccountId: 'source-account-1' },
    sourceVersion: 'source-version-1',
    material: { kind: 'qualified_connected_account' as const, credential: { v: 1 as const, values: { token: 'team-sentinel' } },
        configuration: null, authenticationModeId: 'api-key' },
};

describe('Session-scoped Machine secret grants', () => {
    it('opens only for the exact Session it names on the admitted installation', async () => {
        const installation = await recipientKeys();
        const subject = subjectFor('session-a', savedSecret);
        const grant = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, subject, installationXWingPublicKey: installation.publicKey,
            content: { kind: 'savedSecret', value: 'session-a-sentinel' }, randomBytes: random });
        expect(JSON.stringify(grant)).not.toContain('session-a-sentinel');
        const reader = { ...recipientIds, installationXWingSeed: installation.seed };
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-a', grant }))
            .toEqual({ kind: 'savedSecret', value: 'session-a-sentinel' });
        // A second Session on the same installation cannot read the first Session's grant.
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-b', grant })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-b', grant: { ...grant, sessionId: 'session-b' } }))
            .toBeNull();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-a',
            grant: { ...grant, credential: { ...savedSecret, resourceRevision: 5 } } })).toBeNull();
        // Delivered in the place of another secret of the same Session.
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-a',
            grant: { ...grant, credential: { ...savedSecret, resourceId: 'another-secret' } } })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-a', installationId: 'replacement', grant }))
            .toBeNull();
        const other = await recipientKeys();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-a', installationXWingSeed: other.seed, grant }))
            .toBeNull();
    });

    it.each([
        [savedSecret, { kind: 'savedSecret' as const, value: 'member-value' }],
        [connected, { kind: 'connectedService' as const, authenticationModeId: 'token', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            payload: { v: 1 as const, values: { token: 'member-value' } } }],
        [teamCredential, { kind: 'teamCredential' as const, payload: teamPayload }],
    ])("opens an encrypted Session's grant only with that Session's own key ($kind)", async (credential, content) => {
        const cipher = (key: Uint8Array) => ({
            seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
            open: async (sealed: string) => await openSessionDataKeyBundleV0(decodeBase64(sealed), key),
        });
        const installation = await recipientKeys();
        const sessionCipher = cipher(random(32));
        const seal = (sealedWith: typeof sessionCipher | null) => sealMachineSessionSecretGrantV1({ issuer, sessionCipher: sealedWith,
            subject: subjectFor('session-a', credential), installationXWingPublicKey: installation.publicKey, content, randomBytes: random });
        const open = async (grant: Awaited<ReturnType<typeof seal>>, openedWith: typeof sessionCipher | null) =>
            await openMachineSessionSecretGrantV1({ issuer, ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed,
                grant, sessionCipher: openedWith });
        const grant = await seal(sessionCipher);
        expect(await open(grant, sessionCipher)).toEqual(content);
        expect(await open(grant, cipher(random(32)))).toBeNull();
        expect(await open(grant, null)).toBeNull();
        // Sealed to the right installation, with nothing of the Session's key inside.
        expect(await open(await seal(null), sessionCipher)).toBeNull();
        expect(await open(await seal(cipher(random(32))), sessionCipher)).toBeNull();
    });

    it("keeps the person's Project apart from what else the start brought", async () => {
        const installation = await recipientKeys();
        const project = { rows: { workspaceRefs: [] }, secrets: { TOKEN: 'project-sentinel' } };
        const seal = (kind: 'startProject' | 'startEnvironment') => sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer,
            subject: subjectFor('session-a', { kind }), installationXWingPublicKey: installation.publicKey,
            content: kind === 'startProject' ? { kind, project } : { kind, values: { TOKEN: 'typed' } }, randomBytes: random });
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed, sessionCipher: null, issuer };
        const [own, environment] = [await seal('startProject'), await seal('startEnvironment')];
        expect(JSON.stringify(own)).not.toContain('project-sentinel');
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant: own })).toEqual({ kind: 'startProject', project });
        // Neither opens under the other's name.
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant: { ...own, credential: environment.credential } })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant: { ...environment, credential: own.credential } })).toBeNull();
        expect(machineSecretGrantSubjectKey(subjectFor('session-a', { kind: 'startProject' })))
            .not.toBe(machineSecretGrantSubjectKey(subjectFor('session-a', { kind: 'startEnvironment' })));
    });

    it('opens a late Project only for its selected checkout and the Session key', async () => {
        const installation = await recipientKeys();
        const key = random(32);
        const sessionCipher = {
            seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
            open: async (sealed: string) => await openSessionDataKeyBundleV0(decodeBase64(sealed), key),
        };
        const workspaceRef = { kind: 'workspace-ref' as const, id: 'guest-workspace', serverId: 'home' };
        const credential = { kind: 'startProject' as const, workspaceRef };
        const subject = subjectFor('session-a', credential);
        const project = { rows: { workspaceRefs: [{ id: workspaceRef.id, serverId: workspaceRef.serverId,
            machineId: recipientIds.machineId, rootPath: '/work/guest-project', createdAtMs: 1 }] }, secrets: { DATABASE: 'guest-value' } };
        const content = { kind: 'startProject' as const, project };
        const seal = (cipher: typeof sessionCipher | null) => sealMachineSessionSecretGrantV1({ issuer, subject, sessionCipher: cipher,
            installationXWingPublicKey: installation.publicKey, content, randomBytes: random });
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed, sessionCipher, issuer };
        const grant = await seal(sessionCipher);
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant })).toEqual(content);
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant: await seal(null) })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant: { ...grant, credential: {
            ...credential, workspaceRef: { ...workspaceRef, id: 'different-workspace' },
        } } })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant: { ...grant, credential: { kind: 'startProject' } } })).toBeNull();
    });

    it("opens a Discussion's key only for the Session, installation and Discussion it names, with the Session's key", async () => {
        const installation = await recipientKeys();
        const cipher = (key: Uint8Array) => ({
            seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
            open: async (sealed: string) => await openSessionDataKeyBundleV0(decodeBase64(sealed), key),
        });
        const sessionCipher = cipher(random(32));
        const credential = { kind: 'discussion' as const, discussionId: 'discussion-a' };
        const content = { kind: 'discussion' as const, dataKey: encodeBase64(random(32)) };
        const seal = (sealedWith: typeof sessionCipher | null) => sealMachineSessionSecretGrantV1({ issuer, sessionCipher: sealedWith,
            subject: subjectFor('session-a', credential), installationXWingPublicKey: installation.publicKey, content, randomBytes: random });
        const grant = await seal(sessionCipher);
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed, sessionCipher, issuer };
        expect(JSON.stringify(grant)).not.toContain(content.dataKey);
        expect(await openMachineSessionSecretGrantV1({ ...reader, grant })).toEqual(content);
        for (const wrong of [
            { sessionId: 'session-b', grant: { ...grant, sessionId: 'session-b' } },
            { installationId: 'replacement', grant: { ...grant, installationId: 'replacement' } },
            { grant: { ...grant, credential: { ...credential, discussionId: 'discussion-b' } } },
            { grant, sessionCipher: cipher(random(32)) },
            { grant, sessionCipher: null },
        ]) expect(await openMachineSessionSecretGrantV1({ ...reader, ...wrong })).toBeNull();
        // The key of an encrypted Discussion never leaves without the Session's own key around it.
        await expect(seal(null)).rejects.toThrow();
    });

    it('opens only on the Home and for the issuing Account it was sealed under', async () => {
        const installation = await recipientKeys();
        const subject = subjectFor('session-a', connected);
        const content = { kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            payload: { v: 1 as const, values: { refresh_token: 'r' } } };
        const grant = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, subject, installationXWingPublicKey: installation.publicKey,
            content, randomBytes: random });
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed, grant };
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader })).toEqual(content);
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer: { ...issuer, homeId: 'srv_otherHome' }, ...reader })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer: { ...issuer, accountId: 'account-other' }, ...reader })).toBeNull();
    });

    it('delivers one Team direct credential for its exact Team resource revision and Session', async () => {
        const installation = await recipientKeys();
        const subject = subjectFor('session-a', teamCredential);
        const content = { kind: 'teamCredential' as const, payload: teamPayload };
        const grant = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, subject, installationXWingPublicKey: installation.publicKey,
            content, randomBytes: random });
        expect(JSON.stringify(grant)).not.toContain('team-sentinel');
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed };
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, grant })).toEqual(content);
        const envelope = readTeamConnectedAccountSessionGrantEnvelopeV1(grant.sealedContent);
        expect(envelope?.sourceMemberKey).toBe(computeTeamCredentialSourceMemberKeyV1(teamPayload.sourceMember));
        if (!envelope) throw new Error('Expected the Team source member envelope');
        const otherMemberKey = computeTeamCredentialSourceMemberKeyV1({
            ...teamPayload.sourceMember, connectedAccountId: 'source-account-2',
        });
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, grant: {
            ...grant, sealedContent: JSON.stringify({ ...envelope, sourceMemberKey: otherMemberKey }),
        } })).toBeNull();
        // A newer revision, another resource or another Team is a different subject the Machine cannot read.
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader,
            grant: { ...grant, credential: { ...teamCredential, resourceRevision: 1 } } })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader,
            grant: { ...grant, credential: { ...teamCredential, teamId: 'team-2' } } })).toBeNull();
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, sessionId: 'session-b', grant })).toBeNull();
    });

    it('opens still-current Team material under a fresh Session grant revision and refuses a different Team or resource', async () => {
        const installation = await recipientKeys();
        const credential = { ...teamCredential, resourceRevision: 1 };
        const seal = (payload: typeof teamPayload) => sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer,
            subject: subjectFor('session-a', credential), installationXWingPublicKey: installation.publicKey,
            content: { kind: 'teamCredential', payload }, randomBytes: random });
        const grant = await seal(teamPayload);
        const reader = { ...recipientIds, sessionId: 'session-a', installationXWingSeed: installation.seed };
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader, grant }))
            .toEqual({ kind: 'teamCredential', payload: teamPayload });
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...reader,
            grant: { ...grant, credential: teamCredential } })).toBeNull();
        await expect(seal({ ...teamPayload, resourceId: 'team-resource-2' })).rejects.toThrow();
        await expect(seal({ ...teamPayload, teamId: 'team-2' })).rejects.toThrow();
    });

    it('keys a Team credential apart from a Saved Secret with the same resource id', () => {
        const team = machineSecretGrantSubjectKey(subjectFor('session-a', teamCredential));
        expect(machineSecretGrantSubjectKey(subjectFor('session-a', { kind: 'savedSecret', resourceId: 'team-resource-1',
            resourceRevision: 1 }))).not.toBe(team);
        expect(machineSecretGrantSubjectKey(subjectFor('session-a', { ...teamCredential, resourceRevision: 1 }))).not.toBe(team);
        expect(machineSecretGrantSubjectKey(subjectFor('session-a', { ...teamCredential, teamId: 'team-2' }))).not.toBe(team);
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
        const grant = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, subject: subjectFor('session-a', connected),
            installationXWingPublicKey: installation.publicKey, content, randomBytes: random });
        expect(await openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...recipientIds, sessionId: 'session-a',
            installationXWingSeed: installation.seed, grant })).toEqual(content);
        await expect(sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, subject: subjectFor('session-a', savedSecret),
            installationXWingPublicKey: installation.publicKey, content, randomBytes: random })).rejects.toThrow();
    });

    it('carries the files of the chosen Skills in a grant of their own, once per Session', async () => {
        const installation = await recipientKeys();
        const startSkills = { kind: 'startSkills' as const };
        const content = { ...startSkills, skills: [{ skillId: 'library', files: [
            { path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: 'LS0t' }] }] };
        const subject = subjectFor('session-a', startSkills);
        const grant = await sealMachineSessionSecretGrantV1({ sessionCipher: null, issuer, subject,
            installationXWingPublicKey: installation.publicKey, content, randomBytes: random });
        const open = (sessionId: string) => openMachineSessionSecretGrantV1({ sessionCipher: null, issuer, ...recipientIds, sessionId,
            installationXWingSeed: installation.seed, grant });
        expect(await open('session-a')).toEqual(content);
        expect(await open('session-b')).toBeNull();
        expect(machineSecretGrantSubjectKey(subject)).not.toBe(machineSecretGrantSubjectKey(subjectFor('session-a', { kind: 'startEnvironment' })));
    });
});
