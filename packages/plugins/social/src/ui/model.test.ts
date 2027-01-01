import { describe, expect, it, onTestFinished } from 'vitest';
import {
  ACCOUNTS,
  NOW,
  PARTIAL,
  PUBLISHED,
  SCHEDULED,
  ZONE,
} from './fixtures.testSupport.js';
import {
  applySocialConditionEdit,
  canRescheduleSocialPost,
  countUnansweredReplies,
  describeSocialWhen,
  projectSocialCalendar,
  projectSocialCampaigns,
  projectSocialColumnRows,
  projectSocialPublished,
  projectSocialQueue,
  shiftSocialCalendarAnchor,
  socialCalendarDate,
  socialCalendarRange,
  socialConditionRowId,
  socialDraftTargets,
  socialPublishedMatches,
  socialQueueMatches,
  socialReplyMatches,
  socialSiteFromVisits,
  projectSocialProviders,
  type SocialCondition,
} from './model.js';

const queue = projectSocialQueue({
  posts: SCHEDULED,
  accounts: ACCOUNTS,
  now: NOW,
  timeZone: ZONE,
});

describe('the Social queue', () => {
  it.each([
    ['broker_credential_replaced', true],
    ['broker_credential_withdrawn', true],
    ['provider_refused', false],
  ] as const)('offers a new schedule for eligible profile failures (%s)', (code, eligible) => {
    const [post] = projectSocialQueue({
      accounts: ACCOUNTS, now: NOW, timeZone: ZONE,
      posts: [{
        ...SCHEDULED[1]!, occurrence: undefined, automationEnabled: false,
        outcome: { status: 'failed', code },
      }],
    });
    expect(canRescheduleSocialPost(post!)).toBe(eligible);
  });

  it('uses the exact missing file from a persisted outcome while Automation state catches up', () => {
    const [post] = projectSocialQueue({
      accounts: ACCOUNTS, now: NOW, timeZone: ZONE,
      posts: [{
        ...SCHEDULED[1]!, occurrence: undefined, automationEnabled: false,
        outcome: { status: 'failed', code: 'media_file_missing', mediaPath: 'captures/second.mp4' },
      }],
    });
    expect(post).toMatchObject({
      group: 'needsYou',
      attention: { kind: 'mediaMissing', fileName: 'second.mp4', directory: 'captures' },
    });
  });

  it('projects both kinds of settled post receipts in publication order', () => {
    const account = ACCOUNTS[0]!;
    const publication = {
      account: { accountId: account.id, service: { localId: account.network } },
      parts: [{ text: 'Sent' }], scheduledAt: NOW,
      outcome: { status: 'published', posts: [{ id: 'public', url: 'https://x.com/alice/status/public' }] },
    } as const;
    expect(projectSocialPublished({
      accounts: ACCOUNTS,
      posts: [
        { ...publication, outcome: { ...publication.outcome, publishedAt: NOW } },
        { ...publication, outcome: { ...publication.outcome, publishedAt: NOW + 100 } },
        { ...publication, outcome: null },
      ],
    })).toMatchObject([
      { id: 'public', account, publishedAt: NOW + 100, url: 'https://x.com/alice/status/public' },
      { id: 'public', account, publishedAt: NOW, url: 'https://x.com/alice/status/public' },
    ]);
  });

  it('keeps a claimed send in Queue without treating it as a published receipt', () => {
    const account = ACCOUNTS[0]!;
    const claimed = {
      ...SCHEDULED[0]!, accountId: account.id, occurrence: undefined, automationEnabled: false,
      outcome: { status: 'outcome_unknown', code: 'publish_in_progress' },
    } as const;
    expect(projectSocialPublished({
      accounts: [account],
      posts: [{ ...claimed, account: { accountId: account.id, service: { localId: account.network } } }],
    })).toEqual([]);
    expect(projectSocialQueue({ posts: [claimed], accounts: [account], now: NOW, timeZone: ZONE })).toMatchObject([
      { group: 'needsYou', attention: { kind: 'notConfirmed', code: 'publish_in_progress' } },
    ]);
  });

  it('removes a reconciled verified_unsent failure from Queue while preserving any published prefix', () => {
    const account = ACCOUNTS[0]!;
    const settledFailure = {
      ...SCHEDULED[0]!, id: 'reconciled-failed', accountId: account.id, occurrence: undefined, automationEnabled: false,
      outcome: { status: 'failed', code: 'verified_unsent' },
    } as const;
    const settledPartial = {
      ...PARTIAL, id: 'reconciled-partial', accountId: account.id, occurrence: undefined, automationEnabled: false,
      outcome: { status: 'partial', posts: [{ id: 'a', url: 'https://x.com/lumendev/status/101' }], failedIndex: 1, cause: { code: 'verified_unsent' } },
    } as const;
    expect(projectSocialQueue({ posts: [settledFailure, settledPartial], accounts: [account], now: NOW, timeZone: ZONE })).toEqual([]);
    expect(projectSocialPublished({
      accounts: [account],
      posts: [{ ...settledPartial, account: { accountId: account.id, service: { localId: account.network } } }],
    })).toMatchObject([{ id: 'a', url: 'https://x.com/lumendev/status/101' }]);
  });
  it('leads with what needs you, then the days posts go out; published and cancelled posts leave it', () => {
    expect(queue.map((post) => [post.id, post.group])).toEqual([
      ['unconfirmed-monorepos', 'needsYou'],
      ['missed-dark-mode', 'needsYou'],
      ['video-indexer', 'needsYou'],
      ['launch-thread', 'tomorrow'],
      ['webhook-retries', 'nextWeek'],
    ]);
  });

  it('counts weeks as the calendar does, Monday to Sunday', () => {
    const at = (day: number) => Date.UTC(2026, 11, day, 9, 0);
    const posts = [6, 7, 8, 13, 14].map((day) => ({ ...SCHEDULED[0]!, id: `dec-${day}`, scheduledAt: at(day),
      outcome: null, occurrence: undefined, automationEnabled: true }));
    expect(projectSocialQueue({ posts, accounts: ACCOUNTS, now: NOW, timeZone: ZONE }).map((post) => [post.id, post.group]))
      .toEqual([['dec-6', 'thisWeek'], ['dec-7', 'nextWeek'], ['dec-8', 'nextWeek'], ['dec-13', 'nextWeek'], ['dec-14', 'later']]);
  });

  it('names each recovery from its owner\u2019s typed fact, never re-deciding it', () => {
    const byId = new Map(queue.map((post) => [post.id, post.attention]));
    expect(byId.get('missed-dark-mode')).toEqual({
      kind: 'missed',
      machineName: 'dev-box-2',
    });
    expect(byId.get('video-indexer')).toEqual({
      kind: 'mediaMissing',
      fileName: 'indexer-bench.mp4',
      directory: '~/Design',
    });
    expect(byId.get('unconfirmed-monorepos')).toEqual({
      kind: 'notConfirmed',
      profileUrl: 'https://www.linkedin.com/in/adalin',
    });
    expect(byId.get('launch-thread')).toBeNull();
  });

  it('keeps the part of a thread that went out, so the person posts the rest (AI-8)', () => {
    const [partial] = projectSocialQueue({
      posts: [PARTIAL],
      accounts: ACCOUNTS,
      now: NOW,
      timeZone: ZONE,
    });
    expect(partial?.attention).toEqual({
      kind: 'partial',
      failedIndex: 2,
      published: [
        { id: 'a', url: 'https://x.com/lumendev/status/101' },
        { id: 'b', url: 'https://x.com/lumendev/status/102' },
      ],
    });
  });

  it('gives the Growth column Posts with its count, then each account, LinkedIn by name', () => {
    expect(projectSocialColumnRows({ queue, accounts: ACCOUNTS })).toEqual({
      posts: { needsYou: 3 },
      accounts: [
        {
          id: 'x-lumendev',
          network: 'x',
          title: '@lumendev',
          reconnectRequired: false,
        },
        {
          id: 'bsky-lumen',
          network: 'bluesky',
          title: '@lumen.dev',
          reconnectRequired: false,
        },
        {
          id: 'li-adalin',
          network: 'linkedin',
          title: 'Ada Lin',
          reconnectRequired: true,
        },
      ],
    });
  });
});

describe('the one filter pattern', () => {
  const account: SocialCondition = {
    fieldId: 'account',
    operator: 'is',
    values: [PUBLISHED[0]!.account.id],
  };

  it('adds, changes and removes conditions by their field and operator', () => {
    const added = applySocialConditionEdit([], {
      type: 'add',
      condition: account,
    });
    expect(added).toEqual([account]);
    const rowId = socialConditionRowId(account);
    expect(
      applySocialConditionEdit(added, {
        type: 'change',
        rowId,
        condition: { ...account, values: [PUBLISHED[1]!.account.id] },
      }),
    ).toEqual([{ ...account, values: [PUBLISHED[1]!.account.id] }]);
    expect(applySocialConditionEdit(added, { type: 'remove', rowId })).toEqual(
      [],
    );
  });

  it('narrows posts and replies by what the person filtered and searched', () => {
    expect(
      PUBLISHED.filter((post) =>
        socialPublishedMatches(post, '', [account]),
      ).map((post) => post.id),
    ).toEqual(['pricing-thread']);
    const thread = PUBLISHED[0]!;
    expect(
      thread.replies
        .filter((reply) => socialReplyMatches(reply, thread, thread.replies[0]!.author.handle, [account]))
        .map((reply) => reply.id),
    ).toEqual(['r1']);
    expect(
      queue
        .filter((post) => socialQueueMatches(post, '40,000', []))
        .map((post) => post.id),
    ).toEqual(['unconfirmed-monorepos']);
    expect(
      queue
        .filter((post) =>
          socialQueueMatches(post, '', [
            { fieldId: 'state', operator: 'is', values: ['scheduled'] },
          ]),
        )
        .map((post) => post.id),
    ).toEqual(['launch-thread', 'webhook-retries']);
    expect(countUnansweredReplies(PUBLISHED)).toBe(2);
  });
});

describe('when a post goes out', () => {
  it('says the near day in words and other days exactly, in the person\u2019s zone', () => {
    expect(
      describeSocialWhen(Date.UTC(2026, 11, 3, 8), NOW, 'en-US', ZONE),
    ).toEqual({ day: 'tomorrow', date: 'Thu, Dec 3', time: '9:00 AM' });
    expect(
      describeSocialWhen(Date.UTC(2026, 10, 30, 8), NOW, 'en-US', ZONE),
    ).toMatchObject({ day: 'date', date: 'Mon, Nov 30' });
  });
});

describe('the Social calendar', () => {
  it('lays a month out Monday first and files each post under the day it goes out in the person zone', () => {
    const range = socialCalendarRange('month', NOW, ZONE);
    expect(range.days[0]).toMatchObject({ date: '2026-11-30', inPeriod: false });
    expect(range.days.at(-1)).toMatchObject({ date: '2027-01-03', inPeriod: false });
    expect(range.days.length % 7).toBe(0);
    expect(range.days.find((day) => day.today)?.date).toBe('2026-12-02');
    const days = projectSocialCalendar({ queue, published: PUBLISHED, range, networks: null, timeZone: ZONE });
    expect(days.get('2026-12-03')?.map((entry) => [entry.postId, entry.status])).toEqual([
      ['launch-thread', 'scheduled'],
    ]);
    expect(days.get('2026-11-30')?.map((entry) => entry.status)).toEqual(['needsYou']);
    // Published posts outside the visible month stay out of it.
    expect([...days.values()].flat().some((entry) => entry.kind === 'published')).toBe(false);
  });

  it('lays a week out Monday to Sunday and filters by network without dropping a day', () => {
    const range = socialCalendarRange('week', NOW, ZONE);
    expect(range.days.map((day) => day.date)).toEqual([
      '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06',
    ]);
    const bluesky = projectSocialCalendar({ queue, published: PUBLISHED, range, networks: ['bluesky'], timeZone: ZONE });
    expect([...bluesky.values()].flat().map((entry) => entry.postId)).toEqual(['video-indexer']);
    expect(range.days.every((day) => day.inPeriod)).toBe(true);
  });

  it('shows a partly published post only once, at the time it went out', () => {
    const post = { ...queue[0]!, scheduledAt: NOW };
    const published = { ...PUBLISHED[0]!, recordId: post.id, account: post.account, publishedAt: NOW };
    const range = socialCalendarRange('week', NOW, ZONE);
    const days = projectSocialCalendar({ queue: [post], published: [published], range, networks: null, timeZone: ZONE });
    expect([...days.values()].flat().map(({ postId, kind }) => [postId, kind])).toEqual([[post.id, 'published']]);
  });

  it.each([
    ['week', '2026-10-18T22:30:00Z', '2026-10-26', 'Europe/Amsterdam'],
    ['month', '2026-10-19T22:30:00Z', '2026-11-01', 'Europe/Amsterdam'],
    ['week', '2026-10-18T10:30:00Z', '2026-10-26', 'Pacific/Kiritimati'],
  ] as const)('advances the %s from %s in the selected zone', (view, from, date, timeZone) => {
    const next = shiftSocialCalendarAnchor(view, Date.parse(from), 1, timeZone);
    expect(socialCalendarDate(next, timeZone)).toBe(date);
    expect(socialCalendarRange(view, next, timeZone).days.find(day => day.inPeriod)?.date).toBe(date);
  });

  it('steps a month or a week from the anchor and keeps today reachable', () => {
    expect(socialCalendarRange('month', shiftSocialCalendarAnchor('month', NOW, 1, ZONE), ZONE).days
      .find((day) => day.inPeriod)?.date).toBe('2027-01-01');
    expect(socialCalendarRange('week', shiftSocialCalendarAnchor('week', NOW, -1, ZONE), ZONE).days[0]?.date)
      .toBe('2026-11-23');
  });
});

describe('Social campaigns', () => {
  it('gathers the posts that carry one tag, running before ended, with the lists attached to it', () => {
    const published = projectSocialPublished({
      accounts: ACCOUNTS,
      posts: [{
        id: 'pricing-record', account: { accountId: ACCOUNTS[0]!.id, service: { localId: 'x' } },
        parts: [{ text: 'Pricing' }], scheduledAt: NOW - 20 * 86_400_000, campaign: 'pricing-1-41',
        outcome: { status: 'published', posts: [{ id: 'p', url: 'https://x.com/lumendev/status/p' }], publishedAt: NOW - 20 * 86_400_000 },
      }],
    });
    const campaigns = projectSocialCampaigns({ queue, published, now: NOW });
    expect(campaigns.map((campaign) => [campaign.tag, campaign.state, campaign.scheduled.length, campaign.published.length]))
      .toEqual([['launch-1-43', 'running', 2, 0], ['pricing-1-41', 'ended', 0, 1]]);
    expect(campaigns[0]?.keywordListIds).toEqual(['launch-audience']);
  });
});

describe('a published post and its site numbers', () => {
  it('keeps the stored record, campaign and an unmeasured site count apart from provider numbers', () => {
    const posts = [{
      id: 'record-1', account: { accountId: ACCOUNTS[0]!.id, service: { localId: 'x' } },
      parts: [{ text: 'Sent' }], scheduledAt: NOW, campaign: 'launch-1-43',
      outcome: { status: 'published', posts: [{ id: 'remote', url: 'https://x.com/a/status/remote' }], publishedAt: NOW },
    }] as const;
    const [missing] = projectSocialPublished({ accounts: ACCOUNTS, posts, analytics: 'unavailable' });
    expect(missing).toMatchObject({ id: 'remote', recordId: 'record-1', campaign: 'launch-1-43', metrics: null,
      site: { status: 'notMeasured', reason: 'analyticsMissing' } });
    const [connected] = projectSocialPublished({ accounts: ACCOUNTS, posts, analytics: 'available' });
    expect(connected?.site).toEqual({ status: 'notMeasured', reason: 'noAttribution' });
  });
});

describe('a draft adapted per network', () => {
  it('counts the draft in each network unit and says which networks are near or past their limit', () => {
    const targets = socialDraftTargets({ text: 'x'.repeat(290), accounts: ACCOUNTS, selected: ACCOUNTS.map((account) => account.id) });
    expect(targets.map((target) => [target.account.network, target.count, target.max, target.state])).toEqual([
      ['x', 290, 280, 'over'], ['bluesky', 290, 300, 'near'], ['linkedin', null, null, 'unknown'],
    ]);
    expect(socialDraftTargets({ text: 'Hello', accounts: ACCOUNTS, selected: [ACCOUNTS[0]!.id] })
      .map((target) => target.state)).toEqual(['ok']);
  });

  it.each(['with static URL.parse', 'without static URL.parse'])(
    'clears Instagram’s image requirement once an image is attached, and names the Meta networks that need a public link for it (%s)', (runtime) => {
    if (runtime === 'without static URL.parse') {
      // macOS 13 WKWebView has the URL constructor but predates static URL.parse.
      const descriptor = Object.getOwnPropertyDescriptor(URL, 'parse');
      onTestFinished(() => {
        if (descriptor) Object.defineProperty(URL, 'parse', descriptor);
        else Reflect.deleteProperty(URL, 'parse');
      });
      Object.defineProperty(URL, 'parse', { configurable: true, writable: true, value: undefined });
    }
    const meta = (network: string) => ({
      id: network, network, handle: '@lumen.studio', displayName: 'Lumen', profileUrl: 'https://example.com/lumen', reconnectRequired: false,
    });
    const accounts = [ACCOUNTS[0]!, ACCOUNTS[1]!, meta('instagram'), meta('threads'), meta('facebook-pages')];
    const selected = accounts.map((account) => account.id);
    const facts = (media?: Parameters<typeof socialDraftTargets>[0]['media']) =>
      socialDraftTargets({ text: 'Lumen 1.43', accounts, selected, ...(media ? { media } : {}) })
        .map((target) => [target.account.network, target.requirement, target.needsPublicMediaLink]);
    expect(facts()).toEqual([
      ['x', null, false], ['bluesky', null, false], ['instagram', 'media_required', false], ['threads', null, false], ['facebook-pages', null, false],
    ]);
    const image = {
      artifactId: 'artifact-card', artifactRevision: { bodyVersion: 3 }, sha256: 'a'.repeat(64), path: 'launch-card.png', altText: 'Launch card',
    };
    expect(facts([image])).toEqual([
      ['x', null, false], ['bluesky', null, false], ['instagram', null, true], ['threads', null, true], ['facebook-pages', null, true],
    ]);
    expect(facts([{ ...image, mediaDeliveryUrl: 'https://cdn.example.com/launch-card.png' }]).map(([, , link]) => link))
      .toEqual([false, false, false, false, false]);
    for (const mediaDeliveryUrl of ['', 'not-a-url', 'http://cdn.example.com/card.png',
      'https://person:secret@cdn.example.com/card.png', 'https://cdn.example.com/card.png#preview']) {
      expect(facts([{ ...image, mediaDeliveryUrl }]).map(([, , link]) => link))
        .toEqual([false, false, true, true, true]);
    }
    expect(facts([{ ...image, mediaDeliveryUrl: 'https://cdn.example.com/card.png?signature=valid' }]).map(([, , link]) => link))
      .toEqual([false, false, false, false, false]);
  });

  it('needs no public link when Home publishes a scheduled post and serves its Artifact images, but still does for a project file', () => {
    const instagram = { id: 'ig', network: 'instagram', handle: '@lumen.studio', displayName: 'Lumen', profileUrl: 'https://example.com/lumen', reconnectRequired: false };
    const image = { artifactId: 'artifact-card', artifactRevision: { bodyVersion: 3 }, sha256: 'a'.repeat(64), path: 'launch-card.png' };
    const linked = (media: NonNullable<Parameters<typeof socialDraftTargets>[0]['media']>, homeDelivery: boolean) =>
      socialDraftTargets({ text: 'Lumen 1.43', accounts: [instagram], selected: ['ig'], media, homeDelivery })[0]!.needsPublicMediaLink;
    expect(linked([image], true)).toBe(false);
    expect(linked([image], false)).toBe(true);
    expect(linked([{ path: 'media/card.png', sha256: 'a'.repeat(64) }], true)).toBe(true);
    expect(linked([{ ...image, mediaDeliveryUrl: 'http://cdn.example.com/card.png' }], true)).toBe(true);
  });
});

describe('a draft tailored per network', () => {
  it('measures and checks each network against its own override, so DEV gets an article title of its own', () => {
    const devto = { id: 'devto-lumen', network: 'devto', handle: 'lumen', displayName: 'Lumen', reconnectRequired: false,
      constraints: { maxLength: Number.MAX_SAFE_INTEGER, lengthUnit: 'chars' as const } };
    const accounts = [ACCOUNTS[0]!, devto];
    const selected = accounts.map((account) => account.id);
    const plain = socialDraftTargets({ text: 'x'.repeat(290), accounts, selected });
    expect(plain.map((target) => [target.account.network, target.state, target.requirement])).toEqual([
      ['x', 'over', null], ['devto', 'ok', 'article_title_required'],
    ]);
    const tailored = socialDraftTargets({ text: 'x'.repeat(290), accounts, selected, overridesByNetwork: {
      x: [{ text: 'Lumen 1.43 ships today.' }],
      devto: [{ article: { title: 'What shipped in Lumen 1.43' } }],
    } });
    expect(tailored.map((target) => [target.account.network, target.state, target.requirement, target.count])).toEqual([
      ['x', 'ok', null, 23], ['devto', 'ok', null, 290],
    ]);
  });
});

describe('replies gathered from the inbox', () => {
  it('files each available reply under its published post and never claims one is unanswered', () => {
    const [post] = PUBLISHED;
    const record = { id: post!.recordId, account: { accountId: post!.account.id, service: { localId: post!.account.network } },
      parts: post!.parts, scheduledAt: post!.publishedAt, outcome: { status: 'published' as const, posts: [{ id: post!.id, url: post!.url }] } };
    const [published] = projectSocialPublished({ posts: [record], accounts: ACCOUNTS, replies: [
      { scheduledPostId: post!.recordId, postId: post!.id, status: 'available', replies: [{ id: 'c1', author: 'Morgan', text: 'Looks good' }] },
      { scheduledPostId: post!.recordId, postId: post!.id, postUrl: post!.url, status: 'unavailable', code: 'unsupported_by_provider' },
      { scheduledPostId: 'other', postId: 'elsewhere', status: 'available', replies: [{ id: 'c2', author: 'Kai', text: 'Not this one' }] },
    ] });
    expect(published!.replies.map((reply) => [reply.id, reply.postId, reply.author.name, reply.text, reply.answered])).toEqual([
      ['c1', post!.id, 'Morgan', 'Looks good', undefined],
    ]);
    expect(countUnansweredReplies([published!])).toBe(0);
  });
});

describe('site visits a post brought', () => {
  it('reads a measured count from published-metrics and keeps not measured otherwise, never 0', () => {
    const fallback = { status: 'notMeasured', reason: 'noAttribution' } as const;
    expect(socialSiteFromVisits({ status: 'available', count: 42 }, fallback, NOW)).toEqual({ status: 'measured', siteClicks: 42, asOf: NOW });
    expect(socialSiteFromVisits({ status: 'unavailable', code: 'plugin_action_unavailable' }, fallback, NOW))
      .toEqual({ status: 'notMeasured', reason: 'unavailable' });
    expect(socialSiteFromVisits(undefined, fallback, NOW)).toBe(fallback);
  });

  it('distinguishes a selected goal with a measured zero from a missing goal', () => {
    const fallback = { status: 'notMeasured', reason: 'noAttribution' } as const;
    expect(socialSiteFromVisits({ status: 'available', count: 3, observedEntries: 45, asOf: NOW - 1,
      goals: [{ event: 'subscription', count: 0 }] }, fallback, NOW)).toEqual({ status: 'measured',
      siteClicks: 3, observedEntries: 45, asOf: NOW - 1, goal: { event: 'subscription', count: 0 } });
    expect(socialSiteFromVisits({ status: 'goal_required' }, fallback, NOW))
      .toEqual({ status: 'notMeasured', reason: 'goalRequired' });
  });
});

describe('the Social provider catalog', () => {
  it('lists every provider with its connected accounts and whether one needs reconnecting', () => {
    const rows = projectSocialProviders({ providers: [
      { id: 'x', displayName: 'X', service: { pluginId: 'happier.social', localId: 'x' }, cloudEligible: true, supportsThreads: true,
        supportsVideo: true, supportsReplies: true, supportsMetrics: false, maxLength: 280, lengthUnit: 'weighted' },
      { id: 'linkedin', displayName: 'LinkedIn', service: { pluginId: 'happier.social', localId: 'linkedin' }, cloudEligible: true,
        supportsThreads: false, supportsVideo: true, supportsReplies: true, supportsMetrics: false, maxLength: 3000, lengthUnit: 'chars' },
      { id: 'mastodon', displayName: 'Mastodon', service: { pluginId: 'happier.social', localId: 'mastodon' }, cloudEligible: false,
        supportsThreads: true, supportsVideo: true, supportsReplies: true, supportsMetrics: true, maxLength: 500, lengthUnit: 'chars' },
    ], accounts: ACCOUNTS });
    expect(rows.map((row) => [row.provider.id, row.accounts.length, row.reconnectRequired])).toEqual([
      ['x', 1, false], ['linkedin', 1, true], ['mastodon', 0, false],
    ]);
  });
});
