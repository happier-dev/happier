import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import nacl from 'tweetnacl';
import { encodeHex } from 'privacy-kit';

import { FeaturesResponseSchema, type ActionId } from '@happier-dev/protocol';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema, type KeyChallengeProofSuite } from '@happier-dev/protocol/auth/keyChallenge';

import { encryptWithDataKey } from '../../../../apps/cli/src/api/encryption';
import { enrollAccountPqWithRecoverySecret } from '../../../../apps/cli/src/auth/enrollAccountPqFromStoredCredentials';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import released from '../../../../apps/server/scripts/migrationsConsistency.released.json';
import { createTestTerminalAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { fetchJson } from '../../src/testkit/http';
import { startHttpRequestRecordingProxy } from '../../src/testkit/httpRequestRecordingProxy';
import { repoRootDir } from '../../src/testkit/paths';
import { renderServerLightSqliteDatabaseUrl, startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

// The Server keeps its own compiler alias program; only this structural port crosses it.
const serverMigrationsPath = '../../../../apps/server/scripts/prismaMigrations';
const serverMigrationDeployPath = '../../../../apps/server/scripts/migrate.sqlite.deploy';

const modes = ['plain', 'e2ee'] as const;
type Mode = typeof modes[number];
const header = { v: 1, kind: 'artifact.legacy', title: 'Retained personal notes' };
const originalBody = 'Original release notes';
const revision = { headerVersion: 2, bodyVersion: 4 };
const run = createRunDirs({ runLabel: 'team-owned-artifacts-retained' });

function seedReleasedPersonalArtifact(db: DatabaseSync, mode: Mode) {
  const accountId = randomUUID();
  const artifactId = randomUUID();
  const secret = Uint8Array.from(randomBytes(nacl.sign.seedLength));
  const signing = nacl.sign.keyPair.fromSeed(secret);
  const publicKeyHex = encodeHex(Uint8Array.from(signing.publicKey));
  const contentPublicKey = mode === 'e2ee'
    ? Uint8Array.from(nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey) : null;
  const contentPublicKeySig = contentPublicKey
    ? signAccountContentKeyBindingV1({ accountSigningSecretKey: Uint8Array.from(signing.secretKey), contentPublicKey }) : null;
  db.prepare(`INSERT INTO "Account" ("id", "publicKey", "encryptionMode", "contentPublicKey", "contentPublicKeySig", "updatedAt")
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`).run(accountId, publicKeyHex,
      mode, contentPublicKey, contentPublicKeySig);
  const key = randomBytes(32);
  const store = (value: object) => contentPublicKey
    ? encryptWithDataKey(value, key) : Buffer.from(encodePlainArtifactStoredContent(value), 'base64');
  const envelope = contentPublicKey
    ? sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'artifact', dataKey: key,
      recipientPublicKey: contentPublicKey, randomBytes }) : Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64');
  db.prepare(`INSERT INTO "Artifact" ("id", "accountId", "header", "body", "dataEncryptionKey", "headerVersion",
    "bodyVersion", "seq", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?, 6, CURRENT_TIMESTAMP)`)
    .run(artifactId, accountId, store(header), store({ body: originalBody }), envelope, revision.headerVersion, revision.bodyVersion);
  return { accountId, artifactId, secret, publicKeyHex };
}

describe.each(modes)('Personal %s Artifacts from the released Home through current signed clients', mode => {
  let retained: ReturnType<typeof seedReleasedPersonalArtifact>;
  let server: Awaited<ReturnType<typeof startServerLight>>;
  let observableHome: Awaited<ReturnType<typeof startHttpRequestRecordingProxy>>;

  beforeAll(async () => {
    const testDir = run.testDir(`released-personal-artifacts-${mode}`);
    const serverRoot = join(repoRootDir(), 'apps', 'server');
    const currentMigrations = join(serverRoot, 'prisma', 'sqlite', 'migrations');
    const releasedMigrations = join(testDir, released.tag);
    const dataDir = join(testDir, 'server-light-data');
    const databasePath = join(dataDir, 'happier-server-light.sqlite');
    const databaseUrl = renderServerLightSqliteDatabaseUrl({ dbPath: databasePath });
    await mkdir(dataDir, { recursive: true });
    await Promise.all(Object.keys(released.providers.sqlite).map(async name => {
      await mkdir(join(releasedMigrations, name), { recursive: true });
      await copyFile(join(currentMigrations, name, 'migration.sql'), join(releasedMigrations, name, 'migration.sql'));
    }));
    const { applySqliteMigrations } = await import(serverMigrationsPath) as {
      applySqliteMigrations(params: Readonly<{ databasePath: string; migrationsDir: string }>): Promise<unknown>;
    };
    const { runSqliteMigrationDeploy } = await import(serverMigrationDeployPath) as {
      runSqliteMigrationDeploy(params: Readonly<{ serverRoot: string; env: NodeJS.ProcessEnv; runSchemaSync: () => Promise<void> }>): Promise<unknown>;
    };
    await applySqliteMigrations({ databasePath, migrationsDir: releasedMigrations });
    const db = new DatabaseSync(databasePath);
    try { retained = seedReleasedPersonalArtifact(db, mode); }
    finally { db.close(); }
    await runSqliteMigrationDeploy({ serverRoot, env: { DATABASE_URL: databaseUrl,
      HAPPY_SERVER_LIGHT_DATA_DIR: dataDir, HAPPIER_SQLITE_MIGRATIONS_DIR: currentMigrations }, runSchemaSync: async () => {} });
    function expectRetainedSigningKeys() {
      const current = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const { accountId, artifactId, publicKeyHex } = retained;
        expect(current.prepare(`SELECT "publicKey" FROM "Account" WHERE "id" = ?`).get(accountId))
          .toMatchObject({ publicKey: publicKeyHex });
        expect(current.prepare(`SELECT "accountId" FROM "Artifact" WHERE "id" = ?`).get(artifactId))
          .toMatchObject({ accountId });
      } finally { current.close(); }
    }
    expectRetainedSigningKeys();
    server = await startServerLight({ testDir, dbProvider: 'sqlite', dataDirMode: 'reuse-existing',
      extraEnv: { DATABASE_URL: databaseUrl, HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1' } });
    expectRetainedSigningKeys();
    observableHome = await startHttpRequestRecordingProxy({ targetBaseUrl: server.baseUrl });
  });

  afterAll(async () => {
    try { await observableHome?.stop(); } finally { await server?.stop(); }
  });

  it('opens, edits and independently reopens a retained Artifact before Account erasure', async () => {
    const { artifactId, accountId, secret } = retained;
    const { connectUiSignedInActionClient } = await import('@happier-tests/ui-action-client');
    const features = await fetchJson<unknown>(new URL('/v1/features', server.baseUrl).href);
    const advertisedServerId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!advertisedServerId) throw new Error('The retained Home did not advertise its identity');
    const serverId = advertisedServerId;
    let proofSuite: KeyChallengeProofSuite = 'ed25519';
    const obtainCredential = async () => {
      const request = (path: string, input: object) => fetchJson<{ token?: string; error?: string }>(
        new URL(path, server.baseUrl).href, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
      );
      const issue = await request('/v1/auth/challenge', {});
      expect(issue.status).toBe(200);
      const challenge = KeyChallengeV2IssueResponseSchema.parse(issue.data);
      const signing = nacl.sign.keyPair.fromSeed(secret);
      const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite, purpose: 'account', credentialKind: 'account', locator: signing.publicKey,
        challenge: { ...challenge, requireExistingAccount: true },
      });
      const signature = proofSuite === 'ml-dsa-65' ? await signInitialAccountMlDsa65Proof(signingInput, secret, randomBytes)
        : nacl.sign.detached(signingInput, signing.secretKey);
      const login = await request('/v1/auth', { proofSuite, challengeId: challenge.challengeId,
        publicKey: encodeBase64(signing.publicKey), signature: encodeBase64(signature), requireExistingAccount: true });
      if (login.status !== 200 || !login.data?.token) {
        throw new Error(`The retained ${mode} Account could not sign in (${login.status}, ${login.data?.error ?? 'no error code'})`);
      }
      return { token: login.data.token };
    };
    const signInUi = (withAccountLifecycle: boolean) => connectUiSignedInActionClient({
      serverUrl: observableHome.baseUrl, addressAnchorUrl: server.baseUrl, accountSecret: secret,
      accountEncryptionMode: mode, withAccountLifecycle,
    });
    async function signIn() {
      if (mode === 'plain') return signInUi(false);
      const login = await obtainCredential();
      const auth = await createTestTerminalAuth(server.baseUrl, {
        ...login, accountSigningSeed: secret, publicKeyBase64: encodeBase64(nacl.sign.keyPair.fromSeed(secret).publicKey),
        accountMachineKey: deriveAccountMachineKeyFromRecoverySecret(secret),
      }, proofSuite);
      const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
      if (!credentials) throw new Error('The retained terminal credential could not be decoded');
      const executor = createCliActionExecutorFromCredentials({
        credentials, readCredentials: async () => credentials, serverId, serverIdentityId: serverId,
        serverApiUrl: observableHome.baseUrl,
      });
      const execute = (actionId: ActionId, input: unknown, confirmed: boolean) => executor.execute(actionId, input, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId: serverId,
        actionRequestId: randomUUID(), ...(confirmed ? { presentUserConfirmation: { actionId } } : {}),
      });
      return {
        execute: (actionId: ActionId, input: unknown) => execute(actionId, input, false),
        executeConfirmed: (actionId: ActionId, input: unknown) => execute(actionId, input, true),
        close: async () => {},
      };
    }
    type Client = Awaited<ReturnType<typeof signIn>>;
    async function read(client: Client) {
      const result = await client.execute('artifact.get', { artifactId });
      if (!result.ok) throw new Error(`Personal Artifact read refused: ${result.errorCode} (${result.error})`);
      const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(result.result);
      if (!artifact) throw new Error('The original personal Artifact is missing');
      return artifact;
    }
    const persistedRevision = await (async () => {
      const writer = await signIn();
      try {
        const loaded = await read(writer);
        expect(loaded).toMatchObject({ artifactId, ownerAccountId: accountId, header, revision, body: originalBody });
        if (mode === 'e2ee') {
          // A released Account can decrypt its old Artifact before enrollment. The
          // current writer requires the recipient published by the upgrade owner.
          const login = await obtainCredential();
          await enrollAccountPqWithRecoverySecret({ accountId, homeId: serverId, serverBaseUrl: server.baseUrl,
            token: login.token, recoverySecret: secret, credentialIsCurrent: async () => true });
          proofSuite = 'ml-dsa-65';
        }
        const edited = await writer.executeConfirmed('artifact.update', {
          artifactId, header: loaded.header, expectedRevision: loaded.revision, body: 'Edited by the upgraded client',
        });
        if (!edited.ok) throw new Error(`Personal Artifact edit refused: ${edited.errorCode}`);
        return ArtifactActionOutputSchemasV1['artifact.update'].parse(edited.result).revision;
      } finally { await writer.close(); }
    })();
    const retainedLogin = await obtainCredential();
    const reader = await signIn();
    try {
      observableHome.clear();
      const reopened = await read(reader);
      expect(reopened).toMatchObject({ artifactId, ownerAccountId: accountId, header,
        revision: persistedRevision, body: 'Edited by the upgraded client' });
      expect((await read(reader)).revision).toEqual(persistedRevision);
      expect(observableHome.entries().filter(request => request.path.startsWith('/v1/artifacts')
        && ['PATCH', 'PUT', 'DELETE'].includes(request.method))).toEqual([]);
    } finally { await reader.close(); }
    const erasureClient = await signInUi(true);
    try {
      expect(await erasureClient.executeConfirmed('account.delete', { serverId: erasureClient.serverId, accountId }))
        .toMatchObject({ ok: true, result: { status: 'deleted' } });
    } finally { await erasureClient.close(); }
    const after = await fetch(new URL('/v1/account/profile', server.baseUrl), {
      headers: { Authorization: `Bearer ${retainedLogin.token}` },
    });
    expect(after.status).toBe(401);
  });
});
