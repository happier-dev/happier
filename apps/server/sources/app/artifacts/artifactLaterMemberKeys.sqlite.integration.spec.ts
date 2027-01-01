import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  computeContentPublicKeyFingerprint,
  DeploymentReceiptGetResultV1Schema,
  DeploymentTargetLinkResultV1Schema,
  encodePlainArtifactStoredContent,
  openEncryptedDataKeyEnvelopeV1,
  openSessionDataKeyBundleV0,
  sealEncryptedDataKeyEnvelopeV1,
  sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import { ArtifactOwedRecipientCensusPageV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListPageV1';
import { admitItemRecipientsV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { admitArtifactRecipientsV1, prepareOwedArtifactRecipientKeysV1, type ReadArtifactRecipientAdmissionV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import type { ProjectSourcesUpdateInputV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { hasArtifactEnvelopeRepairCandidatesInTx } from '@/app/artifacts/artifactAccessService';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { openArtifactSealedHeaderV1, sealArtifactHeaderForV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { inTx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqliteTransactionModes } from '@/testkit/observeSqliteRequests';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { DeploymentEnvironmentContentStoredReadV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import {
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
  DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
  DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
  SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1, SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';

// The owner's Team-change wake repair drives the real owed census, key-envelope and read routes;
// only HTTP transport is an adapter, and the owner's key opening stands in for the app's Account cipher.
describe('Artifact keys for later Team and Group members (real SQLite)', () => {
  const serverId = `srv_${'d'.repeat(32)}`;
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-artifact-later-member-',
      initEncrypt: true,
      initAuth: true,
      env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_SERVER_IDENTITY_ID: serverId },
    });
  }, 180_000);
  afterAll(async () => {
    if (harness) await harness.close();
  });

  const protocolHeaders = { 'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
  async function e2eeAccount() {
    const content = tweetnacl.box.keyPair();
    const account = await db.account.create({ data: { ...createSignedAccountContentBinding(content.publicKey), encryptionMode: 'e2ee' } });
    return { id: account.id, secretKey: content.secretKey, publicKey: content.publicKey };
  }
  async function e2eeArtifact(owner: Readonly<{ id: string; publicKey: Uint8Array }>) {
    const dataKey = tweetnacl.randomBytes(32);
    const artifact = await db.artifact.create({ data: {
      id: crypto.randomUUID(), accountId: owner.id,
      header: new TextEncoder().encode('opaque header'), body: new TextEncoder().encode('opaque body'),
      dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: owner.publicKey, randomBytes: tweetnacl.randomBytes })),
      headerVersion: 1, bodyVersion: 1,
    } });
    return { id: artifact.id, dataKey };
  }
  async function currentRecipientAccount() {
    const { accountId, currentRecipient } = await createRotatedE2eeAccount();
    return { id: accountId, currentRecipient };
  }
  type App = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];
  /** The wake as the app runs it, counting each HTTP request it makes. Without a record, the owner chose everybody here. */
  function createWake(app: App, requester: Readonly<{ id: string; secretKey?: Uint8Array }>, recorded?: ItemSharesV1,
    readAdmission?: ReadArtifactRecipientAdmissionV1) {
    const requests: string[] = [];
    const request = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      requests.push(`${method} ${url.split('?')[0]}`);
      const response = await app.inject({ method, url, headers: { 'x-test-user-id': requester.id, ...protocolHeaders }, ...(payload ? { payload } : {}) });
      if (response.statusCode !== 200) throw Object.assign(new Error(response.body), { status: response.statusCode });
      return response.json();
    };
    const run = () => prepareOwedArtifactRecipientKeysV1({
      homeId: serverId,
      randomBytes: tweetnacl.randomBytes,
      actor: { accountId: requester.id },
      readAdmission: readAdmission ?? (census => ({ admits: recorded ? admitItemRecipientsV1(recorded, census.artifactId) : () => true, contentPurpose: 'artifact', privateDetails: true })),
      readOwedPage: cursor => request('GET', `/v1/artifacts/access/recipients/owed${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`),
      openKeys: async census => {
        assert(requester.secretKey, 'A member wake must not receive the owner’s key census');
        const envelope = census.callerDataEncryptionKey ?? census.dataEncryptionKey;
        const dataKey = envelope ? openEncryptedDataKeyEnvelopeV1({
          envelope: privacyKit.decodeBase64(envelope), recipientSecretKeyOrSeed: requester.secretKey }) : null;
        return dataKey ? { dataKey, provenanceDataKey: null } : null;
      },
      commit: input => request('POST', `/v1/artifacts/${input.artifactId}/access/key-envelopes`, input),
    });
    return { requests, run };
  }

  it('seals an existing shared Artifact key for a later Team or Group member, never for an outsider or a removed member', async () => {
    const owner = await e2eeAccount();
    const early = await currentRecipientAccount();
    const removed = await currentRecipientAccount();
    const later = await currentRecipientAccount();
    const groupLater = await currentRecipientAccount();
    const outsider = await currentRecipientAccount();
    const team = await db.team.create({ data: { name: 'Artifact audience' } });
    const groupTeam = await db.team.create({ data: { name: 'Artifact group audience' } });
    await db.teamMembership.createMany({ data: [
      { teamId: team.id, accountId: owner.id, role: 'owner' },
      { teamId: team.id, accountId: early.id, role: 'member' },
      { teamId: team.id, accountId: removed.id, role: 'member' },
      { teamId: groupTeam.id, accountId: owner.id, role: 'owner' },
    ] });
    const groupLaterMembership = await db.teamMembership.create({ data: { teamId: groupTeam.id, accountId: groupLater.id, role: 'member' } });
    const group = await db.teamGroup.create({ data: { teamId: groupTeam.id, name: storedPlainPrivateLabel('Reviewers') } });
    const teamShared = await e2eeArtifact(owner);
    const groupShared = await e2eeArtifact(owner);
    const unshared = await e2eeArtifact(owner);
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: teamShared.id, teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id } });
    await db.artifactGrant.create({ data: { principalKind: 'group', artifactId: groupShared.id, teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id } });

    await withAuthenticatedTestApp(artifactsRoutes, async (app) => {
      const opens = async (account: Awaited<ReturnType<typeof currentRecipientAccount>>, artifact: Readonly<{ id: string; dataKey: Uint8Array }>) => {
        const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}`, headers: { 'x-test-user-id': account.id, ...protocolHeaders } });
        if (response.statusCode !== 200) return response.statusCode;
        const opened = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(response.json().dataEncryptionKey),
          recipient: account.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
        return opened !== null && Buffer.from(opened).equals(Buffer.from(artifact.dataKey)) ? 'opened' : 'unopenable';
      };

      // Share time: the members of that moment are owed and prepared.
      await createWake(app, owner).run();
      expect(await opens(early, teamShared)).toBe('opened');

      // The audience changes: one member leaves, one joins the Team, one joins the Group.
      await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: removed.id } } });
      await db.teamMembership.create({ data: { teamId: team.id, accountId: later.id, role: 'member' } });
      await db.teamGroupMembership.create({ data: { teamId: groupTeam.id, teamGroupId: group.id, teamMembershipId: groupLaterMembership.id, nativeContribution: true } });
      expect(await opens(later, teamShared)).toBe(409);
      expect(await opens(groupLater, groupShared)).toBe(409);

      // The Team-change wake: N owed → one owed page, then one fenced commit per owed Artifact; no per-Artifact census.
      const wake = createWake(app, owner);
      await wake.run();
      expect(wake.requests.sort()).toEqual([
        'GET /v1/artifacts/access/recipients/owed',
        `POST /v1/artifacts/${groupShared.id}/access/key-envelopes`,
        `POST /v1/artifacts/${teamShared.id}/access/key-envelopes`,
      ].sort());

      expect(await opens(later, teamShared)).toBe('opened');
      expect(await opens(groupLater, groupShared)).toBe('opened');
      expect(await opens(outsider, teamShared)).toBe(404);
      expect(await opens(removed, teamShared)).toBe(404);
      const recipients = async (artifactId: string) => (await db.artifactKeyEnvelope.findMany({ where: { artifactId }, select: { recipientAccountId: true } }))
        .map(row => row.recipientAccountId).sort();
      // The removed member's earlier wrap is kept (no retraction); the outsider and the unshared Artifact never get one.
      expect(await recipients(teamShared.id)).toEqual([early.id, later.id, removed.id].sort());
      expect(await recipients(groupShared.id)).toEqual([groupLater.id]);
      expect(await recipients(unshared.id)).toEqual([]);

      // Nothing owed: a second wake is exactly one request and commits nothing.
      const before = await db.artifactKeyEnvelope.findMany({ orderBy: { recipientAccountId: 'asc' } });
      const idle = createWake(app, owner);
      await idle.run();
      expect(idle.requests).toEqual(['GET /v1/artifacts/access/recipients/owed']);
      expect(await db.artifactKeyEnvelope.findMany({ orderBy: { recipientAccountId: 'asc' } })).toEqual(before);

      // The owed census is owner-only by query: a member's own wake sees nothing of the owner's Artifacts.
      const memberWake = createWake(app, later);
      await memberWake.run();
      expect(memberWake.requests).toEqual(['GET /v1/artifacts/access/recipients/owed']);
    });
  });

  it("seals nothing for a recipient that the owner's own record doesn't name", async () => {
    const owner = await e2eeAccount();
    const chosen = await currentRecipientAccount();
    const unchosen = await currentRecipientAccount();
    const artifact = await e2eeArtifact(owner);
    await db.artifactGrant.createMany({ data: [chosen, unchosen].map(account => ({ principalKind: 'account' as const, artifactId: artifact.id,
      accountId: account.id, accessLevel: 'view' as const, createdByAccountId: owner.id })) });
    await withAuthenticatedTestApp(artifactsRoutes, async app => {
      await createWake(app, owner, { v: 1, kind: 'item_shares', itemKind: 'artifact', items: [
        { id: artifact.id, audience: { accountIds: [chosen.id], teamIds: [], groupIds: [] } }] }).run();
      expect((await db.artifactKeyEnvelope.findMany({ where: { artifactId: artifact.id } })).map(row => row.recipientAccountId)).toEqual([chosen.id]);
    });
  });

  it.each(['joins after the move', 'is already on the Team'] as const)(
    'opens a moved Environment and its variables after an Admin first signs in when the Admin %s',
    async scenario => {
      const owner = await e2eeAccount();
      const member = await currentRecipientAccount();
      const recoverySecret = tweetnacl.randomBytes(32);
      const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
      const admin = await db.account.create({ data: {
        publicKey: Buffer.from(signing.publicKey).toString('hex'), encryptionMode: 'e2ee', name: 'Alex',
      } });
      const team = await db.team.create({ data: { name: 'Deployment Team' } });
      const addAdmin = () => db.teamMembership.create({ data: { teamId: team.id, accountId: admin.id, role: 'admin' } });
      await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: owner.id, role: 'owner' },
        { teamId: team.id, accountId: member.id, role: 'member' },
      ] });
      const ownerPrincipal = { kind: 'account', accountId: owner.id } as const;
      const teamPrincipal = { kind: 'team', teamId: team.id } as const;
      const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: crypto.randomUUID(), name: 'App',
        repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'acme/app', cloneUrl: 'https://github.com/acme/app.git', visibility: 'private' }, protocol: 'https' },
        owner: ownerPrincipal, audience: [{ principal: ownerPrincipal, level: 'view' }] }));
      assert(created.ok);
      const { source } = created;
      const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
        installationId: crypto.randomUUID(), metadata: '{}' } });
      await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team', teamId: team.id,
        accessLevel: 'admin', createdByAccountId: owner.id } });

      await withAuthenticatedTestApp(app => { artifactsRoutes(app); registerDeploymentRoutes(app); projectSourceRoutes(app); }, async app => {
        const headers = { 'x-test-user-id': owner.id, ...protocolHeaders };
        const artifactId = crypto.randomUUID();
        const environmentId = crypto.randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        const variable = { purpose: 'variable', name: 'APP_REGION', phase: 'runtime', source: { kind: 'value', value: 'test-region' } };
        const content = DeploymentEnvironmentContentStoredReadV1Schema.parse({ name: 'Production', retainPreviousDeployments: 1,
          definition: { kind: 'repository', ref: 'main' }, bindings: [variable] });
        const sealedHeader = await sealSessionDataKeyBundleV0(sealArtifactHeaderForV1(nameArtifactProjectSourceV1({
          kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environmentId,
        }, source.id, ownerPrincipal, owner.id), { artifactId, ownerAccountId: owner.id }), dataKey);
        const artifact = await app.inject({ method: 'POST', url: '/v1/artifacts', headers,
          payload: { id: artifactId, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.encodeBase64(sealedHeader),
            body: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(content, dataKey)),
            dataEncryptionKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
              dataKey, recipientPublicKey: owner.publicKey, randomBytes: tweetnacl.randomBytes })) } });
        expect(artifact.statusCode).toBe(200);
        const { headerVersion, bodyVersion } = artifact.json();
        await db.deploymentEnvironment.create({ data: { id: environmentId, projectSourceId: source.id, createdByAccountId: owner.id,
          protection: 'nonProduction', purpose: 'standard', deployerMode: 'members', controllerMachineId: machine.id, referencedSavedSecretRevisions: [],
          contentArtifactId: artifactId, contentHeaderVersion: headerVersion, contentBodyVersion: bodyVersion } });
        const grantsUrl = `/v1/artifacts/${artifactId}/access/grants`;
        await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: owner.id,
          accessLevel: 'admin', createdByAccountId: owner.id } });
        const share = await app.inject({ method: 'PUT', url: grantsUrl, headers,
          payload: { artifactId, principal: teamPrincipal, accessLevel: 'admin' } });
        expect(share.statusCode, share.body).toBe(200);
        const teamAccounts = new Set([owner.id, member.id]);
        const wake = createWake(app, owner, undefined, census => admitArtifactRecipientsV1(census, {
          accountId: owner.id,
          readRecorded: async () => address => address.artifactId === artifactId ? id => teamAccounts.has(id) : () => false,
          readOpenedItem: async () => {
            if (census.artifactId !== artifactId) return null;
            const opened = await openSessionDataKeyBundleV0(sealedHeader, dataKey);
            const header = opened?.status === 'authenticated' ? openArtifactSealedHeaderV1(opened.value, artifactId) : null;
            return header && { ...header, privateDetails: null };
          },
        }));
        const sourceUrl = `/v1/projects/sources/${source.id}`;
        const patchSource = (expectedRevision: number, patch: ProjectSourcesUpdateInputV1['patch']) =>
          app.inject({ method: 'PATCH', url: sourceUrl, headers,
            payload: { serverId, sourceId: source.id, expectedRevision, patch } });
        const memberWaiting = await patchSource(source.revision, { owner: teamPrincipal });
        expect(memberWaiting.json()).toMatchObject({ ok: false, error: 'source_move_documents_unavailable' });
        await wake.run();
        if (scenario === 'is already on the Team') await addAdmin();
        const moved = await patchSource(source.revision, { owner: teamPrincipal });
        expect(moved.statusCode, moved.body).toBe(200);
        expect(moved.json()).toMatchObject({ ok: true, source: { owner: teamPrincipal },
          ...(scenario === 'is already on the Team' ? { documentRecipientsAwaitingSignIn: [{ accountId: admin.id, displayName: 'Alex' }] } : {}) });
        if (scenario === 'joins after the move') expect(moved.json()).not.toHaveProperty('documentRecipientsAwaitingSignIn');
        const withdrawn = await app.inject({ method: 'DELETE', url: grantsUrl, headers, payload: { artifactId, principal: ownerPrincipal } });
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        expect(withdrawn.json().grants).toEqual([expect.objectContaining({ principal: teamPrincipal })]);
        const sourceWithdrawn = await patchSource(moved.json().source.revision, { audience: [] });
        expect(sourceWithdrawn.json()).toMatchObject({ ok: true, source: { owner: teamPrincipal, audience: [] } });
        if (scenario === 'joins after the move') await addAdmin();
        teamAccounts.add(admin.id);
        await db.account.update({ where: { id: admin.id }, data: createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey, signing) });
        await enrollE2eeFixtureAccount(admin.id, recoverySecret);
        const adminHeaders = { ...protocolHeaders, 'x-test-user-id': admin.id };
        const read = () => app.inject({ method: 'GET', url: `/v1/deployments/environments/${environmentId}?serverId=${serverId}`, headers: adminHeaders });
        expect((await read()).statusCode).toBe(409);
        await wake.run();
        const environment = await read();
        expect(environment.statusCode, environment.body).toBe(200);
        expect(environment.json()).toMatchObject({ ok: true, environment: { contentArtifactId: artifactId } });
        const document = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}?projectSourceId=${source.id}`, headers: adminHeaders });
        expect(document.statusCode).toBe(200);
        const openedKey = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(document.json().dataEncryptionKey),
          recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))),
          purpose: 'artifact', kem: await loadXWingDraft11() });
        assert(openedKey);
        expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(document.json().body), openedKey))
          .toEqual({ status: 'authenticated', value: content });
      });
    });

  it('gives a later Team member the keys of a Project’s current setup and telemetry collector pins, never of replaced pins', async () => {
    const publisher = await e2eeAccount();
    const later = await currentRecipientAccount();
    const guest = await currentRecipientAccount();
    const team = await db.team.create({ data: { name: 'Telemetry Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: publisher.id, role: 'owner' } });
    const created = await inTx(tx => createProjectSourceInTx(tx, publisher.id, { serverId, requestKey: crypto.randomUUID(), name: 'metrics',
      repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'acme/metrics', cloneUrl: 'https://github.com/acme/metrics.git', visibility: 'private' }, protocol: 'https' },
      owner: { kind: 'team', teamId: team.id }, audience: [] }));
    assert(created.ok, JSON.stringify(created));
    const source = created.source;

    await withAuthenticatedTestApp(artifactsRoutes, async app => {
      const items = new Map<string, Readonly<{ dataKey: Uint8Array; header: Uint8Array }>>();
      const create = async (kind: string, storedKind: string) => {
        const id = crypto.randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        const header = await sealSessionDataKeyBundleV0(sealArtifactHeaderForV1(
          nameArtifactProjectSourceV1({ kind }, source.id, source.owner, publisher.id), { artifactId: id, ownerAccountId: publisher.id }), dataKey);
        const response = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': publisher.id, ...protocolHeaders },
          payload: { id, kind: storedKind, header: privacyKit.encodeBase64(header),
            body: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ id }, dataKey)),
            dataEncryptionKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
              recipientPublicKey: publisher.publicKey, randomBytes: tweetnacl.randomBytes })) } });
        expect(response.statusCode, response.body).toBe(200);
        items.set(id, { dataKey, header });
        return { id, headerVersion: response.json().headerVersion, bodyVersion: response.json().bodyVersion };
      };
      const createPins = () => create(SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1, SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_STORED_KIND_V1);
      let { revision } = source;
      const update = async (patch: ProjectSourcesUpdateInputV1['patch']) => {
        const saved = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: source.id, expectedRevision: revision, patch }));
        assert(saved.ok, JSON.stringify(saved));
        ({ revision } = saved.source);
      };
      const share = (pins: Awaited<ReturnType<typeof create>>) => update({ audience: [], telemetryCollectorGrant: {
        contentArtifactId: pins.id, contentHeaderVersion: pins.headerVersion, contentBodyVersion: pins.bodyVersion } });
      const setup = await create(PROJECT_SETUP_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_STORED_KIND_V1);
      await update({ attachment: { kind: 'attach', attachment: { purpose: 'setup', ref: { kind: 'doc', artifactId: setup.id },
        contentRevision: { headerVersion: setup.headerVersion, bodyVersion: setup.bodyVersion } } } });
      const replaced = await createPins();
      await share(replaced);
      const pins = await createPins();
      await share(pins);
      await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: later.id, role: 'member' }, { teamId: team.id, accountId: guest.id, role: 'guest' }] });

      // The publisher's App decides for whom it seals by what the item says about itself.
      const wake = createWake(app, publisher, undefined, census => admitArtifactRecipientsV1(census, { accountId: publisher.id,
        readRecorded: async () => () => () => false,
        readOpenedItem: async () => {
          const item = items.get(census.artifactId)!;
          const header = await openSessionDataKeyBundleV0(item.header, item.dataKey);
          const opened = header?.status === 'authenticated' ? openArtifactSealedHeaderV1(header.value, census.artifactId) : null;
          return opened && { ...opened, privateDetails: null };
        } }));
      await wake.run();
      const envelopes = await db.artifactKeyEnvelope.findMany({ where: { artifactId: { in: [...items.keys()] } } });
      expect(new Set(envelopes.map(row => `${row.artifactId}:${row.recipientAccountId}`)))
        .toEqual(new Set([setup, pins].map(({ id }) => `${id}:${later.id}`)));

      const read = (accountId: string) => app.inject({ method: 'GET', url: `/v1/artifacts/${pins.id}?projectSourceId=${source.id}`,
        headers: { 'x-test-user-id': accountId, ...protocolHeaders } });
      const opened = await read(later.id);
      expect(opened.statusCode, opened.body).toBe(200);
      const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(opened.json().dataEncryptionKey),
        recipient: later.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
      assert(dataKey);
      expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(opened.json().body), dataKey))
        .toEqual({ status: 'authenticated', value: { id: pins.id } });
      expect((await read(guest.id)).statusCode).toBe(404);
    });
  });

  it('gives a later Team member the key of a setup its publisher shared with the Project, never somebody else', async () => {
    const publisher = await e2eeAccount();
    const later = await currentRecipientAccount();
    const guest = await currentRecipientAccount();
    const outsider = await currentRecipientAccount();
    const team = await db.team.create({ data: { name: 'Shared setup Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: publisher.id, role: 'owner' } });
    const createSource = async (name: string) => {
      const created = await inTx(tx => createProjectSourceInTx(tx, publisher.id, { serverId, requestKey: crypto.randomUUID(), name,
        repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: `acme/${name}`, cloneUrl: `https://github.com/acme/${name}.git`, visibility: 'private' }, protocol: 'https' },
        owner: { kind: 'team', teamId: team.id }, audience: [] }));
      assert(created.ok, JSON.stringify(created));
      return created.source;
    };
    const source = await createSource('web');
    const withdrawnSource = await createSource('api');
    const artifactChangeCursor = async (artifactId: string) => (await db.accountChange.findUniqueOrThrow({
      where: { accountId_kind_entityId: { accountId: publisher.id, kind: 'artifact', entityId: artifactId } },
    })).cursor;

    await withAuthenticatedTestApp(artifactsRoutes, async app => {
      const publish = async (target: typeof source | null) => {
        const id = crypto.randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        const document = { kind: PROJECT_SETUP_ARTIFACT_KIND_V1, id };
        const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': publisher.id, ...protocolHeaders },
          payload: { id, kind: PROJECT_SETUP_ARTIFACT_STORED_KIND_V1,
            header: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }, dataKey)),
            body: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(document, dataKey)),
            dataEncryptionKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
              recipientPublicKey: publisher.publicKey, randomBytes: tweetnacl.randomBytes })) } });
        expect(created.statusCode, created.body).toBe(200);
        if (!target) return { id, document, revision: 0 };
        const { headerVersion, bodyVersion } = created.json();
        const beforeAttach = await artifactChangeCursor(id);
        const attached = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: target.id, expectedRevision: target.revision,
          patch: { attachment: { kind: 'attach', attachment: { purpose: 'setup', ref: { kind: 'doc', artifactId: id },
            contentRevision: { headerVersion, bodyVersion } } } } }));
        assert(attached.ok, JSON.stringify(attached));
        expect.soft(await artifactChangeCursor(id)).toBeGreaterThan(beforeAttach);
        return { id, document, revision: attached.source.revision };
      };
      const setup = await publish(source);
      const withdrawn = await publish(withdrawnSource);
      const beforeDetach = await artifactChangeCursor(withdrawn.id);
      const detached = await inTx(tx => updateProjectSourceInTx(tx, publisher.id, { serverId, sourceId: withdrawnSource.id, expectedRevision: withdrawn.revision,
        patch: { attachment: { kind: 'detach', purpose: 'setup', ref: { kind: 'doc', artifactId: withdrawn.id } } } }));
      assert(detached.ok, JSON.stringify(detached));
      expect.soft(await artifactChangeCursor(withdrawn.id)).toBeGreaterThan(beforeDetach);
      const personal = await publish(null);
      await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: later.id, role: 'member' }, { teamId: team.id, accountId: guest.id, role: 'guest' }] });

      const read = (accountId: string) => app.inject({ method: 'GET', url: `/v1/artifacts/${setup.id}?projectSourceId=${source.id}`,
        headers: { 'x-test-user-id': accountId, ...protocolHeaders, accept: 'application/vnd.happier.artifact-audience+json' } });
      const waiting = await read(later.id);
      expect(waiting.statusCode, waiting.body).toBe(409);
      expect.soft(waiting.json()).toEqual({ error: 'artifact_content_unavailable', reason: 'key_not_held' });

      // The publisher only opens the App: the Home says that keys are owed, and one pass hands them out.
      expect.soft(await inTx(tx => hasArtifactEnvelopeRepairCandidatesInTx(tx, publisher.id))).toBe(true);
      const wake = createWake(app, publisher);
      await wake.run();
      expect.soft(wake.requests).toEqual(['GET /v1/artifacts/access/recipients/owed', `POST /v1/artifacts/${setup.id}/access/key-envelopes`]);

      const opened = await read(later.id);
      expect(opened.statusCode, opened.body).toBe(200);
      const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(opened.json().dataEncryptionKey),
        recipient: later.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
      assert(dataKey);
      expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(opened.json().body), dataKey))
        .toEqual({ status: 'authenticated', value: setup.document });
      expect(opened.json()).not.toHaveProperty('sharedWithOthers');
      for (const other of [guest, outsider]) expect((await read(other.id)).statusCode).toBe(404);
      expect((await db.artifactKeyEnvelope.findMany({ where: { artifactId: { in: [setup.id, withdrawn.id, personal.id] } } }))
        .map(row => [row.artifactId, row.recipientAccountId])).toEqual([[setup.id, later.id]]);

      for (const [artifact, sharedWithOthers] of [[setup, true], [withdrawn, false], [personal, false]] as const) {
        const ownerRead = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}`, headers: {
          'x-test-user-id': publisher.id, ...protocolHeaders, accept: 'application/vnd.happier.artifact-audience+json',
        } });
        expect(ownerRead.statusCode, ownerRead.body).toBe(200);
        expect.soft(ownerRead.json()).toHaveProperty('sharedWithOthers', sharedWithOthers);
      }

      const idle = createWake(app, publisher);
      await idle.run();
      expect(idle.requests).toEqual(['GET /v1/artifacts/access/recipients/owed']);

      // An ordinary content edit makes the still-attached Source pin stale.
      const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${setup.id}`,
        headers: { 'x-test-user-id': publisher.id, ...protocolHeaders },
        payload: { body: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ ...setup.document, updated: true }, dataKey)),
          expectedHeaderVersion: opened.json().headerVersion, expectedBodyVersion: opened.json().bodyVersion } });
      expect(updated.statusCode, updated.body).toBe(200);
      expect(updated.json()).toMatchObject({ success: true, bodyVersion: opened.json().bodyVersion + 1 });
      const stale = await read(later.id);
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json()).toEqual({ error: 'project_setup_review_unavailable' });
      const ownerRead = await app.inject({ method: 'GET', url: `/v1/artifacts/${setup.id}`, headers: {
        'x-test-user-id': publisher.id, ...protocolHeaders, accept: 'application/vnd.happier.artifact-audience+json',
      } });
      expect(ownerRead.statusCode, ownerRead.body).toBe(200);
      expect(ownerRead.json()).toHaveProperty('sharedWithOthers', false);

      const next = await currentRecipientAccount();
      await db.teamMembership.create({ data: { teamId: team.id, accountId: next.id, role: 'member' } });
      const response = await app.inject({ method: 'GET', url: '/v1/artifacts/access/recipients/owed',
        headers: { 'x-test-user-id': publisher.id, ...protocolHeaders } });
      expect(response.statusCode, response.body).toBe(200);
      const owed = ArtifactOwedRecipientCensusPageV1Schema.parse(response.json());
      expect(owed.items.find(item => item.artifactId === setup.id)?.recipients)
        .toEqual(expect.arrayContaining([expect.objectContaining({ recipientAccountId: next.id })]));
    });
  });

  it('bounds a no-owed request to one existing cursor page', async () => {
    const owner = await e2eeAccount();
    const team = await db.team.create({ data: { name: 'Owner-only Artifact Team' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
    const { id } = await e2eeArtifact(owner);
    const { header, body, dataEncryptionKey, headerVersion, bodyVersion } = await db.artifact.findUniqueOrThrow({
      where: { id }, select: { header: true, body: true, dataEncryptionKey: true, headerVersion: true, bodyVersion: true },
    });
    const ids = Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 }, () => crypto.randomUUID());
    await db.artifact.createMany({ data: ids.map(id => ({
      id, accountId: owner.id, header, body, dataEncryptionKey, headerVersion, bodyVersion,
    })) });
    await db.artifactGrant.createMany({ data: [id, ...ids].map(artifactId => ({
      artifactId, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
    })) });

    await withAuthenticatedTestApp(artifactsRoutes, async app => {
      const page = async (cursor?: string) => {
        const response = await app.inject({ method: 'GET',
          url: `/v1/artifacts/access/recipients/owed${cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`}`,
          headers: { 'x-test-user-id': owner.id, ...protocolHeaders },
        });
        expect(response.statusCode).toBe(200);
        return ArtifactOwedRecipientCensusPageV1Schema.parse(response.json());
      };
      const first = await captureSqliteTransactionModes('Artifact', () => page());
      expect(first.readSnapshots).toBe(1);
      expect(first.result.items).toEqual([]);
      const cursor = first.result.nextCursor;
      assert(cursor !== null);
      const last = await captureSqliteTransactionModes('Artifact', () => page(cursor));
      expect(last.readSnapshots).toBe(1);
      expect(last.result).toEqual({ items: [], nextCursor: null });
      const recipient = await currentRecipientAccount();
      const lastArtifactId = [id, ...ids].sort().at(-1)!;
      await db.artifactGrant.create({ data: {
        artifactId: lastArtifactId, principalKind: 'account', accountId: recipient.id,
        accessLevel: 'view', createdByAccountId: owner.id,
      } });
      const wake = createWake(app, owner);
      await wake.run();
      expect(wake.requests).toEqual([
        'GET /v1/artifacts/access/recipients/owed', 'GET /v1/artifacts/access/recipients/owed',
        `POST /v1/artifacts/${lastArtifactId}/access/key-envelopes`,
      ]);
      expect(await db.artifactKeyEnvelope.findMany({
        where: { recipientAccountId: recipient.id }, select: { artifactId: true },
      })).toEqual([{ artifactId: lastArtifactId }]);
    });
  });

  it('repairs full receipt history for Team readers and only the granted Link history for Group Guests', async () => {
    const owner = await e2eeAccount();
    const member = await currentRecipientAccount();
    const guest = await currentRecipientAccount();
    const ungrantedGuest = await currentRecipientAccount();
    const removedMember = await currentRecipientAccount();
    const team = await db.team.create({ data: { name: 'Deployment readers' } });
    await db.teamMembership.createMany({ data: [
      { teamId: team.id, accountId: owner.id, role: 'owner' },
      { teamId: team.id, accountId: member.id, role: 'member' },
      { teamId: team.id, accountId: ungrantedGuest.id, role: 'guest' },
      { teamId: team.id, accountId: removedMember.id, role: 'member' },
    ] });
    const guestMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: 'guest' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Preview readers') } });
    await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
      teamMembershipId: guestMembership.id, nativeContribution: true } });
    const source = await db.projectSource.create({ data: { createdByAccountId: owner.id, name: 'Preview source',
      owner: { kind: 'account', accountId: owner.id }, attachments: [], audience: [
        { principal: { kind: 'team', teamId: team.id }, level: 'view' },
        { principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' },
      ] } });
    const installationId = crypto.randomUUID();
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, installationId, metadata: '{}' } });
    const otherInstallationId = crypto.randomUUID();
    const otherMachine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
      installationId: otherInstallationId, metadata: '{}' } });
    await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'account',
      accountId: guest.id, accessLevel: 'view', createdByAccountId: owner.id } });
    await withAuthenticatedTestApp(app => { artifactsRoutes(app); registerDeploymentRoutes(app); }, async app => {
      const create = async (kind: string, storedKind: string) => {
        const id = crypto.randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        const document = { kind, id };
        const response = await app.inject({ method: 'POST', url: '/v1/artifacts',
          headers: { 'x-test-user-id': owner.id, ...protocolHeaders }, payload: { id, kind: storedKind,
            header: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ kind }, dataKey)),
            body: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(document, dataKey)),
            dataEncryptionKey: privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
              recipientPublicKey: owner.publicKey, randomBytes: tweetnacl.randomBytes })),
          } });
        expect(response.statusCode, response.body).toBe(200);
        const { headerVersion, bodyVersion } = response.json();
        return { id, document, ref: { contentArtifactId: id, contentHeaderVersion: headerVersion, contentBodyVersion: bodyVersion } };
      };
      const [definition, linkContent, receiptContent, previousReceiptContent] = await Promise.all([
        create(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1),
        create(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1),
        create(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1),
        create(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1),
      ]);
      const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id, createdByAccountId: owner.id,
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id, ...definition.ref } });
      const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: owner.id,
        role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed', ...linkContent.ref,
        machines: { create: { machineId: machine.id, installationId, position: 0, state: 'active' } } } });
      const receipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
        operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), requestedByAccountId: owner.id,
        actionOperationId: crypto.randomUUID(), ...receiptContent.ref } });
      const previousReceipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id,
        operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), requestedByAccountId: owner.id,
        actionOperationId: crypto.randomUUID(), ...previousReceiptContent.ref } });
      await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: receipt.id } });
      await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });
      const ungrantedReceipts = [];
      const ungrantedDeploymentIds: string[] = [];
      for (const targetMachine of [machine, otherMachine]) {
        const otherLinkContent = await create(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
        const otherLink = await db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: owner.id,
          role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed',
          machineId: targetMachine.id, ...otherLinkContent.ref } });
        const content = await create(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1);
        const otherReceipt = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: otherLink.id,
          operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), requestedByAccountId: owner.id,
          actionOperationId: crypto.randomUUID(), requestedAt: new Date('2100-01-01T00:00:00Z'), ...content.ref } });
        ungrantedReceipts.push(content);
        ungrantedDeploymentIds.push(otherReceipt.id);
      }
      const grant = await app.inject({ method: 'PUT', url: `/v1/artifacts/${linkContent.id}/access/grants`,
        headers: { 'x-test-user-id': owner.id, ...protocolHeaders }, payload: { artifactId: linkContent.id,
          principal: { kind: 'group', teamId: team.id, groupId: group.id }, accessLevel: 'view' } });
      expect(grant.statusCode, grant.body).toBe(200);

      const heads = [definition, linkContent, receiptContent, previousReceiptContent];
      const read = (id: string, accountId: string) => app.inject({ method: 'GET', url: `/v1/artifacts/${id}`,
        headers: { 'x-test-user-id': accountId, ...protocolHeaders } });
      for (const artifact of heads) {
        for (const reader of [member, guest]) {
          const denied = await read(artifact.id, reader.id);
          expect(denied.statusCode, artifact.document.kind).toBe(409);
          expect(denied.json()).toMatchObject({ error: 'artifact_content_unavailable' });
        }
      }
      for (const artifact of ungrantedReceipts) {
        const denied = await read(artifact.id, guest.id);
        expect(denied.statusCode, denied.body).toBe(404);
        expect(denied.json()).toEqual({ error: 'Artifact not found' });
      }

      const beforeRemoval = await read(previousReceiptContent.id, removedMember.id);
      expect(beforeRemoval.statusCode).toBe(409);
      expect(beforeRemoval.json()).toMatchObject({ error: 'artifact_content_unavailable' });
      await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: removedMember.id } } });
      await createWake(app, owner).run();

      for (const artifact of [...heads, ...ungrantedReceipts]) {
        const guestAdmitted = heads.includes(artifact);
        const readers = guestAdmitted ? [member, guest] : [member];
        for (const reader of readers) {
          const opened = await read(artifact.id, reader.id);
          expect(opened.statusCode, artifact.document.kind).toBe(200);
          const { dataEncryptionKey, body } = opened.json();
          const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(dataEncryptionKey),
            recipient: reader.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
          assert(dataKey);
          expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(body), dataKey)).toEqual({
            status: 'authenticated', value: artifact.document,
          });
        }
        expect((await read(artifact.id, ungrantedGuest.id)).statusCode).toBe(404);
        expect((await read(artifact.id, removedMember.id)).statusCode).toBe(404);
        if (!guestAdmitted) expect((await read(artifact.id, guest.id)).statusCode).toBe(404);
        const envelopes = await db.artifactKeyEnvelope.findMany({ where: { artifactId: artifact.id },
          select: { recipientAccountId: true }, orderBy: { recipientAccountId: 'asc' } });
        expect(envelopes.map(row => row.recipientAccountId)).toEqual(readers.map(reader => reader.id).sort());
      }

      const historyPath = `/v1/deployments/environments/${environment.id}/deployments`;
      const deploymentRead = (path: string, accountId: string) => app.inject({ method: 'GET',
        url: `${path}?serverId=${serverId}`, headers: { 'x-test-user-id': accountId, ...protocolHeaders } });
      for (const [reader, expectedIds] of [[guest, [receipt.id, previousReceipt.id]],
        [member, [receipt.id, previousReceipt.id, ...ungrantedDeploymentIds]]] as const) {
        const result = await deploymentRead(historyPath, reader.id);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json().items.map((item: { id: string }) => item.id).sort()).toEqual([...expectedIds].sort());
        const get = await deploymentRead(`${historyPath}/${previousReceipt.id}`, reader.id);
        expect(get.statusCode, get.body).toBe(200);
      }
      for (const id of ungrantedDeploymentIds) {
        const result = await deploymentRead(`${historyPath}/${id}`, guest.id);
        expect(result.statusCode, result.body).toBe(404);
        expect(result.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
      }
      const listEnvironments = (accountId: string) => app.inject({ method: 'GET',
        url: `/v1/deployments/environments?serverId=${serverId}&projectSourceId=${source.id}`,
        headers: { 'x-test-user-id': accountId, ...protocolHeaders } });
      const guestInventory = await listEnvironments(guest.id);
      expect(guestInventory.statusCode, guestInventory.body).toBe(200);
      expect(guestInventory.json()).toMatchObject({ currentDeployments: [], servingDeployments: [{ id: receipt.id }] });
      const memberInventory = await listEnvironments(member.id);
      expect(memberInventory.statusCode, memberInventory.body).toBe(200);
      expect(ungrantedDeploymentIds).toContain(memberInventory.json().currentDeployments[0]?.id);

      const destinationContent = await create(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
      const move = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/targets`,
        headers: { 'x-test-user-id': owner.id, ...protocolHeaders }, payload: { serverId, environmentId: environment.id,
          expectedRevision: environment.revision, replacesLinkId: link.id, expectedTargetLinkRevision: link.revision,
          requestKey: crypto.randomUUID(), role: 'runtime', targetId: 'own-server', ...destinationContent.ref,
          machines: [{ machineId: otherMachine.id, installationId: otherInstallationId }] } });
      expect(move.statusCode, move.body).toBe(200);
      const moved = DeploymentTargetLinkResultV1Schema.parse(move.json());
      assert(moved.ok);
      expect(moved.targetLinkId).not.toBe(link.id);
      const createMoveReceipt = async () => {
        const content = await create(DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1);
        const row = await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: moved.targetLinkId,
          operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(), requestedByAccountId: owner.id,
          actionOperationId: crypto.randomUUID(), ...content.ref } });
        return { content, path: `${historyPath}/${row.id}`, id: row.id };
      };
      const movedReceipt = await createMoveReceipt();
      expect((await deploymentRead(movedReceipt.path, owner.id)).statusCode).toBe(200);
      const awaitingKey = await deploymentRead(movedReceipt.path, guest.id);
      expect(awaitingKey.statusCode, awaitingKey.body).toBe(409);
      expect(awaitingKey.json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
      expect((await read(movedReceipt.content.id, guest.id)).statusCode).toBe(409);
      await createWake(app, owner).run();
      const guestReceipt = await deploymentRead(movedReceipt.path, guest.id);
      expect(guestReceipt.statusCode, guestReceipt.body).toBe(200);
      expect(DeploymentReceiptGetResultV1Schema.parse(guestReceipt.json())).toMatchObject({ ok: true, deployment: { id: movedReceipt.id } });
      const movedHistory = await deploymentRead(historyPath, guest.id);
      expect(movedHistory.statusCode, movedHistory.body).toBe(200);
      expect(movedHistory.json().items.map((item: { id: string }) => item.id).sort())
        .toEqual([receipt.id, previousReceipt.id, movedReceipt.id].sort());
      const opened = await read(movedReceipt.content.id, guest.id);
      expect(opened.statusCode, opened.body).toBe(200);
      const { dataEncryptionKey, body } = opened.json();
      const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(dataEncryptionKey), recipient: guest.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
      assert(dataKey);
      expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(body), dataKey))
        .toEqual({ status: 'authenticated', value: movedReceipt.content.document });
      expect((await deploymentRead(`${historyPath}/${ungrantedDeploymentIds[1]}`, guest.id)).statusCode).toBe(404);

      // Move migrated the non-custody group grant from the superseded Link onto the new head Link.
      expect(await db.artifactGrant.count({ where: { artifactId: linkContent.id, teamGroupId: group.id } })).toBe(0);
      expect(await db.artifactGrant.count({ where: { artifactId: destinationContent.id, teamGroupId: group.id, accessLevel: 'view' } })).toBe(1);
      const revoked = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${destinationContent.id}/access/grants`,
        headers: { 'x-test-user-id': owner.id, ...protocolHeaders }, payload: { artifactId: destinationContent.id,
          principal: { kind: 'group', teamId: team.id, groupId: group.id } } });
      expect(revoked.statusCode, revoked.body).toBe(200);
      expect((await deploymentRead(movedReceipt.path, guest.id)).statusCode).toBe(404);
      expect((await read(movedReceipt.content.id, guest.id)).statusCode).toBe(404);
      const afterRevocation = await createMoveReceipt();
      await createWake(app, owner).run();
      expect((await read(afterRevocation.content.id, member.id)).statusCode).toBe(200);
      expect((await read(afterRevocation.content.id, guest.id)).statusCode).toBe(404);
      expect(await db.artifactKeyEnvelope.count({ where: { artifactId: afterRevocation.content.id, recipientAccountId: guest.id } })).toBe(0);

      // One person on the Link alone: the Home lists every receipt of that Link for them, and the owner's record still decides.
      const [named, unnamed] = [await currentRecipientAccount(), await currentRecipientAccount()];
      await db.artifactGrant.createMany({ data: [named, unnamed].map(account => ({ principalKind: 'account' as const,
        artifactId: destinationContent.id, accountId: account.id, accessLevel: 'view' as const, createdByAccountId: owner.id })) });
      const owed = ArtifactOwedRecipientCensusPageV1Schema.parse((await app.inject({ method: 'GET', url: '/v1/artifacts/access/recipients/owed',
        headers: { 'x-test-user-id': owner.id, ...protocolHeaders } })).json());
      const waiting = (accountId: string) => owed.items.filter(item => item.recipients.some(row => row.recipientAccountId === accountId
        && row.encryptedDataKey === null)).map(item => item.artifactId).sort();
      const linkItems = [destinationContent.id, movedReceipt.content.id, afterRevocation.content.id];
      expect(waiting(named.id)).toEqual(expect.arrayContaining(linkItems));
      expect(waiting(unnamed.id)).toEqual(waiting(named.id));
      await createWake(app, owner, { v: 1, kind: 'item_shares', itemKind: 'artifact', items: linkItems.map(id => ({ id,
        audience: { accountIds: [named.id], teamIds: [], groupIds: [] } })) }).run();
      expect((await read(afterRevocation.content.id, named.id)).statusCode).toBe(200);
      expect(await db.artifactKeyEnvelope.count({ where: { recipientAccountId: unnamed.id } })).toBe(0);
    });
  });

  it("lists a deployment somebody else made for the Project's owner, whose computer then passes it on", async () => {
    const [owner, deployer] = [await e2eeAccount(), await e2eeAccount()];
    const reader = await currentRecipientAccount();
    const source = await db.projectSource.create({ data: { createdByAccountId: owner.id, name: 'Deployed by others',
      owner: { kind: 'account', accountId: owner.id }, attachments: [],
      audience: [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }] } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id, installationId: crypto.randomUUID(), metadata: '{}' } });
    const reference = (contentArtifactId: string) => ({ contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 });
    const content = async (account: typeof owner, kind: string) => {
      const artifact = await e2eeArtifact(account);
      await db.artifact.update({ where: { id: artifact.id }, data: { kind } });
      return artifact;
    };
    const definition = await content(owner, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1);
    const linkContent = await content(owner, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1);
    const receipt = await content(deployer, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1);
    const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id, createdByAccountId: owner.id,
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id, ...reference(definition.id) } });
    const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id, createdByAccountId: owner.id,
      role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'deployed', ...reference(linkContent.id) } });
    await db.deployment.create({ data: { environmentId: environment.id, targetLinkId: link.id, operation: 'deploy', state: 'succeeded',
      requestKey: crypto.randomUUID(), requestedByAccountId: deployer.id, actionOperationId: crypto.randomUUID(), ...reference(receipt.id) } });
    await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: receipt.id, accountId: owner.id, accessLevel: 'admin', createdByAccountId: deployer.id } });
    await db.artifactKeyEnvelope.create({ data: { artifactId: receipt.id, recipientAccountId: owner.id,
      encryptedDataKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: receipt.dataKey, recipientPublicKey: owner.publicKey, randomBytes: tweetnacl.randomBytes })),
      recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(owner.publicKey) } });
    await withAuthenticatedTestApp(artifactsRoutes, async app => {
      const receiptKey = `POST /v1/artifacts/${receipt.id}/access/key-envelopes`;
      const readerWake = createWake(app, reader);
      await readerWake.run();
      expect(readerWake.requests).toEqual(['GET /v1/artifacts/access/recipients/owed']);
      const wake = createWake(app, owner);
      await wake.run();
      expect(wake.requests).toContain(receiptKey);
      const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${receipt.id}`, headers: { 'x-test-user-id': reader.id, ...protocolHeaders } });
      expect(response.statusCode, response.body).toBe(200);
      const opened = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(response.json().dataEncryptionKey),
        recipient: reader.currentRecipient, purpose: 'artifact', kem: await loadXWingDraft11() });
      expect(opened).toEqual(receipt.dataKey);
      const idle = createWake(app, owner);
      await idle.run();
      expect(idle.requests).not.toContain(receiptKey);
    });
  });

  it("owes nothing for a Plain owner's Artifacts", async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Plain audience' } });
    await db.teamMembership.createMany({ data: [
      { teamId: team.id, accountId: owner.id, role: 'owner' },
      { teamId: team.id, accountId: member.id, role: 'member' },
    ] });
    const artifact = await db.artifact.create({ data: {
      id: crypto.randomUUID(), accountId: owner.id,
      header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' })),
      body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ value: 'plain' })),
      dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
      headerVersion: 1, bodyVersion: 1,
    } });
    await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.id, teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id } });
    await withAuthenticatedTestApp(artifactsRoutes, async (app) => {
      const response = await app.inject({ method: 'GET', url: '/v1/artifacts/access/recipients/owed', headers: { 'x-test-user-id': owner.id, ...protocolHeaders } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ items: [], nextCursor: null });
      const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}`, headers: { 'x-test-user-id': member.id, ...protocolHeaders } });
      expect(read.statusCode).toBe(200);
    });
    expect(await db.artifactKeyEnvelope.count({ where: { artifactId: artifact.id } })).toBe(0);
  });
});
