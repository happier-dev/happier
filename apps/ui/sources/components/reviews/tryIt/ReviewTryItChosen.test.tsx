// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';

const home = vi.hoisted(() => ({ rows: [] as { role: 'user' | 'agent'; text: string; at: number }[], pages: 0, refused: false }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// Home's own answers: who may read the tester's Session, and its committed rows.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority')>(),
  readSessionSnapshotForAuthority: async () => ({ session: { id: 'tester', encryptionMode: 'plain', access: { capabilities: { readTranscript: !home.refused } } } }),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope')>(),
  runWithServerRequestAuthorityForServerAccountScope: ({ scope }: { scope: ServerAccountScopeLifetime['scope'] }, run: (authority: unknown) => unknown) => run({ scope, context: {}, request: async (path: string) => {
    home.pages += 1;
    const after = Number(new URL(path, 'https://home.test').searchParams.get('afterSeq') ?? 0);
    return Response.json({ hasMore: false, nextAfterSeq: null, nextBeforeSeq: null, messages: home.rows.flatMap(({ at, role, text }, index) => index + 1 <= after ? [] : [{
      id: `row-${index + 1}`, localId: null, seq: index + 1, createdAt: at, content: { t: 'plain', v: role === 'user'
        ? { role, content: { type: 'text', text } } : { role, content: { type: 'acp', provider: 'claude', data: { type: 'message', message: text } } } } }]) });
  } }),
}));
const { ReviewTryItChosen } = await import('./ReviewTryItChosen');

const lifetime = { scope: { serverId: 'home', accountId: 'alice' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } as unknown as ServerAccountScopeLifetime;
const CHOSEN = `${JSON.stringify({ chosenFeatures: [{ name: 'filter', title: 'Keep a filter', reason: 'This change is about it' }] })}\nI’ll start with the filter.`;
/** Home pushes the Session's row whenever something is written into it. */
const push = () => act(async () => {
  storage.getState().applySessions([createSessionFixture({ id: 'tester', serverId: 'home', encryptionMode: 'plain', seq: home.rows.length, access: createSessionAccessFixture('owner') })]);
  await new Promise(resolve => setTimeout(resolve, 20));
});
const write = async (role: 'user' | 'agent', text: string, at = 100) => { home.rows.push({ role, text, at }); await push(); };

beforeEach(() => { home.rows = []; home.pages = 0; home.refused = false; });
afterEach(async () => { await standardCleanup(); });

it('shows what the tester chose once it has written it down, as nothing to press, and then reads no more', async () => {
  await write('user', 'Try the app.');
  const screen = await renderScreen(<ReviewTryItChosen lifetime={lifetime} sessionId="tester" startedAt={50} />);
  await push();
  expect(screen.findHostByTestId('review-try-it:features')).toBeNull();
  await write('agent', CHOSEN);
  const feature = screen.findHostByTestId('review-try-it:feature:filter');
  expect(feature).not.toBeNull();
  expect(feature!.props.role ?? feature!.props.accessibilityRole).toBeUndefined();
  expect(screen.findHostByTestId('review-try-it:feature:filter:came')).toBeNull();
  const { pages } = home;
  await write('agent', 'Now the search.');
  expect(home.pages).toBe(pages);
});

it.each([
  ['its first answer names none', () => write('agent', 'I’ll look around first.').then(() => write('agent', CHOSEN))],
  ['only an earlier round’s answer names some', () => write('agent', CHOSEN, 10)],
  ['this person can’t read its Session', () => { home.refused = true; return write('agent', CHOSEN); }],
])('shows nothing when %s', async (_why, written) => {
  await written();
  const screen = await renderScreen(<ReviewTryItChosen lifetime={lifetime} sessionId="tester" startedAt={50} />);
  await push();
  expect(screen.findHostByTestId('review-try-it:features')).toBeNull();
});
