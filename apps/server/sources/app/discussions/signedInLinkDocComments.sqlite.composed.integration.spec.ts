import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import {
  DiscussionCreateRequestV1Schema,
  DiscussionPostRequestV1Schema,
} from '@happier-dev/protocol/discussions/api';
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
  runResourceRecipientKeyPreparationV1,
  sealAccountRecipientDataKey,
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
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import {
  commitArtifactSignedInLinkJoin,
  prepareArtifactSignedInLinkJoin,
  writeArtifactSignedInLink,
} from '@/app/share/artifactSignedInLink';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import {
  commitDiscussionRecipientKeyEnvelopesInTx,
  readDiscussionRecipientCensusInTx,
} from './accessService';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { listDiscussions, readDiscussionMessages } from './queries';

const authentication = createPresentUserSessionAccessAuthentication();
const text = (value: string) => ({ v: 1, parts: [{ t: 'text', text: value }] });

/**
 * Signed-in links (owner ruling 2026-12-14 17:10): a person who joined through the link comments as
 * themselves through the ordinary Discussion writer. The grant comes from the link-join producer and
 * the Doc owner's key from the Discussion's own recipient preparation; nothing here is hand-granted.
 */
describe('Doc comments by a signed-in link grantee (SQLite composition)', () => {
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

  it('lets the Doc owner read an E2EE comment written by a signed-in link grantee, and refuses outsiders and grantee edit proposals', async () => {
    const owner = await createRotatedE2eeAccount();
    const grantee = await createRotatedE2eeAccount();
    const outsider = await createRotatedE2eeAccount();
    const docKey = tweetnacl.randomBytes(32);
    const ownerArtifactKey = await sealFor(owner, 'artifact', docKey);
    const createdDoc = await createArtifact({
      actorUserId: owner.accountId,
      artifactId: randomUUID(),
      header: encrypt(docKey, 'dataKey', { title: 'Source', kind: 'markdown' }),
      body: encrypt(docKey, 'dataKey', { body: 'again / again!' }),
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
    const content = DiscussionMessageContentV1StoredSchema.parse({
      kind: 'doc_passage_comment',
      passage,
      content: text('Clarify this'),
    });
    const title = { v: 1 as const, title: 'Document comments' };
    const replyTarget = { kind: 'doc_passage' as const, doc };
    const anchor = { kind: 'doc' as const, doc };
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
      return {
        authorKey,
        request: DiscussionCreateRequestV1Schema.parse({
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
        }),
      };
    };

    // Cross-person refusal: no grant, no comment.
    const refused = await createDiscussion({
      authentication,
      actorAccountId: outsider.accountId,
      request: (await createRequest(outsider)).request,
    });
    expect(refused).toMatchObject({
      ok: false,
      error: 'discussion_content_unavailable',
    });

    // The grantee comments as themselves through the ordinary writer.
    const { authorKey, request } = await createRequest(grantee);
    const created = await createDiscussion({
      authentication,
      actorAccountId: grantee.accountId,
      request,
    });
    if (!created.ok) throw new Error(created.error);
    const discussionId = created.value.discussion.id;
    expect(created.value.firstMessage).toMatchObject({
      authorAccountId: grantee.accountId,
    });

    // The grantee's host prepares the owner's key through the Discussion's own census and commit.
    await runResourceRecipientKeyPreparationV1({
      purpose: 'discussion',
      dataKey: discussionKey,
      openedDataEncryptionKey: authorKey.encryptedDataKey,
      randomBytes: tweetnacl.randomBytes,
      homeId: await getOrCreateServerIdentityId(),
      readCensus: async () => {
        const census = await inReadSnapshot((tx) =>
          readDiscussionRecipientCensusInTx(tx, {
            authentication,
            actorAccountId: grantee.accountId,
            discussionId,
          }),
        );
        if (!census.ok) throw new Error(census.error);
        return census.value;
      },
      validateIdentity: (census) => {
        if (census.discussionId !== discussionId)
          throw new Error('discussion_not_found');
      },
      commit: async (input) => {
        const committed = await inTx((tx) =>
          commitDiscussionRecipientKeyEnvelopesInTx(tx, {
            authentication,
            actorAccountId: grantee.accountId,
            discussionId,
            request: input,
          }),
        );
        if (!committed.ok) throw new Error(committed.error);
        return committed.value;
      },
    });

    // The Doc owner opens the grantee's comment with the owner's own key and sees the grantee as author.
    const ownerList = await listDiscussions({
      authentication,
      actorAccountId: owner.accountId,
      anchorDocArtifactId: artifactId,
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

    // A view grant comments but does not propose edits.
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
