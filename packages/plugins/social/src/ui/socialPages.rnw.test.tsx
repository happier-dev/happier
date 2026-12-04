// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { Text } from 'react-native';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
  type PluginUiTestkitHostHandlers,
} from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  ACCOUNTS,
  LINKEDIN_ACCOUNT,
  NOW,
  PARTIAL,
  PUBLISHED,
  SCHEDULED,
  ZONE,
} from './fixtures.testSupport.js';
import {
  countSocialNeedsYou,
  projectSocialPublished,
  projectSocialQueue,
  type SocialCondition,
  type SocialNetwork,
} from './model.js';
import type { SocialPostIntents } from './posts/PostDetail.js';
import {
  SocialPostsPage,
  type SocialPostsTab,
} from './posts/SocialPostsPage.js';
import {
  SocialSettingsPage,
  type SocialSettingsIntents,
} from './settings/SocialSettingsPage.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const clock = { now: NOW, locale: 'en-US', timeZone: ZONE };
const queue = projectSocialQueue({
  posts: SCHEDULED,
  accounts: ACCOUNTS,
  now: NOW,
  timeZone: ZONE,
});
const mark = (network: SocialNetwork) => (
  <Text testID={`mark.${network}`}>{network}</Text>
);

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

type Called = Array<readonly [string, ...unknown[]]>;

function recorder<T extends Record<string, unknown>>(
  names: readonly (keyof T & string)[],
  calls: Called,
): T {
  return Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => {
        calls.push([name, ...args]);
      },
    ]),
  ) as T;
}

const POST_INTENTS = [
  'draftWithAgent',
  'editWithAgent',
  'postNow',
  'reschedule',
  'cancel',
  'relinkFile',
  'verifyOnProfile',
  'postTheRest',
  'openLink',
  'replyWithAgent',
  'openSettings',
] as const;
const SETTINGS_INTENTS = [
  'connect',
  'reconnect',
  'manage',
  'openDeveloperPortal',
  'copy',
  'openActionSettings',
  'openPosts',
] as const;

async function mount(
  element: () => ReactNode,
  platform: 'web' | 'ios' = 'web',
) {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'social-posts', mountNonce: 'mount-1' },
      authorPlugin: { id: 'happier.social', version: '0.0.0' },
      surface: defineUiSurface(() => <>{element()}</>),
      surfaceContext: createSurfaceContextFixture({
        locale: 'en-US',
        platform,
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
  });
  mounted.push(fixture);
  return fixture;
}

async function mountNative(surface: ReturnType<typeof defineUiSurface>, handlers: PluginUiTestkitHostHandlers) {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'social-native', mountNonce: 'mount-1' },
      authorPlugin: { id: 'happier.social', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({ locale: 'en-US', platform: 'web' }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers,
    });
  });
  mounted.push(fixture);
  return fixture;
}

const nativeAccount = { accountId: 'alice', service: { pluginId: 'happier.social', localId: 'x' } };
const nativeAccounts = { accounts: [{ account: { ref: nativeAccount, displayName: 'Alice', status: 'connected' } }] };

async function enterText(label: string, value: string) {
  const field = [...document.querySelectorAll('textarea,input')].find(field => field.getAttribute('aria-label') === label);
  if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement)) throw new Error(`Missing input ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Social native surfaces', () => {
  it('retries the failed Social read without restarting the successful one', async () => {
    const { default: surface } = await import('./SocialPostsSurface.js');
    let accountReads = 0;
    let historyReads = 0;
    const page = await mountNative(surface, {
      executeAction: ({ action }) => {
        if (action === 'connectedServices.accounts.list') {
          if (++accountReads === 1) throw new Error('Account read failed');
          return nativeAccounts;
        }
        if (typeof action !== 'string' && action.localId === 'account-info') return null;
        historyReads++;
        return { items: [], nextCursor: null };
      },
    });
    await act(async () => { await page.press(await page.getByRole('button', { name: 'Retry' })); });
    expect(await page.queryByRole('button', { name: 'Retry' })).toBeUndefined();
    expect(accountReads).toBe(2);
    expect(historyReads).toBe(1);
  });

  it('shows an unconfirmed claim without offering a second send', async () => {
    const { default: surface } = await import('./SocialPostsSurface.js');
    const calls: Called = [];
    let outcome: Record<string, unknown> = { status: 'outcome_unknown', code: 'publish_in_progress' };
    const page = await mountNative(surface, {
      executeAction: ({ action, input }) => {
        if (typeof action !== 'string' && action.localId === 'scheduled-reconcile') {
          calls.push([action.localId, input]);
          outcome = { status: 'failed', code: 'verified_unsent' };
          return outcome;
        }
        return action === 'connectedServices.accounts.list' ? nativeAccounts : {
        items: [{ id: 'claimed', account: nativeAccount, scheduledAt: NOW, parts: [{ text: 'Claimed release' }],
          automation: null, outcome }],
        nextCursor: null,
        };
      },
    });
    const claimed = (await page.getAllByRole('button')).find(({ name }) => name?.includes('Claimed release'));
    if (!claimed) throw new Error('Claimed post is missing');
    await page.press(claimed);
    expect(byTestId('social.post.detail.claimed')?.textContent).toContain('Not confirmed');
    expect(await page.queryByRole('button', { name: 'Post now' })).toBeUndefined();
    expect(await page.queryByRole('button', { name: 'Reschedule…' })).toBeUndefined();
    await page.press(await page.getByRole('button', { name: 'Record outcome' }));
    await page.press(await page.getByRole('button', { name: 'Mark as failed' }));
    expect(calls).toEqual([['scheduled-reconcile', { scheduledPostId: 'claimed', account: nativeAccount, resolution: { status: 'failed' } }]]);
    expect(byTestId('social.post.detail.claimed')).toBeNull();
  });

  it('uses the account profile and lets a person load and answer a published comment', async () => {
    const { default: surface } = await import('./SocialPostsSurface.js');
    const calls: Called = [];
    const profileUrl = 'https://x.com/alice';
    const page = await mountNative(surface, {
      executeAction: ({ action, input }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === 'connectedServices.accounts.list') return nativeAccounts;
        if (id === 'account-info') {
          expect(input).toEqual({ account: nativeAccount });
          return { provider: 'x', handle: 'alice', displayName: 'Alice', profileUrl };
        }
        if (id === 'post-replies-list') return { items: [{ id: 'comment', author: 'Morgan', text: 'Looks good' }], nextCursor: null };
        if (id === 'post-reply') { calls.push([id, input]); return { id: 'reply' }; }
        return { items: [
          { id: 'claim', account: nativeAccount, scheduledAt: NOW, parts: [{ text: 'Unconfirmed' }], automation: null,
            outcome: { status: 'outcome_unknown', code: 'publish_in_progress' } },
          { id: 'sent', account: nativeAccount, scheduledAt: NOW, parts: [{ text: 'Release notes' }], automation: null,
            outcome: { status: 'published', posts: [{ id: 'tweet', url: 'https://x.com/alice/status/tweet' }] } },
        ], nextCursor: null };
      },
      openExternalLink: ({ url }) => { calls.push(['openExternalLink', url]); },
    });
    await page.press(await page.getByRole('button', { name: 'Verify on profile' }));
    expect(calls).toEqual([['openExternalLink', profileUrl]]);
    expect(byTestId('social.network.x')).toBeTruthy();
    await page.press(await page.getByRole('tab', { name: 'Published' }));
    const published = (await page.getAllByRole('button')).find(({ name }) => name?.includes('Release notes'));
    if (!published) throw new Error('Published post is missing');
    await page.press(published);
    expect(document.body.textContent).toContain('Looks good');
    await page.press(await page.getByRole('button', { name: 'Reply' }));
    await enterText('Your reply', 'Thanks!');
    await page.press(await page.getByRole('button', { name: 'Send reply' }));
    expect(calls.at(-1)).toEqual(['post-reply', { account: nativeAccount, postId: 'tweet', parentCommentId: 'comment', part: { text: 'Thanks!' } }]);
  });

  it('updates the selected post and relinks its attachment through the same Action', async () => {
    const { default: surface } = await import('./SocialPostsSurface.js');
    const calls: Called = [];
    const page = await mountNative(surface, {
      executeAction: ({ action, input }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === 'connectedServices.accounts.list') return nativeAccounts;
        if (id === 'account-info') return null;
        if (id === 'scheduled-update') { calls.push([id, input]); return { scheduledPostId: 'draft' }; }
        return { items: [{ id: 'draft', account: nativeAccount, scheduledAt: NOW,
          parts: [{ text: 'Original draft', media: [{ path: 'old.mp4' }] }], automation: { enabled: true },
          outcome: { status: 'failed', code: 'media_file_missing', mediaPath: 'old.mp4' } }], nextCursor: null };
      },
    });
    const draft = (await page.getAllByRole('button')).find(({ name }) => name?.includes('Original draft'));
    if (!draft) throw new Error('Scheduled draft is missing');
    await page.press(draft);
    await page.press(await page.getByRole('button', { name: 'Relink file…' }));
    await enterText('Text for part 1', 'Updated draft');
    await enterText('Attachment 1 workspace path', 'new.mp4');
    await page.press(await page.getByRole('button', { name: 'Save changes' }));
    expect(calls).toEqual([['scheduled-update', { scheduledPostId: 'draft', account: nativeAccount,
      parts: [{ text: 'Updated draft', media: [{ path: 'new.mp4' }] }] }]]);
  });

  it('refreshes accounts after managing a connection without reading post history again', async () => {
    const { default: surface } = await import('./SocialSettingsSurface.js');
    let accountName = 'Alice';
    const reads: string[] = [];
    const page = await mountNative(surface, {
      executeAction: ({ action }) => {
        if (action === 'connectedServices.accounts.list') {
          reads.push('accounts');
          return { accounts: [{ account: { ref: nativeAccount, displayName: accountName, status: 'needs_reauth' } }] };
        }
        reads.push('history');
        return { items: [], nextCursor: null };
      },
      openConnectedAccounts: () => { accountName = 'Alice updated'; },
    });
    expect(reads.slice().sort()).toEqual(['accounts', 'history']);
    await act(async () => { await page.press(await page.getByRole('button', { name: 'Reconnect' })); });
    expect(document.body.textContent).toContain('Alice updated');
    expect(reads.slice().sort()).toEqual(['accounts', 'accounts', 'history']);
  });

  it('opens the registered Posts page from Settings and reads the attention count', async () => {
    const { default: surface } = await import('./SocialSettingsSurface.js');
    const calls: Called = [];
    const page = await mountNative(surface, {
      executeAction: ({ action }) => action === 'connectedServices.accounts.list' ? nativeAccounts : {
        items: [{ id: 'missed', account: nativeAccount, scheduledAt: NOW, parts: [{ text: 'Missed post' }], automationId: 'automation-1',
          automation: { automationId: 'automation-1', enabled: true, missedSchedules: [{ dueAt: NOW }] }, outcome: null }],
        nextCursor: null,
      },
      openSurface: ({ view }) => { calls.push(['openSurface', view]); },
    });
    expect(document.body.textContent).toContain('1 need you');
    const posts = (await page.getAllByRole('button')).find(({ name }) => name?.includes('Queue, published posts and replies'));
    if (!posts) throw new Error('Posts navigation is missing');
    await page.press(posts);
    expect(calls).toEqual([['openSurface', { pluginId: 'happier.social', localId: 'posts' }]]);
  });

  it('passes a missed post to the publish Action and refreshes the same history', async () => {
    const { default: surface } = await import('./SocialPostsSurface.js');
    const saved = { id: 'missed', account: nativeAccount, scheduledAt: NOW, parts: [{ text: 'Missed release' }], automationId: 'automation-1',
      automation: { automationId: 'automation-1', enabled: true, missedSchedules: [{ dueAt: NOW }] }, outcome: null };
    const upcoming = { ...saved, id: 'upcoming', scheduledAt: NOW + 1000, parts: [{ text: 'Upcoming release' }],
      automationId: 'automation-2', automation: { automationId: 'automation-2', enabled: true, missedSchedules: [] } };
    const receipt = { status: 'published', posts: [{ id: '1', url: 'https://x.com/alice/status/1' }] };
    const calls: Called = [];
    const page = await mountNative(surface, {
      executeAction: ({ action, input }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === 'connectedServices.accounts.list') return nativeAccounts;
        if (id === 'account-info') return null;
        calls.push([id, input]);
        if (id === 'post-publish') return receipt;
        if (id === 'scheduled-cancel') return { scheduledPostId: upcoming.id, cancelled: true };
        const cancelled = calls.some(([action]) => action === 'scheduled-cancel');
        const sent = calls.some(([action, input]) => action === 'post-publish' &&
          input && typeof input === 'object' && 'scheduledPostId' in input && input.scheduledPostId === saved.id);
        const items = [sent ? { ...saved, outcome: receipt } : saved,
          { ...upcoming, automation: { ...upcoming.automation, enabled: !cancelled } }];
        return { items, nextCursor: null };
      },
    });
    await page.press(await page.getByRole('button', { name: 'Post now' }));
    expect(calls).toEqual([
      ['scheduled-list', {}], ['post-publish', { account: nativeAccount, scheduledPostId: saved.id, parts: saved.parts }], ['scheduled-list', {}],
    ]);
    const upcomingPost = (await page.getAllByRole('button')).find(({ name }) => name?.includes('Upcoming release'));
    if (!upcomingPost) throw new Error('Upcoming release is missing');
    await page.press(upcomingPost);
    await page.press(await page.getByRole('button', { name: 'Cancel post' }));
    expect(calls.slice(-2)).toEqual([['scheduled-cancel', { scheduledPostId: upcoming.id }], ['scheduled-list', {}]]);
    await page.press(await page.getByRole('tab', { name: 'Published' }));
    expect(document.body.textContent).toContain('Missed release');
  });

  it('sends the remaining parts of the selected thread and refreshes the original row', async () => {
    const { default: surface } = await import('./SocialPostsSurface.js');
    const first = { id: '1', url: 'https://x.com/alice/status/1' };
    const saved = { id: 'partial', account: nativeAccount, scheduledAt: NOW,
      parts: [{ text: 'Original opening' }, { text: 'Remaining post' }], automation: null,
      outcome: { status: 'partial', posts: [first], failedIndex: 1, cause: { code: 'rate_limited' } } };
    let sent = false;
    const page = await mountNative(surface, {
      executeAction: ({ action, input }) => {
        const id = typeof action === 'string' ? action : action.localId;
        if (id === 'connectedServices.accounts.list') return nativeAccounts;
        const outcome = { status: 'published', posts: [first, { id: '2', url: 'https://x.com/alice/status/2' }] };
        if (id === 'post-publish') {
          expect(input).toEqual({ account: nativeAccount, scheduledPostId: saved.id, startIndex: 1, parts: saved.parts.slice(1) });
          sent = true;
          return outcome;
        }
        return { items: [sent ? { ...saved, outcome } : saved], nextCursor: null };
      },
    });
    const partial = (await page.getAllByRole('button')).find(({ name }) => name?.includes('Original opening'));
    if (!partial) throw new Error('Partial thread is missing');
    await page.press(partial);
    expect(await page.queryByRole('button', { name: 'Post now' })).toBeUndefined();
    const [postTheRest] = await page.getAllByRole('button', { name: 'Post the rest' });
    await page.press(postTheRest!);
    expect(await page.queryByRole('button', { name: 'Post the rest' })).toBeUndefined();
    await page.press(await page.getByRole('tab', { name: 'Published' }));
    expect(document.body.textContent).toContain('Original opening');
  });
});

function byTestId(id: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

async function postsPage(
  options: Readonly<{
    tab?: SocialPostsTab;
    conditions?: readonly SocialCondition[];
    accounts?: typeof ACCOUNTS | readonly [];
    posts?: typeof queue;
    published?: ReturnType<typeof projectSocialPublished>;
    platform?: 'web' | 'ios';
  }> = {},
) {
  const calls: Called = [];
  const intents = recorder<SocialPostIntents>(POST_INTENTS, calls);
  const page = await mount(
    () => (
      <SocialPostsPage
        accounts={options.accounts ?? ACCOUNTS}
        queue={options.posts ?? queue}
        published={options.published ?? PUBLISHED}
        clock={clock}
        intents={intents}
        networkMark={mark}
        narrow={options.platform === 'ios'}
        {...(options.tab === undefined ? {} : { initialTab: options.tab })}
        {...(options.conditions === undefined
          ? {}
          : { initialConditions: options.conditions })}
      />
    ),
    options.platform,
  );
  return { page, calls };
}

describe('Growth → Social → Posts', () => {
  it('renders immediate and scheduled receipts together in Published', async () => {
    const account = ACCOUNTS[0]!;
    const reference = { accountId: account.id, service: { localId: account.network } };
    const published = projectSocialPublished({
      accounts: ACCOUNTS,
      posts: [
        { account: reference, parts: [{ text: 'Sent immediately' }], scheduledAt: NOW,
          outcome: { status: 'published', publishedAt: NOW, posts: [{ id: 'one', url: 'https://x.com/alice/status/one' }] } },
        { account: reference, parts: [{ text: 'Sent by Automation' }], scheduledAt: NOW,
          outcome: { status: 'published', publishedAt: NOW + 100, posts: [{ id: 'two', url: 'https://x.com/alice/status/two' }] } },
      ],
    });
    await postsPage({ tab: 'published', published });
    expect(document.body.textContent).toContain('Sent immediately');
    expect(document.body.textContent).toContain('Sent by Automation');
  });

  it('leads the queue with what needs you, then the days posts go out, as one header, tabs and search', async () => {
    const { page } = await postsPage();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Social');
    expect(text).toContain(
      'What your agents post, when it goes out, and what comes back.',
    );
    await page.getByRole('tab', { name: 'Queue' });
    await page.getByRole('tab', { name: 'Published' });
    await page.getByRole('tab', { name: 'Replies' });
    expect(byTestId('social.search')).not.toBeNull();
    const order = ['Needs you', 'Tomorrow', 'Next week'].map((title) =>
      text.indexOf(title),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain('Fathom 1.42 is out.');
    expect(byTestId('social.post.launch-thread:chrome')?.textContent).toContain(
      '3 posts',
    );
    expect(byTestId('social.post.launch-thread:chrome')?.textContent).toContain(
      'Tomorrow, 9:00 AM',
    );
    // Published and cancelled posts are not in the queue.
    expect(byTestId('social.post.pricing-out')).toBeNull();
    expect(byTestId('social.post.cancelled')).toBeNull();
  });

  it('offers each needs-you recovery in its card and routes it to the owner’s verb', async () => {
    const { page, calls } = await postsPage();
    expect(byTestId('social.post.missed-dark-mode:chrome')?.textContent).toContain(
      'dev-box-2 was offline at 9:00 AM',
    );
    expect(byTestId('social.post.video-indexer:chrome')?.textContent).toContain(
      'Video missing',
    );
    expect(byTestId('social.post.video-indexer:chrome')?.textContent).toContain(
      'indexer-bench.mp4 moved from ~/Design',
    );
    expect(
      byTestId('social.post.unconfirmed-monorepos:chrome')?.textContent,
    ).toContain('LinkedIn didn’t answer in time');
    await page.press(await page.getByRole('button', { name: 'Post now' }));
    await page.press(await page.getByRole('button', { name: 'Relink file…' }));
    await page.press(
      await page.getByRole('button', { name: 'Verify on profile' }),
    );
    expect(
      calls.map(([name, post]) => [name, (post as { id: string }).id]),
    ).toEqual([
      ['postNow', 'missed-dark-mode'],
      ['relinkFile', 'video-indexer'],
      ['verifyOnProfile', 'unconfirmed-monorepos'],
    ]);
    // A post that never fires late: Missed offers no automatic resend, only the person's Post now.
    expect(calls.some(([name]) => name === 'cancel')).toBe(false);
  });

  it('shows the part of a thread that went out and offers to post the rest (AI-8)', async () => {
    const partial = projectSocialQueue({
      posts: [PARTIAL],
      accounts: ACCOUNTS,
      now: NOW,
      timeZone: ZONE,
    });
    const { page, calls } = await postsPage({ posts: partial });
    expect(byTestId('social.post.partial-thread:chrome')?.textContent).toContain(
      '2 of 3 went out',
    );
    await page.press(await page.getByRole('button', { name: 'Post the rest' }));
    expect(calls).toEqual([['postTheRest', partial[0]]]);
  });

  it('opens a post into when and where it goes out, the shared thread preview and its pinned verbs', async () => {
    const { page, calls } = await postsPage();
    await page.press(await page.findByRole('button', { name: queueLabel() }));
    const detail = byTestId('social.post.detail.launch-thread');
    expect(detail?.textContent).toContain(
      'dev-box-2 sends it; if it is off, the post waits for you.',
    );
    expect(byTestId('social.thread')?.textContent).toContain(
      'Free for open source.',
    );
    expect(byTestId('social.detail.footer')?.textContent).toContain(
      'Edit with agent',
    );
    await page.press(await page.getByRole('button', { name: 'Cancel post' }));
    expect(calls).toEqual([
      ['cancel', queue.find((post) => post.id === 'launch-thread')],
    ]);
  });

  it('says nothing is queued, and leads to an agent draft', async () => {
    const { page, calls } = await postsPage({ posts: [] });
    expect(document.body.textContent).toContain('Nothing queued');
    await page.press(
      await page.getByRole('button', { name: 'Draft with agent' }),
    );
    expect(calls[0]?.[0]).toBe('draftWithAgent');
  });

  it('without a connected account leads to Settings → Social instead of an empty queue', async () => {
    const { page, calls } = await postsPage({ accounts: [] });
    expect(document.body.textContent).toContain('Connect an account to post');
    expect(byTestId('social.queue')).toBeNull();
    await page.press(
      await page.getByRole('button', { name: 'Open Settings → Social' }),
    );
    expect(calls).toEqual([['openSettings']]);
  });

  it('shows published posts with their numbers and replies, one press from an agent reply', async () => {
    const { page, calls } = await postsPage({ tab: 'published' });
    expect(byTestId('social.published.pricing-thread:chrome')?.textContent).toContain('3 replies, 2 new');
    await page.press(
      await page.findByRole('button', { name: publishedLabel() }),
    );
    const detail = byTestId('social.published.detail.pricing-thread');
    expect(detail?.textContent).toContain('14.2K');
    expect(detail?.textContent).toContain('Site clicks');
    expect(byTestId('social.reply.r3')?.textContent).toContain('You replied');
    expect(byTestId('social.reply.r3.agent')).toBeNull();
    const [first] = await page.getAllByRole('button', { name: 'Reply with agent' });
    await page.press(first!);
    expect(calls[0]?.[0]).toBe('replyWithAgent');
    expect((calls[0]?.[1] as { id: string }).id).toBe('r1');
  });

  it('says an applied filter once, as a token, and narrows the list to it', async () => {
    await postsPage({
      tab: 'published',
      conditions: [
        { fieldId: 'replies', operator: 'is', values: ['unanswered'] },
      ],
    });
    const tokens = byTestId('social.filter') ?? document.body;
    expect(tokens.textContent).toContain('Replies');
    expect(tokens.textContent).toContain('Unanswered');
    expect(byTestId('social.published.pricing-thread')).not.toBeNull();
    expect(byTestId('social.published.pricing-linkedin')).toBeNull();
  });
});

describe('Growth → Social → Posts on a phone', () => {
  it('lays the queue flat (no card per post), keeps each recovery, and pushes the detail with its verbs pinned', async () => {
    const { page, calls } = await postsPage({ platform: 'ios' });
    // Flat rows: no card frame around any post.
    expect(byTestId('social.post.missed-dark-mode:chrome')).toBeNull();
    const row = byTestId('social.post.missed-dark-mode');
    expect(row).not.toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Missed');
    expect(text).toContain('dev-box-2 was offline at 9:00 AM');
    expect(text).toContain('indexer-bench.mp4');
    await page.press(await page.getByRole('button', { name: 'Relink file…' }));
    expect(calls.map(([name]) => name)).toEqual(['relinkFile']);
    await page.press(await page.findByRole('button', { name: queueLabel() }));
    expect(byTestId('social.post.detail.launch-thread')).not.toBeNull();
    expect(byTestId('social.detail.footer')?.textContent).toContain('Cancel post');
  });
});

function queueLabel(): string {
  return '@fathomdev, Tomorrow, 9:00 AM, Fathom 1.42 is out. Search that understands your codebase, not just your filenames. Ask “where do we retry webhooks?” and land on the line.';
}

function publishedLabel(): string {
  return '@fathomdev, Fathom 1.41: a pricing page that answers the question before you ask it. Every plan now shows what it costs for your repo count.';
}

describe('Settings → Social', () => {
  async function settingsPage(initialSetup?: SocialNetwork) {
    const calls: Called = [];
    const intents = recorder<SocialSettingsIntents>(SETTINGS_INTENTS, calls);
    const page = await mount(() => (
      <SocialSettingsPage
        accounts={ACCOUNTS}
        needsYou={countSocialNeedsYou(queue)}
        callbackUrls={{ x: 'https://app.happier.dev/oauth/callback/x' }}
        networkMark={mark}
        intents={intents}
        {...(initialSetup === undefined ? {} : { initialSetup })}
      />
    ));
    return { page, calls };
  }

  it('stays lean: accounts, approval, and one way to the queue in Growth', async () => {
    const { page, calls } = await settingsPage();
    const text = document.body.textContent ?? '';
    expect(text).toContain('@fathomdev');
    expect(text).toContain('Ada Lin');
    expect(text).toContain('Before an agent posts');
    expect(byTestId('social.settings.posts.row')?.textContent).toContain(
      '3 need you',
    );
    // No queue rows in Settings.
    expect(text).not.toContain('Dark mode that finally matches');
    await page.press(await page.getByRole('button', { name: 'Reconnect' }));
    expect(calls).toEqual([['reconnect', LINKEDIN_ACCOUNT]]);
  });

  it('guides a bring-your-own X app in three steps and hands the keys to Connected Accounts', async () => {
    const { page, calls } = await settingsPage();
    await page.press(await page.getByRole('button', { name: 'Add account' }));
    const setup = byTestId('social.settings.setup.x');
    expect(setup?.textContent).toContain(
      'Create an app in the X developer portal',
    );
    expect(setup?.textContent).toContain('Set its callback URL');
    expect(setup?.textContent).toContain('Paste the app’s keys');
    await page.press(await page.getByRole('button', { name: 'Open portal' }));
    await page.press(await page.getByRole('button', { name: 'Copy' }));
    await page.press(await page.getByRole('button', { name: 'Connect X' }));
    expect(calls).toEqual([
      ['openDeveloperPortal', 'x'],
      ['copy', 'https://app.happier.dev/oauth/callback/x'],
      ['connect', 'x'],
    ]);
    // The page never holds a key or password: no secret field is drawn here.
    expect(document.body.querySelector('input[type="password"]')).toBeNull();
  });

  it('connects Bluesky with an app password through the host, never a field on this page', async () => {
    const { page, calls } = await settingsPage('bluesky');
    expect(byTestId('social.settings.setup.bluesky')?.textContent).toContain(
      'Create an app password',
    );
    await page.press(
      await page.getByRole('button', { name: 'Connect Bluesky' }),
    );
    expect(calls).toEqual([['connect', 'bluesky']]);
  });
});
