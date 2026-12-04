import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import {
  MachineWorkingCountsProvider,
  useMachineWorkingCount,
} from '@/components/machines/work/machineWorkingCounts';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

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

/**
 * Work here (machine-surfaces-1204 b1): the machine's sessions, terminals, and runs and workflows as one row each, every
 * row pushing that work's full list, in place of the lists the Overview used to hold. The title says how many
 * sessions are working now, from the one working-count owner.
 */
export const MachineWorkHereSection = React.memo(
  function MachineWorkHereSection(
    props: Readonly<{ serverId: string; machineId: string }>,
  ) {
    return (
      <MachineWorkingCountsProvider>
        <MachineWorkHereRows {...props} />
      </MachineWorkingCountsProvider>
    );
  },
);

function MachineWorkHereRows(
  props: Readonly<{ serverId: string; machineId: string }>,
) {
  const router = useRouter();
  const door = useMachinesDoor();
  const working = useMachineWorkingCount({
    serverId: props.serverId,
    machineId: props.machineId,
  });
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
    >
      {MACHINE_WORK_PAGES.map((page) => (
        <Item
          key={page}
          testID={`machine-work-here-${page}`}
          title={t(MACHINE_SUB_PAGE_TITLE_KEYS[page])}
          subtitle={summaries[page]}
          icon={<Icon name={ROW_ICONS[page]} />}
          showChevron
          onPress={() =>
            router.push(
              machinePageHref({
                door,
                target: {
                  machineId: props.machineId,
                  serverId: props.serverId,
                },
                page,
              }) as never,
            )
          }
        />
      ))}
    </ItemGroup>
  );
}
