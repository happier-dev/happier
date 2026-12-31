import * as React from 'react';
import type { LeveledSettingNearerLayerV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { WorkflowStep, WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { OFFERED_LEVELED_SETTING_IDS, OFFERED_WITHOUT_SESSION_IDS, WORK_START_SETTING_IDS, type OfferedLeveledSettingId } from '@/components/settings/levels/offeredLeveledSettings';
import { decideWorkSetting, type DecideWorkSetting, type WorkSettingsReading } from '@/components/settings/levels/WorkLeveledSettings';
import { useRoleCatalogEntry } from '@/components/roles/catalog/useRoleCatalog';
import { useFolderProjectSelection } from '@/hooks/projects/useWorkProjectTeam';
import { leveledSettingCandidates } from '@/hooks/settings/useLeveledSetting';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { findRoleRunsAsKind } from '@/sync/domains/roles/roleCatalog';
import type { WorkflowStepRunsIn } from '@/sync/domains/workflows/workflowAuthoring';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';

import type { WorkflowRunAsTargetKind } from '../run/workflowRunAsTargets';
import { WorkflowStepPlaceContext } from './WorkflowProjectTargetControl';

const isWorkStartSetting = (id: OfferedLeveledSettingId) => WORK_START_SETTING_IDS.some(settingId => settingId === id);
const OFFERED_WITHOUT_WORK_START_IDS = OFFERED_LEVELED_SETTING_IDS.filter(id => !isWorkStartSetting(id));

/**
 * What the places behind a workflow say for work in its folder, read once for the whole editor. Null while that isn't
 * known: no folder yet, a saved cloud computer, or a read still on its way.
 */
export function useWorkflowWorkSettings(target: WorkflowAuthoringTarget | null | undefined, scope: ServerAccountScope | null): WorkSettingsReading | null {
    const project = target && isWorkflowProjectTarget(target) && target.directory.trim() ? target : null;
    const machineId = project?.machineId;
    const path = project?.directory;
    const workspaceId = project?.workspaceRefId;
    const folder = React.useMemo(() => machineId && path ? { machineId, path, ...(workspaceId ? { workspaceId } : {}) } : null, [machineId, path, workspaceId]);
    const selection = useFolderProjectSelection(folder, scope);
    const { read, projectRead } = useManagedSessionDefaults({
        enabled: selection !== null, serverId: scope?.serverId ?? '', teamId: null, agentTargetKey: '', projectContext: selection,
    });
    const context = selection !== null && read.status === 'ready' ? read.context : null;
    const projectName = projectRead.data?.source?.name;
    const teamName = projectRead.data?.teamName;
    const groupNames = useLeveledSettingGroupNames(scope, context, OFFERED_LEVELED_SETTING_IDS);
    return React.useMemo(() => context && {
        context, names: { projectName, teamName, organization: context.policyDefaults?.organization },
        groupNames: Object.fromEntries(OFFERED_LEVELED_SETTING_IDS.map(id => [id,
            leveledSettingCandidates(context, id, {}, [], groupNames).find(({ source }) => source === 'group')?.names.groupName])),
    }, [context, groupNames, projectName, teamName]);
}

/** A chosen preset's own choice, and whether the catalog here holds that preset. */
function readPreset(presetId: string | null | undefined, facts: SessionAuthoringControlFacts | undefined) {
    const preset = presetId ? facts?.profiles?.find(({ id }) => id === presetId) : undefined;
    return { layer: { source: 'preset', settings: preset?.settings } satisfies LeveledSettingNearerLayerV1,
        known: !presetId || preset !== undefined, name: preset?.label };
}

/** Where a step runs: what the step says, else the workflow's choice for all steps. A background run has no Session. */
export function useWorkflowStepTarget(runsIn: WorkflowStepRunsIn, workflowTarget: WorkflowRunAsTargetKind | undefined): WorkflowRunAsTargetKind {
    const role = typeof runsIn === 'string' ? null : runsIn;
    const { entry } = useRoleCatalogEntry(role?.roleId ?? null);
    const said = typeof runsIn === 'string' ? runsIn : role && findRoleRunsAsKind(role.roleId, role.workflowRoles, entry);
    return (said === 'background_run' ? 'detached_run' : said) ?? workflowTarget ?? 'session';
}

/**
 * The settings that have an effect on one step, and which value of each counts, decided as its Run decides it. A value is
 * unknown on a surface that doesn't know the workflow's place.
 */
export function useStepWorkSettings(input: Readonly<{
    step: WorkflowStep;
    workflowSettings: LeveledSettingChoicesV1 | undefined;
    effective: Pick<WorkflowStepExecutionSelection, 'profileId' | 'conversation'>;
    facts: SessionAuthoringControlFacts | undefined;
    target: WorkflowRunAsTargetKind;
}>): Readonly<{ ids: readonly OfferedLeveledSettingId[]; decide: DecideWorkSetting }> {
    const reading = React.useContext(WorkflowStepPlaceContext)?.workSettings;
    const own = input.step.execution?.settings;
    const { effective, facts, workflowSettings } = input;
    const { conversation, profileId } = effective;
    const decide = React.useMemo((): DecideWorkSetting => {
        const step = { source: 'step', settings: own } as const;
        const continuing = conversation && conversation.kind !== 'fresh';
        const preset = readPreset(profileId, facts);
        return id => {
            if (continuing && !isWorkStartSetting(id)) return decideWorkSetting(id, { reading, nearer: [step], complete: false });
            return decideWorkSetting(id, { reading, complete: preset.known,
                nearer: [step, { source: 'workflow', settings: workflowSettings }, preset.layer] });
        };
    }, [conversation, facts, own, profileId, reading, workflowSettings]);
    const ids = input.target === 'detached_run' ? OFFERED_WITHOUT_SESSION_IDS
        : input.step.inputMode === 'none' ? OFFERED_WITHOUT_WORK_START_IDS : OFFERED_LEVELED_SETTING_IDS;
    return { ids, decide };
}

/** The same for the workflow's own lines: what counts for its steps, and what would without its own choice. */
export function useWorkflowOwnWorkSettings(input: Readonly<{
    reading: WorkSettingsReading | null | undefined;
    defaults: Pick<WorkflowStepExecutionSelection, 'settings' | 'profileId'>;
    facts: SessionAuthoringControlFacts | undefined;
}>) {
    const { facts, reading } = input;
    const { profileId, settings } = input.defaults;
    return React.useMemo(() => {
        const preset = readPreset(profileId, facts);
        const places = { reading, complete: preset.known };
        return <Id extends OfferedLeveledSettingId>(id: Id) => ({
            decision: decideWorkSetting(id, { ...places, nearer: [{ source: 'workflow', settings }, preset.layer] }),
            next: decideWorkSetting(id, { ...places, nearer: [preset.layer] }),
            names: { ...reading?.names, groupName: reading?.groupNames?.[id], ...(preset.name === undefined ? {} : { presetName: preset.name }) },
        });
    }, [facts, profileId, reading, settings]);
}
