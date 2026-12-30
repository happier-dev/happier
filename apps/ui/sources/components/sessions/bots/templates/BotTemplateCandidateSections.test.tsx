import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotTemplateDraftV1Schema, projectBotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { BotTemplateMemorySection, BotTemplateSkillsSection } from './BotTemplateCandidateSections';
import { createBotTemplateEditorBuffer, type BotTemplateSave } from './botTemplateEditorBuffer';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(standardCleanup);

describe('template candidate authoring', () => {
    it.each([0, 1, 3])('folds %i personal facts into one closed summary without rendering their contents', async count => {
        const personal = Array.from({ length: count }, (_, index) => ({ key: `personal-${index}`, text: `Sensitive detail ${index}`, personal: true }));
        const draft = BotTemplateDraftV1Schema.parse({ v: 1, state: 'draft', sourceSessionRef: { serverId: 'home', sessionId: 'bot' },
            releaseArtifactId: '32c55218-6b01-40ef-8237-e53dc6de68d3',
            content: { v: 1, identity: { name: 'Review', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Review', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Review', instructions: roleInstructionsFromTextV1(''), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { memoryRules: [...personal, { key: 'rule', text: 'Review changed files' }], skills: [] } });
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } }));
        const screen = await renderScreen(<BotTemplateMemorySection buffer={buffer} save={save} />, {
            wrapper: ({ children }) => <ListPresentationProvider value="page">{children}</ListPresentationProvider>,
        });
        expect(screen.findAllHostsByTestId('bot-template-personal-facts')).toHaveLength(count ? 1 : 0);
        const rendered = screen.getTextContent();
        for (const fact of personal) {
            expect(rendered).not.toContain(fact.text);
            expect(screen.findByTestId(`bot-template-memory:${fact.key}`)).toBeNull();
        }
        expect(screen.findByTestId('bot-template-memory:rule')).not.toBeNull();
        expect(save).not.toHaveBeenCalled();
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft).memoryRules).toEqual([]);
        if (count) {
            expect(rendered).toContain(`${count} ${count === 1 ? 'fact' : 'facts'} about you`);
            expect(rendered).toContain('Left out');
            await screen.pressByTestIdAsync('bot-template-personal-facts');
            for (const fact of personal) expect(screen.findByTestId(`bot-template-memory:${fact.key}`)?.props.value).toBe(false);
            await act(async () => { screen.findByTestId('bot-template-memory:personal-0')?.props.onValueChange(true); });
            expect(projectBotTemplateContentV1(buffer.getSnapshot().draft).memoryRules).toEqual([{ key: 'personal-0', text: 'Sensitive detail 0' }]);
            expect(draft.candidates.memoryRules[0]?.selected).toBe(false);
            expect(save).toHaveBeenCalledTimes(1);
            expect(screen.getTextContent()).not.toContain('Left out');
            await screen.pressByTestIdAsync('bot-template-personal-facts');
            for (const fact of personal) expect(screen.getTextContent()).not.toContain(fact.text);
        }
    });

    it('commits selected memory and inline general copies through the draft save boundary while excluding private facts and retaining source files', async () => {
        const sourceText = '---\nname: review\ndescription: Review work\n---\nPrivate instructions';
        const draft = BotTemplateDraftV1Schema.parse({ v: 1, state: 'draft', sourceSessionRef: { serverId: 'home', sessionId: 'bot' },
            releaseArtifactId: '32c55218-6b01-40ef-8237-e53dc6de68d3',
            content: { v: 1, identity: { name: 'Review', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Review', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Review', instructions: roleInstructionsFromTextV1(''), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { memoryRules: [{ key: 'personal', text: 'Private address', personal: true }, { key: 'rule', text: 'Review changed files' }],
                skills: [{ key: 'skill', title: 'Review', bundleSchemaId: 'skills.skill_md_v1', selection: 'private',
                    entries: [{ path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode(sourceText)) },
                        { path: 'example.bin', contentKind: 'binary', contentBase64: 'AP8B' }] }] } });
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } }));
        let memoryRenders = 0;
        const screen = await renderScreen(<><React.Profiler id="memory" onRender={() => { memoryRenders += 1; }}>
            <BotTemplateMemorySection buffer={buffer} save={save} /></React.Profiler><BotTemplateSkillsSection buffer={buffer} save={save} scope={{ serverId: 'home', accountId: 'account-a' }} /></>, {
            wrapper: ({ children }) => <ListPresentationProvider value="page">{children}</ListPresentationProvider>,
        });
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft)).toMatchObject({ memoryRules: [], startsAs: { skills: [] } });
        await act(async () => { screen.findByTestId('bot-template-memory:rule')?.props.onValueChange(true); });
        await screen.pressByTestIdAsync('bot-template-tools');
        await screen.pressByTestIdAsync('bot-template-skill:skill:general_copy');
        const memoryRendersBeforeFileEdit = memoryRenders;
        const text = '---\nname: review\ndescription: Review work\n---\nReusable instructions';
        await act(async () => { screen.changeTextByTestId('bot-template-skill-file:skill:SKILL.md', text); });
        await act(async () => { screen.findByTestId('bot-template-skill-file:skill:SKILL.md')?.props.onBlur(); });
        expect(memoryRenders - memoryRendersBeforeFileEdit).toBe(0);
        expect(save.mock.calls.at(-1)?.[0].draft.candidates.skills[0]?.generalCopy?.entries[0]?.contentBase64)
            .toBe(encodeBase64(new TextEncoder().encode(text)));
        const projected = projectBotTemplateContentV1(buffer.getSnapshot().draft);
        expect(projected.memoryRules).toEqual([{ key: 'rule', text: 'Review changed files' }]);
        expect(projected.startsAs.skills[0]?.entries[1]).toEqual(draft.candidates.skills[0]?.entries[1]);
        expect(draft.candidates.skills[0]?.entries[0]?.contentBase64).toBe(encodeBase64(new TextEncoder().encode(sourceText)));
        await screen.pressByTestIdAsync('bot-template-skill:skill:private');
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft).startsAs.skills).toEqual([]);
    });
    it('folds the skills into one Tools row that names what travels and opens each choice in place', async () => {
        const skill = (key: string, title: string, selection: 'private' | 'as_is') => ({ key, title, bundleSchemaId: 'skills.skill_md_v1', selection,
            entries: [{ path: 'SKILL.md', contentKind: 'utf8', contentBase64: encodeBase64(new TextEncoder().encode(`---\nname: ${key}\n---\n`)) }] });
        const draft = BotTemplateDraftV1Schema.parse({ v: 1, state: 'draft', sourceSessionRef: { serverId: 'home', sessionId: 'bot' },
            releaseArtifactId: '32c55218-6b01-40ef-8237-e53dc6de68d3',
            content: { v: 1, identity: { name: 'Release captain', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Release captain', createdAt: 1, updatedAt: 1 }),
                role: { name: 'Release captain', instructions: roleInstructionsFromTextV1(''), runsAs: { kind: 'session' as const },
                    workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } },
            candidates: { memoryRules: [], skills: [skill('check', 'prerelease-check', 'as_is'), skill('notes', 'release-notes', 'as_is'), skill('diary', 'diary', 'private')] } });
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const save = vi.fn<BotTemplateSave>(async () => ({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } }));
        const screen = await renderScreen(<BotTemplateSkillsSection buffer={buffer} save={save} scope={{ serverId: 'home', accountId: 'account-a' }} />, {
            wrapper: ({ children }) => <ListPresentationProvider value="page">{children}</ListPresentationProvider>,
        });
        expect(screen.findAllHostsByTestId('bot-template-tools')).toHaveLength(1);
        const closed = screen.getTextContent();
        expect(closed).toContain('prerelease-check, release-notes');
        expect(closed).toContain('2 skills');
        expect(closed).not.toContain('diary');
        expect(screen.findByTestId('bot-template-skill:check:as_is')).toBeNull();
        await screen.pressByTestIdAsync('bot-template-tools');
        expect(screen.findByTestId('bot-template-skill:diary:private')).not.toBeNull();
        await screen.pressByTestIdAsync('bot-template-skill:notes:private');
        expect(screen.getTextContent()).toContain('1 skill');
        expect(projectBotTemplateContentV1(buffer.getSnapshot().draft).startsAs.skills.map(item => item.title)).toEqual(['prerelease-check']);
    });
});
