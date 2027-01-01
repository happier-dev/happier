import * as React from 'react';
import type { LeveledSettingNearerLayerV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowStep, WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { WORKFLOW_SETTING_IDS, WORKFLOW_SETTINGS_WITHOUT_SESSION_IDS, WORK_START_SETTING_IDS, type WorkflowSettingId } from '@/components/settings/levels/offeredLeveledSettings';
import { decideWorkSetting, type DecideWorkSetting, type WorkSettingsReading } from '@/components/settings/levels/WorkLeveledSettings';
import { useRoleCatalogEntry } from '@/components/roles/catalog/useRoleCatalog';
import { useFolderProjectSelection } from '@/hooks/projects/useWorkProjectTeam';
import { leveledSettingCandidates } from '@/hooks/settings/useLeveledSetting';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { describeRoleStartKindRefusal, findRoleRunsAsKind } from '@/sync/domains/roles/roleCatalog';
import type { WorkflowStepRunsIn } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';

import type { WorkflowRunAsTargetKind } from '../run/workflowRunAsTargets';
import { WorkflowStepPlaceContext } from './WorkflowProjectTargetControl';

const isWorkStartSetting = (id: WorkflowSettingId) => WORK_START_SETTING_IDS.some(settingId => settingId === id);
const WITHOUT_WORK_START_IDS = WORKFLOW_SETTING_IDS.filter(id => !isWorkStartSetting(id));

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
    const groupNames = useLeveledSettingGroupNames(scope, context, WORKFLOW_SETTING_IDS);
    return React.useMemo(() => context && {
        context, names: { projectName, teamName, organization: context.policyDefaults?.organization },
        groupNames: Object.fromEntries(WORKFLOW_SETTING_IDS.map(id => [id,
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

/** Why the Role a step works as refuses to run there, per target; `null` where it agrees or another choice runs the step. */
export function useWorkflowStepRoleRefusals(draft: Pick<WorkflowEditorDraft, 'defaults' | 'roles'>, step: WorkflowStep): Readonly<Record<WorkflowRunAsTargetKind, string | null>> {
    const participant = step.execution?.participant ?? draft.defaults.participant;
    const engine = participant === undefined ? readWorkflowEngineChoiceV1(draft.defaults, step.execution) : undefined;
    const roleId = engine && 'roleId' in engine ? engine.roleId : null;
    const { entry } = useRoleCatalogEntry(roleId);
    return {
        session: roleId === null ? null : describeRoleStartKindRefusal('session', roleId, draft.roles, entry),
        detached_run: roleId === null ? null : describeRoleStartKindRefusal('background_run', roleId, draft.roles, entry),
    };
}

/**
 * The settings that have an effect on one step, and which value of each counts, decided as its Run decides it. A value is
 * unknown on a surface that doesn't know the workflow's place.
 */
export function useStepWorkSettings(input: Readonly<{
    step: WorkflowStep;
    workflowSettings: LeveledSettingChoicesV1 | undefined;
    workflowProfileId?: WorkflowStepExecutionSelection['profileId'];
    writesIntoExistingSession?: boolean;
    effective: Pick<WorkflowStepExecutionSelection, 'profileId' | 'conversation'>;
    facts: SessionAuthoringControlFacts | undefined;
    target: WorkflowRunAsTargetKind;
}>): Readonly<{ ids: readonly WorkflowSettingId[]; decide: DecideWorkSetting }> {
    const reading = React.useContext(WorkflowStepPlaceContext)?.workSettings;
    const own = input.step.execution?.settings;
    const { effective, facts, workflowSettings, workflowProfileId, writesIntoExistingSession } = input;
    const { conversation, profileId } = effective;
    const decide = React.useMemo((): DecideWorkSetting => {
        const step = { source: 'step', settings: own } as const;
        const continuing = conversation && conversation.kind !== 'fresh';
        const stepPreset = readPreset(profileId, facts);
        const workStartPreset = readPreset(writesIntoExistingSession ? undefined : workflowProfileId, facts);
        return id => {
            const workStart = isWorkStartSetting(id);
            if (continuing && !workStart) return decideWorkSetting(id, { reading, nearer: [step], complete: false });
            const preset = workStart ? workStartPreset : stepPreset;
            return decideWorkSetting(id, { reading, complete: preset.known,
                nearer: [step, { source: 'workflow', settings: workflowSettings }, preset.layer] });
        };
    }, [conversation, facts, own, profileId, reading, workflowSettings, workflowProfileId, writesIntoExistingSession]);
    const ids = input.target === 'detached_run' ? WORKFLOW_SETTINGS_WITHOUT_SESSION_IDS
        : input.step.inputMode === 'none' ? WITHOUT_WORK_START_IDS : WORKFLOW_SETTING_IDS;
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
        return <Id extends WorkflowSettingId>(id: Id) => ({
            decision: decideWorkSetting(id, { ...places, nearer: [{ source: 'workflow', settings }, preset.layer] }),
            next: decideWorkSetting(id, { ...places, nearer: [preset.layer] }),
            names: { ...reading?.names, groupName: reading?.groupNames?.[id], ...(preset.name === undefined ? {} : { presetName: preset.name }) },
        });
    }, [facts, profileId, reading, settings]);
}
