import type { scheduledPublicationClaim } from '../postRecords.js';

/**
 * The Social pages' presentation model: what the Growth column, the Posts page and Settings → Social show, derived
 * once from the plugin's own facts. Pages stay prop-driven; this module decides groups, states, counts and filters.
 *
 * Inputs mirror the plugin's contracts: a scheduled row is `scheduledPosts/{id}` (`{ account, parts, scheduledAt,
 * outcome }`, `scheduled.ts`) plus the Automation occurrence the Automations owner reports for it (missed, or a
 * failed fire with its typed refusal). The plugin never mirrors scheduled or missed state; it reads it.
 */

export type SocialNetwork = 'x' | 'linkedin' | 'bluesky';

/** One connected account as Settings and the Growth column name it. */
export type SocialAccountFacts = Readonly<{
  /** The Connected Account id (`QualifiedConnectedAccountRef.accountId`). */
  id: string;
  network: SocialNetwork;
  handle: string;
  displayName: string;
  profileUrl?: string;
  /** The Connected Account owner's health: a refresh token was refused or a sign-in expired (AI-7). */
  reconnectRequired: boolean;
  /** What the Connected Account owner says about the connection ("your X app “Fathom for Happier”"). */
  connectionNote?: string;
  /** The network's own limit and unit, as `account.info` reads it (the publisher's `too_long` owner). */
  constraints?: Readonly<{ maxLength: number; lengthUnit: 'chars' | 'graphemes' | 'weighted'; replyReadSupported?: boolean; replyWriteSupported?: boolean }>;
}>;

export type SocialMediaFacts = Readonly<{
  path: string;
  altText?: string;
  kind?: 'image' | 'video';
  artifactId?: string;
}>;
export type SocialPartFacts = Readonly<{
  text: string;
  media?: readonly SocialMediaFacts[];
}>;
export type SocialPublishedPostRef = Readonly<{ id: string; url: string; cid?: string }>;

/** The stored publication claim or result. */
export type SocialOutcome =
  | typeof scheduledPublicationClaim
  | Readonly<{ status: 'cancelled' }>
  | Readonly<{ status: 'published'; posts: readonly SocialPublishedPostRef[]; publishedAt?: number }>
  | Readonly<{
      status: 'partial';
      posts: readonly SocialPublishedPostRef[];
      failedIndex: number;
      cause: Readonly<{ code: string }>;
      publishedAt?: number;
    }>
  | Readonly<{
      status: 'outcome_unknown';
      posts: readonly SocialPublishedPostRef[];
      failedIndex: number;
      profileUrl: string;
      publishedAt?: number;
    }>
  | Readonly<{ status: 'failed'; code: string; mediaPath?: string; posts?: readonly SocialPublishedPostRef[]; failedIndex?: number }>;

/** What the Automations owner reports for the post's one-shot occurrence. */
export type SocialOccurrenceFacts =
  | Readonly<{ state: 'missed'; machineName: string }>
  | Readonly<{ state: 'failed'; code: string; mediaPath?: string }>;

export type SocialScheduledPostFacts = Readonly<{
  id: string;
  accountId: string;
  parts: readonly SocialPartFacts[];
  scheduledAt: number;
  outcome: SocialOutcome | null;
  /** The one-shot Automation is still on; `false` after Cancel post. */
  automationEnabled: boolean;
  occurrence?: SocialOccurrenceFacts;
  /** The Machine whose daemon sends it (`homeMachineId`'s name). */
  machineName: string;
}>;

/** Why a queued post needs the person, with the recovery each state offers (AI-5, AI-6, AI-8, AI-11). */
export type SocialPostAttention =
  | Readonly<{ kind: 'missed'; machineName: string }>
  | Readonly<{ kind: 'mediaMissing'; fileName: string; directory: string }>
  | Readonly<{ kind: 'notConfirmed'; profileUrl?: string; code?: typeof scheduledPublicationClaim.code; published?: readonly SocialPublishedPostRef[]; reconciledFailure?: boolean }>
  | Readonly<{
      kind: 'partial';
      published: readonly SocialPublishedPostRef[];
      failedIndex: number;
    }>
  | Readonly<{ kind: 'failed'; code: string }>;

export type SocialQueueGroupKey =
  | 'needsYou'
  | 'today'
  | 'tomorrow'
  | 'thisWeek'
  | 'nextWeek'
  | 'later';
export const SOCIAL_QUEUE_GROUPS: readonly SocialQueueGroupKey[] = [
  'needsYou',
  'today',
  'tomorrow',
  'thisWeek',
  'nextWeek',
  'later',
];

export type SocialQueuedPost = Readonly<{
  id: string;
  account: SocialAccountFacts;
  parts: readonly SocialPartFacts[];
  scheduledAt: number;
  machineName: string;
  group: SocialQueueGroupKey;
  attention: SocialPostAttention | null;
}>;

export type SocialReply = Readonly<{
  id: string;
  postId: string;
  author: Readonly<{ name: string; handle: string }>;
  text: string;
  at: number;
  answered: boolean;
}>;

export type SocialPostMetrics = Readonly<{
  views: number;
  likes: number;
  reposts: number;
  siteClicks: number;
}>;

export type SocialPublishedPost = Readonly<{
  id: string;
  account: SocialAccountFacts;
  parts: readonly SocialPartFacts[];
  publishedAt: number;
  url: string;
  metrics: SocialPostMetrics | null;
  replies: readonly SocialReply[];
}>;

const DAY = 86_400_000;

function startOfDay(at: number, timeZone: string): number {
  // The calendar day in the person's zone: the offset at `at` is enough for day bucketing.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(at);
  const value = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(value('year'), value('month') - 1, value('day'));
}

/** Whole calendar days from `now` to `at` in the person's zone (0 today, 1 tomorrow). */
export function socialCalendarDays(
  at: number,
  now: number,
  timeZone: string,
): number {
  return Math.round(
    (startOfDay(at, timeZone) - startOfDay(now, timeZone)) / DAY,
  );
}

function dayGroup(
  at: number,
  now: number,
  timeZone: string,
): SocialQueueGroupKey {
  const days = socialCalendarDays(at, now, timeZone);
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 7) return 'thisWeek';
  if (days < 14) return 'nextWeek';
  return 'later';
}

function fileParts(
  path: string,
): Readonly<{ fileName: string; directory: string }> {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut < 0
    ? { fileName: path, directory: '' }
    : { fileName: path.slice(cut + 1), directory: path.slice(0, cut) };
}

function attentionOf(
  post: SocialScheduledPostFacts,
  account: SocialAccountFacts,
): SocialPostAttention | null {
  const { outcome, occurrence } = post;
  if (outcome?.status === 'outcome_unknown' ||
      (outcome?.status === 'failed' && outcome.code === 'verified_unsent') ||
      (outcome?.status === 'partial' && outcome.cause.code === 'verified_unsent'))
    return {
      kind: 'notConfirmed',
      profileUrl: ('profileUrl' in outcome && outcome.profileUrl) || account.profileUrl,
      ...('code' in outcome && outcome.code === 'publish_in_progress' ? { code: outcome.code } : {}),
      ...('posts' in outcome && outcome.posts?.length ? { published: outcome.posts } : {}),
      ...(outcome.status !== 'outcome_unknown' ? { reconciledFailure: true } : {}),
    };
  if (outcome?.status === 'partial' || (outcome?.status === 'failed' && outcome.posts?.length && outcome.failedIndex !== undefined))
    return {
      kind: 'partial',
      published: outcome.posts ?? [],
      failedIndex: outcome.failedIndex ?? 0,
    };
  if (outcome?.status === 'published') return null;
  if (outcome === null && occurrence?.state === 'missed')
    return { kind: 'missed', machineName: occurrence.machineName };
  const failure =
    outcome?.status === 'failed' ? outcome : occurrence?.state === 'failed' ? occurrence : undefined;
  if (failure) {
    if (failure.code === 'media_file_missing' || failure.code === 'media_changed') {
      const path =
        failure.mediaPath ??
        post.parts
          .flatMap((part) => part.media ?? [])
          .find((media) => media.kind === 'video')?.path ??
        post.parts.flatMap((part) => part.media ?? [])[0]?.path ??
        '';
      return { kind: 'mediaMissing', ...fileParts(path) };
    }
    return { kind: 'failed', code: failure.code };
  }
  return null;
}

/** Both immediate and scheduled receipts are returned by Social's history Action. */
export function projectSocialPublished(input: Readonly<{
  posts: readonly Readonly<{
    account: Readonly<{ accountId: string; service: Readonly<{ localId: string }> }>;
    parts: readonly SocialPartFacts[];
    scheduledAt: number;
    outcome: SocialOutcome | null;
  }>[];
  accounts: readonly SocialAccountFacts[];
}>): readonly SocialPublishedPost[] {
  const accounts = new Map(input.accounts.map(account => [`${account.network}:${account.id}`, account]));
  return input.posts.flatMap(post => {
    const account = accounts.get(`${post.account.service.localId}:${post.account.accountId}`);
    const outcome = post.outcome;
    if (!account || !outcome || !('posts' in outcome) || !outcome.posts?.[0]) return [];
    const { id, url } = outcome.posts[0];
    return [{ id, account, parts: post.parts.slice(0, outcome.posts.length),
      publishedAt: ('publishedAt' in outcome ? outcome.publishedAt : undefined) ?? post.scheduledAt, url, metrics: null, replies: [] }];
  }).sort((left, right) => right.publishedAt - left.publishedAt);
}

/**
 * The Queue: every post still owed to the person or the network. Published posts leave it; a cancelled post leaves
 * it; anything that needs the person leads, oldest first, then the rest by the day it goes out.
 */
export function projectSocialQueue(
  input: Readonly<{
    posts: readonly SocialScheduledPostFacts[];
    accounts: readonly SocialAccountFacts[];
    now: number;
    timeZone: string;
  }>,
): readonly SocialQueuedPost[] {
  const accounts = new Map(
    input.accounts.map((account) => [account.id, account]),
  );
  const queued: SocialQueuedPost[] = [];
  for (const post of input.posts) {
    const account = accounts.get(post.accountId);
    if (account === undefined) continue;
    if (post.outcome?.status === 'published' || post.outcome?.status === 'cancelled') continue;
    if (post.outcome === null && !post.automationEnabled) continue;
    const attention = attentionOf(post, account);
    queued.push({
      id: post.id,
      account,
      parts: post.parts,
      scheduledAt: post.scheduledAt,
      machineName: post.machineName,
      attention,
      group:
        attention !== null
          ? 'needsYou'
          : dayGroup(post.scheduledAt, input.now, input.timeZone),
    });
  }
  const rank = (group: SocialQueueGroupKey) =>
    SOCIAL_QUEUE_GROUPS.indexOf(group);
  return queued.sort(
    (left, right) =>
      rank(left.group) - rank(right.group) ||
      left.scheduledAt - right.scheduledAt,
  );
}

export function countSocialNeedsYou(
  queue: readonly SocialQueuedPost[],
): number {
  return queue.reduce(
    (count, post) => count + (post.attention === null ? 0 : 1),
    0,
  );
}

/** The Growth column's Social rows: Posts with its needs-you count, then each connected account. */
export type SocialColumnRows = Readonly<{
  posts: Readonly<{ needsYou: number }>;
  accounts: readonly Readonly<{
    id: string;
    network: SocialNetwork;
    /** LinkedIn names a person; X and Bluesky a handle. */
    title: string;
    reconnectRequired: boolean;
  }>[];
}>;

export function projectSocialColumnRows(
  input: Readonly<{
    queue: readonly SocialQueuedPost[];
    accounts: readonly SocialAccountFacts[];
  }>,
): SocialColumnRows {
  return {
    posts: { needsYou: countSocialNeedsYou(input.queue) },
    accounts: input.accounts.map((account) => ({
      id: account.id,
      network: account.network,
      reconnectRequired: account.reconnectRequired,
      title:
        account.network === 'linkedin' ? account.displayName : account.handle,
    })),
  };
}

export function countUnansweredReplies(
  posts: readonly SocialPublishedPost[],
): number {
  return posts.reduce(
    (count, post) =>
      count + post.replies.filter((reply) => !reply.answered).length,
    0,
  );
}

// ---- the one filter pattern: conditions the page holds, said as tokens while on ----

export type SocialFilterFieldId = 'account' | 'state' | 'replies';
export type SocialCondition = Readonly<{
  fieldId: SocialFilterFieldId;
  operator: 'is' | 'is_not';
  values: readonly string[];
}>;
export type SocialConditionEdit =
  | Readonly<{ type: 'add'; condition: SocialCondition }>
  | Readonly<{ type: 'change'; rowId: string; condition: SocialCondition }>
  | Readonly<{ type: 'remove'; rowId: string }>
  | Readonly<{ type: 'clear' }>;

/** A condition's row id: its field and operator, as the shared condition editor derives it. */
export function socialConditionRowId(
  condition: Pick<SocialCondition, 'fieldId' | 'operator'>,
): string {
  return JSON.stringify([condition.fieldId, condition.operator]);
}

export function applySocialConditionEdit(
  conditions: readonly SocialCondition[],
  edit: SocialConditionEdit,
): readonly SocialCondition[] {
  if (edit.type === 'clear') return [];
  if (edit.type === 'remove')
    return conditions.filter(
      (condition) => socialConditionRowId(condition) !== edit.rowId,
    );
  const rest = conditions.filter(
    (condition) =>
      socialConditionRowId(condition) !==
      (edit.type === 'change'
        ? edit.rowId
        : socialConditionRowId(edit.condition)),
  );
  return edit.condition.values.length === 0 ? rest : [...rest, edit.condition];
}

function holds(
  conditions: readonly SocialCondition[],
  fieldId: SocialFilterFieldId,
  value: (wanted: string) => boolean,
): boolean {
  return conditions.every(
    (condition) =>
      condition.fieldId !== fieldId ||
      (condition.operator === 'is') === condition.values.some(value),
  );
}

function matchesText(
  query: string,
  account: SocialAccountFacts,
  parts: readonly SocialPartFacts[],
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === '') return true;
  return [
    account.handle,
    account.displayName,
    ...parts.map((part) => part.text),
  ].some((text) => text.toLocaleLowerCase().includes(needle));
}

/** `state`: `needsYou` or `scheduled`. `account`: Connected Account ids. */
export function socialQueueMatches(
  post: SocialQueuedPost,
  query: string,
  conditions: readonly SocialCondition[],
): boolean {
  return (
    matchesText(query, post.account, post.parts) &&
    holds(conditions, 'account', (id) => id === post.account.id) &&
    holds(
      conditions,
      'state',
      (state) => (state === 'needsYou') === (post.attention !== null),
    )
  );
}

/** `replies`: `unanswered` (a reply waits for you) or `answered` (every reply has yours). */
export function socialPublishedMatches(
  post: SocialPublishedPost,
  query: string,
  conditions: readonly SocialCondition[],
): boolean {
  const waiting = post.replies.some((reply) => !reply.answered);
  return (
    matchesText(query, post.account, post.parts) &&
    holds(conditions, 'account', (id) => id === post.account.id) &&
    holds(conditions, 'replies', (state) =>
      state === 'unanswered' ? waiting : post.replies.length > 0 && !waiting,
    )
  );
}

export function socialReplyMatches(
  reply: SocialReply,
  post: SocialPublishedPost,
  query: string,
  conditions: readonly SocialCondition[],
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  const text =
    needle === '' ||
    [reply.text, reply.author.name, reply.author.handle].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    );
  return (
    text &&
    holds(conditions, 'account', (id) => id === post.account.id) &&
    holds(
      conditions,
      'replies',
      (state) => (state === 'unanswered') === !reply.answered,
    )
  );
}

// ---- words the cards read: exact times in the person's zone ----

export type SocialWhen = Readonly<{
  day: 'today' | 'tomorrow' | 'date';
  date: string;
  time: string;
}>;

/** "Tomorrow, 9:00" or "Mon, Nov 30, 9:00": the day word when it is near, the exact date otherwise. */
export function describeSocialWhen(
  at: number,
  now: number,
  locale: string,
  timeZone: string,
): SocialWhen {
  const days = socialCalendarDays(at, now, timeZone);
  const date = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(at);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(at);
  return {
    day: days === 0 ? 'today' : days === 1 ? 'tomorrow' : 'date',
    date,
    time,
  };
}

/** A thread of one part is a post; more parts make a thread whose length the card says. */
export function socialThreadLength(
  post: Readonly<{ parts: readonly SocialPartFacts[] }>,
): number {
  return post.parts.length;
}
