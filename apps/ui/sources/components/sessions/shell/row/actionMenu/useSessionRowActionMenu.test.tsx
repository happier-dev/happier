import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';

import { SESSION_ACTION_SET_APPEARANCE_COLOR_ID, SESSION_ACTION_UNARCHIVE_ID } from '@/components/sessions/actions/sessionActionIds';
import type { SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';

import { SESSION_PROJECT_GO_MENU_ID } from './buildSessionRowActionMenuItems';
import { useSessionRowActionMenu } from './useSessionRowActionMenu';

// Server RPC adapter boundary: the row menu and the session action executor run for real above it.
const sessionOps = vi.hoisted(() => ({
    sessionUnarchiveWithServerScope: vi.fn(async (..._args: unknown[]) => ({ success: true as const })),
}));
vi.mock('@/sync/ops', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/ops')>()),
    sessionUnarchiveWithServerScope: sessionOps.sessionUnarchiveWithServerScope,
}));

const ACCENT_COLORS = {
    blue: '#0000FF', green: '#00FF00', orange: '#FFAA00', yellow: '#FFFF00', red: '#FF0000', indigo: '#4400FF', purple: '#AA00FF',
} as const;

function createRowTarget() {
    const session: SessionListRenderableSession = {
        id: 'session_1', active: false, archivedAt: null, owner: 'user_1', accessLevel: undefined, seq: 4,
        lastViewedSessionSeq: 4, latestTurnStatus: 'completed', createdAt: 1, updatedAt: 1, activeAt: 1,
        metadataVersion: 1, agentStateVersion: 1, metadata: null, thinking: false, thinkingAt: 0, presence: 1,
    };
    return createSessionActionTarget({ session, serverId: 'server_1', currentUserId: 'user_1', isConnected: true, isPinned: false });
}

async function renderRowMenu(appearance: Parameters<typeof useSessionRowActionMenu>[0]['appearance']) {
    const target = createRowTarget();
    return renderHook(() => useSessionRowActionMenu({
        target,
        sessionName: 'Session 1',
        hideInactiveSessions: false,
        iconColor: '#999',
        activeTags: [],
        knownTags: [],
        tagsEnabled: false,
        isNativeMobile: false,
        setContextMenuOpen: vi.fn(),
        openTagsMenuFromContext: vi.fn(),
        appearance,
    }));
}

describe('useSessionRowActionMenu', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('dispatches contextual menu item selections through their owning handler', async () => {
        const session: SessionListRenderableSession = {
            id: 'session_1',
            active: false,
            archivedAt: null,
            owner: 'user_1',
            accessLevel: undefined,
            seq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            activeAt: 1,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: null,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        };
        const target = createSessionActionTarget({
            session,
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            isPinned: false,
        });
        const onSelectCustomMenuItem = vi.fn(async () => undefined);

        const hook = await renderHook(() => useSessionRowActionMenu({
            target,
            sessionName: 'Session 1',
            hideInactiveSessions: false,
            iconColor: '#999',
            activeTags: [],
            knownTags: [],
            tagsEnabled: false,
            leadingMenuItems: [
                { id: 'session.copyDebugInformation', title: 'Copy information' },
            ],
            onSelectCustomMenuItem,
            selectionModeAvailable: false,
            selectionModeActive: false,
            isNativeMobile: false,
            setContextMenuOpen: vi.fn(),
            openTagsMenuFromContext: vi.fn(),
        }));

        expect(hook.getCurrent().moreMenuItems.some((item) => item.id === 'session.copyDebugInformation')).toBe(true);

        await act(async () => {
            await hook.getCurrent().handleMoreMenuSelect('session.copyDebugInformation');
        });

        expect(onSelectCustomMenuItem).toHaveBeenCalledWith('session.copyDebugInformation');
    });

    it('unarchives an archived session from its row menu', async () => {
        const session: SessionListRenderableSession = {
            id: 'session_archived', active: false, archivedAt: 10, owner: 'user_1', accessLevel: undefined, seq: 4,
            lastViewedSessionSeq: 4, latestTurnStatus: 'completed', createdAt: 1, updatedAt: 1, activeAt: 1,
            metadataVersion: 1, agentStateVersion: 1, metadata: null, thinking: false, thinkingAt: 0, presence: 1,
        };
        const target = createSessionActionTarget({ session, serverId: 'server_1', currentUserId: 'user_1', isConnected: false });
        const hook = await renderHook(() => useSessionRowActionMenu({
            target,
            sessionName: 'Archived session',
            hideInactiveSessions: false,
            iconColor: '#999',
            activeTags: [],
            knownTags: [],
            tagsEnabled: false,
            isNativeMobile: false,
            setContextMenuOpen: vi.fn(),
            openTagsMenuFromContext: vi.fn(),
        }));

        expect(hook.getCurrent().moreMenuItems.some((item) => item.id === SESSION_ACTION_UNARCHIVE_ID)).toBe(true);
        await act(async () => {
            await hook.getCurrent().handleMoreMenuSelect(SESSION_ACTION_UNARCHIVE_ID);
        });

        expect(sessionOps.sessionUnarchiveWithServerScope).toHaveBeenCalledTimes(1);
        expect(sessionOps.sessionUnarchiveWithServerScope.mock.calls[0]?.[0]).toBe('session_archived');
    });

    it('goes to the project from the row menu and from the narrow context menu, which it closes first', async () => {
        const target = createRowTarget();
        const onGoToProject = vi.fn();
        const setContextMenuOpen = vi.fn();
        const hook = await renderHook(() => useSessionRowActionMenu({
            target,
            sessionName: 'Session 1',
            hideInactiveSessions: false,
            iconColor: '#999',
            activeTags: [],
            knownTags: [],
            tagsEnabled: false,
            onGoToProject,
            isNativeMobile: false,
            isMobileLayout: true,
            setContextMenuOpen,
            openTagsMenuFromContext: vi.fn(),
        }));

        expect(hook.getCurrent().moreMenuItems.some((item) => item.id === SESSION_PROJECT_GO_MENU_ID)).toBe(true);
        expect(hook.getCurrent().contextMenuItems.some((item) => item.id === SESSION_PROJECT_GO_MENU_ID)).toBe(true);

        await act(async () => {
            await hook.getCurrent().handleMoreMenuSelect(SESSION_PROJECT_GO_MENU_ID);
        });
        expect(onGoToProject).toHaveBeenCalledTimes(1);
        expect(setContextMenuOpen).not.toHaveBeenCalled();

        await act(async () => {
            hook.getCurrent().handleContextMenuSelect(SESSION_PROJECT_GO_MENU_ID);
        });
        expect(setContextMenuOpen).toHaveBeenCalledWith(false);
        expect(onGoToProject).toHaveBeenCalledTimes(2);
    });

    it('does not offer going to a project when the row has no way to reach it', async () => {
        const hook = await renderRowMenu(null);

        expect(hook.getCurrent().moreMenuItems.some((item) => item.id === SESSION_PROJECT_GO_MENU_ID)).toBe(false);
        expect(hook.getCurrent().contextMenuItems.some((item) => item.id === SESSION_PROJECT_GO_MENU_ID)).toBe(false);
    });

    it('offers a session colour beside the frequent session actions and writes the chosen colour', async () => {
        const onChange = vi.fn<(color: SessionAppearanceColor | null) => void>();
        const hook = await renderRowMenu({
            current: { kind: 'accent', key: 'green' },
            customColors: ['#123456'],
            theme: { colors: { accent: ACCENT_COLORS } },
            onChange,
        });

        const items = hook.getCurrent().moreMenuItems;
        const colorItem = items.find((item) => item.id === SESSION_ACTION_SET_APPEARANCE_COLOR_ID);
        expect(colorItem?.submenu).toBeDefined();
        const submenu = colorItem!.submenu!.items;
        const swatches = submenu.filter((item) => item.swatch);
        const colorSwatches = swatches.filter((item) => !item.swatch!.empty);
        expect(colorSwatches.map((item) => item.swatch!.color)).toEqual([
            ...Object.values(ACCENT_COLORS),
            '#123456',
        ]);
        expect(swatches.filter((item) => item.swatch!.checked).map((item) => item.swatch!.color)).toEqual(['#00FF00']);
        // Reset colour is a labelled action beside Custom color…, rather than an unlabelled swatch.
        const remove = submenu.find((item) => item.id === `${SESSION_ACTION_SET_APPEARANCE_COLOR_ID}:remove`)!;
        expect(remove).toBeDefined();
        expect(remove.swatch).toBeUndefined();
        expect(remove.title).toBeTruthy();
        expect(submenu.filter((item) => !item.swatch)).toHaveLength(2);

        const red = swatches.find((item) => item.swatch!.color === '#FF0000')!;
        const custom = swatches.find((item) => item.swatch!.color === '#123456')!;
        // Screen readers hear what the swatch is, not a bare hex code.
        expect(custom.title).toContain('#123456');
        expect(custom.title).not.toBe('#123456');
        // One continuous grid: presets, then colours in use; Reset is a separate action.
        expect(new Set(swatches.map((item) => item.swatch!.group)).size).toBe(1);
        await act(async () => {
            await hook.getCurrent().handleMoreMenuSelect(red.id);
            await hook.getCurrent().handleMoreMenuSelect(custom.id);
            await hook.getCurrent().handleMoreMenuSelect(remove.id);
        });

        expect(onChange.mock.calls).toEqual([
            [{ kind: 'accent', key: 'red' }],
            [{ kind: 'custom', hex: '#123456' }],
            [null],
        ]);
    });

    it('only offers removal when the session has its own colour', async () => {
        const hook = await renderRowMenu({ current: null, customColors: [], theme: { colors: { accent: ACCENT_COLORS } }, onChange: vi.fn() });

        const submenu = hook.getCurrent().moreMenuItems
            .find((item) => item.id === SESSION_ACTION_SET_APPEARANCE_COLOR_ID)!.submenu!.items;
        expect(submenu.filter((item) => item.swatch?.checked)).toHaveLength(0);
        expect(submenu.filter((item) => item.swatch?.empty)).toHaveLength(0);
        expect(submenu.some((item) => item.id === `${SESSION_ACTION_SET_APPEARANCE_COLOR_ID}:remove`)).toBe(false);
    });

    it('hides the session colour action when the server cannot store it', async () => {
        const hook = await renderRowMenu(null);

        expect(hook.getCurrent().moreMenuItems.some((item) => item.id === SESSION_ACTION_SET_APPEARANCE_COLOR_ID)).toBe(false);
    });

    it('shows a colour inherited from the project quietly, and picking it gives the session its own colour', async () => {
        const onChange = vi.fn<(color: SessionAppearanceColor | null) => void>();
        const hook = await renderRowMenu({
            current: null,
            inherited: { kind: 'accent', key: 'orange' },
            customColors: [],
            theme: { colors: { accent: ACCENT_COLORS } },
            onChange,
        });

        const submenu = hook.getCurrent().moreMenuItems
            .find((item) => item.id === SESSION_ACTION_SET_APPEARANCE_COLOR_ID)!.submenu!.items;
        const orange = submenu.find((item) => item.swatch?.color === '#FFAA00')!;
        expect(orange.swatch).toMatchObject({ inherited: true });
        expect(orange.swatch?.checked).not.toBe(true);
        expect(orange.subtitle).toBeTruthy();
        expect(submenu.filter((item) => item.swatch?.inherited)).toHaveLength(1);
        expect(submenu.filter((item) => item.swatch?.empty)).toHaveLength(0);
        expect(submenu.some((item) => item.id === `${SESSION_ACTION_SET_APPEARANCE_COLOR_ID}:remove`)).toBe(false);

        await act(async () => {
            await hook.getCurrent().handleMoreMenuSelect(orange.id);
        });
        expect(onChange).toHaveBeenCalledWith({ kind: 'accent', key: 'orange' });
    });

    it('does not mark an inherited colour once the session has its own', async () => {
        const hook = await renderRowMenu({
            current: { kind: 'accent', key: 'red' },
            inherited: { kind: 'accent', key: 'orange' },
            customColors: [],
            theme: { colors: { accent: ACCENT_COLORS } },
            onChange: vi.fn(),
        });

        const submenu = hook.getCurrent().moreMenuItems
            .find((item) => item.id === SESSION_ACTION_SET_APPEARANCE_COLOR_ID)!.submenu!.items;
        expect(submenu.filter((item) => item.swatch?.inherited)).toHaveLength(0);
        expect(submenu.filter((item) => item.swatch?.checked).map((item) => item.swatch!.color)).toEqual(['#FF0000']);
    });
});
