import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decryptWithDataKey, encryptWithDataKey } from '../../../cli/src/api/encryption';

import { createQualifiedConnectedAccountGroupDigest, createQualifiedConnectedAccountIdentityDigest } from '../../sources/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { listAllQualifiedConnectedAccountGroupsInTx, readQualifiedConnectedAccountGroupSourceSnapshotInTx } from '../../sources/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository';
import { readQualifiedConnectedServiceCredential } from '../../sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createSignedAccountContentBinding } from '../../sources/testkit/accountEncryption';
import { createDbMaintenanceClient, type PrismaClientType } from '../../sources/storage/prisma';
import { runPostgresMigrationDeploy } from '../migrate.full.deploy';
import { runMysqlMigrationDeployMain } from '../migrate.mysql.deploy';
import { runSqliteMigrationDeploy } from '../migrate.sqlite.deploy';
import { applySqliteMigrations } from '../prismaMigrations';
import { runPrismaMigrateCli } from '../prismaMigrateCli';
import { assertOptionalDeploymentCreatorUpgrade, assertRetiredDeploymentContentUpgrade } from './deploymentStorage.testkit';
import released from '../migrationsConsistency.released.json';

type Provider = keyof typeof released.providers;
const serverRoot = join(import.meta.dirname, '../..');

function providerRoot(provider: Provider): string {
    return join(serverRoot, 'prisma', ...(provider === 'postgres' ? [] : [provider]));
}

async function listMigrations(provider: Provider): Promise<string[]> {
    return (await readdir(join(providerRoot(provider), 'migrations'), { withFileTypes: true }))
        .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

async function copyMigration(provider: Provider, stage: string, name: string): Promise<void> {
    await mkdir(join(stage, 'migrations', name));
    await copyFile(join(providerRoot(provider), 'migrations', name, 'migration.sql'), join(stage, 'migrations', name, 'migration.sql'));
}

async function stageMigrations(provider: Provider, stage: string, names: readonly string[]): Promise<void> {
    const source = providerRoot(provider);
    const migrations = join(stage, 'migrations');
    await mkdir(migrations);
    await copyFile(join(source, 'schema.prisma'), join(stage, 'schema.prisma'));
    await copyFile(join(source, 'migrations', 'migration_lock.toml'), join(migrations, 'migration_lock.toml'));
    for (const name of names) await copyMigration(provider, stage, name);
}

async function proveUpgrade(provider: Provider, client: PrismaClientType, deploy: () => Promise<unknown>): Promise<void> {
    const quote = (name: string) => provider === 'mysql' ? '`' + name + '`' : '"' + name + '"';
    const account = quote('Account');
    const session = quote('Session');
    const columns = (...names: string[]) => names.map(quote).join(', ');
    await client.$executeRawUnsafe(`INSERT INTO ${account} (${columns('id', 'publicKey', 'username', 'firstName', 'lastName', 'updatedAt')})
        VALUES ('released-owner', 'released-public-key', 'release_owner', '  Ada ', ' Lovelace  ', CURRENT_TIMESTAMP),
        ('released-empty', 'released-empty-key', NULL, NULL, NULL, CURRENT_TIMESTAMP),
        ('released-underscore', 'released-underscore-key', 'Old_Name', NULL, NULL, CURRENT_TIMESTAMP),
        ('released-hyphen', 'released-hyphen-key', 'old-name', NULL, NULL, CURRENT_TIMESTAMP),
        ('released-reserved', 'released-reserved-key', 'admin', NULL, NULL, CURRENT_TIMESTAMP)`);
    const bytes = (value: Uint8Array) => {
        const hex = Buffer.from(value).toString('hex');
        return provider === 'postgres' ? `decode('${hex}', 'hex')` : `X'${hex}'`;
    };
    const ownerBinding = createSignedAccountContentBinding();
    for (const [id, binding] of [['released-owner', ownerBinding], ['released-hyphen', createSignedAccountContentBinding()]] as const) {
        await client.$executeRawUnsafe(`UPDATE ${account} SET ${quote('publicKey')} = '${binding.publicKey}',
            ${quote('contentPublicKey')} = ${bytes(binding.contentPublicKey)},
            ${quote('contentPublicKeySig')} = ${bytes(binding.contentPublicKeySig)} WHERE ${quote('id')} = '${id}'`);
    }
    await client.$executeRawUnsafe(`INSERT INTO ${session} (${columns('id', 'accountId', 'tag', 'metadata', 'updatedAt')})
        VALUES ('released-session', 'released-owner', 'released-tag', 'released-metadata', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SessionSystemRecord')}
        (${columns('id', 'accountId', 'sessionId', 'namespace', 'kind', 'localId', 'content', 'updatedAt')})
        VALUES ('released-record', 'released-owner', 'released-session', 'fixture', 'note', 'one', '{"text":"retained record"}', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SupporterRecord')}
        (${columns('id', 'accountId', 'code', 'publicNameSource', 'discordUserId', 'updatedAt')})
        VALUES ('released-supporter', 'released-owner', 'supporter-code', 'custom', '123456789', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ContributorRecord')}
        (${columns('number', 'code', 'githubLogin', 'updatedAt')})
        VALUES (7, 'detached-contributor-code', 'original-contributor', CURRENT_TIMESTAMP)`);
    // 0.2.24 kept merged-pull-request grants in SupporterRecord: contributor-only ones, and one beside a purchase.
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SupporterRecord')}
        (${columns('id', 'accountId', 'code', 'number', 'kind', 'contributor', 'grantedAt', 'updatedAt')})
        VALUES ('legacy-attached', 'released-hyphen', 'legacy-attached-code', 40, 'contributor', TRUE, '2026-11-29 12:00:00', CURRENT_TIMESTAMP),
        ('legacy-detached', NULL, 'legacy-detached-code', 41, 'contributor', TRUE, '2026-11-29 13:00:00', CURRENT_TIMESTAMP),
        ('legacy-paid', NULL, 'legacy-paid-code', 42, 'supporter_once', TRUE, '2026-11-29 14:00:00', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ContributorRecord')}
        (${columns('number', 'accountId', 'updatedAt')}) VALUES (8, 'released-hyphen', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('AccountPushToken')}
        (${columns('id', 'accountId', 'token', 'androidActionPresentationV1', 'updatedAt')})
        VALUES ('released-push-token', 'released-owner', 'test-push-token', TRUE, CURRENT_TIMESTAMP)`);
    const token = bytes(Buffer.from('AQ=='));
    // The first stable Homes saved connected accounts without a revision; later ones stored it.
    const metadata = JSON.stringify({ v: 2, format: 'account_scoped_v1', kind: 'oauth' });
    const plainMetadata = JSON.stringify({ v: 3, storage: 'plain_json_v1', kind: 'oauth' });
    const revisionedMetadata = JSON.stringify({ v: 2, format: 'account_scoped_v1', kind: 'oauth',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz012345' });
    const laterMetadata = JSON.stringify({ v: 4, values: { scopes: [] } });
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ServiceAccountToken')}
        (${columns('id', 'accountId', 'vendor', 'profileId', 'token', 'metadata', 'updatedAt')})
        VALUES ('released-credential', 'released-owner', 'openai-codex', 'work', ${token}, '${metadata}', CURRENT_TIMESTAMP),
        ('released-case-credential', 'released-hyphen', 'openai-codex', 'Work',
            ${bytes(Buffer.from('Ag=='))}, '${metadata}', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ConnectedServiceAuthGroup')}
        (${columns('id', 'accountId', 'vendor', 'groupId', 'policyJson', 'activeProfileId', 'updatedAt')})
        VALUES ('released-group', 'released-owner', 'openai-codex', 'primary', '{}', 'work', CURRENT_TIMESTAMP),
        ('released-case-group', 'released-hyphen', 'openai-codex', 'Primary', '{}', 'Work', CURRENT_TIMESTAMP),
        ('released-work-group', 'released-owner', 'openai-codex', 'work', '{}', 'work', CURRENT_TIMESTAMP),
        ('released-case-work-group', 'released-hyphen', 'openai-codex', 'Work', '{}', 'Work', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ConnectedServiceAuthGroupMember')}
        (${columns('id', 'groupDbId', 'accountId', 'vendor', 'groupId', 'profileId', 'updatedAt')})
        VALUES ('released-member', 'released-group', 'released-owner', 'openai-codex', 'primary', 'work', CURRENT_TIMESTAMP),
        ('released-case-member', 'released-case-group', 'released-hyphen', 'openai-codex', 'Primary', 'Work', CURRENT_TIMESTAMP),
        ('released-work-member', 'released-work-group', 'released-owner', 'openai-codex', 'work', 'work', CURRENT_TIMESTAMP),
        ('released-case-work-member', 'released-case-work-group', 'released-hyphen', 'openai-codex', 'Work', 'Work', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ServiceAccountToken')}
        (${columns('id', 'accountId', 'vendor', 'profileId', 'token', 'metadata', 'updatedAt')})
        VALUES ('released-antigravity', 'released-owner', 'antigravity', 'work', ${token}, '${plainMetadata}', CURRENT_TIMESTAMP),
        ('released-openai', 'released-owner', 'openai', 'work', ${token}, '${revisionedMetadata}', CURRENT_TIMESTAMP),
        ('released-raw', 'released-owner', 'gemini', 'raw', ${token}, NULL, CURRENT_TIMESTAMP),
        ('released-v4', 'released-owner', 'gemini', 'later', ${token}, '${laterMetadata}', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('ConnectedServiceAuthGroup')}
        (${columns('id', 'accountId', 'vendor', 'groupId', 'policyJson', 'activeProfileId', 'updatedAt')})
        VALUES ('released-cleared-group', 'released-owner', 'openai', 'primary', '{}', 'removed', CURRENT_TIMESTAMP)`);
    // Sign-in state, plan and computer of a Home that has been in use.
    await client.$executeRawUnsafe(`UPDATE ${account} SET ${quote('signInEpoch')} = 3, ${quote('plan')} = 'pro', ${quote('planSource')} = 'manual',
        ${quote('planEndsAt')} = '2030-01-01 00:00:00' WHERE ${quote('id')} = 'released-owner'`);
    await client.$executeRawUnsafe(`UPDATE ${account} SET ${quote('plan')} = 'pro', ${quote('planSource')} = 'polar' WHERE ${quote('id')} = 'released-hyphen'`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('Machine')} (${columns('id', 'accountId', 'metadata', 'updatedAt')})
        VALUES ('released-machine', 'released-owner', '{}', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('TerminalAuthRequest')} (${columns('id', 'publicKey', 'response', 'responseAccountId', 'updatedAt')})
        VALUES ('released-open', 'terminal-open', NULL, NULL, CURRENT_TIMESTAMP),
        ('released-answered', 'terminal-answered', 'answer', 'released-owner', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('AccountAuthRequest')} (${columns('id', 'publicKey', 'response', 'responseAccountId', 'updatedAt')})
        VALUES ('released-answered', 'account-answered', 'answer', 'released-owner', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('AuthPairingSession')} (${columns('id', 'accountId', 'secretHash', 'expiresAt', 'updatedAt')})
        VALUES ('released-pairing', 'released-owner', 'hash', '2030-01-01 00:00:00', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${session} (${columns('id', 'accountId', 'tag', 'metadata', 'cloudCopyLeftAt', 'updatedAt')})
        VALUES ('released-linked', 'released-owner', 'direct:v1:linked', '{}', NULL, CURRENT_TIMESTAMP),
        ('released-left', 'released-owner', 'left', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`);
    // Conversations linked in 0.2: only opened, copy removed later, taken over and read, taken over and partly read.
    await client.$executeRawUnsafe(`INSERT INTO ${session} (${columns('id', 'accountId', 'tag', 'metadata', 'seq', 'lastViewedSessionSeq', 'unreadSince', 'cloudCopyLeftAt', 'updatedAt')})
        VALUES ('released-linked-left', 'released-owner', 'direct:v1:linked-left', '{}', 4, 4, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ('released-linked-read', 'released-owner', 'direct:v1:linked-read', '{}', 2, 2, NULL, NULL, CURRENT_TIMESTAMP),
        ('released-linked-unread', 'released-owner', 'direct:v1:linked-unread', '{}', 2, 1, '2026-08-27 10:00:00', NULL, CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SessionMessage')} (${columns('id', 'sessionId', 'seq', 'content', 'updatedAt')})
        VALUES ('released-read-1', 'released-linked-read', 1, '{}', CURRENT_TIMESTAMP), ('released-read-2', 'released-linked-read', 2, '{}', CURRENT_TIMESTAMP),
        ('released-unread-1', 'released-linked-unread', 1, '{}', CURRENT_TIMESTAMP), ('released-unread-2', 'released-linked-unread', 2, '{}', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SessionPendingMessage')} (${columns('id', 'sessionId', 'localId', 'content', 'requestedAction', 'position', 'updatedAt')})
        VALUES ('released-waiting-linked', 'released-linked', 'waiting', '{}', '{}', 1, CURRENT_TIMESTAMP),
        ('released-waiting-read', 'released-linked-read', 'waiting', '{}', '{}', 1, CURRENT_TIMESTAMP)`);
    const key = (hex: string) => provider === 'postgres' ? `decode('${hex}', 'hex')` : `X'${hex}'`;
    await client.$executeRawUnsafe(`UPDATE ${session} SET ${quote('dataEncryptionKey')} = ${key('0a')} WHERE ${quote('id')} = 'released-session'`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('SessionShare')}
        (${columns('id', 'sessionId', 'sharedByUserId', 'sharedWithUserId', 'encryptedDataKey', 'updatedAt')})
        VALUES ('released-share-back', 'released-session', 'released-hyphen', 'released-owner', ${key('0b')}, CURRENT_TIMESTAMP),
        ('released-share', 'released-session', 'released-owner', 'released-hyphen', ${key('0c')}, CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('Automation')}
        (${columns('id', 'accountId', 'name', 'scheduleKind', 'everyMs', 'targetType', 'templateCiphertext', 'nextRunAt', 'updatedAt')})
        VALUES ('released-automation', 'released-owner', 'Nightly', 'interval', 3600000, 'new_session', '{}', '2026-08-27 10:00:00', CURRENT_TIMESTAMP)`);
    await client.$executeRawUnsafe(`INSERT INTO ${quote('AutomationRun')}
        (${columns('id', 'automationId', 'accountId', 'state', 'scheduledAt', 'dueAt', 'startedAt', 'updatedAt')})
        VALUES ('released-begun', 'released-automation', 'released-owner', 'running', '2026-08-27 09:00:00', '2026-08-27 10:00:00', '2026-08-27 10:00:00', CURRENT_TIMESTAMP),
        ('released-waiting', 'released-automation', 'released-owner', 'claimed', '2026-08-27 09:00:00', '2026-08-27 11:00:00', NULL, CURRENT_TIMESTAMP)`);
    const readLedger = () => client.$queryRawUnsafe<{ migration_name: string; checksum: string }[]>(
        'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
    );
    const readCredentials = () => client.$queryRawUnsafe(`SELECT ${columns('id', 'token', 'lastUsedAt', 'createdAt', 'updatedAt')}
        FROM ${quote('ServiceAccountToken')} ORDER BY ${quote('id')}`);
    const originalCredentials = await readCredentials();
    const originalLedger = await readLedger();
    expect(Object.fromEntries(originalLedger.map(row => [row.migration_name, row.checksum]))).toEqual(released.providers[provider]);

    await deploy();

    const upgradedLedger = await readLedger();
    expect(upgradedLedger.map(row => row.migration_name)).toEqual(await listMigrations(provider));
    expect(upgradedLedger.filter(row => Object.hasOwn(released.providers[provider], row.migration_name))).toEqual(originalLedger);
    expect(await client.account.findUniqueOrThrow({ where: { id: 'released-owner' }, select: {
        publicKey: true, pluginCollectionRows: true, legacySignInsRevoked: true, username: true, firstName: true, lastName: true, name: true,
    } })).toEqual({ publicKey: ownerBinding.publicKey, pluginCollectionRows: 0n, legacySignInsRevoked: false,
        username: 'release_owner', firstName: '  Ada ', lastName: ' Lovelace  ', name: 'Ada Lovelace' });
    expect(await client.session.findUniqueOrThrow({ where: { id: 'released-session' }, select: {
        accountId: true, metadata: true,
    } })).toEqual({ accountId: 'released-owner', metadata: 'released-metadata' });
    expect(await client.sessionSystemRecord.findUniqueOrThrow({ where: { id: 'released-record' }, select: {
        sessionId: true, ownerKind: true, version: true, content: true,
    } })).toEqual({ sessionId: 'released-session', ownerKind: 'host', version: 1, content: { text: 'retained record' } });
    expect(await client.$queryRawUnsafe(`SELECT ${columns('accountId', 'publicNameSource', 'discordUserId')}
        FROM ${quote('SupporterRecord')} WHERE ${quote('id')} = 'released-supporter'`))
        .toEqual([{ accountId: 'released-owner', publicNameSource: 'custom', discordUserId: '123456789' }]);
    expect(await client.$queryRawUnsafe(`SELECT ${columns('accountId', 'code', 'githubLogin')}
        FROM ${quote('ContributorRecord')} WHERE ${quote('number')} = 7`))
        .toEqual([{ accountId: null, code: 'detached-contributor-code', githubLogin: 'original-contributor' }]);
    // Contributor-only grants are no paid support; each keeps its code and has one Contributor number.
    expect(await client.supporterRecord.findMany({ where: { code: { startsWith: 'legacy-' } }, orderBy: { code: 'asc' },
        select: { code: true, number: true, kind: true } })).toEqual([
        { code: 'legacy-attached-code', number: null, kind: null },
        { code: 'legacy-detached-code', number: null, kind: null },
        { code: 'legacy-paid-code', number: 42, kind: 'supporter_once' },
    ]);
    expect((await client.contributorRecord.findMany({ orderBy: { number: 'asc' }, select: { accountId: true, code: true } }))).toEqual([
        { accountId: null, code: 'detached-contributor-code' }, { accountId: 'released-hyphen', code: null },
        { accountId: null, code: 'legacy-detached-code' }, { accountId: null, code: 'legacy-paid-code' },
    ]);
    expect(await client.$queryRawUnsafe(`SELECT ${columns('accountId', 'token')}
        FROM ${quote('AccountPushToken')} WHERE ${quote('id')} = 'released-push-token' AND ${quote('androidActionPresentationV1')} = TRUE`))
        .toEqual([{ accountId: 'released-owner', token: 'test-push-token' }]);
    const codex = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const credentialIdentity = createQualifiedConnectedAccountIdentityDigest({ service: codex, accountId: 'work' });
    const credential = await client.serviceAccountToken.findUniqueOrThrow({ where: { id: 'released-credential' } });
    expect(credential).toMatchObject({ servicePluginId: codex.pluginId, serviceLocalId: codex.localId, connectedAccountId: 'work',
        qualifiedIdentityDigest: credentialIdentity, authenticationModeId: 'oauth' });
    expect(Buffer.from(credential.token).toString()).toBe('AQ==');
    expect(await client.connectedServiceAuthGroupMember.findUniqueOrThrow({ where: { id: 'released-member' } })).toMatchObject({
        groupDbId: 'released-group', credentialId: 'released-credential', qualifiedIdentityDigest: credentialIdentity,
        qualifiedGroupDigest: createQualifiedConnectedAccountGroupDigest({ service: codex, groupId: 'primary' }),
    });
    for (const [accountId, groupIds, profileId, ciphertext] of [
        ['released-owner', ['primary', 'work'], 'work', 'AQ=='],
        ['released-hyphen', ['Primary', 'Work'], 'Work', 'Ag=='],
    ] as const) {
        const pools = (await listAllQualifiedConnectedAccountGroupsInTx(client, { accountId }))
            .filter(pool => pool.ref.service.pluginId === codex.pluginId);
        expect(pools.map(pool => pool.ref.groupId).sort()).toEqual(groupIds);
        for (const groupId of groupIds) {
            const pool = await readQualifiedConnectedAccountGroupSourceSnapshotInTx(client, { accountId, service: codex, groupId });
            expect(pool).toMatchObject({
                activeConnectedAccountId: profileId,
                members: [{ account: { service: codex, accountId: profileId } }],
            });
            const active = pool?.members.find(member => "account" in member && member.account.accountId === pool.activeConnectedAccountId);
            if (!active || !("account" in active)) throw new Error('Pool has no active Account');
            const opened = await readQualifiedConnectedServiceCredential({ accountId, ref: active.account, tx: client });
            expect(opened).toMatchObject({ status: 'resolved', credential: { revisionSemantics: 'revisioned',
                content: { t: 'encrypted', c: ciphertext } } });
        }
    }
    expect(await client.serviceAccountToken.findMany({ where: { id: { in: ['released-antigravity', 'released-openai'] } }, orderBy: { id: 'asc' },
        select: { servicePluginId: true, authenticationModeId: true } })).toEqual([
        { servicePluginId: 'happier.agent.antigravity', authenticationModeId: 'oauth-personal' },
        { servicePluginId: 'happier.voice.openai', authenticationModeId: 'legacy-oauth-unsupported' },
    ]);
    // A Session starts only with a revisioned credential: each early one has its first revision, everything else is as saved.
    const readMetadata = async () => Object.fromEntries((await client.serviceAccountToken.findMany({ select: { id: true, metadata: true } }))
        .map(row => [row.id, row.metadata]));
    // 0.2 derived this value on every read. SQLite has no SHA-256, so its rows get a random one.
    const firstRevision = (id: string) => provider === 'sqlite' ? expect.stringMatching(/^csr_[0-9a-f]{48}$/)
        : 'csr_' + createHash('sha256').update('happier-connected-service-credential-revision-v1\0').update(id).digest('base64url');
    const upgradedMetadata = await readMetadata();
    expect(upgradedMetadata).toEqual({
        'released-credential': { ...JSON.parse(metadata), credentialRevision: firstRevision('released-credential') },
        'released-case-credential': { ...JSON.parse(metadata), credentialRevision: firstRevision('released-case-credential') },
        'released-antigravity': { ...JSON.parse(plainMetadata), credentialRevision: firstRevision('released-antigravity') },
        'released-openai': JSON.parse(revisionedMetadata),
        'released-raw': null,
        'released-v4': JSON.parse(laterMetadata),
    });
    expect(await readCredentials()).toEqual(originalCredentials);
    expect((await client.connectedServiceAuthGroup.findUniqueOrThrow({ where: { id: 'released-cleared-group' } })).activeConnectedAccountId).toBeNull();
    // The sign-in state after the upgrade.
    expect((await client.account.findMany({ orderBy: { id: 'asc' }, select: { tokenEpoch: true } })).map(row => row.tokenEpoch)).toEqual([0, 0, 3, 0, 0]);
    expect(await client.terminalAuthRequest.count()).toBe(0);
    expect(await client.accountAuthRequest.count()).toBe(0);
    expect(await client.authPairingSession.count()).toBe(0);
    expect(await client.machine.findUniqueOrThrow({ where: { id: 'released-machine' }, select: { installationKeyIsPredecessor: true } }))
        .toEqual({ installationKeyIsPredecessor: true });
    expect(await client.planGrant.findMany({ select: { id: true, accountId: true, planId: true, source: true, endsAt: true } })).toEqual([
        { id: 'legacy:released-owner', accountId: 'released-owner', planId: 'pro', source: 'legacy', endsAt: new Date('2030-01-01T00:00:00.000Z') },
    ]);
    const unpublished = { acceptedThroughServerSeq: null, materializationPublicationId: null, materializedThroughSourceAt: null, publishedThroughServerSeq: null };
    const viewed = (lastViewedSessionSeq: number, unreadSince: string | null = null) =>
        [{ accountId: 'released-owner', lastViewedSessionSeq, unreadSince: unreadSince ? new Date(unreadSince) : null }];
    expect(await client.session.findMany({ orderBy: { id: 'asc' }, select: { id: true, currentStorageState: true, seq: true,
        acceptedThroughServerSeq: true, materializationPublicationId: true, materializedThroughSourceAt: true, publishedThroughServerSeq: true,
        accountReadStates: { select: { accountId: true, lastViewedSessionSeq: true, unreadSince: true } },
        _count: { select: { messages: true, pendingMessages: true } },
    } })).toEqual([
        { id: 'released-left', currentStorageState: 'machine_only', seq: 0, ...unpublished, accountReadStates: viewed(0), _count: { messages: 0, pendingMessages: 0 } },
        { id: 'released-linked', currentStorageState: 'machine_only', seq: 0, ...unpublished, accountReadStates: viewed(0), _count: { messages: 0, pendingMessages: 1 } },
        { id: 'released-linked-left', currentStorageState: 'machine_only', seq: 4, ...unpublished, accountReadStates: viewed(0), _count: { messages: 0, pendingMessages: 0 } },
        { id: 'released-linked-read', currentStorageState: 'hosted', seq: 2, ...unpublished, accountReadStates: viewed(2), _count: { messages: 2, pendingMessages: 1 } },
        { id: 'released-linked-unread', currentStorageState: 'hosted', seq: 2, ...unpublished, accountReadStates: viewed(1, '2026-08-27T10:00:00.000Z'), _count: { messages: 2, pendingMessages: 0 } },
        { id: 'released-session', currentStorageState: 'hosted', seq: 0, ...unpublished, accountReadStates: viewed(0), _count: { messages: 0, pendingMessages: 0 } },
    ]);
    expect((await client.sessionDataKeyEnvelope.findMany({ orderBy: { recipientAccountId: 'asc' } }))
        .map(row => [row.recipientAccountId, Buffer.from(row.encryptedDataKey).toString('hex')])).toEqual([['released-hyphen', '0c'], ['released-owner', '0a']]);
    expect(await client.automationRun.findMany({ orderBy: { id: 'asc' }, select: { id: true, state: true, errorMessage: true } })).toEqual([
        { id: 'released-begun', state: 'failed', errorMessage: 'Interrupted by the update to 0.3' },
        { id: 'released-waiting', state: 'claimed', errorMessage: null },
    ]);
    await deploy();
    expect(await readLedger()).toEqual(upgradedLedger);
    // Repeating the step itself changes nothing either.
    const revisionStep = (await listMigrations(provider)).find(name => name.endsWith('_connected_service_credential_revision'));
    if (!revisionStep) throw new Error('Expected the step that stores the first revision');
    await client.$executeRawUnsafe(await readFile(join(providerRoot(provider), 'migrations', revisionStep, 'migration.sql'), 'utf8'));
    expect(await readMetadata()).toEqual(upgradedMetadata);

    expect(await client.account.findMany({
        orderBy: { id: 'asc' }, select: { id: true, username: true, usernameAutoFillEnabled: true },
    })).toEqual([
        { id: 'released-empty', username: null, usernameAutoFillEnabled: true },
        { id: 'released-hyphen', username: 'old-name', usernameAutoFillEnabled: false },
        { id: 'released-owner', username: 'release_owner', usernameAutoFillEnabled: false },
        { id: 'released-reserved', username: 'admin', usernameAutoFillEnabled: false },
        { id: 'released-underscore', username: 'Old_Name', usernameAutoFillEnabled: false },
    ]);
    const newAccount = await client.account.create({ data: { publicKey: 'fresh-key' } });
    expect(newAccount.usernameAutoFillEnabled).toBe(true);

}

function deploySqlite(stage: string, databaseUrl: string) {
    return runSqliteMigrationDeploy({
        serverRoot,
        env: {
            DATABASE_URL: databaseUrl,
            HAPPY_SERVER_LIGHT_DATA_DIR: stage,
            HAPPIER_SQLITE_MIGRATIONS_DIR: join(providerRoot('sqlite'), 'migrations'),
        },
        runSchemaSync: async () => {},
    });
}

it('resumes an unfinished first 0.3 SQLite step through the current deploy path', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-unfinished-v03-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    const databaseUrl = 'file:' + databasePath;
    const client = await createDbMaintenanceClient('sqlite', databaseUrl);
    const firstV03Step = '20261220000001_v03_consolidated_part';
    try {
        await stageMigrations('sqlite', stage, Object.keys(released.providers.sqlite));
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        // The interrupted runner recorded the step, then stopped before committing its SQL.
        await client.$executeRawUnsafe(`INSERT INTO _prisma_migrations (id, checksum, migration_name)
            VALUES ('interrupted-v03', 'interrupted-checksum', ?)`, firstV03Step);
        // A 0.2 step that a later run finished keeps the record of its first, interrupted run.
        await client.$executeRawUnsafe(`INSERT INTO _prisma_migrations (id, checksum, migration_name)
            VALUES ('interrupted-v02', 'interrupted-checksum', ?)`, Object.keys(released.providers.sqlite).sort().at(-1));
        const { applied } = await deploySqlite(stage, databaseUrl);
        expect(applied).toContain(firstV03Step);
        expect(await client.$queryRawUnsafe(`SELECT migration_name FROM _prisma_migrations
            WHERE migration_name = ? AND finished_at IS NOT NULL AND rolled_back_at IS NULL`, firstV03Step))
            .toEqual([{ migration_name: firstV03Step }]);
    } finally {
        await client.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
});

const sqliteRefusal = 'This database is older than Happier 0.2. Nothing was changed. Upgrade it to Happier 0.2 before retrying.';

it.skipIf(process.platform === 'win32').each([
    { name: 'the Home server migration command', command: 'bun',
        args: ['--conditions=happier-source', '--tsconfig-override', 'tsconfig.exec.json', 'sources/main.light.ts', '--migrate-only'], cwd: serverRoot },
    { name: 'the source Docker entrypoint', command: 'sh',
        args: ['apps/server/scripts/run-server.sh'], cwd: join(serverRoot, '../..') },
])('prints the migration refusal as a line in $name', async ({ command, args, cwd }) => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-refusal-output-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    try {
        await stageMigrations('sqlite', stage, Object.keys(released.providers.sqlite).sort().slice(0, 1));
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        const result = spawnSync(command, args, {
            cwd,
            encoding: 'utf8',
            timeout: 45_000,
            env: {
                ...process.env,
                DATABASE_URL: 'file:' + databasePath,
                HAPPIER_DB_PROVIDER: 'sqlite',
                HAPPIER_SERVER_FLAVOR: 'light',
                HAPPIER_SERVER_LIGHT_DATA_DIR: stage,
                HAPPIER_SQLITE_MIGRATIONS_DIR: join(providerRoot('sqlite'), 'migrations'),
                HAPPIER_SQLITE_AUTO_MIGRATE: '1',
                HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: 'personal-home-update-record-v1',
                HAPPIER_STACK_PRISMA_MIGRATE: '1',
                RUN_MIGRATIONS: '1',
                MIGRATIONS_MAX_ATTEMPTS: '1',
            },
        });
        expect(result.error).toBeUndefined();
        const output = result.stdout + '\n' + result.stderr;
        expect(result.status, output).toBe(1);
        expect(output.split(/\r?\n/)).toContain(sqliteRefusal);
        expect(output).not.toMatch(/^\s+at .+/m);
    } finally {
        await rm(stage, { recursive: true, force: true });
    }
});

it('retains the original personal Artifact IDs, versions and content in both Account modes', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-released-artifacts-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    const databaseUrl = 'file:' + databasePath;
    const client = await createDbMaintenanceClient('sqlite', databaseUrl);
    try {
        await stageMigrations('sqlite', stage, Object.keys(released.providers.sqlite));
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        const keyPair = nacl.box.keyPair();
        const dataKey = randomBytes(32);
        const header = { v: 1, kind: 'artifact.legacy', title: 'Release notes' };
        const body = { body: 'Retained personal notes' };
        const e2eeEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'artifact',
            dataKey, recipientPublicKey: keyPair.publicKey, randomBytes });
        const fixtures = [
            { mode: 'e2ee', header: encryptWithDataKey(header, dataKey), body: encryptWithDataKey(body, dataKey), dataEncryptionKey: e2eeEnvelope },
            { mode: 'plain', header: Buffer.from(encodePlainArtifactStoredContent(header), 'base64'),
                body: Buffer.from(encodePlainArtifactStoredContent(body), 'base64'),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') },
        ] as const;
        const retained = [];
        for (const fixture of fixtures) {
            const id = randomUUID();
            const accountId = `released-${fixture.mode}-owner`;
            const headerVersion = 2;
            const bodyVersion = 4;
            const seq = 6;
            await client.$executeRaw`INSERT INTO "Account" ("id", "encryptionMode", "updatedAt")
                VALUES (${accountId}, ${fixture.mode}, CURRENT_TIMESTAMP)`;
            await client.$executeRaw`INSERT INTO "Artifact"
                ("id", "accountId", "header", "body", "dataEncryptionKey", "headerVersion", "bodyVersion", "seq", "updatedAt")
                VALUES (${id}, ${accountId}, ${fixture.header}, ${fixture.body}, ${fixture.dataEncryptionKey},
                    ${headerVersion}, ${bodyVersion}, ${seq}, CURRENT_TIMESTAMP)`;
            retained.push({ id, accountId, headerVersion, bodyVersion, seq, fixture });
        }

        await deploySqlite(stage, databaseUrl);

        for (const { id, accountId, headerVersion, bodyVersion, seq, fixture } of retained) {
            const artifact = await client.artifact.findUniqueOrThrow({ where: { id }, select: {
                id: true, accountId: true, header: true, body: true, dataEncryptionKey: true,
                headerVersion: true, bodyVersion: true, seq: true, writtenByOthers: true, account: { select: { encryptionMode: true } },
            } });
            expect(artifact).toMatchObject({ id, accountId, headerVersion, bodyVersion, seq,
                writtenByOthers: false, account: { encryptionMode: fixture.mode } });
            expect(Buffer.from(artifact.header)).toEqual(Buffer.from(fixture.header));
            expect(Buffer.from(artifact.body)).toEqual(Buffer.from(fixture.body));
            expect(Buffer.from(artifact.dataEncryptionKey)).toEqual(Buffer.from(fixture.dataEncryptionKey));
            if (fixture.mode === 'plain') {
                expect(decodePlainArtifactStoredContent(artifact.header)).toEqual(header);
                expect(decodePlainArtifactStoredContent(artifact.body)).toEqual(body);
            } else {
                const opened = openEncryptedDataKeyEnvelopeV1({ envelope: artifact.dataEncryptionKey,
                    recipientSecretKeyOrSeed: keyPair.secretKey });
                if (!opened) throw new Error('The released Artifact data key did not open');
                expect(decryptWithDataKey(artifact.header, opened)).toEqual(header);
                expect(decryptWithDataKey(artifact.body, opened)).toEqual(body);
            }
        }
    } finally {
        await client.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
}, 120_000);

it('upgrades a populated released Home through SQLite deploy and preserves its data', async () => {
    const stage = await mkdtemp(join(tmpdir(), 'happier-released-home-sqlite-'));
    const databasePath = join(stage, 'home.sqlite');
    const databaseUrl = 'file:' + databasePath;
    const client = await createDbMaintenanceClient('sqlite', databaseUrl);
    try {
        await stageMigrations('sqlite', stage, Object.keys(released.providers.sqlite));
        await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
        await proveUpgrade('sqlite', client, () => deploySqlite(stage, databaseUrl));
        expect(await client.$queryRawUnsafe('PRAGMA foreign_key_check')).toEqual([]);
    } finally {
        await client.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
}, 120_000);

/** A released database on the native server, before its upgrade. */
async function withReleasedDatabase(
    provider: 'postgres' | 'mysql',
    databaseUrl: string,
    run: (client: PrismaClientType, env: NodeJS.ProcessEnv, stage: string) => Promise<void>,
    beforeNames: readonly string[] = Object.keys(released.providers[provider]),
): Promise<void> {
    const stage = await mkdtemp(join(tmpdir(), 'happier-released-home-' + provider + '-'));
    const name = 'released_home_' + randomUUID().replaceAll('-', '');
    const fixtureUrl = new URL(databaseUrl);
    // The sequential fixture can have several maintenance pools open against the same MySQL server.
    if (provider === 'mysql') fixtureUrl.searchParams.set('connection_limit', '1');
    // Prisma gives up after five seconds; a busy test machine can need longer to accept a connection.
    else for (const limit of ['connect_timeout', 'pool_timeout']) fixtureUrl.searchParams.set(limit, '60');
    const admin = await createDbMaintenanceClient(provider, fixtureUrl.toString());
    const scoped = new URL(fixtureUrl);
    if (provider === 'postgres') scoped.searchParams.set('schema', name);
    else scoped.pathname = '/' + name;
    const client = await createDbMaintenanceClient(provider, scoped.toString());
    const env = { ...process.env, DATABASE_URL: scoped.toString(), DIRECT_URL: '', HAPPIER_DB_PROVIDER: provider };
    let created = false;
    try {
        await admin.$executeRawUnsafe(provider === 'postgres' ? `CREATE SCHEMA "${name}"`
            : `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        created = true;
        await stageMigrations(provider, stage, beforeNames);
        await runPrismaMigrateCli({ serverRoot, schemaPath: join(stage, 'schema.prisma'), args: ['deploy'], env, quiet: true });
        await run(client, env, stage);
    } finally {
        await client.$disconnect();
        if (created) await admin.$executeRawUnsafe(provider === 'postgres' ? `DROP SCHEMA "${name}" CASCADE`
            : `DROP DATABASE \`${name}\``);
        await admin.$disconnect();
        await rm(stage, { recursive: true, force: true });
    }
}

async function deployNative(provider: 'postgres' | 'mysql', env: NodeJS.ProcessEnv): Promise<void> {
    if (provider === 'postgres') {
        await runPostgresMigrationDeploy(env);
        return;
    }
    vi.stubEnv('DATABASE_URL', env.DATABASE_URL);
    vi.stubEnv('DIRECT_URL', '');
    try {
        await runMysqlMigrationDeployMain();
    } finally {
        vi.unstubAllEnvs();
    }
}

for (const provider of ['postgres', 'mysql'] as const) {
    const databaseUrl = process.env[provider === 'postgres' ? 'HAPPIER_TEST_POSTGRES_DATABASE_URL' : 'HAPPIER_TEST_MYSQL_DATABASE_URL'];
    (databaseUrl ? it : it.skip)(`upgrades a populated released Home through native ${provider} deploy and preserves its data`, () =>
        withReleasedDatabase(provider, databaseUrl!, (client, env) => proveUpgrade(provider, client, () =>
            deployNative(provider, env))), provider === 'mysql' ? 300_000 : 120_000);
}

const dockerDatabase = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID;

function dockerDatabaseCommand(args: string[], input?: string): string {
    if (!dockerDatabase || !/^[a-f0-9]{64}$/.test(dockerDatabase)) throw new Error('Expected the contract database container ID');
    const result = spawnSync('docker', ['exec', ...(input === undefined ? [] : ['-i']), dockerDatabase, ...args], {
        input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Contract database tool ${args[0]} exited with status ${result.status}`);
    return result.stdout;
}

function dumpDatabase(provider: 'postgres' | 'mysql', databaseUrl: string): string {
    const scoped = new URL(databaseUrl);
    const database = scoped.pathname.slice(1);
    if (provider === 'postgres') {
        return dockerDatabaseCommand([
            'pg_dump', '-U', 'happier', '--no-owner', '--no-privileges', '--schema', scoped.searchParams.get('schema')!, database,
        ]).replace(/^\\(?:un)?restrict .*\n/gm, '');
    }
    return dockerDatabaseCommand([
        'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --skip-dump-date --hex-blob --order-by-primary --add-drop-database --databases "$1"',
        'mysqldump', database,
    ]);
}

const firstSupportedStep = '20260326130000_add_pending_queue_seq';
const unsuitablePredecessors = [
    { name: 'older than 0.2', message: /database is older than Happier 0\.2/i },
    { name: 'unknown extra step', message: /contains an unrecognized migration/i },
    { name: 'unfinished 0.2 step', message: /previous Happier migration did not finish/i },
] as const;

for (const provider of ['sqlite', 'postgres', 'mysql'] as const) {
    const databaseUrl = provider === 'sqlite' ? undefined
        : process.env[provider === 'postgres' ? 'HAPPIER_TEST_POSTGRES_DATABASE_URL' : 'HAPPIER_TEST_MYSQL_DATABASE_URL'];
    (provider === 'sqlite' || (databaseUrl && dockerDatabase) ? it : it.skip).each(unsuitablePredecessors)(
        `refuses a ${provider} Home with $name without changing its schema, rows or migration ledger`, async ({ name, message }) => {
            const releasedNames = Object.keys(released.providers[provider]);
            const names = name === 'older than 0.2' ? releasedNames.filter(step => step < firstSupportedStep) : releasedNames;
            const check = async (client: PrismaClientType, snapshot: () => Promise<Buffer | string>, deploy: () => Promise<unknown>) => {
                const quote = (column: string) => provider === 'mysql' ? '`' + column + '`' : '"' + column + '"';
                await client.$executeRawUnsafe(`INSERT INTO ${quote('Account')} (${quote('id')}, ${quote('publicKey')}, ${quote('updatedAt')})
                    VALUES ('refused-owner', 'refused-public-key', CURRENT_TIMESTAMP)`);
                if (name === 'unknown extra step') {
                    await client.$executeRawUnsafe(`CREATE TABLE unexpected_extension (id INTEGER NOT NULL PRIMARY KEY)`);
                    await client.$executeRawUnsafe(`INSERT INTO unexpected_extension (id) VALUES (72)`);
                    await client.$executeRawUnsafe(`INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count)
                        VALUES ('00000000-0000-0000-0000-000000000001', '${'0'.repeat(64)}', '20261215000000_unexpected_extension', CURRENT_TIMESTAMP, 1)`);
                }
                if (name === 'unfinished 0.2 step') {
                    // Simulate the stop after its SQL took effect, before the migrator marked it done.
                    await client.$executeRawUnsafe(`UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name = '${releasedNames.at(-1)}'`);
                }
                const before = await snapshot();
                const outcome = await deploy().then(() => 'Deployment unexpectedly succeeded', (error: unknown) => String(error));
                expect.soft(outcome).toMatch(message);
                const after = await snapshot();
                expect(Buffer.compare(Buffer.from(after), Buffer.from(before)), 'database snapshot changed').toBe(0);
            };
            if (provider === 'sqlite') {
                const stage = await mkdtemp(join(tmpdir(), 'happier-refused-home-'));
                const databasePath = join(stage, 'home.sqlite');
                const url = 'file:' + databasePath;
                const client = await createDbMaintenanceClient('sqlite', url);
                try {
                    await stageMigrations('sqlite', stage, names);
                    await applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
                    await check(client, () => readFile(databasePath), () => deploySqlite(stage, url));
                } finally {
                    await client.$disconnect();
                    await rm(stage, { recursive: true, force: true });
                }
            } else {
                await withReleasedDatabase(provider, databaseUrl!, async (client, env) => {
                    await check(client, async () => dumpDatabase(provider, env.DATABASE_URL!), () => deployNative(provider, env));
                }, names);
            }
        }, 300_000,
    );
}

const mysqlUrl = process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
const mysqlMergedStep = '20261220000100_v03_consolidated';
const mysqlInterruptionWaitMs = 300_000;
const mysqlStoppedSentence = 'The MySQL upgrade stopped before it finished. Keep all Happier servers stopped. '
    + 'Restore the backup you made before the upgrade, then start the upgrade again.';

(mysqlUrl && dockerDatabase ? it : it.skip)('restores the pre-upgrade MySQL backup after a connection stops during a merged step', async () => {
    await withReleasedDatabase('mysql', mysqlUrl!, async (client, env) => {
        let recoveryExercised = false;
        await proveUpgrade('mysql', client, async () => {
            if (recoveryExercised) return deployNative('mysql', env);
            const url = env.DATABASE_URL!;
            const database = new URL(url).pathname.slice(1);
            // The former Home is stopped and the upgrade starts with just one new migrator.
            const backup = dumpDatabase('mysql', url);
            const blocker = await createDbMaintenanceClient('mysql', url);
            let interruptedUpgrade: Promise<boolean> | undefined;
            try {
                await blocker.$transaction(async tx => {
                    // Hold a metadata lock on a table reached after the first DDL commits.
                    await tx.$queryRawUnsafe('SELECT id FROM ServiceAccountToken LIMIT 1');
                    interruptedUpgrade = deployNative('mysql', env).then(() => false, () => true);
                    await expect.poll(async () => {
                        const sessions = await client.$queryRaw<{ id: bigint }[]>`
                            SELECT ID AS id FROM information_schema.PROCESSLIST
                            WHERE DB = ${database} AND STATE = 'Waiting for table metadata lock'
                        `;
                        if (sessions.length !== 1) return false;
                        dockerDatabaseCommand(['sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -e "$1"',
                            'mysql', `KILL CONNECTION ${sessions[0]!.id}`]);
                        return true;
                    }, { timeout: mysqlInterruptionWaitMs }).toBe(true);
                }, { timeout: mysqlInterruptionWaitMs + 30_000 });
                expect(await interruptedUpgrade).toBe(true);
                expect(await client.$queryRawUnsafe(`SELECT migration_name FROM _prisma_migrations
                    WHERE migration_name = '${mysqlMergedStep}' AND finished_at IS NULL AND rolled_back_at IS NULL`))
                    .toEqual([{ migration_name: mysqlMergedStep }]);
                const committedExpandTable = () => client.$queryRawUnsafe<unknown[]>(`SELECT TABLE_NAME FROM information_schema.TABLES
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AccountLiveActivityTarget'`);
                expect(await committedExpandTable()).toHaveLength(1);
                const stopped = dumpDatabase('mysql', url);
                const notices = vi.spyOn(console, 'error');
                try {
                    const refusal = await deployNative('mysql', env).then(() => null, (error: unknown) => String(error));
                    expect(refusal).not.toBeNull();
                    expect([refusal, ...notices.mock.calls.map(args => args.join(' '))].join('\n')).toContain(mysqlStoppedSentence);
                } finally {
                    notices.mockRestore();
                }
                expect(dumpDatabase('mysql', url) === stopped, 'interrupted database changed on refusal').toBe(true);

                dockerDatabaseCommand(['sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot'], backup);
                expect(await committedExpandTable()).toHaveLength(0);
                // The native deploy opens fresh connections. The outer fixture verifies the
                // recovered Account, session, Pool and migration data through its idle reader.
                await deployNative('mysql', env);
                recoveryExercised = true;
            } finally {
                await interruptedUpgrade;
                await blocker.$disconnect();
            }
        });
    });
}, 900_000);

(mysqlUrl && dockerDatabase ? it : it.skip)('refuses MySQL upgrade before making changes when the database user lacks trigger authority', async () => {
    await withReleasedDatabase('mysql', mysqlUrl!, async (client, env) => {
        await client.$executeRawUnsafe(`INSERT INTO Account (id, updatedAt) VALUES ('trigger-authority-owner', CURRENT_TIMESTAMP)`);
        const restricted = new URL(env.DATABASE_URL!);
        const database = restricted.pathname.slice(1);
        const user = 'upgrade_' + randomBytes(8).toString('hex');
        const password = randomBytes(24).toString('hex');
        restricted.username = user;
        restricted.password = password;
        // Only this disposable schema is affected. Grant deployment rights except for TRIGGER.
        await client.$executeRawUnsafe(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
        try {
            await client.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX,
                REFERENCES, CREATE TEMPORARY TABLES ON \`${database}\`.* TO '${user}'@'%'`);
            const before = dumpDatabase('mysql', env.DATABASE_URL!);
            await expect(deployNative('mysql', { ...env, DATABASE_URL: restricted.href }))
                .rejects.toThrow(/lacks provable TRIGGER.*authority required before installing pending MySQL triggers/s);
            expect(dumpDatabase('mysql', env.DATABASE_URL!) === before, 'database changed without trigger authority').toBe(true);
        } finally {
            await client.$executeRawUnsafe(`DROP USER '${user}'@'%'`);
        }
    });
}, 300_000);

async function assertSandboxSpendAmountUpgrade(
    provider: Provider,
    db: { execute(sql: string): Promise<unknown>; query(sql: string): Promise<Record<string, unknown>[]> },
    deploy: () => Promise<unknown>,
) {
    const q = (name: string) => provider === 'mysql' ? '`' + name + '`' : '"' + name + '"';
    const columns = (...names: string[]) => names.map(q).join(', ');
    const table = q('SandboxCreditEntry');
    const insertLegacy = (key: string) => db.execute(`INSERT INTO ${table}
        (${columns('key', 'accountId', 'kind', 'bucket', 'credits', 'createdAt')})
        VALUES ('${key}', 'spend-owner', 'provider_spend', 'provider', 250, CURRENT_TIMESTAMP)`);
    await db.execute(`INSERT INTO ${q('Account')} (${columns('id', 'updatedAt')}) VALUES ('spend-owner', CURRENT_TIMESTAMP)`);
    await insertLegacy('before');
    await deploy();
    await insertLegacy('old-writer');
    await db.execute(`INSERT INTO ${table}
        (${columns('key', 'accountId', 'kind', 'bucket', 'credits', 'createdAt', 'settledSpendMilliUsd')})
        VALUES ('new-writer', 'spend-owner', 'provider_spend', 'provider', 250, CURRENT_TIMESTAMP, 5000000000)`);
    const rows = await db.query(`SELECT ${columns('key', 'credits', 'settledSpendMilliUsd')} FROM ${table} ORDER BY ${q('key')}`);
    expect(rows.map(row => [row.key, Number(row.credits), row.settledSpendMilliUsd === null ? null : BigInt(String(row.settledSpendMilliUsd))]))
        .toEqual([['before', 250, null], ['new-writer', 250, 5000000000n], ['old-writer', 250, null]]);
}

const populatedUpgradeCases = [
    { name: 'retirement', step: '20261226150300_deployment_retired_content', check: assertRetiredDeploymentContentUpgrade },
    { name: 'optional creator', step: '20261229010000_deployment_creator_optional', check: assertOptionalDeploymentCreatorUpgrade },
    { name: 'sandbox spend amount', step: '20270101190000_sandbox_spend_amount', check: assertSandboxSpendAmountUpgrade },
] as const;

for (const provider of ['sqlite', 'postgres', 'mysql'] as const) {
    const url = provider === 'sqlite' ? undefined
        : process.env[provider === 'postgres' ? 'HAPPIER_TEST_POSTGRES_DATABASE_URL' : 'HAPPIER_TEST_MYSQL_DATABASE_URL'];
    (provider === 'sqlite' || url ? it : it.skip).each(populatedUpgradeCases)(
        `preserves existing rows through the ${provider} $name migration`, async ({ step, check }) => {
            const previous = (await listMigrations(provider)).filter(name => name < step);
            const stepOnly = (stage: string) => copyMigration(provider, stage, step);
            const storage = (client: PrismaClientType) => ({
                execute: (sql: string) => client.$executeRawUnsafe(sql),
                query: (sql: string) => client.$queryRawUnsafe<Record<string, unknown>[]>(sql),
            });
            if (provider === 'sqlite') {
                const stage = await mkdtemp(join(tmpdir(), 'happier-deployment-upgrade-'));
                const databasePath = join(stage, 'home.sqlite');
                const migrate = () => applySqliteMigrations({ databasePath, migrationsDir: join(stage, 'migrations') });
                const client = await createDbMaintenanceClient('sqlite', 'file:' + databasePath);
                try {
                    await stageMigrations(provider, stage, previous);
                    await migrate();
                    await check(provider, storage(client), async () => {
                        await stepOnly(stage);
                        await migrate();
                    });
                } finally {
                    await client.$disconnect();
                    await rm(stage, { recursive: true, force: true });
                }
            } else {
                await withReleasedDatabase(provider, url!, (client, env, stage) =>
                    check(provider, storage(client), async () => {
                        await stepOnly(stage);
                        await runPrismaMigrateCli({ serverRoot, schemaPath: join(stage, 'schema.prisma'), args: ['deploy'], env, quiet: true });
                    }), previous);
            }
        }, provider === 'mysql' ? 300_000 : 120_000);
}

const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
(postgresUrl ? it : it.skip).each(['before', 'after'])('goes on at the next start when PostgreSQL was stopped %s the commit of the contract step', async when => {
    await withReleasedDatabase('postgres', postgresUrl!, async (client, env) => {
        await client.$executeRawUnsafe(`INSERT INTO "Account" ("id", "updatedAt") VALUES ('owner', CURRENT_TIMESTAMP)`);
        await client.$executeRawUnsafe(`INSERT INTO "Session" ("id", "accountId", "tag", "metadata", "updatedAt") VALUES ('session', 'owner', 'tag', '{}', CURRENT_TIMESTAMP)`);
        await client.$executeRawUnsafe(`INSERT INTO "SessionSystemRecord" ("id", "accountId", "sessionId", "namespace", "kind", "localId", "content", "updatedAt")
            VALUES ('record', 'owner', 'session', 'fixture', 'note', 'one', '{"text":"kept"}', CURRENT_TIMESTAMP)`);
        // A stopped migrator can't write down how the step ended. Before its commit PostgreSQL also takes the step back.
        await client.$executeRawUnsafe(`CREATE FUNCTION stop_the_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            IF NEW.migration_name = '20261220000200_v03_consolidated_contract' THEN RAISE EXCEPTION 'stopped'; END IF; RETURN NEW; END $$`);
        await client.$executeRawUnsafe('CREATE TRIGGER stop_the_record BEFORE UPDATE ON _prisma_migrations FOR EACH ROW EXECUTE FUNCTION stop_the_record()');
        if (when === 'before') await client.$executeRawUnsafe('CREATE TABLE "AutomationTrigger" ("id" TEXT)');
        await expect(runPostgresMigrationDeploy(env)).rejects.toThrow();
        await client.$executeRawUnsafe('DROP TRIGGER stop_the_record ON _prisma_migrations');
        await client.$executeRawUnsafe('DROP FUNCTION stop_the_record()');
        const openRecords = () => client.$queryRawUnsafe('SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL');
        expect(await openRecords()).toEqual([{ name: '20261220000200_v03_consolidated_contract' }]);
        if (when === 'before') {
            // A step that keeps failing leaves no open record, so the version before it still starts.
            await expect(runPostgresMigrationDeploy(env)).rejects.toThrow();
            expect(await openRecords()).toEqual([]);
            await client.$executeRawUnsafe('DROP TABLE "AutomationTrigger"');
        }

        await runPostgresMigrationDeploy(env);

        expect((await client.$queryRawUnsafe<{ name: string }[]>(
            'SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1',
        )).map(row => row.name)).toEqual(await listMigrations('postgres'));
        expect(await client.sessionSystemRecord.findUniqueOrThrow({ where: { id: 'record' }, select: { ownerKind: true, content: true } }))
            .toEqual({ ownerKind: 'host', content: { text: 'kept' } });
        expect((await client.account.create({ data: { publicKey: 'new-key' } })).tokenEpoch).toBe(0);
    });
}, 900_000);
