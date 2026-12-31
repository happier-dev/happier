import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BotTemplateUpdateApplyInputV1Schema, BotTemplateUpdateDiffResultV1Schema,
    type BotTemplateUpdateApplyInputV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { compareSkillUpdateFilesV1 } from '@happier-dev/protocol/prompts/library/skills/skillUpdateFilesV1';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { createCurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { registerCurrentUiContextActionPort } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { tBotTemplateUpdate } from './botTemplateUpdateCopy';
import { BotTemplateUpdateForm } from './BotTemplateUpdateReview';
import { BotTemplateConnectionsSetup, EMPTY_BOT_TEMPLATE_SETUP, getBotTemplateSetupReadiness } from './BotTemplateSetup';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

function reviewFixture() {
    return BotTemplateUpdateDiffResultV1Schema.parse({ sessionRef: { serverId: 'home', sessionId: 'garden' }, metadataRevision: 7,
        instance: { v: 1, source: { kind: 'artifact', serverId: 'home', artifactId: 'source' }, acceptedVersion: '1.0.0',
            acceptedBase: { serverId: 'home', artifactId: 'base' },
            installedRole: { id: 'my-role', revision: { headerVersion: 2, bodyVersion: 4 } },
            installedPreset: { id: 'my-preset', revision: 3 }, skillIds: {}, mcpServerIds: {}, follow: true }, offer: 'available',
        upstream: { source: { kind: 'artifact', serverId: 'home', artifactId: 'source' }, revision: { headerVersion: 1, bodyVersion: 2 },
            presentation: { ownerDisplayName: 'Ana', shared: true },
            release: { v: 1, version: '1.1.0', releasedAtMs: 1, changelog: 'Care for herbs',
                content: { v: 1, identity: { name: 'Garden', description: 'Garden advice' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Author\nNew section\n'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                    memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } } },
        acceptedSuggestions: {},
        startsAs: {
            role: { id: 'my-role', name: 'Garden Role', fields: [], revision: { headerVersion: 2, bodyVersion: 4 },
                comparison: { segments: [{ index: 0, kind: 'conflict', base: 'Base\n', mine: 'Mine\n', theirs: 'Author\n' },
                    { index: 1, kind: 'theirs', base: '', mine: '', theirs: 'New section\n' }], text: 'Mine\nNew section\n' } },
            preset: { id: 'my-preset', name: 'Garden Preset', fields: [], revision: 3 },
        },
        skills: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } });
}

describe('template update review', () => {
    it('retains the preview owner’s author and sharing facts in the update header', async () => {
        const screen = await renderScreen(<BotTemplateUpdateForm review={reviewFixture()} ready update={{ mutation: { kind: 'idle' },
            errorCode: null, reload: async () => {}, skip: async () => {}, stop: async () => {}, apply: async () => {} }} />);
        const byline = screen.findByTestId('bot-template-byline');
        expect(byline).toBeTruthy();
        expect(screen.getTextContent()).toContain('Ana');
        expect(screen.getTextContent()).toContain('botTemplates.shared');
    });
    it('says why the source can\'t be opened and offers a retry only when one can help', async () => {
        const controls = { mutation: { kind: 'idle' as const }, reload: async () => {}, skip: async () => {}, stop: async () => {}, apply: async () => {} };
        const screen = await renderScreen(<BotTemplateUpdateForm review={reviewFixture()} ready update={{ ...controls,
            errorCode: 'recipient_key_unavailable', refusal: 'plain_account' }} />);
        expect(screen.getTextContent()).toContain('botTemplates.encryptedAccountRequired');
        expect(screen.getTextContent()).not.toContain('common.retry');
        await screen.update(<BotTemplateUpdateForm review={reviewFixture()} ready update={{ ...controls, errorCode: 'network_error', refusal: null }} />);
        expect(screen.getTextContent()).toContain('common.retry');
        await screen.unmount();
    });
    // REAL-USER-PASS F8: the page named the template over the person's own Bot and dumped the whole document.
    it("leads with the recipient's own Bot and the changed lines, and says what Update will do", async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        storage.getState().applySessions([createSessionFixture({ id: 'garden', serverId: 'home',
            metadata: { path: '/garden', host: 'home', name: 'My herb keeper', bot: { kind: 'bot' } } as never })]);
        const screen = await renderScreen(<BotTemplateUpdateForm review={reviewFixture()} ready update={{ mutation: { kind: 'idle' },
            errorCode: null, reload: async () => {}, skip: async () => {}, stop: async () => {}, apply: async () => {} }} />);
        const text = screen.getTextContent();
        expect(text).toContain('My herb keeper');
        expect(text).toContain('botTemplates.updateConsequence(name=My herb keeper,version=1.1.0)');
        expect(screen.findByTestId('bot-template-update:taken')).not.toBeNull();
        // REAL-USER-PASS-2 G8 (lab r2 update-whatsnew): the line both edited reads by person, only changed words marked.
        const changedWords = (testID: string) => screen.root.findAll(node => typeof node.type === 'string' && node.props.testID === testID)
            .map(node => node.props.children).join('');
        expect(changedWords('bot-template-update:instructions:0:theirs.changed')).toBe('Author');
        expect(changedWords('bot-template-update:instructions:0:mine.changed')).toBe('Mine');
        expect(text).toContain('Ana');
        expect(text).toContain(tBotTemplateUpdate('botTemplateRecipient.you'));
        // The author's changes to lines the recipient never edited stay folded until opened, then show only those lines.
        expect(text).not.toContain('New section');
        await screen.pressByTestIdAsync('bot-template-update:taken');
        expect(changedWords('bot-template-update:taken:1:theirs.changed')).toBe('New section');
        expect(screen.findAllHostsByTestId('bot-template-update:taken:1:mine')).toHaveLength(0);
        // The resulting document stays behind its own disclosure.
        expect(screen.findByTestId('bot-template-update:preview-read')).toBeNull();
        await screen.unmount();
    });
    it('attributes removed instructions to the contributor who removed them', async () => {
        const fixture = reviewFixture();
        const role = fixture.startsAs.role!;
        const review = BotTemplateUpdateDiffResultV1Schema.parse({ ...fixture, startsAs: { ...fixture.startsAs,
            role: { ...role, comparison: { segments: [
                { index: 0, kind: 'conflict', base: 'Water the herbs.\n', mine: 'Water the mint.\n', theirs: '' },
                { index: 1, kind: 'theirs', base: 'Check the forecast.\n', mine: 'Check the forecast.\n', theirs: '' },
                { index: 2, kind: 'theirs', base: 'Write at noon.\n', mine: 'Write at noon.\n', theirs: 'Write at dusk.\n' },
            ], text: 'Water the mint.\nWrite at dusk.\n' } } } });
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} ready update={{ mutation: { kind: 'idle' },
            errorCode: null, reload: async () => {}, skip: async () => {}, stop: async () => {}, apply: async () => {} }} />);
        const conflict = 'bot-template-update:instructions:0:theirs';
        expect(screen.findAllHostsByTestId(conflict).some(row => screen.getTextContent(row).includes('Ana'))).toBe(true);
        expect(screen.findByTestId(`${conflict}.removed`)?.props.children).toBe('Water the herbs.');

        await screen.pressByTestIdAsync('bot-template-update:taken');
        const taken = 'bot-template-update:taken:1:theirs';
        expect(screen.getTextContent(screen.findByTestId(taken)!)).toContain('Ana');
        expect(screen.findByTestId(`${taken}.removed`)?.props.children).toBe('Check the forecast.');
        // A replaced line keeps its earlier wording beside the new one.
        const before = screen.findByTestId('bot-template-update:taken:2:mine')!;
        expect(screen.getTextContent(before)).toContain('Write at noon');
        expect(screen.getTextContent(screen.findByTestId('bot-template-update:taken:2:theirs')!)).toContain('Write at dusk');
        await screen.unmount();
    });
    it('shows the changed first task and reviews the installed Preset separately', async () => {
        const fixture = reviewFixture();
        const review = BotTemplateUpdateDiffResultV1Schema.parse({ ...fixture,
            acceptedSuggestions: { firstTask: 'Sort the harvest' },
            upstream: { ...fixture.upstream, release: { ...fixture.upstream.release,
                content: { ...fixture.upstream.release.content, firstTask: 'Plan the planting' } } },
            startsAs: { ...fixture.startsAs, preset: { ...fixture.startsAs.preset,
                fields: [{ field: 'toolCalls', choice: 'offered' }] } } });
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} ready update={{ mutation: { kind: 'idle' },
            errorCode: null, reload: async () => {}, skip: async () => {}, stop: async () => {},
            apply: async input => { submitted = BotTemplateUpdateApplyInputV1Schema.parse(input); } }} />);
        expect(screen.getTextContent()).toContain('Sort the harvest');
        expect(screen.getTextContent()).toContain('Plan the planting');
        expect(screen.getTextContent()).toContain('Garden Preset');
        await screen.pressByTestIdAsync('bot-template-update:preset:mine');
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.startsAs?.role?.expectedRevision).toEqual({ headerVersion: 2, bodyVersion: 4 });
        expect(submitted?.startsAs?.preset).toBeUndefined();
        expect(submitted).not.toHaveProperty('firstTask');
        await screen.unmount();
    });
    it('says which tool the new version no longer needs', async () => {
        const fixture = reviewFixture();
        const update = { mutation: { kind: 'idle' as const }, errorCode: null, reload: async () => {},
            skip: async () => {}, stop: async () => {}, apply: async () => {} };
        const same = await renderScreen(<BotTemplateUpdateForm review={fixture} ready update={update} />);
        expect(same.getTextContent()).not.toContain('botTemplateRecipient.needs');
        await same.unmount();
        const screen = await renderScreen(<BotTemplateUpdateForm ready update={update}
            review={BotTemplateUpdateDiffResultV1Schema.parse({ ...fixture, acceptedSuggestions: { needs: ['Harvest search'] } })} />);
        expect(screen.getTextContent()).toContain('botTemplateRecipient.needs');
        expect(screen.getTextContent()).toContain('Harvest search');
        expect(screen.getTextContent()).toContain('common.none');
        await screen.unmount();
    });
    it('keeps unchanged first tasks quiet and shows removal explicitly', async () => {
        const update = { mutation: { kind: 'idle' as const }, errorCode: null, reload: async () => {},
            skip: async () => {}, stop: async () => {}, apply: async () => {} };
        const fixture = reviewFixture();
        const acceptedSuggestions = { firstTask: 'Sort the harvest' };
        const unchangedReview = BotTemplateUpdateDiffResultV1Schema.parse({ ...fixture, acceptedSuggestions,
            upstream: { ...fixture.upstream, release: { ...fixture.upstream.release,
                content: { ...fixture.upstream.release.content, ...acceptedSuggestions } } } });
        const unchanged = await renderScreen(<BotTemplateUpdateForm review={unchangedReview} ready update={update} />);
        expect(unchanged.getTextContent()).not.toContain('botTemplates.firstTask');
        await unchanged.unmount();
        // A Preset only its owner changed (a second copy gets its own name) has nothing to take.
        const renamed = await renderScreen(<BotTemplateUpdateForm review={{ ...unchangedReview, startsAs: { ...unchangedReview.startsAs,
            preset: { ...unchangedReview.startsAs.preset, name: 'Garden (2)', fields: [{ field: 'name', choice: 'mine' }] } } }} ready update={update} />);
        expect(renamed.findByTestId('bot-template-update:preset:theirs')).toBeNull();
        expect(renamed.getTextContent()).not.toContain('Garden (2)');
        await renamed.unmount();
        // Both changed it: the owner's stays, and the review still says so.
        const both = await renderScreen(<BotTemplateUpdateForm review={{ ...unchangedReview, startsAs: { ...unchangedReview.startsAs,
            preset: { ...unchangedReview.startsAs.preset, fields: [{ field: 'model', choice: 'conflict' }] } } }} ready update={update} />);
        expect(both.getTextContent()).toContain('Garden Preset');
        expect(both.findByTestId('bot-template-update:preset:theirs')).toBeNull();
        await both.unmount();
        const removed = await renderScreen(<BotTemplateUpdateForm
            review={{ ...fixture, acceptedSuggestions }} ready update={update} />);
        expect(removed.getTextContent()).toContain('Sort the harvest');
        expect(removed.getTextContent()).toContain('common.none');
        await removed.unmount();
    });
    it('shows the installed side for whole-file removals and binary replacements', async () => {
        const original = { path: 'notes.txt', contentKind: 'utf8' as const, contentBase64: 'b3JpZ2luYWw=' };
        const edited = { path: 'local.txt', contentKind: 'utf8' as const, contentBase64: 'bG9jYWw=' };
        const binary = { path: 'image.bin', contentKind: 'binary' as const, contentBase64: 'AAE=' };
        const files = compareSkillUpdateFilesV1([original, edited, binary], [{ ...binary, contentBase64: 'AAI=' }],
            [original, { ...edited, contentBase64: original.contentBase64 }, binary]);
        const review = BotTemplateUpdateDiffResultV1Schema.parse({ ...reviewFixture(), skills: [{
            key: 'herbs', title: 'Herbs', status: 'existing', canTake: true, skillId: 'herbs-copy', revision: 'r1', files,
        }] });
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} ready update={{ mutation: { kind: 'idle' },
            errorCode: null, reload: async () => {}, skip: async () => {}, stop: async () => {},
            apply: async input => { submitted = input; } }} />);
        const selected = (path: string, side: 'mine' | 'theirs') =>
            screen.findByTestId(`bot-template-update:file:herbs:${path}:${side}`)?.props.accessibilityState?.checked;
        const removal = () => screen.findAllByType(DiffViewer).find(node => node.props.filePath === 'notes.txt')?.props.prose.kept;
        expect(selected('notes.txt', 'theirs')).toBe(true);
        expect(removal()).toBe('new');
        expect(selected('local.txt', 'mine')).toBe(true);
        expect(selected('image.bin', 'theirs')).toBe(true);
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.skills?.herbs.choices).toBeUndefined();

        await screen.pressByTestIdAsync('bot-template-update:file:herbs:notes.txt:mine');
        await screen.pressByTestIdAsync('bot-template-update:file:herbs:image.bin:mine');
        expect(removal()).toBe('old');
        expect(selected('image.bin', 'mine')).toBe(true);
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.skills?.herbs.choices).toEqual({ 'notes.txt': 'mine', 'image.bin': 'mine' });
        await screen.unmount();
    });

    it.each([false, true])('uses the owner’s Add availability for a deleted skill (canTake=%s)', async canTake => {
        const review = BotTemplateUpdateDiffResultV1Schema.parse({ ...reviewFixture(), skills: [{ key: 'herbs', title: 'Herbs',
            status: 'deleted', canTake, files: compareSkillUpdateFilesV1([], canTake
                ? [{ path: 'image.bin', contentKind: 'binary', contentBase64: 'AAI=' }]
                : [], [{ path: 'image.bin', contentKind: 'binary', contentBase64: 'AAE=' }]) }] });
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} ready update={{ mutation: { kind: 'idle' },
            errorCode: null, reload: async () => {}, skip: async () => {}, stop: async () => {},
            apply: async input => { submitted = input; } }} />);
        expect(screen.findByTestId('bot-template-update:skill:herbs:take')?.props.disabled).toBe(!canTake);
        expect(screen.findByTestId('bot-template-update:file:herbs:image.bin:mine')).toBeNull();
        expect(screen.findByTestId('bot-template-update:file:herbs:image.bin:theirs')).toBeNull();
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.skills?.herbs.choice).toBe('skip');
        if (canTake) {
            await screen.pressByTestIdAsync('bot-template-update:skill:herbs:take');
            await screen.pressByTestIdAsync('bot-template-update:apply');
            expect(submitted?.skills?.herbs.choice).toBe('take');
        }
        await screen.unmount();
    });
    it('shares the visible edited preview and reviewed submission with mounted Agent read and patch commands', async () => {
        const home = await serveActionHomes({ homes: [{ key: 'review', serverUrl: 'https://template-review.test', accountId: 'reviewer' }],
            route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
        let unregister: (() => void) | undefined;
        let reader: CurrentUiContextReader | null = null;
        const server = home.homes.review!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const authority = captureActiveServerAccountScopeLifetime();
        if (!authority) throw new Error('Expected the mounted review Account lifetime');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        function Publication() {
            reader = useOptionalCurrentUiContextReader();
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            React.useEffect(() => {
                if (!reader) return;
                const current = reader;
                unregister = registerCurrentUiContextActionPort(surface => createCurrentUiContextVoiceToolPort({ reader: current,
                    invocationSurface: surface, readProjection: () => null, readNavigationBinding: () => null }));
                return unregister;
            }, [reader]);
            return null;
        }
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        const update = { mutation: { kind: 'idle' as const }, errorCode: null, reload: async () => {},
            apply: async (input: BotTemplateUpdateApplyInputV1) => { submitted = BotTemplateUpdateApplyInputV1Schema.parse(input); },
            skip: async () => {}, stop: async () => {} };
        const review = BotTemplateUpdateDiffResultV1Schema.parse({ ...reviewFixture(), skills: [{ key: 'herbs', title: 'Herbs',
            status: 'existing', canTake: true, skillId: 'herbs-copy', revision: 'reviewed-skill-revision', files: [] }] });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CurrentUiContextCommandsProvider authority={authority}>
                        <Publication /><BotTemplateUpdateForm review={review} update={update} ready isCurrent={authority.isCurrent} />
                    </CurrentUiContextCommandsProvider>
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        try {
            const inventory = reader!.readCurrentUiContext()!.commands;
            const read = inventory.find(command => command.title === 'common.details')!;
            const patch = inventory.find(command => command.title === 'common.edit')!;
            expect(read).toBeDefined();
            expect(patch).toBeDefined();
            const executor = (await import('@/sync/ops/actions/defaultActionExecutor')).createDefaultActionExecutor();
            await screen.pressByTestIdAsync('bot-template-update:preview-disclosure');
            await screen.pressByTestIdAsync('bot-template-update:preview-edit');
            await act(async () => { expect(await executor.execute('ui.current_context.command.invoke', { commandId: patch.id,
                input: { instructions: { '0': 'both' }, editedInstructions: 'Agent reviewed prose\n' } }, { surface: 'agent' })).toMatchObject({ ok: true }); });
            expect(screen.findByTestId('bot-template-update:preview')?.props.value).toBe('Agent reviewed prose\n');
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: read.id }, { surface: 'agent' }))
                .toMatchObject({ ok: true, result: { value: { instructions: { '0': 'both' }, editedInstructions: 'Agent reviewed prose\n',
                    skills: { herbs: { choice: 'take', expectedRevision: 'reviewed-skill-revision' } } } } });
            await act(async () => { screen.changeTextByTestId('bot-template-update:preview', 'UI reviewed prose\n'); });
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: read.id }, { surface: 'agent' }))
                .toMatchObject({ ok: true, result: { value: { editedInstructions: 'UI reviewed prose\n' } } });
            await screen.pressByTestIdAsync('bot-template-update:apply');
            expect(submitted).toMatchObject({
                startsAs: { role: { choices: { '0': 'both' }, markdown: 'UI reviewed prose\n', expectedRevision: { headerVersion: 2, bodyVersion: 4 } } } });
        } finally {
            await screen.unmount(); unregister?.(); retireActiveServerAccountScopeLifetime(); await home.dispose();
        }
    });
    it('waits for new required setup and submits the recipient selections with the reviewed update', async () => {
        const review = reviewFixture();
        const value = { software: [], accounts: [{ key: 'calendar', selection: { action: 'skip' as const } }], mcpServers: [] };
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        const update = { mutation: { kind: 'idle' as const }, errorCode: null, reload: async () => {},
            apply: async (input: BotTemplateUpdateApplyInputV1) => { submitted = BotTemplateUpdateApplyInputV1Schema.parse(input); },
            skip: async () => {}, stop: async () => {} };
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} update={update} ready setup={{ value, ready: false, content: null }} />);
        expect(screen.findByTestId('bot-template-update:apply')?.props.disabled).toBe(true);
        await screen.update(<BotTemplateUpdateForm review={review} update={update} ready setup={{ value, ready: true, content: null }} />);
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.setup).toEqual(value);
        await screen.unmount();
    });

    it('can apply an update after walking back a partial optional MCP binding', async () => {
        const review = BotTemplateUpdateDiffResultV1Schema.parse({ ...reviewFixture(), needs: {
            software: [], connectedAccounts: [], mcpServers: [{ key: 'search', name: 'Search', requirement: 'optional',
                purpose: 'Find plants', skipConsequence: 'No search',
                definition: { name: 'search', transport: 'stdio', stdio: { command: { kind: 'literal', value: 'search-mcp' }, args: [] },
                    env: { INDEX: { kind: 'input', key: 'index' }, REGION: { kind: 'input', key: 'region' } },
                    inputs: [
                        { key: 'index', label: 'Index', purpose: 'Choose index', secret: false, required: true },
                        { key: 'region', label: 'Region', purpose: 'Choose region', secret: false, required: true },
                    ] },
            }],
        } });
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        function Review() {
            const [value, onChange] = React.useState(EMPTY_BOT_TEMPLATE_SETUP);
            return <BotTemplateUpdateForm review={review} ready update={{ mutation: { kind: 'idle' }, errorCode: null,
                reload: async () => {}, skip: async () => {}, stop: async () => {},
                apply: async input => { submitted = BotTemplateUpdateApplyInputV1Schema.parse(input); } }}
                setup={{ value, onChange, ready: getBotTemplateSetupReadiness(review.needs, value).ready,
                    content: <BotTemplateConnectionsSetup needs={review.needs} value={value} onChange={onChange} scope={null} /> }} />;
        }
        const screen = await renderScreen(<Review />);
        await act(async () => { screen.changeTextByTestId('bot-template-mcp-search-index', 'herbs'); });
        expect(screen.findByTestId('bot-template-update:apply')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('bot-template-mcp-search-skip');
        expect(screen.findByTestId('bot-template-update:apply')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.setup?.mcpServers).toEqual([{ key: 'search', selection: { action: 'skip' } }]);
        await screen.unmount();
    });

    it('keeps local overlap by default, previews Both with disjoint changes and submits the edited text with reviewed revisions', async () => {
        const review = reviewFixture();
        let submitted: BotTemplateUpdateApplyInputV1 | undefined;
        const update = { mutation: { kind: 'idle' as const }, errorCode: null, reload: async () => {},
            apply: async (input: BotTemplateUpdateApplyInputV1) => { submitted = BotTemplateUpdateApplyInputV1Schema.parse(input); },
            skip: async () => {}, stop: async () => {} };
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} update={update} ready />);
        // The whole resulting document waits behind its own disclosure; the page leads with the changed lines.
        expect(screen.findByTestId('bot-template-update:preview')).toBeNull();
        await screen.pressByTestIdAsync('bot-template-update:preview-disclosure');
        // REAL-USER-PASS-2 G8: the result reads as Markdown, not raw text in a field, until the person chooses Edit.
        expect(screen.findByTestId('bot-template-update:preview')).toBeNull();
        expect(screen.root.findAll(node => node.props.testID === 'bot-template-update:preview-read'
            && typeof node.props.markdown === 'string')[0]?.props.markdown).toBe('Mine\nNew section\n');
        await screen.pressByTestIdAsync('bot-template-update:preview-edit');
        expect(screen.findByTestId('bot-template-update:preview')?.props.value).toBe('Mine\nNew section\n');
        await screen.pressByTestIdAsync('bot-template-update:instructions:0:both');
        expect(screen.findByTestId('bot-template-update:preview')?.props.value).toBe('Mine\nAuthor\nNew section\n');
        await act(async () => { screen.changeTextByTestId('bot-template-update:preview', 'Reviewed prose\nNew section\n'); });
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted).toMatchObject({ sessionRef: review.sessionRef, expectedVersion: '1.1.0',
            expectedRevision: { headerVersion: 1, bodyVersion: 2 }, startsAs: { role: { expectedRevision: { headerVersion: 2, bodyVersion: 4 },
                choices: { '0': 'both' }, markdown: 'Reviewed prose\nNew section\n' } }, takeIdentity: false });
        await screen.pressByTestIdAsync('bot-template-update:instructions:0:mine');
        await screen.pressByTestIdAsync('bot-template-update:instructions:0:both');
        await screen.pressByTestIdAsync('bot-template-update:apply');
        expect(submitted?.startsAs?.role?.markdown).toBeUndefined();
        await screen.unmount();
    });

    it('offers Skip and Stop explicitly and displays an accepted version only after successful settlement', async () => {
        const review = reviewFixture();
        const skipped: string[] = [];
        let stops = 0;
        const controls = { errorCode: null, reload: async () => {}, apply: async () => {},
            skip: async (version: string) => { skipped.push(version); }, stop: async () => { stops += 1; } };
        const screen = await renderScreen(<BotTemplateUpdateForm review={review} ready update={{ ...controls, mutation: { kind: 'idle' } }} />);
        await screen.pressByTestIdAsync('bot-template-update:skip');
        // Stop following lives in the header's ⋯, never as an untitled card at the bottom (REAL-USER-PASS F8).
        expect(screen.findByTestId('bot-template-update:stop')).toBeNull();
        expect(screen.findByTestId('bot-template-update:more')).not.toBeNull();
        expect(skipped).toEqual(['1.1.0']);
        expect(stops).toBe(0);
        await screen.update(<BotTemplateUpdateForm review={review} ready update={{ ...controls, mutation: {
            kind: 'failed', result: { ok: false, errorCode: 'revision_conflict', error: 'revision_conflict',
                details: { applied: ['skill:herbs'], remaining: ['role'], resourceIds: ['skill-herbs'] } } } }} />);
        expect(screen.findByTestId('bot-template-update:apply')).not.toBeNull();
        expect(screen.getTextContent()).toContain(tBotTemplateUpdate('botTemplateRecipient.updateFailed'));
        expect(screen.getTextContent()).toContain(tBotTemplateUpdate('botTemplateRecipient.remainingChanges'));
        expect(screen.getTextContent()).toContain(tBotTemplateUpdate('botTemplateRecipient.appliedChanges'));
        expect(screen.getTextContent()).not.toContain(tBotTemplateUpdate('botTemplateRecipient.updated'));
        await screen.update(<BotTemplateUpdateForm review={review} ready update={{ ...controls,
            mutation: { kind: 'updated', result: { acceptedVersion: '1.1.0', applied: ['role'], kept: ['skill:herbs'], resourceIds: [] } } }} />);
        expect(screen.getTextContent()).toContain(tBotTemplateUpdate('botTemplateRecipient.updated'));
        expect(screen.findByTestId('bot-template-update:apply')).toBeNull();
        await screen.unmount();
    });
});
