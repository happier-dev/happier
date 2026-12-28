import {
    LastUsedProfileSchema,
    RecentMachinePathSchema,
    RememberedEngineSelectionsByScopeV1Schema as RetainedRememberedEngineSelectionsByScopeV1Schema,
} from '@happier-dev/protocol/account/authoringMemory';
import { ReviewEngineInputSchema, type ReviewEngineInput } from '@happier-dev/protocol/reviews/reviewStart';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { z } from 'zod/mini';

import {
    accountSettingsScopeKeySuffix,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';

import { getPersistenceStorage } from './persistenceStorage';
import { WorkflowProjectTargetsByDefinitionIdV1Schema } from '@happier-dev/protocol/account/authoringMemory';

const ReviewOptionsByEngineSchema = z.record(z.string(), ReviewEngineInputSchema);
const AuthoringMemoryProjectionSchema = z.strictObject({
    // A persisted projection is admitted as a whole.
    recentMachinePaths: z.array(RecentMachinePathSchema),
    lastUsedProfile: LastUsedProfileSchema,
    lastEngineSelectionsByScopeV1: RetainedRememberedEngineSelectionsByScopeV1Schema,
    workflowProjectTargetsByDefinitionId: z.optional(WorkflowProjectTargetsByDefinitionIdV1Schema),
    lastReviewCheckFix: z.optional(z.boolean()),
    lastReviewOptionsByProject: z.optional(z.record(z.string(), ReviewOptionsByEngineSchema)),
});
const StoredAuthoringMemoryProjectionSchema = createStoredReadSchema(AuthoringMemoryProjectionSchema);

type AuthoringMemoryProjection = Readonly<z.output<typeof AuthoringMemoryProjectionSchema>>;

export function forgetRecentMachinePaths(scope: AccountSettingsScope): void {
    const projection = loadAuthoringMemoryProjection(scope);
    if (projection?.recentMachinePaths.length) {
        saveAuthoringMemoryProjection(scope, { ...projection, recentMachinePaths: [] });
    }
}

function projectionKey(scope: AccountSettingsScope): string {
    return `authoring-memory:v1:${accountSettingsScopeKeySuffix(scope)}`;
}

function readProjection(raw: string | undefined): AuthoringMemoryProjection | null {
    if (typeof raw !== 'string') return null;
    try {
        const parsed = StoredAuthoringMemoryProjectionSchema.safeParse(JSON.parse(raw) as unknown);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

type SyncedAuthoringMemoryProjection = Omit<AuthoringMemoryProjection, 'lastReviewOptionsByProject' | 'lastReviewCheckFix'>;

/** A device-local read projection of the synced authoring rows. */
export function loadAuthoringMemoryProjection(scope: AccountSettingsScope): SyncedAuthoringMemoryProjection | null {
    const projection = readProjection(getPersistenceStorage().getString(projectionKey(scope)));
    if (!projection) return null;
    const { lastReviewOptionsByProject: _localReviewOptions, lastReviewCheckFix: _localCheckFix, ...synced } = projection;
    return synced;
}

export function saveAuthoringMemoryProjection(scope: AccountSettingsScope, values: SyncedAuthoringMemoryProjection): void {
    updateProjection(scope, previous => ({
        recentMachinePaths: values.recentMachinePaths,
        lastUsedProfile: values.lastUsedProfile,
        lastEngineSelectionsByScopeV1: values.lastEngineSelectionsByScopeV1,
        workflowProjectTargetsByDefinitionId: values.workflowProjectTargetsByDefinitionId,
        lastReviewOptionsByProject: previous?.lastReviewOptionsByProject,
        lastReviewCheckFix: previous?.lastReviewCheckFix,
    }));
}

export function readLastReviewCheckFix(scope: AccountSettingsScope): boolean {
    return readProjection(getPersistenceStorage().getString(projectionKey(scope)))?.lastReviewCheckFix ?? false;
}

export function rememberAcceptedReviewCheckFix(scope: AccountSettingsScope, value: boolean): void {
    try {
        updateProjection(scope, previous => ({
            recentMachinePaths: [], lastUsedProfile: null, lastEngineSelectionsByScopeV1: {},
            ...previous,
            lastReviewCheckFix: value,
        }));
    } catch {
        // Device storage can be full. The accepted choice still applies to this start.
    }
}

export function readLastReviewOptions(scope: AccountSettingsScope, projectKey: string): Readonly<Record<string, ReviewEngineInput>> | undefined {
    return readProjection(getPersistenceStorage().getString(projectionKey(scope)))?.lastReviewOptionsByProject?.[projectKey];
}

export function rememberAcceptedReviewOptions(scope: AccountSettingsScope, projectKey: string, options: Record<string, ReviewEngineInput>): void {
    updateProjection(scope, previous => ({
        recentMachinePaths: [], lastUsedProfile: null, lastEngineSelectionsByScopeV1: {},
        ...previous,
        lastReviewOptionsByProject: {
            ...previous?.lastReviewOptionsByProject,
            [projectKey]: { ...previous?.lastReviewOptionsByProject?.[projectKey], ...options },
        },
    }));
}

function updateProjection(scope: AccountSettingsScope,
    update: (previous: AuthoringMemoryProjection | null) => AuthoringMemoryProjection): void {
    const storage = getPersistenceStorage();
    const key = projectionKey(scope);
    const raw = storage.getString(key);
    const serialized = JSON.stringify(AuthoringMemoryProjectionSchema.parse(update(readProjection(raw))));
    if (raw === serialized) return;
    storage.set(key, serialized);
}
