import * as React from 'react';
import { isDeploymentDomainAttachedV1 } from '@happier-dev/deployments';
import type {
  DeploymentReadControllerV1,
  DeploymentReadDemandV1,
} from '@happier-dev/deployments';
import type { DeploymentDatabaseSizeV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { type HappierPageCountPart } from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytesParts } from '@/utils/datetime/formatAppDataBytes';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Status, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { databaseEngineTitle, describeDatabaseSize } from './databasePresentation';
import { DeploymentDomainsList, EnvironmentNameCell } from './DeploymentDomainRow';
import { deploymentDomainNeedKind } from './deploymentDomainAttention';
import { deploymentProjectBands } from './deploymentProjectGroups';
import { SERVICES_ONE_SHEET, ServicesPageList } from './DeploymentEnvironmentRows';
import { serviceBackupCoverage } from './deploymentBackupCoverage';
import { useVisibleBackupCoverage } from './useVisibleBackupCoverage';
import { buildDeploymentNewDefinitionHref, deploymentEnvironmentRoute } from './deploymentNavigation';
import {
  useDeploymentDataServicePage,
  useDeploymentDomainPage,
} from './useDeploymentReads';

/**
 * The Deployments page's views (pfc-redesign svcApps · svcDb · svcDom, plus Watched): one collection seen several ways,
 * so a tab bar. Checks live only in Monitoring (owner 11-28); a view never computes a fact its owner doesn't report.
 */
export const SERVICES_VIEWS = [
  { id: 'apps', labelKey: 'projects.deployments.services.apps' },
  { id: 'databases', labelKey: 'projects.deployments.services.databases' },
  { id: 'domains', labelKey: 'projects.deployments.services.domains' },
  { id: 'watched', labelKey: 'projects.deployments.services.watched' },
] as const;
export type ServicesView = typeof SERVICES_VIEWS[number]['id'];
/** A view's count line, from its own read's reported rows (the page's head draws it, MainScreenHeader `count`). */
/** A view's needs-you count and its loudest tone: rose when one of them failed, amber otherwise. */
export type ServicesViewNeedYou = Readonly<{ count: number; tone: 'danger' | 'warning' }>;

/** The loudest tone a view's count line speaks in: what its tab's count uses. */
export function servicesCountTone(parts: readonly HappierPageCountPart[]): 'danger' | 'warning' {
  return parts.some((part) => typeof part === 'object' && part !== null && part.tone === 'danger') ? 'danger' : 'warning';
}

export type ServicesViewCount = Readonly<{ view: ServicesView; parts: readonly HappierPageCountPart[]; needYou?: number }>;

/** The route's `view`, read once: anything else is the Apps view. */
export function readServicesView(
  value: string | null | undefined,
): ServicesView {
  return SERVICES_VIEWS.find((view) => view.id === value)?.id ?? 'apps';
}

export function ServicesViewTabs(
  props: Readonly<{
    active: ServicesView;
    onSelect: (view: ServicesView) => void;
    /** How many rows need the person in each view, and in which tone, as its owner reported them: the tab's count. */
    needYou?: Partial<Record<ServicesView, ServicesViewNeedYou>>;
  }>,
) {
  const overflow = React.useMemo(() => ({ label: t('common.more'), testID: 'services.view.more' }), []);
  const tabs = React.useMemo(
    () => SERVICES_VIEWS.map(({ id, labelKey }) => ({ id, label: t(labelKey) })).map((tab) => {
      const needs = props.needYou?.[tab.id];
      // Amber needs the person; rose only when one of them failed (R14-D11).
      return needs && needs.count > 0 ? { ...tab, count: String(needs.count), countTone: needs.tone } : tab;
    }),
    [props.needYou],
  );
  return (
    // The page head's band places it on the sheets' edge (MainScreenHeader).
    <View testID="services.views">
      <SegmentedTabBar<ServicesView>
        role="tablist"
        segmentSizing="content"
        testIDPrefix="services.view"
        // Views that don't fit (a phone) move into More, measured by the bar itself (Machine page pattern).
        overflow={overflow}
        tabs={tabs}
        activeTabId={props.active}
        onSelectTab={props.onSelect}
      />
    </View>
  );
}

const NO_ITEMS: readonly never[] = Object.freeze([]);

function describeDatabaseGrowth(
  growth: DeploymentDatabaseSizeV1['growth'],
): string | null {
  if (growth.status !== 'available' || growth.bytes === 0) return null;
  const parts = formatAppDataBytesParts(Math.abs(growth.bytes), {
    kind: 'storage',
  });
  return t('projects.deployments.services.growth', {
    amount: `${growth.bytes > 0 ? '+' : '−'}${parts.value} ${parts.unit}`,
  });
}

type DatabaseRow = Readonly<{
  key: string;
  environmentId: string;
  projectSourceId: string;
  /** The data service read carries no Project name yet, so its rows fall in the band rule's unnamed group. */
  projectName: string | null;
  /** The Environment that holds it (lab svcDb Environment column). */
  environmentTitle: string;
  service: string;
  opensDatabase: boolean;
  engine: string | null;
  growth: string | null;
  /** Under the Size column's head. */
  size: string;
  /** On line 2 of a phone row, which has no head to name it. */
  sizeInline: string;
  /** The Environment's saved backups copy other data: its coverage says nothing about this database. */
  outsideBackup: boolean;
}>;
const keyOfDatabase = (row: DatabaseRow) => row.key;
const NO_DATABASES: readonly DatabaseRow[] = Object.freeze([]);

/**
 * Databases (lab svcDb): every Environment's data services with the size DB-SIZE-1113's read reports and the
 * Environment's backup coverage from its owner, on one sheet through the one Services band rule (deploymentProjectBands);
 * a row opens the database page when the template supplies a connection, or the Compose service’s Environment.
 */
export function ServicesDatabasesView(
  props: Readonly<{
    controller: DeploymentReadControllerV1 | null;
    demand: DeploymentReadDemandV1;
    serverId: string;
    lifetime: ServerAccountScopeLifetime | null;
    /** Whether this Account may start new deployment work here: the empty page then leads to a new Environment. */
    canDeploy: boolean;
    onCount: (count: ServicesViewCount) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const read = useDeploymentDataServicePage(props.controller, props.demand);
  const items = read.snapshot.value?.items ?? NO_ITEMS;
  const environments = React.useMemo(() => items.map((item) => item.environment), [items]);
  const backups = useVisibleBackupCoverage(props.lifetime, environments, props.demand.visible);
  const coverage = React.useMemo(() => new Map(backups.coverage?.rows.map((row) => [row.environment.id, row])), [backups.coverage]);
  const backupOf = React.useCallback((row: DatabaseRow) => {
    const environment = row.outsideBackup ? undefined : coverage.get(row.environmentId);
    return environment ? serviceBackupCoverage(environment, row.service)
      : { status: row.outsideBackup ? 'uncovered' as const : undefined, lastBackupAt: null };
  }, [coverage]);
  const rows = React.useMemo<readonly DatabaseRow[]>(() => items.length === 0 ? NO_DATABASES : items.flatMap((item) => {
    const sizes = new Map(item.databaseSizes?.map((measurement) => [measurement.service, measurement]));
    const backup = item.content?.backup;
    return (item.databaseDeclarations ?? []).map((database) => {
      const measurement = sizes.get(database.service);
      return {
        key: `${item.environment.id}:${database.service}`,
        environmentId: item.environment.id,
        projectSourceId: item.environment.projectSourceId,
        projectName: item.projectSourceName ?? null,
        environmentTitle: item.title,
        service: database.service,
        opensDatabase: database.source === 'template',
        engine: databaseEngineTitle(database),
        growth: measurement ? describeDatabaseGrowth(measurement.growth) : null,
        size: describeDatabaseSize(measurement?.size ?? null, 'labelled'),
        sizeInline: describeDatabaseSize(measurement?.size ?? null, 'inline'),
        outsideBackup: backup !== undefined && !('notNeeded' in backup)
          && !backup.sources.some((source) => source.service === database.service),
      };
    });
  }), [items]);
  const groups = React.useMemo(() => {
    const bands = deploymentProjectBands(rows, t('projects.deployments.allOtherProject'));
    return { axis: bands.groups.map((group) => ({ key: group.key, title: group.title, section: SERVICES_ONE_SHEET })),
      groupOf: bands.groupOf };
  }, [rows]);
  const { serverId } = props;
  const open = React.useCallback((key: string | number | null) => {
    const row = key === null ? undefined : rows.find((candidate) => candidate.key === String(key));
    if (!row) return;
    router.push(deploymentEnvironmentRoute({ serverId, projectSourceId: row.projectSourceId,
      environmentId: row.environmentId, ...(row.opensDatabase ? { database: row.service } : {}) }));
  }, [router, rows, serverId]);
  const model = useHappierCollection<DatabaseRow>({ items: rows, keyOf: keyOfDatabase, groups, openKey: null, onOpenChange: open });
  const anatomy = React.useMemo<CollectionAnatomy<DatabaseRow>>(() => {
    const statusOf = (row: DatabaseRow) => backupOf(row).status;
    const backupWord = (row: DatabaseRow) => {
      const status = statusOf(row);
      return status === 'uncovered' ? <Status tone="warning" label={t('projects.deployments.notBackedUp')} presentation="inline" />
        : status === 'covered' ? t('projects.deployments.services.backupCovered')
        // Backups exist but none is verified yet: a quiet fact, never "Not backed up" (D13).
        : status === 'unverified' ? t('projects.deployments.services.backupUnverified')
        : status === 'notNeeded' ? t('projects.deployments.services.backupNotNeeded')
        // Said as the coverage owner reports it: still reading, or its read failed (never a bare dash for either).
        : status === 'unavailable' ? <Status tone="muted" label={t('projects.deployments.services.backupUnchecked')} presentation="inline" />
        : status === 'loading' ? t('projects.deployments.services.backupChecking') : null;
    };
    return {
      glyph: () => <Icon name="stack" size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
      title: (row) => row.service,
      // Line 2: the engine and how it grew; a phone also says its Environment and size.
      // A phone row (no columns) leads line 2 with "Not backed up" when it speaks; the name keeps line 1 whole.
      byline: (row, layout) => [row.engine, row.growth, ...(layout?.fieldColumns === true ? [] : [row.environmentTitle, row.sizeInline])]
        .filter(Boolean).join(' · ') || null,
      bylineLead: (row, layout) => layout?.fieldColumns !== true && statusOf(row) === 'uncovered' ? backupWord(row) : null,
      fields: [
        // Lab svcDb "Environment": which Environment holds it, so same-named services read apart.
        { key: 'environment', title: t('projects.deployments.services.columnEnvironment'), minWidth: 160, priority: 3, listColumn: true,
          render: (row) => <EnvironmentNameCell title={row.environmentTitle} /> },
        { key: 'size', title: t('projects.deployments.services.sizeLabel'), minWidth: 216, priority: 2, listColumn: true,
          render: (row) => row.size },
        // Lab svcDb "Last backup": when the Environment's last backup completed, from the same coverage read.
        { key: 'lastBackup', title: t('projects.deployments.databaseLastBackup'), minWidth: 136, priority: 0, listColumn: true,
          render: (row) => { const at = backupOf(row).lastBackupAt; return at ? formatRelativeTimeShort(at, Date.now()) : null; } },
        { key: 'backups', title: t('projects.deployments.services.columnBackups'), minWidth: 140, priority: 1, align: 'end',
          listColumn: true, render: backupWord },
      ],
      accessibilityLabel: (row) => [row.service, row.environmentTitle, row.engine, row.sizeInline].filter(Boolean).join(', '),
      testID: (row) => `services.databases.row.${row.environmentId}.${row.service}`,
      columnTitles: { title: t('projects.deployments.services.columnDatabase') },
    };
  }, [backupOf, theme.colors.text.secondary]);
  const uncovered = rows.filter((row) => backupOf(row).status === 'uncovered').length;
  const countParts = React.useMemo(() => read.snapshot.value ? [
    rows.length > 0 ? t('projects.deployments.services.countDatabases', { count: rows.length }) : null,
    uncovered > 0 ? { text: t('projects.deployments.notBackedUpCount', { count: uncovered }), tone: 'warning' as const } : null,
  ] : read.snapshot.status === 'unavailable' ? [] : null, [read.snapshot.status, read.snapshot.value, rows.length, uncovered]);
  useReportViewCount('databases', countParts, props.onCount, uncovered);
  if (!read.snapshot.value) {
    return read.snapshot.status === 'unavailable' ? (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="services.databases.error"
          kind="error"
          size="line"
          title={t('projects.deployments.unavailableTitle')}
          diagnosticCode={read.snapshot.failure?.code ?? null}
          action={{ label: t('common.retry'), onPress: () => { void read.refresh(); } }}
        />
      </ItemGroup>
    ) : (
      <ItemGroup surface="none" testID="services.databases.loading">
        <SkeletonRows rows={3} />
      </ItemGroup>
    );
  }
  // An empty first page means no Environment holds a database: the read pages past the ones without (owner D3).
  if (rows.length === 0 && !read.snapshot.value.hasPreviousPage) {
    return (
      <EmptyState
        testID="services.databases.empty"
        layout="page"
        scene="shipped"
        title={t('projects.deployments.services.noDatabases')}
        subtitle={t('projects.deployments.services.noDatabasesBody', { apps: t('projects.deployments.services.apps'),
          add: t('projects.deployments.dataAdd') })}
        // Without an app: the form that saves an Environment and deploys nothing; its Data then adds the database.
        primaryAction={props.canDeploy ? { label: t('projects.deployments.newEnvironment'), testID: 'services.databases.empty.newEnvironment',
          onPress: () => router.push(buildDeploymentNewDefinitionHref({ serverId, kind: 'compose' })) } : undefined}
      />
    );
  }
  return (
    <>
      {backups.readers}
      {rows.length === 0 ? (
        // Past the last page that held one (the Environments after it hold none): Newer leads back.
        <ItemGroup surface="none">
          <EmptyState testID="services.databases.pageEmpty" layout="line" title={t('projects.deployments.services.pageEmpty')} />
        </ItemGroup>
      ) : (
        <ServicesPageList<DatabaseRow> testID="services.databases" model={model} anatomy={anatomy}
          accessibilityLabel={t('projects.deployments.services.databases')} />
      )}
      <ServicesPaging testID="services.databases.paging" page={read.snapshot.value}
        onNewer={read.previousPage} onOlder={read.nextPage} />
    </>
  );
}

/** A view publishes its count line to the page head when its words change (MainScreenHeader `count`). */
export function useReportViewCount(view: ServicesView, parts: readonly HappierPageCountPart[] | null,
  onCount: (count: ServicesViewCount) => void, needYou = 0) {
  const signature = parts ? parts.map((part) => typeof part === 'object' && part ? `${part.tone}:${part.text}` : String(part)).join('\u0000') : null;
  const latest = React.useRef(parts);
  latest.current = parts;
  React.useEffect(() => {
    if (latest.current) onCount({ view, parts: latest.current, needYou });
  }, [needYou, onCount, signature, view]);
}

type AccountDomainItem = Readonly<{ environment: Readonly<{ projectSourceId: string }>; environmentTitle: string;
  projectSourceName: string | null }>;
const domainEnvironmentTitle = (item: AccountDomainItem) => item.environmentTitle;

/**
 * Domains (lab svcDom) through the one Services band rule (deploymentProjectBands), which the Apps and Databases views
 * share: banded by Project only when the view lists more than one.
 */
function domainProjectBands<Item extends AccountDomainItem>(items: readonly Item[]) {
  const bandRow = (item: Item) => ({ projectSourceId: item.environment.projectSourceId, projectName: item.projectSourceName });
  const { groups, groupOf } = deploymentProjectBands(items.map(bandRow), t('projects.deployments.allOtherProject'));
  // The list draws each group's count beside its title (F3), so a band says nothing more.
  return {
    axis: groups.map((group) => ({ key: group.key, title: group.title, section: SERVICES_ONE_SHEET })),
    groupOf: (item: Item) => groupOf(bandRow(item)),
  };
}

/**
 * Newer / Older under a paged view's sheet (the Apps paging pattern): only the way that exists is offered. A family read
 * that continues in place (the managed inventory's continuation) offers Show more instead, on intent, never on open.
 */
export function ServicesPaging(props: Readonly<{ testID: string } & (
  | { page: Readonly<{ hasNextPage: boolean; hasPreviousPage: boolean }>; onNewer: () => void; onOlder: () => void; more?: never }
  | { more: (() => unknown) | null; page?: never }
)>) {
  const { theme } = useUnistyles();
  if (props.page === undefined) {
    const more = props.more;
    return more ? (
      <ItemGroup surface="none" testID={props.testID}>
        <View style={{ flexDirection: 'row', justifyContent: 'center' }}>
          <SectionActionButton testID={`${props.testID}.more`} title={t('projects.deployments.services.showMore')} icon="caret-down"
            onPress={() => fireAndForget(Promise.resolve(more()), { tag: 'ServicesPaging.more' })} />
        </View>
      </ItemGroup>
    ) : null;
  }
  if (!props.page.hasNextPage && !props.page.hasPreviousPage) return null;
  return (
    <ItemGroup surface="none" testID={props.testID}>
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: theme.space.s8 }}>
        {props.page.hasPreviousPage ? (
          <SectionActionButton testID={`${props.testID}.newer`} title={t('projects.deployments.pageNewer')}
            icon="caret-left" onPress={props.onNewer} />
        ) : null}
        {props.page.hasNextPage ? (
          <SectionActionButton testID={`${props.testID}.older`} title={t('projects.deployments.pageOlder')}
            icon="caret-right" onPress={props.onOlder} />
        ) : null}
      </View>
    </ItemGroup>
  );
}

/** Domains: every address with its own state and checks, the Environment's one Domain row (DeploymentDomainRow). */
export function ServicesDomainsView(
  props: Readonly<{
    controller: DeploymentReadControllerV1 | null;
    demand: DeploymentReadDemandV1;
    serverId: string;
    accountId: string;
    phone: boolean;
    onCount: (count: ServicesViewCount) => void;
  }>,
) {
  const read = useDeploymentDomainPage(props.controller, props.demand);
  const domainItems = read.snapshot.value?.items ?? NO_ITEMS;
  const items = React.useMemo(() => domainItems.map(item => ({ ...item,
    attached: isDeploymentDomainAttachedV1(item.domain, item.environment) })), [domainItems]);
  // The page head's count line (lab svcDom): how many addresses, then the ones that need the person, by their need.
  const countParts = React.useMemo(() => {
    if (!read.snapshot.value) return read.snapshot.status === 'unavailable' ? [] : null;
    const needs = items.map(item => deploymentDomainNeedKind(item, item.attached));
    const waiting = needs.filter((need) => need === 'waitingForDns').length;
    const unreachable = needs.filter((need) => need === 'notReachable').length;
    return [
      items.length > 0 ? t('projects.deployments.editors.domainsCount', { count: items.length }) : null,
      // The counts that need the person speak in their rows' tones (lab svcDom: amber waiting, rose not reachable).
      waiting > 0 ? { text: t('projects.deployments.editors.domainsWaitingForDns', { count: waiting }), tone: 'warning' as const } : null,
      unreachable > 0 ? { text: t('projects.deployments.editors.domainsNotReachable', { count: unreachable }), tone: 'danger' as const } : null,
    ];
  }, [items, read.snapshot.status, read.snapshot.value]);
  // The Domains tab's needs-you count: the addresses its count line says need the person.
  const domainsNeedYou = React.useMemo(() => items.filter((item) => {
    const need = deploymentDomainNeedKind(item, item.attached);
    return need === 'waitingForDns' || need === 'notReachable';
  }).length, [items]);
  useReportViewCount('domains', countParts, props.onCount, domainsNeedYou);
  const bands = React.useMemo(() => domainProjectBands(items), [items]);
  if (!read.snapshot.value) {
    return read.snapshot.status === 'unavailable' ? (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="services.domains.error"
          kind="error"
          size="line"
          title={t('projects.deployments.unavailableTitle')}
          diagnosticCode={read.snapshot.failure?.code ?? null}
          action={{
            label: t('common.retry'),
            onPress: () => {
              void read.refresh();
            },
          }}
        />
      </ItemGroup>
    ) : (
      <ItemGroup surface="none" testID="services.domains.loading">
        <SkeletonRows rows={3} />
      </ItemGroup>
    );
  }
  const page = read.snapshot.value;
  // An empty page that continues is not an empty Account: it leads on (the Apps paging pattern).
  if (items.length === 0 && !page.hasNextPage && !page.hasPreviousPage) {
    return (
      <EmptyState
        testID="services.domains.empty"
        layout="page"
        scene="nothingListening"
        title={t('projects.deployments.services.noDomains')}
        subtitle={t('projects.deployments.services.noDomainsBody')}
      />
    );
  }
  return (
    <>
      {items.length === 0 ? (
        <ItemGroup surface="none">
          <EmptyState testID="services.domains.pageEmpty" layout="line" title={t('projects.deployments.services.pageEmpty')} />
        </ItemGroup>
      ) : (
        // The page's flat list (ServicesPageList), like Databases: inside an ItemGroup it would keep a section's sheet.
        <DeploymentDomainsList
          testID="services.domains"
          items={items}
          groups={bands}
          environmentTitle={domainEnvironmentTitle}
          accountId={props.accountId}
          serverId={props.serverId}
          demand={props.demand}
          disabled={false}
        />
      )}
      <ServicesPaging testID="services.domains.paging" page={page} onNewer={read.previousPage} onOlder={read.nextPage} />
    </>
  );
}
