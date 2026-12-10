// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installWebLockManagerMock, type WebLockManagerMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { ArtifactFolderTree } from './ArtifactFolderTree';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { ModalProvider } from '@/modal';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import type { EntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropTypes';

const navigation = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        ScrollView: 'ScrollView',
        TextInput: 'TextInput',
        Platform: { OS: 'web', select: ({ web, default: fallback }: { web?: unknown; default?: unknown }) => web ?? fallback },
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/utils/web/reactDomCjs', () => {
    const portal = { createPortal: (children: React.ReactNode) => children };
    return { requireReactDOM: () => portal, preloadReactDOM: async () => portal };
});
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let webLocks: WebLockManagerMockHandle | undefined;
let homeCount = 0;

beforeEach(() => {
    webLocks = installWebLockManagerMock();
});

afterEach(async () => {
    vi.restoreAllMocks();
    standardCleanup();
    resetPromptLibraryCatalogEngineForTests();
    resetPromptLibraryCatalogSnapshotsForTests();
    await fixture?.dispose();
    fixture = undefined;
    webLocks?.restore();
    webLocks = undefined;
});

function RuntimeProbe(props: Readonly<{ onRuntime: (runtime: EntityDragDropRuntime) => void }>) {
    const runtime = useEntityDragDropRuntime();
    props.onRuntime(runtime);
    return null;
}

describe('W69 ArtifactFolderTree cost contracts', () => {
    it('builds empty expanded folder placeholders in O(N) without Array.prototype.splice and registers passive capture scroll listener on carry', async () => {
        const folders = Array.from({ length: 80 }, (_, i) => ({
            id: `folder-${String(i).padStart(3, '0')}`,
            name: `Folder ${String(i).padStart(3, '0')}`,
            parentId: null,
        }));
        const boundary = createPromptLibraryCatalogBoundary({
            records: [{ key: 'folders', value: { v: 1, folders } }],
            revision: 1,
        });
        fixture = await createPlainArtifactHomeFixture(`https://w69-folders-${++homeCount}.test`, {
            handleRequest: async (path, init) => boundary.handle(path, init),
        });

        let capturedRuntime: EntityDragDropRuntime | null = null;
        let folderRowSplices = 0;
        const origSplice = Array.prototype.splice;
        vi.spyOn(Array.prototype, 'splice').mockImplementation(function (this: unknown[], ...args: unknown[]) {
            const first = this[0] as { kind?: unknown; key?: unknown } | undefined;
            if (first && (first.kind === 'branch' || first.kind === 'leaf') && typeof first.key === 'string' && first.key.startsWith('folder:')) {
                folderRowSplices += 1;
            }
            return origSplice.apply(this, args as [number, number, ...unknown[]]);
        });
        const addSpy = vi.spyOn(window, 'addEventListener');

        const screen = await renderScreen(
            <ModalProvider>
                <CoreCollectionScope>
                    <RuntimeProbe onRuntime={(rt) => { capturedRuntime = rt; }} />
                    <ArtifactFolderTree
                        testID="w69-folders"
                        accessibilityLabel="Folders"
                        filter={{ query: '', kind: 'all', sort: 'title_asc' }}
                        onOpenArtifact={() => {}}
                    />
                </CoreCollectionScope>
            </ModalProvider>,
        );

        await vi.waitFor(() => {
            expect(screen.findByTestId('w69-folders:row:folder:folder-000')).toBeTruthy();
        });

        // Expanding 80 empty folders must not invoke Array.prototype.splice on the folder row list.
        expect(folderRowSplices).toBe(0);

        // Starting a drag carry must register a passive capture scroll listener on window.
        expect(capturedRuntime).not.toBeNull();
        const rt = capturedRuntime!;
        const carryingSnapshot = {
            ...rt.getSnapshot(),
            phase: 'carrying' as const,
        };
        addSpy.mockClear();
        vi.spyOn(rt, 'getSnapshot').mockReturnValue(carryingSnapshot);

        // Mount a second tree while carrying so the runtime subscription attaches the scroll listener.
        await renderScreen(
            <ModalProvider>
                <CoreCollectionScope>
                    <ArtifactFolderTree
                        testID="w69-folders-carry"
                        accessibilityLabel="Folders carry"
                        filter={{ query: '', kind: 'all', sort: 'title_asc' }}
                        onOpenArtifact={() => {}}
                    />
                </CoreCollectionScope>
            </ModalProvider>,
        );
        const scrollCalls = addSpy.mock.calls.filter(([type]) => type === 'scroll');
        expect(scrollCalls.length).toBeGreaterThanOrEqual(1);
        for (const call of scrollCalls) {
            expect(call[2]).toEqual(expect.objectContaining({ capture: true, passive: true }));
        }
    });
});
