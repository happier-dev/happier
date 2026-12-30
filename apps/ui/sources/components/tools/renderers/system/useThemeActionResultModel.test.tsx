import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import parse from 'css-tree/parser';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { THEME_ACTION_IDS, ThemeActionInputSchemas, ThemeActionOutputSchemas,
    type ThemeActionId, type ThemeActionInput, type ThemeActionOutput } from '@happier-dev/protocol/actions/themeActionFamily';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { makeToolCall } from '@/dev/testkit';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createThemeActionHarness, themeActionDocument } from '@/dev/testkit/harness/themeActionHarness';
import { createThemeActionExecute } from '@/sync/ops/actions/themeActionDeps';
import { requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readThemeActionCardPresentation } from '@/components/sessions/transcript/references/transcriptThemeAction';
import { themeSurfaceLabel } from '@/theme/css/themeSurfaceLabels';
import { prepareThemeProfileCss } from '@/theme/css/prepareThemeCss';
import { projectThemeMiniature } from '@/theme/profiles/themeProfilePresentation';
import { useThemeActionResultModel } from './useThemeActionResultModel';
import { readThemeProfileCardOperation, retainThemeProfileCardOperation, type ThemeProfileCardOperation } from '@/theme/profiles/themeProfileLibrary';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { t } from '@/text';

// Count the real third-party parser to catch card-owned CSS work.
vi.mock('css-tree/parser', async (importOriginal) => {
    const actual = await importOriginal<typeof import('css-tree/parser')>();
    return { default: vi.fn(actual.default) };
});

describe('theme proposal card controller', () => {
    it('keeps and undoes a base Try without creating a library entry or offering Edit', async () => {
        const state = createThemeActionHarness();
        const saved = (await state.library.save({ document: themeActionDocument('Previous') })).entry!;
        await state.library.select({ reference: saved.reference, mode: 'dark' });
        const executor = createActionExecutor({ themeAction: createThemeActionExecute({
            withLibrary: operation => operation(state.library), readSelection: () => state.selection, clientId: () => '',
            runtime: { preview: state.owner, coverage: value => prepareThemeProfileCss(value.profile).coverage,
                detailedCoverage: value => prepareThemeProfileCss(value.profile).detailedCoverage },
        }) });
        async function execute<Id extends ThemeActionId>(id: Id, input: ThemeActionInput<Id>): Promise<ThemeActionOutput<Id>> {
            const result = await executor.execute(id, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
            requireActionSuccess(result);
            return ThemeActionOutputSchemas[id].parse(result.result) as ThemeActionOutput<Id>;
        }
        const input = { document: null, mode: 'dark' as const, origin: { kind: 'agent' as const } };
        const output = await execute(THEME_ACTION_IDS.tryOn, input);
        const message = createToolCallMessageFixture({ id: 'base-try', tool: makeToolCall({ id: 'base-try', name: 'mcp__happier__action_execute',
            state: 'completed', input: { actionId: THEME_ACTION_IDS.tryOn, input }, result: { ok: true, result: output } }) });
        const presentation = readThemeActionCardPresentation({ tool: message.tool, messages: [message], messageId: message.id });
        if (!presentation) throw new Error('Missing base Try card');
        const hook = await renderHook(() => useThemeActionResultModel(presentation,
            { preview: state.owner, entry: null, created: false, here: 'here', onEdit: vi.fn() }, execute));
        expect(hook.getCurrent()).toMatchObject({ theme: { mode: 'dark', miniature: { mode: 'dark' }, created: false }, phase: { kind: 'trying' } });
        expect(hook.getCurrent()?.onEdit).toBeUndefined();
        expect(state.selection.dark).toEqual(saved.reference);
        await act(async () => hook.getCurrent()!.onKeep());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('applied'));
        expect(state.selection.dark).toBeNull();
        expect(hook.getCurrent()?.onEdit).toBeUndefined();
        await act(async () => hook.getCurrent()!.onUndo());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('undone'));
        expect(state.selection.dark).toEqual(saved.reference);
        expect(state.writes()).toBe(1);
        await hook.unmount();
    });

    it('tries A/B/A without writes, keeps only A, then Undo/Redo replay preserves siblings and raw presentation', async () => {
        const state = createThemeActionHarness();
        const sibling = await state.library.save({ document: themeActionDocument('Sibling') });
        const writesBefore = state.writes();
        const siblingRaw = state.rows.get(sibling.entry!.id)!.document.raw;
        const executor = createActionExecutor({ themeAction: createThemeActionExecute({
            withLibrary: operation => operation(state.library), readSelection: () => state.selection, clientId: () => '',
            runtime: { preview: state.owner,
                coverage: document => prepareThemeProfileCss(document.profile).coverage,
                detailedCoverage: document => prepareThemeProfileCss(document.profile).detailedCoverage,
                surfaceMap: () => [] },
        }) });
        async function execute<Id extends ThemeActionId>(id: Id, input: ThemeActionInput<Id>): Promise<ThemeActionOutput<Id>> {
            const result = await executor.execute(id, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
            requireActionSuccess(result);
            // The catalog has already admitted this id's result; its schema also builds the transcript fixture.
            return ThemeActionOutputSchemas[id].parse(result.result) as ThemeActionOutput<Id>;
        }
        const messages = [];
        for (const name of ['A', 'B', 'C']) {
            const parsed = parseThemeProfileDocument({ ...themeActionDocument(name).raw,
                css: `.dark [data-surface="composer"] { height: ${name === 'A' ? 12 : 28}px; } [data-surface="session-row"] { padding: 8px; } [data-surface="user-bubble"] { display: none; } .dark [data-surface="composer"] { display: none; } .dark [data-surface="user-bubble"][data-part="text"] { display: none; } [data-surface="composer"]::before { content: "${name}"; }` });
            if (!parsed.ok) throw new Error('Invalid CSS proposal');
            const input = ThemeActionInputSchemas[THEME_ACTION_IDS.tryOn].parse({ document: parsed.document,
                mode: name === 'C' ? 'light' : 'dark', origin: { kind: 'agent' }, group: 'options' });
            const output = await execute(THEME_ACTION_IDS.tryOn, input);
            messages.push(createToolCallMessageFixture({ id: name, tool: makeToolCall({ id: name, name: 'mcp__happier__action_execute',
                state: 'completed', input: { actionId: THEME_ACTION_IDS.tryOn, input }, result: { ok: true, result: output } }) }));
        }
        const last = messages.at(-1)!;
        const presentation = readThemeActionCardPresentation({ tool: last.tool, messages, messageId: last.id });
        expect(presentation?.options).toHaveLength(3);
        expect(readThemeActionCardPresentation({ tool: messages[0]!.tool, messages, messageId: 'A' })?.visible).toBe(false);
        if (!presentation) throw new Error('Missing card');
        const distribute = vi.fn();
        const edit = vi.fn();
        const readSurfaceStyles = () => {
            const current = state.owner.read();
            return current?.document ? prepareThemeProfileCss(current.document.profile)[current.mode] : undefined;
        };
        // The preview owner prepares its retained body before the card consumes the fact.
        readSurfaceStyles();
        const parsesBeforeCard = vi.mocked(parse).mock.calls.length;
        let presented = true;
        let renders = 0;
        const cardOperation = {
            read: (cardId: string) => readThemeProfileCardOperation(state.context.undoState, cardId),
            retain: (handle: string, card: ThemeProfileCardOperation) => retainThemeProfileCardOperation(state.context.undoState, handle, card),
        };
        const mount = () => renderHook(() => { renders++; return useThemeActionResultModel(presentation,
            { preview: state.owner, entry: null, created: true, here: 'here', cardOperation,
                onUseOtherDevices: distribute, onEdit: edit }, execute); }, {
            wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active={presented}>{children}</PluginSurfaceFocusEligibilityProvider>,
        });
        let hook = await mount();
        expect(vi.mocked(parse).mock.calls.length, 'the card consumes the preview owner table without parsing CSS').toBe(parsesBeforeCard);
        expect(hook.getCurrent()?.options?.map(option => option.miniature.mode)).toEqual(['dark', 'dark', 'light']);
        expect(state.owner.readGlobalPresentation()).toBeNull();
        expect(hook.getCurrent()?.reshapes).toContain('session list');
        expect(hook.getCurrent()?.hides).toContain('user messages');
        expect(hook.getCurrent()?.options?.map(option => option.description)).toEqual(Array(3).fill(t('settingsAppearance.themeProfiles.sourceYours')));
        hook.getCurrent()!.onEdit!();
        expect(edit).toHaveBeenCalledWith({ kind: 'document', document: presentation.options.at(-1)!.call.input.document });
        presented = false;
        await hook.rerender();
        expect(state.owner.readGlobalPresentation()).toBe(state.owner.read());
        renders = 0;
        for (let index = 0; index < 10; index++) await act(async () => {
            state.owner.begin({ document: themeActionDocument(`Hidden-${index}`), mode: 'dark', origin: { kind: 'agent' } });
        });
        expect(renders).toBe(0);
        presented = true;
        await hook.rerender();
        expect(hook.getCurrent()?.phase.kind).toBe('replaced');
        renders = 0;
        for (let index = 0; index < 10; index++) await act(async () => {
            state.owner.begin({ document: themeActionDocument(`Other-${index}`), mode: 'dark', origin: { kind: 'agent' } });
        });
        expect(renders, 'a replaced card ignores other previews').toBe(0);
        for (const key of ['A', 'C', 'B', 'A']) {
            await act(async () => hook.getCurrent()!.onTryOption(key));
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ theme: { name: key }, currentOptionKey: key, busy: null }));
            const mode = key === 'C' ? 'light' : 'dark';
            expect(hook.getCurrent()?.theme.miniature.mode).toBe(mode);
            expect(hook.getCurrent()?.hides?.includes(themeSurfaceLabel('composer'))).toBe(mode === 'dark');
            expect(hook.getCurrent()?.hides?.filter(label => label === themeSurfaceLabel('user-bubble'))).toHaveLength(1);
            expect(hook.getCurrent()?.theme.surfaceStyles?.composer?.root?.base.height).toBe(key === 'C' ? undefined : key === 'A' ? 12 : 28);
            expect(hook.getCurrent()?.webOnlyRules, 'switching proposals does not disclose the previous proposal rules').toBeUndefined();
            expect(hook.getCurrent()?.onRevealWebOnly).toBeTypeOf('function');
            await act(async () => hook.getCurrent()!.onRevealWebOnly!());
            expect(hook.getCurrent()?.webOnlyRules).toEqual([`[data-surface="composer"]::before { content: "${key}"; }`]);
        }
        expect(state.writes()).toBe(writesBefore);
        await act(async () => hook.getCurrent()!.onKeep());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('kept'));
        renders = 0;
        for (let index = 0; index < 10; index++) await act(async () => {
            state.owner.begin({ document: themeActionDocument(`After-keep-${index}`), mode: 'dark', origin: { kind: 'agent' } });
        });
        expect(renders, 'a kept card ignores other previews').toBe(0);
        expect(state.writes()).toBe(writesBefore + 1);
        expect([...state.rows.values()].map(row => row.document.profile.name).sort()).toEqual(['A', 'Sibling']);
        expect([...state.rows.values()].find(row => row.document.profile.name === 'A')!.document.raw.style).toEqual({ futurePresentation: { glow: true } });
        await act(async () => hook.getCurrent()!.onUndo());
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ phase: { kind: 'undone' }, currentOptionKey: null }));
        expect([...state.rows.keys()]).toEqual([sibling.entry!.id]);
        await hook.unmount();
        hook = await mount();
        expect(hook.getCurrent()).toMatchObject({ phase: { kind: 'undone' }, currentOptionKey: null, theme: { name: 'A' } });
        await act(async () => hook.getCurrent()!.onRedo());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('kept'));
        expect([...state.rows.values()].map(row => row.document.profile.name).sort()).toEqual(['A', 'Sibling']);
        expect(state.rows.get(sibling.entry!.id)!.document.raw).toBe(siblingRaw);
        await act(async () => { state.owner.begin({ document: themeActionDocument('replacement'), mode: 'dark', origin: { kind: 'editor' } }); });
        await act(async () => hook.getCurrent()!.onUndo());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('undone'));
        await act(async () => hook.getCurrent()!.onTryOption('B'));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ phase: { kind: 'trying' }, currentOptionKey: 'B', busy: null }));
        await act(async () => hook.getCurrent()!.onUndo());
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ phase: { kind: 'reverted' }, currentOptionKey: null }));
        await act(async () => hook.getCurrent()!.onRedo());
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ phase: { kind: 'trying' }, currentOptionKey: 'B', busy: null }));
        await act(async () => { state.owner.begin({ document: themeActionDocument('newer'), mode: 'dark', origin: { kind: 'editor' } }); });
        await act(async () => hook.getCurrent()!.onKeep());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase).toMatchObject({ kind: 'failed', operation: 'keep', code: 'theme_preview_stale' }));
        await act(async () => hook.getCurrent()!.onRetry());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('kept'));
        expect(hook.getCurrent()?.theme.name).toBe('B');
        hook.getCurrent()!.onUseOtherDevices!();
        expect(distribute).toHaveBeenCalledWith({ reference: state.selection.dark, mode: 'dark', name: 'B' });
        hook.getCurrent()!.onEdit!();
        expect(edit).toHaveBeenCalledWith({ kind: 'entry', entry: expect.objectContaining({ reference: state.selection.dark, name: 'B' }) });
        expect(state.rows.get(sibling.entry!.id)!.document.raw).toBe(siblingRaw);
        await hook.unmount();
    });

    it('shows a base theme Apply without a library entry and retains its null reference through Undo and Redo', async () => {
        const state = createThemeActionHarness();
        const saved = (await state.library.save({ document: themeActionDocument('Previous') })).entry!;
        await state.library.select({ reference: saved.reference, mode: 'light' });
        const executor = createActionExecutor({ themeAction: createThemeActionExecute({
            withLibrary: operation => operation(state.library), readSelection: () => state.selection, clientId: () => '',
        }) });
        async function execute<Id extends ThemeActionId>(id: Id, input: ThemeActionInput<Id>): Promise<ThemeActionOutput<Id>> {
            const result = await executor.execute(id, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
            requireActionSuccess(result);
            return ThemeActionOutputSchemas[id].parse(result.result) as ThemeActionOutput<Id>;
        }
        const input = { ref: null, mode: 'light' as const };
        const output = await execute(THEME_ACTION_IDS.apply, input);
        const message = createToolCallMessageFixture({ id: 'base', tool: makeToolCall({ id: 'base', name: 'mcp__happier__action_execute',
            state: 'completed', input: { actionId: THEME_ACTION_IDS.apply, input }, result: { ok: true, result: output } }) });
        const presentation = readThemeActionCardPresentation({ tool: message.tool, messages: [message], messageId: message.id });
        if (!presentation) throw new Error('Missing base Apply card');
        const distribute = vi.fn();
        const miniature = projectThemeMiniature({ overrides: { light: {}, dark: {} }, assetAppearance: 'light' });
        const facts = { preview: state.owner, entry: null, created: false, here: 'here',
            appliedTheme: { name: 'Base', mode: 'light' as const, miniature }, onUseOtherDevices: distribute, onEdit: vi.fn() };
        let renders = 0;
        const hook = await renderHook(() => { renders++; return useThemeActionResultModel(presentation, facts, execute); });
        expect(hook.getCurrent()).toMatchObject({ theme: { name: 'Base', mode: 'light', miniature }, phase: { kind: 'applied' } });
        renders = 0;
        for (let index = 0; index < 10; index++) await act(async () => {
            state.owner.begin({ document: themeActionDocument(`After-apply-${index}`), mode: 'dark', origin: { kind: 'agent' } });
        });
        expect(renders, 'an applied card ignores other previews').toBe(0);
        expect(hook.getCurrent()?.onEdit).toBeUndefined();
        hook.getCurrent()!.onUseOtherDevices!();
        expect(distribute).toHaveBeenCalledWith({ reference: null, mode: 'light', name: 'Base' });
        await act(async () => hook.getCurrent()!.onUndo());
        await vi.waitFor(() => expect(state.selection.light).toEqual(saved.reference));
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('undone'));
        await act(async () => hook.getCurrent()!.onRedo());
        await vi.waitFor(() => expect(hook.getCurrent()?.phase.kind).toBe('applied'));
        expect(state.selection.light).toBeNull();
        expect(state.writes()).toBe(1);
        await hook.unmount();
    });
});
