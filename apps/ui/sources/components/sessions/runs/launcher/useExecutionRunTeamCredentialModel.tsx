import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import * as React from 'react';

import { SessionModelPicker, type SessionModelPickerProps } from '@/components/sessions/modelPicker/SessionModelPicker';
import { resourceHasAvailableTeamCredentialProviderModel } from '@/components/sessions/teamCredentials/teamCredentialProviderModelCurrentness';
import { admitTeamCredentialSelection } from '@/components/sessions/teamCredentials/teamCredentialSelection';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { t } from '@/text';

import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';

export type ExecutionRunTeamCredentialModel = Readonly<{
    /** The Team credential model this start will run on, when one is chosen. */
    selected: TeamCredentialProviderModelSelectionV1 | null;
    /** False while a chosen model is no longer offered by its Team; the start must wait. */
    available: boolean;
    /** The picker, only when a Team offers models for the chosen Agent (or one is chosen). */
    picker: React.ReactNode;
    pickerProps: Pick<SessionModelPickerProps, 'teamCredentialResources' | 'teamCredentialDisplayNames' | 'teamNameById' | 'homeNameByTeamId'
        | 'teamCredentialResourceStatusByKey' | 'selectedTeamCredentialModel' | 'onSelectTeamCredentialModel' | 'probe'>;
}>;

/**
 * A Team credential model for a start: the Home's catalog of Team-provided models for the chosen
 * Agent, the consent a team-visible binding needs (it follows from the choice; the picker says what the
 * choice means), and the currentness check. The action input is the one store of the choice (`teamCredentialModel`,
 * `teamCredentialSessionBindingConsent`, `modelId`); this hook only reads and writes it.
 */
export function useExecutionRunTeamCredentialModel(params: Readonly<{
    sessionId: string | null;
    serverId: string | null;
    machineId: string | null;
    selectedBackendChoice: ExecutionRunLauncherBackendChoice | null;
    hasBackendChoices: boolean;
    actionInput: Record<string, unknown>;
    /** Applied parent choice for picker display only; never copied to this Run's Action input. */
    inheritedSelection?: TeamCredentialProviderModelSelectionV1 | null;
    setActionInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    onSelectionChange?: () => void;
}>): ExecutionRunTeamCredentialModel {
    const { sessionId, serverId, setActionInput, onSelectionChange } = params;
    const credentialResourcesEnabled = useFeatureEnabled('teams.credentialResources', {
        scopeKind: 'spawn',
        serverId,
    });
    const selected = React.useMemo(() => {
        const parsed = TeamCredentialProviderModelSelectionV1Schema.safeParse(params.actionInput.teamCredentialModel);
        return parsed.success ? parsed.data : null;
    }, [params.actionInput.teamCredentialModel]);
    const selectedAgentTargetKey = params.selectedBackendChoice
        ? buildBackendTargetKeyV2(params.selectedBackendChoice.backendTarget)
        : null;
    const catalog = useHomeTeamCredentialModelCatalog({
        serverId,
        machineId: params.machineId,
        enabled: credentialResourcesEnabled && Boolean(serverId && selectedAgentTargetKey),
        agentTargetKey: selectedAgentTargetKey,
    });
    const catalogRef = React.useRef(catalog);
    catalogRef.current = catalog;

    const available = React.useMemo(() => {
        if (!selected) return true;
        if (!catalog.current) return false;
        if (!(catalog.resourceStatusByKey.get(`${selected.teamId}:${selected.resourceId}`)?.kind === 'current')) return false;
        const resource = catalog.resources.find((candidate) => (
            candidate.id === selected.resourceId && candidate.teamId === selected.teamId
        ));
        return resource ? resourceHasAvailableTeamCredentialProviderModel(resource, selected) : false;
    }, [catalog.current, catalog.resourceStatusByKey, catalog.resources, selected]);

    // A model belongs to the Agent it was chosen for; choosing another Agent drops it.
    React.useEffect(() => {
        if (!selected || !params.hasBackendChoices) return;
        if (selectedAgentTargetKey === selected.agentTargetKey) return;
        setActionInput((previous) => {
            const next = { ...previous };
            delete next.teamCredentialModel;
            delete next.teamCredentialSessionBindingConsent;
            if (next.modelId === selected.modelId) delete next.modelId;
            return next;
        });
    }, [params.hasBackendChoices, selected, selectedAgentTargetKey, setActionInput]);

    const onSelectTeamCredentialModel = React.useCallback((selection: TeamCredentialProviderModelSelectionV1) => {
        const resourceKey = `${selection.teamId}:${selection.resourceId}`;
        // The catalog owns picker eligibility separately from launch freshness.
        // An advisory reread must not discard an already offered model choice.
        const isStillOffered = () => (catalogRef.current.resourceStatusByKey.get(resourceKey)?.kind === 'current')
            && catalogRef.current.resources.some((resource) => (
                resource.teamId === selection.teamId
                && resource.id === selection.resourceId
                && resourceHasAvailableTeamCredentialProviderModel(resource, selection)
            ));
        const admitted = admitTeamCredentialSelection({
            resource: catalog.resources.find((resource) => (
                resource.teamId === selection.teamId
                && resource.id === selection.resourceId
                && resource.resourceRevision === selection.expectedResourceRevision
            )),
            deliveryMode: selection.deliveryMode,
            selection,
            isCurrent: isStillOffered,
        });
        if (!admitted) return;
        const teamVisible = admitted.consequence.visibilityRequirement === 'team_visibility_required';
        onSelectionChange?.();
        setActionInput((previous) => {
            const { sessionConfigOptionOverrides: _previousModelOptions, ...kept } = previous;
            const next: Record<string, unknown> = {
                ...kept,
                teamCredentialModel: selection,
                modelId: selection.modelId,
                ...(teamVisible && sessionId
                    ? {
                        teamCredentialSessionBindingConsent: {
                            v: 1,
                            sessionId,
                            teamId: selection.teamId,
                            resourceId: selection.resourceId,
                            expectedResourceRevision: selection.expectedResourceRevision,
                        },
                    }
                    : {}),
            };
            if (!teamVisible || !sessionId) delete next.teamCredentialSessionBindingConsent;
            delete next.modelSelection;
            return next;
        });
    }, [catalog.resources, onSelectionChange, sessionId, setActionInput]);

    const onSelectNonTeamModel = React.useCallback((selection: unknown) => {
        if (selection !== null) return;
        onSelectionChange?.();
        setActionInput((previous) => {
            const next = { ...previous };
            delete next.teamCredentialModel;
            delete next.teamCredentialSessionBindingConsent;
            delete next.modelId;
            return next;
        });
    }, [onSelectionChange, setActionInput]);

    const displayedSelection = selected ?? params.inheritedSelection ?? null;
    const pickerProps = React.useMemo<ExecutionRunTeamCredentialModel['pickerProps']>(() => ({
        probe: catalog.probe,
        teamCredentialResources: catalog.resources,
        teamCredentialDisplayNames: catalog.displayNames,
        teamNameById: catalog.teamNameById,
        homeNameByTeamId: catalog.homeNameByTeamId,
        teamCredentialResourceStatusByKey: catalog.resourceStatusByKey,
        selectedTeamCredentialModel: displayedSelection,
        onSelectTeamCredentialModel,
    }), [catalog.probe, catalog.displayNames, catalog.resources, catalog.teamNameById, catalog.homeNameByTeamId, catalog.resourceStatusByKey, displayedSelection, onSelectTeamCredentialModel]);
    const picker = selectedAgentTargetKey && (catalog.resources.length > 0 || selected) ? (
        <SessionModelPicker
            agentTargetKey={selectedAgentTargetKey}
            nativeModels={[{ value: 'default', label: t('settingsAgents.defaultModelTitle') }]}
            providerGroups={[]}
            {...pickerProps}
            providerProjectionAuthoritative
            selected={null}
            showTitle={false}
            onSelect={onSelectNonTeamModel}
        />
    ) : null;

    return { selected, available, picker, pickerProps };
}
