import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionProcessTotalV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import { formatVitalsPercent } from '@/components/machines/vitals/vitalsFormat';
import { VitalsMeterRow } from '@/components/machines/vitals/VitalsMeterRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { formatProcessCpu, formatProcessMemory } from './processesCollectionAnatomy';

type MachineFigures = Readonly<{
  memoryBytes: number | null;
  cpuPercent: number | null;
  memoryTotal: number | null;
  cores: number | null;
}>;
type SessionFigures = Readonly<{
  total: SessionProcessTotalV1 | null;
  memoryTotal: number | null;
  cores: number | null;
  /**
   * The CPU total has been read once in this view (lab r3b, owner D1): until then a CPU total still warming any of
   * its processes says "Measuring…"; after it, the figure stays and only a brand-new process's row says so.
   */
  cpuSettled: boolean;
  /** Last-known figures of a Machine that stopped answering: quiet, CPU withheld; `at` when the facts line doesn't say it. */
  held?: Readonly<{ at: number | null }> | null;
}>;

/** The two meters of an owner: a Machine owner's figures, or a Session's scoped total (lab r3 `tab-live`, r3b states). */
export function OwnerMeters(props: MachineFigures | SessionFigures) {
  if ('total' in props) return <SessionMeters {...props} />;
  const { memoryBytes, cpuPercent, memoryTotal, cores } = props;
  const memoryLabel = t('machineProcesses.tiles.memory');
  const cpuLabel = t('machineProcesses.tiles.cpu');
  const memoryPart = formatProcessMemory(memoryBytes);
  const cpuPart = formatProcessCpu(cpuPercent);
  return (
    <ItemGroup header="none">
      <View style={styles.machine}>
        <VitalsMeterRow label={memoryLabel} strongLabel part={memoryPart}
          whole={memoryTotal && memoryBytes !== null
            ? `· ${t('machineProcesses.phone.memoryOfMachine', { percent: formatVitalsPercent((memoryBytes / memoryTotal) * 100) })}` : ''}
          used={memoryBytes} capacity={memoryTotal ?? Math.max(1, memoryBytes ?? 1)} tone="calm"
          accessibilityLabel={`${memoryLabel} ${memoryBytes === null ? t('common.unknown') : memoryPart}`} />
        <VitalsMeterRow label={cpuLabel} strongLabel part={cpuPart}
          whole={cores ? `· ${t('machineProcesses.phone.cpuOfCores', { cores })}` : ''}
          used={cpuPercent} capacity={100} tone="calm"
          accessibilityLabel={`${cpuLabel} ${cpuPercent === null ? t('common.unknown') : cpuPart}`} />
      </View>
    </ItemGroup>
  );
}

const ABSENT = '—';

function SessionMeters(props: SessionFigures) {
  const { memoryTotal, cores, held } = props;
  const total = props.total?.state === 'measured' ? props.total : null;
  // A reading on its way (first paint) reserves the meters' place with nothing in it; an answered empty Session has none.
  const pending = props.total === null;
  const memoryLabel = t('machineProcesses.tiles.memory');
  const cpuLabel = t('machineProcesses.tiles.cpu');
  const memory = total?.memoryBytes;
  const cpu = total?.cpuPercent;
  const memoryBytes = memory?.state === 'known' ? memory.value : null;
  const memoryPartial = memory?.state === 'known' && memory.missingCount > 0;
  const asOf = held?.at != null ? `· ${t('surfaceState.asOf', { time: formatAsOfTime(held.at) })}` : null;
  const memoryPart = pending ? '' : formatProcessMemory(memoryBytes);
  const memoryWhole = pending || memoryBytes === null ? ''
    : asOf ?? (memoryPartial ? `· ${t('session.rightPanel.resources.partial')}`
      : memoryTotal ? `· ${t('machineProcesses.phone.memoryOfMachine', { percent: formatVitalsPercent((memoryBytes / memoryTotal) * 100) })}` : '');
  const memoryNote = memoryPartial ? t('session.rightPanel.resources.notMeasured', { count: memory.missingCount })
    : memory?.state === 'unknown' ? t('session.rightPanel.resources.couldntBeMeasured') : null;
  // Held CPU is never shown: a rate from before the Machine went quiet says nothing about now.
  const measuring = !held && (cpu?.state === 'unknown' && cpu.reason === 'warming'
    || cpu?.state === 'known' && cpu.warmingCount > 0 && !props.cpuSettled);
  const cpuPercent = !held && cpu?.state === 'known' && !measuring ? cpu.value : null;
  const cpuPartial = cpuPercent !== null && cpu?.state === 'known' && cpu.missingCount > 0;
  const cpuPart = pending ? '' : measuring ? t('session.rightPanel.resources.measuring') : cpuPercent === null ? ABSENT : formatProcessCpu(cpuPercent);
  const cpuWhole = cpuPercent === null ? '' : cpuPartial ? `· ${t('session.rightPanel.resources.partial')}`
    : cores ? `· ${t('machineProcesses.phone.cpuOfCores', { cores })}` : '';
  return (
    <View testID="session-resources-total" style={styles.session}>
      <VitalsMeterRow testID="session-resources-memory" pending={pending} label={memoryLabel} strongLabel part={memoryPart} whole={memoryWhole}
        used={memoryBytes} capacity={memoryTotal ?? Math.max(1, memoryBytes ?? 1)} tone="calm"
        quiet={memoryPartial || !!held} note={memoryNote}
        accessibilityLabel={[memoryLabel, memoryPart, memoryWhole.replace(/^· /u, ''), memoryNote].filter(Boolean).join(', ')} />
      <VitalsMeterRow testID="session-resources-cpu" pending={pending} label={cpuLabel} strongLabel part={cpuPart} whole={cpuWhole}
        used={cpuPercent} capacity={100} tone="calm" quiet={measuring || cpuPartial || cpuPercent === null}
        accessibilityLabel={[cpuLabel, cpuPart, cpuWhole.replace(/^· /u, '')].filter(Boolean).join(', ')} />
    </View>
  );
}

const styles = StyleSheet.create(theme => ({
  machine: { gap: 14, padding: theme.space.s16 },
  session: { gap: theme.space.s16, paddingTop: theme.space.s4, paddingBottom: theme.space.s16 },
}));
