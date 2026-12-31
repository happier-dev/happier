import { createElement, type ReactElement } from 'react';
import { HAPPIER_SOCIAL_NETWORK_NAMES, SocialNetworkMark, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { HappierSocialNetwork } from '@happier-dev/plugin-ui/components';
import {
  describeSocialWhen,
  formatSocialDate,
  formatSocialTime,
  type SocialAccountFacts,
  type SocialNetwork,
  type SocialPostAttention,
  type SocialQueueGroupKey,
} from '../model.js';

export type SocialTranslate = ReturnType<typeof usePluginTranslation>;
export type SocialClock = Readonly<{
  now: number;
  locale: string;
  timeZone: string;
}>;

/** Each service id's anatomy in the shared social preview; a contributed network without one reads as X does. */
const PREVIEW_NETWORKS: Readonly<Partial<Record<SocialNetwork, HappierSocialNetwork>>> = {
  x: 'x',
  linkedin: 'linkedin',
  bluesky: 'bluesky',
  instagram: 'instagram',
  'facebook-pages': 'facebook',
  threads: 'threads',
  mastodon: 'mastodon',
  devto: 'devto',
};

/** Native names come from the shared brand owner; contributed names come from the provider catalog. */
export function networkName(network: SocialNetwork, label?: string): string {
  if (label !== undefined) return label;
  const mark = PREVIEW_NETWORKS[network];
  return mark === undefined ? network : HAPPIER_SOCIAL_NETWORK_NAMES[mark];
}

export function networkLabelForAccounts(network: SocialNetwork, accounts: readonly SocialAccountFacts[]): string | undefined {
  return accounts.find(account => account.network === network && account.networkLabel !== undefined)?.networkLabel;
}

export { readableLinks } from '../../utm.js';

export function previewNetwork(network: SocialNetwork): HappierSocialNetwork | undefined {
  return PREVIEW_NETWORKS[network];
}

/** The network's brand mark, the same width in every row so titles start on one edge; a contributed network without one is named. */
export function renderNetworkMark(network: SocialNetwork, label?: string): ReactElement {
  const mark = label === undefined ? PREVIEW_NETWORKS[network] : undefined;
  return mark === undefined
    ? createElement(Text, { value: networkName(network, label), variant: 'meta', tone: 'secondary', testID: `social.network.${network}` })
    : createElement(SocialNetworkMark, { network: mark, testID: `social.network.${network}` });
}

/** The account as a person names it: LinkedIn by the person, X and Bluesky by handle. */
export function accountTitle(account: SocialAccountFacts): string {
  return account.network === 'linkedin' ? account.displayName : account.handle;
}

/** "Tomorrow, 9:00" or "Mon, Nov 30, 9:00". */
export function whenWords(
  t: SocialTranslate,
  at: number,
  clock: SocialClock,
): string {
  const when = describeSocialWhen(at, clock.now, clock.locale, clock.timeZone);
  if (when.day === 'today')
    return t('plugins.social.when.today', 'Today, {time}', { time: when.time });
  if (when.day === 'tomorrow')
    return t('plugins.social.when.tomorrow', 'Tomorrow, {time}', {
      time: when.time,
    });
  return t('plugins.social.when.date', '{date}, {time}', {
    date: when.date,
    time: when.time,
  });
}

export function timeWords(at: number, clock: SocialClock): string {
  return formatSocialTime(at, clock.locale, clock.timeZone);
}

/** What a day group's posts share, beside its title: their one day, or the first and last of them. */
export function groupDays(times: readonly number[], clock: SocialClock): string | undefined {
  if (times.length === 0) return undefined;
  const first = formatSocialDate(Math.min(...times), clock.locale, clock.timeZone);
  const last = formatSocialDate(Math.max(...times), clock.locale, clock.timeZone);
  return first === last ? first : `${first} \u2013 ${last}`;
}

export function groupTitle(
  t: SocialTranslate,
  group: SocialQueueGroupKey,
): string {
  switch (group) {
    case 'needsYou':
      return t('plugins.social.queue.group.needsYou', 'Needs you');
    case 'today':
      return t('plugins.social.queue.group.today', 'Today');
    case 'tomorrow':
      return t('plugins.social.queue.group.tomorrow', 'Tomorrow');
    case 'thisWeek':
      return t('plugins.social.queue.group.thisWeek', 'This week');
    case 'nextWeek':
      return t('plugins.social.queue.group.nextWeek', 'Next week');
    case 'later':
      return t('plugins.social.queue.group.later', 'Later');
  }
}

/** The state word and the one reason line that says why, in the person's words; never a refusal code. */
/** The network itself refused this post. */
export function rejectedWords(t: SocialTranslate, account: Pick<SocialAccountFacts, 'network' | 'networkLabel'>): string {
  return t('plugins.social.compose.failed.rejected', '{network} did not accept this post.', {
    network: networkName(account.network, account.networkLabel),
  });
}

export function attentionWords(
  t: SocialTranslate,
  attention: SocialPostAttention,
  scheduledAt: number,
  clock: SocialClock,
  account: SocialAccountFacts,
  partCount: number,
): Readonly<{ word: string; reason: string; tone: 'warning' | 'danger' }> {
  switch (attention.kind) {
    case 'missed':
      return {
        tone: 'warning',
        word: t('plugins.social.state.missed', 'Missed'),
        reason: attention.machineName === ''
          ? t('plugins.social.state.missed.reason.unnamed', 'The computer was offline at {time}', { time: timeWords(scheduledAt, clock) })
          : t('plugins.social.state.missed.reason', '{machine} was offline at {time}',
            { machine: attention.machineName, time: timeWords(scheduledAt, clock) }),
      };
    case 'mediaMissing':
      return {
        tone: 'danger',
        word: t('plugins.social.state.mediaMissing', 'Video missing'),
        reason:
          attention.directory === ''
            ? t(
                'plugins.social.state.mediaMissing.reason.bare',
                '{file} was moved or deleted',
                { file: attention.fileName },
              )
            : t(
                'plugins.social.state.mediaMissing.reason',
                '{file} moved from {directory}',
                { file: attention.fileName, directory: attention.directory },
              ),
      };
    case 'notConfirmed':
      return {
        tone: 'warning',
        word: t('plugins.social.state.notConfirmed', 'Not confirmed'),
        reason: attention.code === 'reconnect_required' ? t(
          'plugins.social.state.notConfirmed.reconnect',
          'Sign in again to check whether this post went out.',
        ) : attention.code ? t(
          'plugins.social.state.notConfirmed.claim',
          'A send was started. Check the network for this post.',
        ) : t(
          'plugins.social.state.notConfirmed.reason',
          '{network} didn\u2019t answer in time',
          { network: networkName(account.network, account.networkLabel) },
        ),
      };
    case 'partial':
      return {
        tone: 'warning',
        word: t('plugins.social.state.partial', 'Partly posted'),
        reason: t(
          'plugins.social.state.partial.reason',
          '{posted} of {total} went out',
          { posted: attention.published.length, total: partCount },
        ),
      };
    case 'failed':
      return {
        tone: 'danger',
        word: t('plugins.social.state.failed', 'Didn\u2019t go out'),
        reason: t(
          'plugins.social.state.failed.reason',
          'Open it to see what to do next',
        ),
      };
  }
}

const MAX_COMPACT_NUMBER_CACHE = 32;
let cachedNumberFormatCtor: typeof Intl.NumberFormat | undefined;
const compactNumberFormatters = new Map<string, Intl.NumberFormat>();
const localizedNumberFormatters = new Map<string, Intl.NumberFormat>();

function resolveNumberFormatCtor(): typeof Intl.NumberFormat | undefined {
  const ctor = typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function'
    ? Intl.NumberFormat
    : undefined;
  if (ctor !== cachedNumberFormatCtor) {
    compactNumberFormatters.clear();
    localizedNumberFormatters.clear();
    cachedNumberFormatCtor = ctor;
  }
  return ctor;
}

export function compactNumber(value: number, locale: string): string {
  const ctor = resolveNumberFormatCtor();
  if (ctor === undefined) return String(value);
  let formatter = compactNumberFormatters.get(locale);
  if (!formatter) {
    if (compactNumberFormatters.size >= MAX_COMPACT_NUMBER_CACHE) {
      const oldest = compactNumberFormatters.keys().next().value;
      if (oldest !== undefined) compactNumberFormatters.delete(oldest);
    }
    formatter = new ctor(locale, {
      notation: 'compact',
      maximumFractionDigits: 1,
    });
    compactNumberFormatters.set(locale, formatter);
  }
  return formatter.format(value);
}

export function formatLocalizedNumber(value: number, locale?: string): string {
  const ctor = resolveNumberFormatCtor();
  if (ctor === undefined) return String(value);
  const key = locale ?? '';
  let formatter = localizedNumberFormatters.get(key);
  if (formatter === undefined) {
    formatter = new ctor(locale);
    localizedNumberFormatters.set(key, formatter);
  }
  return formatter.format(value);
}
