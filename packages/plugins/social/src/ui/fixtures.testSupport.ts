import type {
  SocialAccountFacts,
  SocialPublishedPost,
  SocialScheduledPostFacts,
} from './model.js';

/** The lab's Lumen launch week (Growth Pack lab R3), seeded the way a person's real queue reads. */
export const NOW = Date.UTC(2026, 11, 2, 9, 0); // Wed, Dec 2 2026, 10:00 in Zurich
export const ZONE = 'Europe/Zurich';
const at = (day: number, hour: number, minute = 0) =>
  Date.UTC(2026, 10, day, hour - 1, minute);
const dec = (day: number, hour: number, minute = 0) =>
  Date.UTC(2026, 11, day, hour - 1, minute);

export const X_ACCOUNT: SocialAccountFacts = {
  id: 'x-lumendev',
  network: 'x',
  handle: '@lumendev',
  displayName: 'Lumen',
  profileUrl: 'https://x.com/lumendev',
  reconnectRequired: false,
  connectionNote: 'Lumen · your X app \u201CLumen for Happier\u201D',
  constraints: { maxLength: 280, lengthUnit: 'weighted' },
};
export const BLUESKY_ACCOUNT: SocialAccountFacts = {
  id: 'bsky-lumen',
  network: 'bluesky',
  handle: '@lumen.dev',
  displayName: 'Lumen',
  profileUrl: 'https://bsky.app/profile/lumen.dev',
  reconnectRequired: false,
  connectionNote: 'App password · bsky.social',
  constraints: { maxLength: 300, lengthUnit: 'graphemes' },
};
export const LINKEDIN_ACCOUNT: SocialAccountFacts = {
  id: 'li-adalin',
  network: 'linkedin',
  handle: 'adalin',
  displayName: 'Ada Lin',
  profileUrl: 'https://www.linkedin.com/in/adalin',
  reconnectRequired: true,
};
export const ACCOUNTS = [X_ACCOUNT, BLUESKY_ACCOUNT, LINKEDIN_ACCOUNT] as const;

export const LAUNCH_THREAD = [
  {
    text: 'Lumen 1.42 is out. Search that understands your codebase, not just your filenames. Ask \u201Cwhere do we retry webhooks?\u201D and land on the line.',
    media: [
      {
        path: '~/Design/demo-1.42.mp4',
        kind: 'video' as const,
        altText:
          'Screen recording: a question typed into Lumen jumps to retryWebhook',
      },
    ],
  },
  {
    text: 'Also new: inline PR previews, an indexer that is 40% faster on monorepos, and a dark mode that finally matches your editor.',
    media: [
      {
        path: '~/Design/hero-1.42.png',
        kind: 'image' as const,
        altText: 'Lumen 1.42 release graphic with four feature tiles',
      },
    ],
  },
  {
    text: 'Free for open source. Read the full notes: lumen.dev/changelog/1-42',
  },
];

export const SCHEDULED: readonly SocialScheduledPostFacts[] = [
  {
    id: 'missed-dark-mode',
    accountId: X_ACCOUNT.id,
    scheduledAt: at(30, 9),
    outcome: null,
    automationEnabled: true,
    machineName: 'dev-box-2',
    occurrence: { state: 'missed', machineName: 'dev-box-2' },
    parts: [
      {
        text: 'Dark mode that finally matches your editor. Every theme now follows yours, down to the diff colours.',
        media: [{ path: '~/Design/dark-mode.png', kind: 'image' }],
      },
    ],
  },
  {
    id: 'video-indexer',
    accountId: BLUESKY_ACCOUNT.id,
    scheduledAt: dec(4, 10, 30),
    outcome: null,
    automationEnabled: true,
    machineName: 'dev-box-2',
    occurrence: {
      state: 'failed',
      code: 'media_file_missing',
      mediaPath: '~/Design/indexer-bench.mp4',
    },
    parts: [
      {
        text: 'The 40% faster indexer, explained in one chart.',
        media: [{ path: '~/Design/indexer-bench.mp4', kind: 'video' }],
      },
    ],
  },
  {
    id: 'unconfirmed-monorepos',
    accountId: LINKEDIN_ACCOUNT.id,
    scheduledAt: at(28, 8, 30),
    automationEnabled: true,
    machineName: 'dev-box-2',
    outcome: {
      status: 'outcome_unknown',
      posts: [],
      failedIndex: 0,
      profileUrl: 'https://www.linkedin.com/in/adalin',
    },
    parts: [{ text: 'What we learned indexing 40,000 monorepos.' }],
  },
  {
    id: 'launch-thread',
    accountId: X_ACCOUNT.id,
    scheduledAt: dec(3, 9),
    campaign: 'launch-1-43',
    keywordListIds: ['launch-audience'],
    outcome: null,
    automationEnabled: true,
    machineName: 'dev-box-2',
    parts: LAUNCH_THREAD,
  },
  {
    id: 'webhook-retries',
    accountId: BLUESKY_ACCOUNT.id,
    scheduledAt: dec(10, 14),
    campaign: 'launch-1-43',
    outcome: null,
    automationEnabled: true,
    machineName: 'dev-box-2',
    parts: [
      {
        text: 'Webhook retries you can see, with the reason for each one.',
        media: [{ path: '~/Design/retries.png', kind: 'image' }],
      },
    ],
  },
  {
    id: 'pricing-out',
    accountId: X_ACCOUNT.id,
    scheduledAt: at(12, 15),
    automationEnabled: true,
    machineName: 'dev-box-2',
    outcome: {
      status: 'published',
      posts: [{ id: 'p1', url: 'https://x.com/lumendev/status/1' }],
    },
    parts: [
      {
        text: 'Lumen 1.41: a pricing page that answers the question before you ask it.',
      },
    ],
  },
  {
    id: 'cancelled',
    accountId: X_ACCOUNT.id,
    scheduledAt: dec(5, 9),
    outcome: null,
    automationEnabled: false,
    machineName: 'dev-box-2',
    parts: [{ text: 'Cancelled teaser.' }],
  },
];

export const PARTIAL: SocialScheduledPostFacts = {
  id: 'partial-thread',
  accountId: X_ACCOUNT.id,
  scheduledAt: dec(1, 9),
  automationEnabled: true,
  machineName: 'dev-box-2',
  outcome: {
    status: 'partial',
    failedIndex: 2,
    cause: { code: 'rate_limited' },
    posts: [
      { id: 'a', url: 'https://x.com/lumendev/status/101' },
      { id: 'b', url: 'https://x.com/lumendev/status/102' },
    ],
  },
  parts: LAUNCH_THREAD,
};

export const PUBLISHED: readonly SocialPublishedPost[] = [
  {
    id: 'pricing-thread',
    recordId: 'pricing-out',
    campaign: 'pricing-1-41',
    account: X_ACCOUNT,
    publishedAt: at(12, 15),
    url: 'https://x.com/lumendev/status/1',
    postUrls: ['https://x.com/lumendev/status/1', 'https://x.com/lumendev/status/2'],
    metrics: { asOf: at(13, 9), counts: { views: 14_200, likes: 212, reposts: 38 } },
    site: { status: 'measured', siteClicks: 186, signUps: 9, asOf: at(13, 9) },
    parts: [
      {
        text: 'Lumen 1.41: a pricing page that answers the question before you ask it. Every plan now shows what it costs for your repo count.',
      },
      { text: 'Self-hosted is still free for open source. lumen.dev/pricing' },
    ],
    replies: [
      {
        id: 'r1',
        postId: 'pricing-thread',
        author: { name: 'Priya Raman', handle: '@priyacodes' },
        at: NOW - 2 * 3_600_000,
        answered: false,
        text: 'Does the team plan include the self-hosted indexer, or is that enterprise only?',
      },
      {
        id: 'r2',
        postId: 'pricing-thread',
        author: { name: 'Tomasz Wierzbicki', handle: '@tomwz' },
        at: NOW - 5 * 3_600_000,
        answered: false,
        text: 'Finally a pricing page I don\u2019t need a call for. What counts as a repo for monorepos?',
      },
      {
        id: 'r3',
        postId: 'pricing-thread',
        author: { name: 'Mika Halvorsen', handle: '@mikah' },
        at: NOW - 2 * 86_400_000,
        answered: true,
        text: 'Switched our 40-person team last week. The diff search alone paid for it.',
      },
    ],
  },
  {
    id: 'pricing-linkedin',
    recordId: 'pricing-linkedin-record',
    account: LINKEDIN_ACCOUNT,
    publishedAt: at(10, 8, 30),
    url: 'https://www.linkedin.com/feed/update/1',
    postUrls: ['https://www.linkedin.com/feed/update/1'],
    metrics: { asOf: at(11, 9), counts: { views: 3_100, likes: 88, reposts: 4 } },
    site: { status: 'notMeasured', reason: 'analyticsMissing' },
    parts: [{ text: 'Why we rebuilt our pricing page around one question.' }],
    replies: [
      {
        id: 'r4',
        postId: 'pricing-linkedin',
        author: { name: 'Mika Halvorsen', handle: 'mikah' },
        at: NOW - 86_400_000,
        answered: true,
        text: 'Clearest pricing page I have read this year.',
      },
    ],
  },
];
