import * as React from 'react';
import type { LeveledSettingNearerLayerV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { WorkflowStep, WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { decideWorkQuietHelper, type WorkQuietHelperDecision, type WorkSettingsReading } from '@/components/settings/levels/WorkLeveledSettings';
import { useFolderProjectSelection } from '@/hooks/projects/useWorkProjectTeam';
import { leveledSettingCandidates } from '@/hooks/settings/useLeveledSetting';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import { useManagedSessionDefaults } from '@/hooks/teams/useManagedSessionDefaults';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';

import { WorkflowStepPlaceContext } from './WorkflowProjectTargetControl';

const QUIET: readonly ['coordinationHelperQuietReport'] = ['coordinationHelperQuietReport'];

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
    const groupNames = useLeveledSettingGroupNames(scope, context, QUIET);
    return React.useMemo(() => context && {
        context, names: { projectName, teamName, organization: context.policyDefaults?.organization,
            groupName: leveledSettingCandidates(context, QUIET[0], {}, [], groupNames).find(({ source }) => source === 'group')?.names.groupName },
    }, [context, groupNames, projectName, teamName]);
}

/** A chosen preset's own choice, and whether the catalog here holds that preset. */
function readPreset(presetId: string | null | undefined, facts: SessionAuthoringControlFacts | undefined) {
    const preset = presetId ? facts?.profiles?.find(({ id }) => id === presetId) : undefined;
    return { layer: { source: 'preset', settings: preset?.settings } satisfies LeveledSettingNearerLayerV1,
        known: !presetId || preset !== undefined, name: preset?.label };
}

/** Which value counts for one step, decided as its Run decides it. Null on a surface that doesn't know the workflow's place. */
export function useStepQuietHelper(input: Readonly<{
    step: WorkflowStep;
    workflowSettings: LeveledSettingChoicesV1 | undefined;
    effective: Pick<WorkflowStepExecutionSelection, 'profileId' | 'conversation'>;
    facts: SessionAuthoringControlFacts | undefined;
}>): WorkQuietHelperDecision {
    const reading = React.useContext(WorkflowStepPlaceContext)?.workSettings;
    const own = input.step.execution?.settings;
    const { effective, facts, workflowSettings } = input;
    const { conversation, profileId } = effective;
    return React.useMemo(() => {
        const step = { source: 'step', settings: own } as const;
        // A step that goes on with another conversation takes over what that one started with.
        if (conversation && conversation.kind !== 'fresh') return decideWorkQuietHelper({ reading, nearer: [step], complete: false });
        const preset = readPreset(profileId, facts);
        return decideWorkQuietHelper({ reading, complete: preset.known,
            nearer: [step, { source: 'workflow', settings: workflowSettings }, preset.layer] });
    }, [conversation, facts, own, profileId, reading, workflowSettings]);
}

/** The same for the workflow's own line: what counts for its steps, and what would without its own choice. */
export function useWorkflowQuietHelper(input: Readonly<{
    reading: WorkSettingsReading | null | undefined;
    defaults: Pick<WorkflowStepExecutionSelection, 'settings' | 'profileId'>;
    facts: SessionAuthoringControlFacts | undefined;
}>) {
    const { facts, reading } = input;
    const { profileId, settings } = input.defaults;
    return React.useMemo(() => {
        const preset = readPreset(profileId, facts);
        const places = { reading, complete: preset.known };
        return {
            decision: decideWorkQuietHelper({ ...places, nearer: [{ source: 'workflow', settings }, preset.layer] }),
            next: decideWorkQuietHelper({ ...places, nearer: [preset.layer] }),
            names: { ...reading?.names, ...(preset.name === undefined ? {} : { presetName: preset.name }) },
        };
    }, [facts, profileId, reading, settings]);
}
