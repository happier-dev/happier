import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';

import { formatCheckNumber, sayWithComputer } from './checkFormat';
import { readMonitoringMetricCheckPage } from './monitoringMetricChecks';
import { readScriptCheck, scriptCheckSource, type ScriptCheckSource } from './scriptCheck';
import type { CheckPreviewRead } from './useCheckPreview';
import type { CheckPeriod, CheckStart } from './viewCheck';
import { CheckForm, VIEW_CHECK_SHEET } from './ViewCheckSheet';

const n = 'projects.deployments.monitoring.metric' as const;

/** What the script reported when it was read once. */
export type ScriptCheckReading = Readonly<{ reading: Extract<WorkflowReadingV1, { kind: 'value' }>; at: number }>;
type ExistingScriptCheck = Readonly<{ set: WorkflowTriggerSetV1; check: NonNullable<ReturnType<typeof readScriptCheck>> }>;
type ScriptCheckSheetProps = Readonly<{
    source: ScriptCheckSource;
    /** Null for a saved check, which has its own earlier looks. */
    once: ScriptCheckReading | null;
    existing?: ExistingScriptCheck;
    machineId?: string;
    lifetime: ServerAccountScopeLifetime;
    start?: CheckStart;
}>;

/** Tell me when a number a project's script reports passes a limit: the window of every other number, over that script. */
export function showScriptCheckSheet(props: ScriptCheckSheetProps): void {
    Modal.show({ component: ScriptCheckSheet, ...VIEW_CHECK_SHEET, props });
}

export function ScriptCheckSheet(props: ScriptCheckSheetProps & CustomModalInjectedProps) {
    // The form's own `source` is an Action's; the script stays here.
    const { source, ...form } = props;
    const { once, existing, lifetime, onClose } = form;
    const { measure, unit } = source.expectedReading;
    const machineId = existing?.check.machineId ?? props.machineId ?? source.workspace.machineId;
    const computer = useServerScopedMachineLabel(lifetime.scope.serverId, machineId) ?? t('viewChecks.thisComputer');
    const [openedAt] = React.useState(Date.now);
    React.useEffect(() => {
        const retirement = lifetime.onRetire(onClose);
        return () => retirement.dispose();
    }, [lifetime, onClose]);
    const { looks, retry } = useEarlierLooks(existing, lifetime);
    const read = React.useMemo((): CheckPreviewRead => {
        const known = { source: scriptCheckSource(source), machineId, homeCanLook: false };
        const periods = once ? [{ period: once.reading.period, value: once.reading.value }] : existing ? looks : [];
        if (periods === 'loading') return { ...known, kind: 'loading' };
        if (periods === 'failed') return { ...known, kind: 'failed', message: null };
        const previewRange = { from: periods[0]?.period.from ?? openedAt, to: periods.at(-1)?.period.to ?? openedAt };
        return { ...known, kind: 'ready', preview: { previewRange, series: { periods: [...periods],
            provenance: { queryRef: source.name, completeness: { complete: true } } } } };
    }, [source, once, existing, looks, machineId, openedAt]);
    const record = React.useMemo(() => existing ? { kind: 'window' as const, looker: 'computer' as const, set: existing.set,
        triggerId: existing.check.triggerId, machineId, value: existing.check.value } : null, [existing, machineId]);
    return <>
        <CheckForm {...form} artifactId="" name={`${measure} (${unit})`} record={record} read={read} retry={retry} sealed={false} canApprove={false}
            existing={existing ? { automationId: existing.set.automationId, triggerId: existing.check.triggerId, accountLifetime: lifetime } : undefined} />
        <ItemGroup header="none" surface="sheet" constrainToContentWidth={false}>
            <Item testID="view-check.script" title={t(`${n}.scriptFrom`, { script: source.name })} showChevron={false}
                subtitle={sayWithComputer(computer, name => once ? t(`${n}.scriptRead`, { when: formatRelativeTime(once.at, openedAt), value: `${formatCheckNumber(once.reading.value)} ${unit}`, computer: name })
                    : t(`${n}.scriptRuns`, { computer: name }))} />
        </ItemGroup>
    </>;
}

/** The numbers a saved check kept from its latest looks, oldest first. */
function useEarlierLooks(existing: ExistingScriptCheck | undefined, lifetime: ServerAccountScopeLifetime) {
    const [looks, setLooks] = React.useState<readonly CheckPeriod[] | 'loading' | 'failed'>('loading');
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    React.useEffect(() => {
        if (!existing) return;
        const controller = new AbortController();
        setLooks('loading');
        void readMonitoringMetricCheckPage({ automationId: existing.set.automationId, triggerId: existing.check.triggerId }, lifetime, undefined, controller.signal)
            .then(({ readings }) => readings.flatMap(({ at, period, value }) => value.kind === 'available'
                ? [{ period: period ?? { from: at, to: at + 1 }, value: value.value }] : []), () => 'failed' as const)
            .then(next => { if (!controller.signal.aborted) setLooks(next); });
        return () => controller.abort();
    }, [existing, lifetime, attempt]);
    return { looks, retry };
}
