import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveAccountHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { readSessionsLibraryEngine, SessionsLibraryLeadStatus, SessionsLibraryStarterName } from './SessionsLibraryCells';

afterEach(standardCleanup);

it('gives an open lead the same done/total chip as the column row', async () => {
  const lead = createSessionListRenderableSessionFixture({
    id: 'lead',
    active: true,
    managedSessions: {
      total: 2,
      working: 1,
      needsYou: 0,
      stalled: 0,
      finished: 1,
      attentionPrimary: null,
    },
  });
  const quiet = createSessionListRenderableSessionFixture({
    id: 'quiet',
    active: true,
  });
  const screen = await renderScreenWithHappierUi(
    <>
      <SessionsLibraryLeadStatus session={lead} occurrenceId="lead-row" />
      <SessionsLibraryLeadStatus session={quiet} occurrenceId="quiet-row" />
    </>,
  );
  expect(screen.findByTestId('session-row-progress-chip:lead-row')).toBeTruthy();
  expect(screen.getTextContent()).toContain('1/2');
  expect(screen.findByTestId('session-row-progress-chip:quiet-row')).toBeNull();
});

it('releases the status deadline while the Library row is covered and arms it on reveal', async () => {
  vi.useFakeTimers();
  try {
    const now = Date.now();
    const session = createSessionListRenderableSessionFixture({
      id: 'covered-lead',
      active: true,
      activeAt: now,
      thinking: true,
      thinkingAt: now,
    });
    const scene = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
      <SessionsLibraryLeadStatus session={session} occurrenceId="covered-lead" />
    </PluginSurfaceFocusEligibilityProvider>;
    const before = vi.getTimerCount();
    const screen = await renderScreenWithHappierUi(scene(true));
    try {
      expect(vi.getTimerCount() - before).toBe(1);
      await screen.update(scene(false));
      expect(vi.getTimerCount() - before).toBe(0);
      await screen.update(scene(true));
      expect(vi.getTimerCount() - before).toBe(1);
    } finally { await screen.unmount(); }
  } finally { vi.useRealTimers(); }
});

it('names the Engine by its Agent catalog title, not the raw agent id', () => {
  const session = createSessionListRenderableSessionFixture({
    metadata: { path: '/Users/tester/project', host: 'dev', flavor: 'claude' },
  });
  expect(readSessionsLibraryEngine(session)).toBe('Claude');
});

function requestedPeople(request: ServedHomeRequest): string[] {
  const body = request.body;
  if (!body || typeof body !== 'object' || !('ids' in body) || !Array.isArray(body.ids)) throw new Error('invalid_people_batch');
  return body.ids.map(String);
}

// The Home's credential binding is what the Sessions page hands each Started by cell.
function StartersOnHome({ serverId, owners }: Readonly<{ serverId: string; owners: readonly string[] }>) {
  const lifetime = useServerCredentialAccountScopeBindings([serverId]).get(serverId) ?? null;
  return <>{owners.map(owner => <SessionsLibraryStarterName key={owner} lifetime={lifetime} accountId={owner} />)}</>;
}

it('names who started other people\'s Sessions through the Account actor owner, with one People read for the Home', async () => {
  // The owners are the Session list's ownerAccountId values; the Home's People route names them. The server omits
  // an id only when its Account no longer exists (a former member), and returns an empty name for an unnamed Account.
  const home = await serveAccountHomes({
    homes: [{ key: 'home', serverUrl: 'https://library-starters.test', accountId: 'viewer' }],
    route: request => request.path === '/v1/user/profiles' ? Response.json({ users: requestedPeople(request)
      .filter(id => id !== 'deleted').map(id => ({ id, name: id === 'ana' ? 'Ana Ruiz' : null, firstName: '', lastName: null,
        username: '', avatar: null, bio: null, status: 'none', publicKey: null })) }) : undefined,
  });
  try {
    const screen = await renderScreenWithHappierUi(
      <StartersOnHome serverId={home.homes.home!.id} owners={['ana', 'nameless', 'deleted']} />,
    );
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Ana Ruiz'));
    expect(screen.getTextContent()).toContain(t('message.accountActorUnnamedMember'));
    expect(screen.getTextContent()).toContain(t('message.accountActorFormerMember'));
    expect(screen.getTextContent()).not.toContain(t('sessionsList.library.starter.other_account'));
    const reads = home.requests.filter(request => request.path === '/v1/user/profiles');
    expect(reads).toHaveLength(1);
    expect(requestedPeople(reads[0]!).sort()).toEqual(['ana', 'deleted', 'nameless']);
  } finally {
    await home.dispose();
  }
});
