import * as React from 'react';
import { Collection, useHappierCollection } from '@happier-dev/plugin-ui';
import type { MachineProcessesAnswerV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

import {
  buildProcessesSummaryRows,
  useProcessesCollectionAnatomy,
} from '@/components/machines/processes/processesCollectionAnatomy';
import { useProcessOwnerTitles } from '@/components/machines/processes/processOwnerIdentity';
import { PROCESSES_PHONE_TABLE_MIN_WIDTH_PX, PROCESSES_TABLE_MIN_WIDTH_PX } from '@/components/machines/processes/ProcessesCollection';
import {
  buildMachineProcessesView,
  selectMachineProcessesTotals,
  type ProcessesItem,
  type ProcessesSort,
} from '@/components/machines/processes/processesPresentation';
import type { MachineProcessesState } from '@/sync/domains/machines/processes/machineProcessesStore';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useDeviceType } from '@/utils/platform/responsive';

/** Lab `rv` O: the four biggest owners, then the two totals. The tab lists the rest. */
const USING_THE_MOST_OWNERS = 4;
const BY_MEMORY: ProcessesSort = { key: 'memory', direction: 'descending' };
/** The order is the section's meaning, so its header shows it and offers no other. */
const SHOWN_SORT = { key: BY_MEMORY.key, direction: BY_MEMORY.direction } as const;
const keyOf = (item: ProcessesItem) => item.key;
const parentKey = (item: ProcessesItem) => item.parentKey;

/**
 * "Using the most" (VU-7): the Processes tab's own rows, read-only and owners only, biggest by memory, closed by
 * "Happier in total · N in Processes" and "Everything else on <machine>". Data is the Overview's attribution
 * owner (plan 30 owner totals beside this sample); nothing here samples or stores. A row, the count and the
 * section action all open the Processes tab; the chevron opens an owner in place onto its processes, which the
 * caller reads (the tab's own tree) while one is open.
 */
export const MachineUsingTheMost = React.memo(function MachineUsingTheMost(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    processes: MachineProcessesAnswerV1 | null;
    /** The Processes store's own status: a null answer is still being read only while it says `loading`. */
    processesStatus: MachineProcessesState['status'];
    /** An offline machine has no census to read; say that once, in the Processes tab's own words. */
    offline: boolean;
    nativePresenceWord?: string | null;
    sample: MachineVitalsSampleV1;
    cpuCapacityCores: number | null;
    /** The owners opened in place, and the tab's tree read for them (null until it answers). */
    branches: Readonly<{ open: ReadonlySet<string>; onOpenChange: (key: string, open: boolean) => void }>;
    tree: MachineProcessesAnswerV1 | null;
    onOpenProcesses: () => void;
  }>,
) {
  const language = usePreferredLanguage();
  const compact = useDeviceType() === 'phone';
  const answer =
    props.processes?.state === 'live' ? props.processes : null;
  const titles = useProcessOwnerTitles(answer?.owners, props.serverId);
  const tree = props.tree?.state === 'live' ? props.tree : null;
  // The owners answer keeps the order and the figures; the tree only adds what each owner holds.
  const listed = React.useMemo(() => {
    if (!answer || !tree) return answer;
    const members = new Map(tree.owners.map((owner) => [owner.rowId, owner.members]));
    return { ...answer, owners: answer.owners.map((owner) => ({ ...owner, members: members.get(owner.rowId) ?? owner.members })) };
  }, [answer, tree]);
  const history = React.useMemo(
    () => (tree?.history ? { ...tree.history, ...answer?.history } : answer?.history),
    [answer?.history, tree?.history],
  );
  const items = React.useMemo(
    () =>
      listed
        ? buildMachineProcessesView({
            answer: listed,
            scope: 'happier',
            sort: BY_MEMORY,
            ownersOnly: true,
            openable: true,
            limit: USING_THE_MOST_OWNERS,
            ownerTitle: (owner) => titles.get(owner.rowId) ?? null,
          }).items
        : [],
    [listed, titles],
  );
  const { onOpenProcesses } = props;
  const onOpenChange = React.useCallback(
    (key: string | null) => {
      if (key) onOpenProcesses();
    },
    [onOpenProcesses],
  );
  const model = useHappierCollection<ProcessesItem>({
    items,
    keyOf,
    parentKey,
    branches: props.branches,
    openKey: null,
    onOpenChange,
    expandable: false,
  });
  const anatomyInput = React.useMemo(
    () => ({
      serverId: props.serverId,
      machineId: props.machineId,
      machineName: props.machineName,
      titles,
      cpuCapacityCores: props.cpuCapacityCores,
      history,
      compact,
      phoneTable: true,
      readOnly: true,
    }),
    [
      compact,
      history,
      props.cpuCapacityCores,
      props.machineId,
      props.machineName,
      props.serverId,
      titles,
    ],
  );
  const anatomy = useProcessesCollectionAnatomy(anatomyInput);
  const { sample } = props;
  const usedMemoryBytes = sample.memory.reported ? sample.memory.usedBytes : null;
  const cpuBusyPercent = sample.cpu.reported ? sample.cpu.busyPct : null;
  const summaryRows = React.useMemo(() => {
    if (!answer) return [];
    const totals = selectMachineProcessesTotals(answer, {
      usedMemoryBytes,
      cpuBusyPercent,
    });
    return buildProcessesSummaryRows({
      totals,
      machineName: props.machineName,
      happierLink: (
        <TextLinkButton
          testID="machine-using-the-most-count"
          tone="strong"
          onPress={onOpenProcesses}
          label={t('machineVitals.usingTheMost.inProcesses', {
            count: totals.happier.processCount,
          })}
        />
      ),
    });
  }, [language, answer, onOpenProcesses, props.machineName, usedMemoryBytes, cpuBusyPercent]);

  // The section keeps its place: while the census is first read, when it cannot be read, or when a finished read
  // found nothing Happier started, it says so in one quiet line instead of disappearing (and moving the page when
  // the answer lands). A null answer is "reading" only while the store is still reading; after a failure it is not.
  const quiet = items.length > 0 ? null : answer !== null
    ? { id: 'empty', kind: 'empty' as const, title: t('machineVitals.usingTheMost.empty', { machine: props.machineName }) }
    : props.offline
      ? { id: 'offline', kind: 'unavailable' as const,
          title: props.nativePresenceWord ? `${props.machineName} · ${props.nativePresenceWord}` : t('machineProcesses.states.offlineTitle', { machine: props.machineName }),
          reason: t('machineProcesses.states.offlineReason') }
    : props.processes === null && props.processesStatus === 'loading'
      ? { id: 'reading', kind: 'loading' as const, title: t('machineVitals.usingTheMost.reading') }
      : { id: 'unavailable', kind: 'unavailable' as const, title: t('machineVitals.usingTheMost.unavailable') };
  return (
    <ItemGroup
      title={t('machineVitals.usingTheMost.title')}
      description={t('machineVitals.usingTheMost.byWhatStartedIt')}
      descriptionPlacement="inline"
      // One short destination: it keeps the title's line on a phone too (lab b1 at 390).
      actionLayout="trailing"
      action={
        <SectionActionButton
          testID="machine-using-the-most-open"
          title={t('machineVitals.usingTheMost.processes')}
          destination
          onPress={onOpenProcesses}
        />
      }
    >
      {quiet ? (
        <SurfaceStateCard testID={`machine-using-the-most-${quiet.id}`} size="line" kind={quiet.kind} title={quiet.title}
          {...('reason' in quiet ? { reason: quiet.reason } : {})} />
      ) : (
      <CoreCollectionScope>
        <Collection<ProcessesItem>
          testID="machine-using-the-most"
          model={model}
          anatomy={anatomy}
          accessibilityLabel={t('machineVitals.usingTheMost.tableLabel', {
            machine: props.machineName,
          })}
          presentation="table"
          sort={SHOWN_SORT}
          detail="none"
          scroll="page"
          minListWidth={compact ? PROCESSES_PHONE_TABLE_MIN_WIDTH_PX : PROCESSES_TABLE_MIN_WIDTH_PX}
          minDetailWidth={PROCESSES_TABLE_MIN_WIDTH_PX}
          preferredListRatio={1}
          summaryRows={summaryRows}
        />
      </CoreCollectionScope>
      )}
    </ItemGroup>
  );
});
