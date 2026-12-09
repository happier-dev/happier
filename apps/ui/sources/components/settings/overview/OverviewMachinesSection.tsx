import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { PageCollectionVirtualizer, useOptionalPluginUiScrollActivityTracker,
    type CollectionVirtualizerRequest, type PageCollectionGeometry } from '@happier-dev/plugin-ui/advanced';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
  machinePageHref,
  machinesIndexHref,
} from '@/components/machines/page/machinePageHref';
import {
  useMachineAttentionRow, useMachineAttentionRowReader, type MachineAttentionRowReader,
} from '@/components/machines/attention/useMachineAttentionRow';
import { useMachinesDoor, type MachinesDoor } from '@/components/machines/page/machinesDoor';
import {
  describeFleetDescription,
  describeMachineAttentionWord,
  selectHeadlineReason,
} from '@/components/machines/summary/machineResourceSentences';
import { resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import {
  describeRest,
  useFleetOfflineGroups,
  useMachineFleetModel,
} from '@/components/machines/widgets/MachineFleetWidget';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemGroupRowPositionProvider } from '@/components/ui/lists/ItemGroupRowPosition';
import { PageFrameWidthsContext } from '@/components/ui/lists/listPresentation';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Settings › Overview's Machines (lab H1): this Home's machines as rows of the page's one sheet, read
 * from the Machines widget's own fleet model. Each machine that needs the person is a row with its
 * state, quiet, at the row's end; every other machine is counted on the "All machines" row. Before the
 * machine list has arrived the row shows that it is reading, never "no machines".
 */
export const OverviewMachinesSection = React.memo(
  function OverviewMachinesSection(props: Readonly<{ testID: string }>) {
    const { homeLabel, status, settled, refresh, machineCount, presence, needsByKey, ranked, reportingCount, onlineCount, thisComputerMachineId } =
      useMachineFleetModel();
    const reader = useMachineAttentionRowReader(needsByKey);
    const door = useMachinesDoor();
    const router = useRouter();
    const open = React.useCallback(
      (href: string) => {
        const result = runGuardedNavigation(() => router.push(href as never));
        if (result !== true)
          fireAndForget(result, { tag: 'OverviewMachinesSection.open' });
      },
      [router],
    );
    const offlineGroups = useFleetOfflineGroups(presence.offline);
    const language = usePreferredLanguage();
    const offlineDescription = React.useMemo(() => describeRest(0, offlineGroups, 0), [offlineGroups, language]);
    const failed = status === 'error' || status === 'signedOut';
    const reading = !failed && !settled && machineCount === 0;
    const summary = reading || (failed && machineCount === 0)
      ? null
      : settled && machineCount === 0
          ? t('machines.widgets.body.fleet.noMachines')
          // The Overview's own sentence for the machines online ("Nothing on the 2 machines online needs you."), then
          // who is offline; never a count of "calm" machines (RU2).
          : [describeFleetDescription({ lookCount: ranked.length, reportingCount, onlineCount, nowMs: Date.now() }),
              offlineDescription].filter(Boolean).join(' ') || null;
    const showFreshness = machineCount > 0 && (failed || status === 'loading');
    return (
      <ItemGroup title={t('machines.widgets.machine_fleet')} description={homeLabel}>
        {showFreshness ? (
          <SurfaceFreshnessLine testID={`${props.testID}.freshness`} busy={status === 'loading'}
            reason={t(status === 'loading' ? 'machines.widgets.body.common.loading' : 'machines.widgets.body.common.readFailed')}
            action={failed ? { testID: `${props.testID}.retry`, label: t('common.retry'), onPress: refresh } : undefined} />
        ) : null}
        {ranked.length > 0 ? <OverviewMachineAttentionRows keys={ranked} reader={reader}
          firstInSheet={!showFreshness} thisComputerId={thisComputerMachineId} door={door} open={open} testID={props.testID} /> : null}
        {reading ? <SurfaceStateCard testID={`${props.testID}.loading`} kind="loading" size="line"
          title={t('machines.widgets.body.common.loading')} /> : failed && machineCount === 0 ? (
          <SurfaceStateCard testID={`${props.testID}.error`} kind="error" size="line"
            title={t('machines.widgets.body.common.readFailed')} action={{ testID: `${props.testID}.retry`, label: t('common.retry'), onPress: refresh }} />
        ) : <Item
          testID={`${props.testID}.all`}
          title={
            settled && machineCount === 0
              ? t('machines.widgets.body.fleet.addMachine')
              : t('machines.widgets.body.activity.allMachines')
          }
          subtitle={summary ?? undefined}
          onPress={() => open(machinesIndexHref(door))}
        />}
      </ItemGroup>
    );
  },
);

const untrackedPage = createNearViewportTracker({ initialViewportHeight: 0, quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX });
const readKey = (key: string) => key;
const ignoreHandle = () => {};

const OverviewMachineAttentionRows = React.memo(function OverviewMachineAttentionRows({
  keys, reader, firstInSheet, thisComputerId, door, open, testID,
}: Readonly<{
  keys: readonly string[];
  thisComputerId: string | null;
  reader: MachineAttentionRowReader;
  firstInSheet: boolean;
  door: MachinesDoor;
  open(href: string): void;
  testID: string;
}>) {
  const tracker = useOptionalPluginUiScrollActivityTracker() ?? untrackedPage;
  const active = useLayoutPresentationActive();
  const width = React.useContext(PageFrameWidthsContext)?.column ?? null;
  const { minHeightPx } = usePageRowMetrics();
  const geometry = React.useMemo<PageCollectionGeometry>(() => ({
    width, headerHeight: 0, defaultRowHeight: minHeightPx, rowHeight: () => minHeightPx, rowTabOrder: true,
  }), [width, minHeightPx]);
  const request = React.useMemo<CollectionVirtualizerRequest<string>>(() => ({
    kind: 'flat', role: 'group', items: keys, keyForItem: readKey, onHandle: ignoreHandle,
    testID: `${testID}.attention`,
    renderItem: (key, index) => <OverviewMachineAttentionRow rowKey={key} reader={reader}
      firstInSheet={firstInSheet && index === 0} thisComputerId={thisComputerId} door={door} open={open} testID={testID} />,
  }), [keys, reader, firstInSheet, thisComputerId, door, open, testID]);
  return <PageCollectionVirtualizer request={request} geometry={geometry} tracker={tracker} tabStopKey={null} active={active} />;
});

const OverviewMachineAttentionRow = React.memo(function OverviewMachineAttentionRow({
  rowKey, reader, firstInSheet, thisComputerId, door, open, testID,
}: Readonly<{
  rowKey: string;
  thisComputerId: string | null;
  reader: MachineAttentionRowReader;
  firstInSheet: boolean;
  door: MachinesDoor;
  open(href: string): void;
  testID: string;
}>) {
  const { theme } = useUnistyles();
  const entry = useMachineAttentionRow(reader, rowKey);
  const reason = entry && selectHeadlineReason(entry.attention);
  if (!entry || !reason) return null;
  return <ItemGroupRowPositionProvider value={{ isFirst: firstInSheet, isLast: false }}>
    <Item testID={`${testID}.machine.${entry.machineId}`}
      icon={<Icon name={entry.machineId === thisComputerId ? 'laptop' : 'desktop'} color={theme.colors.text.secondary} />}
      title={entry.name} titleEllipsizeMode="middle"
      detail={describeMachineAttentionWord(reason)}
      detailStyle={{ color: resolveMachineAttentionWordColor(theme.colors) }}
      showDivider
      onPress={() => open(machinePageHref({ door, target: { serverId: entry.serverId, machineId: entry.machineId } }))} />
  </ItemGroupRowPositionProvider>;
});
