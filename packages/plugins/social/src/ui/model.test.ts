import { describe, expect, it } from 'vitest';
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
  countUnansweredReplies,
  describeSocialWhen,
  projectSocialColumnRows,
  projectSocialPublished,
  projectSocialQueue,
  socialConditionRowId,
  socialPublishedMatches,
  socialQueueMatches,
  socialReplyMatches,
  type SocialCondition,
} from './model.js';

const queue = projectSocialQueue({
  posts: SCHEDULED,
  accounts: ACCOUNTS,
  now: NOW,
  timeZone: ZONE,
});

describe('the Social queue', () => {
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
      outcome: { status: 'partial', posts: [{ id: 'a', url: 'https://x.com/fathomdev/status/101' }], failedIndex: 1, cause: { code: 'verified_unsent' } },
    } as const;
    expect(projectSocialQueue({ posts: [settledFailure, settledPartial], accounts: [account], now: NOW, timeZone: ZONE })).toEqual([]);
    expect(projectSocialPublished({
      accounts: [account],
      posts: [{ ...settledPartial, account: { accountId: account.id, service: { localId: account.network } } }],
    })).toMatchObject([{ id: 'a', url: 'https://x.com/fathomdev/status/101' }]);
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

  it('names each recovery from its owner’s typed fact, never re-deciding it', () => {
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
        { id: 'a', url: 'https://x.com/fathomdev/status/101' },
        { id: 'b', url: 'https://x.com/fathomdev/status/102' },
      ],
    });
  });

  it('gives the Growth column Posts with its count, then each account, LinkedIn by name', () => {
    expect(projectSocialColumnRows({ queue, accounts: ACCOUNTS })).toEqual({
      posts: { needsYou: 3 },
      accounts: [
        {
          id: 'x-fathomdev',
          network: 'x',
          title: '@fathomdev',
          reconnectRequired: false,
        },
        {
          id: 'bsky-fathom',
          network: 'bluesky',
          title: '@fathom.dev',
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
  const unanswered: SocialCondition = {
    fieldId: 'replies',
    operator: 'is',
    values: ['unanswered'],
  };

  it('adds, changes and removes conditions by their field and operator', () => {
    const added = applySocialConditionEdit([], {
      type: 'add',
      condition: unanswered,
    });
    expect(added).toEqual([unanswered]);
    const rowId = socialConditionRowId(unanswered);
    expect(
      applySocialConditionEdit(added, {
        type: 'change',
        rowId,
        condition: { ...unanswered, values: ['answered'] },
      }),
    ).toEqual([{ ...unanswered, values: ['answered'] }]);
    expect(applySocialConditionEdit(added, { type: 'remove', rowId })).toEqual(
      [],
    );
  });

  it('narrows posts and replies by what the person filtered and searched', () => {
    expect(
      PUBLISHED.filter((post) =>
        socialPublishedMatches(post, '', [unanswered]),
      ).map((post) => post.id),
    ).toEqual(['pricing-thread']);
    const thread = PUBLISHED[0]!;
    expect(
      thread.replies
        .filter((reply) => socialReplyMatches(reply, thread, '', [unanswered]))
        .map((reply) => reply.id),
    ).toEqual(['r1', 'r2']);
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
  it('says the near day in words and other days exactly, in the person’s zone', () => {
    expect(
      describeSocialWhen(Date.UTC(2026, 11, 3, 8), NOW, 'en-US', ZONE),
    ).toEqual({ day: 'tomorrow', date: 'Thu, Dec 3', time: '9:00 AM' });
    expect(
      describeSocialWhen(Date.UTC(2026, 10, 30, 8), NOW, 'en-US', ZONE),
    ).toMatchObject({ day: 'date', date: 'Mon, Nov 30' });
  });
});
