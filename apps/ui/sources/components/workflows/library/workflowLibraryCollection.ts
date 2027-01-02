import { isWorkflowTriggerUnavailableAccountSourceV1, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 } from '@happier-dev/protocol/automations/automationApiV3';
import { WORKFLOW_TRIGGER_SET_STORAGE_NAME, workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { formatWorkflowDefinitionLibraryTitle } from '../presentation/workflowProblemPresentation';
import { readAccountCloudDataViewSchedule } from '../triggers/accountTriggerRows';
import { formatTriggerSetSummary } from '../triggers/formatTriggerSummary';
import { describeLegacyTriggerSet, describeTriggerSteps, isWorkflowTriggerSourceGone } from '../triggers/sessionTriggerGroups';
import type { WorkflowLibraryDefinition } from './workflowLibraryReads';
import type { WorkflowAutomationRunSummary, WorkflowLibraryRunSummary } from './useWorkflowLibrarySummaries';
import { t } from '@/text';
import { readWorkflowLibraryActiveRunState } from './workflowRunStrip';

export type AccountWorkflowOpenTarget = Readonly<{
    kind: 'accountTrigger';
    automationId: string;
    triggerId: WorkflowTriggerSetV1['triggers'][number]['id'] | null;
}>;
export type WorkflowLibraryOpenTarget = Readonly<{ kind: 'definition'; definitionId: string; href: string }> | AccountWorkflowOpenTarget;

export type WorkflowLibraryRecordRowState = ReturnType<typeof readWorkflowLibraryDefinitionState>;

type LibraryRecordFacts = Readonly<{
    key: string;
    name: string;
    triggerSummary: string;
    updatedAt: number;
}>;

export type WorkflowLibraryRecordRow = LibraryRecordFacts & (Readonly<{
    group: 'library' | 'sharedWithYou'; definition: WorkflowLibraryDefinition;
    openTarget: Extract<WorkflowLibraryOpenTarget, { kind: 'definition' }>;
    /** Undefined means unread; a present summary with lastRun:null means no run. */
    lastRunSummary: WorkflowLibraryRunSummary | undefined;
    state: WorkflowLibraryRecordRowState;
}> | Readonly<{
    group: 'library'; accountTrigger: WorkflowTriggerSetV1;
    openTarget: AccountWorkflowOpenTarget;
    lastRunSummary: WorkflowAutomationRunSummary | undefined;
    state: WorkflowLibraryRecordRowState;
    triggerSetOff: boolean;
    reviewRequired: boolean;
    /** All existing settings editors remain reachable when a Workflow has several triggers. */
    triggerOpenTargets: readonly AccountWorkflowOpenTarget[];
}>);

/** Turned off as a whole: the set or every trigger it has. One that may still start isn't off yet. */
export function isWorkflowLibraryTriggerSetOff(set: WorkflowTriggerSetV1): boolean {
    if (set.turnOffPending) return false;
    return !set.enabled || (set.triggers.length > 0 && set.triggers.every(trigger => !trigger.enabled));
}

/** It is on, but starts an older version until the person saves it again. */
function startsOlderWorkflowVersion(set: WorkflowTriggerSetV1, triggerSetOff?: boolean): boolean {
    return (set.armedWorkflowOutdated || set.armedRolesOutdated) === true && !(triggerSetOff ?? isWorkflowLibraryTriggerSetOff(set));
}

function readWorkflowLibraryDefinitionState(definition: WorkflowLibraryDefinition, summary: WorkflowLibraryRunSummary | undefined, startsOlder: boolean) {
    if (definition.contentStatus !== 'available') return 'unavailable';
    if (summary?.needsYouRunId || startsOlder) return 'needsYou';
    return readWorkflowLibraryActiveRunState(summary)
        ?? (definition.triggers.length > 0 && definition.triggers.every(trigger => trigger.enabled === false) ? 'off' : null);
}

/** The name a set was given; the words an unnamed one is stored under are none. */
export function readStoredHostedViewTitle(name: string | undefined) {
    return name === AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 || name === WORKFLOW_TRIGGER_SET_STORAGE_NAME ? undefined : name;
}

export function readHostedViewTitleArtifactId(set: WorkflowTriggerSetV1) {
    return readStoredHostedViewTitle(set.name) === undefined ? set.hostedDataViewArtifactId : undefined;
}

export function describeAccountWorkflowLibraryRecord(set: WorkflowTriggerSetV1, hostedViewTitles?: ReadonlyMap<string, string>) {
    const sourceGone = isWorkflowTriggerSourceGone(set);
    const triggerSetOff = isWorkflowLibraryTriggerSetOff(set);
    const summary = formatTriggerSetSummary(set.triggers, {
        offSaidElsewhere: triggerSetOff,
        ...(set.target?.kind !== 'inline' ? {} : { form: 'clause' }),
    });
    const cloudSchedule = readAccountCloudDataViewSchedule(set);
    const startSummary = set.turnOffPending ? joinHappierFacts(t('workflows.triggers.custody.turnOffPending.title'), summary)
        : cloudSchedule ? joinHappierFacts(summary,
        cloudSchedule.schedule.kind === 'cron' ? cloudSchedule.schedule.timezone : null, t('setupOnboarding.relayCloudTitle')) : summary;
    // Steps of its own say what they are about here (a scheduled post's words); a saved Workflow has its own page for that.
    const description = set.target?.kind === 'inline' ? set.description?.replace(/\s+/gu, ' ').trim() : undefined;
    const triggerSummary = joinHappierFacts(startSummary, description);
    // Automatic deployment observers can store their Environment identity as the name.
    const named = set.name === set.automationId || set.name === set.observationOnly?.deploymentEnvironment?.environmentId
        ? undefined : set.name;
    const hostedViewArtifactId = set.hostedDataViewArtifactId;
    const workflowName = sourceGone ? null
        : cloudSchedule ? readStoredHostedViewTitle(named)
            ?? (hostedViewArtifactId === undefined ? undefined : hostedViewTitles?.get(hostedViewArtifactId))
            ?? t('workflows.triggers.hosted.view')
        : named ?? describeLegacyTriggerSet(set)?.title
            ?? (set.observationOnly ? summary : set.target ? describeTriggerSteps(set.target) : null);
    const name = workflowName ?? t('workflows.triggers.row.workflowUnavailable');
    return { name, workflowName, sourceGone, triggerSummary, triggerSetOff };
}

/**
 * The Library's name for the Account Workflow a Run reports by automationId: its row name when the opened
 * trigger set is held, otherwise the stored name by the shared rule. Null when neither names it.
 */
export function describeAccountWorkflowName(storedName: string | null | undefined, set: WorkflowTriggerSetV1 | undefined): string | null {
    if (set) return describeAccountWorkflowLibraryRecord(set).name;
    return (storedName ? workflowTriggerDisplayNameV1({ name: storedName }) : undefined) ?? null;
}

/** One projection and ordering for saved definitions and standalone Account Workflows. No reads. */
export function projectWorkflowLibraryRecords(input: Readonly<{
    serverId?: string | null;
    definitions: Readonly<{ library: readonly WorkflowLibraryDefinition[]; sharedWithYou: readonly WorkflowLibraryDefinition[] }>;
    accountTriggers: readonly WorkflowTriggerSetV1[];
    summaries: ReadonlyMap<string, WorkflowLibraryRunSummary> | null;
    automationSummaries: ReadonlyMap<string, WorkflowAutomationRunSummary> | null;
    hostedViewTitles?: ReadonlyMap<string, string>;
    savedLibraryIncomplete?: boolean;
    inventoryPending?: boolean;
    previous?: readonly WorkflowLibraryRecordRow[];
}>): readonly WorkflowLibraryRecordRow[] {
    if (input.inventoryPending) return input.previous ?? [];
    type ScheduleTrigger = Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }>;
    const occurrenceByTrigger = new Map<string, { automationId: string; scheduledAt: number; trigger: ScheduleTrigger }>();
    for (const set of input.accountTriggers) {
        for (const trigger of set.triggers) {
            if (trigger.kind === 'schedule' && trigger.schedule.kind === 'once' && trigger.spentOnceRun !== undefined) {
                occurrenceByTrigger.set(trigger.id, {
                    automationId: set.automationId, scheduledAt: trigger.schedule.scheduledAt, trigger,
                });
            }
        }
    }
    const startingOlder = new Set(input.accountTriggers.flatMap(set => set.target?.kind === 'workflow' && startsOlderWorkflowVersion(set) ? [set.target.ref] : []));
    const summarizeDefinitionTriggers = (definition: WorkflowLibraryDefinition, offSaidElsewhere: boolean) => {
        if (definition.triggerSummaryErrorCode !== undefined) return t('common.unavailable');
        const first = definition.triggers[0];
        if (first?.kind === 'schedule' && first.schedule.kind === 'once' && first.triggerId !== undefined) {
            const occurrence = occurrenceByTrigger.get(first.triggerId);
            if (occurrence && occurrence.automationId === first.automationId && occurrence.scheduledAt === first.schedule.scheduledAt) {
                return formatTriggerSetSummary([occurrence.trigger, ...definition.triggers.slice(1)], { offSaidElsewhere });
            }
        }
        return formatTriggerSetSummary(definition.triggers, { offSaidElsewhere });
    };
    const projectDefinition = (definition: WorkflowLibraryDefinition, group: 'library' | 'sharedWithYou'): WorkflowLibraryRecordRow => {
        const lastRunSummary = input.summaries?.get(definition.definitionId);
        const state = readWorkflowLibraryDefinitionState(definition, lastRunSummary, startingOlder.has(definition.definitionId));
        return {
            key: definition.definitionId,
            group,
            definition,
            name: formatWorkflowDefinitionLibraryTitle(definition),
            triggerSummary: summarizeDefinitionTriggers(definition, state === 'off'),
            updatedAt: definition.updatedAt ?? 0,
            lastRunSummary,
            state,
            openTarget: { kind: 'definition', definitionId: definition.definitionId, href: createWorkflowDefinitionRoute(definition.definitionId, input.serverId) },
        };
    };
    const definitions = [
        ...input.definitions.library.map(definition => projectDefinition(definition, 'library')),
        ...input.definitions.sharedWithYou.map(definition => projectDefinition(definition, 'sharedWithYou')),
    ];
    const representedDefinitions = new Set(definitions.map(row => row.key));
    const triggers = input.accountTriggers.flatMap((set): WorkflowLibraryRecordRow[] => {
        if (set.scopeSessionId) return [];
        const definitionRef = set.target?.kind === 'workflow' ? set.target.ref : null;
        const unavailable = isWorkflowTriggerUnavailableAccountSourceV1(set);
        if (definitionRef !== null && (representedDefinitions.has(definitionRef)
            || (input.savedLibraryIncomplete && !unavailable))) return [];
        const lastRunSummary = input.automationSummaries?.get(set.automationId);
        const { name, sourceGone, triggerSummary, triggerSetOff } = describeAccountWorkflowLibraryRecord(set, input.hostedViewTitles);
        const lastRun = lastRunSummary?.lastRun ?? null;
        const reviewRequired = set.legacy?.lockedReason === 'review_required';
        const state = unavailable ? 'unavailable'
            : reviewRequired || lastRun?.invocationAttentionRequired === true || startsOlderWorkflowVersion(set, triggerSetOff)
                ? 'needsYou'
                : readWorkflowLibraryActiveRunState(lastRun === null ? undefined : { recent: [{ ...lastRun, runId: lastRun.id }] })
                    ?? (triggerSetOff ? 'off' : null);
        // Nothing of a gone source is editable, so its row is one press: remove the retained set.
        const triggerOpenTargets = (set.triggers.length && !sourceGone ? set.triggers.map(trigger => trigger.id) : [null]).map(triggerId => ({
            kind: 'accountTrigger' as const, automationId: set.automationId, triggerId,
        }));
        return [{
            key: `account-trigger:${set.automationId}`, group: 'library', accountTrigger: set,
            name,
            triggerSummary: triggerSetOff && state !== 'off'
                ? joinHappierFacts(t('workflows.triggers.row.off'), set.triggers.length > 0 ? triggerSummary : null)
                : triggerSummary,
            state,
            triggerSetOff,
            reviewRequired,
            updatedAt: set.updatedAt ?? 0,
            lastRunSummary,
            openTarget: triggerOpenTargets[0]!, triggerOpenTargets,
        }];
    });
    // The existing Library is updated_desc with descending identity as its tie-breaker.
    const previousByKey = new Map(input.previous?.map(row => [row.key, row]));
    // List sources can overlap; one identity has one row in both the column and Library.
    const recordsByKey = new Map<string, WorkflowLibraryRecordRow>();
    for (const row of [...definitions, ...triggers]) {
        if (!recordsByKey.has(row.key)) recordsByKey.set(row.key, row);
    }
    const ordered = [...recordsByKey.values()].map(row => {
        const previous = previousByKey.get(row.key);
        if (!previous || previous.group !== row.group || previous.lastRunSummary !== row.lastRunSummary
            || previous.state !== row.state || previous.name !== row.name || previous.triggerSummary !== row.triggerSummary || previous.updatedAt !== row.updatedAt) return row;
        const unchangedRecord = 'definition' in row
            ? 'definition' in previous && previous.definition === row.definition
            : 'accountTrigger' in previous && previous.accountTrigger === row.accountTrigger;
        return unchangedRecord ? previous : row;
    }).sort((left, right) => right.updatedAt - left.updatedAt || right.key.localeCompare(left.key));
    const previous = input.previous;
    return previous && previous.length === ordered.length && ordered.every((row, index) => previous[index] === row)
        ? previous : ordered;
}
