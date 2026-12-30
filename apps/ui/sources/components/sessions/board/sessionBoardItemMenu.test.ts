import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { describe, expect, it, vi } from 'vitest';

import {
    createSessionSurfaceNoteDocumentV1,
    SessionSurfaceDeclarativeDocumentV1Schema,
} from '@happier-dev/protocol/sessions/board';

import { t } from '@/text';

import { buildSessionBoardItemActions } from './sessionBoardItemMenu';

const item = {
    v: 1 as const,
    title: 'Release plan',
    frame: 'card' as const,
    height: { mode: 'fixed' as const, size: 'compact' as const },
    source: { kind: 'declarative' as const, document: createSessionSurfaceNoteDocumentV1('Body') },
};

describe('buildSessionBoardItemActions', () => {
    it('begins with being told about a number, also for somebody who can only read the item', () => {
        const bell = { label: 'Tell me when…', hint: 'When it passes a limit', active: false, onPress: vi.fn() };
        const actions = buildSessionBoardItemActions({ density: 'compact', canEdit: false, item, onAddToCompanion: vi.fn(), bell });
        expect(actions[0]).toMatchObject({ title: 'Tell me when…', subtitle: 'When it passes a limit', onPress: bell.onPress });
        expect(actions.length).toBeGreaterThan(1);
    });

    it('offers one way to keep a live page at hand, and waits until it knows whether it is kept', () => {
        const input = { density: 'compact' as const, canEdit: false, item, onAddToCompanion: vi.fn() };
        const keep = { kept: false, settled: true, onKeep: vi.fn(), onTakeOut: vi.fn() };
        const row = (value: typeof keep) => buildSessionBoardItemActions({ ...input, keep: value }).find(action => action.id === 'keep-in-overview');
        expect(buildSessionBoardItemActions({ ...input, keep }).map(action => action.id)).not.toContain('add-to-companion');
        expect(buildSessionBoardItemActions(input).map(action => action.id)).toContain('add-to-companion');
        expect(row(keep)?.onPress).toBe(keep.onKeep);
        expect(row({ ...keep, kept: true })?.onPress).toBe(keep.onTakeOut);
        expect(row({ ...keep, settled: false })).toMatchObject({ disabled: true });
        // A page somebody already put beside the chat can still be taken from there.
        expect(buildSessionBoardItemActions({ density: 'compact', canEdit: false, item, keep, onRemoveFromCompanion: vi.fn() })
            .map(action => action.id)).toEqual(expect.arrayContaining(['remove-from-companion', 'keep-in-overview']));
    });

    it('offers native builtin reading, pinning and supported Session-to-Account copies', () => {
        const actions = buildSessionBoardItemActions({ density: 'compact', canEdit: false,
            item: { ...item, source: { kind: 'widget', instance: { v: 1, id: 'usage',
                definition: { kind: 'builtin', id: 'usage_daily' }, bindings: {} } } },
            definition: { onAbout: vi.fn(), onAddTo: vi.fn(), onSaveAsYours: vi.fn() },
            visualCopy: { onShare: vi.fn() }, onPinToBoard: vi.fn(),
        });
        expect(actions.map(action => action.id)).toEqual(expect.arrayContaining(['pin-to-board', 'about', 'addTo', 'saveAsYours', 'shareVisual']));
    });

    it('holds a reply\'s predicted editor rows in their final place, disabled, while its Board facts load', () => {
        const html = { ...item, destination: 'transcript' as const, frame: 'frameless' as const,
            source: { kind: 'hostedHtml' as const, source: artifactHtmlBundleFromBodyV1('<main>Tides</main>') } };
        const shared = { density: 'compact' as const, item: html, onAddToCompanion: vi.fn(),
            visualCopy: { onSaveArtifact: vi.fn(), onShare: vi.fn() } };
        const pending = buildSessionBoardItemActions({ ...shared, canEdit: false, boardFactsPending: true });
        const ready = buildSessionBoardItemActions({ ...shared, canEdit: true, onPinToBoard: vi.fn(), onEdit: vi.fn(),
            onEditNetwork: vi.fn(), onRemove: vi.fn() });
        expect(pending.map(action => action.id)).toEqual(ready.map(action => action.id));
        expect(ready.map(action => action.id)).toEqual(expect.arrayContaining(['pin-to-board', 'network', 'remove']));
        for (const id of ['pin-to-board', 'edit', 'network', 'remove']) {
            const held = pending.find(action => action.id === id);
            if (!held) continue;
            expect(held).toMatchObject({ disabled: true });
            expect(held.onPress).toBeUndefined();
            expect(ready.find(action => action.id === id)?.disabled).toBeUndefined();
        }
        // Nothing is held for a viewer who is not an editor, or once the facts have loaded.
        expect(buildSessionBoardItemActions({ ...shared, canEdit: false }).map(action => action.id))
            .not.toEqual(expect.arrayContaining(['pin-to-board']));
    });

    it('says up and down only where the cards stand above each other', () => {
        const input = { density: 'full' as const, canEdit: true, item, onReadFull: vi.fn(), onMove: vi.fn() };
        const titles = (actions: ReturnType<typeof buildSessionBoardItemActions>) => actions.filter(action => action.id.startsWith('move-')).map(action => action.title);
        expect(titles(buildSessionBoardItemActions(input))).toEqual([t('common.moveUp'), t('common.moveDown')]);
        expect(titles(buildSessionBoardItemActions({ ...input, sharesRow: true }))).toEqual([t('boards.widgets.moveEarlier'), t('boards.widgets.moveLater')]);
    });

    it('keeps every row while a change is being saved, holding only the ones that write', () => {
        const input = { density: 'full' as const, canEdit: true, item, onReadFull: vi.fn(), onAddToCompanion: vi.fn(),
            onRename: vi.fn(), onResize: vi.fn(), onRemove: vi.fn() };
        const idle = buildSessionBoardItemActions(input);
        const saving = buildSessionBoardItemActions({ ...input, changesHeld: true });
        expect(saving.map(action => action.id)).toEqual(idle.map(action => action.id));
        expect(saving.filter(action => !action.disabled).map(action => action.id)).toEqual(['read-full', 'add-to-companion']);
    });

    it('offers Network access only to an editor with a handler, in the content group', () => {
        const onEditNetwork = vi.fn();
        const withHandler = buildSessionBoardItemActions({ density: 'full', canEdit: true, item, onEditNetwork });
        expect(withHandler.find(action => action.id === 'network')).toMatchObject({ group: { id: 'content' } });
        withHandler.find(action => action.id === 'network')?.onPress?.();
        expect(onEditNetwork).toHaveBeenCalledOnce();
        expect(buildSessionBoardItemActions({ density: 'full', canEdit: true, item }).some(action => action.id === 'network')).toBe(false);
        expect(buildSessionBoardItemActions({ density: 'full', canEdit: false, item, onEditNetwork }).some(action => action.id === 'network')).toBe(false);
    });

    it('groups the complete item operation set by content, movement, geometry, and destruction', () => {
        const actions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item,
            width: 'medium',
            onReadFull: vi.fn(),
            onEdit: vi.fn(),
            onRename: vi.fn(),
            onMove: vi.fn(),
            moveDestinations: [{ id: 'research', title: 'Research' }],
            onMoveToView: vi.fn(),
            onResize: vi.fn(),
            onSetHeight: vi.fn(),
            onRemove: vi.fn(),
        });

        expect(actions.map((action) => [action.id, action.group?.id])).toEqual([
            ['read-full', 'content'],
            ['edit', 'content'],
            ['rename', 'content'],
            ['move-before', 'movement'],
            ['move-after', 'movement'],
            ['move-view-research', 'movement'],
            ['resize-compact', 'geometry'],
            ['resize-medium', 'geometry'],
            ['resize-wide', 'geometry'],
            ['resize-full', 'geometry'],
            ['height-auto', 'geometry'],
            ['height-compact', 'geometry'],
            ['height-regular', 'geometry'],
            ['height-tall', 'geometry'],
            ['remove', 'destructive'],
        ]);
    });

    // "Board views: Research" was assembled in code from an unrelated label and a
    // hardcoded colon. It is not a phrase any locale authored, it names no verb,
    // and a screen reader reads it as a heading rather than an operation.
    it('names the destination board view through one authored phrase, not a code-joined label', () => {
        const actions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item,
            width: 'medium',
            moveDestinations: [{ id: 'research', title: 'Research' }],
            onMoveToView: vi.fn(),
        });

        const destination = actions.find((action) => action.id === 'move-view-research');

        expect(destination?.title).toBe(t('sessionBoard.item.actions.moveToView', { title: 'Research' }));
        expect(destination?.title).not.toContain(`${t('sessionBoard.views.label')}:`);
    });

    it('maps Fit content to automatic height with the nearest semantic fallback, never pixels', () => {
        const onSetHeight = vi.fn();
        const actions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item,
            width: 'medium',
            reportedHeight: 432,
            onSetHeight,
        });

        actions.find((action) => action.id === 'height-auto')?.onPress?.();

        expect(onSetHeight).toHaveBeenCalledWith({ mode: 'auto', fallback: 'tall' });
        expect(onSetHeight).not.toHaveBeenCalledWith(expect.objectContaining({ height: expect.any(Number) }));
    });

    it('uses the canonical regular semantic fallback when no reliable measurement exists', () => {
        const onSetHeight = vi.fn();
        const actions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item,
            width: 'medium',
            reportedHeight: Number.NaN,
            onSetHeight,
        });

        actions.find((action) => action.id === 'height-auto')?.onPress?.();

        expect(onSetHeight).toHaveBeenCalledWith({ mode: 'auto', fallback: 'regular' });
    });

    it('offers the same real editor for caller-hosted HTML but not installed plugin surfaces', () => {
        const onEdit = vi.fn();
        const hostedActions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item: {
                ...item,
                source: { kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<main />') },
            },
            onEdit,
        });
        const installedActions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item: {
                ...item,
                source: { kind: 'widget', instance: { v: 1, id: 'instance-1', definition: { kind: 'installed', surface: { pluginId: 'acme.widget', localId: 'status' } }, bindings: {} } },
            },
            onEdit,
        });

        expect(hostedActions.some((action) => action.id === 'edit')).toBe(true);
        expect(installedActions.some((action) => action.id === 'edit')).toBe(false);
    });

    // The Note editor round-trips exactly one declarative shape. An Agent may
    // author any admitted presentational document through the same Board Action,
    // and the editor cannot open that: offering Edit there is a control that does
    // nothing when pressed.
    it('omits Edit for a declarative document the Note editor cannot open', () => {
        const actions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item: {
                ...item,
                source: {
                    kind: 'declarative',
                    document: SessionSurfaceDeclarativeDocumentV1Schema.parse({
                        version: 1,
                        root: { kind: 'stack', children: [{ kind: 'text', text: 'Build 42 is green' }] },
                    }),
                },
            },
            onEdit: vi.fn(),
            onReadFull: vi.fn(),
        });

        expect(actions.some((action) => action.id === 'edit')).toBe(false);
        // The item stays fully reachable; only the editor it has no editor for is absent.
        expect(actions.some((action) => action.id === 'read-full')).toBe(true);
    });
    it('offers the shared frame override to editors: Hide frame while the Board uses Card, then the way back', () => {
        const onSetFrameStyle = vi.fn();
        const framed = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item,
            frame: { surfaceDefault: 'card', override: null, onSet: onSetFrameStyle },
        });
        const toggle = framed.find((action) => action.id === 'frameStyle');
        expect(toggle?.title).toBe(t('widgetFrame.hideFrame'));
        expect(toggle?.group?.id).toBe('geometry');
        expect(framed.some((action) => action.id === 'frameStyleReset')).toBe(false);
        toggle?.onPress?.();
        expect(onSetFrameStyle).toHaveBeenCalledWith('plain');

        const overridden = buildSessionBoardItemActions({
            density: 'full',
            canEdit: true,
            item,
            frame: { surfaceDefault: 'card', override: 'plain', onSet: onSetFrameStyle },
        });
        expect(overridden.find((action) => action.id === 'frameStyle')?.title).toBe(t('widgetFrame.showFrame'));
        overridden.find((action) => action.id === 'frameStyleReset')?.onPress?.();
        expect(onSetFrameStyle).toHaveBeenLastCalledWith(null);
    });

    it('never offers the shared frame override to a viewer who cannot edit the Board', () => {
        const actions = buildSessionBoardItemActions({
            density: 'full',
            canEdit: false,
            item,
            frame: { surfaceDefault: 'card', override: null, onSet: vi.fn() },
        });
        expect(actions.some((action) => action.id.startsWith('frameStyle'))).toBe(false);
    });
});
