import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';

import type { InvestigationSource } from '@/components/inbox/investigation/investigation';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowAutomationDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

// HTTP, credentials and native rendering are the boundaries; the stored notice, its row and the check behind it stay real.
installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
// The list's own window needs a measured screen; the testkit paints it.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
const { InboxStatesSpecimen } = await import('@/components/dev/inbox/InboxStatesSpecimen');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { InvestigationStart } = await import('@/components/inbox/investigation/InvestigationStart');
const { registerInboxInvestigation } = await import('@/components/inbox/investigation/inboxInvestigationMembership');

const TRIGGER = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const disposals: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const requested: string[] = [];
/** The curves that are drawn, each under its own notice. */
const drawnCurves = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.root
  .findAll((node) => String(node.props.testID ?? '').endsWith('.number.chart') && node.props.curve !== undefined).map((node) => node.props.curve);
/** Nora's Home, with one check of the View the first notice is about. */
async function home() {
  await loadSyncSingletonForTests();
  const { executionRecipe: _recipe, ...stored } = createWorkflowAutomationDetailFixture({ id: 'baskets', revision: 1, triggerId: TRIGGER });
  const automation = AutomationDefinitionDetailSchema.parse({ ...stored, enabled: true, name: 'Baskets that are bought', assignments: [],
    hostedDataViewArtifactId: 'view-specimen-baskets', observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
      condition: { kind: 'threshold', threshold: 50, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
        series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
      destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } } } });
  const account = await restoreServerAccountForTest({ serverUrl: `https://check-notice-${crypto.randomUUID()}.test`, accountId: 'nora',
    request: async (url) => {
      const { pathname } = new URL(String(url));
      requested.push(pathname);
      if (pathname === '/health') return json({});
      if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
        const features = createRootLayoutFeaturesResponse();
        return json({ ...features, capabilities: { ...features.capabilities, accountStoredContentCompatibility: { v: 1,
          minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
          declarationTransport: 'http-header-and-socket-auth-v1' } } });
      }
      if (pathname === '/v1/account/profile') return json(AccountProfileSchema.parse({ id: 'nora' }));
      if (pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
      if (pathname === '/v1/account/encryption/currentness') return json({ mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 0, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } });
      if (pathname === '/v2/account/settings') return json({ content: null, version: 0 });
      if (pathname === '/v3/automations' || pathname === '/v3/automations/query') return json({ automations: [automation], nextCursor: null });
      return json({ error: 'route_not_found' }, 404);
    } });
  disposals.push(() => account.dispose());
  return account;
}


it('draws a number’s notice on the numbers it was written with, and lets the person change only a check that is theirs', async () => {
  await home();
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="number" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(drawnCurves(screen)).toHaveLength(2));
  const curves = drawnCurves(screen);
  // Needs you begins with what has waited longest.
  expect(curves.map((curve) => curve.points[curve.pointIndex].value)).toEqual([12, 41]);
  expect(curves.map((curve) => curve.limit)).toEqual([undefined, { value: 50, side: 'below' }]);
  const buttons = (word: string) => [...new Set(screen.root.findAll((node) => String(node.props.testID ?? '').endsWith(`.number.${word}`))
    .map((node) => node.props.testID as string))];
  expect(buttons('open')).toEqual([]);
  expect(buttons('ask')).toHaveLength(2);
  await waitForHomeGovernance(() => expect(buttons('pause')).toEqual([expect.stringContaining('specimen-baskets')]));
  expect(buttons('change')).toEqual([expect.stringContaining('specimen-baskets')]);
  // The curve comes with the notice: neither its View nor the check's looks are read for it.
  expect(requested.filter((path) => path.includes('workflow-storage'))).toEqual([]);
  const press = screen.root.findAll((node) => String(node.props.testID ?? '').endsWith('specimen-baskets.number.chart') && typeof node.props.onPress === 'function')[0]!;
  await act(async () => { await press.props.onPress(); });
  expect(String(routerPush.mock.calls[0]?.[0])).toContain('view-specimen-baskets');
  // The title leads to the check itself; a notice whose check isn't on this Home still leads to its View.
  const openRow = async (id: string) => {
    routerPush.mockClear();
    const row = screen.root.findAll((node) => /^inbox\.item\./u.test(String(node.props.testID ?? '')) && String(node.props.testID).endsWith(id) && typeof node.props.onPress === 'function')[0]!;
    await act(async () => { await row.props.onPress(); });
    await waitForHomeGovernance(() => expect(routerPush).toHaveBeenCalled());
    return String(routerPush.mock.calls[0]?.[0]);
  };
  expect(await openRow('specimen-baskets')).toMatch(new RegExp(`^/monitoring/check\\?automation=baskets&trigger=${TRIGGER}`, 'u'));
  const other = buttons('ask').map((id) => id.slice(0, -'.number.ask'.length)).find((id) => !id.endsWith('specimen-baskets'))!;
  expect(await openRow(other)).toContain('/view-specimen-signups?');
}, 60_000);

it('draws a number that is back within its limit under Updates', async () => {
  await home();
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="numberBack" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(drawnCurves(screen)).toHaveLength(1));
  const [curve] = drawnCurves(screen);
  expect(curve.points[curve.pointIndex].value).toBe(240);
  expect(curve.limit).toEqual({ value: 1000, side: 'above' });
  // Nothing is wrong any more, so there is nothing to ask.
  const has = (word: string) => screen.root.findAll((node) => String(node.props.testID ?? '').endsWith(`specimen-refunds.number.${word}`)).length > 0;
  expect(has('ask')).toBe(false);
  expect(has('open')).toBe(true);
}, 60_000);

it('asks an Agent why with what the notice says, once', async () => {
  await home();
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="number" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  const ask = () => screen.root.findAll((node) => String(node.props.testID ?? '').endsWith('specimen-baskets.number.ask') && typeof node.props.onPress === 'function')[0];
  await waitForHomeGovernance(() => { expect(ask()).toBeDefined(); expect(ask()!.props.disabled).toBeFalsy(); });
  act(() => { ask()!.props.onPress(); });
  const source: InvestigationSource | undefined = screen.root.findAllByType(InvestigationStart)[0]?.props.sources[0];
  expect(source).toMatchObject({ kind: 'notice', name: 'Fewer baskets are bought', noticeId: 'specimen-baskets', route: expect.stringContaining('view-specimen-baskets') });
  expect(source!.evidence).toMatch(/Reported: 41 for .*\n.*Limit: below 50/s);
  // Its Session exists: the row offers the chart, and nobody starts a second one here.
  await act(async () => { registerInboxInvestigation(captureActiveServerAccountScopeLifetime()!.scope, 'asked-session', [source!.itemKey!]); });
  await waitForHomeGovernance(() => expect(ask()).toBeUndefined());
}, 60_000);
