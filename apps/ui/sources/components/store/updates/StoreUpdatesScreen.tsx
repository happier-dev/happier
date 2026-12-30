import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useInstalledUpdates } from '@/updates/useInstalledUpdates';
import { useStoreProjectScope } from '@/components/settings/plugins/model/useStoreProjectScope';
import { ManagedInventoryCoverage } from '@/components/store/inventory/ManagedInventoryCoverage';
import { InventoryPaging } from '@/components/store/inventory/ManagedInventoryDirectory';
import * as React from 'react';
import { List } from '@happier-dev/plugin-ui/components';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { StoreProjectScopeChip } from '../StoreProjectScopeChip';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useStoreActionTarget, useStoreMachineScope } from '@/components/settings/plugins/model/useStoreMachineScope';
import { t } from '@/text';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';

import type { StoreInstalledInput } from '../catalog/storeKinds';
import {
  type StoreUpdateKind,
  STORE_UPDATE_KINDS,
  describeUncheckedSources,
} from './storeUpdatesModel';
import { StoreUpdateRow, useStoreUpdateRowHost } from './StoreUpdateRow';
import { StoreCopyUpdateRow } from './StoreCopyUpdateRow';
import { useStoreCopyUpdates } from './useStoreCopyUpdates';
import { usePublishStoreUpdatesCount } from './storeUpdatesSummary';

const KIND_TITLE: Readonly<Record<StoreUpdateKind, () => string>> = {
  app: () => t('capabilities.store.kinds.app.title'),
  theme: () => t('themeStore.title'),
  mcpServer: () => t('capabilities.store.kinds.mcpServer.title'),
  skill: () => t('capabilities.store.kinds.skill.title'),
  agent: () => t('capabilities.store.kinds.agent.title'),
  browserExtension: () => t('capabilities.store.kinds.browserExtension.title'),
  plugin: () => t('capabilities.store.kinds.plugin.title'),
};
const UPDATE_PAGE_LAYOUT = { estimatedRowHeight: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight };

const LAST_CHECK_TIME = Object.freeze({ hour: 'numeric', minute: '2-digit' } as const);

function formatTime(ms: number): string {
  return formatWithCachedDateTimeFormatter(ms, undefined, LAST_CHECK_TIME);
}

/**
 * Store → Updates (`/plugins?view=updates`, S40-U6a): every newer version the owners recorded for what this
 * Account manages, grouped by kind, each leading to its owner's own review (Skills' per-file Updates, an MCP
 * server's, agent's or plugin's page, or the browser's native permission review). Check now runs the one finite registry check.
 */
export function StoreUpdatesScreen(): React.ReactNode {
  const scope = useAccountSettingsScope();
  const focused = useOptionalScreenIsFocused() !== false;
  const layoutPresented = useLayoutPresentationActive();
  const { project, projectPending } = useStoreProjectScope();
  const presented = focused && layoutPresented && !projectPending;
  // The execution Machine can carry an Account-wide check. Only an explicit Machine scopes the inventory.
  const selectedMachine = useStoreMachineScope(false);
  const projectKey = project?.projectKey ?? null;
  const externalActionTarget = useStoreActionTarget(undefined, false, scope ?? undefined);
  const query = React.useMemo<StoreInstalledInput>(
    () => ({ scope, machine: selectedMachine ? { serverIdentityId: selectedMachine.serverId, machineId: selectedMachine.machineId } : null, projectKey }),
    [scope, selectedMachine, projectKey],
  );
  const { view, check, checkNow, execution, app, mcpServer, skill, agent, browserExtension, plugin, theme } =
    useInstalledUpdates(query, presented, externalActionTarget);
  const homeScope = projectKey === null && selectedMachine === null;
  const homePresented = presented && homeScope;
  const copies = useStoreCopyUpdates(execution, JSON.stringify([scope, externalActionTarget]), homePresented && scope !== null);
  const checking = check.checking || copies.checking;
  const copyCount = !homeScope ? 0
    : copies.loaded && !copies.inventoryFailed && !copies.checking && copies.answered === copies.tracked ? copies.entries.length : null;
  usePublishStoreUpdatesCount(homePresented, check.checking ? null : view.count, copyCount);
  const unchecked = view.unchecked + copies.unchecked;
  const checkFailed = check.failed || unchecked > 0;
  const failed = checkFailed || copies.inventoryFailed;
  const nothingWaiting = view.sections.length === 0 && copies.entries.length === 0;
  const checkAll = React.useCallback(() => { void checkNow(); void copies.checkNow(); }, [checkNow, copies.checkNow]);
  const retryFailed = React.useCallback(() => {
    if (copies.inventoryFailed) copies.retryInventory();
    if (checkFailed) checkAll();
  }, [checkAll, checkFailed, copies.inventoryFailed, copies.retryInventory]);
  const refreshBrowserExtensions = browserExtension.continuation;
  const families = {
    app: { kind: 'app', result: app }, mcpServer: { kind: 'mcpServer', result: mcpServer },
    theme: { kind: 'theme', result: theme },
    skill: { kind: 'skill', result: skill }, agent: { kind: 'agent', result: agent },
    browserExtension: { kind: 'browserExtension', result: browserExtension }, plugin: { kind: 'plugin', result: plugin },
  } as const;
  const rowHost = useStoreUpdateRowHost(React.useMemo(() => ({ input: query, execute: execution.execute,
    getSignal: execution.getSignal, ready: execution.ready, onApplied: refreshBrowserExtensions }),
    [execution.execute, execution.getSignal, execution.ready, query, refreshBrowserExtensions]));

  const loading =
    nothingWaiting &&
    (copies.inventoryLoading || [app, mcpServer, skill, agent, browserExtension, plugin, theme].some((family) => family.coverage === 'loading'));
  const coverageKinds = STORE_UPDATE_KINDS.filter((kind): kind is keyof typeof families => kind in families);
  const coverageFamilies = coverageKinds.map(kind => families[kind]);
  const unresolved = coverageKinds.flatMap(kind => {
    const family = families[kind].result;
    return typeof family.coverage === 'object' ? [{ kind, family, coverage: family.coverage }] : [];
  });
  const appPaging = <InventoryPaging navigation={app.navigation} testID="store.updates.section.app" />;
  const reasons = describeUncheckedSources([...check.results, ...copies.results]);
  const purpose =
    view.freshness.checkedAt !== null
      ? `${t('capabilities.store.updates.purpose')} ${t('capabilities.store.updates.coverage', { count: view.freshness.checked + copies.answered })} ${t('capabilities.store.updates.checkedAt', { time: formatTime(view.freshness.checkedAt) })}`
      : t('capabilities.store.updates.purpose');

  return (
    <CorePluginUiPresentationScope>
    <ItemList
      pageColumn="wide"
      keyboardShouldPersistTaps="handled"
      testID="store.updates"
    >
      <PageContentColumn>
        <PageHeader
          testID="store.updates.header"
          title={t('capabilities.store.updates.title')}
          alwaysShowTitle
          description={purpose}
          actions={
            <><StoreProjectScopeChip />{scope ? (
              <SectionActionButton
                testID="store.updates.checkNow"
                title={
                  checking
                    ? t('capabilities.store.updates.checking')
                    : t('capabilities.store.updates.checkNow')
                }
                icon="arrow-clockwise"
                loading={checking}
                // A check before the copies are read would leave them out and still say when it checked.
                disabled={projectPending || checking || copies.inventoryLoading || !execution.ready}
                onPress={checkAll}
              />
            ) : null}</>
          }
          actionsPlacement="page"
        />
        {!scope ? (
          <View style={styles.inset}>
            <SurfaceStateCard
              testID="store.updates.unavailable"
              size="page"
              kind="unavailable"
              title={t('storeInstalled.unavailable')}
            />
          </View>
        ) : (
          <>
            {failed ? (
              <View style={styles.inset}>
                <SurfaceStateCard
                  testID="store.updates.checkFailed"
                  size="line"
                  kind="warning"
                  title={
                    unchecked > 0
                      ? `${t('capabilities.store.updates.someUnchecked', { count: unchecked })} ${reasons.join(' ')}`
                      : t('capabilities.store.updates.checkFailed')
                  }
                  // Each failing source reads on its own line under the count, never run into one paragraph.
                  titleContent={
                    unchecked > 0 && reasons.length > 0 ? (
                      <>
                        {t('capabilities.store.updates.someUnchecked', { count: unchecked })}
                        {reasons.map((reason, index) => (
                          <React.Fragment key={index}>{'\n'}{reason}</React.Fragment>
                        ))}
                      </>
                    ) : undefined
                  }
                  diagnosticCode={check.machineFailures?.map(({ machineId, kind, errorCode }) =>
                    `${machineId} · ${kind} · ${errorCode}`).join('\n') || (unchecked > 0 ? undefined : (check.code ?? undefined))}
                  action={{
                    label: t('capabilities.store.retry'),
                    onPress: retryFailed,
                    testID: 'store.updates.checkFailed.retry',
                  }}
                />
              </View>
            ) : null}
            <ManagedInventoryCoverage testIDPrefix="store.updates" families={coverageFamilies} sectionsPage />
            {loading ? (
              <ItemGroup surface="none" testID="store.updates.loading">
                <SkeletonRows rows={3} testID="store.updates.loading.rows" />
              </ItemGroup>
            ) : nothingWaiting ? (
              // While a kind is still loading or failed, its line above is the whole answer: no claim about what's waiting.
              unresolved.length > 0 || failed ? null : <View style={styles.inset}>
                <UpdatesEmpty
                  tracked={view.tracked + copies.tracked}
                  awaiting={view.awaiting}
                  current={!check.checking && view.count === 0 && copyCount === 0}
                />
              </View>
            ) : (
              <>{view.sections.map((section) => (
                <ItemGroup
                  key={section.kind}
                  testID={`store.updates.section.${section.kind}`}
                  title={KIND_TITLE[section.kind]()}
                  surface="none"
                >
                  <List
                    testID={`store.updates.rows.${section.kind}`}
                    items={section.entries}
                    keyForItem={(entry) => entry.key}
                    pageLayout={UPDATE_PAGE_LAYOUT}
                    renderItem={(entry) => (
                      <StoreUpdateRow
                        entry={entry}
                        host={rowHost}
                        testID={`store.updates.row.${entry.key}`}
                      />
                    )}
                  />
                  {section.kind === 'app' ? appPaging : null}
                </ItemGroup>
              ))}
              {copies.entries.length > 0 ? (
                <ItemGroup testID="store.updates.section.copies" title={t('capabilities.store.community.listing.copiesTitle')} surface="none">
                  <List
                    testID="store.updates.rows.copies"
                    items={copies.entries}
                    keyForItem={(copy) => copy.artifactId}
                    pageLayout={UPDATE_PAGE_LAYOUT}
                    renderItem={(copy) => <StoreCopyUpdateRow copy={copy} go={rowHost.go} serverId={scope.serverId} />}
                  />
                </ItemGroup>
              ) : null}</>
            )}
            {(app.navigation.hasPreviousPage || app.navigation.hasNextPage) && !view.sections.some(section => section.kind === 'app') ? (
              <ItemGroup testID="store.updates.section.app" title={KIND_TITLE.app()} surface="none">{appPaging}</ItemGroup>
            ) : null}
          </>
        )}
      </PageContentColumn>
    </ItemList>
    </CorePluginUiPresentationScope>
  );
}

/** Nothing to review: shown only when every kind loaded and the check didn't fail; "up to date" only after a check. */
function UpdatesEmpty(
  props: Readonly<{ tracked: number; awaiting: number; current: boolean }>,
) {
  // Apps still awaiting their first check are not "nothing to keep up to date": they read as not checked yet.
  if (props.tracked === 0 && props.awaiting === 0) {
    return (
      <SurfaceStateCard
        testID="store.updates.noSources"
        size="page"
        kind="empty"
        title={t('capabilities.store.updates.noSources')}
        reason={t('capabilities.store.updates.noSourcesBody')}
      />
    );
  }
  if (props.current) {
    return (
      <SurfaceStateCard
        testID="store.updates.upToDate"
        size="page"
        kind="empty"
        scene="checksPassed"
        title={t('capabilities.store.updates.upToDate')}
        reason={t('capabilities.store.updates.upToDateBody')}
      />
    );
  }
  return (
    <SurfaceStateCard
      testID="store.updates.notChecked"
      size="page"
      kind="empty"
      title={t('capabilities.store.updates.notChecked')}
      reason={t('capabilities.store.updates.notCheckedBody')}
    />
  );
}

const styles = StyleSheet.create(() => ({
  inset: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() },
}));
