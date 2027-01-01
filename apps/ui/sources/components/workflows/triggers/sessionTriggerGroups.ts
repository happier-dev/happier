import type { TriggerTargetV1} from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { isWorkflowTriggerSourceGoneV1 as isWorkflowTriggerSourceGone } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { isWorkflowRepositorySourceRefusalCodeV1, parseWorkflowDefinitionRefV1, workflowRepositoryFileNameV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { t } from '@/text';
import { describeRepositoryWorkflowSourceRefusal } from '../presentation/repositoryWorkflowPresentation';

import { formatTriggerSetSummary, formatNextScheduledRun, type ScheduledRunQualifierTime } from './formatTriggerSummary';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { presentScheduleHold, readSetScheduleHold } from './scheduleHoldPresentation';

/**
 * The one reading of the source-lookup result. The lookup answers the same not-found for a deleted Workflow
 * and for access withdrawn from it, so what a surface draws for this state stays neutral and identical
 * for both. A retained 0.2 automation keeps its own locked copy.
 */
export { isWorkflowTriggerSourceGone };

/**
 * Why a saved set can't start, for a source that may come back: its computer, its folder or its file. Null when it can
 * start, when its source is gone for good, and for a retained 0.2 automation, which keep their own words.
 */
export function describeWorkflowTriggerUnavailableSource(set: Pick<WorkflowTriggerSetV1, 'health' | 'legacy' | 'sourceUnavailableCode' | 'target' | 'project'>,
    machine: string | null = null): string | null {
    if (set.health !== 'source_unavailable' || set.legacy !== undefined || isWorkflowTriggerSourceGone(set)) return null;
    const code = set.sourceUnavailableCode;
    if (code === 'machine_offline' || code === 'machine_unavailable') return t('workflows.triggers.row.sourceComputerOff', { machine });
    const file = readRepositoryTriggerFile(set)?.name;
    if (file === undefined || code === 'target_unavailable') return t('workflows.triggers.row.sourceFolderUnusable');
    return describeRepositoryWorkflowSourceRefusal(isWorkflowRepositorySourceRefusalCodeV1(code) ? code : 'source_unavailable', file);
}

/** The repository file a set starts. */
export function readRepositoryTriggerFile(set: Pick<WorkflowTriggerSetV1, 'target'>): Readonly<{ workflow: string; name: string }> | null {
    if (set.target?.kind !== 'workflow') return null;
    const ref = parseWorkflowDefinitionRefV1(set.target.ref);
    return ref?.kind === 'repo' ? { workflow: set.target.ref, name: workflowRepositoryFileNameV1(ref.path) } : null;
}

/** A row is named by what it runs (07 S16 presentation item 4); a repository file without a known title by its file name. */
export function describeTriggerTarget(target: TriggerTargetV1 | undefined, resolveWorkflowTitle: (ref: string) => string | null): string {
    return workflowTriggerDisplayNameV1({ target }, {
        then: { runWorkflow: t('workflows.triggers.then.runWorkflow'), sendPrompt: t('workflows.triggers.then.sendPrompt'),
            notifyMe: t('workflows.triggers.then.notifyMe'), doAction: t('workflows.triggers.then.doAction') },
        block: workflowBlockReferenceLabel,
        resolveWorkflowTitle: ref => resolveWorkflowTitle(ref) ?? readRepositoryTriggerFile({ target })?.name ?? null,
        empty: t('workflows.triggers.row.steps', { count: 0 }),
    }) ?? t('workflows.triggers.row.workflowUnavailable');
}

/** What an Account trigger's own steps do, as its Library row and its popover name them: a single Action by its title. */
export function describeTriggerSteps(target: TriggerTargetV1 | undefined): string {
    const blocks = target?.kind === 'inline' ? target.definition.blocks : [];
    return blocks.length === 1 && blocks[0]?.kind === 'action' ? workflowBlockReferenceLabel(blocks[0]) : describeTriggerTarget(target, () => null);
}

/** Read-only predecessor presentation shared by the column, session and editor. Never write authority. */
export function describeLegacyTriggerSet(set: WorkflowTriggerSetV1, resolveMachineTitle?: (id: string) => string | null): Readonly<{
    title: string; qualifier: string; qualifierTime?: ScheduledRunQualifierTime;
}> | null {
    if (!set.legacy) return null;
    const first = set.target?.kind === 'inline' ? set.target.definition.blocks[0] : undefined;
    const prompt = first?.kind === 'step' ? first.document.text : null;
    const placements = set.legacy.placements ?? (set.project?.machineId === undefined ? null : [set.project]);
    const timezones = [...new Set(set.triggers.flatMap((trigger) => trigger.kind === 'schedule' && trigger.schedule.kind !== 'once' && trigger.schedule.timezone ? [trigger.schedule.timezone] : []))];
    const nextRuns = set.triggers.flatMap((trigger) => trigger.kind === 'schedule' && trigger.nextRunAt !== null ? [trigger.nextRunAt] : []);
    const next = nextRuns.length === 0 ? null : Math.min(...nextRuns);
    const prefix = [formatTriggerSetSummary(set.triggers), ...timezones].join(' · ');
    // A schedule held by an earlier open run states that fact; it no longer counts down.
    const hold = presentScheduleHold(readSetScheduleHold(set), next, Date.now());
    const suffix = [
        placements === null ? null : `${t('workflows.triggers.editor.runsOn')}: ${placements.length === 1 ? '' : t('workflows.triggers.row.machines', { count: placements.length })}`,
        ...(placements ?? []).map((placement) => `${resolveMachineTitle?.(placement.machineId) ?? placement.machineId} · ${placement.directory}`),
        t('workflows.triggers.row.legacyCreated'),
    ].filter(Boolean).join('\n');
    return {
        title: set.legacy.lockedReason === 'session_key_required' ? t('workflows.triggers.row.sessionKeyRequired')
            : set.legacy.lockedReason === 'migration_required' ? t('workflows.triggers.row.templateRecoveryRequired')
                : set.legacy.lockedReason === 'decryption_failed' ? t('workflows.triggers.row.templateDecryptionFailed')
                    : prompt === null ? t('workflows.triggers.row.legacyUnavailable') : prompt || t('workflows.triggers.then.sendPrompt'),
        qualifier: [prefix,
            formatNextScheduledRun(next, set.enabled && set.triggers.some((trigger) => trigger.enabled && trigger.kind === 'schedule'), undefined, hold),
            suffix,
        ].filter(Boolean).join('\n'),
        ...(next === null || hold ? {} : { qualifierTime: { atMs: next, prefix, suffix } }),
    };
}
