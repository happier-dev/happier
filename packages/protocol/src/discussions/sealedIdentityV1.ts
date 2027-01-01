import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';
import { admitItemRecipientsV1, emptyItemSharesV1, setItemShareAudiencesV1, type ItemRecipientAdmissionV1, type ItemSharesV1 } from '../teams/itemShareRecordV1.js';
import { DiscussionTitleV1StoredSchema, type DiscussionTitleV1 } from './content.js';
import type { DiscussionSummaryV1 } from './models.js';
import { EXTERNAL_TASK_DISCUSSION_ID_PREFIX } from './references.js';
import type { DiscussionAnchorV1 } from './replyTargets.js';

/** Only people get a key of their own; Sessions and models read through their owner. */
type NamedParticipants = readonly Readonly<{ kind: 'account'; accountId: string } | { kind: 'session' }>[] | undefined;

const DISCUSSION_ID_PREFIX = 'discussion-';
const digest = (identity: readonly string[]) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(identity))));

/** One thread per creator and outside Task. The reference names a Task, never an audience. */
export const personalExternalTaskDiscussionIdV1 = (accountId: string, ref: TriageEntryRefV1): string =>
  EXTERNAL_TASK_DISCUSSION_ID_PREFIX + digest([accountId, ref.source.pluginId, ref.source.localId, ref.kindId, ref.collisionScope, ref.entryId]);

/**
 * The id a new Discussion gets. It follows from its creator and their retry identity, so the creator's device knows it
 * before it asks and can seal it into the title. Null for the thread of a Happier Task, whose id and key belong to the Task.
 */
export function deriveDiscussionIdV1(created: Readonly<{ createdByAccountId: string; creationLocalId: string; anchor?: DiscussionAnchorV1 | undefined }>): string | null {
  if (created.anchor?.kind !== 'task') return DISCUSSION_ID_PREFIX + digest([created.createdByAccountId, created.creationLocalId]);
  return isInternalTaskReferenceV1(created.anchor.entry) ? null : personalExternalTaskDiscussionIdV1(created.createdByAccountId, created.anchor.entry);
}

/** The Home creates a public-link review with its own id. */
export function isHomePublicReviewDiscussionV1(row: Pick<DiscussionSummaryV1, 'id' | 'publicReviewLinkV1'>): boolean {
  return Boolean(row.publicReviewLinkV1)
    && !row.id.startsWith(DISCUSSION_ID_PREFIX)
    && !row.id.startsWith('task-discussion-');
}

/** An opened title, when it belongs to this Discussion. One that names another Discussion is as unreadable as a damaged one. */
export function readDiscussionTitleV1(opened: unknown, discussionId: string): DiscussionTitleV1 | null {
  const title = DiscussionTitleV1StoredSchema.safeParse(opened);
  return title.success && (title.data.discussionId === undefined || title.data.discussionId === discussionId) ? title.data : null;
}

/** Whom the person's own record chose for this Discussion. A title without a sealed id proves nothing, so it admits nobody. */
export const admitDiscussionRecipientsV1 = (shares: ItemSharesV1 | null | undefined, title: DiscussionTitleV1 | null): ItemRecipientAdmissionV1 =>
  title?.discussionId === undefined ? () => false : admitItemRecipientsV1(shares ?? null, title.discussionId);

/** The record with the people a new Discussion is created with. */
export const recordDiscussionParticipantsV1 = (shares: ItemSharesV1, discussionId: string, participants: NamedParticipants): ItemSharesV1 =>
  setItemShareAudiencesV1(shares, [{ id: discussionId, audience: { teamIds: [], groupIds: [],
    accountIds: participants?.flatMap(participant => participant.kind === 'account' ? [participant.accountId] : []) ?? [] } }]);

/** The people a person names while creating a Discussion, for the delivery inside that same press. The title is the one the Home kept. */
export const admitCreatedDiscussionRecipientsV1 = (title: DiscussionTitleV1 | null, participants: NamedParticipants): ItemRecipientAdmissionV1 =>
  admitDiscussionRecipientsV1(recordDiscussionParticipantsV1(emptyItemSharesV1('discussion'), title?.discussionId ?? '', participants), title);
