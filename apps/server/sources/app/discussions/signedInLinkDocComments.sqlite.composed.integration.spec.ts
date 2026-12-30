import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import {
  DiscussionCreateRequestV1Schema,
  DiscussionPostRequestV1Schema,
} from '@happier-dev/protocol/discussions/api';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { DiscussionMessageContentV1StoredSchema } from '@happier-dev/protocol/discussions/content';
import {
  deriveDiscussionMutationEqualityTagV1,
  serializeDiscussionMutationEqualityIntentV1,
} from '@happier-dev/protocol/discussions/equality';
import {
  openPublicShareDataKeyV1,
  sealPublicShareDataKeyV1,
} from '@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
  requireOwnAccountSealRecipientV1,
  sealAccountRecipientDataKey,
  sealResourceRecipientKeyEnvelopesV1,
} from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { encrypt } from '../../../../cli/src/api/encryption';
import {
  openSessionStoredContent,
  sealSessionStoredContent,
} from '../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';
import {
  createRotatedE2eeAccount,
  type RotatedE2eeAccountFixture,
} from '@/testkit/rotatedAccount';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { readArtifactRecipientCensusInTx } from '@/app/artifacts/artifactAccessService';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import {
  commitArtifactSignedInLinkJoin,
  prepareArtifactSignedInLinkJoin,
  writeArtifactSignedInLink,
} from '@/app/share/artifactSignedInLink';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { getDiscussion, listDiscussions, readDiscussionMessages } from './queries';

const authentication = createPresentUserSessionAccessAuthentication();
const text = (value: string) => ({ v: 1, parts: [{ t: 'text', text: value }] });

/**
 * Signed-in links (owner ruling 2026-12-14 17:10): a person who joined through the link comments as
 * themselves through the ordinary Discussion writer. The grant comes from the link-join producer and
 * the Doc owner's key from initial Discussion grants in the same commit as the root.
 */
describe('Artifact comments by a signed-in link grantee (SQLite composition)', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-signed-in-doc-comments-',
      initEncrypt: true,
      env: {
        HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
      },
    });
  }, 180_000);
  afterAll(async () => {
    await harness?.close();
  });

  async function sealFor(
    account: RotatedE2eeAccountFixture,
    purpose: 'artifact' | 'discussion',
    dataKey: Uint8Array,
  ) {
    const recipients = await inReadSnapshot((tx) =>
      readCurrentAccountResourceRecipientsInTx(tx, [account.accountId]),
    );
    const current = recipients.get(account.accountId);
    if (!current) throw new Error('Expected the enrolled Account recipient');
    return sealAccountRecipientDataKey({
      recipient: { kind: 'other', recipient: current.recipient },
      purpose,
      dataKey,
      randomBytes: tweetnacl.randomBytes,
    });
  }

  /** The joining host's steps: open the fragment key, seal it to its own current key, commit the join. */
  async function joinAs(
    account: RotatedE2eeAccountFixture,
    lookupId: string,
    secret: string,
  ) {
    const read = await prepareArtifactSignedInLinkJoin({
      actorAccountId: account.accountId,
      lookupId,
    });
    if (!read) throw new Error('Expected the live signed-in link');
    const dataKey = openPublicShareDataKeyV1({
      encryptedDataKey: read.encryptedDataKey!,
      secret,
    });
    if (!dataKey) throw new Error('Expected the fragment to open the Doc key');
    const own = await requireOwnAccountSealRecipientV1({
      signedXWingRecipient: read.signedXWingRecipient,
      homeId: await getOrCreateServerIdentityId(),
      own: {
        accountId: account.accountId,
        xWingPublicKey: account.currentRecipient.publicKey,
      },
    });
    const keyEnvelope = await sealAccountRecipientDataKey({
      recipient: own,
      purpose: 'artifact',
      dataKey,
      randomBytes: tweetnacl.randomBytes,
    });
    return {
      dataKey,
      joined: await commitArtifactSignedInLinkJoin({
        actorAccountId: account.accountId,
        lookupId,
        keyEnvelope,
      }),
    };
  }

  it.each(['markdown', DESIGN_SYSTEM_ARTIFACT_KIND_V1])('lets the owner of %s read an E2EE comment from a signed-in link grantee and refuses outsiders', async kind => {
    const isSystem = kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1;
    const owner = await createRotatedE2eeAccount();
    const grantee = await createRotatedE2eeAccount();
    const outsider = await createRotatedE2eeAccount();
    const docKey = tweetnacl.randomBytes(32);
    const ownerArtifactKey = await sealFor(owner, 'artifact', docKey);
    const createdDoc = await createArtifact({
      actorUserId: owner.accountId,
      artifactId: randomUUID(),
      ...(isSystem ? { kind: deriveArtifactStoredKindV1({ kind }) } : {}),
      header: encrypt(docKey, 'dataKey', { title: 'Source', kind }),
      body: encrypt(docKey, 'dataKey', { body: isSystem ? JSON.stringify({
        v: 1, kind, designMarkdown: '# Studio kit', tokenModes: [], provenance: [], assets: [], specimens: [],
      }) : 'again / again!' }),
      dataEncryptionKey: privacyKit.decodeBase64(
        ownerArtifactKey.encryptedDataKey,
      ),
      expectedOwnerContentPublicKeyFingerprint:
        ownerArtifactKey.recipientContentPublicKeyFingerprint,
    });
    if (!createdDoc.ok) throw new Error(createdDoc.error);
    const artifactId = createdDoc.artifact.id;
    const lookupId = randomUUID(),
      secret = 'S'.repeat(43);
    expect(
      await writeArtifactSignedInLink({
        actorAccountId: owner.accountId,
        artifactId,
        lookupId,
        encryptedDataKey: sealPublicShareDataKeyV1({
          dataKey: docKey,
          secret,
          randomBytes: tweetnacl.randomBytes,
        }),
      }),
    ).toMatchObject({ ok: true, created: true });
    const plainReader = await db.account.create({ data: { encryptionMode: 'plain' } });
    expect(await commitArtifactSignedInLinkJoin({ actorAccountId: plainReader.id, lookupId }))
      .toMatchObject({ ok: false, error: 'recipient_key_unavailable', reason: 'plain_account' });
    const { dataKey: joinedDocKey, joined } = await joinAs(
      grantee,
      lookupId,
      secret,
    );
    expect(joined).toEqual({
      ok: true,
      value: { artifactId, ownerAccountId: owner.accountId, access: 'view' },
    });
    expect(joinedDocKey).toEqual(docKey);

    const doc = {
      ref: { kind: 'doc' as const, artifactId, serverId: 'test-home' },
      revision: {
        headerVersion: createdDoc.artifact.headerVersion,
        bodyVersion: createdDoc.artifact.bodyVersion,
      },
    };
    const passage = {
      ...doc,
      range: { start: 8, end: 13 },
      quote: 'again',
      prefix: 'again / ',
      suffix: '!',
    };
    const canvas = isSystem ? prepareCanvasDiscussionMutationV1({
      target: { v: 1, ref: { artifactId, serverId: doc.ref.serverId }, baseRevision: doc.revision },
      content: text('Clarify this'),
    }, doc.ref.serverId) : undefined;
    if (canvas && (canvas.actionId !== 'discussion.create' || !canvas.input.anchor || !canvas.input.firstMessage?.replyTarget)) {
      throw new Error('Expected a new comment on the saved System');
    }
    const content = canvas?.input.firstMessage?.content ?? DiscussionMessageContentV1StoredSchema.parse({
      kind: 'doc_passage_comment',
      passage,
      content: text('Clarify this'),
    });
    const title = { v: 1 as const, title: canvas?.input.title ?? 'Document comments' };
    const replyTarget = canvas?.input.firstMessage?.replyTarget ?? { kind: 'doc_passage' as const, doc };
    const anchor = canvas?.input.anchor ?? { kind: 'doc' as const, doc };
    const sourceFilter = isSystem ? { anchorCanvasArtifactId: artifactId } : { anchorDocArtifactId: artifactId };
    const discussionKey = tweetnacl.randomBytes(32);
    const crypto = {
      mode: 'e2ee' as const,
      ctx: {
        encryptionKey: discussionKey,
        encryptionVariant: 'dataKey' as const,
      },
    };
    const tag = (canonicalIntent: string) => ({
      kind: 'e2eeTag' as const,
      tag: deriveDiscussionMutationEqualityTagV1({
        dataKey: discussionKey,
        canonicalIntent,
      }),
    });
    const createRequest = async (author: RotatedE2eeAccountFixture) => {
      const authorKey = await sealFor(author, 'discussion', discussionKey);
      const localId = randomUUID();
      return DiscussionCreateRequestV1Schema.parse({
        creationLocalId: randomUUID(),
        anchor,
        titleContent: sealSessionStoredContent({ ...crypto, payload: title }),
        dataEncryptionKey: authorKey.encryptedDataKey,
        expectedOwnerContentPublicKeyFingerprint:
          authorKey.recipientContentPublicKeyFingerprint,
        creationEqualityEvidenceV1: tag(
          serializeDiscussionMutationEqualityIntentV1({
            kind: 'create',
            title,
            anchor,
            firstMessage: {
              localId,
              content,
              mentionedAccountIds: [],
              replyTarget,
            },
          }),
        ),
        firstMessage: {
          localId,
          content: sealSessionStoredContent({ ...crypto, payload: content }),
          mentionedAccountIds: [],
          replyTarget,
          requestEqualityEvidenceV1: tag(
            serializeDiscussionMutationEqualityIntentV1({
              kind: 'post',
              content,
              mentionedAccountIds: [],
              replyTarget,
            }),
          ),
        },
      });
    };

    // Cross-person refusal: no grant, no comment.
    const refused = await createDiscussion({
      authentication,
      actorAccountId: outsider.accountId,
      request: await createRequest(outsider),
    });
    expect(refused).toMatchObject({
      ok: false,
      error: 'discussion_content_unavailable',
    });

    // The grantee prepares the Discussion key for the source audience before posting.
    const census = await inReadSnapshot(tx => readArtifactRecipientCensusInTx(tx, {
      actorAccountId: grantee.accountId, artifactId,
    }));
    if (!census.ok) throw new Error(census.error);
    const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({
      purpose: 'discussion', dataKey: discussionKey, homeId: await getOrCreateServerIdentityId(),
      randomBytes: tweetnacl.randomBytes, replaceExisting: true, admits: () => true, actor: { accountId: grantee.accountId },
      recipients: census.value.recipients.filter(row => row.recipientAccountId !== grantee.accountId),
    });
    expect(recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId)).toEqual([owner.accountId]);
    const request = await createRequest(grantee);
    const wrappedDiscussionKey = privacyKit.encodeBase64(tweetnacl.randomBytes(120));
    // Only a comment thread takes a key that is sealed with an item's key.
    const { anchor: _anchor, ...withoutAnchor } = request;
    const { replyTarget: _replyTarget, ...talk } = request.firstMessage;
    expect(await createDiscussion({
      authentication,
      actorAccountId: grantee.accountId,
      request: { ...withoutAnchor, firstMessage: talk, artifactWrappedKey: wrappedDiscussionKey },
    })).toMatchObject({ ok: false, error: 'discussion_invalid_content' });
    const created = await createDiscussion({
      authentication,
      actorAccountId: grantee.accountId,
      request: { ...request, recipientKeyEnvelopes, artifactWrappedKey: wrappedDiscussionKey },
    });
    if (!created.ok) throw new Error(created.error);
    const discussionId = created.value.discussion.id;
    expect(created.value.firstMessage).toMatchObject({
      authorAccountId: grantee.accountId,
    });

    // Immediately after the create, the Doc owner can independently open the committed comment.
    const ownerList = await listDiscussions({
      authentication,
      actorAccountId: owner.accountId,
      ...sourceFilter,
    });
    if (!ownerList.ok) throw new Error(ownerList.error);
    const row = ownerList.value.discussions.find(
      (candidate) => candidate.id === discussionId,
    );
    expect(row).toMatchObject({
      keyReadiness: true,
      firstMessage: { id: created.value.firstMessage.id },
    });
    const ownerDiscussionKey = openEncryptedDataKeyEnvelopeV1({
      envelope: privacyKit.decodeBase64(row!.dataEncryptionKey!),
      recipient: owner.currentRecipient,
      purpose: 'discussion',
      kem: await loadXWingDraft11(),
    });
    expect(ownerDiscussionKey).toEqual(discussionKey);
    const ownerRead = await readDiscussionMessages({
      authentication,
      actorAccountId: owner.accountId,
      discussionId,
    });
    if (!ownerRead.ok) throw new Error(ownerRead.error);
    expect(ownerRead.value.messages[0]).toMatchObject({
      authorAccountId: grantee.accountId,
    });
    expect(
      DiscussionMessageContentV1StoredSchema.parse(
        openSessionStoredContent({
          mode: 'e2ee',
          ctx: {
            encryptionKey: ownerDiscussionKey!,
            encryptionVariant: 'dataKey',
          },
          content: ownerRead.value.messages[0]!.content,
        }),
      ),
    ).toEqual(content);

    // An own envelope comes first, so the owner isn't sent the item's way.
    expect(row).not.toHaveProperty('artifactKey');
    // Somebody who joins later gets the thread key as the item's key opens it, on every read, with nobody passing it on.
    const later = await createRotatedE2eeAccount();
    const viewer = { authentication, actorAccountId: later.accountId };
    expect(await getDiscussion({ ...viewer, discussionId })).toMatchObject({ ok: false, error: 'discussion_not_found' });
    expect((await joinAs(later, lookupId, secret)).joined).toMatchObject({ ok: true });
    const laterList = await listDiscussions({ ...viewer, ...sourceFilter });
    const laterGet = await getDiscussion({ ...viewer, discussionId });
    const laterRead = await readDiscussionMessages({ ...viewer, discussionId, includeKeyContext: true });
    if (!laterList.ok || !laterGet.ok || !laterRead.ok) throw new Error('Expected the joined reader to read the comments');
    expect(laterRead.value.messages[0]?.content).toEqual(ownerRead.value.messages[0]!.content);
    for (const keys of [laterList.value.discussions[0], laterGet.value.discussion, laterRead.value.keyContext]) {
      expect(keys).toMatchObject({ keyReadiness: true, dataEncryptionKey: null, artifactKey: { wrappedDiscussionKey } });
      expect(openEncryptedDataKeyEnvelopeV1({
        envelope: privacyKit.decodeBase64(keys!.artifactKey!.encryptedArtifactKey),
        recipient: later.currentRecipient,
        purpose: 'artifact',
        kem: await loadXWingDraft11(),
      })).toEqual(docKey);
    }
    expect(await db.discussionKeyEnvelope.count({ where: { discussionId } })).toBe(1);

    if (isSystem) return;

    // A view grant on a Doc comments but does not propose edits.
    const proposal = DiscussionMessageContentV1StoredSchema.parse({
      kind: 'doc_edit_proposal',
      proposal: {
        target: passage,
        baseRevision: doc.revision,
        before: 'again',
        after: 'once more',
        reason: 'Clarify',
      },
    });
    const parent = {
      kind: 'message' as const,
      messageId: created.value.firstMessage.id,
    };
    const proposalRequest = DiscussionPostRequestV1Schema.parse({
      localId: randomUUID(),
      mentionedAccountIds: [],
      replyTarget: parent,
      docEditProposal: true,
      content: sealSessionStoredContent({ ...crypto, payload: proposal }),
      requestEqualityEvidenceV1: tag(
        serializeDiscussionMutationEqualityIntentV1({
          kind: 'post',
          content: proposal,
          mentionedAccountIds: [],
          replyTarget: parent,
        }),
      ),
    });
    expect(
      await postDiscussionMessage({
        authentication,
        actorAccountId: grantee.accountId,
        discussionId,
        request: proposalRequest,
      }),
    ).toMatchObject({ ok: false, error: 'discussion_publication_read_only' });
  });
});
