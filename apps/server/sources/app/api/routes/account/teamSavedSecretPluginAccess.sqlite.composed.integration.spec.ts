import { expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    formatSharedSavedSecretRefV1,
    type MachineInstallationIdentityV1,
    type PluginMachineMaterializationRefV1,
} from '@happier-dev/protocol';

import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { registerPluginPermissionGrantRoutes } from '@/app/plugins/permissions/routes';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';

import { registerAccountEncryptionRoutes } from './registerAccountEncryptionRoutes';
import { registerSavedSecretResourceRoutes } from './registerSavedSecretResourceRoutes';

const serverIdentityId = 'srv_teamSavedSecretPlugin';
const caller = {
    pluginId: 'acme.voice',
    machineId: 'member-laptop',
    materializationId: 'member-voice-install',
} satisfies PluginMachineMaterializationRefV1;

async function installMemberPlugin(accountId: string): Promise<MachineInstallationIdentityV1> {
    const keyPair = tweetnacl.sign.keyPair();
    const installationId = 'member-installation';
    await createTrustedMachineInstallation({ accountId, machineId: caller.machineId, installationId, keyPair });
    const availability = createPluginAvailabilityOperations({ resolveServerIdentityId: async () => serverIdentityId });
    const version = '1.0.0';
    const archiveDigestSha256 = `sha256:${'a'.repeat(64)}`;
    await availability.publishRelease({
        accountId,
        input: {
            sourceClass: 'registryPackage',
            facts: {
                ref: { pluginId: caller.pluginId, version },
                archiveDigestSha256,
                normalizedManifest: {
                    schemaVersion: 2,
                    id: caller.pluginId,
                    version,
                    displayName: 'Speech',
                    engines: { happier: '^1.0.0' },
                    runtime: { apiVersion: 1 },
                    contributes: {},
                },
                collectionContracts: [],
                uiSlots: [],
                packageAssetArchive: { archiveDigestSha256, resources: [] },
            },
        },
    });
    await availability.reportMaterializations({
        accountId,
        publisherMachineId: caller.machineId,
        input: {
            expectedRevision: null,
            snapshot: {
                serverIdentityId,
                machineId: caller.machineId,
                materializations: [{
                    ...caller,
                    serverIdentityId,
                    version,
                    sourceClass: 'registryPackage',
                    portableRelease: true,
                    archiveDigestSha256,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: 'trusted',
                    observedAt: Date.now(),
                }],
            },
        },
    });
    return {
        version: 1,
        installationId,
        createdAt: Date.now(),
        publicKey: Buffer.from(keyPair.publicKey).toString('base64url'),
        privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
    };
}

type CliVoiceFixture = {
    withTeamSavedSecretPlugin<T>(input: Readonly<{
        baseUrl: string;
        token: string;
        secretRef: string;
        caller: PluginMachineMaterializationRefV1;
        installation: MachineInstallationIdentityV1;
    }>, run: (plugin: {
        readRaw(): Promise<unknown>;
        requestGrant(): Promise<string>;
    }) => Promise<T>): Promise<T>;
};

async function loadCliVoiceFixture(specifier: string): Promise<CliVoiceFixture> {
    // Vitest loads the real CLI workspace without importing it into the server's build.
    return import(specifier) as Promise<CliVoiceFixture>;
}

it('requires the custodian’s Team value share alongside the member’s Voice plugin grant', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-team-saved-secret-plugin-',
        env: {
            HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_SERVER_IDENTITY_ID: serverIdentityId,
        },
        initAuth: true,
        initEncrypt: true,
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Speech Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const resourceId = 'speech-team-value';
        const value = 'fixture-voice-value';
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id,
            resourceId,
            displayName: 'Speech key',
            kind: 'apiKey',
            encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Speech key', kind: 'apiKey', value } },
        }))).toMatchObject({ ok: true, value: { revision: 1 } });
        const installation = await installMemberPlugin(member.id);
        const signIn = (id: string) => auth.createToken(id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const ownerToken = await signIn(owner.id);
        const memberToken = await signIn(member.id);
        registerAccountEncryptionRoutes(app);
        registerSavedSecretResourceRoutes(app);
        registerPluginPermissionGrantRoutes(app);
        const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const setTeamShare = (expectedRevision: number, teamGrants: string[], token = ownerToken) => app.inject({
            method: 'POST',
            url: homeDomainActionPathForMethod('secrets.shared.grants.set', 'POST'),
            headers: { authorization: `Bearer ${token}` },
            payload: { resourceId, expectedRevision, accountGrants: [], teamGrants, groupGrants: [] },
        });
        const { withTeamSavedSecretPlugin } = await loadCliVoiceFixture(
            '../../../../../../cli/src/plugins/runtime/credentials/teamSavedSecretPluginAccess.testkit',
        );
        await withTeamSavedSecretPlugin({
            baseUrl, token: memberToken, secretRef: formatSharedSavedSecretRefV1(resourceId), caller, installation,
        }, async plugin => {
            const unavailable = { code: 'plugin_voice_credential_access_unavailable' };
            const memberShare = await setTeamShare(1, [team.id], memberToken);
            expect(memberShare.json()).toEqual({ error: 'resource_not_found' });
            await expect(plugin.readRaw()).rejects.toMatchObject(unavailable);

            const shared = await setTeamShare(1, [team.id]);
            expect(shared.statusCode, shared.body).toBe(200);
            await expect(plugin.readRaw()).rejects.toMatchObject(unavailable);

            const requestId = await plugin.requestGrant();
            const granted = await app.inject({
                method: 'POST',
                url: '/v1/plugins/permissions/grants/grant',
                headers: { authorization: `Bearer ${memberToken}` },
                payload: { requestId },
            });
            expect(granted.statusCode, granted.body).toBe(200);
            expect(granted.json().grant).toMatchObject({ accountId: member.id, grantedByUserId: member.id });
            await expect(plugin.readRaw()).resolves.toEqual({ kind: 'environment', env: { VOICE_TOKEN: value } });

            const withdrawn = await setTeamShare(2, []);
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            await expect(plugin.readRaw()).rejects.toMatchObject(unavailable);
        });
    } finally {
        await app.close();
        await harness.close();
    }
}, 180_000);
