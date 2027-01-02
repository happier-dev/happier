import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, HomeViewCheckLocatorV1Schema } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowRunAutomationOriginV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';

import type { InvestigationSource } from '@/components/inbox/investigation/investigation';
import { renderScreen } from '@/dev/testkit';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

// HTTP, credentials and native rendering are the boundaries; the stored notice, its row and the check behind it stay real.
installDisconnectedServerSocketBoundary();
// The App keeps its formatters in the zone it started in: this reader is not in UTC.
vi.stubEnv('TZ', 'America/New_York');
afterAll(() => { vi.unstubAllEnvs(); });
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
// The list's own window needs a measured screen; the testkit paints it.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
const { INBOX_SPECIMEN_BASKETS_CHECK, InboxStatesSpecimen } = await import('@/components/dev/inbox/InboxStatesSpecimen');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { InvestigationStart } = await import('@/components/inbox/investigation/InvestigationStart');
const { registerInboxInvestigation } = await import('@/components/inbox/investigation/inboxInvestigationMembership');

const { automationId: BASKETS, triggerId: TRIGGER } = INBOX_SPECIMEN_BASKETS_CHECK;
const SIBLING_TRIGGER = 'c05a0de6-772d-4c3f-9642-1316723ef26f';
const BASKETS_NAME = 'Fewer baskets are bought';
const { getStorage } = await import('@/sync/domains/state/storage');
const disposals: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const requested: string[] = [];
/** The curves that are drawn, each under its own notice. */
const drawnCurves = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.root
  .findAll((node) => String(node.props.testID ?? '').endsWith('.number.chart') && node.props.curve !== undefined).map((node) => node.props.curve);
const INVESTIGATION = 'baskets-investigation';
async function home(variant: 'original' | 'same-name' | 'renamed' | 'removed' | 'removed-trigger' = 'original', listReport?: (request: unknown) => void) {
  await loadSyncSingletonForTests();
  const { executionRecipe: _recipe, ...stored } = createWorkflowAutomationDetailFixture({ id: BASKETS, revision: 1, triggerId: TRIGGER });
  const automation = AutomationDefinitionDetailSchema.parse({ ...stored, enabled: true, name: variant === 'renamed' ? 'Baskets that are bought today' : BASKETS_NAME, assignments: [],
    hostedDataViewArtifactId: 'view-specimen-baskets', observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
      condition: { kind: 'threshold', threshold: 50, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
        series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
      destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } } } });
  const sameView = AutomationDefinitionDetailSchema.parse({ ...automation, id: 'baskets-sibling',
    name: BASKETS_NAME, triggers: [{ ...automation.triggers[0], id: SIBLING_TRIGGER }] });
  const signups = AutomationDefinitionDetailSchema.parse({ ...sameView, id: 'signups',
    name: 'Newsletter signups', hostedDataViewArtifactId: 'view-specimen-signups' });
  const automations = variant === 'original' ? [automation, signups] : variant === 'removed' ? [sameView]
    : variant === 'removed-trigger' ? [{ ...automation, triggers: sameView.triggers }] : [automation, sameView];
  if (listReport) {
    const definition = createWorkflowAutomationDetailFixture({ id: INVESTIGATION, revision: 1 });
    const trigger = createWorkflowAutomationTriggerDetailFixture(INVESTIGATION, {
      triggerId: AutomationTriggerIdSchema.parse('91397ae4-2e96-42f2-a4ef-6dca3f384142'),
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('19397ae4-2e96-42f2-a4ef-6dca3f384142'),
        sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull' },
        homeViewCheck: HomeViewCheckLocatorV1Schema.parse({ automationId: BASKETS, triggerId: TRIGGER, viewId: 'view-specimen-baskets', viewRevision: 1 }) },
    });
    automations.push(AutomationDefinitionDetailSchema.parse({ ...definition, triggers: [trigger] }));
  }
  requested.length = 0;
  routerPush.mockClear();
  const account = await restoreServerAccountForTest({ serverUrl: `https://check-notice-${crypto.randomUUID()}.test`, accountId: 'nora',
    request: async (url, init) => {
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
      if (pathname === '/v3/automations' || pathname === '/v3/automations/query') return json({ automations, nextCursor: null });
      if (listReport && pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH && typeof init?.body === 'string') {
        const payload = JSON.parse(init.body);
        if (payload.operation === 'list') {
          listReport(payload.request);
          return json({ projection: 'membership', runs: [createWorkflowRunSummaryFixture({
            id: 'baskets-crossing-report', state: 'dispatch_failed',
            origin: WorkflowRunAutomationOriginV1Schema.parse({ kind: 'automation', automationId: INVESTIGATION }),
          })] });
        }
      }
      return json({ error: 'route_not_found' }, 404);
    } });
  disposals.push(() => account.dispose());
  return account;
}

function noticeButtons(screen: Awaited<ReturnType<typeof renderScreen>>, word: string) {
  return [...new Set(screen.root.findAll((node) => String(node.props.testID ?? '').endsWith(`.number.${word}`))
    .map((node) => node.props.testID as string))];
}

async function openNoticeRow(screen: Awaited<ReturnType<typeof renderScreen>>, id: string) {
  routerPush.mockClear();
  const row = screen.root.findAll((node) => /^inbox\.item\./u.test(String(node.props.testID ?? '')) && String(node.props.testID).endsWith(id)
    && typeof node.props.onPress === 'function')[0]!;
  await act(async () => { await row.props.onPress(); });
  await waitForHomeGovernance(() => expect(routerPush).toHaveBeenCalled());
  return String(routerPush.mock.calls[0]?.[0]);
}

const basketsCheckRoute = `/monitoring/check?automation=${BASKETS}&trigger=${TRIGGER}`;

it('draws a number’s notice on the numbers it was written with, and lets the person change only a check that is theirs', async () => {
  await home();
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="number" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(drawnCurves(screen)).toHaveLength(2));
  const curves = drawnCurves(screen);
  // Needs you begins with what has waited longest.
  expect(curves.map((curve) => curve.points[curve.pointIndex].value)).toEqual([12, 41]);
  expect(curves.map((curve) => curve.limit)).toEqual([undefined, { value: 50, side: 'below' }]);
  const buttons = (word: string) => noticeButtons(screen, word);
  expect(buttons('open')).toEqual([]);
  expect(buttons('ask')).toHaveLength(2);
  await waitForHomeGovernance(() => expect(buttons('pause')).toEqual([expect.stringContaining('specimen-baskets')]));
  expect(buttons('change')).toEqual([expect.stringContaining('specimen-baskets')]);
  // The curve comes with the notice: neither its View nor the check's looks are read for it.
  expect(requested.filter((path) => path.includes('workflow-storage'))).toEqual([]);
  const press = screen.root.findAll((node) => String(node.props.testID ?? '').endsWith('specimen-baskets.number.chart') && typeof node.props.onPress === 'function')[0]!;
  await act(async () => { await press.props.onPress(); });
  expect(String(routerPush.mock.calls[0]?.[0])).toContain('view-specimen-baskets');
  // The title leads to the check itself. An unbound notice still leads to its View even with a check on that View.
  // …at the crossing this notice is about, not at whatever is newest there.
  const baskets = curves.find((curve) => curve.limit)!;
  const opened = new URL(await openNoticeRow(screen, 'specimen-baskets'), 'https://app.test');
  expect(String(opened)).toContain(basketsCheckRoute);
  expect(opened.searchParams.get('crossing')).toBe(String(baskets.points[baskets.pointIndex].periodEnd));
  const other = buttons('ask').map((id) => id.slice(0, -'.number.ask'.length)).find((id) => !id.endsWith('specimen-baskets'))!;
  expect(await openNoticeRow(screen, other)).toContain('/view-specimen-signups?');
}, 60_000);

it('reads just the opened Inbox notice’s investigation and opens that report', async () => {
  const requests: unknown[] = [];
  const { serverId } = await home('original', request => requests.push(request));
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="number" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => {
    expect(drawnCurves(screen)).toHaveLength(2);
    expect(noticeButtons(screen, 'pause')).toEqual([expect.stringContaining('specimen-baskets')]);
    expect(noticeButtons(screen, 'open')).toEqual([expect.stringContaining('specimen-baskets')]);
  });
  expect(requests).toEqual([]);

  if (!serverId) throw new Error('Expected an active Home');
  await screen.update(<ListPresentationProvider value="page">
    <InboxStatesSpecimen scene="number" focusedItem={{ kind: 'notice', id: 'specimen-baskets', serverId }} />
  </ListPresentationProvider>);
  await waitForHomeGovernance(() => expect(noticeButtons(screen, 'see')).toEqual([expect.stringContaining('specimen-baskets')]));
  const [see] = noticeButtons(screen, 'see');
  if (!see) throw new Error('Expected the investigation report');
  await screen.pressByTestIdAsync(see);
  expect(String(routerPush.mock.lastCall?.[0])).toContain('baskets-crossing-report');
  expect(requests).toEqual([
    expect.objectContaining({ automationId: INVESTIGATION, occurrenceKey: expect.any(String), projection: 'membership', limit: 1 }),
  ]);
}, 60_000);

it.each([
  ['same-name', true],
  ['renamed', true],
  ['removed', false],
  ['removed-trigger', false],
] as const)('keeps the chart and targets its exact check after %s', async (variant, checkExists) => {
  await home(variant);
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="number" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => {
    expect(drawnCurves(screen).map(curve => curve.points[curve.pointIndex].value)).toEqual([12, 41]);
    const sets = getStorage().getState().workflowTriggerSetsById;
    expect(sets[variant === 'removed-trigger' ? BASKETS : 'baskets-sibling']?.triggers.map(trigger => trigger.id)).toContain(SIBLING_TRIGGER);
    const expected = checkExists ? [expect.stringContaining('specimen-baskets')] : [];
    expect(noticeButtons(screen, 'pause')).toEqual(expected);
    expect(noticeButtons(screen, 'change')).toEqual(expected);
  });
  const route = await openNoticeRow(screen, 'specimen-baskets');
  expect(route).toContain(checkExists ? basketsCheckRoute : '/view-specimen-baskets?');
}, 60_000);

it('gives the number of a check without a chart the same card, and opens its check everywhere', async () => {
  await home();
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="numberCheck" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(drawnCurves(screen)).toHaveLength(1));
  const [curve] = drawnCurves(screen);
  expect(curve.points[curve.pointIndex].value).toBe(412);
  expect(curve.limit).toEqual({ value: 250, side: 'above' });
  await waitForHomeGovernance(() => expect(noticeButtons(screen, 'pause')).toHaveLength(1));
  expect(noticeButtons(screen, 'change')).toHaveLength(1);
  expect(noticeButtons(screen, 'ask')).toHaveLength(1);
  const target = `${basketsCheckRoute}&crossing=${curve.points[curve.pointIndex].periodEnd}`;
  const atCheck = (route: unknown) => {
    const opened = new URL(String(route), 'https://app.test');
    return `${opened.pathname}?automation=${opened.searchParams.get('automation')}&trigger=${opened.searchParams.get('trigger')}&crossing=${opened.searchParams.get('crossing')}`;
  };
  expect(atCheck(await openNoticeRow(screen, 'specimen-baskets'))).toBe(target);
  routerPush.mockClear();
  const press = screen.root.findAll((node) => String(node.props.testID ?? '').endsWith('specimen-baskets.number.chart') && typeof node.props.onPress === 'function')[0]!;
  await act(async () => { await press.props.onPress(); });
  await waitForHomeGovernance(() => expect(atCheck(routerPush.mock.lastCall?.[0])).toBe(target));
  const ask = () => screen.root.findAll((node) => String(node.props.testID ?? '').endsWith('specimen-baskets.number.ask') && typeof node.props.onPress === 'function')[0];
  await waitForHomeGovernance(() => expect(ask()!.props.disabled).toBeFalsy());
  act(() => { ask()!.props.onPress(); });
  const source: InvestigationSource = screen.root.findAllByType(InvestigationStart)[0]!.props.sources[0];
  expect(source.evidence).toMatch(/Reported: 412 for .*\n.*Limit: above 250/s);
  expect(source.evidence).toContain(`Check: ${basketsCheckRoute}`);
  expect(source.evidence).not.toContain('Chart:');
  // Once an Agent was asked there is only the check to open, and the card says so.
  await act(async () => { registerInboxInvestigation(captureActiveServerAccountScopeLifetime()!.scope, 'asked-session', [source.itemKey!]); });
  await waitForHomeGovernance(() => expect(noticeButtons(screen, 'open')).toHaveLength(1));
  expect(screen.getTextContent()).toContain('Open the check');
  expect(screen.getTextContent()).not.toContain('Open the chart');
  routerPush.mockClear();
  await screen.pressByTestIdAsync(noticeButtons(screen, 'open')[0]!);
  await waitForHomeGovernance(() => expect(atCheck(routerPush.mock.lastCall?.[0])).toBe(target));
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

it('names the View of a notice its Home could not name', async () => {
  await home();
  getStorage().getState().applyArtifacts([{ id: 'view-specimen-sealed', header: { title: 'Paid orders' }, title: 'Paid orders',
    headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true }]);
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="numberSealed" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Your alert was reached'));
  expect(screen.getTextContent()).toContain('Paid orders');
}, 60_000);

it('shows somebody told by another person’s check its number and curve, and offers only the chart', async () => {
  await home();
  getStorage().getState().applyArtifacts(['told', 'back', 'sealed'].map(id => ({ id: `view-specimen-shared-${id}`, header: { title: `Orders ${id}` }, title: `Orders ${id}`,
    headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true })));
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="numberShared" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(drawnCurves(screen)).toHaveLength(2));
  const told = drawnCurves(screen).find(curve => curve.points[curve.pointIndex].value === 12);
  expect(told.limit).toEqual({ value: 5, side: 'above' });
  const label = (id: string) => String(screen.root.findAll(node => String(node.props.testID ?? '').endsWith(`:${id}`)
    && typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel);
  const period = (curve: typeof told) => new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' })
    .format(curve.points[curve.pointIndex].periodEnd);
  await waitForHomeGovernance(() => expect(label('specimen-shared-told')).toContain('Orders told'));
  expect(label('specimen-shared-told')).toContain('A check on a shared chart noticed something');
  expect(label('specimen-shared-told')).toContain(`12 on ${period(told)}`);
  expect(label('specimen-shared-told')).toContain('Above 5');
  // Back within the limit: the number alone, never as if 4 were above 5.
  expect(label('specimen-shared-back')).toContain('A shared chart is back to normal');
  expect(label('specimen-shared-back')).toContain('4 on ');
  expect(label('specimen-shared-back')).not.toContain('Above 5');
  // The limit is the wish of whoever set the check up.
  expect(screen.getTextContent()).not.toContain('You wanted to know');
  // Without a curve the row is what it was: what happened and where.
  expect(label('specimen-shared-sealed').split(/\s*·\s*/)).toEqual(['A check on a shared chart noticed something', 'Orders sealed']);
  expect(noticeButtons(screen, 'open')).toHaveLength(2);
  for (const word of ['ask', 'see', 'change', 'pause', 'resume']) expect(noticeButtons(screen, word)).toEqual([]);
  for (const id of ['told', 'back', 'sealed']) expect(await openNoticeRow(screen, `specimen-shared-${id}`)).toContain(`/view-specimen-shared-${id}?`);
  const open = noticeButtons(screen, 'open').find(id => id.includes('shared-told'))!;
  routerPush.mockClear();
  await screen.pressByTestIdAsync(open);
  await waitForHomeGovernance(() => expect(String(routerPush.mock.lastCall?.[0])).toContain('/view-specimen-shared-told?'));
}, 60_000);

it('says an hourly notice in the reader’s own hours, in its row and what an Agent is asked', async () => {
  await home();
  const own = (at: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(at);
  const label = (screen: Awaited<ReturnType<typeof renderScreen>>) => String(screen.root.findAll(node => String(node.props.testID ?? '').endsWith(':specimen-hourly')
    && typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel);
  const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="numberHourly" /></ListPresentationProvider>);
  disposals.push(() => screen.unmount());
  await waitForHomeGovernance(() => expect(drawnCurves(screen)).toHaveLength(1));
  const { points } = drawnCurves(screen)[0];
  const latest = `41 at ${own(points[7].periodEnd)}.`;
  const earlier = `44 at ${own(points[4].periodEnd)}.`;
  for (const words of [latest, earlier]) expect(label(screen)).toContain(words);
  expect(label(screen)).not.toContain('UTC');
  const ask = () => screen.root.findAll((node) => String(node.props.testID ?? '').endsWith('specimen-hourly.number.ask') && typeof node.props.onPress === 'function')[0];
  await waitForHomeGovernance(() => { expect(ask()).toBeDefined(); expect(ask()!.props.disabled).toBeFalsy(); });
  act(() => { ask()!.props.onPress(); });
  const evidence: string = screen.root.findAllByType(InvestigationStart)[0]?.props.sources[0].evidence;
  for (const words of [latest, earlier]) expect(evidence.split('\n')[0]).toContain(words);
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
