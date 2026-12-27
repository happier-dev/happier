import { describe, expect, it } from 'vitest';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { ThemeActionInputSchemas, ThemeActionOutputSchemas, type ThemeActionInput, type ThemeActionOutput, type ThemeActionRequest } from '@happier-dev/protocol/actions/themeActionFamily';
import { mergeThemeProfileDocumentEdit, parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { ThemeActionId } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { createThemeProfileDraft } from '@/theme/profiles/createThemeProfileDraft';
import { createThemeActionHarness } from '@/dev/testkit/harness/themeActionHarness';
import { createThemeActionExecute } from '@/sync/ops/actions/themeActionDeps';
import { prepareThemeProfileCss } from '@/theme/css/prepareThemeCss';
import { createThemeProfileEditorActions, type ThemeEditorExecute } from './themeProfileEditorActions';

function fixture() {
    const parsed = parseThemeProfileDocument({ ...createThemeProfileDraft({ id: '11111111-1111-4111-8111-111111111111', name: 'Retained theme', now: '2026-11-16T12:00:00.000Z' }),
        schemaVersion: 2, style: { radius: 'soft', futureInset: 12 }, futurePresentation: { texture: 'paper' } });
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.document;
}

/** Real Action adapter, library and preview; only the Artifact storage is in memory. */
function actionBoundary() {
    const calls: { id: ThemeActionId; input: unknown }[] = [];
    const document = fixture();
    const harness = createThemeActionHarness();
    const action = createThemeActionExecute({ withLibrary: operation => operation(harness.library),
        readSelection: () => harness.selection, clientId: () => '', runtime: { preview: harness.owner,
            coverage: value => prepareThemeProfileCss(value.profile).coverage,
            detailedCoverage: value => prepareThemeProfileCss(value.profile).detailedCoverage, surfaceMap: () => [] } });
    const execute: ThemeEditorExecute = async <Id extends ThemeActionId>(id: Id, input: ThemeActionInput<Id>): Promise<ThemeActionOutput<Id>> => {
        const admitted = ThemeActionInputSchemas[id].parse(input);
        calls.push({ id, input: admitted });
        // The schema-admitted discriminant/input pair crosses the Action boundary.
        const result = await action({ actionId: id, input: admitted, context: { surface: 'ui' } } as ThemeActionRequest);
        return ThemeActionOutputSchemas[id].parse(result) as ThemeActionOutput<Id>;
    };
    return { calls, execute, document, ...harness };
}

describe('themeProfileEditorActions', () => {
    it('passes the already-admitted draft through to the Action boundary by identity', async () => {
        const { execute, document } = actionBoundary();
        let admittedDocument: unknown;
        const observed: ThemeEditorExecute = (id, input) => {
            admittedDocument = Object.getOwnPropertyDescriptor(input, 'document')?.value;
            return execute(id, input);
        };
        await createThemeProfileEditorActions(observed).preview({ document, mode: 'light' });
        expect(admittedDocument).toBe(document);
    });

    it('tries a retained edited document without saving, including the flushed CSS bytes', async () => {
        const { calls, execute, document, writes, owner } = actionBoundary();
        const editor = createThemeProfileEditorActions(execute);
        const edited = mergeThemeProfileDocumentEdit(document, { ...document.profile, name: 'Edited theme', style: { radius: 'round' },
            css: '.composer { opacity: .8 }' }, { replaceKnownPresentation: true });
        await editor.preview({ document: edited, mode: 'light' });
        expect(calls.map(call => call.id)).toEqual([THEME_ACTION_IDS.tryOn]);
        expect(writes()).toBe(0);
        expect(owner.read()?.origin).toEqual({ kind: 'editor' });
        expect(owner.read()).toMatchObject({ transition: 'none' });
        expect(calls[0]?.input).toMatchObject({ mode: 'light', origin: { kind: 'editor' }, document: { raw: {
            schemaVersion: 2, name: 'Edited theme', style: { radius: 'round', futureInset: 12 }, futurePresentation: { texture: 'paper' }, css: '.composer { opacity: .8 }',
        } } });
    });

    it.each([
        { route: 'an addressed edit', addressed: true },
        { route: 'a new draft', addressed: false },
    ])('saves and selects $route even while another preview is active', async ({ addressed }) => {
        const { execute, document, rows, selection, writes, owner, library } = actionBoundary();
        if (addressed) rows.set(document.profile.id, { document, revision: 1, headerVersion: 1 });
        const editor = createThemeProfileEditorActions(execute);
        const edited = mergeThemeProfileDocumentEdit(document, { name: 'Saved edit' });
        const activePreview = owner.begin({ document, mode: 'dark', origin: { kind: 'agent' } });
        const stop = owner.subscribe(() => {
            if (owner.read()?.origin.kind === 'editor') {
                // A concurrent preview replaces the editor's temporary reference before Keep can use it.
                owner.begin({ document, mode: 'light', origin: { kind: 'agent' } });
            }
        });
        try {
            await editor.saveAndUse({
                document: edited, mode: 'light',
                ...(addressed ? { reference: { kind: 'artifact', id: document.profile.id } as const } : {}),
            });
            expect(writes()).toBe(1);
            expect(selection.light).toEqual({ kind: 'artifact', id: document.profile.id });
            expect(selection.dark).toBeNull();
            expect(rows.get(document.profile.id)?.document.raw).toMatchObject({ name: 'Saved edit', schemaVersion: 2, futurePresentation: { texture: 'paper' } });
            expect(owner.read()).toBe(activePreview);
            await execute(THEME_ACTION_IDS.undo, { undoHandle: library.lastUndo()! });
            expect(selection.light).toBeNull();
            expect(rows.has(document.profile.id)).toBe(addressed);
        } finally {
            stop();
        }
    });

    it('reports a draft identity conflict without overwriting or selecting the saved theme', async () => {
        const { execute, document, rows, selection } = actionBoundary();
        rows.set(document.profile.id, { document, revision: 1, headerVersion: 1 });
        const edited = mergeThemeProfileDocumentEdit(document, { name: 'Conflicting draft' });
        await expect(createThemeProfileEditorActions(execute).saveAndUse({ document: edited, mode: 'light' }))
            .rejects.toMatchObject({ code: 'theme_already_saved' });
        expect(rows.get(document.profile.id)?.document).toBe(document);
        expect(selection.light).toBeNull();
    });
});
