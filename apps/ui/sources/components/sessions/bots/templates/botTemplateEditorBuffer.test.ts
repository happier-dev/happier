import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { describe, expect, it, vi } from 'vitest';
import { projectBotTemplateContentV1, type BotTemplateDraftV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createBotTemplateEditorBuffer, type BotTemplateSave } from './botTemplateEditorBuffer';

const draft: BotTemplateDraftV1 = {
    v: 1, state: 'draft', sourceSessionRef: { serverId: 'home', sessionId: 'source' }, releaseArtifactId: 'release',
    content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Original'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
        memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
    candidates: { memoryRules: [], skills: [] },
};

describe('template editor committed edits', () => {
    it('never replaces local edits or rolls back a newer saved revision when an external read settles', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const external = { ...draft, content: { ...draft.content, firstTask: 'New Bot task' } };
        buffer.reconcile({ draft: external, revision: { headerVersion: 2, bodyVersion: 2 } });
        const saved = buffer.getSnapshot();
        buffer.reconcile({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        expect(buffer.getSnapshot()).toBe(saved);
        buffer.edit(current => ({ ...current, content: { ...current.content, firstTask: 'Local task' } }));
        const edited = buffer.getSnapshot();
        buffer.reconcile({ draft: external, revision: { headerVersion: 3, bodyVersion: 3 } });
        expect(buffer.getSnapshot()).toBe(edited);
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: false, code: 'version_mismatch' }));
        await buffer.commit(save);
        expect(save.mock.calls[0]?.[0]).toMatchObject({ revision: { headerVersion: 2, bodyVersion: 2 },
            draft: { content: { firstTask: 'Local task' } } });
        const conflict = buffer.getSnapshot();
        buffer.reconcile({ draft: external, revision: { headerVersion: 3, bodyVersion: 3 } });
        expect(buffer.getSnapshot()).toBe(conflict);
    });
    it('combines keyed edits and uses the adopted draft as the base for the next conflict', async () => {
        const rule = { key: 'watering', text: 'Water at dusk' };
        const removed = { key: 'sowing', text: 'Sow after frost' };
        const localRule = { key: 'weeding', text: 'Weed weekly' };
        const remoteRule = { key: 'pruning', text: 'Prune in winter' };
        const base = { ...draft, content: { ...draft.content, memoryRules: [rule, removed] } };
        const buffer = createBotTemplateEditorBuffer({ draft: base, revision: { headerVersion: 1, bodyVersion: 1 } });
        buffer.edit(current => ({ ...current, content: { ...current.content, identity: { ...current.content.identity, name: 'Herb garden' },
            memoryRules: [{ ...rule, text: 'Water before sunrise' }, removed, localRule] } }));
        const conflict: BotTemplateSave = async () => ({ ok: false, code: 'version_mismatch' });
        await buffer.commit(conflict);
        const other = { ...base, content: { ...base.content, identity: { ...base.content.identity, description: 'Plant care' },
            memoryRules: [{ ...rule, text: 'Water at noon' }, remoteRule] } };
        buffer.useRevision({ draft: other, revision: { headerVersion: 2, bodyVersion: 2 } });

        const next = { ...other, content: { ...other.content, identity: { ...other.content.identity, description: 'Seasonal plant care' } } };
        await buffer.commit(conflict);
        buffer.useRevision({ draft: next, revision: { headerVersion: 3, bodyVersion: 3 } });
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: true, revision: { headerVersion: 4, bodyVersion: 4 } }));
        await buffer.commit(save);
        expect(save.mock.calls[0]?.[0]).toMatchObject({
            revision: { headerVersion: 3, bodyVersion: 3 },
            draft: { content: { identity: { name: 'Herb garden', description: 'Seasonal plant care' },
                memoryRules: [{ ...rule, text: 'Water before sunrise' }, localRule, remoteRule] } },
        });
        expect(buffer.getSnapshot().status).toBe('saved');
    });

    it('adopts a clean revision when the author undoes their edit during a conflict', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const rename = (name: string) => buffer.edit(current => ({ ...current,
            content: { ...current.content, identity: { ...current.content.identity, name } } }));
        rename('Herb garden');
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: false, code: 'version_mismatch' }));
        await buffer.commit(save);
        rename(draft.content.identity.name);
        const other = { ...draft, content: { ...draft.content, firstTask: 'Weed the garden' } };
        buffer.useRevision({ draft: other, revision: { headerVersion: 2, bodyVersion: 2 } });
        await buffer.commit(save);
        expect(save).toHaveBeenCalledTimes(1);
        expect(buffer.getSnapshot()).toMatchObject({ status: 'saved', draft: other,
            revision: { headerVersion: 2, bodyVersion: 2 } });
    });

    it('keeps unfinished need inputs in the shared buffer without saving them as template content', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } }));
        buffer.editNeedAuthoring({ open: true, kind: 'mcpServers', name: 'Review helpers', endpoint: 'review-tools', envNames: 'ACCESS_TOKEN' });
        expect(buffer.getSnapshot().needAuthoring).toMatchObject({ open: true, name: 'Review helpers', endpoint: 'review-tools', envNames: 'ACCESS_TOKEN' });
        await buffer.commit(save);
        expect(save).not.toHaveBeenCalled();
        buffer.edit(current => ({ ...current, content: { ...current.content, firstTask: 'Review changes' } }));
        await buffer.commit(save);
        expect(save.mock.calls[0]?.[0]).not.toHaveProperty('needAuthoring');
        expect(buffer.getSnapshot().needAuthoring.name).toBe('Review helpers');
        buffer.editNeedAuthoring({ open: false });
        buffer.editNeedAuthoring({ open: true });
        expect(buffer.getSnapshot().needAuthoring.endpoint).toBe('review-tools');
    });

    it('reviews memory and general skill copies without changing source bytes, preserving binary companions and stable keys', async () => {
        const entries = [{ path: 'SKILL.md', contentKind: 'utf8' as const, contentBase64: encodeBase64(new TextEncoder().encode('---\nname: gardening\ndescription: Garden advice\n---\nPrivate notes')) },
            { path: 'seed.bin', contentKind: 'binary' as const, contentBase64: 'AP8B' }];
        const source: BotTemplateDraftV1 = { ...draft, candidates: {
            memoryRules: [{ key: 'personal', text: 'My address', personal: true, selected: false },
                { key: 'rule', text: 'Water at dusk', personal: false, selected: false }],
            skills: [{ key: 'skill', title: 'Gardening', bundleSchemaId: 'skills.skill_md_v1', entries, selection: 'private' }],
        } };
        const buffer = createBotTemplateEditorBuffer({ draft: source, revision: { headerVersion: 1, bodyVersion: 1 } });
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft)).toMatchObject({ memoryRules: [], startsAs: { skills: [] } });
        buffer.selectMemory('rule', true);
        buffer.selectSkill('skill', 'general_copy');
        buffer.editSkillFile('skill', 'SKILL.md', '---\nname: gardening\ndescription: Garden advice\n---\nReusable advice');
        const portable = projectBotTemplateContentV1(buffer.getSnapshot().draft);
        expect(portable.memoryRules).toEqual([{ key: 'rule', text: 'Water at dusk' }]);
        expect(portable.startsAs.skills[0]).toMatchObject({ key: 'skill', title: 'Gardening', entries: [
            { path: 'SKILL.md', contentBase64: encodeBase64(new TextEncoder().encode('---\nname: gardening\ndescription: Garden advice\n---\nReusable advice')) }, entries[1],
        ] });
        expect(source.candidates.skills[0]?.entries).toBe(entries);
        expect(source.candidates.skills[0]?.selection).toBe('private');
        expect(buffer.getSnapshot().draft.content).toBe(source.content);
        buffer.selectSkill('skill', 'as_is');
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft).startsAs.skills[0]?.entries).toBe(entries);
        buffer.selectSkill('skill', 'private');
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft).startsAs.skills).toEqual([]);
    });

    it('retains keystrokes locally, writes once on commit and adopts the acknowledged revision without rereading', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: true as const, revision: { headerVersion: 2, bodyVersion: 2 } }));
        for (const markdown of ['N', 'Ne', 'New']) buffer.edit(current => ({ ...current,
            content: { ...current.content, startsAs: { ...current.content.startsAs, role: { ...current.content.startsAs.role,
                instructions: roleInstructionsFromTextV1(markdown) } } } }));
        expect(save).not.toHaveBeenCalled();
        expect(buffer.getSnapshot().status).toBe('unsaved');
        await buffer.commit(save);
        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0]?.[0]).toMatchObject({ draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('New') } } } },
            revision: { headerVersion: 1, bodyVersion: 1 } });
        expect(buffer.getSnapshot()).toMatchObject({ status: 'saved', revision: { headerVersion: 2, bodyVersion: 2 } });
        await buffer.commit(save);
        expect(save).toHaveBeenCalledTimes(1);
    });

    it('keeps text after failure and conflict and never silently replaces it with the other revision', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        buffer.edit(current => ({ ...current, content: { ...current.content, startsAs: { ...current.content.startsAs, role: { ...current.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Keep this') } } } }));
        await buffer.commit(async () => ({ ok: false, code: 'network_error' }));
        expect(buffer.getSnapshot()).toMatchObject({ status: 'failed', errorCode: 'network_error',
            draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Keep this') } } } } });
        await buffer.commit(async () => ({ ok: false, code: 'version_mismatch' }));
        expect(buffer.getSnapshot()).toMatchObject({ status: 'conflict', draft: { content: { startsAs: { role: { instructions: roleInstructionsFromTextV1('Keep this') } } } } });
    });

    it('shares an in-flight commit and preserves newer local typing after its earlier save settles', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        buffer.edit(current => ({ ...current, content: { ...current.content, firstTask: 'First edit' } }));
        let settle!: (value: { ok: true; revision: { headerVersion: number; bodyVersion: number } }) => void;
        const save = vi.fn(() => new Promise<{ ok: true; revision: { headerVersion: number; bodyVersion: number } }>(resolve => { settle = resolve; }));
        const pending = buffer.commit(save);
        const same = buffer.commit(save);
        buffer.edit(current => ({ ...current, content: { ...current.content, firstTask: 'Newer edit' } }));
        settle({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
        await Promise.all([pending, same]);
        expect(save).toHaveBeenCalledTimes(1);
        expect(buffer.getSnapshot()).toMatchObject({ status: 'unsaved', draft: { content: { firstTask: 'Newer edit' } },
            revision: { headerVersion: 2, bodyVersion: 2 } });
    });

    it('saves a second explicitly committed edit after the first save using its acknowledged revision', async () => {
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        let settle!: (value: { ok: true; revision: { headerVersion: number; bodyVersion: number } }) => void;
        const save = vi.fn<BotTemplateSave>().mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }))
            .mockResolvedValueOnce({ ok: true, revision: { headerVersion: 3, bodyVersion: 3 } });
        buffer.edit(current => ({ ...current, content: { ...current.content, firstTask: 'Field A' } }));
        const first = buffer.commit(save);
        buffer.edit(current => ({ ...current, content: { ...current.content, startsAs: { ...current.content.startsAs, role: { ...current.content.startsAs.role,
                instructions: roleInstructionsFromTextV1('Field B') } } } }));
        const second = buffer.commit(save);
        settle({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
        await Promise.all([first, second]);
        expect(save).toHaveBeenCalledTimes(2);
        expect(save.mock.calls[1]?.[0]).toMatchObject({ revision: { headerVersion: 2, bodyVersion: 2 },
            draft: { content: { firstTask: 'Field A', startsAs: { role: { instructions: roleInstructionsFromTextV1('Field B') } } } } });
        expect(buffer.getSnapshot()).toMatchObject({ status: 'saved', revision: { headerVersion: 3, bodyVersion: 3 } });
    });
});
