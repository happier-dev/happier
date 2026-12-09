import { measureApprovalPostLength } from '@happier-dev/plugin-sdk/actions';
import type { Article } from '../providers/contract.js';
import { missingPostRequirement } from '../providers/partRequirements.js';
import { SOCIAL_PLUGIN_ID } from '../actionIds.js';
import type { scheduledPublicationClaim, StoredAttachment } from '../postRecords.js';

/**
 * The Social pages' presentation model: what the Growth column, the Posts page and Settings → Social show, derived
 * once from the plugin's own facts. Pages stay prop-driven; this module decides groups, states, counts and filters.
 *
 * Inputs mirror the plugin's contracts: a scheduled row is `scheduledPosts/{id}` (`{ account, parts, scheduledAt,
 * outcome }`, `scheduled.ts`) plus the Automation occurrence the Automations owner reports for it (missed, or a
 * failed fire with its typed refusal). The plugin never mirrors scheduled or missed state; it reads it.
 */

export type SocialNetwork = string;

/** One connected account as Settings and the Growth column name it. */
export type SocialAccountFacts = Readonly<{
  /** The Connected Account id (`QualifiedConnectedAccountRef.accountId`). */
  id: string;
  network: SocialNetwork;
  service?: Readonly<{ pluginId: string; localId: string }>;
  handle: string;
  displayName: string;
  profileUrl?: string;
  /** The Connected Account owner's health: a refresh token was refused or a sign-in expired (AI-7). */
  reconnectRequired: boolean;
  /** What the Connected Account owner says about the connection ("your X app "Lumen for Happier""). */
  connectionNote?: string;
  /** The network's own limit and unit, as `account.info` reads it (the publisher's `too_long` owner). */
  constraints?: Readonly<{ maxLength: number; lengthUnit: 'chars' | 'graphemes' | 'weighted'; replyReadSupported?: boolean; replyWriteSupported?: boolean }>;
}>;

export type SocialMediaFacts = Readonly<StoredAttachment & {
  kind?: 'image' | 'video';
}>;
export type SocialPartFacts = Readonly<{
  text: string;
  article?: Article;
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
  service?: SocialAccountFacts['service'];
  parts: readonly SocialPartFacts[];
  scheduledAt: number;
  outcome: SocialOutcome | null;
  /** The one-shot Automation is still on; `false` after Cancel post. */
  automationEnabled: boolean;
  occurrence?: SocialOccurrenceFacts;
  /** The Machine whose daemon sends it (`homeMachineId`'s name). */
  machineName: string;
  /** The optional campaign tag and the Account Keyword Lists attached with it (`scheduled-posts` record fields). */
  campaign?: string;
  keywordListIds?: readonly string[];
}>;

/** Why a queued post needs the person, with the recovery each state offers (AI-5, AI-6, AI-8, AI-11). */
export type SocialPostAttention =
  | Readonly<{ kind: 'missed'; machineName: string }>
  | Readonly<{ kind: 'mediaMissing'; fileName: string; directory: string }>
  | Readonly<{ kind: 'notConfirmed'; profileUrl?: string; code?: typeof scheduledPublicationClaim.code; published?: readonly SocialPublishedPostRef[] }>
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
  campaign?: string;
  keywordListIds?: readonly string[];
}>;

export type SocialReply = Readonly<{
  id: string;
  postId: string;
  author: Readonly<{ name: string; handle: string }>;
  text: string;
  at: number;
  /** Absent when the network does not say whether the person answered (the reply inbox reads replies only). */
  answered?: boolean;
}>;

/** One `replies/inbox` entry: a recorded post and the replies its network returned, or why it could not read them. */
export type SocialInboxEntry = Readonly<{ scheduledPostId: string; postId: string }> & (
  | Readonly<{ status: 'available'; replies: readonly Readonly<{ id: string; text: string; author: string }>[] }>
  | Readonly<{ status: 'unavailable'; code: string }>
);

/** What the network itself reports for a post (`published-metrics`): only the counts it has, with when it read them. */
export type SocialPostMetrics = Readonly<{
  asOf: number;
  counts: Readonly<Record<string, number>>;
}>;

/**
 * Site visits and sign-ups a post brought, as Happier Analytics measures them by its tagged link. Never folded into
 * the network's own numbers, and never a 0 when nothing measured it: `analyticsMissing` when Analytics is not
 * installed, `noAttribution` when it is but holds no measurement for this post.
 */
export type SocialSiteAttribution =
  | Readonly<{ status: 'measured'; siteClicks: number; signUps?: number; asOf: number }>
  | Readonly<{ status: 'notMeasured'; reason: 'analyticsMissing' | 'noAttribution' }>;

/** Whether an optional plugin's Actions were discovered at runtime (the degradation matrix's typed `unavailable`). */
export type SocialOptionalPlugin = 'available' | 'unavailable';

export type SocialPublishedPost = Readonly<{
  /** The network's id for the first post. */
  id: string;
  /** The stored `scheduled-posts` row, the identity every Social Action takes. */
  recordId: string;
  account: SocialAccountFacts;
  parts: readonly SocialPartFacts[];
  publishedAt: number;
  url: string;
  metrics: SocialPostMetrics | null;
  site: SocialSiteAttribution;
  replies: readonly SocialReply[];
  campaign?: string;
  keywordListIds?: readonly string[];
}>;

const DAY = 86_400_000;
const MAX_FORMATTER_CACHE = 64;
let lastDateTimeFormatCtor: typeof Intl.DateTimeFormat | undefined;
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(
  key: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.DateTimeFormat : undefined;
  if (typeof Ctor !== 'function') return null;
  if (lastDateTimeFormatCtor !== Ctor) {
    dateTimeFormatters.clear();
    lastDateTimeFormatCtor = Ctor;
  }
  let formatter = dateTimeFormatters.get(key);
  if (!formatter) {
    if (dateTimeFormatters.size >= MAX_FORMATTER_CACHE) {
      const oldest = dateTimeFormatters.keys().next().value;
      if (oldest !== undefined) dateTimeFormatters.delete(oldest);
    }
    formatter = new Ctor(locale, options);
    dateTimeFormatters.set(key, formatter);
  }
  return formatter;
}

export function formatSocialDateTime(
  locale: string,
  timeZone: string,
  styleKey: string,
  options: Intl.DateTimeFormatOptions,
  atMs: number,
): string {
  const formatter = getDateTimeFormatter(
    `${styleKey}\0${locale}\0${timeZone}`,
    locale,
    { ...options, timeZone },
  );
  return formatter ? formatter.format(atMs) : new Date(atMs).toISOString();
}

function zonedDayFormatter(timeZone: string): Intl.DateTimeFormat {
  const formatter = getDateTimeFormatter(`ymd\0${timeZone}`, 'en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  });
  if (!formatter) throw new Error('Intl.DateTimeFormat is unavailable');
  return formatter;
}

function zonedDate(
  at: number,
  timeZone: string,
): Readonly<{ year: number; month: number; day: number }> {
  const parts = zonedDayFormatter(timeZone).formatToParts(at);
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
  }
  return { year, month, day };
}

function startOfDay(at: number, timeZone: string): number {
  // The calendar day in the person's zone: the offset at `at` is enough for day bucketing.
  const { year, month, day } = zonedDate(at, timeZone);
  return Date.UTC(year, month - 1, day);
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

function dayGroupFromDays(days: number): SocialQueueGroupKey {
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days < 7) return 'thisWeek';
  if (days < 14) return 'nextWeek';
  return 'later';
}

export function formatSocialDate(
  at: number,
  locale: string,
  timeZone: string,
): string {
  return getDateTimeFormatter(`shortDate\0${locale}\0${timeZone}`, locale, {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })?.format(at) ?? new Date(at).toISOString();
}

export function formatSocialTime(
  at: number,
  locale: string,
  timeZone: string,
): string {
  return getDateTimeFormatter(`shortTime\0${locale}\0${timeZone}`, locale, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  })?.format(at) ?? new Date(at).toISOString();
}

export function formatSocialMonthYear(
  at: number,
  locale: string,
  timeZone: string,
): string {
  return getDateTimeFormatter(`monthYear\0${locale}\0${timeZone}`, locale, {
    timeZone,
    month: 'long',
    year: 'numeric',
  })?.format(at) ?? new Date(at).toISOString();
}

export function formatSocialMonthDay(
  at: number,
  locale: string,
  timeZone: string,
): string {
  return getDateTimeFormatter(`monthDay\0${locale}\0${timeZone}`, locale, {
    timeZone,
    month: 'short',
    day: 'numeric',
  })?.format(at) ?? new Date(at).toISOString();
}

export function formatSocialWeekday(
  at: number,
  locale: string,
  timeZone: string,
): string {
  return getDateTimeFormatter(`weekday\0${locale}\0${timeZone}`, locale, {
    timeZone,
    weekday: 'short',
  })?.format(at) ?? new Date(at).toISOString();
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
  if (outcome?.status === 'outcome_unknown')
    return {
      kind: 'notConfirmed',
      profileUrl: ('profileUrl' in outcome && outcome.profileUrl) || account.profileUrl,
      ...('code' in outcome && outcome.code === 'publish_in_progress' ? { code: outcome.code } : {}),
      ...('posts' in outcome && outcome.posts?.length ? { published: outcome.posts } : {}),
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
    if (failure.code === 'media_file_missing' || failure.code === 'media_changed' || failure.code === 'media_digest_required') {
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
    id: string;
    account: Readonly<{ accountId: string; service: Readonly<{ localId: string; pluginId?: string }> }>;
    parts: readonly SocialPartFacts[];
    scheduledAt: number;
    outcome: SocialOutcome | null;
    campaign?: string;
    keywordListIds?: readonly string[];
  }>[];
  accounts: readonly SocialAccountFacts[];
  /** Whether Happier Analytics is installed; absent, the post's site numbers read as not measured by Analytics. */
  analytics?: SocialOptionalPlugin;
  /** The reply inbox's entries; absent, published posts carry no replies. */
  replies?: readonly SocialInboxEntry[];
}>): readonly SocialPublishedPost[] {
  const accounts = new Map(input.accounts.map(account => [accountKey(account.id, account.network, account.service?.pluginId), account]));
  const site: SocialSiteAttribution = { status: 'notMeasured',
    reason: input.analytics === 'available' ? 'noAttribution' : 'analyticsMissing' };
  const replies = new Map<string, SocialInboxEntry[]>();
  for (const entry of input.replies ?? []) {
    const existing = replies.get(entry.scheduledPostId);
    if (existing) existing.push(entry);
    else replies.set(entry.scheduledPostId, [entry]);
  }
  return input.posts.flatMap(post => {
    const account = accounts.get(accountKey(post.account.accountId, post.account.service.localId, post.account.service.pluginId));
    const outcome = post.outcome;
    if (!account || !outcome || !('posts' in outcome) || !outcome.posts?.[0]) return [];
    const { id, url } = outcome.posts[0];
    const publishedAt = ('publishedAt' in outcome ? outcome.publishedAt : undefined) ?? post.scheduledAt;
    return [{ id, recordId: post.id, account, parts: post.parts.slice(0, outcome.posts.length), publishedAt, url,
      metrics: null, site,
      replies: (replies.get(post.id) ?? []).flatMap(entry => entry.status === 'available'
        ? entry.replies.map(reply => ({ id: reply.id, postId: entry.postId, author: { name: reply.author, handle: '' },
            text: reply.text, at: publishedAt }))
        : []),
      ...(post.campaign === undefined ? {} : { campaign: post.campaign }),
      ...(post.keywordListIds === undefined ? {} : { keywordListIds: post.keywordListIds }) }];
  }).sort((left, right) => right.publishedAt - left.publishedAt);
}

/**
 * The Queue: every post still owed to the person or the network. Published posts leave it; a cancelled post leaves
 * it; anything that needs the person leads, oldest first, then the rest by the day it goes out.
 */
export function accountKey(id: string, network: string, pluginId = SOCIAL_PLUGIN_ID) {
  return JSON.stringify([pluginId, network, id]);
}

const QUEUE_GROUP_RANK: Readonly<Record<SocialQueueGroupKey, number>> = {
  needsYou: 0,
  today: 1,
  tomorrow: 2,
  thisWeek: 3,
  nextWeek: 4,
  later: 5,
};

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
  const qualifiedAccounts = new Map(input.accounts.map(account => [accountKey(account.id, account.network, account.service?.pluginId), account]));
  const nowDay = startOfDay(input.now, input.timeZone);
  const queued: SocialQueuedPost[] = [];
  for (const post of input.posts) {
    const account = post.service ? qualifiedAccounts.get(accountKey(post.accountId, post.service.localId, post.service.pluginId)) : accounts.get(post.accountId);
    if (account === undefined) continue;
    if (
      post.outcome?.status === 'published' ||
      post.outcome?.status === 'cancelled' ||
      (post.outcome?.status === 'failed' && post.outcome.code === 'verified_unsent') ||
      (post.outcome?.status === 'partial' && post.outcome.cause.code === 'verified_unsent')
    ) continue;
    if (post.outcome === null && !post.automationEnabled) continue;
    const attention = attentionOf(post, account);
    queued.push({
      id: post.id,
      account,
      parts: post.parts,
      scheduledAt: post.scheduledAt,
      machineName: post.machineName,
      attention,
      ...(post.campaign === undefined ? {} : { campaign: post.campaign }),
      ...(post.keywordListIds === undefined ? {} : { keywordListIds: post.keywordListIds }),
      group:
        attention !== null
          ? 'needsYou'
          : dayGroupFromDays(Math.round((startOfDay(post.scheduledAt, input.timeZone) - nowDay) / DAY)),
    });
  }
  return queued.sort(
    (left, right) =>
      QUEUE_GROUP_RANK[left.group] - QUEUE_GROUP_RANK[right.group] ||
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
      count + post.replies.filter((reply) => reply.answered === false).length,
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
  const waiting = post.replies.some((reply) => reply.answered === false);
  const answered = post.replies.length > 0 && post.replies.every((reply) => reply.answered === true);
  return (
    matchesText(query, post.account, post.parts) &&
    holds(conditions, 'account', (id) => id === post.account.id) &&
    holds(conditions, 'replies', (state) =>
      state === 'unanswered' ? waiting : answered,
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
      (state) => reply.answered === (state === 'answered'),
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
  return {
    day: days === 0 ? 'today' : days === 1 ? 'tomorrow' : 'date',
    date: formatSocialDate(at, locale, timeZone),
    time: formatSocialTime(at, locale, timeZone),
  };
}

/** A thread of one part is a post; more parts make a thread whose length the card says. */
export function socialThreadLength(
  post: Readonly<{ parts: readonly SocialPartFacts[] }>,
): number {
  return post.parts.length;
}

// ---- the Calendar: the same queue and receipts on their dates (Month | Week), filtered by network ----

export type SocialCalendarView = 'month' | 'week';
export type SocialCalendarDay = Readonly<{
  /** The calendar date in the person's zone, `YYYY-MM-DD`. */
  date: string;
  /** Day of the month. */
  dayOfMonth: number;
  /** In the month or week being shown; a month grid's leading and trailing days are not. */
  inPeriod: boolean;
  today: boolean;
  past: boolean;
  weekend: boolean;
}>;
export type SocialCalendarRange = Readonly<{
  view: SocialCalendarView;
  /** The instant the range was laid out from; Previous and Next step it. */
  anchor: number;
  days: readonly SocialCalendarDay[];
}>;
export type SocialCalendarStatus = 'published' | 'scheduled' | 'needsYou' | 'failed';
export type SocialCalendarEntry = Readonly<{
  /** `queue:<id>` or `published:<recordId>`: one key per post on the grid. */
  key: string;
  kind: 'queued' | 'published';
  postId: string;
  at: number;
  account: SocialAccountFacts;
  text: string;
  status: SocialCalendarStatus;
  campaign?: string;
}>;

const pad = (value: number) => String(value).padStart(2, '0');
function dateKeyOfUtcDay(utcDay: number): string {
  const date = new Date(utcDay);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** The calendar date of an instant in the person's zone, `YYYY-MM-DD`. */
export function socialCalendarDate(at: number, timeZone: string): string {
  const { year, month, day } = zonedDate(at, timeZone);
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * The days a Month or Week view shows around `anchor`, Monday first. A month runs from the Monday on or before its
 * first day to the Sunday on or after its last, so every row is a whole week.
 */
export function socialCalendarRange(view: SocialCalendarView, anchor: number, timeZone: string, now = anchor): SocialCalendarRange {
  const { year, month, day } = zonedDate(anchor, timeZone);
  const today = socialCalendarDate(now, timeZone);
  const mondayIndex = (utcDay: number) => (new Date(utcDay).getUTCDay() + 6) % 7;
  let first: number;
  let last: number;
  if (view === 'month') {
    const start = Date.UTC(year, month - 1, 1);
    const end = Date.UTC(year, month, 0);
    first = start - mondayIndex(start) * DAY;
    last = end + (6 - mondayIndex(end)) * DAY;
  } else {
    const at = Date.UTC(year, month - 1, day);
    first = at - mondayIndex(at) * DAY;
    last = first + 6 * DAY;
  }
  const days: SocialCalendarDay[] = [];
  for (let utcDay = first; utcDay <= last; utcDay += DAY) {
    const date = new Date(utcDay);
    const key = dateKeyOfUtcDay(utcDay);
    days.push({
      date: key,
      dayOfMonth: date.getUTCDate(),
      inPeriod: view === 'week' || date.getUTCMonth() === month - 1,
      today: key === today,
      past: key < today,
      weekend: mondayIndex(utcDay) >= 5,
    });
  }
  return { view, anchor, days };
}

/** The anchor one month or one week before (`-1`) or after (`1`) the given one, at the same wall-clock day. */
export function shiftSocialCalendarAnchor(view: SocialCalendarView, anchor: number, step: number, timeZone: string): number {
  const { year, month, day } = zonedDate(anchor, timeZone);
  const offset = anchor - Date.UTC(year, month - 1, day);
  if (view === 'week') return anchor + step * 7 * DAY;
  // Clamp to the 1st so a 31st never skips a short month.
  return Date.UTC(year, month - 1 + step, 1) + offset;
}

function calendarStatus(post: SocialQueuedPost): SocialCalendarStatus {
  if (post.attention === null) return 'scheduled';
  return post.attention.kind === 'failed' || post.attention.kind === 'mediaMissing' ? 'failed' : 'needsYou';
}

/**
 * Each visible day's posts in time order: queued posts at their scheduled time with their queue state, published
 * posts at the time they went out. `networks` keeps only those networks; `null` keeps all. Days outside the range
 * are not projected, so a range read stays proportional to what the grid shows.
 */
export function projectSocialCalendar(input: Readonly<{
  queue: readonly SocialQueuedPost[];
  published: readonly SocialPublishedPost[];
  range: SocialCalendarRange;
  networks: readonly SocialNetwork[] | null;
  timeZone: string;
}>): ReadonlyMap<string, readonly SocialCalendarEntry[]> {
  const { timeZone } = input;
  const visible = new Set(input.range.days.map((day) => day.date));
  const wanted = input.networks === null ? null : new Set(input.networks);
  const days = new Map<string, SocialCalendarEntry[]>();
  const add = (entry: SocialCalendarEntry) => {
    if (wanted !== null && !wanted.has(entry.account.network)) return;
    const date = socialCalendarDate(entry.at, timeZone);
    if (!visible.has(date)) return;
    const list = days.get(date) ?? [];
    list.push(entry);
    days.set(date, list);
  };
  for (const post of input.queue) {
    add({ key: `queue:${post.id}`, kind: 'queued', postId: post.id, at: post.scheduledAt, account: post.account,
      text: post.parts[0]?.text ?? '', status: calendarStatus(post),
      ...(post.campaign === undefined ? {} : { campaign: post.campaign }) });
  }
  for (const post of input.published) {
    add({ key: `published:${post.recordId}`, kind: 'published', postId: post.recordId, at: post.publishedAt,
      account: post.account, text: post.parts[0]?.text ?? '', status: 'published',
      ...(post.campaign === undefined ? {} : { campaign: post.campaign }) });
  }
  for (const list of days.values()) list.sort((left, right) => left.at - right.at);
  return days;
}

/** The networks that have a connected account, in the order the person connected them, for the Calendar's chips. */
export function socialNetworksOf(accounts: readonly SocialAccountFacts[]): readonly SocialNetwork[] {
  return [...new Set(accounts.map((account) => account.network))];
}

// ---- Campaigns: one tag over scheduled and published posts ----

export type SocialCampaign = Readonly<{
  tag: string;
  /** Running while anything is still queued for it or it went out within the last week; ended otherwise. */
  state: 'running' | 'ended';
  first: number;
  last: number;
  scheduled: readonly SocialQueuedPost[];
  published: readonly SocialPublishedPost[];
  /** The Account Keyword Lists attached on any of its posts, first attachment first. */
  keywordListIds: readonly string[];
}>;

export function projectSocialCampaigns(input: Readonly<{
  queue: readonly SocialQueuedPost[];
  published: readonly SocialPublishedPost[];
  now: number;
}>): readonly SocialCampaign[] {
  const byTag = new Map<string, {
    scheduled: SocialQueuedPost[];
    published: SocialPublishedPost[];
    lists: Set<string>;
    first: number;
    last: number;
  }>();
  const entry = (tag: string) => {
    let found = byTag.get(tag);
    if (!found) {
      found = { scheduled: [], published: [], lists: new Set(), first: Infinity, last: -Infinity };
      byTag.set(tag, found);
    }
    return found;
  };
  const attach = (lists: Set<string>, ids: readonly string[] | undefined) => {
    for (const id of ids ?? []) lists.add(id);
  };
  for (const post of input.queue) {
    if (post.campaign === undefined) continue;
    const found = entry(post.campaign);
    found.scheduled.push(post);
    if (post.scheduledAt < found.first) found.first = post.scheduledAt;
    if (post.scheduledAt > found.last) found.last = post.scheduledAt;
    attach(found.lists, post.keywordListIds);
  }
  for (const post of input.published) {
    if (post.campaign === undefined) continue;
    const found = entry(post.campaign);
    found.published.push(post);
    if (post.publishedAt < found.first) found.first = post.publishedAt;
    if (post.publishedAt > found.last) found.last = post.publishedAt;
    attach(found.lists, post.keywordListIds);
  }
  const campaigns = [...byTag].map(([tag, found]): SocialCampaign => ({
    tag,
    state: found.scheduled.length > 0 || found.last >= input.now - 7 * DAY ? 'running' : 'ended',
    first: found.first,
    last: found.last,
    scheduled: [...found.scheduled].sort((left, right) => left.scheduledAt - right.scheduledAt),
    published: [...found.published].sort((left, right) => right.publishedAt - left.publishedAt),
    keywordListIds: [...found.lists],
  }));
  return campaigns.sort((left, right) =>
    (left.state === right.state ? 0 : left.state === 'running' ? -1 : 1) || right.last - left.last);
}

// ---- the Composer: one draft, each selected account's own count in its network's unit ----

export type SocialDraftTarget = Readonly<{
  account: SocialAccountFacts;
  requirement: ReturnType<typeof missingPostRequirement>;
  /** The draft's length in the network's own unit; `null` when the account's limits are not known yet. */
  count: number | null;
  max: number | null;
  /** `near` within 10% of the limit, `over` past it (the publisher refuses `too_long`). */
  state: 'ok' | 'near' | 'over' | 'unknown';
  /** The network fetches media from a public link, and an attachment has none (the publisher refuses `media_delivery_unavailable`). */
  needsPublicMediaLink: boolean;
}>;

/** A share of the limit past which a counter turns amber; the shared thread preview uses the same share. */
const NEAR_LIMIT = 0.9;

/**
 * Networks whose publisher hands the Graph API an `https:` media URL instead of uploading bytes (`providers/meta.ts`
 * `mediaUrl`). An attachment without `mediaDeliveryUrl` cannot go to these from a page.
 */
const MEDIA_BY_PUBLIC_LINK: ReadonlySet<string> = new Set(['instagram', 'threads', 'facebook-pages']);

/** A network's own copy for the draft's one part, as `post-publish`'s `overridesByNetwork` carries it. */
export type SocialNetworkOverride = Readonly<{ text?: string; article?: Article }>;

export function socialDraftTargets(input: Readonly<{
  text: string;
  accounts: readonly SocialAccountFacts[];
  selected: readonly string[];
  media?: readonly StoredAttachment[];
  /** Per network (service local id), the copy that replaces the shared text or adds an article. */
  overrides?: Readonly<Record<string, SocialNetworkOverride>>;
  /**
   * Home publishes this post at its scheduled time, and Growth's scheduled media delivery gives each Artifact image the
   * public link these networks fetch. Posting now has no such link.
   */
  homeDelivery?: boolean;
}>): readonly SocialDraftTarget[] {
  const chosen = new Set(input.selected);
  const media = input.media ?? [];
  const unlinked = media.some((attachment) => attachment.mediaDeliveryUrl === undefined
    && !(input.homeDelivery && attachment.artifactId && attachment.artifactRevision));
  return input.accounts.filter((account) => chosen.has(account.id)).map((account) => {
    const override = input.overrides && Object.hasOwn(input.overrides, account.network) ? input.overrides[account.network] : undefined;
    const text = override?.text ?? input.text;
    const native = !account.service || account.service.pluginId === SOCIAL_PLUGIN_ID;
    const requirement = native ? missingPostRequirement(account.network, { media, ...(override?.article ? { article: override.article } : {}) }) : null;
    const needsPublicMediaLink = native && unlinked && MEDIA_BY_PUBLIC_LINK.has(account.network);
    const constraints = account.constraints;
    if (constraints === undefined) return { account, requirement, count: null, max: null, state: 'unknown' as const, needsPublicMediaLink };
    const count = measureApprovalPostLength(text, constraints.lengthUnit);
    const max = constraints.maxLength;
    return { account, requirement, count, max, needsPublicMediaLink,
      state: count > max ? 'over' as const : count > max * NEAR_LIMIT ? 'near' as const : 'ok' as const };
  });
}

// ---- site visits: Happier Analytics' count for a post's tagged link, read through `published-metrics` ----

/** `published-metrics`' `siteVisits`: a measured count becomes the post's site clicks; anything else keeps `fallback`. */
export function socialSiteFromVisits(visits: unknown, fallback: SocialSiteAttribution, asOf: number): SocialSiteAttribution {
  if (!visits || typeof visits !== 'object' || !('status' in visits) || visits.status !== 'available') return fallback;
  return 'count' in visits && typeof visits.count === 'number' ? { status: 'measured', siteClicks: visits.count, asOf } : fallback;
}

export type SocialTelemetrySource = Readonly<{ serverId: string; environmentId: string }>;

/**
 * The Analytics environment of the site a post links to: an SEO site whose address is the host of a link in the post.
 * A site without an Analytics environment, or a post with no such link, has no source.
 */
export function socialTelemetrySource(
  parts: readonly Readonly<{ text: string }>[],
  sites: readonly Readonly<{ baseUrl: string; serverId: string; environmentId?: string | null }>[],
): SocialTelemetrySource | undefined {
  const hosts = new Set(parts.flatMap((part) => [...part.text.matchAll(/https?:\/\/[^\s)>\]]+/gu)].flatMap(([link]) => {
    try { return [new URL(link).host]; } catch { return []; }
  })));
  for (const site of sites) {
    let host: string;
    try { host = new URL(site.baseUrl).host; } catch { continue; }
    if (site.environmentId && hosts.has(host)) return { serverId: site.serverId, environmentId: site.environmentId };
  }
  return undefined;
}

// ---- the provider catalog: every network Social can post to, from `providers-list` ----

/** One `providers-list` descriptor: native providers carry their guide and requirements, contributed ones may not. */
export type SocialProviderFacts = Readonly<{
  id: string;
  displayName: string;
  service: Readonly<{ pluginId: string; localId: string }>;
  cloudEligible: boolean;
  supportsThreads: boolean;
  supportsVideo: boolean;
  supportsReplies: boolean;
  supportsMetrics: boolean;
  maxLength: number;
  lengthUnit: 'chars' | 'graphemes' | 'weighted';
  auth?: 'oauth' | 'token' | 'app-password';
  connectGuide?: string;
  requiresMedia?: boolean;
  requiresArticleTitle?: boolean;
}>;

export type SocialProviderRow = Readonly<{
  provider: SocialProviderFacts;
  accounts: readonly SocialAccountFacts[];
  reconnectRequired: boolean;
}>;

export function projectSocialProviders(input: Readonly<{
  providers: readonly SocialProviderFacts[];
  accounts: readonly SocialAccountFacts[];
}>): readonly SocialProviderRow[] {
  return input.providers.map((provider) => {
    const accounts = input.accounts.filter((account) =>
      account.network === provider.service.localId && (account.service?.pluginId ?? SOCIAL_PLUGIN_ID) === provider.service.pluginId);
    return { provider, accounts, reconnectRequired: accounts.some((account) => account.reconnectRequired) };
  });
}
