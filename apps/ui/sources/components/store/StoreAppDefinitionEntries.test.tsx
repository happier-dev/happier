import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { StoreAppDefinitionEntriesFor } = await import('./StoreAppDefinitionEntries');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
beforeEach(async () => { await home.reset(); });
afterEach(() => standardCleanup());

/** Store → Apps has one create menu ("New app"); each definition opens its Project choice as a submenu (DESIGN-ACCEPT-STORE-S10-1218 fix 6). */
const findMenu = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen.tree.findAll(node => node.props.testID === 'store.kind.app.newApp.menu' && typeof node.props.onSelect === 'function')[0];
const entryOf = (menu: NonNullable<ReturnType<typeof findMenu>>, kind: 'compose' | 'image') =>
  (menu.props.items as readonly { id: string; submenu?: { items: readonly { id: string }[]; emptyLabel?: unknown;
    renderContent?: () => React.ReactElement; onOpen?: () => void } }[]).find(item => item.id === kind)!;

it.each(['compose', 'image'] as const)(
  'opens the %s definition, from the one New app menu, in the chosen Project\'s own draft', async (kind) => {
    const serverId = await home.addHome({ name: 'Entries', serverUrl: `https://entries-${kind}.test`, accountId: 'alice',
      serverIdentityId: `srv_${(kind === 'compose' ? 'd' : 'e').repeat(32)}`, currentAccount: true });
    home.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true,
      sources: [{ id: 'source-app', revision: 3, name: 'App', audience: [], owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' }],
      coverage: { complete: true, nextCursor: null } } });
    const account = await captureLazyActionAccountContext(serverId);
    routerMock.spies.push.mockClear();
    const screen = await renderScreen(<StoreAppDefinitionEntriesFor scope={account.accountLifetime.scope} />);
    const menu = () => findMenu(screen)!;
    // The entries render once the active Account scope has resolved.
    await vi.waitFor(() => expect(findMenu(screen), 'the entries render for the Account').toBeDefined(), { timeout: 20000 });
    // One menu holds both definitions; neither has a menu of its own.
    expect(menu().props.items.map((item: { id: string }) => item.id)).toEqual(['compose', 'image']);
    expect(screen.tree.findAll(node => node.props.testID === 'store.kind.app.pasteCompose.menu')).toHaveLength(0);
    await act(async () => menu().props.onOpenChange(true));
    await vi.waitFor(() => expect(entryOf(menu(), kind).submenu!.items.map(item => item.id), 'the opened submenu lists the Account\'s Projects')
      .toEqual([`${kind}:new`, `${kind}:source-app`]), { timeout: 20000 });
    await act(async () => menu().props.onSelect(`${kind}:source-app`));
    expect(routerMock.spies.push).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^/deployments/source-app\\?serverId=[^&]+&newDefinition=${kind}$`)));
    await screen.unmount();
    account.dispose();
  });

it.each([
  ['offline', { status: 503, body: { ok: false, error: 'source_backend_unavailable' } }, 'store.kind.app.newApp.offline'],
  ['refused', { status: 403, body: { ok: false, error: 'action_forbidden' } }, 'store.kind.app.newApp.refused'],
] as const)('never reads a %s Project list as "Add a project first"', async (state, answer, stateTestID) => {
  const serverId = await home.addHome({ name: 'Entries', serverUrl: `https://entries-${state}.test`, accountId: 'alice',
    serverIdentityId: `srv_${(state === 'offline' ? 'f' : 'a').repeat(32)}`, currentAccount: true });
  home.answer(serverId, 'GET /v1/projects/sources', answer);
  const account = await captureLazyActionAccountContext(serverId);
  const screen = await renderScreen(<StoreAppDefinitionEntriesFor scope={account.accountLifetime.scope} />);
  await vi.waitFor(() => expect(findMenu(screen)).toBeDefined(), { timeout: 20000 });
  const { t } = await import('@/text');
  // Before the read answers, the submenu says it is reading.
  expect(entryOf(findMenu(screen)!, 'compose').submenu!.emptyLabel).toBe(t('common.loading'));
  await act(async () => entryOf(findMenu(screen)!, 'compose').submenu!.onOpen?.());
  await vi.waitFor(() => {
    const content = entryOf(findMenu(screen)!, 'compose').submenu!.renderContent?.();
    if (!React.isValidElement<{ testID?: string }>(content)) throw new Error('Expected submenu content');
    expect(content.props.testID).toBe(stateTestID);
  }, { timeout: 20000 });
  expect(entryOf(findMenu(screen)!, 'compose').submenu!.emptyLabel).not.toBe(t('capabilities.store.definitionNoProjects'));
  await screen.unmount();
  account.dispose();
});


it.each(['compose', 'image'] as const)('opens a %s draft for a reviewed new Project without creating anything', async kind => {
  const serverId = await home.addHome({ name: 'Entries', serverUrl: `https://entries-new-${kind}.test`, accountId: 'alice', currentAccount: true });
  home.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
  const account = await captureLazyActionAccountContext(serverId);
  const screen = await renderScreen(<StoreAppDefinitionEntriesFor scope={account.accountLifetime.scope} />);
  const menu = () => findMenu(screen)!;
  await vi.waitFor(() => expect(findMenu(screen)).toBeDefined(), { timeout: 20000 });
  await act(async () => menu().props.onOpenChange(true));
  await vi.waitFor(() => expect(entryOf(menu(), kind).submenu!.items).toContainEqual(expect.objectContaining({ id: `${kind}:new` })), { timeout: 20000 });
  routerMock.spies.push.mockClear();
  await act(async () => menu().props.onSelect(`${kind}:new`));
  expect(routerMock.spies.push).toHaveBeenCalledWith(`/deployments/new?serverId=${encodeURIComponent(serverId)}&newDefinition=${kind}`);
  expect(home.requests.some(request => request.method === 'POST' && request.path === '/v1/projects/sources')).toBe(false);
  expect(home.requests.some(request => request.path.startsWith('/v1/deployments/environments'))).toBe(false);
  await screen.unmount();
  account.dispose();
});
