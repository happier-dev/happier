import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { createSessionListRenderableSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { SESSION_ROW_ACTION_GO_TO_PROJECT_ID } from './sessionRowActionMenuTypes';
import { useSessionRowActionMenu } from './useSessionRowActionMenu';

afterEach(standardCleanup);

function renderMenu(goToProject: { isAvailable: () => boolean; go: () => void }, menuOpen: boolean) {
    const target = createSessionActionTarget({ session: createSessionListRenderableSessionFixture({ id: 'row', metadata: null }),
        serverId: 'home', currentUserId: null, isConnected: false });
    return renderHook(() => useSessionRowActionMenu({ target, sessionName: 'Row', hideInactiveSessions: false, iconColor: '#000000',
        activeTags: [], knownTags: [], tagsEnabled: false, touchPrimaryPointer: false, setContextMenuOpen() {},
        openTagsMenuFromContext() {}, menuOpen, goToProject }));
}

it('offers the project only when the list shows its heading as the menu opens, and goes there', async () => {
    const go = vi.fn();
    const ids = (hook: Awaited<ReturnType<typeof renderMenu>>) => hook.getCurrent().moreMenuItems.map(item => item.id);

    expect(ids(await renderMenu({ isAvailable: () => false, go }, true))).not.toContain(SESSION_ROW_ACTION_GO_TO_PROJECT_ID);

    const isAvailable = vi.fn(() => true);
    await renderMenu({ isAvailable, go }, false);
    // A list of closed menus asks nothing.
    expect(isAvailable).not.toHaveBeenCalled();

    const open = await renderMenu({ isAvailable, go }, true);
    expect(ids(open)).toContain(SESSION_ROW_ACTION_GO_TO_PROJECT_ID);
    await act(async () => open.getCurrent().handleMoreMenuSelect(SESSION_ROW_ACTION_GO_TO_PROJECT_ID));
    expect(go).toHaveBeenCalledOnce();
});
