import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createScopedRecoveryHistoryReader } from '@/sync/encryption/readScopedRecoveryHistory';
import { afterEach, describe, expect, it } from 'vitest';

import { addSealingAccountHomeForTests, captureFixtureServerCredentialScope } from '@/dev/testkit/harness/accountResourceRecipient';
import { createArtifactShareHome } from '@/dev/testkit/harness/artifactShareHome';
import { createAccountTokenForTests, createHomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { serveItemShareRecord } from '@/dev/testkit/harness/itemShareRecordHome';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { admitItemRecipientsV1, emptyItemSharesV1, setItemShareAudiencesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { nameArtifactProjectSourceV1, projectSourceOwnerShareIdV1, projectSourceShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { encodeBase64 } from '@/encryption/base64';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import { recordItemShare } from '@/sync/ops/teams/shareRecordTransport';
import { createArtifactWithHeaderViaApi, fetchArtifactWithBodyFromApi, fetchArtifactsWithBodiesFromApi, prepareOwedArtifactRecipientKeys, restoreArtifactBodyRevisionViaApi,
    updateArtifactWithHeaderViaApi, type ArtifactDataKeyCache } from './syncArtifacts';

const homes = createHomeGovernanceHarness();
afterEach(() => homes.reset());

const homeId = 'srv_artifact_item_shares';
const savedBy = { kind: 'person' as const, accountId: 'owner' };
const header = { kind: 'prompt_doc.v2', title: 'Plan' };

async function fixture() {
    const secret = new Uint8Array(32).fill(41);
    const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const { serverId, currentness } = await addSealingAccountHomeForTests(homes, { name: 'Shares', serverIdentityId: homeId,
        serverUrl: 'https://artifact-item-shares.test', accountId: 'owner', credentials, active: false });
    const { scope } = await captureFixtureServerCredentialScope(serverId);
    const record = serveItemShareRecord(homes, serverId, 'artifact');
    const { rows, held, grants, paths, request, holders } = await createArtifactShareHome({ homeId, ownerAccountId: 'owner', currentness });
    const artifactDataKeys: ArtifactDataKeyCache = new Map();
    const shared = { credentials, serverId, encryption: await Encryption.create(secret), artifactDataKeys, request };
    const read = async (id: string) => {
        const [result] = await fetchArtifactsWithBodiesFromApi({ ...shared, artifactIds: [id] });
        if (result?.status === 'rejected') throw result.reason;
        if (!result?.value) throw new Error('Expected the Artifact');
        return result.value;
    };
    return { ...shared, shared, rows, grants, paths, record, read,
        create: (title: string, team = false, named: object = {}, projectKey?: string) => createArtifactWithHeaderViaApi({ ...shared, header: { ...header, title, ...named }, body: title, savedBy,
            ...(projectKey ? { filing: { projectKey } } : {}),
            ...(team ? { owner: { kind: 'team' as const, teamId: 'team-1' } } : {}), addArtifact: () => {} }),
        save: async (current: DecryptedArtifact, title: string) => updateArtifactWithHeaderViaApi({ ...shared, artifactId: current.id, savedBy,
            header: { ...current.rawHeader!, title }, body: title, expectedRevision: { headerVersion: current.headerVersion, bodyVersion: current.bodyVersion! },
            getArtifact: () => current, updateArtifact: () => {} }),
        sealed: (id: string) => new ArtifactEncryption(artifactDataKeys.get(id)!.dataKey).decryptHeaderRaw(String(rows.get(id)!.header)),
        choose: (id: string, accountIds: string[], teamIds: string[] = []) => recordItemShare(scope, 'artifact', { id, audience: { accountIds, teamIds, groupIds: [] } }),
        held, holders };
}

describe('App Artifacts and the owner\'s own record of whom they shared with', () => {
    it('says inside every header it writes which item it belongs to, and never shows that to a reader', async () => {
        const f = await fixture();
        const id = await f.create('Plan');
        expect(await f.sealed(id)).toMatchObject({ title: 'Plan', sealedFor: { artifactId: id, ownerAccountId: 'owner' } });
        const opened = await f.read(id);
        expect(opened.rawHeader).toMatchObject({ title: 'Plan' });
        expect(opened.rawHeader).not.toHaveProperty('sealedFor');
        await f.save(opened, 'Next');
        expect(await f.sealed(id)).toMatchObject({ title: 'Next', sealedFor: { artifactId: id } });
        await restoreArtifactBodyRevisionViaApi({ ...f.shared, artifactId: id, bodyVersion: 1, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, savedBy, updateArtifact: () => {} });
        expect(await f.sealed(id)).toMatchObject({ sealedFor: { artifactId: id } });
        expect(f.rows.get(id)).toMatchObject({ headerVersion: 3 });
    });

    it('opens and saves a header an earlier version wrote, and refuses the key and header of another item', async () => {
        const f = await fixture();
        const id = await f.create('Plan'), other = await f.create('Other');
        const earlier = await new ArtifactEncryption(f.artifactDataKeys.get(id)!.dataKey).encryptHeader(header);
        f.rows.set(id, { ...f.rows.get(id)!, header: earlier });
        const opened = await f.read(id);
        expect(opened).toMatchObject({ title: 'Plan', body: 'Plan', isDecrypted: true });
        await f.save(opened, 'Next');
        expect(await f.sealed(id)).toMatchObject({ sealedFor: { artifactId: id } });

        f.rows.set(id, { ...f.rows.get(other)!, id });
        await expect(f.read(id)).rejects.toMatchObject({ code: 'saved_content_authorship_required' });
        expect(await f.read(other)).toMatchObject({ title: 'Other', isDecrypted: true });
    });

    it('delivers in the background only to people in the record and to the Team an item was created for, with one record and one header read', async () => {
        const f = await fixture();
        const [chosen, unchosen, team] = [await f.create('Chosen'), await f.create('Unchosen'), await f.create('Team', true)];
        await f.save(await f.read(team), 'Team, saved again');
        expect(await f.sealed(team)).toMatchObject({ title: 'Team, saved again', sealedFor: { artifactId: team, teamId: 'team-1' } });
        await f.choose(chosen, ['carol']);
        f.grants.add('carol'); f.grants.add('dave');
        f.paths.length = 0;
        const reads = f.record.reads();
        await prepareOwedArtifactRecipientKeys(f.shared);
        expect([chosen, unchosen, team].map(f.holders)).toEqual([['carol'], [], ['carol', 'dave']]);
        expect(f.record.reads() - reads).toBe(1);
        expect(f.paths.filter(path => path === '/v1/artifacts/read')).toHaveLength(1);
    });

    it('delivers an earlier Document to a new member of the Team recorded by its owner', async () => {
        const f = await fixture();
        const recorded = await f.create('Earlier Team document', true);
        const unrecorded = await f.create('Earlier private document');
        f.grants.add('carol');
        const previousSecret = new Uint8Array(32).fill(41);
        const currentSecret = new Uint8Array(32).fill(42);
        const rotation = await createRotatedRecoveryAccountFixture({ homeId, accountId: 'owner', previousSecret, currentSecret });
        const encryption = Encryption.createForRotatedAccount({
            readContentRoot: async () => deriveAccountContentRootV2(currentSecret),
            readHistory: createScopedRecoveryHistoryReader({ homeId, accountId: 'owner', isCurrent: () => true,
                signingKeyFingerprint: rotation.currentness.signingKeyFingerprint,
                rotatedContentKeyFingerprint: rotation.currentness.rotatedContentKeyFingerprint,
                transport: { key: homeId, read: async (path, _init, _options, consume) => {
                    expect(path).toBe(ACCOUNT_RECOVERY_HISTORY_PATH_V1);
                    return consume(Response.json(rotation.historyResponse));
                } },
            }),
        });
        await prepareOwedArtifactRecipientKeys({ ...f.shared, encryption, artifactDataKeys: new Map() });
        expect([recorded, unrecorded].map(f.holders)).toEqual([['carol'], []]);

        const delivered = f.held.get(`${recorded}:carol`)!;
        const carol = await Encryption.create(new Uint8Array(32).fill(91));
        const recoveredKey = await carol.decryptEncryptionKey(delivered.encryptedDataKey!, { dataKeyPurpose: 'artifact' });
        if (!recoveredKey) throw new Error('Expected the Team member to open the Document key');
        const reader = new ArtifactEncryption(recoveredKey);
        const row = f.rows.get(recorded)!;
        await expect(reader.decryptHeader(String(row.header))).resolves.toMatchObject({ title: 'Earlier Team document' });
        await expect(reader.decryptBody(String(row.body))).resolves.toMatchObject({ body: 'Earlier Team document' });
    });

    it('delivers the receipt of a deployment to somebody the owner shared only its Environment with, and to nobody else the Home lists', async () => {
        const f = await fixture();
        const link = await f.create('Database', false, { kind: 'deployment-target-link.v1' });
        // The header the owner's computer writes: createDeploymentArtifactForHost names the Project, the link and the Environment.
        const receipt = await f.create('Release', false, nameArtifactProjectSourceV1({ ...createDeploymentReceiptArtifactHeaderV1('Release', { steps: [] }),
            targetLinkArtifactId: link, environmentId: 'environment-1' }, 'project-1', { kind: 'account', accountId: 'owner' }));
        f.grants.add('carol'); f.grants.add('dave');
        const wake = () => prepareOwedArtifactRecipientKeys({ ...f.shared, artifactDataKeys: new Map() });
        // The Home accepted the share, but the owner's App closed before it could record whom they chose.
        await wake();
        expect([link, receipt].map(f.holders)).toEqual([[], []]);
        await f.choose(link, ['carol']);
        await wake();
        expect([link, receipt].map(f.holders)).toEqual([['carol'], ['carol']]);
    });

    it('delivers no key of another item that the Home serves under a recorded item\'s id', async () => {
        const f = await fixture();
        const [recorded, other] = [await f.create('Recorded'), await f.create('Other', false, {}, 'checkout')];
        await f.choose(recorded, ['carol']);
        f.grants.add('carol');
        const own = f.rows.get(recorded)!;
        f.rows.set(recorded, { ...f.rows.get(other)!, id: recorded });
        await prepareOwedArtifactRecipientKeys(f.shared);
        await expect(f.read(recorded)).rejects.toMatchObject({ code: 'saved_content_authorship_required' });
        expect(f.holders(recorded)).toEqual([]);

        // With its own content back, but the other item's private save details, only the content key goes out.
        f.rows.set(recorded, { ...own, provenance: f.rows.get(other)!.provenance, provenanceDataEncryptionKey: f.rows.get(other)!.provenanceDataEncryptionKey });
        await prepareOwedArtifactRecipientKeys(f.shared);
        expect(f.holders(recorded)).toEqual(['carol']);
        expect(f.held.get(`${recorded}:carol`)?.encryptedProvenanceDataKey ?? null).toBeNull();
        expect(f.rows.get(other)!.provenanceDataEncryptionKey).toBeTruthy();
    });

    it('leaves the people of an item without its name waiting until a save of this version names it', async () => {
        const f = await fixture();
        const id = await f.create('Plan');
        await f.choose(id, ['carol']);
        f.grants.add('carol');
        f.rows.set(id, { ...f.rows.get(id)!, header: await new ArtifactEncryption(f.artifactDataKeys.get(id)!.dataKey).encryptHeader(header) });
        await prepareOwedArtifactRecipientKeys(f.shared);
        await f.read(id);
        expect(f.holders(id)).toEqual([]);
        await f.save(await f.read(id), 'Next');
        await prepareOwedArtifactRecipientKeys(f.shared);
        expect(f.holders(id)).toEqual(['carol']);
    });

    it('gives content of a Project to the people that Project is shared with, and content of a Team\'s Project to the whole Team', async () => {
        const f = await fixture();
        const [own, team, other] = [await f.create('Setup', false, nameArtifactProjectSourceV1({}, 'project-1', { kind: 'account', accountId: 'owner' })),
            await f.create('Defaults', false, nameArtifactProjectSourceV1({}, 'project-2', { kind: 'team', teamId: 'team-1' })),
            await f.create('Other', false, nameArtifactProjectSourceV1({}, 'project-3', { kind: 'account', accountId: 'owner' }))];
        await f.choose(projectSourceShareIdV1('project-1'), ['carol']);
        f.grants.add('carol'); f.grants.add('dave');
        await prepareOwedArtifactRecipientKeys(f.shared);
        expect([own, team, other].map(f.holders)).toEqual([['carol'], ['carol', 'dave'], []]);
        await f.choose(projectSourceShareIdV1('project-1'), ['carol', 'dave']);
        await f.read(own);
        expect(f.holders(own)).toEqual(['carol', 'dave']);
    });

    it('gives nobody else the key of a personal Project\'s content that the Home calls a Team\'s, and the Team its keys once the person gives it the Project', async () => {
        const f = await fixture();
        await f.choose(projectSourceOwnerShareIdV1('project-1'), ['owner']);
        const id = await f.create('Setup', false, nameArtifactProjectSourceV1({}, 'project-1', { kind: 'team', teamId: 'team-1' }));
        f.grants.add('carol');
        await prepareOwedArtifactRecipientKeys(f.shared);
        await f.read(id);
        expect(f.holders(id)).toEqual([]);
        await f.choose(projectSourceOwnerShareIdV1('project-1'), [], ['team-1']);
        await prepareOwedArtifactRecipientKeys(f.shared);
        expect(f.holders(id)).toEqual(['carol']);
    });

    it('prepares an encrypted version draft only for the locally recorded recipients', async () => {
        const f = await fixture();
        const environmentId = 'version-environment';
        const artifactId = await f.create('Private version wording', false, {
            kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId,
        });
        f.grants.add('carol');
        f.grants.add('dave');
        const shareRecord = setItemShareAudiencesV1(emptyItemSharesV1('artifact'), [{ id: artifactId, audience: { accountIds: ['carol'], teamIds: [], groupIds: [] } }]);
        const versionCensus = new URLSearchParams({ versionEnvironmentId: environmentId });
        const recipients = `/v1/artifacts/${artifactId}/access/recipients`;
        const opened = await fetchArtifactWithBodyFromApi({ ...f.shared, artifactId, versionEnvironmentId: environmentId,
            request: (path, init) => f.request(path === `${recipients}?${versionCensus}` ? recipients : path, init),
            readShareAdmissions: async () => census => admitItemRecipientsV1(shareRecord, census.artifactId),
        });
        expect(opened).toMatchObject({ isDecrypted: true, body: 'Private version wording' });
        expect(f.holders(artifactId)).toEqual(['carol']);
    });

    it('delivers on opening an item only to people in the record', async () => {
        const f = await fixture();
        const id = await f.create('Plan');
        f.grants.add('carol'); f.grants.add('dave');
        await f.read(id);
        expect(f.holders(id)).toEqual([]);
        await f.choose(id, ['dave']);
        await f.read(id);
        expect(f.holders(id)).toEqual(['dave']);
        // A Team in the record stands for everybody the Home names.
        await f.choose(id, [], ['team-1']);
        await f.read(id);
        expect(f.holders(id)).toEqual(['dave', 'carol']);
    });
});
