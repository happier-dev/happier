import { randomBytes } from 'node:crypto';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '../crypto/base64.js';
import { signAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { decodeBase64 } from '../crypto/base64.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../crypto/accountPqEnrollment.js';
import { createAccountPqCurrentBindingSigningInput } from '../crypto/accountPqCurrentBinding.js';
import { admitArtifactRecipientsV1, admitEnvironmentDatabaseReadersV1, admitEnvironmentDeployersV1, prepareArtifactRecipientKeyEnvelopesV1, prepareChangedSharedFolderArtifactKeysV1, runArtifactRecipientKeyPreparationV1 } from './artifactRecipientKeyPreparationV1.js';
import type { ArtifactAccessRecipientCensusResponseV1, ArtifactRecipientKeyEnvelopeCommitInputV1 } from './artifactAccessV1.js';
import { openArtifactSealedHeaderV1 } from './artifactSealedForV1.js';
import { admitItemRecipientsV1, editItemShareV1, editSharedFolderV1, EMPTY_ITEM_SHARE_AUDIENCE_V1, emptyItemSharesV1, setItemShareAudiencesV1 } from '../teams/itemShareRecordV1.js';
import { environmentDeployersShareIdV1, PROJECT_MEMBERS_DEPLOY_V1 } from '../deployments/deploymentEnvironmentDeployerV1.js';
import { keepArtifactProjectSourceV1, nameArtifactProjectSourceV1, projectSourceOwnerShareIdV1, projectSourceShareIdV1 } from './artifactProjectSourceV1.js';

const everybody = { admits: () => true, contentPurpose: 'artifact' as const, privateDetails: true };
const actor = { accountId: 'owner' };

describe('Artifact key-holder preparation', () => {
  it('prepares missing and rotated recipient keys while retaining current envelopes and withholding unavailable bindings', () => {
    const signingSecret = randomBytes(32);
    const signingPublic = ed25519.getPublicKey(signingSecret);
    const contentSecret = randomBytes(32);
    const contentPublic = x25519.getPublicKey(contentSecret);
    const fingerprint = computeContentPublicKeyFingerprint(contentPublic);
    const signature = signAccountContentKeyBindingV1({ accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: contentPublic });
    const contentKey = { status: 'available' as const, accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'), contentPublicKey: encodeBase64(contentPublic), contentPublicKeySignature: encodeBase64(signature) };
    const base = { contentKey, contentPublicKeyFingerprint: fingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
    const dataKey = randomBytes(32);
    const existingEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: contentPublic, randomBytes }));
    const result = prepareArtifactRecipientKeyEnvelopesV1({ dataKey, randomBytes, recipients: [
      { ...base, recipientAccountId: 'missing' },
      { ...base, recipientAccountId: 'rotated', encryptedDataKey: existingEnvelope, recipientContentPublicKeyFingerprint: `content-public-key-sha256:${'0'.repeat(64)}` },
      { ...base, recipientAccountId: 'current', encryptedDataKey: existingEnvelope, recipientContentPublicKeyFingerprint: fingerprint },
      { ...base, recipientAccountId: 'plain', contentKey: { status: 'unavailable', reason: 'plain_account' } },
      { ...base, recipientAccountId: 'unverified', contentKey: { ...contentKey, contentPublicKeySignature: encodeBase64(new Uint8Array(64)) } },
    ] });
    expect(result.map((row) => row.recipientAccountId)).toEqual(['missing', 'rotated']);
    for (const row of result) {
      expect(row.recipientContentPublicKeyFingerprint).toBe(fingerprint);
      expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(row.encryptedDataKey), recipientSecretKeyOrSeed: contentSecret })).toEqual(new Uint8Array(dataKey));
    }
    const replacementKey = randomBytes(32);
    const replacement = prepareArtifactRecipientKeyEnvelopesV1({ dataKey: replacementKey, randomBytes,
      replaceExisting: true, recipients: [{ ...base, recipientAccountId: 'current', encryptedDataKey: existingEnvelope,
        recipientContentPublicKeyFingerprint: fingerprint }] });
    expect(replacement.map(row => row.recipientAccountId)).toEqual(['current']);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(replacement[0]!.encryptedDataKey),
      recipientSecretKeyOrSeed: contentSecret })).toEqual(new Uint8Array(replacementKey));

    // Existing content grants still need the independent private revision key.
    const provenanceDataKey = randomBytes(32);
    const privatePreparation = prepareArtifactRecipientKeyEnvelopesV1({ dataKey, provenanceDataKey, randomBytes,
      recipients: [{ ...base, recipientAccountId: 'current', encryptedDataKey: existingEnvelope,
        recipientContentPublicKeyFingerprint: fingerprint }] });
    expect(privatePreparation.map(row => row.recipientAccountId)).toEqual(['current']);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(privatePreparation[0]!.encryptedProvenanceDataKey!),
      recipientSecretKeyOrSeed: contentSecret })).toEqual(new Uint8Array(provenanceDataKey));
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(privatePreparation[0]!.encryptedDataKey),
      recipientSecretKeyOrSeed: contentSecret })).toEqual(new Uint8Array(dataKey));
  });

  it('never commits a key opened from an earlier caller envelope after the resource key changed', async () => {
    let committed = false;
    await expect(runArtifactRecipientKeyPreparationV1({
      artifactId: 'artifact', dataKey: randomBytes(32), openedDataEncryptionKey: 'old-caller-envelope', randomBytes, actor, readAdmission: () => everybody,
      readCensus: async () => ({ artifactId: 'artifact', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee',
        dataEncryptionKey: 'new-owner-envelope', callerDataEncryptionKey: 'new-caller-envelope', recipients: [] }),
      commit: async () => { committed = true; return { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] }; },
    })).rejects.toMatchObject({ code: 'artifact_data_key_changed' });
    expect(committed).toBe(false);
  });

  it('never reseals the owner and does not commit when every grantee envelope is current', async () => {
    const homeId = 'srv_artifact-preparation';
    const recipient = async (recipientAccountId: string) => {
      const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId: recipientAccountId, homeId, recoverySecret: randomBytes(32), randomBytes });
      return { recipientAccountId, contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
        signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk,
        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding)),
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
    };
    const [owner, peer] = await Promise.all([recipient('owner'), recipient('peer')]);
    const dataKey = randomBytes(32);
    let sealedEnvelope: string | undefined;
    let preparedIds: string[] = [];
    let commits = 0;
    const census: ArtifactAccessRecipientCensusResponseV1 = { artifactId: 'artifact', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee',
      dataEncryptionKey: 'owner-envelope', callerDataEncryptionKey: 'caller-envelope', recipients: [
        owner,
        peer,
      ] };
    let admissionReads = 0;
    const params = { artifactId: 'artifact', homeId, dataKey, openedDataEncryptionKey: 'caller-envelope', randomBytes, actor,
      readAdmission: () => { admissionReads += 1; return everybody; },
      readCensus: async () => census,
      commit: async (input: ArtifactRecipientKeyEnvelopeCommitInputV1) => {
        commits += 1;
        sealedEnvelope = input.recipientKeyEnvelopes[0]?.encryptedDataKey;
        preparedIds = input.recipientKeyEnvelopes.map((row) => row.recipientAccountId);
        return { appliedRecipientAccountIds: preparedIds, skippedRecipientAccountIds: [] };
      } };
    await runArtifactRecipientKeyPreparationV1(params);
    expect(preparedIds).toEqual(['peer']);
    expect(commits).toBe(1);
    census.recipients[1] = { ...peer, encryptedDataKey: sealedEnvelope!,
      recipientContentPublicKeyFingerprint: peer.contentPublicKeyFingerprint };
    preparedIds = [];
    await expect(runArtifactRecipientKeyPreparationV1(params)).resolves.toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] });
    expect(preparedIds).toEqual([]);
    expect(commits).toBe(1);
    // An item that owes nobody a key costs no read of the owner's record.
    expect(admissionReads).toBe(1);
  });

  it('leaves everybody the owner did not choose waiting, on an open and after a folder change', async () => {
    const homeId = 'srv_artifact-admission';
    const recipient = async (recipientAccountId: string) => {
      const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId: recipientAccountId, homeId, recoverySecret: randomBytes(32), randomBytes });
      return { recipientAccountId, contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
        signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk,
        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding)),
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
    };
    // A person nobody chose can't fail the delivery to the others either.
    const { signedXWingRecipient: _proof, ...unverified } = await recipient('stranger');
    const census: ArtifactAccessRecipientCensusResponseV1 = { artifactId: 'artifact', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
      dataEncryptionKey: 'owner-envelope', callerDataEncryptionKey: 'owner-envelope', recipients: [
        { ...unverified, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' } } as never, await recipient('peer')] };
    const delivered: string[][] = [];
    const commit = async (input: ArtifactRecipientKeyEnvelopeCommitInputV1) => {
      const ids = input.recipientKeyEnvelopes.map(row => row.recipientAccountId);
      delivered.push(ids);
      return { appliedRecipientAccountIds: ids, skippedRecipientAccountIds: [] };
    };
    const dataKey = randomBytes(32);
    await runArtifactRecipientKeyPreparationV1({ artifactId: 'artifact', homeId, dataKey, openedDataEncryptionKey: 'owner-envelope', randomBytes, actor,
      readAdmission: async () => ({ admits: accountId => accountId === 'peer', contentPurpose: 'artifact', privateDetails: true }), readCensus: async () => census, commit });
    expect(delivered).toEqual([['peer']]);

    const folder = { homeId, randomBytes, actor, commit, readCensus: async () => census, openKeys: async () => ({ dataKey }),
      changes: [{ artifactId: 'artifact', recipientAccountIds: ['peer', 'stranger'] }] };
    // Somebody the owner didn't choose waits for them. That isn't a failure that another try could finish.
    await expect(prepareChangedSharedFolderArtifactKeysV1({ ...folder, readAdmission: () => ({ admits: () => false, contentPurpose: 'artifact', privateDetails: true }) }))
      .resolves.toEqual({ preparedPairs: 0, skippedPlain: 0, failedArtifactIds: [], waitingArtifactIds: ['artifact'] });
    await expect(prepareChangedSharedFolderArtifactKeysV1({ ...folder, readAdmission: () => ({ admits: accountId => accountId === 'peer', contentPurpose: 'artifact', privateDetails: true }),
      changes: [{ artifactId: 'artifact', recipientAccountIds: ['peer'] }] })).resolves.toEqual({ preparedPairs: 1, skippedPlain: 0, failedArtifactIds: [] });
    expect(delivered).toEqual([['peer'], ['peer']]);

    // The recorded person waits too while the item doesn't open as this one, or doesn't say which item it is.
    const recorded = async () => () => (accountId: string) => accountId === 'peer';
    const open = (readOpenedItem: Parameters<typeof admitArtifactRecipientsV1>[1]['readOpenedItem']) => runArtifactRecipientKeyPreparationV1({
      artifactId: 'artifact', homeId, dataKey, openedDataEncryptionKey: 'owner-envelope', randomBytes, actor, readCensus: async () => census, commit,
      readAdmission: current => admitArtifactRecipientsV1(current, { readRecorded: recorded, readOpenedItem }) });
    await open(async () => null);
    await open(async () => ({ header: {}, sealedFor: null, privateDetails: null }));
    expect(delivered).toHaveLength(2);
    await expect(open(async () => { throw new Error('unreachable'); })).rejects.toThrow('unreachable');
    expect(delivered).toHaveLength(2);
    await open(async () => ({ header: {}, sealedFor: { artifactId: 'artifact' }, privateDetails: null }));
    expect(delivered.at(-1)).toEqual(['peer']);
    expect(delivered).toHaveLength(3);
  });

  it("seals an editor's own copy only for the key their device holds, whatever key the Home names", async () => {
    const homeId = 'srv_artifact-own-row';
    const enroll = async (recipientAccountId: string) => {
      const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId: recipientAccountId, homeId, recoverySecret: randomBytes(32), randomBytes });
      return { recipientAccountId, contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
        signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk,
        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding)),
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
    };
    const editor = await enroll('editor');
    const census: ArtifactAccessRecipientCensusResponseV1 = { artifactId: 'artifact', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee',
      dataEncryptionKey: 'owner-envelope', callerDataEncryptionKey: 'caller-envelope', recipients: [editor, await enroll('peer')] };
    const delivered: string[][] = [];
    const seal = (own: Parameters<typeof runArtifactRecipientKeyPreparationV1>[0]['actor']) => runArtifactRecipientKeyPreparationV1({
      artifactId: 'artifact', homeId, dataKey: randomBytes(32), openedDataEncryptionKey: 'caller-envelope', randomBytes, actor: own,
      readAdmission: () => everybody, readCensus: async () => census,
      commit: async input => {
        const ids = input.recipientKeyEnvelopes.map(row => row.recipientAccountId);
        delivered.push(ids);
        return { appliedRecipientAccountIds: ids, skippedRecipientAccountIds: [] };
      } });
    const refused = { code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' };
    // A validly signed key for this Account that isn't the one this device derives, or no known Account.
    await expect(seal({ accountId: 'editor', readXWingPublicKey: async () => randomBytes(1216) })).rejects.toMatchObject(refused);
    await expect(seal(null)).rejects.toMatchObject(refused);
    expect(delivered).toEqual([]);
    // An older sign-in derives no key: its own copy waits, and nobody else has to.
    await seal({ accountId: 'editor', readXWingPublicKey: async () => null });
    expect(delivered).toEqual([['peer']]);
    await seal({ accountId: 'editor', readXWingPublicKey: async () => decodeBase64(editor.signedXWingRecipient.binding.xWingDraft11Pk, 'base64url') });
    expect(delivered).toEqual([['peer'], ['editor', 'peer']]);
  });

  it('does no key work for a plain resource', async () => {
    let committed = false;
    await expect(runArtifactRecipientKeyPreparationV1({
      artifactId: 'artifact', dataKey: null, openedDataEncryptionKey: null, randomBytes, actor, readAdmission: () => everybody,
      readCensus: async () => ({ artifactId: 'artifact', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }),
      commit: async () => { committed = true; return { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] }; },
    })).resolves.toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] });
    expect(committed).toBe(false);
  });

  it('keeps content preparation usable while the private grant key is not delivered, but rejects stale private preparation', async () => {
    let committed = false;
    const params = { artifactId: 'artifact', dataKey: randomBytes(32), openedDataEncryptionKey: 'caller-envelope', randomBytes, actor, readAdmission: () => everybody,
      readCensus: async (): Promise<ArtifactAccessRecipientCensusResponseV1> => ({ artifactId: 'artifact', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee',
        dataEncryptionKey: 'owner-envelope', callerDataEncryptionKey: 'caller-envelope', provenanceDataEncryptionKey: 'private-owner-envelope',
        callerProvenanceDataEncryptionKey: null, recipients: [] }),
      commit: async () => { committed = true; return { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] }; } };
    await expect(runArtifactRecipientKeyPreparationV1(params)).resolves.toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] });
    await expect(runArtifactRecipientKeyPreparationV1({ ...params, provenanceDataKey: randomBytes(32),
      openedProvenanceDataEncryptionKey: 'stale-private-envelope' })).rejects.toMatchObject({ code: 'artifact_data_key_changed' });
    expect(committed).toBe(false);
  });
});

describe('for whom the owner\'s computer opens an Environment to deploy it', () => {
  const people = ['owner', 'chosen', 'project-reader', 'stranger'];
  const audience = (...accountIds: string[]) => ({ ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds });
  const admitted = async (deployers: string[], options: Readonly<{ project?: object; name?: string; sealedOwner?: string; anySeal?: null; people?: string[]; ownerEntry?: object }> = {}) => {
    const record = setItemShareAudiencesV1(emptyItemSharesV1('artifact'), [
      { id: projectSourceShareIdV1('project'), audience: audience('project-reader') },
      { id: environmentDeployersShareIdV1('environment'), audience: audience(...deployers) },
      { id: environmentDeployersShareIdV1('other'), audience: audience('stranger') },
      ...(options.ownerEntry ? [{ id: projectSourceOwnerShareIdV1('project'), audience: { ...audience(), ...options.ownerEntry } }] : [])]);
    const opened = openArtifactSealedHeaderV1({ kind: 'any', environmentId: options.name ?? 'environment', projectSource: options.project ?? { id: 'project' },
      ...(options.anySeal === null ? {} : { sealedFor: { artifactId: 'content', ownerAccountId: options.sealedOwner ?? 'owner' } }) }, 'content')!;
    return (options.people ?? people).filter(await admitEnvironmentDeployersV1({ accountId: 'owner', environmentId: 'environment', opened,
      readRecorded: async () => id => admitItemRecipientsV1(record, id) }));
  };

  it('is for the people the owner chose for this Environment, or for the Project\'s people when all of them may deploy', async () => {
    expect(await admitted(['chosen'])).toEqual(['chosen']);
    expect(await admitted([PROJECT_MEMBERS_DEPLOY_V1])).toEqual(['project-reader']);
    expect(await admitted([])).toEqual([]);
  });

  it('is for nobody who only bears the name that stands for the Project\'s people', async () => {
    expect(await admitted([PROJECT_MEMBERS_DEPLOY_V1], { people: [PROJECT_MEMBERS_DEPLOY_V1] })).toEqual([]);
  });

  it('is for nobody the owner chose when the content names another Environment or belongs to somebody else', async () => {
    expect(await admitted(['chosen'], { name: 'other' })).toEqual([]);
    expect(await admitted(['chosen'], { sealedOwner: 'stranger' })).toEqual(['stranger']);
    expect(await admitted(['chosen'], { anySeal: null })).toEqual([]);
  });

  it('counts what somebody else deployed in this Account\'s Project as the Project\'s', async () => {
    expect(await admitted(['chosen'], { sealedOwner: 'stranger', project: { id: 'project', owner: { kind: 'account', accountId: 'owner' } } })).toEqual(['chosen']);
  });

  it('goes by whose Project the owner recorded, not by the owner that the content names', async () => {
    const asTeam = { id: 'project', owner: { kind: 'team', teamId: 'studio' } };
    const own = { accountIds: ['owner'] };
    expect(await admitted(['chosen'], { project: asTeam, ownerEntry: own })).toEqual(['chosen']);
    expect(await admitted(['chosen'], { project: { id: 'project', owner: { kind: 'account', accountId: 'stranger' } }, ownerEntry: own })).toEqual(['chosen']);
    // Given to a Team: its people deploy at once, also with content from before.
    expect(await admitted([], { ownerEntry: { teamIds: ['studio'] } })).toEqual(people);
  });

  it('is for nobody in a Project while the owner\'s record can\'t be read', async () => {
    for (const owner of [{ kind: 'team', teamId: 'studio' }, { kind: 'account', accountId: 'stranger' }, { kind: 'account', accountId: 'owner' }]) {
      const opened = openArtifactSealedHeaderV1({ environmentId: 'environment', projectSource: { id: 'project', owner },
        sealedFor: { artifactId: 'content', ownerAccountId: 'owner' } }, 'content')!;
      expect(people.filter(await admitEnvironmentDeployersV1({ accountId: 'owner', environmentId: 'environment', opened, readRecorded: async () => null }))).toEqual([]);
    }
  });

  it('follows the Team of a Team Project, and in somebody else\'s Project only that person', async () => {
    expect(await admitted([], { project: { id: 'project', owner: { kind: 'team', teamId: 'studio' } } })).toEqual(people);
    expect(await admitted(['chosen'], { project: { id: 'project', owner: { kind: 'account', accountId: 'stranger' } } })).toEqual(['stranger']);
  });
});

describe('who gets the key of content that belongs to a Project', () => {
  const people = ['owner', 'member', 'project-reader', 'link-guest', 'stranger'];
  const record = setItemShareAudiencesV1(emptyItemSharesV1('artifact'), [
    { id: projectSourceShareIdV1('project'), audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: ['project-reader', 'member'] } },
    { id: 'link-content', audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: ['link-guest'] } },
    // The Home picks a Project's id, so an ordinary item that happens to have the same one shares nothing with it.
    { id: 'other-project', audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: ['stranger'] } },
  ]);
  const admitted = async (accountId: string, header: object, sealedFor: object, publishedTo?: string, own: ItemSharesV1 | 'unreadable' | null = accountId === 'owner' ? record : null) => {
    const opened = openArtifactSealedHeaderV1({ ...header, sealedFor: { artifactId: 'content', ...sealedFor } }, 'content')!;
    const { admits } = await admitArtifactRecipientsV1({ artifactId: 'content', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee', dataEncryptionKey: 'key',
      callerDataEncryptionKey: 'key', recipients: people.map(recipientAccountId => ({ recipientAccountId, encryptedDataKey: null, contentPublicKeyFingerprint: 'print',
        recipientContentPublicKeyFingerprint: null, contentKey: { status: 'available' } })) } as never, {
      accountId, publishedTo, readOpenedItem: async () => ({ ...opened, privateDetails: null }),
      readRecorded: async () => own === 'unreadable' ? null : item => admitItemRecipientsV1(own, item.artifactId) });
    return people.filter(admits);
  };
  const own = { ownerAccountId: 'owner' };

  it("follows the owner's own choice for that Project, whatever kind of content it is", async () => {
    for (const kind of ['deployment-environment.v1', 'deployment-domain.v1', 'markdown'])
      expect(await admitted('owner', { kind, projectSource: { id: 'project' } }, own)).toEqual(['member', 'project-reader']);
    expect(await admitted('owner', { kind: 'deployment-environment.v1', projectSource: { id: 'other-project' } }, own)).toEqual([]);
    // Content that names no Project waits until its owner saves it again.
    expect(await admitted('owner', { kind: 'deployment-environment.v1' }, own)).toEqual([]);
  });

  it('delivers Project content while the owner attaches it, before it could name the Project', async () => {
    expect(await admitted('owner', { kind: 'project-setup.v1' }, own, 'project')).toEqual(['member', 'project-reader']);
  });

  it("gives a Project's content only to whom the person chose in a press whose device can't read the record", async () => {
    const header = { kind: 'markdown', projectSource: { id: 'project', owner: { kind: 'team', teamId: 'studio' } } };
    const share = [{ id: 'content', audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: ['link-guest'] } }];
    const pressed = setItemShareAudiencesV1(emptyItemSharesV1('artifact'), share);
    expect(await admitted('owner', header, own, undefined, pressed)).toEqual(people);
    expect(await admitted('owner', header, own, undefined, { ...pressed, unread: true } as ItemSharesV1)).toEqual(['link-guest']);
    // Giving the Project to a Team is such a choice too.
    const moved = setItemShareAudiencesV1(emptyItemSharesV1('artifact'), [{ id: projectSourceOwnerShareIdV1('project'), audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, teamIds: ['studio'] } }]);
    expect(await admitted('owner', header, own, undefined, { ...moved, unread: true } as ItemSharesV1)).toEqual(people);
  });

  it("gives a member's deployment to the owner the Environment named, whose device passes it on with the target's guests", async () => {
    const receipt = { kind: 'deployment-receipt.v1', targetLinkArtifactId: 'link-content', projectSource: { id: 'project', owner: { kind: 'account', accountId: 'owner' } } };
    expect(await admitted('member', receipt, { ownerAccountId: 'member' })).toEqual(['owner']);
    expect(await admitted('owner', receipt, { ownerAccountId: 'member' })).toEqual(['member', 'project-reader', 'link-guest']);
  });

  it("reaches the owner and the manager's own choice when a manager adds content to somebody else's Project", async () => {
    const manager = setItemShareAudiencesV1(emptyItemSharesV1('artifact'), [
      { id: projectSourceShareIdV1('project'), audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: ['project-reader'] } }]);
    const setup = nameArtifactProjectSourceV1({ kind: 'project-setup.v1' }, 'project', { kind: 'account', accountId: 'owner' }, 'member');
    expect(await admitted('member', setup, { ownerAccountId: 'member' }, undefined, manager)).toEqual(['owner', 'project-reader']);
    // The owner's device passes it on by the owner's own record.
    expect(await admitted('owner', setup, { ownerAccountId: 'member' })).toEqual(['member', 'project-reader']);
    // Whoever writes into their own Project names nobody, whatever the Home calls its owner elsewhere.
    expect(nameArtifactProjectSourceV1({}, 'project', { kind: 'account', accountId: 'owner' }, 'owner')).toEqual({ projectSource: { id: 'project' } });
  });

  it("goes by the owner's record of whose Project it is, whatever owner the content names", async () => {
    const withOwner = (choice: object) => setItemShareAudiencesV1(record, [{ id: projectSourceOwnerShareIdV1('project'), audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, ...choice } }]);
    const named = (owner: object) => ({ projectSource: { id: 'project', owner } });
    const team = { kind: 'team', teamId: 'team' }, stranger = { kind: 'account', accountId: 'stranger' };
    for (const owner of [team, stranger])
      expect(await admitted('owner', named(owner), own, undefined, withOwner({ accountIds: ['owner'] }))).toEqual(['owner', 'member', 'project-reader']);
    // Given to a Team: everybody in it, also for content from before.
    for (const owner of [team, stranger, { kind: 'account', accountId: 'owner' }])
      expect(await admitted('owner', named(owner), own, undefined, withOwner({ teamIds: ['team'] }))).toEqual(people);
    // A record that can't be read may hold an entry, so this device waits.
    for (const owner of [team, stranger, { kind: 'account', accountId: 'owner' }])
      expect(await admitted('owner', named(owner), own, undefined, 'unreadable')).toEqual([]);
    expect(await admitted('owner', { kind: 'markdown' }, { ...own, teamId: 'team' }, undefined, 'unreadable')).toEqual(people);
    // Without an entry the content's own word stays.
    expect(await admitted('owner', named(team), own)).toEqual(people);
    expect(await admitted('owner', named(stranger), own)).toEqual(['member', 'project-reader', 'stranger']);
  });

  it('keeps content in its Project when a save names another one', () => {
    const before = { projectSource: { id: 'project', owner: { kind: 'account', accountId: 'owner' } } };
    const team = { kind: 'team', teamId: 'team' };
    expect(keepArtifactProjectSourceV1(before, { title: 'Next', projectSource: { id: 'other', owner: team } })).toEqual({ title: 'Next', ...before });
    expect(keepArtifactProjectSourceV1(before, { projectSource: { id: 'project', owner: team } })).toEqual({ projectSource: { id: 'project', owner: team } });
    expect(keepArtifactProjectSourceV1({}, { projectSource: { id: 'project' } })).toEqual({ projectSource: { id: 'project' } });
  });

  it('leaves a Team Project to its Team', async () => {
    expect(await admitted('member', { projectSource: { id: 'project', owner: { kind: 'team', teamId: 'team' } } }, { ownerAccountId: 'member' })).toEqual(people);
  });
});

describe('opening database content for a reader admitted by the Home', () => {
  const audience = { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: ['reader'] };
  const open = (artifactId: string, environmentId = 'environment') => openArtifactSealedHeaderV1({
    environmentId, projectSource: { id: 'project', owner: { kind: 'account', accountId: 'owner' } },
    sealedFor: { artifactId, ownerAccountId: 'owner' },
  }, artifactId)!;
  const empty = emptyItemSharesV1('artifact');
  const sharedLink = setItemShareAudiencesV1(empty, [{ id: 'link', audience }]);
  const admits = (record: typeof empty | null, opened = open('receipt'), links = [open('link')]) =>
    admitEnvironmentDatabaseReadersV1({ accountId: 'owner', readerAccountId: 'reader', opened,
      environment: { id: 'environment', contentArtifactId: 'definition' }, links,
      readRecorded: async () => record && (id => admitItemRecipientsV1(record, id)) });

  it.each([
    ['Account', sharedLink],
    ['Team', setItemShareAudiencesV1(empty, [{ id: 'link', audience: { ...EMPTY_ITEM_SHARE_AUDIENCE_V1, teamIds: ['team'] } }])],
    ['Project', setItemShareAudiencesV1(empty, [{ id: projectSourceShareIdV1('project'), audience }])],
    ['Environment', setItemShareAudiencesV1(empty, [{ id: 'definition', audience }])],
    ['folder', editItemShareV1(editSharedFolderV1(empty, 'folder', entry => ({ ...entry, audience })),
      'link', entry => ({ ...entry, folderId: 'folder' }))],
  ])('opens for a recorded %s reader', async (_label, record) => {
    expect(await admits(record)).toBe(true);
  });

  it('refuses an unrecorded share, an unreadable record, and content or Link evidence for a different Environment', async () => {
    expect(await admits(empty)).toBe(false);
    expect(await admits(null)).toBe(false);
    expect(await admits(sharedLink, open('receipt', 'other'))).toBe(false);
    expect(await admits(sharedLink, open('receipt'), [open('link', 'other')])).toBe(false);
  });
});
