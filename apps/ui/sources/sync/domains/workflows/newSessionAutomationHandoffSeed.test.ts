import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import { composerStructuredMentionsFromReferences } from '@/components/sessions/composer/composerScopeAdapters';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { useNewSessionComposerDocument } from '@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from './workflowAuthoring';
import { consumeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';
import { followWorkflowPlaceChoice, readWorkflowAuthoringTarget, toWorkflowTriggerProject } from './workflowProjectTarget';

import {
    buildNewSessionAutomationHandoffSeed,
    readNewSessionAutomationHandoffSeed,
    storeNewSessionAutomationHandoffSeed,
} from './newSessionAutomationHandoffSeed';
import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';

const AGENT_TARGET = {
    kind: 'agent' as const,
    identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
};

function authoringDraft(overrides?: Partial<SessionAuthoringDraft>): SessionAuthoringDraft {
    return {
        targetType: 'new_session',
        executionTarget: { kind: 'machine', target: { serverId: 'server-1', machineId: 'machine-1' } },
        directory: '/repo',
        checkoutCreationDraft: null,
        organizationPlacement: { folderId: null, tagIds: [] },
        prompt: 'Summarize the release notes',
        displayText: 'Summarize the release notes',
        agentTarget: AGENT_TARGET,
        transcriptStorage: null,
        profileId: null,
        environmentVariables: null,
        resumeSessionId: null,
        permissionMode: 'default',
        permissionModeUpdatedAt: 42,
        modelSelection: null,
        capabilitySelection: null,
        connectedServices: null,
        terminal: null,
        windowsRemoteSessionLaunchMode: null,
        windowsRemoteSessionConsole: null,
        windowsTerminalWindowName: null,
        runtimeDescriptorV1: null,
        acpSessionModeId: null,
        sessionConfigOptionOverrides: null,
        existingSessionId: null,
        sessionEncryptionMode: null,
        sessionEncryptionKeyBase64: null,
        sessionEncryptionVariant: null,
        automation: null,
        ...overrides,
    } as SessionAuthoringDraft;
}

function readySeed(input: Parameters<typeof buildNewSessionAutomationHandoffSeed>[0]) {
    const seed = buildNewSessionAutomationHandoffSeed(input);
    if (seed.kind === 'incomplete') throw new Error(seed.reason);
    return seed;
}

const automationDraft = {
    enabled: true,
    name: 'Nightly notes',
    description: 'Summarize each night',
    triggers: [{
        clientId: 'schedule-1',
        definition: {
            kind: 'schedule' as const,
            enabled: true,
            schedule: { kind: 'interval' as const, scheduleExpr: null, everyMs: 60_000, timezone: null },
        },
    }],
};

afterEach(() => {
    standardCleanup();
});

describe('New Session → Automation handoff', () => {
    it.each(['devcontainerWorkspace', 'managed'] as const)('saves, reopens and edits the %s folder choice', directoryKind => {
        const seed = readySeed({
            draftId: 'handoff-folder',
            authoring: authoringDraft({ directory: '', directoryKind }),
            automation: automationDraft,
        });
        const saved = validateWorkflowEditorDraft(seed.draft);
        expect(saved.issues).toEqual([]);
        const stored = JSON.stringify({ project: seed.project, definition: saved.normalizedDefinition });
        const { project, definition } = JSON.parse(stored);
        const reopened = buildWorkflowEditorDraftFromDefinition({
            draftId: 'reopened-workflow', name: seed.name, definition: WorkflowDefinitionV1Schema.parse(definition),
        });
        const target = readWorkflowAuthoringTarget(project, reopened.defaults.conversation);
        expect(target).toEqual({ machineId: 'machine-1', directory: { kind: directoryKind } });
        if (!target) throw new Error('Expected the saved Workflow place');
        expect(followWorkflowPlaceChoice(reopened, toWorkflowTriggerProject(target)).defaults.conversation)
            .toEqual({ kind: 'fresh', directory: { kind: directoryKind } });
        const edited = followWorkflowPlaceChoice(reopened, { machineId: 'machine-1', directory: '/chosen' });
        expect(validateWorkflowEditorDraft(edited).normalizedDefinition?.defaults?.conversation).toEqual({ kind: 'fresh' });
    });

    it('reopens the saved Workflow with the composed prompt, selections and nested Project placement', () => {
        const organizationPlacement = { folderId: 'project-b-nested', tagIds: ['tag-b'] };
        const seed = readySeed({
            draftId: 'handoff-1',
            authoring: authoringDraft({ organizationPlacement }),
            automation: automationDraft,
        });

        expect(seed.name).toBe('Nightly notes');
        expect(seed.description).toBe('Summarize each night');
        expect(seed.triggers).toEqual(automationDraft.triggers);
        expect(seed.project).toEqual({ machineId: 'machine-1', directory: '/repo' });
        const block = seed.draft.blocks[0]!;
        expect(block.kind === 'step' ? block.document.text : null).toBe('Summarize the release notes');
        // The selections travel through the same seam a saved one-shot
        // Automation uses, so nothing the person chose is silently dropped.
        expect(seed.draft.defaults.agentTarget).toEqual(AGENT_TARGET);
        expect(seed.draft.defaults.permissionMode).toBe('default');
        const saved = validateWorkflowEditorDraft(seed.draft);
        expect(saved.issues).toEqual([]);
        if (!saved.normalizedDefinition) throw new Error('Expected the saved Workflow definition');
        const reopened = buildWorkflowEditorDraftFromDefinition({
            draftId: 'saved-workflow', name: seed.name, definition: saved.normalizedDefinition,
        });
        expect(reopened.defaults.organizationPlacement).toEqual(organizationPlacement);
    });

    it('reopens a scheduled Workflow with the composed worktree and base ref', () => {
        const seed = readySeed({
            draftId: 'handoff-worktree',
            authoring: authoringDraft({
                checkoutCreationDraft: { kind: 'git_worktree', displayName: 'nightly', baseRef: 'release', branchMode: 'new' },
            }),
            automation: automationDraft,
        });

        const saved = validateWorkflowEditorDraft(seed.draft);
        expect(saved.issues).toEqual([]);
        if (!saved.normalizedDefinition) throw new Error('Expected the saved Workflow definition');
        const reopened = buildWorkflowEditorDraftFromDefinition({
            draftId: 'saved-workflow', name: seed.name, definition: saved.normalizedDefinition,
        });
        expect(seed.project).toEqual({ machineId: 'machine-1', directory: '/repo' });
        expect(reopened.defaults.workspace).toEqual({
            kind: 'new_worktree', source: { kind: 'original' }, displayName: 'nightly', baseRef: 'release',
        });
    });

    it('refuses to schedule an existing branch as a new-branch worktree', () => {
        expect(buildNewSessionAutomationHandoffSeed({
            draftId: 'handoff-existing-branch',
            authoring: authoringDraft({
                checkoutCreationDraft: { kind: 'git_worktree', displayName: 'release', baseRef: 'release', branchMode: 'existing' },
            }),
            automation: automationDraft,
        })).toEqual({ kind: 'incomplete', reason: 'selection_unrepresentable' });
    });

    /**
     * The chip hands over the live composer exactly as it stands. The saved
     * definition may only hold the portable projection, but the destination's
     * composer custody receives the exact document: the mention stays bound to
     * the second of two equal tokens, staged bytes stay (so Save can refuse
     * them rather than drop them) and the caret stays where it was.
     */
    it('hands the exact live composer to the destination and keeps the saved draft portable', () => {
        const text = 'Compare @issue with @issue';
        const secondTokenStart = 'Compare @issue with '.length;
        const stagedContent = {
            kind: 'stagedMedia' as const,
            handle: {
                v: 1 as const,
                id: 'stage-42',
                executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
                owner: { pluginId: 'acme.issues', localId: 'issue' },
                mediaKind: 'image' as const,
                mimeType: 'image/png',
                name: 'issue-42.png',
                sizeBytes: 12,
                sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
        };
        const portableAttachment = {
            v: 1 as const,
            instanceId: 'attachment-staged',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: 'issue-42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        };
        const snapshot = {
            // The render projection still says "Summarize the release notes";
            // this is what the person can actually see.
            text,
            references: [{
                kind: 'partner.reference',
                ref: 'partner:issue-42',
                token: '@issue',
                label: 'Issue #42',
                start: secondTokenStart,
                end: secondTokenStart + '@issue'.length,
            }],
            attachments: [{
                ...portableAttachment,
                content: stagedContent,
                availability: { status: 'ready' },
            }],
            selection: { start: 4, end: 9 },
        };

        const seed = readySeed({
            draftId: 'handoff-live',
            authoring: authoringDraft(),
            automation: automationDraft,
            composer: snapshot as never,
        });

        const block = seed.draft.blocks[0]!;
        if (block.kind !== 'step') throw new Error('unreachable');
        // The saved definition stays portable: no offsets, no device bytes.
        expect(block.document).toEqual({
            text,
            references: [{
                kind: 'partner.reference',
                ref: 'partner:issue-42',
                token: '@issue',
                label: 'Issue #42',
            }],
            attachments: [portableAttachment],
        });
        // The exact document travels privately, for that same block.
        expect(seed.composer?.blockId).toBe(block.id);
        expect(seed.composer?.selection).toEqual({ start: 4, end: 9 });
        expect(seed.composer?.document.text).toBe(text);
        expect(seed.composer?.document.structuredInputMentions).toEqual([expect.objectContaining({
            ref: 'partner:issue-42',
            start: secondTokenStart,
            end: secondTokenStart + '@issue'.length,
        })]);
        expect(seed.composer?.document.composerAttachments).toEqual([
            { ...portableAttachment, content: stagedContent },
        ]);
    });

    it('hands an empty live composer to the editor as an incomplete draft', () => {
        const seed = readySeed({
            draftId: 'handoff-empty',
            authoring: authoringDraft({ prompt: 'stale rendered prompt', displayText: 'stale rendered prompt' }),
            automation: automationDraft,
            composer: {
                text: '',
                references: [],
                attachments: [],
                selection: { start: 0, end: 0 },
            },
        });

        const block = seed.draft.blocks[0]!;
        expect(block.kind).toBe('step');
        if (block.kind !== 'step') throw new Error('unreachable');
        expect(block.document).toEqual({ text: '', references: [], attachments: [] });
        expect(seed.composer?.document.text).toBe('');
    });

    /**
     * The whole corridor, from the live New Session input to the destination
     * block: the caret the input reports through its persistence seam is in
     * the snapshot the chip reads, and the destination's custody adopts it
     * once beside the exact second-occurrence mention.
     */
    it('carries the live New Session caret and exact duplicate mention into destination custody', async () => {
        const text = 'Compare @issue with @issue';
        const secondTokenStart = 'Compare @issue with '.length;
        const hook = await renderHook(() => useNewSessionComposerDocument({
            promptStore: createNewSessionPromptStore(text),
            persistedAttachments: [],
            composerAttachmentEntriesById: {},
            scopeKey: 'server-a/account-a',
            canSubmitRef: { current: true },
            isSubmitting: false,
        }));
        await act(async () => {
            hook.getCurrent().onStructuredInputMentionsChange(composerStructuredMentionsFromReferences({
                references: [{
                    kind: 'partner.reference',
                    ref: 'partner:issue-42',
                    token: '@issue',
                    label: 'Issue #42',
                    start: secondTokenStart,
                    end: secondTokenStart + '@issue'.length,
                }],
                existing: [],
            }));
            hook.getCurrent().inputPersistence.onSelectionChangePersist({ start: 8, end: 14 }, text.length);
        });

        const snapshot = hook.getCurrent().readCurrentDocumentSnapshot();
        expect(snapshot?.selection).toEqual({ start: 8, end: 14 });

        const seed = readySeed({
            draftId: 'handoff-corridor',
            authoring: authoringDraft({ prompt: 'stale render', displayText: 'stale render' }),
            automation: automationDraft,
            ...(snapshot === null ? {} : { composer: snapshot }),
        });
        const block = seed.draft.blocks[0]!;
        const custody = createWorkflowAuthoringComposerCustody('handoff-corridor', seed.composer ? [seed.composer] : []);
        const entry = custody.entryFor(block.id);
        const owner = entry.resolveDocumentOwner({
            capabilities: { text: true, references: true, attachments: true, submit: true },
            createInitialDocument: () => ({ text: 'rebuilt', structuredInputMentions: [], composerAttachments: [] }),
        });

        expect(entry.readSelection()).toEqual({ start: 8, end: 14 });
        expect(owner.read().document.text).toBe(text);
        expect(owner.read().document.structuredInputMentions).toEqual([expect.objectContaining({
            ref: 'partner:issue-42',
            start: secondTokenStart,
            end: secondTokenStart + '@issue'.length,
        })]);

        await hook.unmount();
    });

    it('omits a caret that no longer lies inside the live New Session text', async () => {
        const promptStore = createNewSessionPromptStore('A long draft prompt');
        const hook = await renderHook(() => useNewSessionComposerDocument({
            promptStore,
            persistedAttachments: [],
            composerAttachmentEntriesById: {},
            scopeKey: 'server-a/account-a',
            canSubmitRef: { current: true },
            isSubmitting: false,
        }));
        await act(async () => {
            hook.getCurrent().inputPersistence.onSelectionChangePersist({ start: 15, end: 19 }, 19);
            promptStore.setPrompt('Short');
        });

        expect(hook.getCurrent().readCurrentDocumentSnapshot()?.selection).toBeUndefined();

        await hook.unmount();
    });

    it('retains a handoff until committed intake, then refuses history reuse', () => {
        const profileScope = getStorage().getState().profileScope;
        const snapshot = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        getStorage().setState({ profileScope: { serverId: 'server-a', accountId: 'account-a' } });
        publishAppliedActiveServerSnapshot({ ...snapshot, serverId: 'server-a' });
        try {
            const seedId = storeNewSessionAutomationHandoffSeed(readySeed({
                draftId: 'handoff-once',
                authoring: authoringDraft(),
                automation: automationDraft,
            }));

            expect(readNewSessionAutomationHandoffSeed(seedId)?.name).toBe('Nightly notes');
            expect(readNewSessionAutomationHandoffSeed(seedId)?.name).toBe('Nightly notes');
            consumeWorkflowEditorDraftSeed(seedId);
            expect(readNewSessionAutomationHandoffSeed(seedId)).toBeNull();
        } finally {
            getStorage().setState({ profileScope });
            publishAppliedActiveServerSnapshot(snapshot, available);
        }
    });

    it('refuses an unprojectable agent without returning a savable seed', () => {
        expect(buildNewSessionAutomationHandoffSeed({
            draftId: 'handoff-incomplete',
            authoring: authoringDraft({ agentTarget: null }),
            automation: automationDraft,
        })).toEqual({ kind: 'incomplete', reason: 'agent_required' });
    });

    it('refuses unresolved placement instead of returning a prompt-only seed', () => {
        expect(buildNewSessionAutomationHandoffSeed({
            draftId: 'handoff-no-machine',
            authoring: authoringDraft({ executionTarget: null }),
            automation: automationDraft,
        })).toEqual({ kind: 'incomplete', reason: 'placement_required' });
    });

    it('saves and reopens the Dev Container project folder on a controller-backed preset', () => {
        const placement = { kind: 'preset' as const, homeId: 'home-a', presetId: 'dev-box' };
        const record = createPlainManagedMachinePresetFixture({
            id: 'dev-box', homeId: 'home-a', revision: 1, name: 'Dev Container',
            owner: { kind: 'account', accountId: 'account-a' },
            controller: { machineId: 'controller', installationId: 'installation' },
            launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' },
                schemaVersion: 1, name: 'Dev Container', choices: {} },
        }).opened;
        const seed = readySeed({
            draftId: 'devcontainer-preset',
            authoring: authoringDraft({
                executionTarget: null,
                directory: '',
                directoryKind: 'devcontainerWorkspace',
                sessionPlacement: placement,
            }),
            automation: automationDraft,
            preset: { placement, record },
        });
        expect(seed.project).toMatchObject({ machineId: 'controller', directory: '~', sessionPlacement: placement });

        const saved = validateWorkflowEditorDraft(seed.draft);
        expect(saved.issues).toEqual([]);
        const reopened = buildWorkflowEditorDraftFromDefinition({
            draftId: 'reopened-devcontainer-preset',
            name: seed.name,
            definition: WorkflowDefinitionV1Schema.parse(JSON.parse(JSON.stringify(saved.normalizedDefinition))),
        });
        expect(reopened.defaults.conversation).toEqual({
            kind: 'fresh',
            directory: { kind: 'devcontainerWorkspace' },
        });
    });

    describe('on a saved cloud preset', () => {
        const placement = { kind: 'preset' as const, homeId: 'home-a', presetId: 'box' };
        const record = createPlainManagedMachinePresetFixture({ id: 'box', homeId: 'home-a', revision: 1, name: 'Box',
            owner: { kind: 'account', accountId: 'account-a' }, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 },
            launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Box', choices: {} } }).opened;
        const seedOn = (preset: NonNullable<Parameters<typeof buildNewSessionAutomationHandoffSeed>[0]['preset']>) =>
            buildNewSessionAutomationHandoffSeed({ draftId: 'handoff-cloud', authoring: authoringDraft({ executionTarget: null }),
                automation: automationDraft, preset });

        it('keeps the repository chosen for the cloud computer and leaves an unchosen one out', () => {
            const projectFiles = { kind: 'git_clone' as const, branch: 'main',
                source: { providerId: 'github', repository: { owner: 'acme', name: 'web' } } } as never;
            expect(seedOn({ placement: { ...placement, projectFiles }, record })).toMatchObject({ kind: 'ready',
                project: { directory: '~', sessionPlacement: { ...placement, projectFiles } } });
            expect(seedOn({ placement: { ...placement, projectFiles: { kind: 'git_clone' } }, record })).toMatchObject({ kind: 'ready',
                project: { directory: '~', sessionPlacement: placement } });
        });

        it('names the machine that creates the preset’s computers when it has one', () => {
            const { hostedProviderSecretRef: _key, ...delegated } = record;
            expect(seedOn({ placement, record: { ...delegated, controller: { machineId: 'devbox', installationId: 'installation' } } }))
                .toMatchObject({ kind: 'ready', project: { machineId: 'devbox', directory: '~', sessionPlacement: placement } });
        });

        it('leaves an encrypted preset to the save, which gives the schedule its permission', () => {
            const { hostedProviderSecretRef: _key, ...encrypted } = record;
            expect(seedOn({ placement, record: { ...encrypted, contentEncryptionMode: 'e2ee' } })).toMatchObject({ kind: 'ready' });
        });

        it.each([[undefined, 'preset_loading'], [null, 'placement_required']] as const)('refuses a preset read as %s', (read, reason) => {
            expect(seedOn({ placement, record: read })).toEqual({ kind: 'incomplete', reason });
        });
    });
});
