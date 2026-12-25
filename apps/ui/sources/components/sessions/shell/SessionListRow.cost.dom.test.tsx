// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
installSessionShellCommonModuleMocks({
    reactNative: () => vi.importActual('react-native-web'),
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { navigate: vi.fn() } }).module,
});
// These runtime-bearing fixtures must load after the platform factory is configured.
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
vi.doUnmock('@/agents/registry/registryUiBehavior');
vi.doUnmock('@/hooks/session/useDraft');

const { makeMutable } = await import('react-native-reanimated');
const { createSessionFixture } = await import('@/dev/testkit');
const { createSessionItemRowViewModel } = await import('./sessionItemRowViewModelTestFixture');
const { SessionListRow } = await import('./sessionListRow');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');

const ignore = () => {};
const overlayShared = { overlayVisible: makeMutable(0), overlayKind: makeMutable<React.ComponentProps<typeof SessionListRow>['overlayShared']['overlayKind']['value']>(0), overlayTop: makeMutable(0),
    overlayHeight: makeMutable(0), overlayLeft: makeMutable(0), overlayRight: makeMutable(0), overlayDepth: makeMutable(0) };

/**
 * What one plain idle row of the Session list draws on the web. A scroll mounts dozens of rows a second and pays for
 * each element, so an element that only carries a style its parent or child could carry does not belong here.
 */
const PLAIN_ROW_ELEMENTS = 15;

describe('the cost of one Session list row', () => {
    let container: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;
    let previousState: ReturnType<typeof storage.getState>;
    let serverId: string;

    beforeEach(async () => {
        vi.stubGlobal('matchMedia', (query: string) => ({ media: query, addEventListener: ignore, removeEventListener: ignore,
            matches: query === '(pointer: fine)' || query === '(hover: hover)' }));
        previousState = storage.getState();
        await home.reset();
        serverId = await home.addHome({ name: 'Row Home', serverUrl: 'https://row-cost.test', accountId: 'u1' });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
        await home.reset();
        storage.setState(previousState, true);
    });

    async function renderRow(options: Readonly<{ latestMessage?: string; oneLine?: boolean }> = {}) {
        const session = createSessionFixture({ id: 'plain', serverId, active: true, presence: 1,
            metadata: { name: 'Plain row', host: 'dev', path: '/repo', flavor: 'claude' } });
        const model = createSessionItemRowViewModel({ session });
        await act(async () => root.render(
            <InjectedAuthProvider credentials={{ token: 'row-cost' }}>
                <SessionListRow session={session} serverId={serverId} selected={false} compact compactMinimal={options.oneLine === true}
                    rowViewModel={{ ...model, identityDisplay: 'agentLogo', activityAt: Date.now(), latestMessage: options.latestMessage ?? null } as typeof model}
                    treeLevel={1} sidebarRow
                    sessionKey="plain" treeRowId="plain" groupKey="group" reorderEnabled organizeMode={false}
                    onDragStart={() => null} onDropResult={ignore}
                    resolveDropResult={() => ({ result: { instruction: { kind: 'idle' }, visual: { kind: 'none' } }, geometry: { kind: 'none' } })}
                    onTogglePinnedSessionKey={ignore} onSetTagsSessionKey={null} onNativeContextMenuOpenChangeSessionKey={null}
                    isDragActive={false} isBeingDragged={false} overlayShared={overlayShared}
                    onRegisterTreeRowBounds={ignore} onUnregisterTreeRowBounds={ignore} />
            </InjectedAuthProvider>,
        ));
        return container.querySelector<HTMLElement>('button[data-testid^="session-list-item-"]')!;
    }

    it.each([false, true])('draws a plain idle row in few elements, with no menu, action or empty line mounted (one line: %s)', async (oneLine) => {
        const row = await renderRow({ oneLine });
        expect(row).not.toBeNull();
        expect(row.textContent).toContain('Plain row');
        expect(container.querySelector('[data-part="meta"]')).not.toBeNull();
        expect(container.querySelectorAll('*').length).toBeLessThanOrEqual(PLAIN_ROW_ELEMENTS);
        expect(container.querySelector('[data-testid$="-action"]')).toBeNull();
        expect(document.querySelector('[data-testid^="dropdown-option-"]')).toBeNull();
    });

    it('opens its menu on the first right click', async () => {
        const row = await renderRow();
        await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); });
        await vi.waitFor(() => expect(document.querySelector('[data-testid^="dropdown-option-"]')).not.toBeNull());
    });

    it('moves the row, not the picture, when a drag starts on its logo', async () => {
        const row = await renderRow();
        const logo = await vi.waitFor(() => { const image = row.querySelector('img'); expect(image).not.toBeNull(); return image!; });
        // A browser drags a picture by itself unless it is told not to; the drag then belongs to the nearest source around it.
        expect(logo.getAttribute('draggable')).toBe('false');
        expect(row.closest('[draggable="true"]')).not.toBeNull();
    });

    it('keeps the press target and the title mounted when a detail line comes and goes', async () => {
        const row = await renderRow();
        const title = row.querySelector('[data-part="title"]');
        expect(title).not.toBeNull();
        expect(await renderRow({ latestMessage: 'Done' })).toBe(row);
        expect(container.textContent).toContain('Done');
        expect(row.querySelector('[data-part="title"]')).toBe(title);
        expect(await renderRow()).toBe(row);
        expect(row.querySelector('[data-part="title"]')).toBe(title);
    });
});
