import * as React from 'react';
import { usePluginTranslation } from '@happier-dev/plugin-ui';
import type { DeploymentEnvironmentReadCollectionV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { DeploymentInsightsPresentation } from '@happier-dev/plugin-ui/hostApi';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { ItemList } from '@/components/ui/lists/ItemList';
import { CollectionList, CollectionListGroupLabel, CollectionNavigationRow } from '@/components/ui/lists/collection/CollectionList';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { getPreferredLanguage } from '@/text/preferredLanguage';

import { SERVICES_ROUTE } from './deploymentNavigation';
import { ServicesPaging } from './ServicesViews';
import { DEPLOYMENT_INSIGHTS_LENSES, deploymentInsightsPath, readDeploymentInsightsPath, telemetryTabForInsights, type DeploymentInsightsLocation } from './deploymentInsightsNavigation';
import { useDeploymentAccountController, useDeploymentProject } from './useDeploymentProject';
import { projectDeploymentEnvironmentTabResult, useDeploymentCollection, useDeploymentEnvironmentRecord, useReceiptRead } from './useDeploymentReads';

type EnvironmentLocation = Extract<DeploymentInsightsLocation, { kind: 'environment' }>;
type InventoryRow = DeploymentEnvironmentReadCollectionV1['items'][number];
type InsightsScope = Readonly<{ lifetime: ServerAccountScopeLifetime; demand: DeploymentReadDemandV1 }>;
const EMPTY_ROWS: readonly InventoryRow[] = Object.freeze([]);
const environmentKey = (row: InventoryRow) => row.environment.id;
const LazyDeploymentEnvironmentTelemetry = React.lazy(async () => ({
    default: (await import('./DeploymentEnvironmentTelemetry')).DeploymentEnvironmentTelemetry,
}));

const LazyDeploymentEnvironmentSourceCapture = React.lazy(async () => ({
    default: (await import('./DeploymentEnvironmentTelemetry')).DeploymentEnvironmentSourceCapture,
}));

const MAX_LIST_FORMAT_CACHE = 32;
let cachedListFormatCtor: typeof Intl.ListFormat | null = null;
const listFormatCache = new Map<string, Intl.ListFormat>();

function formatShortConjunction(locale: string, parts: readonly string[]): string {
    const Ctor = typeof Intl !== 'undefined' ? Intl.ListFormat : undefined;
    if (typeof Ctor !== 'function') {
        if (cachedListFormatCtor !== null) {
            listFormatCache.clear();
            cachedListFormatCtor = null;
        }
        return parts.join(', ');
    }
    if (cachedListFormatCtor !== Ctor) {
        listFormatCache.clear();
        cachedListFormatCtor = Ctor;
    }
    let formatter = listFormatCache.get(locale);
    if (!formatter) {
        if (listFormatCache.size >= MAX_LIST_FORMAT_CACHE) {
            const oldestLocale = listFormatCache.keys().next().value;
            if (oldestLocale !== undefined) listFormatCache.delete(oldestLocale);
        }
        formatter = new Ctor(locale, { style: 'short', type: 'conjunction' });
        listFormatCache.set(locale, formatter);
    } else {
        listFormatCache.delete(locale);
        listFormatCache.set(locale, formatter);
    }
    return formatter.format(parts);
}

function insightsLensTitles(errorsLabel: string, locale: string): Record<typeof DEPLOYMENT_INSIGHTS_LENSES[number], string> {
    return {
        product: t('deploymentTelemetry.product.tab'),
        errors: errorsLabel,
        traces: formatShortConjunction(locale, [t('deploymentTelemetry.tabs.traces'), t('deploymentTelemetry.tabs.endpoints')]),
        metrics: formatShortConjunction(locale, [t('deploymentTelemetry.tabs.metrics'), t('deploymentTelemetry.tabs.llmCalls')]),
    };
}

function InsightsInventory({ lifetime, demand, location, picker, column, open }: InsightsScope & Readonly<{
    location: DeploymentInsightsLocation; picker: boolean; column: boolean; open: DeploymentInsightsPresentation['open'];
}>) {
    const text = usePluginTranslation();
    const router = useRouter();
    const controller = useDeploymentAccountController(lifetime, true, demand);
    const read = useDeploymentCollection(controller, demand, { namesOnly: picker ? true : 'insights' });
    const page = read.snapshot.value;
    const rows = React.useMemo(() => (page?.items ?? EMPTY_ROWS).filter(({ environment }) =>
        environment.deletedAtMs === undefined && (picker
            ? !environment.telemetryPlacement && environment.capabilities.manageBindings
            : Boolean(environment.telemetryPlacement))), [page, picker]);
    const state = projectDeploymentEnvironmentTabResult(read.snapshot, rows, read.refresh, page?.coverage);
    const complete = page && page.coverage !== 'partial' && !read.hasNextPage && !read.hasPreviousPage;
    const selected = location.kind === 'environment'
        ? rows.find(({ environment }) => environment.id === location.environmentId && environment.projectSourceId === location.projectSourceId)
        : undefined;
    const hasSelected = Boolean(selected);
    const preferredLanguage = getPreferredLanguage();
    const errorsLabel = hasSelected ? text('plugins.telemetry.insights.errors', 'Errors') : '';
    const labels = React.useMemo(
        () => (hasSelected ? insightsLensTitles(errorsLabel, preferredLanguage) : undefined),
        [errorsLabel, hasSelected, preferredLanguage],
    );
    const surface = column ? 'plane' : 'page';
    const renderEnvironment = React.useCallback(({ item }: { item: InventoryRow }) => {
        const facts = item.insights;
        const lines = facts === undefined ? undefined : [
            { key: 'product', start: facts.product.status === 'available'
                ? text('plugins.telemetry.insights.productCounts', '{events} events · {pageviews} pageviews',
                    { events: facts.product.events, pageviews: facts.product.pageviews })
                : text('plugins.telemetry.insights.productUnavailable', 'Product analytics unavailable') },
            { key: 'errors', start: text('plugins.telemetry.insights.errorsUnavailable', 'Errors unavailable') },
            { key: 'regression', start: text('plugins.telemetry.insights.noRegressionComparison', 'No regression comparison') },
        ];
        return <>
            <CollectionNavigationRow testID={`telemetry-insights.environment.${item.environment.id}`} title={item.title}
                subtitle={item.projectSourceName ?? undefined} lines={lines}
                accessibilityLabel={lines && [item.title, ...lines.map(line => line.start)].join('. ')}
                surface={surface} selected={selected === item}
                onPress={() => open(deploymentInsightsPath(item.environment, picker ? 'enable' : 'product'))} />
            {selected === item && labels && location.kind === 'environment' ? DEPLOYMENT_INSIGHTS_LENSES.map(lens => (
                <CollectionNavigationRow key={lens} testID={`telemetry-insights.lens.${lens}`} title={labels[lens]} surface={surface} child
                    selected={location.lens === lens} onPress={() => open(deploymentInsightsPath(item.environment, lens))} />
            )) : null}
        </>;
    }, [labels, location, open, picker, selected, surface, text]);

    const pending = state.status === 'loading';
    const unavailable = state.status === 'unavailable' || state.status === 'denied';
    const emptyTitle = picker
        ? text('plugins.telemetry.insights.noEnvironmentsToEnable', 'No environments ready to enable')
        : text('plugins.telemetry.insights.noEnabledEnvironments', 'No environments with Insights yet');
    const listFooter = React.useMemo(() => {
        const stateRow = pending || unavailable || rows.length === 0 ? (
            <SurfaceStateCard size="line" kind={pending ? 'loading' : unavailable ? (state.status === 'denied' ? 'denied' : 'unavailable') : 'empty'}
                title={pending ? t('common.loading') : unavailable ? t('projects.deployments.allLoadErrorTitle') : emptyTitle}
                diagnosticCode={unavailable ? state.reason : undefined}
                action={state.status === 'unavailable' && state.retryable ? { label: t('common.retry'), onPress: state.retry } : undefined} />
        ) : null;
        return (<>
            {stateRow}
            <ServicesPaging testID="telemetry-insights.pages" page={read} onNewer={read.previousPage} onOlder={read.nextPage} />
        </>);
    }, [emptyTitle, pending, read, rows.length, state, unavailable]);
    if (!column && !pending && !unavailable && rows.length === 0 && !read.hasPreviousPage && !read.hasNextPage) {
        return (
            <EmptyState
                testID={picker ? 'telemetry-insights.enable.empty' : 'telemetry-insights.empty'}
                layout="page"
                scene="nothingListening"
                animationEnabled={demand.visible}
                title={picker
                    ? text('plugins.telemetry.insights.noEnvironmentsToEnable', 'No environments ready to enable')
                    : text('plugins.telemetry.insights.emptyTitle', 'No Insights enabled yet')}
                subtitle={picker
                    ? text('plugins.telemetry.insights.noEnvironmentsToEnableSubtitle', 'Deploy an environment first, then turn on Telemetry to see Product analytics, Errors, Traces, and Metrics here.')
                    : text('plugins.telemetry.insights.emptySubtitle', 'Turn on Telemetry on an environment to see Product analytics, Errors, Traces, and Metrics here.')}
                {...(!picker ? {
                    primaryAction: {
                        label: text('plugins.telemetry.insights.enableAction', 'Enable on an environment'),
                        onPress: () => open('enable'),
                        testID: 'telemetry-insights.empty.enable',
                    },
                } : {
                    primaryAction: {
                        label: t('projects.deployments.monitoring.openServices'),
                        onPress: () => router.push(SERVICES_ROUTE),
                        testID: 'telemetry-insights.enable.empty.deployments',
                    },
                })}
            />
        );
    }
    return <CollectionList testID="telemetry-insights.inventory" surface={surface}
        title={picker ? text('plugins.telemetry.insights.chooseEnvironment', 'Choose an environment') : t('projects.deployments.environments')}
        count={complete && !unavailable ? rows.length : null}
        create={picker ? null : { label: t('common.enable'), testID: 'telemetry-insights.enable', onPress: () => open('enable') }}
        scrollContent={<VirtualizedList testID="telemetry-insights.environments" data={state.items}
            keyExtractor={environmentKey} renderItem={renderEnvironment}
            ListFooterComponent={listFooter} />}
    />;
}

function InsightsEnvironment({ lifetime, demand, location }: InsightsScope & Readonly<{ location: EnvironmentLocation }>) {
    const project = useDeploymentProject(lifetime, location.projectSourceId, demand);
    const environment = useDeploymentEnvironmentRecord(project.controller, location.environmentId, demand);
    const detail = environment.snapshot.value;
    const activeId = detail?.runtimeTargetLink?.activeDeploymentId ?? null;
    const receipt = useReceiptRead(project.controller, location.environmentId, activeId, demand);
    const { serverId, accountId } = lifetime.scope;
    const approval = useActionApprovalContinuation({ scopeKey: `${serverId}:${accountId}:insights:${location.environmentId}`,
        serverId, onExecuted: () => { void environment.refresh(); } });
    const router = useRouter();
    const requestApproval = React.useCallback((id: string) => {
        approval.requestApproval(id);
        router.pushRetainingCurrent(buildApprovalHref(id, serverId));
    }, [approval.requestApproval, router, serverId]);
    const { refresh } = environment;
    const onChanged = React.useCallback(() => { void refresh(); }, [refresh]);

    const unavailable = environment.snapshot.status === 'unavailable';
    if (!detail || !detail.content || detail.environment.contentRedacted || detail.environment.deletedAtMs !== undefined) {
        const fallback = <SurfaceStateCard kind={unavailable || detail ? 'unavailable' : 'loading'}
            title={unavailable || detail ? t('projects.deployments.allLoadErrorTitle') : t('common.loading')}
            diagnosticCode={environment.snapshot.failure?.code}
            action={environment.snapshot.failure?.retryable ? { label: t('common.retry'), onPress: environment.refresh } : undefined} />;
        if (location.lens === 'enable' || detail?.environment.deletedAtMs !== undefined) return fallback;
        return <ItemList testID="telemetry-insights.environment">
            <React.Suspense fallback={fallback}>
                <LazyDeploymentEnvironmentSourceCapture lifetime={lifetime} environmentId={location.environmentId}
                    projectSourceId={location.projectSourceId} active={demand.mounted && demand.visible}
                    initialTelemetryTab={telemetryTabForInsights(location.lens)} fallback={fallback} />
            </React.Suspense>
        </ItemList>;
    }

    return <ItemList testID="telemetry-insights.environment">
        <CollectionListGroupLabel title={detail.content.name} first />
        <React.Suspense fallback={<SurfaceStateCard kind="loading" title={t('common.loading')} />}>
            <LazyDeploymentEnvironmentTelemetry detail={detail} environmentName={detail.content.name} lifetime={lifetime} active={demand.visible}
                controller={project.controller} demand={demand}
                servingReceipt={receipt.snapshot.value}
                initialTelemetryTab={telemetryTabForInsights(location.lens, detail.content.telemetry)}
                openTelemetrySetup={location.lens === 'enable' && !detail.environment.telemetryPlacement}
                onChanged={onChanged} onApproval={requestApproval} />
        </React.Suspense>
    </ItemList>;
}

function InsightsIndexEmpty({ lifetime, demand, open }: InsightsScope & Readonly<{ open: DeploymentInsightsPresentation['open'] }>) {
    const text = usePluginTranslation();
    const controller = useDeploymentAccountController(lifetime, true, demand);
    const read = useDeploymentCollection(controller, demand, { namesOnly: 'insights' });
    const page = read.snapshot.value;
    const enabled = React.useMemo(() => (page?.items ?? EMPTY_ROWS).filter(({ environment }) =>
        environment.deletedAtMs === undefined && Boolean(environment.telemetryPlacement)), [page]);
    const firstEnabled = enabled[0];
    React.useEffect(() => {
        if (firstEnabled) open(deploymentInsightsPath(firstEnabled.environment, 'product'));
    }, [firstEnabled, open]);
    if (read.snapshot.status === 'loading' && !page) {
        return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    }
    if (firstEnabled) {
        return <SurfaceStateCard kind="loading" title={t('common.loading')} />;
    }
    return (
        <EmptyState
            testID="telemetry-insights.empty"
            layout="page"
            scene="nothingListening"
            animationEnabled={demand.visible}
            title={text('plugins.telemetry.insights.emptyTitle', 'No Insights enabled yet')}
            subtitle={text('plugins.telemetry.insights.emptySubtitle', 'Turn on Telemetry on an environment to see Product analytics, Errors, Traces, and Metrics here.')}
            primaryAction={{
                label: text('plugins.telemetry.insights.enableAction', 'Enable on an environment'),
                onPress: () => open('enable'),
                testID: 'telemetry-insights.empty.enable',
            }}
        />
    );
}

/** Native content mounted by the Telemetry plugin's ordinary App Page and column renderers. */
export function DeploymentInsights({ lifetime, placement, subPath, columnVisible, open }: DeploymentInsightsPresentation & Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
}>) {
    const presented = useLayoutPresentationActive();
    const demand = React.useMemo(() => ({ mounted: true, visible: presented, focused: presented }), [presented]);
    const location = React.useMemo(() => readDeploymentInsightsPath(subPath), [subPath]);
    if (!lifetime) return <SurfaceStateCard kind="unavailable" title={t('projects.deployments.allLoadErrorTitle')} />;
    if (placement === 'column' || location.kind === 'enable' || (location.kind === 'index' && !columnVisible)) {
        return <InsightsInventory lifetime={lifetime} demand={demand} location={location} open={open}
            picker={placement === 'page' && location.kind === 'enable'} column={placement === 'column'} />;
    }
    if (location.kind === 'environment') {
        return <InsightsEnvironment key={`${location.projectSourceId}/${location.environmentId}`} lifetime={lifetime} demand={demand} location={location} />;
    }
    return <InsightsIndexEmpty lifetime={lifetime} demand={demand} open={open} />;
}
