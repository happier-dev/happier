import {
    LastUsedProfileSchema,
    RecentMachinePathsSchema,
    RememberedEngineSelectionsByScopeV1Schema as RetainedRememberedEngineSelectionsByScopeV1Schema,
    type RememberedEngineSelectionsByScopeV1 as RetainedRememberedEngineSelectionsByScopeV1,
} from '@happier-dev/protocol/account/authoringMemory';
import {
    RememberedEngineSelectionsByScopeV1Schema,
    type RememberedEngineSelectionsByScopeV1,
} from '@/sync/domains/session/authoring/rememberedEngineSelections';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import type { StoreGet, StoreSet } from './_shared';
import { WorkflowProjectTargetsByDefinitionIdV1Schema, type WorkflowProjectTargetsByDefinitionIdV1 } from '@happier-dev/protocol/account/authoringMemory';

export type AuthoringMemoryValues = Readonly<{
    recentMachinePaths: Array<{ machineId: string; path: string }>;
    lastUsedProfile: string | null;
    lastEngineSelectionsByScopeV1: RetainedRememberedEngineSelectionsByScopeV1;
    workflowProjectTargetsByDefinitionId?: WorkflowProjectTargetsByDefinitionIdV1;
}>;
export type AuthoringMemory = AuthoringMemoryValues & Readonly<{
    currentRememberedEngineSelectionsByScopeV1: RememberedEngineSelectionsByScopeV1;
    workflowProjectTargetsByDefinitionId: WorkflowProjectTargetsByDefinitionIdV1;
}>;
export type AuthoringMemoryDomain = {
    authoringMemory: AuthoringMemory;
    applyAuthoringMemory: (delta: Partial<AuthoringMemoryValues>) => void;
    resetAuthoringMemory: () => void;
};

export function projectAuthoringMemory(values: AuthoringMemoryValues): AuthoringMemory {
    return {
        ...values,
        workflowProjectTargetsByDefinitionId: values.workflowProjectTargetsByDefinitionId ?? {},
        currentRememberedEngineSelectionsByScopeV1: RememberedEngineSelectionsByScopeV1Schema.parse(values.lastEngineSelectionsByScopeV1),
    };
}

export const authoringMemoryDefaults: AuthoringMemory = projectAuthoringMemory({
    recentMachinePaths: [], lastUsedProfile: null, lastEngineSelectionsByScopeV1: {},
});

/** Materializes the reserved rows only; the sync owner controls Account/Home lifetime and CAS. */
export function createAuthoringMemoryDomain<S extends AuthoringMemoryDomain>(deps: { set: StoreSet<S>; get: StoreGet<S> }): AuthoringMemoryDomain {
    return {
        authoringMemory: authoringMemoryDefaults,
        applyAuthoringMemory: (delta) => deps.set((state) => {
            const previous = state.authoringMemory;
            const recentMachinePaths = delta.recentMachinePaths === undefined
                ? previous.recentMachinePaths : RecentMachinePathsSchema.parse(delta.recentMachinePaths);
            const lastUsedProfile = delta.lastUsedProfile === undefined
                ? previous.lastUsedProfile : LastUsedProfileSchema.parse(delta.lastUsedProfile);
            const lastEngineSelectionsByScopeV1 = delta.lastEngineSelectionsByScopeV1 === undefined
                ? previous.lastEngineSelectionsByScopeV1 : RetainedRememberedEngineSelectionsByScopeV1Schema.parse(delta.lastEngineSelectionsByScopeV1);
            const pathsUnchanged = areAccountSettingsJsonValuesEqual(previous.recentMachinePaths, recentMachinePaths);
            const selectionsUnchanged = areAccountSettingsJsonValuesEqual(previous.lastEngineSelectionsByScopeV1, lastEngineSelectionsByScopeV1);
            const workflowProjects = delta.workflowProjectTargetsByDefinitionId === undefined ? previous.workflowProjectTargetsByDefinitionId
                : WorkflowProjectTargetsByDefinitionIdV1Schema.parse(delta.workflowProjectTargetsByDefinitionId);
            const projectsUnchanged = areAccountSettingsJsonValuesEqual(previous.workflowProjectTargetsByDefinitionId, workflowProjects);
            const reconciledProjects = projectsUnchanged ? previous.workflowProjectTargetsByDefinitionId
                : Object.fromEntries(Object.entries(workflowProjects).map(([id, target]) => [id,
                    areAccountSettingsJsonValuesEqual(previous.workflowProjectTargetsByDefinitionId[id], target)
                        ? previous.workflowProjectTargetsByDefinitionId[id]! : target] as const));
            if (pathsUnchanged && selectionsUnchanged && projectsUnchanged && previous.lastUsedProfile === lastUsedProfile) return state;
            const currentSelections = selectionsUnchanged
                ? previous.currentRememberedEngineSelectionsByScopeV1
                : RememberedEngineSelectionsByScopeV1Schema.parse(lastEngineSelectionsByScopeV1);
            const nextRecentMachinePaths = pathsUnchanged
                ? previous.recentMachinePaths
                : recentMachinePaths.map(path =>
                    previous.recentMachinePaths.find(known => known.machineId === path.machineId && known.path === path.path) ?? path);
            const nextLastEngineSelections = selectionsUnchanged
                ? previous.lastEngineSelectionsByScopeV1
                : Object.fromEntries(Object.entries(lastEngineSelectionsByScopeV1).map(([scope, value]) => [scope,
                    areAccountSettingsJsonValuesEqual(previous.lastEngineSelectionsByScopeV1[scope], value)
                        ? previous.lastEngineSelectionsByScopeV1[scope]! : value]));
            const nextCurrentRememberedEngineSelections = areAccountSettingsJsonValuesEqual(previous.currentRememberedEngineSelectionsByScopeV1, currentSelections)
                ? previous.currentRememberedEngineSelectionsByScopeV1
                : Object.fromEntries(Object.entries(currentSelections).map(([scope, value]) => [scope,
                    areAccountSettingsJsonValuesEqual(previous.currentRememberedEngineSelectionsByScopeV1[scope], value)
                        ? previous.currentRememberedEngineSelectionsByScopeV1[scope]! : value]));
            const changedKeys: Array<keyof AuthoringMemory> = [];
            if (!Object.is(previous.recentMachinePaths, nextRecentMachinePaths)) changedKeys.push('recentMachinePaths');
            if (!Object.is(previous.lastUsedProfile, lastUsedProfile)) changedKeys.push('lastUsedProfile');
            if (!Object.is(previous.workflowProjectTargetsByDefinitionId, reconciledProjects)) {
                changedKeys.push('workflowProjectTargetsByDefinitionId');
            }
            if (!Object.is(previous.lastEngineSelectionsByScopeV1, nextLastEngineSelections)) {
                changedKeys.push('lastEngineSelectionsByScopeV1');
            }
            if (!Object.is(previous.currentRememberedEngineSelectionsByScopeV1, nextCurrentRememberedEngineSelections)) {
                changedKeys.push('currentRememberedEngineSelectionsByScopeV1');
            }
            const nextAuthoringMemory: AuthoringMemory = {
                recentMachinePaths: nextRecentMachinePaths,
                lastUsedProfile,
                workflowProjectTargetsByDefinitionId: reconciledProjects,
                lastEngineSelectionsByScopeV1: nextLastEngineSelections,
                currentRememberedEngineSelectionsByScopeV1: nextCurrentRememberedEngineSelections,
            };
            return {
                ...state,
                authoringMemory: markChangedStorageKeys(nextAuthoringMemory, previous, changedKeys),
            };
        }),
        resetAuthoringMemory: () => deps.set((state) => {
            const previous = state.authoringMemory;
            if (areAccountSettingsJsonValuesEqual(previous, authoringMemoryDefaults)) return state;
            const changedKeys: Array<keyof AuthoringMemory> = [];
            if (!Object.is(previous.recentMachinePaths, authoringMemoryDefaults.recentMachinePaths)) {
                changedKeys.push('recentMachinePaths');
            }
            if (!Object.is(previous.lastUsedProfile, authoringMemoryDefaults.lastUsedProfile)) {
                changedKeys.push('lastUsedProfile');
            }
            if (!Object.is(previous.workflowProjectTargetsByDefinitionId, authoringMemoryDefaults.workflowProjectTargetsByDefinitionId)) {
                changedKeys.push('workflowProjectTargetsByDefinitionId');
            }
            if (!Object.is(previous.lastEngineSelectionsByScopeV1, authoringMemoryDefaults.lastEngineSelectionsByScopeV1)) {
                changedKeys.push('lastEngineSelectionsByScopeV1');
            }
            if (!Object.is(previous.currentRememberedEngineSelectionsByScopeV1, authoringMemoryDefaults.currentRememberedEngineSelectionsByScopeV1)) {
                changedKeys.push('currentRememberedEngineSelectionsByScopeV1');
            }
            return {
                ...state,
                authoringMemory: markChangedStorageKeys(authoringMemoryDefaults, previous, changedKeys),
            };
        }),
    };
}
