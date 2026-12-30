import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { fitWidgetBodyRows, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import type { DeploymentEnvironmentReadCollectionV1 } from '@happier-dev/deployments';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useWidgetBodyRowHeight, WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';
import { useWidgetSummaryHeightPx, WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import { useWidgetFrameBodyOpen } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { ServicesPageList } from './DeploymentEnvironmentRows';
import { isDeploymentEnvironmentRemoved } from './DeploymentEnvironmentCollection';
import { deploymentEnvironmentRoute, SERVICES_ROUTE } from './deploymentNavigation';
import { deploymentEnvironmentHealthKind, deploymentEnvironmentHealthPresentation, deploymentEnvironmentRunsVersion } from './deploymentPresentation';
import { formatServiceCheckMoment } from './formatServiceCheckMoment';
import { ServiceCheckBars } from './ServiceCheckBars';
import { serviceCheckHistoryStrip, serviceCheckUptimeText } from './serviceCheckPresentation';
import { useServicesDeploymentInventory } from './useDeploymentProject';
import { savedChecksUnread } from './observeDeploymentSavedChecks';
import { useDeploymentSavedCheckSnapshot } from './useDeploymentSavedChecks';

type Item = DeploymentEnvironmentReadCollectionV1['items'][number];
const EMPTY: readonly Item[] = [];
const keyOf = (item: Item) => item.environment.id;

export function DeploymentStatusWidget(props: Readonly<{ serverId: string; testID: string }>) {
  const active = useActiveServerAccountScopeLifetime();
  const lifetime = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, props.serverId) ? active : null;
  const presented = useLayoutPresentationActive() && lifetime !== null;
  const read = useServicesDeploymentInventory(lifetime, { mounted: presented, visible: presented, focused: presented });
  const page = read.snapshot.value;
  const items = React.useMemo(() => page?.items.filter(item => !isDeploymentEnvironmentRemoved(item)) ?? EMPTY, [page?.items]);
  const { setHealthEnvironmentIds } = read;
  const demandHealth = React.useCallback((ids: readonly string[]) => setHealthEnvironmentIds(presented ? ids : []),
    [presented, setHealthEnvironmentIds]);
  if (!lifetime) return <SurfaceStateCard testID={`${props.testID}.unavailable`} kind="unavailable" replacesContent
    title={t('projects.deployments.allLoadErrorTitle')} />;
  return <DeploymentStatusWidgetView items={items} serverId={props.serverId} testID={props.testID}
    pending={read.snapshot.status === 'idle' || read.snapshot.status === 'loading'}
    incomplete={read.snapshot.status !== 'ready' || read.hasNextPage || page?.coverage === 'partial'}
    more={read.hasNextPage ? read.nextPage : null} retry={read.snapshot.status === 'unavailable' ? read.refresh : null}
    lifetime={presented ? lifetime : null} onFitted={demandHealth} />;
}

/**
 * The Status card (lab Status): how many apps answer well and the first that does not, then the Environments that
 * fit with their primary Check's history; the read, its paging and its health demand stay with the caller.
 */
export function DeploymentStatusWidgetView(props: Readonly<{
  items: readonly Item[];
  pending: boolean;
  incomplete: boolean;
  more: (() => void) | null;
  retry: (() => void) | null;
  lifetime: ServerAccountScopeLifetime | null;
  /** The Environments shown, whose health the caller demands. */
  onFitted: (ids: readonly string[]) => void;
  serverId: string;
  testID: string;
}>) {
  const { items, pending, incomplete, lifetime, onFitted } = props;
  const availableRows = React.useContext(WidgetFrameBodyRowsContext) ?? 1;
  const rowHeight = useWidgetBodyRowHeight();
  // Hold a stable fitting window while its health arrives. When the card is too small for a figure and a row,
  // give that room to the rows. A partial collection keeps its coverage line instead of the summary.
  const summaryRows = useWidgetSummaryHeightPx({ unit: true, sentence: true }) / rowHeight;
  const fitting = { count: items.length, allowance: availableRows, rowHeight: 1, overflowHeight: 0 };
  const withSummary = incomplete ? null : fitWidgetBodyRows({ ...fitting, leadingHeight: summaryRows });
  const showSummary = withSummary !== null && withSummary.count > 0;
  const fit = showSummary ? withSummary : fitWidgetBodyRows({ ...fitting, leadingHeight: incomplete ? 1 : 0 });
  const fitted = React.useMemo(() => items.slice(0, fit.count), [items, fit.count]);
  const summary = React.useMemo(() => showSummary ? statusSummary(fitted) : null, [fitted, showSummary]);
  const healthPending = showSummary && fitted.some(awaitsHealth);
  React.useEffect(() => {
    onFitted(fitted.map(keyOf));
  }, [fitted, onFitted]);
  const router = useRouter();
  const open = React.useCallback((key: string | number | null) => {
    const item = fitted.find(row => keyOf(row) === key);
    if (item) router.push(deploymentEnvironmentRoute({ serverId: props.serverId,
      projectSourceId: item.environment.projectSourceId, environmentId: item.environment.id }));
  }, [fitted, props.serverId, router]);
  const model = useHappierCollection({ items: fitted, keyOf, openKey: null, onOpenChange: open });
  const { theme } = useUnistyles();
  // Lab Status row: the app's health as its mark, the app with its Environment beside it, then what its health says
  // and its primary Check's history (Q1).
  const anatomy = React.useMemo<CollectionAnatomy<Item>>(() => ({
    glyph: item => <EnvironmentHealthDot item={item} colors={theme.colors} />,
    title: item => item.projectSourceName ?? item.title,
    byline: item => [item.projectSourceName ? item.title : null, environmentHealthWords(item)].filter(Boolean).join(' · '),
    fields: [{ key: 'history', title: t('projects.deployments.monitoring.uptime'), minWidth: 196, priority: 1, listColumn: true, control: true,
      render: item => <EnvironmentCheckHistory item={item} lifetime={lifetime} /> }],
    testID: item => `${props.testID}.environment.${item.environment.id}`,
    accessibilityLabel: item => [item.projectSourceName, item.title].filter(Boolean).join(' · '),
    columnTitles: { title: t('projects.deployments.environments') },
  }), [lifetime, props.testID, theme.colors]);
  const openPage = React.useCallback(() => router.push(SERVICES_ROUTE as never), [router]);
  const openDeployments = { label: t('projects.deployments.monitoring.openServices'), onPress: openPage };
  const hidden = items.length - fit.count;
  const destination = t('projects.pages.deployments');
  const attention = !incomplete && hidden > 0 ? t('tools.common.more', { count: hidden }) : undefined;
  const lent = React.useMemo(() => ({ destination, onPress: openPage, ...(attention ? { attention } : {}) }),
    [attention, destination, openPage]);
  useWidgetFrameBodyOpen(items.length > 0 ? lent : null);
  if (items.length === 0 && pending) return <SurfaceStateCard testID={`${props.testID}.loading`} kind="loading" replacesContent
    title={t('projects.deployments.loading')} />;
  if (items.length === 0 && !incomplete) return <SurfaceStateCard testID={`${props.testID}.empty`} kind="empty" replacesContent
    title={t('projects.deployments.environments')} action={openDeployments} />;
  return <>
    {summary ? <WidgetSummary testID={`${props.testID}.summary`} figure={t('projects.deployments.monitoring.widgetSummaryOf', summary)}
      unit={t('projects.deployments.monitoring.widgetAppsAnswering', summary)} {...(summary.sentence ? { sentence: summary.sentence } : {})}
      {...(summary.tone ? { tone: summary.tone } : {})} /> : null}
    {fitted.length > 0 ? <ServicesPageList testID={props.testID} model={model} anatomy={anatomy}
      accessibilityLabel={t('projects.deployments.environments')} /> : null}
    {incomplete || healthPending ? <SurfaceStateCard size="line" kind={healthPending ? 'loading' : 'unavailable'}
      testID={`${props.testID}.coverage`}
      {...(props.more ? { action: { label: t('common.more'), onPress: props.more } }
        : props.retry ? { action: { label: t('common.retry'), onPress: props.retry } } : {})}
      title={t(props.retry ? 'projects.deployments.allLoadErrorTitle'
        : pending ? 'projects.deployments.loading' : healthPending ? 'common.loading' : 'projects.deployments.healthUnknown')} /> : null}
  </>;
}

/** Only a running version has health to wait for; the health owner sends none for the others. */
function awaitsHealth(item: Item): boolean {
  return !item.healthAggregate && Boolean(item.runtimeTargetLink?.activeDeploymentId);
}

/** Count the fitted Environments that have health once all of it is available, with Down ahead of Degraded. */
function statusSummary(fitted: readonly Item[]) {
  const items = fitted.filter(item => item.healthAggregate);
  if (items.length === 0 || fitted.some(awaitsHealth)) return null;
  let count = 0;
  let lead: Readonly<{ item: Item; tone: 'danger' | 'warning' }> | null = null;
  for (const item of items) {
    const kind = deploymentEnvironmentHealthKind(item.healthAggregate);
    if (kind === 'up') count += 1;
    else if (kind === 'down' && lead?.tone !== 'danger') lead = { item, tone: 'danger' };
    else if (kind === 'degraded' && lead === null) lead = { item, tone: 'warning' };
  }
  if (!lead) return { count, total: items.length, sentence: undefined, tone: undefined };
  const { fact, causeTitle } = deploymentEnvironmentHealthPresentation(lead.item);
  return { count, total: items.length, tone: lead.tone,
    sentence: t('projects.deployments.monitoring.widgetLeadingProblem', { name: lead.item.projectSourceName ?? lead.item.title,
      state: causeTitle ?? fact.value }) };
}

function EnvironmentHealthDot({ item, colors }: Readonly<{ item: Item; colors: ReturnType<typeof useUnistyles>['theme']['colors'] }>) {
  const kind = deploymentEnvironmentHealthKind(item.healthAggregate);
  const color = kind === 'up' ? colors.state.success.foreground : kind === 'down' ? colors.state.danger.foreground
    : kind === 'degraded' ? colors.state.warning.foreground : colors.text.tertiary;
  return <StatusDot color={color} />;
}

/** What an Environment's health says in words: its state, then its cause when one is known. */
function environmentHealthWords(item: Item): string {
  const health = item.healthAggregate;
  if (!health) return awaitsHealth(item) ? t('common.loading')
    : t(deploymentEnvironmentRunsVersion(item) ? 'projects.deployments.healthUnknown' : 'projects.deployments.services.filterNotDeployed');
  const { fact, causeTitle } = deploymentEnvironmentHealthPresentation(item);
  const offline = health.members.some(member => member.evidence.some(
    evidence => evidence.source === 'presence' && evidence.reason === 'machine_offline'));
  const state = offline && health.status === 'unknown' ? t('systemStatus.machine.offline')
    : health.expectedDown === 'stop' && health.down === 0 && health.degraded === 0 && health.unknown === 0 && !health.failingSavedChecks?.length
      ? t('machineServices.state.stopped')
      : fact.value === '—' ? t('projects.deployments.healthUnknown') : fact.value;
  return [state, causeTitle].filter(Boolean).join(' · ');
}

function EnvironmentCheckHistory({ item, lifetime }: Readonly<{ item: Item; lifetime: ServerAccountScopeLifetime | null }>) {
  const { snapshot, retry } = useDeploymentSavedCheckSnapshot(lifetime, item.environment.id, lifetime !== null,
    !item.runtimeTargetLink?.activeDeploymentId);
  const primary = snapshot?.primaryHistory;
  const history = primary?.history;
  const cells = React.useMemo(() => {
    const nowMs = Date.now();
    return history ? serviceCheckHistoryStrip(history, nowMs).map(day => ({
      key: String(day.dayStartAt), tone: day.tone, label: formatServiceCheckMoment(day.dayStartAt, nowMs),
      valueLabel: day.uptimePercent === null ? t('projects.deployments.healthNotChecked') : `${day.uptimePercent}%`,
    })) : null;
  }, [history]);
  const label = primary ? `${primary.name} · ${t('projects.deployments.monitoring.uptime')}` : null;
  const uptime = history ? serviceCheckUptimeText(history.uptimePercent) : null;
  return <View>
    {label && cells ? <>
      <Text numberOfLines={1}>{uptime ? `${label} · ${uptime}` : label}</Text>
      <ServiceCheckBars label={label} size="inline" decorative={false} slots={cells.length} cells={cells} />
    </> : label ? <SurfaceStateCard kind="unavailable" size="line" title={label} /> : null}
    {snapshot && savedChecksUnread(snapshot) ? <SurfaceStateCard kind="unavailable" size="line"
      title={t('projects.deployments.monitoring.widgetChecksUnread')} action={{ label: t('common.retry'), onPress: retry }} /> : null}
  </View>;
}
