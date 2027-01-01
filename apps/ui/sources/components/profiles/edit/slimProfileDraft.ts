import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionSetupBodyV1Schema, type SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import {
    validateLaunchProfileV2ReservedEnvironment,
    type LaunchProfileV2,
} from '@happier-dev/protocol/profiles/v2/schema';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { AiLaunchProfileV1Schema, isLaunchProfileV2, type AiLaunchProfileSourceV1 } from '@happier-dev/protocol/profiles/read';

import { applySetupAuthoringSelection } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';

/** What an editor changed: a field it names replaces the saved one, `undefined` included; a field it leaves out is kept. */
export type SlimProfileEditableDraft = Readonly<
    Pick<LaunchProfileV2, 'name' | 'extraEnvironmentVariables'>
    & { description: string }
    & Partial<Pick<LaunchProfileV2, 'envVarRequirements' | 'codingPromptBehaviorOverrides' | 'toolCalls' | 'automations' | 'startsAs' | 'checkout'>>
    & Partial<SessionSetupBodyV1>
>;

const SETUP_FIELDS = Object.keys(SessionSetupBodyV1Schema.shape) as (keyof SessionSetupBodyV1)[];

/** The Setup inside a Preset: the part its editor shares with a Custom agent. */
export function readPresetSetup(profile: LaunchProfileV2): SessionSetupBodyV1 {
    return SessionSetupBodyV1Schema.parse(Object.fromEntries(
        SETUP_FIELDS.flatMap(field => profile[field] === undefined ? [] : [[field, profile[field]]])));
}

/** A Setup as a draft that names every field, so a choice removed from it is removed from the Preset. */
export function presetSetupDraft(setup: SessionSetupBodyV1): Partial<SessionSetupBodyV1> {
    return Object.fromEntries(SETUP_FIELDS.map(field => [field, setup[field]]));
}

/**
 * One change from the shared controls. They answer for the chosen Agent; a Preset also keeps the permission and session
 * type it holds for other Agents, which still apply when a person switches Agent in the composer.
 */
export function applyPresetSetupSelection(
    setup: SessionSetupBodyV1,
    fields: Partial<WorkflowStepExecutionSelection>,
    now: number,
): SessionSetupBodyV1 {
    const next = applySetupAuthoringSelection(setup, fields, now);
    const permissions = { ...setup.defaultPermissionModeByTargetKey };
    if (next.preferredAgentTargetKey) delete permissions[next.preferredAgentTargetKey];
    return {
        ...next,
        defaultPermissionModeByTargetKey: { ...permissions, ...next.defaultPermissionModeByTargetKey },
        defaultPersistenceModeByTargetKey: setup.defaultPersistenceModeByTargetKey,
    };
}

const ENVIRONMENT_FIELDS = ['extraEnvironmentVariables', 'envVarRequirements'] as const;
const {
    placement: _placement,
    approvalProfileId: _approvalProfileId,
    defaultPersistenceModeByTargetKey: _defaultPersistenceModeByTargetKey,
    settings: _settings,
    ...AGENT_SETUP_SHAPE
} = SessionSetupBodyV1Schema.shape;
/** Fields that only make sense together: an Agent with its model and Tools, the variables with what they require. */
const JOINED_FIELDS: readonly (readonly string[])[] = [Object.keys(AGENT_SETUP_SHAPE), ENVIRONMENT_FIELDS];

/** Only what the person changed since `opened`, so saving it on a version changed elsewhere keeps the rest of that version. */
export function rebaseSlimProfileDraft(
    opened: SlimProfileEditableDraft,
    draft: SlimProfileEditableDraft,
    current: LaunchProfileV2,
): SlimProfileEditableDraft {
    const before: Readonly<Record<string, unknown>> = opened;
    const after: Readonly<Record<string, unknown>> = draft;
    const changed = (field: string) => JSON.stringify(before[field]) !== JSON.stringify(after[field]);
    const settings = new Map(Object.entries(current.settings ?? {}));
    const previousChoices = opened.settings ?? {};
    const editedChoices = draft.settings ?? {};
    let changedSettings = false;
    if (Object.hasOwn(draft, 'settings')) {
        for (const id of new Set([...Object.keys(previousChoices), ...Object.keys(editedChoices)])) {
            const previous = Object.hasOwn(previousChoices, id) ? previousChoices[id] : undefined;
            const edited = Object.hasOwn(editedChoices, id) ? editedChoices[id] : undefined;
            if (sameStrictJsonValue(previous, edited)) continue;
            changedSettings = true;
            if (edited === undefined) settings.delete(id);
            else settings.set(id, edited);
        }
    }
    return {
        name: current.name,
        description: current.description ?? '',
        extraEnvironmentVariables: current.extraEnvironmentVariables,
        ...Object.fromEntries(Object.entries(after).filter(([field]) => field !== 'settings'
            && (JOINED_FIELDS.find(fields => fields.includes(field)) ?? [field]).some(changed))),
        ...(changedSettings ? { settings: settings.size ? Object.fromEntries(settings) : undefined } : {}),
    };
}

export type SlimProfileSaveResult =
    | Readonly<{ status: 'success'; profile: LaunchProfileV2 & AiLaunchProfileSourceV1 }>
    | Readonly<{ status: 'error'; field: 'name' | 'description' | 'extraEnvironmentVariables' | 'setup'; message: string }>;

export function buildSlimProfileSave(
    profile: LaunchProfileV2 & AiLaunchProfileSourceV1,
    draft: SlimProfileEditableDraft,
    now: () => number = Date.now,
    reservedEnvironmentVariableNames: ReadonlySet<string> = new Set(),
): SlimProfileSaveResult {
    // The canonical opened-profile schema retains admitted StoredV2 body and
    // source evidence without allowing unknown carriers into the edit result.
    // Creating a new logical row still uses its strict persistence owner.
    const parsed = AiLaunchProfileV1Schema.safeParse({
        ...profile,
        ...draft,
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        updatedAt: now(),
    });
    if (parsed.success) {
        if (!isLaunchProfileV2(parsed.data)) return { status: 'error', field: 'name', message: 'Invalid V2 profile' };
        try {
            validateLaunchProfileV2ReservedEnvironment(parsed.data, reservedEnvironmentVariableNames);
            return { status: 'success', profile: parsed.data };
        } catch (error) {
            return {
                status: 'error',
                field: 'extraEnvironmentVariables',
                message: error instanceof Error ? error.message : 'Reserved environment variable',
            };
        }
    }
    // The opened-profile schema is a union of the historical and V2 shapes. A V2 draft
    // fails the historical branch at the object root, so the actionable issue is the
    // nested one that points at a field.
    const [first] = parsed.error.issues;
    const issue = first?.code === 'invalid_union'
        ? first.errors.flat().find((nested) => nested.path.length > 0) ?? first
        : first;
    const root = issue?.path[0];
    const field = root === 'envVarRequirements' ? 'extraEnvironmentVariables'
        : root === 'name' || root === 'description' || root === 'extraEnvironmentVariables' ? root : 'setup';
    return { status: 'error', field, message: issue?.message ?? 'Invalid profile' };
}
