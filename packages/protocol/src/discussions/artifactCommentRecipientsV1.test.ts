import { describe, expect, it } from 'vitest';
import { admitArtifactReadersV1 } from '../artifacts/artifactRecipientKeyPreparationV1.js';
import { prepareCanvasDiscussionMutationV1, prepareDocDiscussionMutationV1 } from '../artifacts/artifactCollaborationActionsV1.js';
import { admitItemRecipientsV1, emptyItemSharesV1, setItemShareAudiencesV1 } from '../teams/itemShareRecordV1.js';
import { admitArtifactCommentRecipientsV1, readCommentedArtifactV1, type DiscussionFirstMessageV1 } from './artifactCommentRecipientsV1.js';
import { deriveDiscussionIdV1 } from './sealedIdentityV1.js';

const people = ['owner', 'commenter', 'reader', 'added'];
const text = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Clearer?' }] };
const passage = { ref: { kind: 'doc' as const, artifactId: 'plan', serverId: 'home' }, revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 4 }, quote: 'Plan' };
const comment = () => prepareDocDiscussionMutationV1('doc.comment.reply', { target: passage, localId: 'root', content: text }, 'home');
const canvas = () => prepareCanvasDiscussionMutationV1({ localId: 'root', content: text, target: { v: 1, ref: { serverId: 'home', artifactId: 'plan' },
  baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'frame', frameRevision: 1, nodeId: 'node' } }, 'home');
/** The thread as its creator seals it and as the Home then shows it. */
function thread(prepared: { input: unknown }, commenter = 'commenter') {
  const created = prepared.input as { creationLocalId: string; firstMessage: { localId: string; replyTarget: NonNullable<DiscussionFirstMessageV1['replyTarget']> } };
  return { title: { v: 1 as const, title: 'Comments', discussionId: deriveDiscussionIdV1({ createdByAccountId: commenter, creationLocalId: created.creationLocalId })! },
    first: { authorAccountId: commenter as string | null, localId: created.firstMessage.localId as string | null, replyTarget: created.firstMessage.replyTarget } };
}
const recorded = (...accountIds: string[]) => admitItemRecipientsV1(setItemShareAudiencesV1(emptyItemSharesV1('artifact'),
  [{ id: 'plan', audience: { accountIds, teamIds: [], groupIds: [] } }]), 'plan');
const readersOf = (sealedFor: { ownerAccountId?: string; teamId?: string } | null, record = recorded('commenter', 'reader')) => (accountId: string) => admitArtifactReadersV1({ accountId,
  readOpenedHeader: async () => sealedFor && { header: { kind: 'markdown' }, sealedFor: { artifactId: 'plan', ...sealedFor } }, readRecorded: async () => record });
const admitted = async (accountId: string, sealed: ReturnType<typeof thread>, readers = readersOf({ ownerAccountId: 'owner' })) => {
  const admits = await admitArtifactCommentRecipientsV1({ accountId, ...sealed, readArtifactReaders: () => readers(accountId) });
  return admits && people.filter(admits);
};

describe('who may read a comment on a Document', () => {
  it('reaches the owner from the commenter, and from the owner the people the owner recorded', async () => {
    for (const prepared of [comment(), canvas()]) {
      expect(readCommentedArtifactV1(thread(prepared).title, thread(prepared).first)).toEqual({ artifactId: 'plan', commenterAccountId: 'commenter' });
      expect(await admitted('commenter', thread(prepared))).toEqual(['owner']);
      expect(await admitted('owner', thread(prepared))).toEqual(['owner', 'commenter', 'reader']);
      expect(await admitted('reader', thread(prepared))).toBeNull();
    }
    // The owner's comment waits for the owner; another reader's device has nothing to pass on.
    expect(await admitted('reader', thread(comment(), 'owner'))).toBeNull();
    expect(await admitted('owner', thread(comment(), 'owner'))).toEqual(['owner', 'commenter', 'reader']);
  });

  it('passes nothing on for a thread that was started elsewhere or by somebody the owner did not record', async () => {
    const real = thread(comment());
    const elsewhere = { ...real, title: { ...real.title, discussionId: deriveDiscussionIdV1({ createdByAccountId: 'commenter', creationLocalId: 'private talk' })! } };
    const moved = { ...real, first: { ...real.first, replyTarget: { kind: 'doc_passage' as const, doc: { ref: { ...passage.ref, artifactId: 'other' }, revision: passage.revision } } } };
    const renamed = { ...real, first: { ...real.first, authorAccountId: 'reader' } };
    const withoutProof = [{ ...real, first: { ...real.first, localId: null } }, { ...real, title: { v: 1 as const, title: 'Comments' } }];
    for (const sealed of [elsewhere, moved, renamed, ...withoutProof] as ReturnType<typeof thread>[]) expect(await admitted('owner', sealed)).toBeNull();
    expect(await admitted('owner', thread(comment(), 'added'))).toBeNull();
  });

  it('follows the Team a Document was created for, and names nobody without a sealed header', async () => {
    for (const account of ['commenter', 'reader']) expect(await admitted(account, thread(comment()), readersOf({ teamId: 'team' }))).toEqual(people);
    expect(await admitted('commenter', thread(comment()), readersOf(null))).toEqual([]);
    expect(await admitted('commenter', thread(comment()), readersOf({}))).toEqual([]);
  });
});
