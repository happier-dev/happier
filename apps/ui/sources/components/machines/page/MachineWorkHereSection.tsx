import * as React from 'react';
import { Platform } from 'react-native';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useOpenAppSection } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useMachineWorkingCount } from '@/components/machines/work/machineWorkingCounts';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { MachineRunsSummaryRow } from '@/components/machines/runs/MachineRunsSummaryRow';
import { t } from '@/text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { showMachineSessionsInSessionList } from '@/components/sessions/shell/search/useSessionListViewFilters';
import { selectClientHome } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { useDeviceType } from '@/utils/platform/responsive';

import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import {
  MACHINE_SUB_PAGE_TITLE_KEYS,
  MACHINE_WORK_PAGES,
  type MachineWorkPageId,
} from './machineSubPages';
import { useMachinesDoor } from './machinesDoor';

const ROW_ICONS: Readonly<Record<MachineWorkPageId, IconName>> = {
  sessions: 'chat',
  terminals: 'terminal',
  runs: 'play',
};

type Props = Readonly<{
  serverId: string;
  machineId: string;
  accountScope: ServerAccountScope | null;
  online: boolean | null;
  isServerSwitching: boolean;
  refreshKey?: unknown;
  accessRole?: string;
}>;

/**
 * Work here (machine-surfaces-1204 b1): the machine's sessions, terminals, and runs and workflows as one row each, every
 * row opening that work's full list, in place of the lists the Overview used to hold. Sessions uses the
 * global list's retained machine selection. The title says how many
 * sessions are working now, from the one working-count owner.
 */
export const MachineWorkHereSection = React.memo(function MachineWorkHereSection(props: Props) {
  const router = useRouter();
  const openSection = useOpenAppSection();
  const door = useMachinesDoor();
  const presented = useLayoutPresentationActive();
  const phone = useDeviceType() === 'phone';
  const working = useMachineWorkingCount({
    serverId: props.serverId,
    machineId: props.machineId,
  }, presented);
  const summaries: Readonly<Record<MachineWorkPageId, string | undefined>> = {
    sessions:
      working > 0
        ? t('machineDetailPage.work.working', { count: working })
        : t('machineDetailPage.work.none'),
    terminals: undefined,
    runs: undefined,
  };
  return (
    <ItemGroup
      testID="machine-work-here"
      title={t('machineDetailPage.workHere.title')}
      // How many are at work now, beside the title on wide layouts (lab b1); a phone's Sessions row says it.
      {...(working > 0 && !phone ? { description: t('allMachines.sessionsWorking', { count: working }), descriptionPlacement: 'inline' as const } : {})}
    >
      {MACHINE_WORK_PAGES.map((page) => page === 'runs' ? (
        <MachineRunsSummaryRow key={page} machineId={props.machineId} accountScope={props.accountScope}
          online={props.online} isServerSwitching={props.isServerSwitching} refreshKey={props.refreshKey}
          accessRole={props.accessRole} onPress={() => router.push(machinePageHref({ door,
            target: { machineId: props.machineId, serverId: props.serverId }, page }) as never)} />
      ) : (
        <Item
          key={page}
          testID={`machine-work-here-${page}`}
          title={t(MACHINE_SUB_PAGE_TITLE_KEYS[page])}
          subtitle={summaries[page]}
          // Sessions opens the Sessions list filtered to this machine, not a page of its own (lab b1 "Open in Sessions").
          // A phone row has no room beside its title, and the row itself goes there: no label (lab b1 phone).
          detail={page === 'sessions' && !phone ? t('machineDetailPage.workHere.openInSessions') : undefined}
          icon={<Icon name={ROW_ICONS[page]} />}
          showChevron
          disabled={page === 'sessions' && !props.accountScope}
          onPress={async () => {
            if (page === 'sessions' && props.accountScope) {
              const selected = await selectClientHome({ serverId: props.accountScope.serverId,
                scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()) });
              if (selected === 'blocked') return;
              showMachineSessionsInSessionList(props.accountScope, props.machineId);
              // The Sessions section, as its rail entry opens it, so the filtered list is the one shown.
              openSection('/');
              return;
            }
            router.push(
              machinePageHref({
                door,
                target: {
                  machineId: props.machineId,
                  serverId: props.serverId,
                },
                page,
              }) as never,
            );
          }}
        />
      ))}
    </ItemGroup>
  );
});
