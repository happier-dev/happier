import * as React from 'react';
import { View } from 'react-native';

import {
  MachineSizeColumns,
  MachineSizeFact,
  MachineSummaryColumnCaptions,
  MachineSummaryStrip,
  type MachineSizeFacts,
  type MachineSummaryColumnsShape,
} from '@/components/machines/summary/MachineSummaryStrip';
import type { MachineSummaryMetric } from '@/components/machines/summary/machineSummaryStripModel';
import { resolveMachineCoreCount } from '@/components/machines/vitals/machineVitalsPresentation';
import { MachineResourceLiveDemand } from '@/sync/domains/machines/resources/useMachineResourceLiveDemand';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { useMachineField } from '@/sync/store/hooks';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * The picker's columns (machine-pick-1204 p-cols, approved): CPU · Memory · Disk free on every machine and preset row,
 * in the machine surfaces' own column owner. A row that can show a size needs the owner's `size` cells, so every row
 * of the picker draws in them and the columns stay aligned; the disk column says what is free.
 */
export const MACHINE_PICKER_COLUMNS: MachineSummaryColumnsShape = Object.freeze(
  { cells: 'size', disk: 'free' },
);
export const MACHINE_PICKER_METRICS: readonly MachineSummaryMetric[] =
  Object.freeze(['cpu', 'memory', 'disk']);
const DISK_ONLY: readonly MachineSummaryMetric[] = Object.freeze(['disk']);

/** The column names on a section's header line; a phone shows one trailing fact per row instead. */
export function MachinePickerColumnCaptions(): React.ReactElement | null {
  // On a phone the header keeps its count and action beside the title, with no column names after them.
  const phone = useDeviceType() === 'phone';
  if (phone) return null;
  return (
    <MachineSummaryColumnCaptions
      metrics={MACHINE_PICKER_METRICS}
      shape={MACHINE_PICKER_COLUMNS}
    />
  );
}

/**
 * A machine row's columns. Online, it reads the live summary (demanded only while this row is near the open list's
 * viewport); not online, it shows the size the machine last published ("8 vCPU", its memory, "—" for the disk a
 * machine never publishes). A phone collapses them to one fact: what is free on the disk, or "8 vCPU · 32 GB".
 */
export const MachineSelectionRowColumns = React.memo(
  function MachineSelectionRowColumns(
    props: Readonly<{
      machineId: string;
      serverId: string | null;
      online: boolean;
      phone: boolean;
    }>,
  ) {
    const { machineId, serverId, online, phone } = props;
    return online ? <OnlineMachineSelectionColumns {...{ machineId, serverId, phone }} />
      : <OfflineMachineSelectionColumns {...{ machineId, serverId, phone }} />;
  },
);

type MachineSelectionColumnsProps = Readonly<{ machineId: string; serverId: string | null; phone: boolean }>;

function OfflineMachineSelectionColumns({ machineId, serverId, phone }: MachineSelectionColumnsProps) {
  const host = useMachineField(machineId, 'daemonState', 'resources', {
    serverId,
  })?.host;
  const size = React.useMemo(
    (): MachineSizeFacts | null =>
      host
        ? {
            cpuCores: resolveMachineCoreCount(host),
            memoryBytes: host.memoryTotalBytes,
          }
        : null,
    [host],
  );
  return phone ? (
    <MachineSizeFact
      size={size}
      testID={`machine-selection-size:${machineId}`}
    />
  ) : (
    <MachineSizeColumns
      size={size}
      metrics={MACHINE_PICKER_METRICS}
      testID={`machine-selection-size:${machineId}`}
    />
  );
}

function OnlineMachineSelectionColumns({ machineId, serverId, phone }: MachineSelectionColumnsProps) {
  const availability = useMachineResourceSummary({ machineId, serverId });
  const measureRef = React.useRef<View>(null);
  const demandKeys = React.useMemo(() => [{ serverId: serverId ?? '', machineId }], [machineId, serverId]);
  return (
    <MachineResourceLiveDemand
      machineKeys={demandKeys}
      detail="summary"
      enabled={Boolean(serverId)}
      viewportRef={measureRef}
    >
      {(measure) => (
        <View ref={measureRef} collapsable={false} onLayout={measure}>
          {phone ? (
            <MachineSummaryStrip
              availability={availability}
              style="numbers"
              metrics={DISK_ONLY}
              layout="fact"
              testID={`machine-selection-summary:${machineId}`}
            />
          ) : (
            <MachineSummaryStrip
              availability={availability}
              style="bars"
              metrics={MACHINE_PICKER_METRICS}
              layout="columns"
              columns={MACHINE_PICKER_COLUMNS}
              testID={`machine-selection-summary:${machineId}`}
            />
          )}
        </View>
      )}
    </MachineResourceLiveDemand>
  );
}
