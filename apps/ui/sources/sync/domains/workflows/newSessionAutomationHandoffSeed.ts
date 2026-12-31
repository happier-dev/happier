import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { AutomationRunExecutionTargetV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { ComposerSnapshotV1 } from '@happier-dev/protocol/plugins/ui/composer';
import { canHomeCreateFromPresetContentV1, isHomeManagedPreset } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClientImpl';
import { LEGACY_AUTOMATION_WORKFLOW_STEP_ID } from '@happier-dev/protocol/automations/automationLegacyWorkflowV1';
import { setWorkflowProjectSessionPlacement, workflowCloudProject, type WorkflowAuthoringTarget, type WorkflowPresetPlacement } from './workflowProjectTarget';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import {
    authoringComposerSeedFromSnapshot,
    projectPortableAuthoringDocument,
    type AuthoringComposerSeed,
} from '@/components/sessions/authoring/authoringComposerCustody';
import {
    buildSessionServerStartSpawnDraftV1FromAuthoringDraft,
    buildWorkflowSelectionFromAuthoringDraft,
    resolveSessionAuthoringDirectoryIntent,
} from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';

import { projectLegacyAutomationRecipeToEditorDraft } from './automationRecipeWorkflowDraft';
import { buildWorkflowEditorDraftFromDefinition } from './workflowAuthoring';
import { type WorkflowEditorDraft } from './workflowEditorDraft';
import { updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

/**
 * The live composer document at the moment the chip was pressed, exactly as
 * its owner exposes it: placed references, attachments with their staged
 * content, and the caret when the composer reports one.
 *
 * The screen model does not rerender per keystroke, so a render projection can
 * lag the input — the destination must not be able to save or run a different
 * prompt than the one that was visible. The capture is therefore read from the
 * composer's own document owner at the action boundary, not from the
 * last-rendered draft, and nothing is stripped from it here.
 */
export type NewSessionAutomationComposerCapture = Pick<
    ComposerSnapshotV1,
    'text' | 'references' | 'attachments' | 'selection'
>;

/**
 * New Session's Automation entry, handed to the shared Automation editor.
 *
 * The chip no longer embeds a second settings editor: it transfers the draft
 * the person actually composed — prompt, authoring selections, exact machine
 * and project folder, plus any triggers already chosen — and the shared editor
 * owns it from there. The transfer travels through the existing temporary-data
 * store, so no prompt or setting ever appears in a URL, and the source draft is
 * untouched until the destination owns the handoff.
 */

export type NewSessionAutomationHandoffSeed = Readonly<{
    name: string;
    description: string | null;
    enabled: boolean;
    /** The composed prompt and settings as the canonical one-step definition. */
    draft: WorkflowEditorDraft;
    /** Exact placement, when the composed draft already resolved one. */
    project: WorkflowAuthoringTarget | null;
    triggers: NewSessionAutomationDraft['triggers'];
    /**
     * The exact composer document for the first step's custody. It lives only
     * in this in-memory handoff, never in the saved definition; without it the
     * destination composes from the portable draft as before.
     */
    composer?: AuthoringComposerSeed;
}>;

export type NewSessionAutomationHandoffResult =
    | (NewSessionAutomationHandoffSeed & Readonly<{ kind: 'ready' }>)
    | Readonly<{ kind: 'incomplete'; reason: NewSessionAutomationPrerequisite | 'selection_unrepresentable' }>;

/**
 * Replaces the projected one-step prompt with exactly what the composer holds.
 *
 * The saved draft takes the portable projection of that document — through
 * the same projection the destination composer publishes, so adopting the
 * exact document is never mistaken for a host edit — and the exact document
 * travels beside it for that step's custody.
 */
function withCapturedDocument(
    draft: WorkflowEditorDraft,
    capture: NewSessionAutomationComposerCapture | undefined,
): Readonly<{ draft: WorkflowEditorDraft; composer?: AuthoringComposerSeed }> {
    if (capture === undefined) return { draft };
    const first = draft.blocks[0];
    if (first === undefined || first.kind !== 'step') return { draft };
    const composer = authoringComposerSeedFromSnapshot(first.id, capture);
    const document = projectPortableAuthoringDocument(composer.document);
    const replaceDocument = (block: WorkflowBlock): WorkflowBlock => {
        if (block.kind !== 'step') return block;
        // Editor drafts deliberately allow incomplete steps; strict workflow
        // validation belongs to save/run admission, not this handoff.
        return {
            ...block,
            document: {
                text: document.text,
                references: [...document.references],
                attachments: document.attachments.map((attachment) => ({
                    ...attachment,
                    value: PluginJsonValueV2Schema.parse(attachment.value),
                })),
            },
        };
    };
    return {
        draft: updateWorkflowBlock(draft, first.id, replaceDocument),
        composer,
    };
}

/** The saved preset New Session starts on, instead of one of the person's machines. */
export type NewSessionAutomationPreset = Readonly<{
    /** The preset with the repository or folder chosen for its computer. */
    placement: WorkflowPresetPlacement;
    /** The preset as saved now: undefined while it's read, null when it can't be. */
    record: Pick<OpenedManagedMachinePresetV1, 'owner' | 'contentEncryptionMode' | 'controller' | 'controllerPoolId'
        | 'launch' | 'hostedProviderSecretRef' | 'funding'> | null | undefined;
}>;

export type NewSessionAutomationPrerequisite = 'agent_required' | 'placement_required' | 'cloud_runs_required' | 'preset_loading';

/** What the draft still needs before any Workflow surface can take it, in the order the person chooses it. */
export function readNewSessionAutomationPrerequisite(
    authoring: Pick<SessionAuthoringDraft, 'agentTarget' | 'executionTarget'>,
    preset?: NewSessionAutomationPreset | null,
): NewSessionAutomationPrerequisite | null {
    if (!authoring.agentTarget) return 'agent_required';
    if (preset) {
        const { record } = preset;
        if (!record) return record === null ? 'placement_required' : 'preset_loading';
        // Nobody is there at the scheduled time, so only the Home could make this computer, and it may not yet.
        return isHomeManagedPreset(record) && !canHomeCreateFromPresetContentV1(record) ? 'cloud_runs_required' : null;
    }
    if (authoring.executionTarget?.kind !== 'machine') return 'placement_required';
    return null;
}

/** The Workflow page's own place for a preset: with the machine that creates its computers, or alone. */
function presetProject({ placement, record }: NewSessionAutomationPreset): WorkflowAuthoringTarget {
    return record?.controller
        ? setWorkflowProjectSessionPlacement({ machineId: record.controller.machineId, directory: '~' }, placement)
        : workflowCloudProject(placement);
}

export function buildNewSessionAutomationHandoffSeed(params: Readonly<{
    draftId: string;
    authoring: SessionAuthoringDraft;
    automation: NewSessionAutomationDraft;
    preset?: NewSessionAutomationPreset | null;
    /** Read from the live composer at the action boundary, when one is mounted. */
    composer?: NewSessionAutomationComposerCapture;
}>): NewSessionAutomationHandoffResult {
    const prompt = params.composer?.text ?? params.authoring.prompt;
    const name = params.automation.name.trim();
    const base = {
        name,
        description: params.automation.description.trim() || null,
        enabled: params.automation.enabled,
        triggers: params.automation.triggers,
    };

    const missing = readNewSessionAutomationPrerequisite(params.authoring, params.preset);
    if (missing) return { kind: 'incomplete', reason: missing };
    const authored = {
        draft: params.authoring,
        permissionMode: params.authoring.permissionMode ?? 'default',
        configurationUpdatedAtMs: params.authoring.permissionModeUpdatedAt ?? 0,
    };

    if (params.preset) {
        try {
            const directory = resolveSessionAuthoringDirectoryIntent({
                ...params.authoring,
                sessionPlacement: params.preset.placement,
            });
            const draft = buildWorkflowEditorDraftFromDefinition({ draftId: params.draftId, name, definition: { version: 1, inputs: [],
                defaults: {
                    ...buildWorkflowSelectionFromAuthoringDraft(authored),
                    conversation: {
                        kind: 'fresh',
                        ...(directory.kind === 'devcontainerWorkspace' ? { directory } : {}),
                    },
                },
                blocks: [{ kind: 'step', id: LEGACY_AUTOMATION_WORKFLOW_STEP_ID,
                    document: { text: prompt, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } });
            return { kind: 'ready', ...base, ...withCapturedDocument(draft, params.composer), project: presetProject(params.preset) };
        } catch {
            return { kind: 'incomplete', reason: 'selection_unrepresentable' };
        }
    }

    let target: Extract<AutomationRunExecutionTargetV1, { kind: 'newSession' }>;
    try {
        target = {
            kind: 'newSession',
            spawn: buildSessionServerStartSpawnDraftV1FromAuthoringDraft(authored),
        };
    } catch {
        return { kind: 'incomplete', reason: 'selection_unrepresentable' };
    }

    const projection = projectLegacyAutomationRecipeToEditorDraft({
        draftId: params.draftId,
        name,
        // The exact composer document supplies the first step and its custody.
        program: { v: 1, prompt },
        target,
        machineId: null,
    });
    if (projection === null) return { kind: 'incomplete', reason: 'selection_unrepresentable' };
    return {
        kind: 'ready',
        ...base,
        ...withCapturedDocument(projection.draft, params.composer),
        project: projection.project,
    };
}

const NEW_SESSION_AUTOMATION_HANDOFF_KIND = 'happier.new-session-automation-handoff.v1' as const;

/** Returns the opaque route parameter carrying the composed draft. */
export function storeNewSessionAutomationHandoffSeed(seed: NewSessionAutomationHandoffSeed, accountLifetime?: ServerAccountScopeLifetime): string {
    return storeWorkflowEditorDraftSeed(NEW_SESSION_AUTOMATION_HANDOFF_KIND, seed, accountLifetime);
}

/**
 * Render retries may read the handoff until the destination commits intake.
 * The editor then consumes it, so history cannot reseed stale composed work.
 */
export function readNewSessionAutomationHandoffSeed(dataId: string, scope?: ServerAccountScope | null): NewSessionAutomationHandoffSeed | null {
    return readWorkflowEditorDraftSeed(NEW_SESSION_AUTOMATION_HANDOFF_KIND, dataId, scope);
}
