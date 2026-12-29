import * as React from 'react';
import { CollectionCellText, Status, type CollectionField } from '@happier-dev/plugin-ui';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import type { MachineServiceRowV1 } from '@happier-dev/protocol';

import { formatVitalsPercent } from '@/components/machines/vitals/vitalsFormat';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { describeMachineUptime, describeMachineUptimeSpan } from '@/components/machines/vitals/vitalsFormat';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { t } from '@/text';

import {
  isMachineServiceListener,
  machineServiceExpectedStop,
  machineServiceHealthQualifier,
  machineServiceIdentityLine,
  machineServiceRunFacts,
  machineServiceStateLabel,
  machineServiceStateSpeaks,
  machineServiceStateTone,
} from './machineServicesPresentation';

/** The port a service listens on, as a mono chip: the phone row's end column and the wide page's Ports column. */
export function renderMachineServicePort(
  row: MachineServiceRowV1,
): React.ReactNode {
  return row.port == null ? null : (
    <InlineCode testID={`machine-service-${row.serviceId}:port`}>
      {String(row.port)}
    </InlineCode>
  );
}

/**
 * A service row's Ports, Memory and Up columns (lab `services/list`), lined up down the page and left to the byline
 * on a phone. Machine → Services and Services → Watched draw the same columns; `serviceOf` picks the service an item
 * stands for (none: the cells stay empty).
 */
function formatServiceCpu(usage: MachineServiceRowV1['usage']): string | null {
  const cpu = usage?.cpuPercent;
  return cpu == null ? null : `${formatVitalsPercent(cpu)}%`;
}

export function formatServiceUsage(usage: MachineServiceRowV1['usage']): string | null {
  const memory = usage?.memoryBytes;
  return [formatServiceCpu(usage), memory == null ? null : formatMachineBytes(memory, 'memory')].filter(Boolean).join(' · ') || null;
}

export function machineServiceColumnFields<Item>(
  serviceOf: (item: Item) => MachineServiceRowV1 | null,
  usageFor?: (serviceId: string) => MachineServiceRowV1['usage'],
): CollectionField<Item>[] {
  return [
    {
      key: 'port',
      title: t('machineServices.columns.port'),
      minWidth: 64,
      priority: 3,
      listColumn: true,
      render: (item) => {
        const row = serviceOf(item);
        return row ? renderMachineServicePort(row) : null;
      },
    },
    ...(usageFor ? [{
      key: 'cpu',
      title: t('machineServices.usage.cpu'),
      align: 'end' as const,
      minWidth: 48,
      priority: 2,
      listColumn: true,
      render: (item: Item) => {
        const row = serviceOf(item);
        return row ? formatServiceCpu(usageFor(row.serviceId)) : null;
      },
    }] : []),
    {
      key: 'memory',
      title: t('machineServices.columns.memory'),
      align: 'end',
      minWidth: 64,
      priority: 2,
      listColumn: true,
      render: (item) => {
        const row = serviceOf(item);
        const usage = row ? usageFor?.(row.serviceId) : undefined;
        const memoryBytes = usage === undefined
          ? row ? machineServiceRunFacts(row, Date.now()).memoryBytes : null
          : usage?.memoryBytes ?? null;
        return memoryBytes === null
          ? null
          : formatMachineBytes(memoryBytes, 'memory');
      },
    },
    {
      key: 'up',
      title: t('machineServices.columns.up'),
      align: 'end',
      minWidth: 64,
      priority: 1,
      listColumn: true,
      render: (item) => {
        const row = serviceOf(item);
        const upMs = row ? machineServiceRunFacts(row, Date.now()).upMs : null;
        return upMs === null
          ? null
          : describeMachineUptimeSpan(Date.now() - upMs, Date.now());
      },
    },
  ];
}

const NO_RUN_FACTS = Object.freeze({ memoryBytes: null, upMs: null });

/**
 * The list row's second line: what the service is. A running service its own health source hasn't verified says so
 * quietly (lab: "running, no health check"); a phone also says what its source reported about the run (lab Memory and
 * Up: only known values, never a zero for unknown), which a wide page's own columns say. There the line wraps, so a
 * long service name never cuts the figures after it.
 */
export function machineServiceByline(
  row: MachineServiceRowV1,
  runFactsInColumns: boolean,
  railpack?: true,
  usage?: MachineServiceRowV1['usage'],
): React.ReactNode {
  const qualifier = machineServiceHealthQualifier(row);
  const health = qualifier ? t(`machineServices.health.${qualifier}`) : null;
  const healthLine = health && !isMachineServiceListener(row) ? t('machineServices.health.running', { health }) : health;
  const run = runFactsInColumns ? NO_RUN_FACTS : machineServiceRunFacts(row, Date.now());
  // A wrapping line keeps the figure beside its unit: this formatter joins them with a non-breaking space.
  const memory = run.memoryBytes === null ? null : formatAppDataBytes(run.memoryBytes, { kind: 'memory' });
  const usageLine = runFactsInColumns ? null : usage === undefined ? memory : formatServiceUsage(usage);
  // Up reads like the Machine header's own Up ("Up 1 d 4 h"), from the service's last start.
  const up = run.upMs === null ? null : describeMachineUptime(Date.now() - run.upMs, Date.now());
  const line = [machineServiceIdentityLine(row, railpack), health, usageLine, up].filter(Boolean).join(' · ');
  return !line || runFactsInColumns ? line || null : <CollectionCellText numberOfLines={0}>{line}</CollectionCellText>;
}

/**
 * The state that leads the row's second line (Collection `bylineLead`) when it needs the person, or a stop the person
 * asked for ("Stopped by you", quiet, never a failure). A State column says it instead (Services → Watched).
 */
export function machineServiceBylineLead(row: MachineServiceRowV1, stateInColumn = false): React.ReactNode {
  if (stateInColumn) return null;
  return isMachineServiceListener(row) || machineServiceExpectedStop(row) !== null || machineServiceStateSpeaks(row.state)
    ? <MachineServiceStateWord row={row} /> : null;
}

/**
 * A service's state word (lab svcWatch State): a stop the person asked for reads as that stop, a state that needs the
 * person speaks in its tone, and a quiet one ("Running") stays quiet.
 */
export function MachineServiceStateWord(props: Readonly<{ row: MachineServiceRowV1 }>) {
  const expectedStop = machineServiceExpectedStop(props.row);
  const speaks = expectedStop === null && machineServiceStateSpeaks(props.row.state);
  return (
    <Status
      tone={speaks ? machineServiceStateTone(props.row.state) : 'secondary'}
      label={machineServiceStateLabel(props.row)}
      presentation="inline"
    />
  );
}

/** The State column beside Ports, Memory and Up; an item without its service read draws the column's quiet dash. */
export function machineServiceStateField<Item>(serviceOf: (item: Item) => MachineServiceRowV1 | null): CollectionField<Item> {
  return {
    key: 'state', title: t('projects.deployments.services.columnState'), minWidth: 120, priority: 4, align: 'end', listColumn: true,
    render: (item) => {
      const row = serviceOf(item);
      return row ? <MachineServiceStateWord row={row} /> : null;
    },
  };
}
