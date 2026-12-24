import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountIdentityDigest,
} from '../../sources/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { openReleasedDatabase, type EmbeddedProvider, type ReleasedDatabase } from './releasedUpgrade.testkit';

const SERVER_V021_CREDENTIAL_VECTORS = {
    'openai-codex': {
        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        serviceDigest: 'a8d53eff624b4a3b71570b0367fc4738a8ea4dc5f3018bbc501f281dad087bea',
        identityDigest: 'e322e4ed7ad719f14b6656dfe428decaf5dc9674bdbc165c797d3977ceb7d6e6',
        defaultAuthenticationModeId: 'oauth',
        authenticationModeByCredentialKind: { oauth: 'oauth' },
    },
    openai: {
        service: { pluginId: 'happier.voice.openai', localId: 'openai' },
        serviceDigest: 'ec3a0fd63cbee7f50c3e2977fc882d6183379e6392b5d51b3efa390cc53f7c9b',
        identityDigest: '83b9efc38d3798baec60a90bc6fdaf887ce992e737f4687d89c72acd6ec0107b',
        defaultAuthenticationModeId: 'api-key',
        authenticationModeByCredentialKind: { token: 'api-key' },
    },
    anthropic: {
        service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
        serviceDigest: '749d2df955d1d61572285abffa1d2324101c1433c355946eba65bb121a63987a',
        identityDigest: 'c5cf52f28c8133be6d08824ce720e369df6330c6aa490ddbc113be37a04b711e',
        defaultAuthenticationModeId: 'api-key',
        authenticationModeByCredentialKind: { token: 'api-key' },
    },
    'claude-subscription': {
        service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
        serviceDigest: '40a8a0ad2615b95f046a13632ac3d0aae5da32ef634dd11053ecad6e1884675e',
        identityDigest: '5665eb4390f0b796be2e655e455e123a9197003b03151b396fab5f6cb6d3d9db',
        defaultAuthenticationModeId: 'setup-token',
        authenticationModeByCredentialKind: { oauth: 'oauth', token: 'setup-token' },
    },
    gemini: {
        service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
        serviceDigest: '38b3ec1a4e87b7ce2a5bd41838eb0e5155170df35d937709d8db4836442f9e23',
        identityDigest: '540236a992365b18e9c560fa281852a5a70e42a4c76c77ed7be460ac0a6f1f86',
        defaultAuthenticationModeId: 'api-key',
        authenticationModeByCredentialKind: {
            oauth: 'legacy-oauth-unsupported',
            token: 'api-key',
        },
    },
} as const;
const PROSPECTIVE_REMOTE_CREDENTIAL_VECTORS = {
    github: {
        service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
        serviceDigest: 'bafdd80f57f752d0867fef33b99a3750286f07a2c2dc4896c3b7f7bb7c707ebd',
        identityDigest: '84d661cc1ac10b954399ffb8a470834a35cda24a5d4c579262efccd41a4ebf68',
        defaultAuthenticationModeId: 'fine-grained-pat',
        authenticationModeByCredentialKind: { token: 'fine-grained-pat' },
    },
} as const;
const DEV_PREACTIVATION_CREDENTIAL_VECTORS = {
    bitbucket: {
        service: { pluginId: 'happier.scm.forge.bitbucket', localId: 'bitbucket-account' },
        serviceDigest: '4b276e5f5b66a036ede597b0926d7f7991772bfe891698b76fd7be0e52fa2616',
        identityDigest: '6b07d92ad31e3b77c5cf2988646293dee2d378bf7230ec02d17afb839fbf67da',
        defaultAuthenticationModeId: 'manual',
        authenticationModeByCredentialKind: { token: 'manual' },
    },
} as const;
const FROZEN_ACTIVATION_CREDENTIAL_VECTORS = {
    ...SERVER_V021_CREDENTIAL_VECTORS,
    ...PROSPECTIVE_REMOTE_CREDENTIAL_VECTORS,
    ...DEV_PREACTIVATION_CREDENTIAL_VECTORS,
} as const;
type FrozenCredentialId = keyof typeof FROZEN_ACTIVATION_CREDENTIAL_VECTORS;
function serviceDigest(pluginId: string, localId: string): string {
    return createHash('sha256')
        .update(JSON.stringify(['service', pluginId, localId]))
        .digest('hex');
}

function identityDigest(
    kind: 'account' | 'group',
    pluginId: string,
    localId: string,
    localIdentity: string,
): string {
    const service = { pluginId, localId };
    return kind === 'account'
        ? createQualifiedConnectedAccountIdentityDigest({
            service,
            accountId: localIdentity,
        })
        : createQualifiedConnectedAccountGroupDigest({
            service,
            groupId: localIdentity,
        });
}

function expectedLegacyAuthenticationMode(
    legacyServiceId: FrozenCredentialId,
    credentialKind?: 'oauth' | 'token' | null,
): string {
    const vector = FROZEN_ACTIVATION_CREDENTIAL_VECTORS[legacyServiceId];
    if (!credentialKind) return vector.defaultAuthenticationModeId;
    const authenticationModeId = (
        vector.authenticationModeByCredentialKind as Partial<
            Record<'oauth' | 'token', string>
        >
    )[credentialKind];
    if (!authenticationModeId) {
        throw new Error(`Unsupported ${legacyServiceId} ${credentialKind} vector`);
    }
    return authenticationModeId;
}

type Credential = Readonly<{ id: string; vendor: string; profileId: string; token: string; kind: string | null }>;

async function openWithCredentials(provider: EmbeddedProvider, credentials: readonly Credential[]): Promise<ReleasedDatabase> {
    const db = await openReleasedDatabase(provider);
    await db.execute(`INSERT INTO "Account" ("id","publicKey","updatedAt") VALUES ('account-1','account-1',CURRENT_TIMESTAMP)`);
    for (const { id, vendor, profileId, token, kind } of credentials) {
        await db.execute(`INSERT INTO "ServiceAccountToken" ("id","accountId","vendor","profileId","token","metadata","updatedAt")
            VALUES ('${id}','account-1','${vendor}','${profileId}',${provider === 'sqlite' ? `X'${token}'` : `decode('${token}','hex')`},
                ${kind ? `'${JSON.stringify({ v: 2, kind })}'` : 'NULL'},CURRENT_TIMESTAMP)`);
    }
    return db;
}

const codexCredential: Credential = { id: 'credential-1', vendor: 'openai-codex', profileId: 'work', token: '01', kind: 'oauth' };
const insertGroup = (db: ReleasedDatabase, vendor: string, activeProfileId: string | null) => db.execute(`
    INSERT INTO "ConnectedServiceAuthGroup" ("id","accountId","vendor","groupId","policyJson","activeProfileId","updatedAt")
    VALUES ('group-1','account-1','${vendor}','primary','{}',${activeProfileId ? `'${activeProfileId}'` : 'NULL'},CURRENT_TIMESTAMP)`);
const insertMember = (db: ReleasedDatabase) => db.execute(`
    INSERT INTO "ConnectedServiceAuthGroupMember" ("id","groupDbId","accountId","vendor","groupId","profileId","updatedAt")
    VALUES ('member-1','group-1','account-1','openai-codex','primary','work',CURRENT_TIMESTAMP)`);

describe.each(['sqlite', 'postgres'] as const)('released connected accounts on %s', (provider) => {
    it('keeps every released credential, group member and usage source under its qualified identity', async () => {
        const credentials: Credential[] = Object.entries(FROZEN_ACTIVATION_CREDENTIAL_VECTORS).flatMap(([vendor, vector]) =>
            [...Object.keys(vector.authenticationModeByCredentialKind), null].map((kind, index) => ({
                id: `${vendor}-${kind ?? 'unknown'}`, vendor, profileId: `${kind ?? 'unknown'}-profile`, token: `0${index + 1}`, kind,
            })));
        const db = await openWithCredentials(provider, [codexCredential, ...credentials]);
        try {
            await insertGroup(db, 'openai-codex', 'work');
            await insertMember(db);
            await db.execute(`
                INSERT INTO "ProviderAccountUsageRecord" ("id","accountId","providerId","recordId","accountSubjectId","subjectKind",
                    "quotaScope","quotaScopeIdKey","recordKeyJson","payloadMode","status","updatedAt")
                    VALUES ('usage-1','account-1','openai-codex','usage-record-1','subject','account','account','','{}','plain','available',CURRENT_TIMESTAMP);
                INSERT INTO "ConnectedServiceUsageSource" ("id","accountId","serviceId","profileId","sourceKey","providerAccountUsageRecordId","bindingKind","updatedAt")
                    VALUES ('source-1','account-1','openai-codex','work','source-1','usage-record-1','profile',CURRENT_TIMESTAMP);`);

            await db.upgrade();

            const rows = await db.query(`SELECT "id","vendor","profileId","token","service_plugin_id","service_local_id","qualified_service_digest",
                "connected_account_id","qualified_identity_digest","authentication_mode_id" FROM "ServiceAccountToken"`);
            expect(rows).toHaveLength(credentials.length + 1);
            for (const credential of credentials) {
                const vector = FROZEN_ACTIVATION_CREDENTIAL_VECTORS[credential.vendor as FrozenCredentialId];
                const row = rows.find(candidate => candidate.id === credential.id)!;
                expect(identityDigest('account', vector.service.pluginId, vector.service.localId, `${credential.vendor}-profile`)).toBe(vector.identityDigest);
                expect({ ...row, token: Buffer.from(row.token as Uint8Array).toString('hex') }, credential.id).toEqual({
                    id: credential.id, vendor: credential.vendor, profileId: credential.profileId, token: credential.token,
                    service_plugin_id: vector.service.pluginId, service_local_id: vector.service.localId,
                    qualified_service_digest: vector.serviceDigest, connected_account_id: credential.profileId,
                    qualified_identity_digest: identityDigest('account', vector.service.pluginId, vector.service.localId, credential.profileId),
                    authentication_mode_id: expectedLegacyAuthenticationMode(credential.vendor as FrozenCredentialId, credential.kind as 'oauth' | 'token' | null),
                });
            }
            const codexService = serviceDigest('happier.agent.codex', 'openai-codex');
            const codexIdentity = identityDigest('account', 'happier.agent.codex', 'openai-codex', 'work');
            expect(await db.query(`SELECT member."credential_id",member."qualified_service_digest",member."qualified_group_digest",
                    member."qualified_identity_digest",auth_group."active_connected_account_id"
                FROM "ConnectedServiceAuthGroupMember" member JOIN "ConnectedServiceAuthGroup" auth_group ON auth_group."id"=member."groupDbId"`)).toEqual([{
                credential_id: 'credential-1', qualified_service_digest: codexService,
                qualified_group_digest: identityDigest('group', 'happier.agent.codex', 'openai-codex', 'primary'),
                qualified_identity_digest: codexIdentity, active_connected_account_id: 'work',
            }]);
            expect(await db.query(`SELECT "credential_id","qualified_service_digest","connected_account_id","qualified_identity_digest"
                FROM "ConnectedServiceUsageSource"`)).toEqual([{
                credential_id: 'credential-1', qualified_service_digest: codexService,
                connected_account_id: 'work', qualified_identity_digest: codexIdentity,
            }]);
            // A group never takes in the credential of another service.
            await expect(db.execute(`INSERT INTO "ConnectedServiceAuthGroupMember" ("id","groupDbId","accountId","credential_id",
                    "qualified_service_digest","qualified_group_digest","qualified_identity_digest","updatedAt")
                VALUES ('cross-service','group-1','account-1','openai-token','${codexService}',
                    '${identityDigest('group', 'happier.agent.codex', 'openai-codex', 'primary')}',
                    '${identityDigest('account', 'happier.voice.openai', 'openai', 'token-profile')}',CURRENT_TIMESTAMP)`)).rejects.toThrow();
        } finally {
            await db.close();
        }
    }, 60_000);

    it('keeps an account of every released service whose sign-in kind 0.3 no longer supports, and says so', async () => {
        const credentials: Credential[] = [
            ['openai', 'oauth'], ['anthropic', 'oauth'], ['github', 'oauth'], ['bitbucket', 'oauth'], ['openai-codex', 'token'],
            ['antigravity', 'token'], ['antigravity', 'oauth'],
        ].map(([vendor, kind]) => ({ id: `${vendor}-${kind}`, vendor: vendor!, profileId: kind!, token: '01', kind: kind! }));
        const db = await openWithCredentials(provider, credentials);
        try {
            await db.upgrade();
            expect(await db.query('SELECT "id","authentication_mode_id" AS "mode" FROM "ServiceAccountToken" ORDER BY "id"')).toEqual([
                { id: 'anthropic-oauth', mode: 'legacy-oauth-unsupported' },
                { id: 'antigravity-oauth', mode: 'oauth-personal' },
                { id: 'antigravity-token', mode: 'legacy-token-unsupported' },
                { id: 'bitbucket-oauth', mode: 'legacy-oauth-unsupported' },
                { id: 'github-oauth', mode: 'legacy-oauth-unsupported' },
                { id: 'openai-codex-token', mode: 'legacy-token-unsupported' },
                { id: 'openai-oauth', mode: 'legacy-oauth-unsupported' },
            ]);
        } finally {
            await db.close();
        }
    }, 60_000);

    it.each([[true, 'work'], [false, null]])('moves a group on from an active account it lost (next member enabled: %s)', async (enabled, active) => {
        const db = await openWithCredentials(provider, [codexCredential]);
        try {
            await insertGroup(db, 'openai-codex', 'removed');
            await insertMember(db);
            await db.execute(`UPDATE "ConnectedServiceAuthGroupMember" SET "enabled" = ${enabled}`);
            await db.upgrade();
            expect(await db.query('SELECT "active_connected_account_id" AS "active" FROM "ConnectedServiceAuthGroup"')).toEqual([{ active }]);
        } finally {
            await db.close();
        }
    }, 60_000);

    it.each<[string, RegExp, Credential, ((db: ReleasedDatabase) => Promise<void>)?]>([
        ['an unknown service', /service or sign-in kind this version does not know/, { ...codexCredential, vendor: 'unknown-service' }],
        ['an unknown credential kind', /service or sign-in kind this version does not know/, { ...codexCredential, vendor: 'claude-subscription', kind: 'future-kind' }],
        ['a member of another service than its group', /do not fit together/, codexCredential, async db => { await insertGroup(db, 'openai', null); await insertMember(db); }],
    ])('refuses before the first change when it finds %s', async (_name, sentence, credential, prepare) => {
        const db = await openWithCredentials(provider, [credential]);
        try {
            await prepare?.(db);
            const read = () => Promise.all([
                ...['ServiceAccountToken', 'ConnectedServiceAuthGroup', 'ConnectedServiceAuthGroupMember'].map(table => `SELECT * FROM "${table}"`),
                provider === 'sqlite' ? 'SELECT "name","sql" FROM sqlite_master ORDER BY "name"'
                    : 'SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY 1, 2',
            ].map(sql => db.query(sql)));
            const before = await read();
            await expect(db.upgrade()).rejects.toThrow(sentence);
            expect(await read()).toEqual(before);
        } finally {
            await db.close();
        }
    }, 60_000);
});
