import * as React from 'react';
import type { MachineProcessesAnswerV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

import { ProcessesCollection, useProcessesCollectionModel } from '@/components/machines/processes/ProcessesCollection';
import { buildProcessesSummaryRows, useProcessesCollectionAnatomy } from '@/components/machines/processes/processesCollectionAnatomy';
import { buildMachineProcessesView, selectMachineProcessesTotals, type ProcessesSort } from '@/components/machines/processes/processesPresentation';
import { createProcessesAnswer, PROCESSES_FIXTURE_BYTES } from '@/components/machines/processes/testkit/processesAnswerFixture';
import { ProcessesControllerContext, type ProcessesController } from '@/components/machines/processes/useProcessesController';
import { MachineUsingTheMost } from '@/components/machines/vitals/MachineUsingTheMost';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

const { GB } = PROCESSES_FIXTURE_BYTES;
const MACHINE = { serverId: 'specimen', machineId: 'specimen-machine', machineName: 'devbox-fsn1' } as const;
const TITLES = new Map([['session:refactor', 'Refactor glass pipeline'], ['service:website', 'website · dev server'], ['happier', 'Happier']]);
const BY_MEMORY: ProcessesSort = { key: 'memory', direction: 'descending' };
const noop = () => {};

/** The lab's devbox (machine-surfaces-1204 b1 and b2) as a daemon's watched answer: owners, their processes and the moving CPU. */
function createSpecimenAnswer(): MachineProcessesAnswerV1 {
  const answer = createProcessesAnswer();
  const at = Date.now();
  const series = (cpu: number, seed: number) => Array.from({ length: 40 }, (_, index) => ({ capturedAtMs: at - (40 - index) * 5_000,
    cpuPercent: Math.max(0, cpu * (1 + 0.6 * Math.sin((index + seed) / 2.3) + 0.3 * Math.sin((index * seed) / 5))), memoryBytes: GB }));
  return { ...answer, capturedAtMs: at, leftBehind: answer.leftBehind.map(row => ({ ...row, confirmedAtMs: at - 3 * 3_600_000 })), history: Object.fromEntries(answer.owners.flatMap((owner, index) => [
    [owner.rowId, series(owner.totals.cpuPercent ?? 0, index + 2)],
    ...owner.members.map((row, member) => [row.ref, series(row.cpuPercent ?? 0, member + 3)] as const),
  ])) };
}
const SAMPLE: MachineVitalsSampleV1 = { v: 1, sampledAt: 1, intervalMs: 2_000, cpu: { reported: true, busyPct: 23 },
  memory: { reported: true, totalBytes: 32 * GB, availableBytes: 21 * GB, usedBytes: 11 * GB, pressure: { level: 'calm', source: 'psi' } },
  disk: { reported: true, volumes: [] }, network: { reported: false, reason: 'unavailable' } };

/** The Overview's "Using the most", opening onto the tree as the page reads it; `reading` never answers. */
function UsingTheMost(props: Readonly<{ answer: MachineProcessesAnswerV1; reading?: boolean }>) {
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set(props.reading ? ['o:session:refactor'] : []));
  const branches = React.useMemo(() => ({ open, onOpenChange: (key: string, isOpen: boolean) =>
    setOpen(current => new Set(isOpen ? [...current, key] : [...current].filter(entry => entry !== key))) }), [open]);
  const owners = React.useMemo(() => ({ ...props.answer, owners: props.answer.owners.map(owner => ({ ...owner, members: [] })) }), [props.answer]);
  return <MachineUsingTheMost {...MACHINE} sample={SAMPLE} cpuCapacityCores={8} processes={owners} processesStatus="ready" offline={false}
    branches={branches} tree={open.size > 0 && !props.reading ? props.answer : null} onOpenProcesses={noop} />;
}

/** The menus name their actions; nothing here has a computer to act on. */
const CONTROLLER: ProcessesController = { unavailableReason: null, stopping: new Set(), leaving: new Set(), hidden: new Set(), pendingFreedBytes: 0,
  meterNote: null, startAgainReview: null, previewStop: noop, canStop: () => true, stop: noop, killProcess: noop, killTree: noop, cleanUp: noop,
  openSession: noop, copy: noop, titleOf: item => item.key };

function ProcessesTable(props: Readonly<{ answer: MachineProcessesAnswerV1 }>) {
  const compact = useDeviceType() === 'phone';
  const items = React.useMemo(() => buildMachineProcessesView({ answer: props.answer, scope: 'happier', sort: BY_MEMORY }).items, [props.answer]);
  const model = useProcessesCollectionModel({ items, openKey: null, onOpenChange: noop, initialOpenBranches: ['o:session:refactor', 'p:shell'] });
  const anatomy = useProcessesCollectionAnatomy(React.useMemo(() => ({ ...MACHINE, titles: TITLES, cpuCapacityCores: 8, history: props.answer.history,
    compact, phoneTable: true }), [compact, props.answer.history]));
  const totals = selectMachineProcessesTotals(props.answer, { usedMemoryBytes: 11 * GB, cpuBusyPercent: 23 });
  return <ProcessesControllerContext.Provider value={CONTROLLER}>
    <ItemGroup title={t('machineVitals.usingTheMost.processes')}>
      <ProcessesCollection testID="machine-processes-table" model={model} anatomy={anatomy} presentation="table" phoneTable={compact} detail="none"
        scroll="page" preferredListRatio={1} accessibilityLabel={t('machineProcesses.tableLabel', { machine: MACHINE.machineName })}
        sort={{ ...BY_MEMORY, onChange: noop }} summaryRows={buildProcessesSummaryRows({ totals, machineName: MACHINE.machineName })} />
    </ItemGroup>
  </ProcessesControllerContext.Provider>;
}

/** Dev-only: the computer page's process rows with made-up processes (`/dev/session-resources-specimen?scene=machine-processes`). */
export function MachineProcessesSpecimen() {
  const [answer] = React.useState(createSpecimenAnswer);
  return <ItemList testID="machine-processes-specimen">
    <UsingTheMost answer={answer} />
    <UsingTheMost answer={answer} reading />
    <ProcessesTable answer={answer} />
  </ItemList>;
}
