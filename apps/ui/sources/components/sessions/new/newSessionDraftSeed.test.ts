import { describe, expect, it, vi } from 'vitest';

import type { NewSessionDraft } from '@/sync/domains/state/persistence';

import {
    applyNewSessionDraftSeedV1,
    seedNewSessionDraftV1,
} from './newSessionDraftSeed';

function existingDraft(overrides: Partial<NewSessionDraft> = {}): NewSessionDraft {
    return {
        input: 'Existing draft',
        selectedMachineId: 'machine-a',
        selectedPath: '/repo',
        entryIntent: 'automation',
        selectedProfileId: 'profile-a',
        selectedSecretId: 'secret-a',
        agentType: 'claude',
        permissionMode: 'default',
        acpSessionModeId: null,
        updatedAt: 1,
        ...overrides,
    };
}

describe('applyNewSessionDraftSeedV1', () => {
    it('aaw-ao-retains a template address when a later seed only updates the message', () => {
        const botTemplate = { source: { kind: 'artifact' as const, serverId: 'home',
            artifactId: '84a6bc9c-0418-44f6-a593-8a751bde13e0' }, version: '1.0.0' };
        const seeded = applyNewSessionDraftSeedV1({ seed: { botTemplate }, existingDraft: null, updatedAt: 1 });
        const edited = applyNewSessionDraftSeedV1({
            seed: { prompt: { text: 'Check the first change', mode: 'replace' } },
            existingDraft: seeded, updatedAt: 2,
        });
        expect(edited).toMatchObject({ botTemplate, input: 'Check the first change' });
    });
    it('seeds the accepted guest Project as an in-place launch through its controller', () => {
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'guest-ref',
            managedId: 'guest', rootPath: '/repo', controller: { machineId: 'controller', installationId: 'install' } };
        const seeded = applyNewSessionDraftSeedV1({
            seed: { placement: { kind: 'exactTarget', serverId: 'home', machineId: 'controller', directory: '/repo' },
                origin: { kind: 'project', purpose: 'session', accountId: 'account', workspace, page: 'overview' } },
            existingDraft: null, updatedAt: 1,
        });
        expect(seeded).toMatchObject({ sessionPlacement: { kind: 'in_place', workspace },
            executionTarget: { kind: 'machine', target: { serverId: 'home', machineId: 'controller' } },
            selectedPath: '/repo' });
    });

    it('seeds prompt, profile and placement onto an existing draft without dropping its other selections', () => {
        const seeded = applyNewSessionDraftSeedV1({
            seed: {
                prompt: { text: 'Repair the failing check', mode: 'replace' },
                profileId: 'profile-review',
                placement: {
                    kind: 'exactTarget',
                    serverId: 'server-b',
                    machineId: 'machine-b',
                    directory: '/work/repo',
                },
            },
            existingDraft: existingDraft(),
            updatedAt: 99,
        });

        expect(seeded).toMatchObject({
            input: 'Repair the failing check',
            selectedProfileId: 'profile-review',
            targetServerId: 'server-b',
            selectedMachineId: 'machine-b',
            selectedPath: '/work/repo',
            executionTarget: { kind: 'machine', target: { serverId: 'server-b', machineId: 'machine-b' } },
            // A seeded New Session is a Session: an Automation draft left in the
            // scope must not swallow the seed into an Automation definition.
            entryIntent: 'session',
            updatedAt: 99,
            // Untouched selections survive.
            selectedSecretId: 'secret-a',
            permissionMode: 'default',
        });
    });

    it('appends rather than replaces when the seed says so', () => {
        const seeded = applyNewSessionDraftSeedV1({
            seed: { prompt: { text: 'Second selection', mode: 'append' } },
            existingDraft: existingDraft({ input: 'First selection' }),
            updatedAt: 2,
        });

        expect(seeded.input).toBe('First selection\n\nSecond selection');
    });

    it('leaves a member the seed did not declare exactly as it was', () => {
        const seeded = applyNewSessionDraftSeedV1({
            seed: { prompt: { text: 'Only the prompt', mode: 'replace' } },
            existingDraft: existingDraft({ selectedProfileId: 'profile-a' }),
            updatedAt: 3,
        });

        // An absent optional member is "not seeded", never "seeded empty".
        expect(seeded.selectedProfileId).toBe('profile-a');
        expect(seeded.selectedMachineId).toBe('machine-a');
    });

    it('builds a fresh Session draft carrying the seed when the scope holds none', () => {
        const seeded = applyNewSessionDraftSeedV1({
            seed: {
                prompt: { text: 'Fresh', mode: 'append' },
                placement: { kind: 'currentTarget', directory: '/work/repo-b' },
            },
            existingDraft: null,
            updatedAt: 4,
        });

        expect(seeded).toMatchObject({
            input: 'Fresh',
            entryIntent: 'session',
            selectedMachineId: null,
            selectedPath: '/work/repo-b',
            selectedProfileId: null,
            updatedAt: 4,
        });
    });

    it('applies an exact target as one atomic server and machine fact', () => {
        const seeded = applyNewSessionDraftSeedV1({
            seed: {
                placement: {
                    kind: 'exactTarget',
                    serverId: 'server-b',
                    machineId: 'machine-b',
                },
            },
            existingDraft: existingDraft({
                targetServerId: 'server-a',
                selectedMachineId: 'machine-a',
                selectedPath: '/repo-a',
                executionTarget: { kind: 'machine', target: { serverId: 'server-a', machineId: 'machine-a' } },
            }),
            updatedAt: 5,
        });

        expect(seeded).toMatchObject({
            targetServerId: 'server-b',
            selectedMachineId: 'machine-b',
            executionTarget: { kind: 'machine', target: { serverId: 'server-b', machineId: 'machine-b' } },
            selectedPath: '/repo-a',
        });
    });

    it('keeps the saved project query on the seeded draft', () => {
        const projectQuery = { kind: 'saved' } as const;
        const seeded = applyNewSessionDraftSeedV1({
            seed: { projectQuery },
            existingDraft: null,
            updatedAt: 5,
        });

        expect(seeded.placementProjectQuery).toEqual(projectQuery);
    });
});

describe('seedNewSessionDraftV1', () => {
    it('creates one fresh exact draft through the incumbent repository owner', () => {
        const scope = { serverId: 'server-a', accountId: 'account-a' };
        const writeDraft = vi.fn();

        const draftId = seedNewSessionDraftV1({
            seed: { prompt: { text: 'Seeded', mode: 'replace' } },
            scope,
            writeDraft,
            createDraftId: () => 'draft-seeded',
            nowMs: () => 7,
        });

        expect(draftId).toBe('draft-seeded');
        expect(writeDraft).toHaveBeenCalledWith({
            scope,
            draftId: 'draft-seeded',
            materializationIntent: 'seeded',
            draft: expect.objectContaining({
                input: 'Seeded',
                entryIntent: 'session',
                updatedAt: 7,
            }),
        });
    });

    it('writes nothing at all for a seed that declares nothing', () => {
        const writeDraft = vi.fn();

        seedNewSessionDraftV1({
            seed: {},
            scope: { serverId: 'server-a', accountId: 'account-a' },
            writeDraft,
            nowMs: () => 7,
        });

        // Stamping `updatedAt` and flipping `entryIntent` for a seed that carries
        // nothing would silently retire a reader's in-progress Automation draft.
        expect(writeDraft).not.toHaveBeenCalled();
    });

    it('treats a seed that only attaches entries as a real change', () => {
        // "Open New Session with these entries on it" carries no prompt of its
        // own. Reading it as an empty seed refuses the whole destination and
        // leaves the reader pressing a button that does nothing.
        const writeDraft = vi.fn();

        const seeded = seedNewSessionDraftV1({
            seed: {
                attachments: [{
                    attachmentLocalId: 'entry',
                    value: { key: 'entry:42', value: { v: 1 }, presentation: { label: 'PR #42' } },
            }],
            },
            scope: { serverId: 'server-a', accountId: 'account-a' },
            writeDraft,
            nowMs: () => 7,
        });

        expect(seeded).not.toBeNull();
        expect(writeDraft).toHaveBeenCalledTimes(1);
        // The RECORD is not written here: the persisted draft carries finished
        // attachment drafts, and only a mounted composer can mint one.
        expect(writeDraft.mock.calls[0]?.[0].draft).not.toHaveProperty('composerAttachments');
    });
});

it('seeds a plain draft from an Artifact reference alone', async () => {
    const { buildComposerEntityReferenceSelection } = await import('@/sync/domains/input/composerReferenceSelection');
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const scope = { serverId: 'reference-seed-home', accountId: 'reference-seed-account' };
    const selection = buildComposerEntityReferenceSelection('artifact', 'kept-result', 'Prices.xlsx');
    const draftId = seedNewSessionDraftV1({
        seed: {}, scope,
        composerItems: [{ reference: { ...selection.payload, payload: selection.payload } }],
    });
    expect(draftId).not.toBeNull();
    expect(readNewSessionDraftFromRepository({ scope, draftId: draftId! })?.input.trimEnd()).toBe(selection.token);
});
