import * as accountKeyBinding from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import {
  TeamLabelEnvelopeWorkV1Schema,
  type TeamLabelEnvelopeBindingV1,
} from '@happier-dev/protocol/teams';
import {
  parsePrivateLabelStoredV1,
  PrivateLabelStoredV1Schema,
  projectPrivateLabelForRecipientV1,
  serializePrivateLabelStoredV1,
  type PrivateLabelStoredV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';
import { openCliPrivateLabelForAccount } from '../../../../cli/src/api/privateLabels';
import type { AccountEncryptionCredentials } from '../../../../cli/src/persistence';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import {
  prepareCurrentE2eePrivateLabelForAccount,
  storedPlainPrivateLabel,
} from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { readTeamLabelEnvelopeWorkInTx } from './labelEnvelopes';
import { admitTeamMemberInTx } from './memberships/membershipService';
import { TEAM_CHANGE_ENTITY_ID } from './teamChanges';
import { registerTeamGroupRoutes } from './groups/registerTeamGroupRoutes';

describe('Team label envelope repair for credential, external-key and Pool labels', () => {
  let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
  let app: ReturnType<typeof createAuthenticatedTestApp>;
  beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
      tempDirPrefix: 'happier-team-label-envelopes-',
      initAuth: false,
      env: {
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_SQL_TELEMETRY: '1',
        HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
      },
    });
    app = createAuthenticatedTestApp();
    registerTeamGroupRoutes(app);
    await app.ready();
  }, 180_000);
  afterAll(async () => {
    if (app) await app.close();
    if (harness) await harness.close();
  });

  async function e2eeAccount() {
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();
    const account = await db.account.create({
      data: {
        encryptionMode: 'e2ee',
        publicKey: Buffer.from(signing.publicKey).toString('hex'),
        contentPublicKey: new Uint8Array(content.publicKey),
        contentPublicKeySig: signAccountContentKeyBindingV1({
          accountSigningSecretKey: signing.secretKey,
          contentPublicKey: content.publicKey,
        }),
      },
    });
    return { account, content };
  }

  it('requires every ready Team reader when creating a label and admits a pending reader without an envelope', async () => {
    const owner = await createRotatedE2eeAccount({ seed: 140 });
    const ready = await createRotatedE2eeAccount({ seed: 141 });
    const { account: pending } = await e2eeAccount();
    const team = await db.team.create({ data: { name: 'Mixed enrollment labels', memberships: { create: [
      { accountId: owner.accountId, role: 'owner' },
      { accountId: ready.accountId, role: 'member' },
      { accountId: pending.id, role: 'member' },
    ] } } });
    const binding = { entity: 'team_group', field: 'name', id: crypto.randomUUID() } as const;
    const label = await prepareCurrentE2eePrivateLabelForAccount(owner.accountId, binding, 'Mixed label', {
      accountIds: [ready.accountId],
    });
    const create = (name: PrivateLabelStoredV1) => app.inject({
      method: 'POST', url: homeDomainActionPathForMethod('teams.groups.create', 'POST'),
      headers: { 'x-test-user-id': owner.accountId },
      payload: { v: 1, teamId: team.id, groupId: binding.id, requestKey: binding.id, name },
    });
    const incomplete = await create({ ...label, recipients: label.recipients.filter(row => row.accountId !== ready.accountId) });
    expect(incomplete.statusCode, incomplete.body).toBe(400);
    expect(incomplete.json()).toEqual({ error: 'invalid_team_input' });
    const saved = await create(label);
    expect(saved.statusCode, saved.body).toBe(200);
    const persisted = await db.teamGroup.findUniqueOrThrow({ where: { id: binding.id } });
    expect(parsePrivateLabelStoredV1(persisted.name)).toMatchObject({ kind: 'current', stored: label });
  });

  it('repairs a Team label for ready readers and repairs the pending reader when they enroll', async () => {
    const owner = await createRotatedE2eeAccount({ seed: 130 });
    const member = await createRotatedE2eeAccount({ seed: 131 });
    const { account: outsider } = await e2eeAccount();
    const { account: pendingMember } = await e2eeAccount();
    const team = await db.team.create({ data: { name: 'Current label recipients' } });
    await db.teamMembership.createMany({ data: [
      { teamId: team.id, accountId: owner.accountId, role: 'owner' },
      { teamId: team.id, accountId: member.accountId, role: 'member' },
      { teamId: team.id, accountId: pendingMember.id, role: 'member' },
    ] });
    const binding = { entity: 'team_group', field: 'name', id: crypto.randomUUID() } as const;
    const label = await prepareCurrentE2eePrivateLabelForAccount(owner.accountId, binding, 'Current binding');
    await db.teamGroup.create({ data: { id: binding.id, teamId: team.id, name: serializePrivateLabelStoredV1(label) } });
    const work = async (accountId: string) => {
      const result = await app.inject({ method: 'GET', url: '/v2/teams/label-envelopes',
        headers: { 'x-test-user-id': accountId } });
      expect(result.statusCode).toBe(200);
      return TeamLabelEnvelopeWorkV1Schema.parse(result.json());
    };
    expect(await work(outsider.id)).toEqual({ teams: [] });
    const repair = async (readerIds: readonly string[], checkOutsider = false) => {
      const [item] = (await work(owner.accountId)).teams.flatMap(item => item.labels);
      expect(item?.binding).toEqual(binding);
      if (!item?.label.recipientEnvelope) throw new Error('Expected the original owner envelope');
      const dataKey = openEncryptedDataKeyEnvelopeV1({
        envelope: decodeBase64(item.label.recipientEnvelope.encryptedDataKey),
        recipient: owner.currentRecipient, purpose: 'private-label', kem: await loadXWingDraft11(),
      });
      if (!dataKey) throw new Error('Expected the owner to open the label key');
      const repaired = await sealSavedSecretResourceRecipientEnvelopesV1({
        recipients: item.recipients, resourceDataKey: dataKey, randomBytes: tweetnacl.randomBytes,
        purpose: 'private-label', homeId: await getOrCreateServerIdentityId(),
        actor: { accountId: owner.accountId, readXWingPublicKey: async () => owner.currentRecipient.publicKey }, admits: () => true,
      });
      expect(repaired.map(row => row.recipientAccountId).sort()).toEqual([...readerIds].sort());
      const recipients = repaired.map(row => ({
        accountId: row.recipientAccountId, envelope: { encryptedDataKey: row.encryptedDataKey,
          recipientContentPublicKeyFingerprint: row.recipientContentPublicKeyFingerprint },
      }));
      const publish = (accountId: string) => app.inject({ method: 'PATCH', url: '/v2/teams/label-envelopes',
        headers: { 'x-test-user-id': accountId },
        payload: { teamId: team.id, labels: [{ binding, label: { content: item.label.content, recipients } }] },
      });
      if (checkOutsider) expect((await publish(outsider.id)).statusCode).toBe(403);
      const response = await publish(owner.accountId);
      expect(response.statusCode, response.body).toBe(200);
      const row = await db.teamGroup.findUniqueOrThrow({ where: { id: binding.id } });
      const stored = parsePrivateLabelStoredV1(row.name);
      if (stored.kind !== 'current') throw new Error('Expected the repaired stored label');
      expect(stored.stored.content).toEqual(label.content);
      return stored.stored;
    };
    const opens = (stored: PrivateLabelStoredV1, account: typeof member) => openCliPrivateLabelForAccount({
      binding, label: projectPrivateLabelForRecipientV1({ stored, recipientAccountId: account.accountId }),
      readPolicy: { kind: 'team-resource' },
      encryption: { type: 'rotatedContent', contentRoot: account.rotatedRoot, recoveryLocator: new Uint8Array(32) },
    });
    const first = await repair([owner.accountId, member.accountId], true);
    expect(await opens(first, member)).toBe('Current binding');
    expect(first.recipients.some(row => row.accountId === pendingMember.id)).toBe(false);
    expect(await work(owner.accountId)).toEqual({ teams: [] });

    const late = await createRotatedE2eeAccount({ existingAccountId: pendingMember.id, seed: 132 });
    const second = await repair([owner.accountId, member.accountId, late.accountId]);
    expect(await opens(second, late)).toBe('Current binding');
    const alreadyPrepared = second.recipients.filter(row => row.accountId !== late.accountId);
    expect(alreadyPrepared).toHaveLength(first.recipients.length);
    expect(alreadyPrepared).toEqual(expect.arrayContaining(first.recipients));
    expect(await work(owner.accountId)).toEqual({ teams: [] });
    expect(await work(member.accountId)).toEqual({ teams: [] });
  });

  it.skipIf(process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID !== undefined)('discovers the one owed label and performs no classical binding verification once all 1,001 labels are prepared', async () => {
    const owner = await createRotatedE2eeAccount();
    const newcomer = await createRotatedE2eeAccount();
    const team = await db.team.create({ data: { name: 'Label census at scale' } });
    const members = Array.from({ length: 198 }, () => ({ id: crypto.randomUUID(), encryptionMode: 'plain' }));
    await db.account.createMany({ data: members });
    await db.teamMembership.createMany({ data: [
      { teamId: team.id, accountId: owner.accountId, role: 'owner' },
      { teamId: team.id, accountId: newcomer.accountId, role: 'member' },
      ...members.map(({ id }) => ({ teamId: team.id, accountId: id, role: 'member' as const })),
    ] });
    const owedId = crypto.randomUUID();
    const prepared = await prepareCurrentE2eePrivateLabelForAccount(owner.accountId,
      { entity: 'team_group', field: 'name', id: owedId }, 'Prepared label', { accountIds: [newcomer.accountId] });
    const current = serializePrivateLabelStoredV1(prepared);
    const missing = serializePrivateLabelStoredV1({ ...prepared, recipients: prepared.recipients.filter(row => row.accountId === owner.accountId) });
    await db.teamGroup.createMany({ data: [
      { id: owedId, teamId: team.id, name: missing },
      ...Array.from({ length: 1_000 }, () => ({ teamId: team.id, name: current })),
    ] });

    const queries: string[] = [];
    const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
    onDbClientQuery(client, event => queries.push(event.query));
    // The route opens a separate read-only snapshot, so observe the owner on this client.
    const readWork = () => client.$transaction(tx => readTeamLabelEnvelopeWorkInTx(tx, owner.accountId));
    const parses = vi.spyOn(PrivateLabelStoredV1Schema, 'safeParse');
    const reparses = vi.spyOn(PrivateLabelStoredV1Schema, 'parse');
    const bindings = vi.spyOn(accountKeyBinding, 'verifyAccountContentKeyBindingV1');
    try {
      const work = TeamLabelEnvelopeWorkV1Schema.parse(await readWork());
      expect(work.teams.flatMap(row => row.labels.map(label => label.binding.id))).toEqual([owedId]);
      expect(queries.filter(query => query.includes('TeamGroup') && query.startsWith('SELECT')).length).toBe(1);
      expect({ parses: parses.mock.calls.length, reparses: reparses.mock.calls.length }).toEqual({ parses: 0, reparses: 0 });
      await db.teamGroup.update({ where: { id: owedId }, data: { name: current } });
      bindings.mockClear();
      queries.length = 0;
      expect(await readWork()).toEqual({ teams: [] });
      expect(queries.filter(query => query.includes('TeamGroup') && query.startsWith('SELECT'))).toHaveLength(1);
      expect(bindings).not.toHaveBeenCalled();
    } finally {
      bindings.mockRestore();
      parses.mockRestore();
      reparses.mockRestore();
      await client.$disconnect();
    }
  });

  it('delivers existing label keys to a later member and keeps non-members and ciphertext out', async () => {
    const a = await createRotatedE2eeAccount();
    const nora = await createRotatedE2eeAccount();
    const outsider = await e2eeAccount();
    const team = await db.team.create({ data: { name: 'Credential labels' } });
    const admitted = await inTx((tx) =>
      admitTeamMemberInTx(tx, {
        teamId: team.id,
        accountId: a.accountId,
        role: 'owner',
        historyAccess: 'all_existing',
      }),
    );
    if (!admitted.ok) throw new Error('Owner fixture admission failed');
    const membership = await db.teamMembership.findUniqueOrThrow({
      where: { teamId_accountId: { teamId: team.id, accountId: a.accountId } },
    });

    const resourceId = crypto.randomUUID();
    const keyId = crypto.randomUUID();
    const poolId = crypto.randomUUID();
    const plainResourceId = crypto.randomUUID();
    const seal = (binding: TeamLabelEnvelopeBindingV1, value: string) =>
      prepareCurrentE2eePrivateLabelForAccount(a.accountId, binding, value);
    const sealed = new Map<
      string,
      {
        binding: TeamLabelEnvelopeBindingV1;
        stored: PrivateLabelStoredV1;
        value: string;
      }
    >();
    for (const [binding, value] of [
      [
        {
          entity: 'team_credential_resource',
          field: 'displayName',
          id: resourceId,
        },
        'Shared Anthropic',
      ],
      [
        {
          entity: 'team_credential_external_api_key',
          field: 'label',
          id: keyId,
        },
        'CI key',
      ],
      [{ entity: 'machine_pool', field: 'name', id: poolId }, 'Build pool'],
      [
        { entity: 'machine_pool', field: 'description', id: poolId },
        'Fast runners',
      ],
    ] as const)
      sealed.set(`${binding.entity}:${binding.field}`, {
        binding,
        stored: await seal(binding, value),
        value,
      });
    const stored = (key: string) =>
      serializePrivateLabelStoredV1(sealed.get(key)!.stored);
    const resourceRow = {
      teamId: team.id,
      custodianAccountId: a.accountId,
      disclosureCeiling: '{}',
      sessionUsePolicy: 'personal_allowed',
      sourceBindingJson: '{}',
    };
    await db.teamCredentialResource.create({
      data: {
        id: resourceId,
        ...resourceRow,
        displayName: stored('team_credential_resource:displayName'),
      },
    });
    await db.teamCredentialResource.create({
      data: {
        id: plainResourceId,
        ...resourceRow,
        displayName: storedPlainPrivateLabel('Plain label'),
      },
    });
    await db.teamCredentialExternalApiKey.create({
      data: {
        id: keyId,
        resourceId,
        teamMembershipId: membership.id,
        label: stored('team_credential_external_api_key:label'),
        displayPrefix: 'hk_',
        secretDigest: crypto.randomUUID(),
      },
    });
    await db.machinePool.create({
      data: {
        id: poolId,
        accountId: a.accountId,
        teamId: team.id,
        name: stored('machine_pool:name'),
        description: stored('machine_pool:description'),
      },
    });

    const joined = await inTx((tx) =>
      admitTeamMemberInTx(tx, {
        teamId: team.id,
        accountId: nora.accountId,
        role: 'member',
        historyAccess: 'all_existing',
      }),
    );
    expect(joined.ok).toBe(true);

    const group = await db.teamGroup.create({
      data: { teamId: team.id, name: storedPlainPrivateLabel('Discussion readers') },
    });
    const joinedMembership = await db.teamMembership.findUniqueOrThrow({
      where: { teamId_accountId: { teamId: team.id, accountId: nora.accountId } },
    });
    await db.teamGroupMembership.create({
      data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: joinedMembership.id, nativeContribution: true },
    });
    for (const principalKind of ['team', 'group'] as const) {
      const discussion = await db.discussion.create({
        data: {
          ownerAccountId: a.accountId, createdByAccountId: a.accountId, encryptionMode: 'plain',
          creationLocalId: crypto.randomUUID(), creationEqualityEvidenceV1: {}, lastMessageAt: new Date(),
          dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
          titleContent: { t: 'plain', v: { v: 1, title: `${principalKind} discussion` } },
        },
      });
      await db.discussionGrant.create({
        data: {
          discussionId: discussion.id, principalKind, accessLevel: 'view', createdByAccountId: a.accountId,
          ...(principalKind === 'team' ? { teamId: team.id } : { teamGroupId: group.id }),
        },
      });
    }
    const discussionFeed = () => db.accountChange.findMany({
      where: { kind: 'discussion' }, select: { accountId: true, entityId: true, cursor: true },
      orderBy: [{ accountId: 'asc' }, { entityId: 'asc' }],
    });

    const readStored = async () =>
      ({
        'team_credential_resource:displayName': (
          await db.teamCredentialResource.findUniqueOrThrow({
            where: { id: resourceId },
          })
        ).displayName,
        'team_credential_external_api_key:label': (
          await db.teamCredentialExternalApiKey.findUniqueOrThrow({
            where: { id: keyId },
          })
        ).label,
        'machine_pool:name': (
          await db.machinePool.findUniqueOrThrow({ where: { id: poolId } })
        ).name,
        'machine_pool:description': (
          await db.machinePool.findUniqueOrThrow({ where: { id: poolId } })
        ).description!,
      }) as Record<string, string>;
    const rotatedCredentials = (contentRoot: Uint8Array): AccountEncryptionCredentials =>
      ({ type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32) });
    const ownerEncryption = rotatedCredentials(a.rotatedRoot);
    const memberEncryption = rotatedCredentials(nora.rotatedRoot);
    const openFor = async (
      serialized: string,
      binding: TeamLabelEnvelopeBindingV1,
      accountId: string,
      encryption: AccountEncryptionCredentials | null,
    ) => {
      const parsed = parsePrivateLabelStoredV1(serialized);
      if (parsed.kind !== 'current') return null;
      const label = projectPrivateLabelForRecipientV1({
        stored: parsed.stored,
        recipientAccountId: accountId,
      });
      if (!label.recipientEnvelope) return null;
      return openCliPrivateLabelForAccount({
        binding,
        label,
        readPolicy: { kind: 'team-resource' },
        encryption,
      });
    };
    for (const [key, value] of Object.entries(await readStored())) {
      expect(
        await openFor(
          value,
          sealed.get(key)!.binding,
          nora.accountId,
          memberEncryption,
        ),
      ).toBeNull();
    }

    const work = async (accountId: string) =>
      TeamLabelEnvelopeWorkV1Schema.parse(
        (
          await app.inject({
            method: 'GET',
            url: '/v2/teams/label-envelopes',
            headers: { 'x-test-user-id': accountId },
          })
        ).json(),
      );
    expect((await work(outsider.account.id)).teams).toEqual([]);
    expect((await work(nora.accountId)).teams).toEqual([]);
    const pending = await work(a.accountId);
    const teamWork = pending.teams.find((row) => row.teamId === team.id);
    expect(
      teamWork?.labels
        .map((row) => `${row.binding.entity}:${row.binding.field}`)
        .sort(),
    ).toEqual([...sealed.keys()].sort());

    const kem = await loadXWingDraft11();
    const homeId = await getOrCreateServerIdentityId();
    const labels = await Promise.all(teamWork!.labels.map(async (item) => {
      const dataKey = openEncryptedDataKeyEnvelopeV1({
        envelope: decodeBase64(
          item.label.recipientEnvelope!.encryptedDataKey,
          'base64',
        ),
        recipient: a.currentRecipient,
        purpose: 'private-label',
        kem,
      });
      if (!dataKey) throw new Error('Fixture key unavailable');
      const sealedRecipients = await sealSavedSecretResourceRecipientEnvelopesV1({
        recipients: item.recipients,
        resourceDataKey: dataKey,
        purpose: 'private-label',
        homeId,
        actor: { accountId: a.accountId, readXWingPublicKey: async () => a.currentRecipient.publicKey }, admits: () => true,
        randomBytes: tweetnacl.randomBytes,
      });
      const recipients = sealedRecipients.map((row) => ({
        accountId: row.recipientAccountId,
        envelope: {
          encryptedDataKey: row.encryptedDataKey,
          recipientContentPublicKeyFingerprint:
            row.recipientContentPublicKeyFingerprint,
        },
      }));
      expect(recipients.map((row) => row.accountId).sort()).toEqual(
        [a.accountId, nora.accountId].sort(),
      );
      return {
        binding: item.binding,
        label: { content: item.label.content, recipients },
      };
    }));
    const publish = (accountId: string, submitted = labels) =>
      app.inject({
        method: 'PATCH',
        url: '/v2/teams/label-envelopes',
        headers: { 'x-test-user-id': accountId },
        payload: { teamId: team.id, labels: submitted },
      });
    expect((await publish(outsider.account.id)).statusCode).toBe(403);
    const readRepairFeed = () =>
      db.accountChange.findMany({
        where: {
          accountId: nora.accountId,
          OR: [
            { kind: 'account', entityId: TEAM_CHANGE_ENTITY_ID },
            { kind: 'machinePool', entityId: poolId },
          ],
        },
        select: { kind: true, entityId: true, cursor: true },
        orderBy: { kind: 'asc' },
      });
    const beforeRepair = await readRepairFeed();
    const beforeDiscussions = await discussionFeed();
    const teamLabels = labels.filter(item => item.binding.entity !== 'machine_pool');
    const poolLabels = labels.filter(item => item.binding.entity === 'machine_pool');
    const repairs = [];
    for (const submitted of [teamLabels, poolLabels]) {
      const repair = await captureSqlTelemetry(() => publish(a.accountId, submitted));
      expect(repair.result.statusCode, repair.result.body).toBe(200);
      expect(repair.summary?.sqlCount).toBeGreaterThan(0);
      repairs.push(repair.summary?.sqlFingerprints?.filter(row => row.table?.startsWith('Discussion')));
    }
    expect(repairs).toEqual([[], []]);
    expect(await discussionFeed()).toEqual(beforeDiscussions);
    const afterRepair = await readRepairFeed();
    expect(afterRepair).toHaveLength(2);
    expect(afterRepair.every((row) => !beforeRepair.some(
      (before) => before.kind === row.kind && before.cursor === row.cursor,
    ))).toBe(true);
    const afterRepairStored = await readStored();

    // A second client can have acquired the same owed work before the first
    // committed. Its admitted retry must leave both stored labels and the feed alone.
    const replayed = await publish(a.accountId);
    expect(replayed.statusCode, replayed.body).toBe(200);
    expect(await readStored()).toEqual(afterRepairStored);
    const afterReplay = await readRepairFeed();
    const replayKinds = afterReplay.filter((row) => !afterRepair.some(
      (before) => before.kind === row.kind && before.cursor === row.cursor,
    )).map((row) => row.kind);
    expect(replayKinds).toEqual([]);

    const reordered = labels.map((item) => ({
      ...item,
      label: { ...item.label, recipients: [...item.label.recipients].reverse() },
    }));
    expect((await publish(a.accountId, reordered)).statusCode).toBe(200);
    expect(await readStored()).toEqual(afterRepairStored);
    expect(await readRepairFeed()).toEqual(afterRepair);

    for (const [key, value] of Object.entries(await readStored())) {
      const entry = sealed.get(key)!;
      expect(JSON.parse(value).content).toEqual(entry.stored.content);
      expect(
        await openFor(value, entry.binding, nora.accountId, memberEncryption),
      ).toBe(entry.value);
      expect(
        await openFor(value, entry.binding, a.accountId, ownerEncryption),
      ).toBe(entry.value);
      expect(
        await openFor(
          value,
          entry.binding,
          outsider.account.id,
          null,
        ),
      ).toBeNull();
    }
    expect(
      (
        await db.teamCredentialResource.findUniqueOrThrow({
          where: { id: plainResourceId },
        })
      ).displayName,
    ).toBe(storedPlainPrivateLabel('Plain label'));
    expect((await work(a.accountId)).teams).toEqual([]);

    // Repair cannot reauthor: a different ciphertext under the same binding is refused.
    const changed = await app.inject({
      method: 'PATCH',
      url: '/v2/teams/label-envelopes',
      headers: { 'x-test-user-id': nora.accountId },
      payload: {
        teamId: team.id,
        labels: [
          {
            ...labels[0]!,
            label: {
              ...labels[0]!.label,
              content: (await seal(labels[0]!.binding, 'Changed')).content,
            },
          },
        ],
      },
    });
    expect(changed.statusCode).toBe(409);
  });
});
