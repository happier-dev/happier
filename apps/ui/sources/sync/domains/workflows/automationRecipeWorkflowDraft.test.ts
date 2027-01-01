import { describe, expect, it, vi } from 'vitest';

// The projection reaches Session authoring's native style boundary; use the
// complete canonical theme fixture rather than the historical global stub.
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

import {
    AutomationRunExecutionTargetV1Schema,
} from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import {
    SessionServerStartSpawnDraftV1Schema} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import {
    projectLegacyAutomationRecipeToEditorDraft,
} from './automationRecipeWorkflowDraft';
import { validateWorkflowEditorDraft } from './workflowAuthoring';

const AGENT_TARGET = {
    kind: 'agent' as const,
    identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
};

function spawnTarget(overrides?: Record<string, unknown>) {
    const target = AutomationRunExecutionTargetV1Schema.parse({
        kind: 'newSession',
        spawn: SessionServerStartSpawnDraftV1Schema.parse({
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path', path: '/repo' },
            agentTarget: AGENT_TARGET,
            permissionMode: 'default',
            configuration: {
                mode: { value: null, updatedAtMs: 10 },
                model: { value: null, updatedAtMs: 10 },
                permissionIntent: { value: 'default', updatedAtMs: 10 },
                options: {},
            },
            capabilitySelection: { mcp: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['review-tools'],
                forceExcludeServerIds: [],
            } },
            checkoutCreationDraft: null,
            ...overrides,
        }),
    });
    if (target.kind !== 'newSession') throw new Error('Expected a new Session target fixture');
    return target;
}

function legacyDraft(target: Parameters<typeof projectLegacyAutomationRecipeToEditorDraft>[0]['target'], machineId: string | null = 'machine-1') {
    const projection = projectLegacyAutomationRecipeToEditorDraft({
        draftId: 'draft-1',
        name: 'Nightly check',
        program: { v: 1, prompt: 'Review the release' },
        target,
        machineId,
    });
    if (!projection) throw new Error('Expected a representable Automation recipe');
    return projection;
}

describe('legacy Automation recipe → shared Workflow draft', () => {
    it('retains explicit Project files placement when opening a Session recipe in workflows', () => {
        const sessionPlacement = { kind: 'machine' as const, target: { serverId: 'server-1', machineId: 'machine-1' },
            projectFiles: { kind: 'sync' as const, mode: 'keep_synced' as const } };
        expect(legacyDraft(spawnTarget({ sessionPlacement })).project)
            .toMatchObject({ machineId: 'machine-1', directory: '/repo', sessionPlacement });
    });
    it('retains a managed directory without fabricating a project path', () => {
        const projection = legacyDraft(spawnTarget({ directory: { kind: 'managed' } }));
        expect(projection.project).toEqual({ machineId: 'machine-1', directory: { kind: 'managed' } });
        expect(validateWorkflowEditorDraft(projection.draft).normalizedDefinition?.defaults.conversation)
            .toEqual({ kind: 'fresh', directory: { kind: 'managed' } });
    });
    it('retains a devcontainer workspace through save and reopen projection', () => {
        const projection = legacyDraft(spawnTarget({ directory: { kind: 'devcontainerWorkspace' } }));
        expect(projection.project).toEqual({ machineId: 'machine-1', directory: { kind: 'devcontainerWorkspace' } });
        expect(validateWorkflowEditorDraft(projection.draft).normalizedDefinition?.defaults.conversation)
            .toEqual({ kind: 'fresh', directory: { kind: 'devcontainerWorkspace' } });
    });
    it('adapts a one-shot new-Session recipe into one valid canonical step', () => {
        const projection = legacyDraft(spawnTarget());

        expect(projection.draft.blocks).toHaveLength(1);
        const block = projection.draft.blocks[0]!;
        expect(block.kind).toBe('step');
        expect(block.kind === 'step' ? block.document.text : null).toBe('Review the release');
        expect(projection.origin.kind).toBe('legacy');
        expect(projection.project).toEqual({ machineId: 'machine-1', directory: '/repo' });

        // The adapted draft must be a definition the canonical validator
        // accepts, not an editor-only shape.
        const validation = validateWorkflowEditorDraft(projection.draft);
        expect(validation.valid).toBe(true);
    });

    it('shows the recipe settings through the same authoring selection, not a second vocabulary', () => {
        const projection = legacyDraft(spawnTarget());

        expect(projection.draft.defaults.agentTarget).toEqual(AGENT_TARGET);
        expect(projection.draft.defaults.permissionMode).toBe('default');
        expect(projection.draft.defaults.capabilitySelection).toEqual({ mcp: {
            v: 1,
            managedServersEnabled: false,
            forceIncludeServerIds: ['review-tools'],
            forceExcludeServerIds: [],
        } });
        expect(projection.draft.defaults.conversation).toEqual({ kind: 'fresh' });
    });

    it('keeps an existing-Session recipe bound to its exact Session and machine', () => {
        const projection = legacyDraft({ kind: 'existingSession', sessionId: 'session-7' });

        expect(projection.draft.defaults.conversation).toEqual({
            kind: 'existing_session',
            sessionId: 'session-7',
            machineId: 'machine-1',
        });
    });

    it('states no conversation when no assignment resolves the existing Session machine', () => {
        const projection = legacyDraft({ kind: 'existingSession', sessionId: 'session-7' }, null);

        expect(projection.draft.defaults.conversation).toBeUndefined();
        expect(projection.project).toBeNull();
    });
});
