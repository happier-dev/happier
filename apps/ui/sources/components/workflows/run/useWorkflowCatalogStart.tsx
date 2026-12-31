import * as React from 'react';
import type { ExperimentStartSeed } from '@/components/experiments/experimentStartDraft';
import type { View } from 'react-native';
import type { BuiltinWorkflowCatalogEntryV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import type { WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { selectVisibleMachineInventory } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getStorage, useActiveMachineFacts, useMachineListForServer } from '@/sync/domains/state/storage';
import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { tLoose, usePreferredLanguage } from '@/text';
import type { SupportedLanguage } from '@/text/_all';

import { localizeWorkflowBuiltinDefinition } from '../presentation/workflowBuiltinInputPresentation';
import { resolveContextualWorkflowProjectTarget } from '../screens/resolveContextualWorkflowTarget';
import { useWorkflowEditorAccountMemory } from '../screens/useWorkflowEditorAccountMemory';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { takeWorkflowReviewDirectory } from './WorkflowReviewCompositionControl';
import { useWorkflowStartReview } from './useWorkflowStartReview';

export type WorkflowCatalogEntry = WorkflowPluginSourceV1 | BuiltinWorkflowCatalogEntryV1;

/** A built-in and a plugin's Workflow, read as one. */
export function readWorkflowCatalogEntry(entry: WorkflowCatalogEntry, language?: SupportedLanguage) {
    return 'workflow' in entry ? {
        workflow: entry.workflow, version: entry.version, definition: entry.definition,
        title: entry.title, description: entry.description, pluginId: entry.pluginId,
        source: { kind: 'catalog' as const, workflow: entry.workflow, pluginVersion: entry.version },
        builtin: null, testIDPrefix: 'workflow-plugin',
    } : readBuiltinWorkflowCatalogEntry(entry, language);
}

export function readBuiltinWorkflowCatalogEntry(entry: BuiltinWorkflowCatalogEntryV1, language?: SupportedLanguage) {
    return {
        workflow: entry.id, version: entry.version, definition: localizeWorkflowBuiltinDefinition(entry.id, entry.definition, language),
        title: tLoose(entry.titleKey), description: tLoose(entry.descriptionKey), pluginId: undefined,
        source: { kind: 'catalog' as const, workflow: entry.id },
        builtin: entry, testIDPrefix: 'workflow-builtin',
    };
}

export function useWorkflowCatalogEntry(entry: WorkflowCatalogEntry) {
    const language = usePreferredLanguage('id' in entry);
    return React.useMemo(() => readWorkflowCatalogEntry(entry, language), [entry, language]);
}

/** The start of a built-in or a plugin's Workflow, on its own page and from a Start button beside its name. */
export function useWorkflowCatalogStart(params: Readonly<{
    entry: ReturnType<typeof readWorkflowCatalogEntry>;
    serverId: string | null;
    open: boolean;
    onClose: () => void;
    anchorRef?: React.RefObject<View | null>;
    /** The place this start already stands in (a Project's page); the person can still change it. */
    initialTarget?: WorkflowAuthoringTarget;
    /** Inputs this place already knows; the person can still change them. */
    initialValues?: Parameters<typeof useWorkflowStartReview>[0]['initialValues'];
    offeredVersions?: Parameters<typeof useWorkflowStartReview>[0]['offeredVersions'];
    experimentSeed?: ExperimentStartSeed;
}>) {
    const { open, entry } = params;
    const accountLifetime = useWorkflowAccountLifetime();
    // Subscribe to the full fleet only while the Run composer is open.
    const focusedMachines = useActiveMachineFacts(accountLifetime === undefined && open);
    const addressedMachines = useMachineListForServer(accountLifetime?.scope.serverId ?? '', accountLifetime !== undefined && open);
    const machines = accountLifetime === undefined ? focusedMachines : addressedMachines ?? [];
    const { recentMachinePaths, workspaceRefs } = useWorkflowEditorAccountMemory(accountLifetime, { workspaceRefs: open });
    const [focusedLifetime] = React.useState(captureActiveServerAccountScopeLifetime);
    const lifetime = accountLifetime === undefined ? focusedLifetime : accountLifetime;
    const serverId = accountLifetime?.scope.serverId ?? params.serverId;
    const resolveTarget = (candidates: Parameters<typeof resolveContextualWorkflowProjectTarget>[0]['machines']) => {
        const contextual = resolveContextualWorkflowProjectTarget({ machines: candidates, recentMachinePaths,
            scope: lifetime?.isCurrent() ? lifetime.scope : null });
        const seed = takeWorkflowReviewDirectory(entry.definition, {});
        return contextual && seed.directory !== undefined ? { ...contextual, directory: seed.directory } : contextual;
    };
    const [initialMachines] = React.useState(() => {
        const state = getStorage().getState();
        const activeServerId = getActiveServerSnapshot().serverId;
        return selectVisibleMachineInventory(
            serverId
                ? resolveServerScopedMachines({
                    serverId,
                    activeServerId,
                    get activeMachines() { return Object.values(state.machines); },
                    machineListByServerId: state.machineListByServerId,
                    machineListStatusByServerId: state.machineListStatusByServerId,
                }) ?? []
                : Object.values(state.machines),
        );
    });
    // Undefined until a person chooses; null once they have cleared it.
    const [chosenTarget, setTarget] = React.useState<WorkflowAuthoringTarget | null | undefined>(params.initialTarget);
    // Another Home's computers and recent folders can arrive after the sheet opened. They count until a person chooses.
    const target = React.useMemo(
        () => chosenTarget !== undefined ? chosenTarget : resolveTarget(machines) ?? resolveTarget(initialMachines),
        [chosenTarget, entry.definition, initialMachines, lifetime, machines, recentMachinePaths],
    );
    const review = useWorkflowStartReview({
        open, onClose: params.onClose, anchorRef: params.anchorRef,
        // Neither the catalog page nor a list can change where it runs: only the sheet can, so it always waits for Start.
        waitForStart: true,
        intentKey: `catalog:${entry.workflow}:${entry.version}`,
        initialValues: params.initialValues, experimentSeed: params.experimentSeed, offeredVersions: params.offeredVersions,
        serverId, target, onChangeTarget: setTarget, machines, workspaceRefs,
        testIDPrefix: entry.testIDPrefix,
        subject: {
            name: entry.title, workflow: entry.workflow, source: entry.source, metadata: { title: entry.title },
            inputs: entry.definition.inputs, definition: entry.definition, preview: entry.description ?? '',
            startSessionInput: entry.builtin?.startSessionInput,
        },
    });
    return { review, target, machines };
}
