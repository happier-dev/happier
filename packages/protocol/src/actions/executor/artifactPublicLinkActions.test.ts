import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '../../crypto/accountPqEnrollment.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { projectVerifiedOtherResourceRecipientV1 } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { describe, expect, it } from 'vitest';
import { createArtifactPublicLinkActionsV1, createArtifactSignedInLinkJoinActionV1, readArtifactPublicLinkHttpFailureV1, readArtifactPublicLinksV1, type ArtifactPublicLinkActionIdV1, type ArtifactPublicLinkIssuedV1, type ArtifactPublicLinkKeyholdingResourceV1 } from './artifactPublicLinkActions.js';
import { sealPublicShareDataKeyV1 } from '../../crypto/publicShareEncryptedDataKeyEnvelopeV0.js';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { signAccountContentKeyBindingV1 } from '../../crypto/accountContentKeyBindingV1.js';
import { encodeBase64, decodeBase64 } from '../../crypto/base64.js';
import {
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
} from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { openEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { openPublicShareDataKeyV1 } from '../../crypto/publicShareEncryptedDataKeyEnvelopeV0.js';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '../../crypto/sessionDataKeyBundleWebCrypto.js';
import { deriveMessageReactionEqualityTokenV1 } from '../../expressions/reactionEqualityV1.js';
import { MessageReactionV1Schema, type ReactionFactV1 } from '../../expressions/reactionsV1.js';
import { PublicShareReviewOwnerReplyV1Schema, type PublicShareReviewCommentV1, StoredContentPublicShareCreateRequestV1Schema, StoredContentPublicShareV1Schema } from '../../sharing/storedContentPublicShareV1.js';
import { artifactHtmlBundleFromBodyV1, ARTIFACT_HTML_BUNDLE_MIME_V1 } from '../../artifacts/artifactHtmlV1.js';
import { getActionSpec } from '../actionSpecs.js';
import { ArtifactActionInputSchemasV1, ArtifactSignedInLinkJoinReadV1Schema } from '../../artifacts/artifactActionsV1.js';
import { artifactPublicCopyIdentityV1 } from './workflowPublicLinkCopy.js';
import { WORKFLOW_PUBLICATION_INDEXED_KIND_V1 } from '../../artifacts/artifactKindV1.js';

const publicShare = StoredContentPublicShareV1Schema.parse({ id: 'share-1', subject: { kind: 'artifact', id: 'artifact-1' }, expiresAt: null,
  maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });

async function enrolledRecipient(accountId: string, signingSecret: Uint8Array) {
  const recipientSeed = new Uint8Array(32).fill(13);
  const pqSigningSeed = new Uint8Array(32).fill(17);
  const recipient = await createXWingDraft11Recipient(recipientSeed);
  const locator = encodeBase64(ed25519.getPublicKey(signingSecret), 'base64url');
  const homeId = 'srv_test';
  const binding = { v: 1 as const, homeId, accountId, ed25519Pk: locator,
    mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(pqSigningSeed), 'base64url'),
    xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url'), predecessorInstallations: [] };
  return { xWing: recipient, recipient: projectVerifiedOtherResourceRecipientV1(binding), locator, homeId, proof: { binding,
    incumbentSignature: encodeBase64(ed25519.sign(createAccountPqEnrollmentSigningInput(binding), signingSecret), 'base64url'),
    possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), pqSigningSeed,
      length => new Uint8Array(length).fill(2)), 'base64url') } };
}

describe('keyholding Artifact public-link Actions', () => {
  it('selects the requested link on an older Home that ignores the share filter', async () => {
    const other = { ...publicShare, id: 'other-share' };
    let roster = [other, publicShare];
    const request = async ({ path }: { path: string }) => {
      expect(new URL(path, 'https://home.example.test').searchParams.get('shareId')).toBe(publicShare.id);
      return { publicShares: roster };
    };
    const read = () => readArtifactPublicLinksV1({ request, artifactId: publicShare.subject.id, shareId: publicShare.id });
    await expect.soft(read()).resolves.toEqual({ publicShares: [publicShare] });
    roster = [other];
    await expect.soft(read()).resolves.toEqual({ publicShares: [] });
    roster = [other, { ...publicShare, subject: { kind: 'artifact', id: 'foreign-artifact' } }];
    await expect(read()).rejects.toMatchObject({ code: 'public_share_subject_mismatch' });
  });

  it.each(['plain', 'e2ee'] as const)('never creates an anonymous link for live Workflow bytes (%s)', async encryptionMode => {
    const artifactId = 'private-workflow';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const resource = {
      artifactId, revision, access: 'owner' as const, encryptionMode,
      dataKey: encryptionMode === 'e2ee' ? new Uint8Array(32).fill(7) : null,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision, metadata: { title: 'Workflow' } },
    };
    const subjects: string[] = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => resource,
      randomBytes: length => new Uint8Array(length).fill(1),
      request: async request => {
        const subject = (request.body as { subject: { id: string } }).subject;
        subjects.push(subject.id);
        return { publicShare: { ...publicShare, subject }, viewerOrigin: 'https://share.example.test' };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId } }))
      .rejects.toMatchObject({ code: 'action_unavailable' });
    expect(subjects).toEqual([]);
  });

  it.each(['plain', 'e2ee'] as const)('publishes the portable Workflow and preserves the active share across refresh (%s)', async encryptionMode => {
    const artifactId = 'private-workflow';
    const initialRevision = { headerVersion: 1, bodyVersion: 1 };
    const sourceKey = encryptionMode === 'e2ee' ? new Uint8Array(32).fill(7) : null;
    const copyKey = encryptionMode === 'e2ee' ? new Uint8Array(32).fill(17) : null;
    const savedFrom = { reviewId: 'publisher-review', expectationId: 'a'.repeat(64) };
    const sourceAt = (revision: typeof initialRevision, text: string, region = 'private-region-value'): ArtifactPublicLinkKeyholdingResourceV1 => ({
      artifactId, revision, ownerAccountId: 'publisher', access: 'owner', encryptionMode, dataKey: sourceKey,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision, metadata: { title: 'Workflow' },
        purpose: 'test', savedFrom },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: {
        version: 1, purpose: 'test', savedFrom, defaults: { environmentVariables: { REGION: region } }, inputs: [],
        blocks: [{ kind: 'step', id: 'step-1', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
      } }),
    });
    let source = sourceAt(initialRevision, 'first saved prompt');
    let copy: ArtifactPublicLinkKeyholdingResourceV1 | null = null;
    let active: typeof publicShare | null = null;
    let requestBody: Record<string, unknown> | undefined;
    let refuseUpdate = false;
    let refuseIssuance = false;
    let pendingCopy: ArtifactPublicLinkKeyholdingResourceV1 | undefined;
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async id => id === artifactId ? source : copy?.artifactId === id ? copy : null,
      randomBytes: length => new Uint8Array(length).fill(1),
      onPublicLinkIssued: link => { issued.push(link); },
      writePublicCopy: async write => {
        if (refuseUpdate) throw Object.assign(new Error('version_mismatch'), { code: 'version_mismatch' });
        expect(write.artifactId).not.toEqual(artifactId);
        expect(write.expectedRevision).toEqual(copy?.revision);
        const nextVersion = (copy?.revision?.bodyVersion ?? 0) + 1;
        copy = { artifactId: write.artifactId, header: write.header, body: write.body, access: 'owner', encryptionMode, dataKey: copyKey,
          revision: { headerVersion: nextVersion, bodyVersion: nextVersion } };
      },
      commitPublicCopy: async (write, publish) => {
        expect(write.expectedRevision).toEqual(copy?.revision);
        const revision = { headerVersion: write.expectedRevision!.headerVersion + 1, bodyVersion: write.expectedRevision!.bodyVersion + 1 };
        pendingCopy = { artifactId: write.artifactId, header: write.header, body: write.body, access: 'owner', encryptionMode, dataKey: copyKey, revision };
        const { result } = await publish({ header: 'opaque header', body: 'opaque body',
          expectedHeaderVersion: write.expectedRevision!.headerVersion, expectedBodyVersion: write.expectedRevision!.bodyVersion });
        return result;
      },
      request: async request => {
        if (request.method === 'GET') {
          const subjectId = new URL(request.path, 'https://home.example.test').searchParams.get('subjectId');
          return { publicShares: active?.subject.id === subjectId ? [active] : [] };
        }
        if (request.method === 'DELETE') {
          expect(active?.id).toBe('share-1');
          active = null;
          return { ok: true };
        }
        expect(request.method).toBe('POST');
        requestBody = request.body as Record<string, unknown>;
        expect(requestBody.subject).toEqual({ kind: 'artifact', id: copy?.artifactId });
        if (refuseIssuance) throw Object.assign(new Error('version_mismatch'), { code: 'version_mismatch' });
        if (requestBody.workflowCopyMutation && pendingCopy) {
          copy = pendingCopy;
          pendingCopy = undefined;
        }
        active = { ...publicShare, subject: { kind: 'artifact', id: copy!.artifactId } };
        return { publicShare: active, viewerOrigin: 'https://share.example.test',
          ...(requestBody.workflowCopyMutation ? { workflowCopyRevision: copy!.revision } : {}) };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId } }))
      .resolves.toMatchObject({ publicShare: { id: 'share-1' } });
    const copied = () => copy as ArtifactPublicLinkKeyholdingResourceV1 | null;
    expect(copied()?.body).toContain('first saved prompt');
    expect(copied()?.body).not.toContain('private-region-value');
    expect(JSON.parse(copied()!.body!)).not.toHaveProperty('definition.savedFrom');
    expect(copied()?.header).not.toHaveProperty('savedFrom');
    expect(copied()?.header).not.toHaveProperty('sourceArtifactId');
    if (copyKey) {
      expect(openPublicShareDataKeyV1({
        encryptedDataKey: String(requestBody?.encryptedDataKey), secret: issued[0]!.secret,
      })).toEqual(copyKey);
    } else {
      expect(requestBody).not.toHaveProperty('encryptedDataKey');
    }

    source = sourceAt({ headerVersion: 2, bodyVersion: 2 }, 'second saved prompt');
    expect(copied()?.body).toContain('first saved prompt');
    await expect(execute({ actionId: 'artifact.public_link.list', input: { artifactId } }))
      .resolves.toEqual({ publicShares: [active] });
    const refresh = { actionId: 'artifact.public_link.update', input: { artifactId, shareId: 'share-1', refreshContent: true } } as const;
    const publishedRevision = copied()?.revision;
    source = sourceAt(initialRevision, 'first saved prompt');
    await expect(execute(refresh)).resolves.toEqual({ publicShare: active });
    source = sourceAt({ headerVersion: 2, bodyVersion: 2 }, 'first saved prompt', 'another-private-region');
    await expect(execute(refresh)).resolves.toEqual({ publicShare: active });
    expect(copied()?.revision).toEqual(publishedRevision);

    source = sourceAt({ headerVersion: 3, bodyVersion: 3 }, 'second saved prompt');
    refuseUpdate = true;
    await expect(execute(refresh)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(copied()?.body).toContain('first saved prompt');
    refuseUpdate = false;
    await expect(execute(refresh)).resolves.toEqual({ publicShare: active });
    expect(copied()?.body).toContain('second saved prompt');
    expect(copied()?.revision).toEqual({ headerVersion: 2, bodyVersion: 2 });
    expect(copied()?.dataKey).toEqual(copyKey);
    expect(issued).toHaveLength(1);

    source = sourceAt({ headerVersion: 4, bodyVersion: 4 }, 'replacement prompt without the earlier words');
    refuseIssuance = true;
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId } })).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(copied()?.body).toContain('second saved prompt');
    expect(issued).toHaveLength(1);
    refuseIssuance = false;
    await execute({ actionId: 'artifact.public_link.revoke', input: { artifactId: copied()!.artifactId, shareId: 'share-1' } });
    await execute({ actionId: 'artifact.public_link.create', input: { artifactId } });
    expect(copied()?.body).toContain('replacement prompt without the earlier words');
    expect(copied()?.body).not.toContain('second saved prompt');
    expect(issued).toHaveLength(2);
  });

  it('opens the Workflow link from its portable copy when the live Workflow has no link', async () => {
    const artifactId = 'private-workflow';
    const source = { artifactId, ownerAccountId: 'owner', access: 'owner' as const, encryptionMode: 'plain' as const,
      dataKey: null, header: { kind: 'workflow-definition.v1', definitionId: artifactId } };
    const copyId = artifactPublicCopyIdentityV1(source, WORKFLOW_PUBLICATION_INDEXED_KIND_V1).artifactId;
    const copy = { ...source, artifactId: copyId, revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'workflow-definition.v1', publication: true, definitionId: copyId } };
    const active = { ...publicShare, subject: { kind: 'artifact' as const, id: copyId } };
    const execute = createArtifactPublicLinkActionsV1({
      read: async id => id === artifactId ? source : id === copyId ? copy : null,
      randomBytes: length => new Uint8Array(length).fill(1),
      request: async request => {
        expect(request.method).toBe('GET');
        const subjectId = new URL(request.path, 'https://home.example.test').searchParams.get('subjectId');
        if (subjectId === artifactId) return { publicShares: [] };
        expect(subjectId).toBe(copyId);
        return { publicShares: [active] };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.list', input: { artifactId } }))
      .resolves.toEqual({ publicShares: [active] });
  });

  it('rejects Workflow refresh on another Artifact kind with a typed cause', async () => {
    const artifactId = 'document';
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId, access: 'owner', encryptionMode: 'plain', dataKey: null, header: { kind: 'markdown' } }),
      randomBytes: length => new Uint8Array(length),
      request: async () => { throw new Error('Other kinds must not reach the Home for Workflow refresh'); },
    });
    await expect(execute({ actionId: 'artifact.public_link.update', input: { artifactId, shareId: 'share-1', refreshContent: true } }))
      .rejects.toMatchObject({ code: 'invalid_parameters' });
  });

  it('accepts a Cloud selector but refuses to route it through a Home public-link owner', async () => {
    const cloudDestination = { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_cloud', accountId: 'cloud-account' };
    const input = { artifactId: 'artifact-1', shareId: 'share-1', cloudDestination };
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => { throw new Error('Cloud selection reached Home resource authority'); },
      request: async () => { throw new Error('Cloud selection reached Home transport'); },
      randomBytes: length => new Uint8Array(length),
    });
    expect(getActionSpec('artifact.public_link.comments.list').inputSchema.safeParse(input).success).toBe(true);
    await expect(execute({ actionId: 'artifact.public_link.comments.list', input }))
      .rejects.toMatchObject({ code: 'cloud_link_destination_unavailable' });
    await expect(execute({ actionId: 'artifact.public_link.update', input: { ...input, refreshContent: true } }))
      .rejects.toMatchObject({ code: 'cloud_link_destination_unavailable' });
  });

  it('accepts Cloud limit edits separately from a typed Cloud refresh', () => {
    const action = getActionSpec('artifact.public_link.update');
    const refresh = { artifactId: 'artifact-1', shareId: 'share-1', refreshContent: true,
      cloudDestination: { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_cloud', accountId: 'cloud-account' } };
    expect(action.inputSchema.safeParse(refresh)).toMatchObject({ success: true, data: refresh });
    const { refreshContent: _refreshContent, ...target } = refresh;
    const limits = { ...target, expiresAt: null, maxUses: 10 };
    expect(action.inputSchema.parse(limits)).toEqual(limits);
    expect(action.inputSchema.safeParse({ ...refresh, maxUses: 10 }).success).toBe(false);
    expect(action.inputHints?.fields.map(({ path, widget }) => [path, widget])).toEqual([
      ['artifactId', 'text'],
      ['commentMode', 'select'],
      ['commentVisibility', 'select'],
      ['expiresAt', 'json'],
      ['maxUses', 'json'],
      ['activation', 'json'],
      ['cloudDestination', 'json'],
      ['shareId', 'text'],
    ]);
    expect(action.inputHints?.fields.find(({ path }) => path === 'commentMode')?.options)
      .toContainEqual({ value: 'open', label: 'open' });
  });

  it('refuses Cloud publication inputs that address a signed-in link', () => {
    const target = { artifactId: 'artifact-1',
      cloudDestination: { endpoint: 'https://cloud.example.test', serverIdentityId: 'srv_cloud', accountId: 'cloud-account' } };
    const inputs = [
      ['artifact.public_link.create', target],
      ['artifact.public_link.list', target],
      ['artifact.public_link.revoke', { ...target, shareId: 'share-1' }],
    ] as const;
    for (const [actionId, input] of inputs) {
      const schema = getActionSpec(actionId).inputSchema;
      expect(schema.safeParse(input).success).toBe(true);
      expect(schema.safeParse({ ...input, audience: 'signed_in' }).success).toBe(false);
    }
  });

  it('lists the frozen Home revision belonging to the existing Design guest link', async () => {
    const revision = { headerVersion: 4, bodyVersion: 11 };
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind: 'design_preview.v1' },
        encryptionMode: 'plain', dataKey: null, revision }),
      randomBytes: length => new Uint8Array(length),
      request: async () => ({ publicShares: [publicShare] }),
    });
    const result = await execute({ actionId: 'artifact.public_link.list', input: { artifactId: 'artifact-1' } });
    expect(result).toMatchObject({ publicShares: [publicShare], publishedVersion: { kind: 'home', revision } });
  });

  it('passes anonymous review settings on create and updates the retained link without minting a new URL', async () => {
    const requests: Array<{ method: string; path: string; body?: unknown }> = [];
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const reviewLink = { ...publicShare, commentMode: 'open', commentVisibility: 'everyone' };
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind: 'design_preview.v1' }, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length).fill(1),
      onPublicLinkIssued: link => { issued.push(link); },
      request: async request => {
        requests.push(request);
        return request.method === 'POST'
          ? { publicShare: reviewLink, viewerOrigin: 'https://share.example.test' }
          : { publicShare: { ...reviewLink, commentMode: 'view_only' } };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.create',
      input: { artifactId: 'artifact-1', commentMode: 'open', commentVisibility: 'everyone' } })).resolves.toEqual({ publicShare: reviewLink });
    expect(requests[0]?.body).toMatchObject({ commentMode: 'open', commentVisibility: 'everyone' });
    await expect(execute({ actionId: 'artifact.public_link.update',
      input: { artifactId: 'artifact-1', shareId: 'share-1', commentMode: 'view_only' } })).resolves.toEqual({
      publicShare: { ...reviewLink, commentMode: 'view_only' },
    });
    expect(requests[1]).toMatchObject({ method: 'PATCH', path: '/v1/public-shares/share-1',
      body: { artifactId: 'artifact-1', commentMode: 'view_only' } });
    expect(requests[1]?.body).not.toHaveProperty('lookupId');
    expect(issued).toHaveLength(1);
    expect(getActionSpec('artifact.public_link.update').inputSchema.safeParse({
      artifactId: 'artifact-1', shareId: 'share-1', commentVisibility: 'everyone',
    }).success).toBe(true);
  });

  it.each([
    { kind: undefined, commentMode: undefined },
    { kind: 'design_preview.v1', commentMode: 'off' },
    { kind: 'design_preview.v1', commentMode: undefined },
  ] as const)('creates encrypted links when the host has no review recipient (%j)', async ({ kind, commentMode }) => {
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind },
        encryptionMode: 'e2ee', dataKey: new Uint8Array(32).fill(43) }),
      randomBytes: length => new Uint8Array(length).fill(5),
      request: async request => {
        expect(request.body).not.toHaveProperty('reviewKeys');
        return { publicShare: { ...publicShare, commentMode: 'off' }, viewerOrigin: 'https://share.example.test' };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.create',
      input: { artifactId: 'artifact-1', commentMode } })).resolves.toMatchObject({ publicShare: { commentMode: 'off' } });
  });

  it('enables a review on the retained E2EE bearer using host-held material only after admission asks for it', async () => {
    const link = { lookupId: 'retained-lookup', secret: 'a'.repeat(43) };
    const requests: unknown[] = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind: 'design_preview.v1' },
        encryptionMode: 'e2ee', dataKey: new Uint8Array(32).fill(43) }),
      randomBytes: length => new Uint8Array(length).fill(5),
      resolveOwnerSealRecipient: async () => ({ kind: 'other', recipient: (await enrolledRecipient('owner', new Uint8Array(32).fill(11))).recipient }),
      resolveReviewLinkMaterial: async ({ artifactId, shareId }) => {
        expect({ artifactId, shareId }).toEqual({ artifactId: 'artifact-1', shareId: 'share-1' });
        return link;
      },
      request: async request => {
        expect(request).toMatchObject({ method: 'PATCH', path: '/v1/public-shares/share-1' });
        requests.push(request.body);
        if (requests.length === 1) throw Object.assign(new Error('key required'), { code: 'public_share_review_key_required' });
        return { publicShare: { ...publicShare, commentMode: 'open' } };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.update',
      input: { artifactId: 'artifact-1', shareId: 'share-1', commentMode: 'open' } })).resolves.toMatchObject({ publicShare: { commentMode: 'open' } });
    expect(requests[0]).toEqual({ artifactId: 'artifact-1', commentMode: 'open' });
    expect(requests[1]).toMatchObject({ activation: { lookupId: link.lookupId, keys: { sealedDiscussionKey: expect.any(String) } } });
    expect(JSON.stringify(requests)).not.toContain(link.secret);
  });

  it.each(['open', 'off'] as const)('gives an E2EE link created with comments %s a separate Discussion key held by the owner and the link fragment', async commentMode => {
    const ownerSecret = new Uint8Array(32).fill(11);
    const enrolled = await enrolledRecipient('owner', ownerSecret);
    const requests: unknown[] = [];
    let issued: ArtifactPublicLinkIssuedV1 | undefined;
    let seed = 0;
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind: 'design_preview.v1', title: 'Winter plan' },
        encryptionMode: 'e2ee', dataKey: new Uint8Array(32).fill(43) }),
      randomBytes: length => new Uint8Array(length).fill(++seed),
      ...(enrolled ? { resolveOwnerSealRecipient: async () => ({ kind: 'other' as const, recipient: enrolled.recipient }) } : {}),
      onPublicLinkIssued: value => { issued = value; },
      request: async request => { requests.push(request.body); return { publicShare, viewerOrigin: 'https://share.example.test' }; },
    });
    await execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1', commentMode } });
    expect(requests[0]).toMatchObject({ reviewKeys: { sealedDiscussionKey: expect.any(String),
      dataEncryptionKey: expect.any(String), titleContent: { t: 'encrypted' } } });
    const body = requests[0] as { reviewKeys: { sealedDiscussionKey: string; dataEncryptionKey: string; titleContent: { c: string } } };
    const guestKey = openPublicShareDataKeyV1({ encryptedDataKey: body.reviewKeys.sealedDiscussionKey, secret: issued!.secret });
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(body.reviewKeys.dataEncryptionKey)).toBe(
      ENCRYPTED_DATA_KEY_OTHER_TAG);
    const ownerKey = await openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(body.reviewKeys.dataEncryptionKey, 'base64'),
      ...(enrolled ? { recipient: enrolled.xWing, purpose: 'discussion' as const, kem: await loadXWingDraft11() }
        : { recipientSecretKeyOrSeed: ownerSecret }) });
    expect(guestKey).toEqual(ownerKey);
    expect(guestKey).not.toEqual(new Uint8Array(32).fill(43));
    // Two shared Documents give two Discussions a person can tell apart.
    expect(await openSessionDataKeyBundleV0(decodeBase64(body.reviewKeys.titleContent.c, 'base64'), guestKey!)).toEqual({ status: 'authenticated', value: { v: 1, title: 'Winter plan' } });
    expect(JSON.stringify(requests)).not.toContain(issued!.secret);
  });

  it.each([
    ['artifact.public_link.comments.set_hidden', 'PATCH', { commentId: 'comment', hidden: true }],
    ['artifact.public_link.comments.delete', 'DELETE', { commentId: 'comment' }],
  ] as const)('uses the owner-only moderation path for %s', async (actionId, method, fields) => {
    const requests: Array<{ method: string; path: string; body?: unknown }> = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length),
      request: async request => { requests.push(request); return { success: true }; },
    });
    const input = { artifactId: 'artifact-1', shareId: 'share-1', ...fields };
    await expect(execute({ actionId: actionId as ArtifactPublicLinkActionIdV1, input })).resolves.toEqual({ success: true });
    expect(requests).toEqual([{ method, path: '/v1/public-shares/share-1/review-comments/comment',
      body: { artifactId: 'artifact-1', ...('hidden' in fields ? { hidden: true } : {}) }, signal: undefined }]);
    expect(getActionSpec(actionId).inputSchema.safeParse(input).success).toBe(true);
  });

  it('lists guest review comments and reactions opened for the owner, keeping unreadable rows and owner-only email', async () => {
    const discussionKey = new Uint8Array(32).fill(7);
    const sealed = async (value: unknown) => ({ t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)) });
    const guest = { v: 1, parts: [{ t: 'text', text: 'Could the Team card show yearly?' }],
      publicReview: { name: 'Jules Roche', pin: { frameId: 'pricing', nodeId: 'team-card', x: 0.5, y: 0.25 } } };
    const reply = { v: 1, parts: [{ t: 'text', text: 'Yes, next revision.' }], publicReview: { name: 'Owner' } };
    const reaction = { kind: 'unicode', emoji: '👍' } as const;
    const guestFact = { targetKind: 'discussion_message', targetId: 'c1', actorId: 'guest-grant' } as const;
    const ownerFact = { ...guestFact, actorId: 'owner-account' };
    const guestToken = deriveMessageReactionEqualityTokenV1(guestFact, reaction, discussionKey);
    const ownerToken = deriveMessageReactionEqualityTokenV1(ownerFact, reaction, discussionKey);
    const encryptedPayload = await sealed(reaction);
    const page = { discussionId: 'discussion-1', nextBeforeSeq: null, comments: [
      { id: 'c3', content: await sealed(reply), replyTo: 'c1', mine: false, createdAt: 30, hidden: false, author: 'owner' },
      { id: 'c2', content: { t: 'encrypted', c: encodeBase64(new Uint8Array(40).fill(1)) }, mine: false, createdAt: 20, hidden: true, author: 'guest' },
      { id: 'c1', content: await sealed(guest), mine: false, createdAt: 10, hidden: false, author: 'guest', guestActorId: guestFact.actorId,
        email: { t: 'encrypted', c: 'Ym94' }, reactions: [
          { ...guestFact, equalityToken: guestToken, encryptedPayload, mine: false, guest: true },
          { ...ownerFact, equalityToken: ownerToken, encryptedPayload, mine: true },
          { ...guestFact, targetId: 'another-comment', equalityToken: guestToken, encryptedPayload, mine: false },
        ] },
    ] };
    const requests: Array<{ method: string; path: string }> = [];
    const opened: string[] = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'e2ee', dataKey: new Uint8Array(32) }),
      randomBytes: length => new Uint8Array(length),
      request: async request => { requests.push(request); return page; },
      openReviewDiscussion: async discussionId => {
        opened.push(discussionId);
        return {
          open: async content => {
            if (content.t === 'plain') return content.v;
            const result = await openSessionDataKeyBundleV0(decodeBase64(content.c, 'base64'), discussionKey);
            return result.status === 'authenticated' ? result.value : null;
          },
          openReaction: async (fact: ReactionFactV1) => {
            if (fact.encryptedPayload.t !== 'encrypted') return null;
            const opened = await openSessionDataKeyBundleV0(decodeBase64(fact.encryptedPayload.c, 'base64'), discussionKey);
            const parsed = MessageReactionV1Schema.safeParse(opened.status === 'authenticated' ? opened.value : null);
            return parsed.success && deriveMessageReactionEqualityTokenV1(fact, parsed.data, discussionKey) === fact.equalityToken
              ? parsed.data : null;
          },
          seal: async value => await sealed(value),
        };
      },
      openOwnerEmails: async emails => emails.map(email => email?.c === 'Ym94' ? 'jules@example.test' : null),
    });
    const input = { artifactId: 'artifact-1', shareId: 'share-1' };
    expect(getActionSpec('artifact.public_link.comments.list').inputSchema.safeParse(input).success).toBe(true);
    await expect(execute({ actionId: 'artifact.public_link.comments.list', input })).resolves.toEqual({
      discussionId: 'discussion-1', nextBeforeSeq: null, comments: [
        { id: 'c3', replyTo: 'c1', createdAt: 30, hidden: false, author: 'owner', content: reply },
        { id: 'c2', createdAt: 20, hidden: true, author: 'guest', content: null },
        { id: 'c1', createdAt: 10, hidden: false, author: 'guest', guestActorId: guestFact.actorId, content: guest, email: 'jules@example.test', reactions: [
          { actorId: guestFact.actorId, equalityToken: guestToken, reaction, mine: false, guest: true },
          { actorId: ownerFact.actorId, equalityToken: ownerToken, reaction, mine: true },
        ] },
      ],
    });
    expect(requests).toEqual([expect.objectContaining({ method: 'GET',
      path: '/v1/public-shares/share-1/review-comments?artifactId=artifact-1' })]);
    expect(opened).toEqual(['discussion-1']);
  });

  it('seals an owner reply with the link Discussion key the host opens', async () => {
    const discussionKey = new Uint8Array(32).fill(9);
    const requests: Array<{ method: string; path: string; body?: unknown }> = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'e2ee', dataKey: new Uint8Array(32) }),
      randomBytes: length => new Uint8Array(length),
      request: async request => {
        requests.push(request);
        return request.method === 'GET' ? { discussionId: 'discussion-1', nextBeforeSeq: null, comments: [] }
          : { comment: { id: 'c9', content: (request.body as { comment: { content: unknown } }).comment.content, replyTo: 'c1', mine: false, createdAt: 1 } };
      },
      openReviewDiscussion: async discussionId => discussionId === 'discussion-1' ? {
        open: async () => null,
        seal: async value => ({ t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)) }),
      } : null,
    });
    const v = { v: 1, parts: [{ t: 'text', text: 'Thanks' }], publicReview: { name: 'Owner' } };
    await execute({ actionId: 'artifact.public_link.comments.reply', input: { artifactId: 'artifact-1', shareId: 'share-1',
      comment: { localId: 'local-1', replyTo: 'c1', content: { t: 'plain', v } } } });
    const posted = requests.find(request => request.method === 'POST')!.body as { comment: { content: { t: string; c: string } } };
    expect(posted.comment.content.t).toBe('encrypted');
    await expect(openSessionDataKeyBundleV0(decodeBase64(posted.comment.content.c, 'base64'), discussionKey))
      .resolves.toMatchObject({ status: 'authenticated', value: v });
  });

  it('settles an encrypted owner reply after losing the response and preserves conflicts for a changed reply', async () => {
    const discussionKey = new Uint8Array(32).fill(9);
    const localId = 'local-1';
    const discussionId = 'discussion-1';
    const posts: PublicShareReviewCommentV1['content'][] = [];
    let stored: PublicShareReviewCommentV1 | undefined;
    let lookupAvailable = true;
    const makeExecutor = () => createArtifactPublicLinkActionsV1({
      read: async artifactId => ({ artifactId, access: 'owner', header: {}, encryptionMode: 'e2ee', dataKey: null }),
      randomBytes: length => new Uint8Array(length),
      openReviewDiscussion: async id => id === discussionId ? {
        open: async content => {
          if (content.t !== 'encrypted') return null;
          const opened = await openSessionDataKeyBundleV0(decodeBase64(content.c, 'base64'), discussionKey);
          return opened.status === 'authenticated' ? opened.value : null;
        },
        seal: async value => ({ t: 'encrypted', c: encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)) }),
      } : null,
      request: async ({ method, path, body }) => {
        if (method === 'GET') {
          const query = new URLSearchParams(path.split('?')[1]);
          const page = { discussionId, nextBeforeSeq: null, comments: [] };
          expect(query.get('artifactId')).toBe('artifact-1');
          if (query.get('localId') === null) {
            expect(query.get('limit')).toBe('1');
            return page;
          }
          expect(path.split('?')[0]).toBe('/v1/public-shares/share-1/review-comments');
          expect(query.get('localId')).toBe(localId);
          const comment = { ...stored!, hidden: false, author: 'owner' };
          return lookupAvailable
            ? { ...page, matchedLocalId: localId, comments: [comment] }
            : { ...page, comments: [comment] }; // An older Home ignored the exact selector.
        }
        const { comment } = PublicShareReviewOwnerReplyV1Schema.parse(body);
        expect(comment.content.t).toBe('encrypted');
        posts.push(comment.content);
        if (!stored) {
          stored = { id: 'owner-1', replyTo: comment.replyTo, createdAt: 2, mine: false, content: comment.content };
          throw new TypeError('Response lost after storing reply');
        }
        if (stored.replyTo === comment.replyTo && JSON.stringify(stored.content) === JSON.stringify(comment.content)) {
          return { comment: stored };
        }
        throw Object.assign(new Error('Different message under this identity'), readArtifactPublicLinkHttpFailureV1({
          path, status: 409, payload: { error: 'discussion_idempotency_conflict' },
        }));
      },
    });
    const send = (text: string, replyTo = 'guest-1') => makeExecutor()({
      actionId: 'artifact.public_link.comments.reply',
      input: { artifactId: 'artifact-1', shareId: 'share-1', comment: {
        localId, replyTo, content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text }], publicReview: { name: 'Owner' } } },
      } },
    });

    await expect(send('Thanks')).rejects.toThrow('Response lost after storing reply');
    await expect(send('Thanks')).resolves.toEqual({ comment: stored });
    expect(posts[1]).not.toEqual(posts[0]);
    await expect(send('Changed')).rejects.toMatchObject({ code: 'discussion_idempotency_conflict' });
    await expect(send('Thanks', 'guest-2')).rejects.toMatchObject({ code: 'discussion_idempotency_conflict' });
    lookupAvailable = false;
    await expect(send('Thanks')).rejects.toMatchObject({ code: 'discussion_idempotency_conflict' });
  });

  it.each(['encrypted', 'plain'] as const)('uses the review page for a %s reply without a Discussion opener', async type => {
    const value = { v: 1, parts: [{ t: 'text', text: 'Thanks' }], publicReview: { name: 'Owner' } };
    const content = { t: 'plain' as const, v: value };
    const posted: unknown[] = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {},
        encryptionMode: type === 'plain' ? 'plain' : 'e2ee', dataKey: null }),
      randomBytes: length => new Uint8Array(length),
      request: async request => {
        if (request.method === 'GET') {
          expect(request.path).toBe('/v1/public-shares/share-1/review-comments?artifactId=artifact-1&limit=1');
          return { discussionId: 'discussion-1', nextBeforeSeq: null, comments: [{
            id: 'guest-1', createdAt: 1, mine: false, hidden: false, author: 'guest',
            content: type === 'plain' ? content : { t: 'encrypted', c: 'Ym94' },
          }] };
        }
        posted.push(request.body);
        return { comment: { id: 'owner-1', replyTo: 'guest-1', createdAt: 2, mine: true, content } };
      },
    });
    const comment = { localId: 'local-1', replyTo: 'guest-1', content };
    const result = execute({ actionId: 'artifact.public_link.comments.reply',
      input: { artifactId: 'artifact-1', shareId: 'share-1', comment } });
    if (type === 'encrypted') {
      await expect(result).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
      expect(posted).toEqual([]);
    } else {
      await expect(result).resolves.toMatchObject({ comment: { content } });
      expect(posted).toEqual([{ artifactId: 'artifact-1', comment }]);
    }
  });

  it('returns a complete signed-in link to a person in a callback-free CLI host', async () => {
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length).fill(1),
      request: async () => ({ publicShare: { ...publicShare, id: 'artifact-1', audience: 'signed_in' },
        viewerOrigin: new URL('/ui', 'https:' + '//home.example.test').href }),
    });
    const result = await execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1', audience: 'signed_in' } });
    expect(result).toMatchObject({ publicShare: { audience: 'signed_in' }, url: expect.any(String) });
    expect(new URL((result as { url: string }).url).hash.length).toBeGreaterThan(1);
  });
  it('rejects private or malformed opened template bytes before granting access or presenting them', async () => {
    const requests: string[] = [], opened: unknown[] = [];
    const execute = createArtifactSignedInLinkJoinActionV1({ consumeSecret: async () => 'a'.repeat(43),
      resolveRecipient: async () => ({ accountId: 'recipient', mode: 'plain', contentPublicKey: null }),
      randomBytes: length => new Uint8Array(length), onOpened: value => { opened.push(value); },
      openContent: async () => ({ artifactId: 'artifact', ownerAccountId: 'author', header: { kind: 'bot_template.v1', state: 'draft' },
        body: 'private draft', revision: { headerVersion: 1, bodyVersion: 1 } }),
      request: async request => { requests.push(request.method); return request.method === 'POST'
        ? { artifactId: 'artifact', ownerAccountId: 'author', access: 'view' }
        : { subject: { kind: 'artifact', id: 'artifact' }, artifactId: 'artifact', authorAccountId: 'author', recipientAccountId: 'recipient',
          recipientContentKey: { status: 'unavailable', reason: 'plain_account' }, encryptionMode: 'plain', encryptedDataKey: null,
          keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
          content: { kind: 'artifact', header: 'header', body: 'body', headerVersion: 1, bodyVersion: 1 } }; },
    });
    await expect(execute({ input: { lookupId: 'lookup' } })).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    expect(requests).toEqual(['GET']);
    expect(opened).toEqual([]);
  });
  it('rejects anonymous-only settings on a signed-in link before any host effects', async () => {
    const effects: unknown[] = [];
    const execute = createArtifactPublicLinkActionsV1({ read: async () => { effects.push('read'); return null; },
      randomBytes: length => new Uint8Array(length), request: async request => { effects.push(request); return {}; } });
    for (const option of [{ expiresAt: 100 }, { maxUses: 1 }, { isConsentRequired: true }, { networkOff: false },
      { commentMode: 'open' }, { commentVisibility: 'everyone' }]) {
      await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1', audience: 'signed_in', ...option } })).rejects.toThrow();
    }
    expect(effects).toEqual([]);
    expect(ArtifactActionInputSchemasV1['artifact.public_link.audit'].safeParse({ artifactId: 'artifact-1', shareId: 'artifact-1', audience: 'signed_in' }).success).toBe(false);
  });
  it('preserves the stored-content mode/key boundary when reading a signed-in link', () => {
    const read = { subject: { kind: 'artifact', id: 'artifact' }, artifactId: 'artifact', authorAccountId: 'author', recipientAccountId: 'recipient',
      recipientContentKey: { status: 'unavailable', reason: 'plain_account' }, keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
      content: { kind: 'artifact', header: 'header', body: 'body', headerVersion: 1, bodyVersion: 1 } };
    expect(ArtifactSignedInLinkJoinReadV1Schema.safeParse({ ...read, encryptionMode: 'e2ee', encryptedDataKey: null }).success).toBe(false);
    expect(ArtifactSignedInLinkJoinReadV1Schema.safeParse({ ...read, encryptionMode: 'plain', encryptedDataKey: 'encrypted' }).success).toBe(false);
  });
  it.each(['known', 'wrong_account', 'substituted_key'] as const)('binds the encrypted join envelope to local Account custody (%s)', async identity => {
    const signingSecret = new Uint8Array(32).fill(3);
    const signingPublic = ed25519.getPublicKey(signingSecret);
    const enrolled = await enrolledRecipient('recipient', signingSecret);
    const contentSecret = new Uint8Array(32).fill(4);
    const contentPublic = x25519.getPublicKey(contentSecret);
    const recipientContentKey = { status: 'available', accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'),
      contentPublicKey: encodeBase64(contentPublic), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: contentPublic })) };
    const dataKey = new Uint8Array(32).fill(9), secret = 'a'.repeat(43);
    const requests: Array<{ method: string; path: string; body?: unknown }> = [];
    const artifact = { artifactId: 'artifact-1', ownerAccountId: 'author', header: {}, body: 'release', revision: { headerVersion: 1, bodyVersion: 1 } };
    const opened: unknown[] = [];
    const execute = createArtifactSignedInLinkJoinActionV1({ consumeSecret: async () => secret,
      resolveRecipient: async () => ({ accountId: identity === 'wrong_account' ? 'someone-else' : 'recipient', mode: 'e2ee' as const,
        homeId: enrolled?.homeId, contentPublicKey: identity === 'substituted_key' && !enrolled
          ? x25519.getPublicKey(new Uint8Array(32).fill(6)) : contentPublic,
        // The Home's proof names the enrolled key; a substituted local custody must not receive the seal.
        xWingPublicKey: enrolled && identity === 'substituted_key'
          ? (await createXWingDraft11Recipient(new Uint8Array(32).fill(7))).publicKey : enrolled?.xWing.publicKey }),
      randomBytes: length => new Uint8Array(length).fill(2), onOpened: value => { opened.push(value); }, openContent: async () => artifact,
      request: async request => {
        requests.push(request);
        if (request.method === 'POST') return { artifactId: 'artifact-1', ownerAccountId: 'author', access: 'view' };
        return { subject: { kind: 'artifact', id: 'artifact-1' }, artifactId: 'artifact-1', authorAccountId: 'author', recipientAccountId: 'recipient', recipientContentKey,
          ...(enrolled ? { signedXWingRecipient: enrolled.proof, recipientEd25519Pk: identity === 'substituted_key'
            ? encodeBase64(ed25519.getPublicKey(new Uint8Array(32).fill(6)), 'base64url') : enrolled.locator } : {}),
          encryptionMode: 'e2ee', encryptedDataKey: sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: length => new Uint8Array(length).fill(1) }),
          keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
          content: { kind: 'artifact', header: 'encrypted', body: 'encrypted', headerVersion: 1, bodyVersion: 1 } };
      },
    });
    if (identity !== 'known') {
      await expect(execute({ input: { lookupId: 'lookup' } })).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
      expect(requests).toHaveLength(1);
      expect(opened).toEqual([]);
      return;
    }
    await expect(execute({ input: { lookupId: 'lookup' } })).resolves.toEqual({ artifactId: 'artifact-1', authorAccountId: 'author', follow: true });
    const body = requests[1]!.body as { keyEnvelope: { recipientAccountId: string; encryptedDataKey: string } };
    expect(body.keyEnvelope.recipientAccountId).toBe('recipient');
    expect(readEncryptedDataKeyEnvelopeV1Base64Tag(body.keyEnvelope.encryptedDataKey)).toBe(
      ENCRYPTED_DATA_KEY_OTHER_TAG);
    expect(await openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(body.keyEnvelope.encryptedDataKey),
      ...(enrolled ? { recipient: enrolled.xWing, purpose: 'artifact' as const, kem: await loadXWingDraft11() }
        : { recipientSecretKeyOrSeed: contentSecret }) })).toEqual(dataKey);
    expect(JSON.stringify(requests)).not.toContain(secret);
    expect(opened).toEqual([{ artifact: { ...artifact, storageMode: 'e2ee' }, source: { artifactId: 'artifact-1', authorAccountId: 'author' }, follow: true }]);
  });
  it('hands the signed-in viewer the stored mode on the first opening of a plain Design', async () => {
    const artifact = { artifactId: 'design', ownerAccountId: 'author', header: { kind: 'design_work.v1' },
      body: 'design bytes', revision: { headerVersion: 1, bodyVersion: 1 } };
    const methods: string[] = [];
    const opened: unknown[] = [];
    const execute = createArtifactSignedInLinkJoinActionV1({
      consumeSecret: async () => 'a'.repeat(43),
      resolveRecipient: async () => ({ accountId: 'viewer', mode: 'e2ee', contentPublicKey: null }),
      randomBytes: length => new Uint8Array(length),
      onOpened: value => { opened.push(value); },
      openContent: async () => artifact,
      request: async request => {
        methods.push(request.method);
        if (request.method === 'POST') return { artifactId: 'design', ownerAccountId: 'author', access: 'view' };
        return { subject: { kind: 'artifact', id: 'design' }, artifactId: 'design', authorAccountId: 'author', recipientAccountId: 'viewer',
          recipientContentKey: { status: 'unavailable', reason: 'encryption_inconsistent' }, encryptionMode: 'plain', encryptedDataKey: null,
          keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
          content: { kind: 'artifact', header: 'header', body: 'body', headerVersion: 1, bodyVersion: 1 } };
      },
    });
    await execute({ input: { lookupId: 'lookup' } });
    expect(opened).toEqual([{ artifact: { ...artifact, storageMode: 'plain' }, source: { artifactId: 'design', authorAccountId: 'author' }, follow: true }]);
    expect(methods).toEqual(['GET', 'POST']);
  });
  it('gives a Plain opener the encrypted-Account reason instead of a live copy', async () => {
    const secret = 'a'.repeat(43);
    const dataKey = new Uint8Array(32).fill(9);
    const requests: unknown[] = [];
    const opened: unknown[] = [];
    const artifact = { artifactId: 'artifact-1', ownerAccountId: 'author', header: {}, body: 'content', revision: { headerVersion: 1, bodyVersion: 1 } };
    const execute = createArtifactSignedInLinkJoinActionV1({ consumeSecret: async () => secret,
      randomBytes: length => new Uint8Array(length).fill(1), onOpened: value => { opened.push(value); },
      resolveRecipient: async () => ({ accountId: 'recipient', mode: 'plain', contentPublicKey: null }),
      openContent: async input => { expect(input.dataKey).toEqual(dataKey); return artifact; },
      request: async request => { requests.push(request); return { subject: { kind: 'artifact', id: 'artifact-1' },
        artifactId: 'artifact-1', authorAccountId: 'author', recipientAccountId: 'recipient',
        recipientContentKey: { status: 'unavailable', reason: 'plain_account' }, encryptionMode: 'e2ee',
        encryptedDataKey: sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: length => new Uint8Array(length).fill(2) }),
        keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
        content: { kind: 'artifact', header: 'ciphertext', body: 'ciphertext', headerVersion: 1, bodyVersion: 1 } }; },
    });
    await expect(execute({ input: { lookupId: 'lookup' } })).rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'plain_account' });
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain(secret);
    expect(opened).toEqual([]);
  });
  it('creates and manages signed-in links independently of anonymous publications', async () => {
    const requests: Array<{ method: string; path: string; body?: unknown }> = [];
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const signedIn = { ...publicShare, id: 'artifact-1', audience: 'signed_in' };
    let materialCounter = 1;
    const execute = createArtifactPublicLinkActionsV1({
      onPublicLinkIssued: link => { issued.push(link); },
      shareableServerUrl: 'https://api.home.example.test/prefix',
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length).fill(materialCounter++), request: async request => {
        requests.push(request);
        return request.method === 'GET' ? { publicShares: [signedIn] }
          : request.method === 'POST' ? { publicShare: signedIn, viewerOrigin: 'https://home.example.test/ui' } : { success: true };
      },
    });
    const created = await execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1', audience: 'signed_in' } });
    expect(created).toEqual({ publicShare: signedIn });
    expect(issued[0]).toMatchObject({ audience: 'signed_in' });
    const issuedUrl = new URL(issued[0]!.url);
    expect(issuedUrl.pathname).toBe(`/ui/share/artifact/${issued[0]!.lookupId}`);
    expect(issuedUrl.searchParams.get('server')).toBe('https://api.home.example.test/prefix');
    expect(issuedUrl.hash).toBe(`#k=${issued[0]!.secret}`);
    expect(JSON.stringify(created)).not.toContain(issued[0]!.secret);
    expect(requests[0]).toMatchObject({ path: '/v1/artifact-signed-in-links', body: { artifactId: 'artifact-1' } });
    expect(requests[0]!.body).not.toHaveProperty('subject');
    await expect(execute({ actionId: 'artifact.public_link.list', input: { artifactId: 'artifact-1', audience: 'signed_in' } }))
      .resolves.toEqual({ publicShares: [signedIn] });
    await execute({ actionId: 'artifact.public_link.revoke', input: { artifactId: 'artifact-1', shareId: 'artifact-1', audience: 'signed_in' } });
    expect(requests.at(-1)).toMatchObject({ method: 'DELETE', path: '/v1/artifact-signed-in-links/artifact-1' });
  });
  it.each(['plain', 'e2ee'] as const)('preserves a current %s link without delivering unused fresh bearer material', async encryptionMode => {
    const signedIn = { ...publicShare, id: 'artifact-1', audience: 'signed_in' };
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const requests: unknown[] = [];
    const execute = createArtifactPublicLinkActionsV1({ onPublicLinkIssued: link => { issued.push(link); },
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode,
        dataKey: encryptionMode === 'plain' ? null : new Uint8Array(32).fill(8) }),
      randomBytes: length => new Uint8Array(length).fill(3), request: async request => {
        requests.push(request);
        return { publicShare: signedIn, viewerOrigin: 'https://home.example.test', created: false };
      } });
    await expect(execute({ actionId: 'artifact.public_link.create',
      input: { artifactId: 'artifact-1', audience: 'signed_in', preserveExisting: true } }))
      .resolves.toEqual({ publicShare: signedIn });
    expect(requests).toEqual([expect.objectContaining({ method: 'POST', path: '/v1/artifact-signed-in-links',
      body: expect.objectContaining({ artifactId: 'artifact-1', preserveExisting: true }) })]);
    expect(issued).toEqual([]);
  });
  it('admits only the network-off restriction on the original approved document and publication options', () => {
    const narrow = getActionSpec('artifact.public_link.create').approvalNarrowing!.narrow;
    const original = { artifactId: 'artifact-1', maxUses: 3, isConsentRequired: true };
    const chosen = { ...original, networkOff: true };
    expect(narrow(original, chosen)).toEqual(chosen);
    expect(narrow(original, { ...chosen, artifactId: 'other' })).toBeNull();
    expect(narrow(original, { ...chosen, maxUses: 4 })).toBeNull();
    expect(narrow(chosen, { ...chosen, networkOff: false })).toBeNull();
  });
  it.each(['plain', 'e2ee'] as const)('restricts the %s public link without rewriting the saved document', async encryptionMode => {
    const body = JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } });
    const requests: Array<{ method: string; body?: unknown }> = [];
    let acknowledgeOff = true;
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind: 'html', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 }, body,
        encryptionMode, dataKey: encryptionMode === 'plain' ? null : new Uint8Array(32).fill(7) }),
      randomBytes: length => new Uint8Array(length), request: async request => {
        requests.push(request);
        return { publicShare: { ...publicShare, networkOff: acknowledgeOff }, viewerOrigin: 'https://public.example.test' };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1', networkOff: true } }))
      .resolves.toMatchObject({ publicShare: { networkOff: true } });
    expect(requests).toEqual([expect.objectContaining({ method: 'POST', body: expect.objectContaining({ networkOff: true }) })]);
    acknowledgeOff = false;
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1', networkOff: true } }))
      .rejects.toMatchObject({ code: 'outcome_unknown' });
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1' } }))
      .resolves.toMatchObject({ publicShare });
    expect(requests.at(-1)?.body).not.toHaveProperty('networkOff');
  });
  it('lets owners revoke existing layout publications after new publication admission is disabled', async () => {
    const requests: string[] = [];
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: { kind: 'home-hub-layout.v1' }, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length), request: async request => {
        requests.push(request.method);
        return request.method === 'GET' ? { publicShares: [publicShare] } : { success: true };
      },
    });
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1' } }))
      .rejects.toMatchObject({ code: 'artifact_kind_not_shareable' });
    expect(requests).toEqual([]);
    await expect(execute({ actionId: 'artifact.public_link.revoke', input: { artifactId: 'artifact-1', shareId: 'share-1' } }))
      .resolves.toMatchObject({ revoked: true });
    expect(requests).toEqual(['GET', 'DELETE']);
  });
  it('reads the existing audit only for a share belonging to the owned Artifact', async () => {
    const accessLog = [{ id: 'visit-1', accessedAt: 2, ipAddress: '127.0.0.1', userAgent: null }];
    const requests: string[] = [];
    let access: 'owner' | 'edit' = 'owner';
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access, header: {}, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length), request: async request => {
        requests.push(request.path);
        return request.path.endsWith('/access-log') ? { accessLog } : { publicShares: [publicShare] };
      },
    });
    const actionId = 'artifact.public_link.audit' as ArtifactPublicLinkActionIdV1;
    await expect(execute({ actionId, input: { artifactId: 'artifact-1', shareId: 'share-1' } })).resolves.toEqual({ accessLog });
    expect(requests).toContain('/v1/public-shares/share-1/access-log');
    requests.length = 0;
    await expect(execute({ actionId, input: { artifactId: 'artifact-1', shareId: 'foreign' } })).rejects.toMatchObject({ code: 'public_share_not_found' });
    expect(requests.some(path => path.endsWith('/access-log'))).toBe(false);
    access = 'edit';
    requests.length = 0;
    await expect(execute({ actionId, input: { artifactId: 'artifact-1', shareId: 'share-1' } })).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
    expect(requests).toEqual([]);
  });
  it.each(['plain', 'e2ee'] as const)('delivers %s links privately and returns publication settings only', async encryptionMode => {
    const dataKey = encryptionMode === 'plain' ? null : new Uint8Array(32).fill(42);
    const resource: ArtifactPublicLinkKeyholdingResourceV1 = { artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode, dataKey };
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const bodies: Record<string, unknown>[] = [];
    let randomCounter = 1;
    const execute = createArtifactPublicLinkActionsV1({ read: async () => resource,
      randomBytes: length => new Uint8Array(length).fill(randomCounter++),
      onPublicLinkIssued: link => { issued.push(link); }, request: async request => {
        bodies.push(request.body as Record<string, unknown>);
        return { publicShare, viewerOrigin: 'https://public.example.test' };
      } });
    const result = await execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1' } });
    const link = issued[0]!;
    expect(link).toMatchObject({ audience: 'anonymous' });
    expect(result).toEqual({ publicShare });
    const observation = getActionSpec('artifact.public_link.create').projectObservationOutput?.(result);
    expect(observation).toMatchObject({ status: 'public_link_created', nextStep: 'artifact_share_sheet', publicShare });
    expect(observation).not.toHaveProperty('url');
    expect(JSON.stringify(observation)).not.toContain(link.secret);
    expect(JSON.stringify(observation)).not.toContain(link.lookupId);
    expect(link.lookupId).not.toBe(link.secret);
    expect(link.url).toBe(`https://public.example.test/s/${link.lookupId}#k=${link.secret}`);
    expect(JSON.stringify(bodies)).not.toContain(link.secret);
    expect(bodies[0]).toMatchObject({ subject: publicShare.subject, lookupId: link.lookupId, keyDerivation: 'fragment_v1' });
    if (dataKey) {
      expect(openPublicShareDataKeyV1({ encryptedDataKey: String(bodies[0]!.encryptedDataKey), secret: link.secret })).toEqual(dataKey);
      expect(openPublicShareDataKeyV1({ encryptedDataKey: String(bodies[0]!.encryptedDataKey), secret: link.lookupId })).toBeNull();
    } else expect(bodies[0]).not.toHaveProperty('encryptedDataKey');
  });

  it.each(['artifact.public_link.create', 'session.public_link.create'] as const)('selects person placement only on person surfaces for %s', async actionId => {
    const { resolveActionExecutionPlacementForInput } = await import('../actionSpecs.js');
    const spec = getActionSpec(actionId);
    for (const surface of ['ui', 'cli', 'mcp', 'agent', 'voice', 'rpc', 'api', 'plugin'] as const) {
      for (const caller of [undefined, { kind: 'host' }, { kind: 'session' }, { kind: 'workflowRun' }, { kind: 'plugin' }]) {
        const person = (surface === 'cli' || surface === 'ui') && (!caller || caller.kind === 'host');
        expect(resolveActionExecutionPlacementForInput(spec, {}, caller, surface), `${surface}/${caller?.kind ?? 'absent'}`).toBe(person ? 'account' : 'client');
      }
    }
  });

  it('issues a link without a mounted consumer and refuses foreign share revocation', async () => {
    const requests: string[] = [];
    const execute = createArtifactPublicLinkActionsV1({ read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length), request: async request => {
        requests.push(request.method);
        if (request.method === 'POST') return { publicShare, viewerOrigin: 'https://public.example.test' };
        return { publicShares: [{ ...publicShare, subject: { kind: 'artifact', id: 'other' } }] };
      } });
    await expect(execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1' } })).resolves.toMatchObject({ publicShare, url: expect.any(String) });
    await expect(execute({ actionId: 'artifact.public_link.revoke', input: { artifactId: 'artifact-1', shareId: 'share-1' } })).rejects.toMatchObject({ code: 'public_share_subject_mismatch' });
    expect(requests).toEqual(['POST', 'GET']);
  });
  it('reports creation and allows revocation without disclosing a private delivery failure', async () => {
    let secret: string | undefined;
    const execute = createArtifactPublicLinkActionsV1({
      read: async () => ({ artifactId: 'artifact-1', access: 'owner', header: {}, encryptionMode: 'plain', dataKey: null }),
      randomBytes: length => new Uint8Array(length).fill(1),
      request: async () => ({ publicShare, viewerOrigin: 'https://public.example.test' }),
      onPublicLinkIssued: link => { secret = link.secret; throw new Error(link.secret); },
    });
    const outcome = await execute({ actionId: 'artifact.public_link.create', input: { artifactId: 'artifact-1' } })
      .catch((error: unknown) => error);
    expect(outcome).toMatchObject({
      ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: true,
      details: { artifactId: 'artifact-1', shareId: 'share-1', audience: 'anonymous' },
    });
    expect(outcome).toHaveProperty('message', expect.stringMatching(/created.*Revoke/));
    expect(secret).toBeTruthy();
    expect(JSON.stringify(outcome)).not.toContain(secret!);
  });
});
