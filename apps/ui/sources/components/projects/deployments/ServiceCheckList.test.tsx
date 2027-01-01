import { afterEach, expect, it } from 'vitest';

import { Text } from 'react-native';

import { act } from 'react-test-renderer';
import { resolveManagedMachineEnrollmentRolesV1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// The real sync owner under the canonical Account/RPC boundary; the rows are the managed inventory's own shape.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { ServiceCheckList, useServiceCheckSelection } = await import('./ServiceCheckList');
const { WorkspaceDestinationRow } = await import('@/components/appShell/workspace/WorkspaceDestinationRow');
const { buildServiceCheckHref } = await import('./deploymentNavigation');

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const NOW = Date.UTC(2026, 10, 16, 10, 0, 0);
const result = (status: 'up' | 'down' | 'degraded', minutesAgo: number, latencyMs?: number) => ({
  status, observedAt: NOW - minutesAgo * 60_000, evidence: { kind: 'none' }, ...(latencyMs === undefined ? {} : { latencyMs }),
});
const row = (key: string, target: string, lastResults: unknown, enabled = true) => ({
  kind: 'configuredCheck', key, scope: { serverId: 'server-1', accountId: 'account-1' }, automationId: `a-${key}`, triggerId: `t-${key}`,
  native: { name: `${target} availability`, templateVersion: 1, enabled, triggers: [] },
  definitionFacts: { kind: 'available', observerMachineId: null, checks: [{ checkId: key, name: 'HTTP', targetLabel: target, titleTarget: { kind: 'host', label: new URL('https://' + target).hostname }, periodMs: 60_000, domainId: null }] },
  lastResults,
}) as never;
const results = (status: 'up' | 'down' | 'degraded', latencyMs: number) => ({ kind: 'available', checks: [{ checkId: 'c', result: result(status, 1, latencyMs),
  recentResults: [result('up', 3, 120), result('up', 2, 130), result(status, 1, latencyMs)], recentResultsCoverage: 'complete',
  ...(status === 'up' ? {} : { failingSince: NOW - 60_000, failureStreak: 1 }),
  history: { lastObservedAt: NOW, uptimePercent: status === 'up' ? 99.98 : 93.1, days: [] } }] });
const SELECTION = { selectedKey: null, onSelect: () => {}, onSelectedRow: () => {} };

it('Monitoring lists what needs the person first, says healthy checks quietly, and draws each row’s bars', async () => {
  const rows = [
    row('ok', 'billing.acme.dev/health', results('up', 142)),
    row('down', 'n8n.acme.dev', results('down', 900)),
    row('paused', 'status.acme.dev', results('up', 88), false),
    row('new', 'api.acme.dev/health', { kind: 'neverObserved' }),
  ];
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={rows} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
      selection={SELECTION} accessibilityLabel="Checks" grouping="attention" />,
  );
  const text = screen.getTextContent();
  expect(text.indexOf('Needs you')).toBeGreaterThanOrEqual(0);
  // The failing check stands in Needs you, before the Checks section and the healthy rows.
  expect(text.indexOf('n8n.acme.dev')).toBeLessThan(text.indexOf('billing.acme.dev'));
  expect(text.indexOf('n8n.acme.dev')).toBeGreaterThan(text.indexOf('Needs you'));
  expect(text).toContain('Down');
  expect(text).toContain('Paused');
  expect(text).toContain('Waiting for the first check');
  // Healthy stays quiet: no state word for a passing check, only its figures.
  expect(text).not.toContain('Passing');
  expect(text).toContain('99.98%');
  expect(screen.findHostByTestId('services.checks.row.a-ok.t-ok')).toBeTruthy();
});

it('offers each Check row to the workspace as the Check page its press opens where no pane fits', async () => {
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[row('ok', 'billing.acme.dev/health', results('up', 142))]}
      scope={{ serverId: 'server-1', accountId: 'account-1' } as never} selection={SELECTION} accessibilityLabel="Checks" />,
  );
  expect(screen.findAllByType(WorkspaceDestinationRow).map(node => node.props.href))
    .toEqual([buildServiceCheckHref({ serverId: 'server-1', automationId: 'a-ok', triggerId: 't-ok' })]);
});

// Design review N2: a host the title names is said once; the row's meta keeps only the path beyond it.
it('says an HTTP check\'s host once, in its title, and keeps only the path as meta', async () => {
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[row('ok', 'billing.acme.dev/health', results('up', 142))]}
      scope={{ serverId: 'server-1', accountId: 'account-1' } as never} selection={SELECTION} accessibilityLabel="Checks" />,
  );
  const text = screen.getTextContent();
  expect(text.match(/billing\.acme\.dev/g)).toHaveLength(1);
  expect(text).toContain('/health');
});

// The row and its opened detail use the Check kind and saved target together.
it('names an opened Check by what it checks, as its row does', async () => {
  const rows = [row('down', 'n8n.acme.dev', results('down', 900))];
  const neighbor = row('other', 'other.acme.dev', results('up', 120));
  function Harness({ shownRows }: Readonly<{ shownRows: typeof rows }>) {
    const { selection, details } = useServiceCheckSelection(true);
    return (
      <>
        {shownRows.length > 0 ? <ServiceCheckList testID="monitoring.checks" rows={shownRows} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
          selection={selection} accessibilityLabel="Checks" /> : <Text testID="checks.empty" />}
        {details ? <Text testID="pane.title">{details.header.title}</Text> : null}
        {details ? <Text testID="pane.subtitle">{String(details.header.subtitle ?? '')}</Text> : null}
        {details ? details.content : null}
      </>
    );
  }
  const screen = await renderScreen(<Harness shownRows={[...rows, neighbor]} />);
  const expectedName = 'HTTP · n8n.acme.dev';
  expect(screen.getTextContent()).toContain(expectedName);
  await screen.pressByTestIdAsync('services.checks.row.a-down.t-down');
  const title = screen.findHostByTestId('pane.title');
  expect(title?.props.children).toBe(expectedName);
  expect(screen.getTextContent()).not.toContain('n8n.acme.dev availability');
  // What it is stands under the name in the pane's band (lab A3), never again as the body's first line (R2-D2).
  expect(screen.findHostByTestId('pane.subtitle')?.props.children).toContain('HTTP');
  expect(screen.findByTestId('services.check.meta')).toBeNull();
  await screen.update(<Harness shownRows={rows} />);
  expect(screen.findHostByTestId('pane.title')?.props.children).toBe(expectedName);
  await screen.update(<Harness shownRows={[]} />);
  expect(screen.findHostByTestId('checks.empty')).not.toBeNull();
  expect(screen.findHostByTestId('pane.title')).toBeNull();
});

// MONITOR-ACCEPT-1116 F1 (live: "eadc runs this check and is offline" while eadc reported every minute and the Machines
// list called it online). A Machine's heartbeat moves its activity, not its record: the row must follow the presence
// owner's pushed answer, not a reading frozen when the record last changed.
it('shows and announces a stale check while its observing Machine is offline, and follows its heartbeat', async () => {
  const observer = createMachineFixture({ id: 'observer-1', active: false, activeAt: Date.now() - 3_600_000, storageMode: 'plain' });
  const scope = await account.restore({ machines: [observer] });
  storage.getState().applyMachineActivityUpdates([{ id: observer.id, active: false, activeAt: Date.now() - 3_600_000 }],
    { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const watched = { ...(row('ok', 'n8n.acme.dev', results('up', 142)) as object), scope,
    definitionFacts: { kind: 'available', observerMachineId: observer.id,
      checks: [{ checkId: 'ok', name: 'HTTP', targetLabel: 'n8n.acme.dev', titleTarget: { kind: 'host', label: 'n8n.acme.dev' }, periodMs: 60_000, domainId: null }] } } as never;
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[watched]} scope={scope as never} selection={SELECTION} accessibilityLabel="Checks" />,
  );
  const rowLabel = () => screen.findHostByTestId('services.checks.row.a-ok.t-ok')?.props.accessibilityLabel;
  expect(screen.getTextContent()).toContain('is offline');
  expect(rowLabel()).toContain('Not checked since');
  expect(rowLabel()).not.toContain('Passing');
  await act(async () => {
    storage.getState().applyMachineActivityUpdates([{ id: observer.id, active: true, activeAt: Date.now() }],
      { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  });
  expect(screen.getTextContent()).not.toContain('is offline');
  expect(rowLabel()).toContain('Passing, 142 ms');
});

const SANDBOX = resolveManagedMachineEnrollmentRolesV1({ kind: 'guestProcess' } as never)!;
const SERVER = resolveManagedMachineEnrollmentRolesV1({ kind: 'dedicatedDaemonUser' } as never)!;
const DEPLOY_TARGET = resolveManagedMachineEnrollmentRolesV1({ kind: 'dedicatedDaemonUser', role: 'deployTarget' } as never)!;

// A check saved on a sandbox stood at "Waiting for the first check" for ever: its machine runs Sessions only.
it.each([
  ['a sandbox', SANDBOX, false],
  ['a server', SERVER, false],
  ['a deploy target', DEPLOY_TARGET, true],
  ['a machine without saved roles', undefined, true],
] as const)('waits for the first check only where one can come: %s', async (_name, rolesV1, runsChecks) => {
  const base = createMachineFixture({ id: 'observer-roles', active: true, activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain' });
  const observer = { ...base, metadata: { ...base.metadata!, displayName: 'qa-box', ...(rolesV1 ? { rolesV1 } : {}) } };
  const scope = await account.restore({ machines: [observer] });
  const watched = (key: string, lastResults: unknown) => ({ ...(row(key, `${key}.acme.dev`, lastResults) as object), scope,
    definitionFacts: { kind: 'available', observerMachineId: observer.id,
      checks: [{ checkId: key, name: 'HTTP', targetLabel: `${key}.acme.dev`, titleTarget: { kind: 'host', label: `${key}.acme.dev` }, periodMs: 60_000, domainId: null }] } }) as never;
  const screen = await renderScreen(<ServiceCheckList testID="monitoring.checks" rows={[watched('new', { kind: 'neverObserved' }), watched('old', results('up', 142))]}
    scope={scope} selection={SELECTION} accessibilityLabel="Checks" />);
  try {
    const text = screen.getTextContent();
    const label = (key: string) => screen.findHostByTestId(`services.checks.row.a-${key}.t-${key}`)?.props.accessibilityLabel;
    expect(text.includes('Waiting for the first check')).toBe(runsChecks);
    expect(text.includes('qa-box doesn’t run checks')).toBe(!runsChecks);
    // Results kept from before the role was switched off are not today's answer.
    expect(label('old').includes('Not checked since')).toBe(!runsChecks);
    expect(label('old').includes('Passing')).toBe(runsChecks);
  } finally { await screen.unmount(); }
});

it('says a card’s last figure as the last one only while nothing checks it', async () => {
  const observer = createMachineFixture({ id: 'observer-cards', active: true, activeAt: Date.now(),
    presenceProtocolVersion: 1, storageMode: 'plain' });
  const scope = await account.restore({ machines: [observer] });
  const watched = (key: string, lastResults: unknown) => ({ ...(row(key, `${key}.acme.dev`, lastResults) as object), scope,
    definitionFacts: { kind: 'available', observerMachineId: observer.id,
      checks: [{ checkId: 'c', name: key, targetLabel: `${key}.acme.dev`, titleTarget: { kind: 'host', label: `${key}.acme.dev` }, periodMs: 60_000, domainId: null }] } }) as never;
  const measured = { ...result('up', 1), measurements: { measure: 'errorRate', unit: '1', value: 0.02 } };
  const screen = await renderScreen(<ServiceCheckList testID="monitoring.checks" presentation="grid" scope={scope} selection={SELECTION}
    accessibilityLabel="Checks" rows={[watched('web', results('up', 142)),
      watched('errors', { kind: 'available', checks: [{ checkId: 'c', result: measured, recentResults: [measured], recentResultsCoverage: 'complete' }] })]} />);
  // Cards wait for their width: the window is the platform boundary.
  await act(async () => {
    for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 800 } } });
    }
  });
  try {
    expect(screen.getTextContent()).toContain('142 ms');
    expect(screen.getTextContent()).toContain('Error rate 2%');
    expect(screen.getTextContent()).not.toMatch(/Last re(sponse|sult)/);
    await act(async () => storage.getState().applyMachineActivityUpdates([{ id: observer.id, active: false, activeAt: Date.now() + 1 }],
      { sourceServerId: scope.serverId, sourceAccountId: scope.accountId }));
    expect(screen.getTextContent()).toContain('Last response 142 ms');
    expect(screen.getTextContent()).toContain('Last result: Error rate 2%');
  } finally { await screen.unmount(); }
});

it('announces Paused before a retained passing result and announces stale when resumed offline', async () => {
  const observer = createMachineFixture({ id: 'observer-paused', active: true, activeAt: Date.now(),
    presenceProtocolVersion: 1, storageMode: 'plain' });
  const scope = await account.restore({ machines: [observer] });
  const watched = {
    ...(row('ok', 'billing.acme.dev/health', results('up', 142)) as object), scope,
    definitionFacts: { kind: 'available', observerMachineId: observer.id,
      checks: [{ checkId: 'ok', name: 'HTTP', targetLabel: 'billing.acme.dev/health', titleTarget: null, periodMs: 60_000, domainId: null }] },
  };
  const page = (enabled: boolean) => <ServiceCheckList testID="monitoring.checks"
    rows={[{ ...watched, native: { ...(watched as { native?: object }).native, enabled } } as never]}
    scope={scope} selection={SELECTION} accessibilityLabel="Checks" />;
  const screen = await renderScreen(page(true));
  try {
    const label = () => screen.findHostByTestId('services.checks.row.a-ok.t-ok')?.props.accessibilityLabel;
    expect(label()).toContain('Passing');
    await screen.update(page(false));
    expect.soft(label()).toContain('Paused');
    expect.soft(label()).not.toContain('Passing');
    await act(async () => storage.getState().applyMachineActivityUpdates([{ id: observer.id, active: false, activeAt: Date.now() + 1 }],
      { sourceServerId: scope.serverId, sourceAccountId: scope.accountId }));
    expect.soft(label()).toContain('Paused');
    await screen.update(page(true));
    expect(label()).toContain('Not checked since');
    expect(label()).not.toContain('Passing');
  } finally { await screen.unmount(); }
});

// MONITOR-ACCEPT-1116 F9: Services → Checks (no sections) leads with what fails, as lab A1 does.
it('lists a failing check before healthy ones without sections', async () => {
  const rows = [row('ok', 'billing.acme.dev/health', results('up', 142)), row('down', 'n8n.acme.dev', results('down', 900))];
  const screen = await renderScreen(
    <ServiceCheckList testID="services.checks" rows={rows} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
      selection={SELECTION} accessibilityLabel="Checks" />,
  );
  const text = screen.getTextContent();
  expect(text).not.toContain('Needs you');
  expect(text.indexOf('n8n.acme.dev')).toBeLessThan(text.indexOf('billing.acme.dev'));
});

// MONITOR-ACCEPT-1116 F6: until results and the definition arrive, a row never says the saved automation's name it
// would then flip from, and no section is decided yet.
it('reserves titles and sections while results and definitions arrive', async () => {
  const pending = { ...(row('down', 'n8n.acme.dev', { kind: 'loading' }) as object), definitionFacts: { kind: 'loading' } } as never;
  const loaded = row('ok', 'billing.acme.dev/health', { kind: 'loading' });
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[pending, loaded]} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
      selection={SELECTION} accessibilityLabel="Checks" grouping="attention" />,
  );
  const text = screen.getTextContent();
  expect(text).not.toContain('n8n.acme.dev availability');
  expect(text).not.toContain('Needs you');
});

// DBW-UI-INSIGHTS-4 review §3 #1/#2 (D33): a Key flow row is named by its flow; a breached limit reads Failing and says
// its measurement on line 2, never as an unreachable target's Down or a slow answer.
it('names a failing Key flow by its flow and says its measurement, as Failing rather than Down', async () => {
  const keyFlow = { name: 'Checkout', environmentId: 'env-prod', serviceName: 'billing-api', windowMs: 600_000,
    measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' }, threshold: { operator: 'above', value: 800 } };
  const measured = (minutesAgo: number, value: number) => ({ ...result(value > 800 ? 'degraded' : 'up', minutesAgo, value),
    measurements: { measure: 'p95', unit: 'ms', basis: 'metric_points', producers: [], completeness: 'complete', reasons: [], value,
      window: { since: NOW - (minutesAgo + 10) * 60_000, until: NOW - minutesAgo * 60_000 } } });
  const flow = { ...(row('flow', 'billing.acme.dev', { kind: 'available', checks: [{ checkId: 'flow', result: measured(1, 1420),
    recentResults: [measured(3, 240), measured(2, 1380), measured(1, 1420)], recentResultsCoverage: 'complete',
    failingSince: NOW - 2 * 60_000, failureStreak: 2, history: { lastObservedAt: NOW, uptimePercent: 99.4, days: [] } }] }) as object),
  definitionFacts: { kind: 'available', observerMachineId: null, checks: [{ checkId: 'flow', name: 'Key flow', targetLabel: 'POST /checkout',
    periodMs: 60_000, domainId: null, keyFlow }] } } as never;
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[flow]} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
      selection={SELECTION} accessibilityLabel="Checks" />,
  );
  const text = screen.getTextContent();
  expect(text).toContain('Checkout');
  expect(text).toContain('Failing');
  expect(text).not.toContain('Down');
  // Wide, the Response column states the measured value once; line 2 says what it was judged on (P8 U2).
  expect(text.match(/1\.42/g)).toHaveLength(1);
  expect(text).toMatch(/Key flow · p95 over 10 min, limit 800/);
  expect(text).not.toContain('usually');
});

// R253: on a phone a failing check's cause is its message; at the largest text it takes a second line rather than
// ending at "limi…" before the threshold it was judged on.
it('gives a failing check’s cause a second line on a phone', async () => {
  const keyFlow = { name: 'Checkout', environmentId: 'env-prod', serviceName: 'billing-api', windowMs: 600_000,
    measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' }, threshold: { operator: 'above', value: 800 } };
  const measured = (minutesAgo: number, value: number) => ({ ...result(value > 800 ? 'degraded' : 'up', minutesAgo, value),
    measurements: { measure: 'p95', unit: 'ms', basis: 'metric_points', producers: [], completeness: 'complete', reasons: [], value,
      window: { since: NOW - (minutesAgo + 10) * 60_000, until: NOW - minutesAgo * 60_000 } } });
  const flow = { ...(row('flow', 'billing.acme.dev', { kind: 'available', checks: [{ checkId: 'flow', result: measured(1, 1420),
    recentResults: [measured(2, 1380), measured(1, 1420)], recentResultsCoverage: 'complete',
    failingSince: NOW - 2 * 60_000, failureStreak: 2, history: { lastObservedAt: NOW, uptimePercent: 99.4, days: [] } }] }) as object),
  definitionFacts: { kind: 'available', observerMachineId: null, checks: [{ checkId: 'flow', name: 'Key flow', targetLabel: 'POST /checkout',
    periodMs: 60_000, domainId: null, keyFlow }] } } as never;
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[flow]} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
      selection={SELECTION} accessibilityLabel="Checks" />,
  );
  // The window is the platform boundary: every measured container reports a 390 px phone width.
  await act(async () => {
    for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } });
    }
  });
  const cause = screen.root.findAll((node) => node.type === Text
    && /limit 800/.test(String([node.props.children].flat().join(''))))[0];
  expect(cause).toBeDefined();
  expect(cause.props.numberOfLines).toBeUndefined();
});

// Lab B3: 24 bars leave a phone's line room for the uptime and the response; a state without a tone starts the line instead
// of pushing whose check it is into a narrow column beside it.
it('keeps the figures beside the bars and the whole line of a colleague’s waiting check on a phone', async () => {
  const shared = (key: string, lastResults: unknown) => ({ ...(row(key, `${key}.acme.dev`, lastResults) as object), kind: 'sharedCheck', checkId: key,
    native: { name: key, enabled: true }, environment: { id: 'env-desk', title: 'Support desk' }, setUpBy: 'Tomás Ferreira' }) as never;
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[row('own', 'api.acme.dev', results('up', 250)), shared('mail', { kind: 'neverObserved' })]}
      scope={{ serverId: 'server-1', accountId: 'account-1' } as never} selection={SELECTION} accessibilityLabel="Checks" />,
  );
  await act(async () => {
    for (const node of screen.root.findAll((candidate) => typeof candidate.props.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } });
    }
  });
  // Found by what it is given: a memoized component can't be found by its type.
  const bars = screen.root.findAll((node) => node.props.slots !== undefined && Array.isArray(node.props.cells));
  expect([...new Set(bars.map((node) => node.props.cells.length))]).toEqual([24]);
  expect(bars[0]!.props.cells.slice(-3).every((cell: { tone: string }) => cell.tone !== 'empty')).toBe(true);
  const line = screen.root.findAll((node) => node.type === Text && /Tomás Ferreira/.test(String([node.props.children].flat().join(''))))[0];
  expect(String(line?.props.children)).toMatch(/^Waiting for the first check · .*Support desk · Set up by Tomás Ferreira/u);
});

// A card fits its rows at one row height each (WidgetFrameBodyRowsContext), so a failing cause ellipsizes on its one
// line there and the Check page, one press away, carries it whole.
it('keeps a failing check’s cause to one line inside a card', async () => {
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const down = { ...(row('api', 'billing.acme.dev/health', { kind: 'available', checks: [{ checkId: 'api',
    result: { ...result('down', 1, 0), statusCode: 502 },
    recentResults: [result('up', 2, 120), { ...result('down', 1, 0), statusCode: 502 }], recentResultsCoverage: 'complete',
    failingSince: NOW - 2 * 60_000, failureStreak: 2, history: { lastObservedAt: NOW, uptimePercent: 99.4, days: [] } }] }) as object) } as never;
  const screen = await renderScreen(
    <WidgetFrameBodyRowsContext.Provider value={3}>
      <ServiceCheckList testID="monitoring.checks" rows={[down]} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
        selection={SELECTION} accessibilityLabel="Checks" />
    </WidgetFrameBodyRowsContext.Provider>,
  );
  const lines = screen.root.findAll((node) => node.type === Text && node.props.numberOfLines !== undefined
    && /since/.test(String([node.props.children].flat().join(''))));
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) expect(line.props.numberOfLines).toBe(1);
});

// PAGE-ACCEPT-176 R12-D5: a loopback check leads with its kind and the service it watches; the address it reaches is
// meta on its second line, never the lead and never dropped.
it('leads a loopback check with what it watches and keeps its endpoint as meta', async () => {
  const loopback = { ...(row('web', '127.0.0.1:8080/health', results('up', 12)) as unknown as Record<string, unknown>),
    definitionFacts: { kind: 'available', observerMachineId: null, checks: [{ checkId: 'web', name: 'HTTP', targetLabel: '127.0.0.1:8080/health',
      titleTarget: { kind: 'service', label: 'web' }, periodMs: 60_000, domainId: null }] } } as never;
  const screen = await renderScreen(
    <ServiceCheckList testID="monitoring.checks" rows={[loopback]} scope={{ serverId: 'server-1', accountId: 'account-1' } as never}
      selection={SELECTION} accessibilityLabel="Checks" />,
  );
  const text = screen.getTextContent();
  expect(text).toContain('HTTP · web');
  expect(text).toContain('127.0.0.1:8080/health');
  expect(text.indexOf('HTTP · web')).toBeLessThan(text.indexOf('127.0.0.1:8080/health'));
});
