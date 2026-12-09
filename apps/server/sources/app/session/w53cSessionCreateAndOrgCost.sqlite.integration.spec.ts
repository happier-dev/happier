import { randomUUID } from 'node:crypto';
import { encodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1, type SessionInitialAccessMaterializedV1 } from '@happier-dev/protocol';
import { getArtifactTeamResourceStoredKindsV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { applyInitialSessionAccessInTx } from '@/app/session/access/sessionAccessGrantService';
import { setSessionAttentionStandingsInTx, setWorkflowFolderAssignmentsInTx } from '@/app/session/organization/organizationMutations';
import { hashSessionOrganizationKey } from '@/app/session/organization/hashKeys';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

function countTableSql(
  fingerprints: readonly Readonly<{ table: string | null; verb: string; count: number }>[] | undefined,
  table: string,
  verbs?: readonly string[],
): number {
  let total = 0;
  const upperVerbs = verbs?.map((v) => v.toUpperCase());
  for (const fp of fingerprints ?? []) {
    if (fp.table !== table) continue;
    if (upperVerbs && !upperVerbs.includes(fp.verb.toUpperCase())) continue;
    total += fp.count;
  }
  return total;
}

describe('W53-C Session Creation & Organization SQL cost contracts (SQLite)', () => {
  let harness: LightSqliteHarness;
  const authentication = createPresentUserSessionAccessAuthentication();

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-w53c-sqlcost-',
      initAuth: false,
      env: {
        HAPPIER_SQL_TELEMETRY: '1',
        HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
      },
    });
  }, 180_000);

  afterAll(async () => {
    await harness?.close();
  });

  afterEach(async () => {
    await harness.resetDbTables([
      () => db.sessionDataKeyEnvelope.deleteMany(),
      () => db.sessionGrant.deleteMany(),
      () => db.sessionAttentionStanding.deleteMany(),
      () => db.organizationFolderAssignment.deleteMany(),
      () => db.sessionOrganizationFolder.deleteMany(),
      () => db.sessionOrganizationCheckpoint.deleteMany(),
      () => db.accountChange.deleteMany(),
      () => db.artifact.deleteMany(),
      () => db.teamMembership.deleteMany(),
      () => db.team.deleteMany(),
      () => db.userRelationship.deleteMany(),
      () => db.session.deleteMany(),
      () => db.account.deleteMany(),
    ]);
  });

  it('batches setSessionAttentionStandingsInTx in O(1) SQL across 25 sessions for set/update/clear', async () => {
    const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
    const sessionIds = Array.from({ length: 25 }, () => randomUUID());
    await db.session.createMany({
      data: sessionIds.map((id) => ({
        id,
        accountId: owner.id,
        tag: `sess-${id}`,
        metadata: '{}',
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
      })),
    });

    const setTrue = await captureSqlTelemetry(() =>
      inTx((tx) => setSessionAttentionStandingsInTx(tx, {
        accountId: owner.id,
        sessionIds,
        request: { standing: true },
        authentication,
      })),
    );
    expect(setTrue.result).toHaveLength(25);
    expect(setTrue.result.every((r) => 'standing' in r && r.standing?.standing === true)).toBe(true);
    const createStandingSql = countTableSql(setTrue.summary?.sqlFingerprints, 'SessionAttentionStanding');

    const setFalse = await captureSqlTelemetry(() =>
      inTx((tx) => setSessionAttentionStandingsInTx(tx, {
        accountId: owner.id,
        sessionIds,
        request: { standing: false },
        authentication,
      })),
    );
    expect(setFalse.result).toHaveLength(25);
    expect(setFalse.result.every((r) => 'standing' in r && r.standing?.standing === false)).toBe(true);
    const updateStandingSql = countTableSql(setFalse.summary?.sqlFingerprints, 'SessionAttentionStanding');

    const clearAll = await captureSqlTelemetry(() =>
      inTx((tx) => setSessionAttentionStandingsInTx(tx, {
        accountId: owner.id,
        sessionIds,
        request: { standing: null },
        authentication,
      })),
    );
    expect(clearAll.result).toHaveLength(25);
    expect(clearAll.result.every((r) => 'standing' in r && r.standing === null)).toBe(true);
    const clearStandingSql = countTableSql(clearAll.summary?.sqlFingerprints, 'SessionAttentionStanding');

    console.log('[W53C_METRIC] standings_sql:', JSON.stringify({ createStandingSql, updateStandingSql, clearStandingSql }));
    expect(createStandingSql).toBeLessThanOrEqual(4);
    expect(updateStandingSql).toBeLessThanOrEqual(4);
    expect(clearStandingSql).toBeLessThanOrEqual(4);
  });

  it('batches setWorkflowFolderAssignmentsInTx in O(1) SQL across 16 workflows', async () => {
    const owner = await db.account.create({ data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' } });
    const folder = await db.sessionOrganizationFolder.create({
      data: {
        accountId: owner.id,
        folderKey: 'wf-folder',
        folderHash: hashSessionOrganizationKey('wf-folder'),
      },
      select: { id: true },
    });
    const workflowKind = getArtifactTeamResourceStoredKindsV1().workflows[0]!;
    const workflowIds = Array.from({ length: 16 }, () => randomUUID());
    await db.artifact.createMany({
      data: workflowIds.map((id) => ({
        id,
        accountId: owner.id,
        kind: workflowKind,
        header: Buffer.from('{}'),
        body: Buffer.from('{}'),
        dataEncryptionKey: Buffer.from('k'),
      })),
    });

    const assignMeasured = await captureSqlTelemetry(() =>
      inTx((tx) => setWorkflowFolderAssignmentsInTx(tx, {
        accountId: owner.id,
        entityIds: workflowIds,
        folderId: folder.id,
      })),
    );
    expect(assignMeasured.result).toHaveLength(16);
    expect(assignMeasured.result.every((r) => 'folderId' in r && r.folderId === folder.id && r.previousFolderId === null)).toBe(true);

    const assignmentSql = countTableSql(assignMeasured.summary?.sqlFingerprints, 'OrganizationFolderAssignment');
    const artifactSql = countTableSql(assignMeasured.summary?.sqlFingerprints, 'Artifact');
    const checkpointSql = countTableSql(assignMeasured.summary?.sqlFingerprints, 'SessionOrganizationCheckpoint');

    console.log('[W53C_METRIC] workflow_folder_sql:', JSON.stringify({ assignmentSql, artifactSql, checkpointSql }));
    expect(assignmentSql).toBeLessThanOrEqual(4);
    expect(artifactSql).toBeLessThanOrEqual(4);
    expect(checkpointSql).toBeLessThanOrEqual(2);
  });

  it('batches applyInitialSessionAccessInTx direct account grants, recipient checks, and E2EE envelopes for 12 collaborators', async () => {
    const ownerKp = tweetnacl.box.keyPair();
    const ownerKeys = createSignedAccountContentBinding(ownerKp.publicKey);
    const owner = await db.account.create({
      data: {
        publicKey: ownerKeys.publicKey,
        encryptionMode: 'e2ee',
        contentPublicKey: Buffer.from(ownerKeys.contentPublicKey),
        contentPublicKeySig: Buffer.from(ownerKeys.contentPublicKeySig),
      },
    });
    const team = await db.team.create({ data: { name: 'W53C Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });

    const sessionDataKey = tweetnacl.randomBytes(32);
    const collaboratorIds: string[] = [];
    const grants: SessionInitialAccessMaterializedV1['grants'] = [];

    for (let i = 0; i < 12; i += 1) {
      const kp = tweetnacl.box.keyPair();
      const binding = createSignedAccountContentBinding(kp.publicKey);
      const collab = await db.account.create({
        data: {
          publicKey: binding.publicKey,
          encryptionMode: 'e2ee',
          contentPublicKey: Buffer.from(binding.contentPublicKey),
          contentPublicKeySig: Buffer.from(binding.contentPublicKeySig),
        },
        select: { id: true },
      });
      collaboratorIds.push(collab.id);
      await db.teamMembership.create({ data: { teamId: team.id, accountId: collab.id, role: 'member' } });
      const sealed = sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: sessionDataKey,
        recipientPublicKey: binding.contentPublicKey,
        randomBytes: (length) => tweetnacl.randomBytes(length),
      });
      grants.push({
        subject: { kind: 'account', accountId: collab.id },
        accessLevel: 'edit',
        canApprovePermissions: false,
        accountEnvelopeInput: { v: 1 as const, encryptedDataKey: encodeBase64(new Uint8Array(sealed)) },
      });
    }

    const session = await db.session.create({
      data: {
        accountId: owner.id,
        tag: `shared-birth-${randomUUID()}`,
        encryptionMode: 'e2ee',
        metadata: JSON.stringify({}),
        currentStorageState: 'hosted',
      },
      select: { id: true, accountId: true, primaryTeamId: true, encryptionMode: true },
    });

    const measured = await captureSqlTelemetry(() =>
      inTx((tx) => applyInitialSessionAccessInTx(tx, {
        creatorAccountId: owner.id,
        sessionId: session.id,
        initialAccess: { grants },
        authentication,
        newborn: {
          validatedAudience: collaboratorIds,
          session: {
            accountId: session.accountId,
            primaryTeamId: session.primaryTeamId,
            encryptionMode: session.encryptionMode,
          },
        },
      })),
    );

    expect(measured.result.ok).toBe(true);
    if (!measured.result.ok) throw new Error('expected ok');
    expect(measured.result.directShares.map((s) => s.sharedWithUserId)).toEqual(collaboratorIds);
    const storedEnvelopes = await db.sessionDataKeyEnvelope.findMany({ where: { sessionId: session.id } });
    expect(storedEnvelopes).toHaveLength(12);

    const grantInserts = countTableSql(measured.summary?.sqlFingerprints, 'SessionShare', ['INSERT']);
    const envelopeWrites = countTableSql(measured.summary?.sqlFingerprints, 'SessionDataKeyEnvelope', ['INSERT', 'UPDATE', 'SELECT']);
    const accountReads = countTableSql(measured.summary?.sqlFingerprints, 'Account', ['SELECT']);

    console.log('[W53C_METRIC] initial_access_sql:', JSON.stringify({ grantInserts, envelopeWrites, accountReads }));
    expect(grantInserts).toBeGreaterThanOrEqual(1);
    expect(grantInserts).toBeLessThanOrEqual(2);
    expect(envelopeWrites).toBeLessThanOrEqual(2);
    expect(accountReads).toBeLessThanOrEqual(6);
  });
});
