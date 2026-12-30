import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { getWidgetSizeFootprintV1, type WidgetSizeV1 } from '@happier-dev/protocol/widgets';
import { LocalServiceLaunchTargetV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';

import { DeploymentStatusWidgetView } from '@/components/projects/deployments/DeploymentStatusWidget';
import { YourHomeWidgetView } from '@/components/hub/yourHome/YourHomeWidgetBody';
import { buildYourHomeModel } from '@/components/hub/yourHome/yourHomeModel';
import { LatestRunsBody } from '@/components/automations/home/AutomationsLatestRunsSection';
import { projectLatestAutomationRuns } from '@/components/automations/home/latestAutomationRuns';
import { createHomeLatestAutomationRunsFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { AllChecksWidgetView, ServiceCheckWidgetLoading, ServiceCheckWidgetView } from '@/components/projects/deployments/ServiceCheckWidget';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { LocalServicesGlanceView } from '@/components/sessions/companion/glances/LocalServicesGlance';
import { MachineFleetWidgetView } from '@/components/machines/widgets/MachineFleetWidget';
import { MachineWidgetState } from '@/components/machines/widgets/machineWidgetKit';
import { createHomeFleetWidgetFixture } from '@/dev/testkit/fixtures/homeFleetWidgetFixture';
import { Text } from '@/components/ui/text/Text';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import {
  WidgetFrameBodyCaptionContext,
  WidgetFrameBodyIdentityContext,
  WidgetFrameBodyMetaContext,
  type WidgetFrameBodyIdentity,
} from '@/components/widgets/frame/widgetFrameBodyCaption';
import { createDeploymentStatusItemFixture, type DeploymentStatusItemFixture } from '@/dev/testkit/fixtures/deploymentStatusItemFixtures';
import { createKeyFlowFixture, createServiceCheckRowFixture } from '@/dev/testkit/fixtures/serviceCheckRowFixtures';
import { t } from '@/text';

/**
 * Dev-only (lab `p7Surfaces` home / homep): the Check widget on Home over fixture Checks — a failing Key flow
 * ("Checkout"), a Key flow with no traffic ("Assist") and a passing HTTP check — in the Home frame, each card named
 * by what its body lends. `?phone=1` is the one-column phone width.
 */
const MINUTE = 60_000;
const NOW = Math.floor(Date.now() / MINUTE) * MINUTE;

type Card = Readonly<{ id: string; row: ManagedConfiguredCheckRow; environment: string | null; size: WidgetSizeV1 }>;

const CARDS: readonly Card[] = [
  { id: 'checkout', size: 'medium', environment: 'Production', row: createServiceCheckRowFixture({ key: 'checkout', state: 'failing', failingValue: 1420,
    nowMs: NOW, keyFlow: createKeyFlowFixture('Checkout', { limitMs: 800, routes: ['GET /api/cart', 'POST /checkout'] }) }) },
  { id: 'assist', size: 'medium', environment: 'Production', row: createServiceCheckRowFixture({ key: 'assist', state: 'unknown', nowMs: NOW,
    keyFlow: createKeyFlowFixture('Assist', { limitMs: 4000, routes: ['POST /api/assist/summarize'] }) }) },
  { id: 'health', size: 'medium', environment: null, row: createServiceCheckRowFixture({ key: 'health', state: 'passing', nowMs: NOW,
    target: 'billing.acme.dev/health' }) },
  { id: 'n8n', size: 'medium', environment: null, row: createServiceCheckRowFixture({ key: 'n8n', state: 'down', nowMs: NOW,
    target: 'n8n.acme.dev' }) },
  // Small (lab Check 511/1032×144): the summary beside the dots.
  { id: 'checkout-small', size: 'small', environment: 'Production', row: createServiceCheckRowFixture({ key: 'checkout', state: 'failing',
    failingValue: 1420, nowMs: NOW, keyFlow: createKeyFlowFixture('Checkout', { limitMs: 800, routes: ['GET /api/cart', 'POST /checkout'] }) }) },
];

/** Every saved Check (no Check chosen): one down beyond the first rows, the rest passing (lab Checks). */
const ALL_CHECKS: readonly ManagedConfiguredCheckRow[] = [
  createServiceCheckRowFixture({ key: 'storefront', state: 'passing', nowMs: NOW, target: 'storefront.app/checkout', customName: 'Checkout answers' }),
  createServiceCheckRowFixture({ key: 'docs', state: 'passing', nowMs: NOW, target: 'docs.northwind.dev', customName: 'Docs resolve' }),
  createServiceCheckRowFixture({ key: 'status', state: 'passing', nowMs: NOW, target: 'status.northwind.dev/health', customName: 'Status page' }),
  createServiceCheckRowFixture({ key: 'billing', state: 'down', nowMs: NOW, target: 'billing.northwind.dev/health', customName: 'Billing API answers' }),
  createServiceCheckRowFixture({ key: 'cdn', state: 'passing', nowMs: NOW, target: 'cdn.northwind.dev', customName: 'Assets load' }),
  createServiceCheckRowFixture({ key: 'api', state: 'passing', nowMs: NOW, target: 'api.northwind.dev/v1/health', customName: 'Public API answers' }),
];
const NO_OFFLINE: ReadonlySet<string> = new Set();

const statusItem = (id: string, project: string, title: string, status: 'up' | 'degraded' | 'down') =>
  createDeploymentStatusItemFixture({ id, project, title, status, observedAtMs: NOW - MINUTE });
/** Six apps, one slow (lab Status: "5 of 6 apps answering well"). */
const STATUS_ITEMS: readonly DeploymentStatusItemFixture[] = [
  statusItem('billing-prod', 'Billing service', 'Production', 'degraded'),
  statusItem('storefront-prod', 'Storefront', 'Production', 'up'),
  statusItem('storefront-staging', 'Storefront', 'Staging', 'up'),
  statusItem('docs-prod', 'Docs', 'Production', 'up'),
  statusItem('api-prod', 'Public API', 'Production', 'up'),
  statusItem('status-prod', 'Status page', 'Production', 'up'),
];
const noDemand = () => undefined;

function StatusCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: <DeploymentStatusWidgetView items={STATUS_ITEMS} pending={false} incomplete={false} more={null} retry={null}
      lifetime={null} onFitted={noDemand} serverId="specimen-server" testID={`check-widget.status.${props.size}.body`} />,
  }), [props.size]);
  return (
    <WidgetFrame testID={`check-widget.status.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="pulse" title={t('projects.deployments.monitoring.statusWidgetTitle')} body={body} />
  );
}

/** Your Home at the lab's Small: two machines at work, two sessions waiting, one machine offline. */
const YOUR_HOME = buildYourHomeModel([
  { id: 'studio', name: 'Studio Mac', online: true, lastSeenAt: null, isThisComputer: true, sessions: ['work', 'need', 'need', 'idle'] },
  { id: 'cabin', name: 'Cabin server', online: true, lastSeenAt: null, isThisComputer: false, sessions: ['work'] },
  { id: 'air', name: 'MacBook Air', online: false, lastSeenAt: Date.now() - 3_600_000, isThisComputer: false, sessions: [] },
]);

/** The Home fixture's runs, timed from now so Small can say what ran today. */
const RUNS = (() => {
  const fixture = createHomeLatestAutomationRunsFixture(Date.now());
  return projectLatestAutomationRuns({ ...fixture, count: fixture.runs.length });
})();
const NEVER_OPENS = () => {};

/** Local services on Home (lab Services, Small/Medium): three running on Studio Mac, one Storefront that opens. */
const STOREFRONT_TARGET = LocalServiceLaunchTargetV1Schema.parse({
  id: 'inventory:storefront', source: 'inventory_entry', machineId: 'studio', sessionId: 'session-a', title: 'Storefront',
  subtitle: 'localhost:5173', confidence: 'high', state: 'available', actions: ['open'],
  browserTarget: { kind: 'externalUrl', targetId: 'inventory-loopback:storefront', url: 'http://127.0.0.1:5173/',
    display: { title: 'Storefront', addressLabel: 'localhost:5173' } },
});
const ON_STUDIO = { machineId: 'studio', machineName: 'Studio Mac', status: 'running' as const };
const SERVICES_STATE = {
  kind: 'ready' as const, scope: 'app' as const, degraded: [], runningCount: 3, listedMachineCount: 1,
  rows: [
    { id: 'storefront', title: 'Storefront', detail: ':5173', openTarget: STOREFRONT_TARGET, ...ON_STUDIO },
    { id: 'billing', title: 'Billing API', detail: ':8080', openTarget: null, ...ON_STUDIO },
    { id: 'book', title: 'Component book', detail: ':6006', openTarget: null, ...ON_STUDIO },
  ],
};

function LocalServicesCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: <LocalServicesGlanceView frameStyle="plain" presentation="body" machineName={null} state={SERVICES_STATE}
      onOpen={NEVER_OPENS} onOpenList={NEVER_OPENS} testID={`check-widget.services.${props.size}.body`} />,
  }), [props.size]);
  return (
    <WidgetFrame testID={`check-widget.services.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="hard-drives" title={t('widgetGlances.localServicesTitle')} body={body} />
  );
}

/** Machines on Home (lab Machines): the testkit fleet, two of four online. */
const FLEET = createHomeFleetWidgetFixture(NOW);
const FLEET_INPUT = {};

function FleetCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: <MachineFleetWidgetView testID={`check-widget.fleet.${props.size}.body`} input={FLEET_INPUT} model={FLEET}
      reportWindow={NEVER_OPENS} openMachine={NEVER_OPENS} openIndex={NEVER_OPENS} />,
  }), [props.size]);
  return (
    <WidgetFrame testID={`check-widget.fleet.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="desktop" title={t('machines.widgets.machine_fleet')} body={body} />
  );
}

/** The Suggestion widget whose proposal could not be loaded. */
function SuggestionFailedCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: <MachineWidgetState kind="error" title={t('machines.widgets.body.suggestion.loadFailed')} onRetry={NEVER_OPENS}
      testID={`check-widget.suggestion.${props.size}.body`} />,
  }), [props.size]);
  return (
    <WidgetFrame testID={`check-widget.suggestion.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="desktop" title={t('machines.widgets.machine_cleanup_suggestion')} body={body} />
  );
}

function RunsCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({ kind: 'content' as const, children: <LatestRunsBody rows={RUNS} historyComplete onOpen={NEVER_OPENS} /> }), []);
  return (
    <WidgetFrame testID={`check-widget.runs.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="timer" title={t('homeWidgets.latestRunsTitle')} body={body} />
  );
}

function YourHomeCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: <YourHomeWidgetView model={YOUR_HOME} homeName="Home" testID={`check-widget.home.${props.size}.body`} />,
  }), [props.size]);
  return (
    <WidgetFrame testID={`check-widget.home.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="house" title={t('homeWidgets.yourHomeTitle')} body={body} />
  );
}

function AllChecksCard(props: Readonly<{ size: WidgetSizeV1 }>) {
  const [identity, setIdentity] = React.useState<WidgetFrameBodyIdentity | null>(null);
  const widgetPresentation = React.useMemo(() => ({ size: props.size,
    footprint: getWidgetSizeFootprintV1('home', props.size)! }), [props.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: (
      <WidgetFrameBodyIdentityContext.Provider value={setIdentity}>
        <AllChecksWidgetView rows={ALL_CHECKS} coverage="available" continuation={undefined} scope={null}
          offline={NO_OFFLINE} testID={`check-widget.all.${props.size}.body`} />
      </WidgetFrameBodyIdentityContext.Provider>
    ),
  }), [props.size]);
  return (
    <WidgetFrame testID={`check-widget.all.${props.size}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark="pulse" title={identity?.title ?? t('projects.deployments.monitoring.checks')} body={body} />
  );
}

function CheckCard(props: Readonly<{ card: Card; loading: boolean }>) {
  const [caption, setCaption] = React.useState<string | null>(null);
  const [meta, setMeta] = React.useState<React.ReactNode>(null);
  const [identity, setIdentity] = React.useState<WidgetFrameBodyIdentity | null>(null);
  const widgetPresentation = React.useMemo(() => ({ size: props.card.size,
    footprint: getWidgetSizeFootprintV1('home', props.card.size)! }), [props.card.size]);
  const body = React.useMemo(() => ({
    kind: 'content' as const,
    children: (
      <View style={{ flexGrow: 1 }}>
        <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
          <WidgetFrameBodyMetaContext.Provider value={setMeta}>
            <WidgetFrameBodyIdentityContext.Provider value={setIdentity}>
              {props.loading ? <ServiceCheckWidgetLoading testID={`check-widget.${props.card.id}.body`} />
                : <ServiceCheckWidgetView row={props.card.row} environmentName={props.card.environment} testID={`check-widget.${props.card.id}.body`} />}
            </WidgetFrameBodyIdentityContext.Provider>
          </WidgetFrameBodyMetaContext.Provider>
        </WidgetFrameBodyCaptionContext.Provider>
      </View>
    ),
  }), [props.card, props.loading]);
  return (
    <WidgetFrame testID={`check-widget.${props.card.id}`} frameStyle="card" placement="home" widgetPresentation={widgetPresentation}
      mark={identity?.mark ?? 'pulse'} title={identity?.title ?? t('projects.deployments.monitoring.widgetTitle')}
      {...(caption ? { source: caption } : {})} meta={meta} body={body} />
  );
}

function pairsOf<T>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += 2) rows.push(items.slice(index, index + 2));
  return rows;
}

export function ServiceCheckWidgetSpecimen(props: Readonly<{ phone: boolean; loading?: boolean }>) {
  return (
    <ScrollView contentContainerStyle={[styles.page, props.phone ? styles.phone : null]} testID="check-widget-specimen">
      <Text variant="title" style={styles.heading}>Good evening</Text>
      <View style={styles.row}>
        <View style={styles.cell}><YourHomeCard size="small" /></View>
        {props.phone ? null : <View style={styles.cell}><RunsCard size="small" /></View>}
      </View>
      <View style={styles.row}>
        {props.phone ? <View style={styles.cell}><RunsCard size="small" /></View> : null}
      </View>
      <View style={styles.row}>
        <View style={styles.cell}><LocalServicesCard size="small" /></View>
        {props.phone ? null : <View style={styles.cell}><FleetCard size="small" /></View>}
      </View>
      <View style={styles.row}>
        {props.phone ? <View style={styles.cell}><FleetCard size="small" /></View> : null}
      </View>
      <View style={styles.row}>
        <View style={styles.cell}><LocalServicesCard size="medium" /></View>
        {props.phone ? null : <View style={styles.cell}><StatusCard size="small" /></View>}
      </View>
      <View style={styles.row}>
        <View style={styles.cell}><StatusCard size="medium" /></View>
        {props.phone ? null : <View style={styles.cell}><AllChecksCard size="small" /></View>}
      </View>
      <View style={styles.row}>
        <View style={styles.cell}><AllChecksCard size="medium" /></View>
        {props.phone ? null : <View style={styles.cell}><FleetCard size="medium" /></View>}
      </View>
      <View style={styles.row}>
        <View style={styles.cell}><SuggestionFailedCard size="small" /></View>
        {props.phone ? null : <View style={styles.cell}><SuggestionFailedCard size="medium" /></View>}
      </View>
      {props.phone ? <SuggestionFailedCard size="medium" /> : null}
      {props.phone ? null : <AllChecksCard size="large" />}
      {(props.phone ? CARDS.map((card) => [card]) : pairsOf(CARDS)).map((row) => (
        <View key={row.map((card) => card.id).join('+')} style={styles.row}>
          {row.map((card) => <View key={card.id} style={styles.cell}><CheckCard card={card} loading={props.loading === true} /></View>)}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flexGrow: 1, padding: theme.space.s24, gap: theme.space.s16, backgroundColor: theme.colors.surface.base },
  phone: { maxWidth: 390, padding: theme.space.s16 },
  heading: { color: theme.colors.text.primary },
  row: { flexDirection: 'row', gap: theme.space.s16 },
  cell: { flex: 1, minWidth: 0 },
}));
