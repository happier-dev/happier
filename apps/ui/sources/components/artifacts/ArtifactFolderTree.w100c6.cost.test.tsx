// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installWebLockManagerMock, type WebLockManagerMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { ModalProvider } from '@/modal';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { EntityDragDropLayerProvider } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { ArtifactFolderTree } from './ArtifactFolderTree';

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

const FOLDER_COUNT = 15;
const ROW_HEIGHT = 40;
const ROW_COUNT = FOLDER_COUNT * 2; // R = 30 rows (15 folders + 15 artifacts)
const TEST_ID = 'w100c6-folders';

type MockDomNode = Readonly<{
    getBoundingClientRect: ReturnType<typeof vi.fn>;
    addEventListener: () => void;
    removeEventListener: () => void;
    setAttribute: () => void;
}>;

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

function extractRowKeyFromChildren(children: unknown): string | null {
    const first = Array.isArray(children) ? children[0] : children;
    if (!first || typeof first !== 'object' || !('props' in first)) return null;
    const testID = (first as { props?: { testID?: unknown } }).props?.testID;
    const prefix = `${TEST_ID}:row:`;
    if (typeof testID === 'string' && testID.startsWith(prefix)) {
        return testID.slice(prefix.length);
    }
    return null;
}

function readAdmittedFolderId(runtime: ReturnType<typeof createEntityDragDropRuntime>): string | null | undefined {
    const admission = runtime.getSnapshot().admission;
    if (!admission || admission.status !== 'allowed') return undefined;
    const input = admission.effect.input as Record<string, unknown> | undefined;
    if (!input) return undefined;
    const target = runtime.getSnapshot().item?.kind === 'artifact-folder' ? input.parentId : input.folderId;
    return typeof target === 'string' ? target : target === null ? null : undefined;
}

async function mountTreeWith30Rows() {
    const folders = Array.from({ length: FOLDER_COUNT }, (_, i) => ({
        id: `folder-${String(i).padStart(3, '0')}`,
        name: `Folder ${String(i).padStart(3, '0')}`,
        parentId: null,
    }));
    const artifactHeadersById: Record<string, { folderId: string }> = {};
    const artifacts: DecryptedArtifact[] = [];
    const orderedKeys: string[] = [];

    for (let i = 0; i < FOLDER_COUNT; i += 1) {
        const suffix = String(i).padStart(3, '0');
        const folderId = `folder-${suffix}`;
        const artifactId = `art-${suffix}`;
        artifactHeadersById[artifactId] = { folderId };
        orderedKeys.push(`folder:${folderId}`, `artifact:${artifactId}`);
        artifacts.push({
            id: artifactId,
            title: `Artifact ${suffix}`,
            isDecrypted: true,
            header: { title: `Artifact ${suffix}` },
            headerVersion: 1,
            bodyVersion: 1,
            seq: 1,
            body: `Body ${suffix}`,
            createdAt: 1,
            updatedAt: 1,
            access: 'owner',
            storageMode: 'plain',
        });
    }

    const boundary = createPromptLibraryCatalogBoundary({
        records: [{ key: 'folders', value: { v: 1, folders, artifactHeadersById } }],
        revision: 1,
    });
    fixture = await createPlainArtifactHomeFixture(`https://w100c6-folders-${++homeCount}.test`, {
        handleRequest: async (path, init) => boundary.handle(path, init),
    });

    const runtime = createEntityDragDropRuntime();
    let scrollOffsetY = 0;

    const hostRectSpy = vi.fn(() => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 400,
        height: ROW_COUNT * ROW_HEIGHT,
        right: 400,
        bottom: ROW_COUNT * ROW_HEIGHT,
    }));
    const hostNode: MockDomNode = {
        getBoundingClientRect: hostRectSpy,
        addEventListener: () => {},
        removeEventListener: () => {},
        setAttribute: () => {},
    };
    const rootZoneRectSpy = vi.fn(() => ({
        x: 0,
        y: ROW_COUNT * ROW_HEIGHT + 8 - scrollOffsetY,
        left: 0,
        top: ROW_COUNT * ROW_HEIGHT + 8 - scrollOffsetY,
        width: 400,
        height: 36,
        right: 400,
        bottom: ROW_COUNT * ROW_HEIGHT + 44 - scrollOffsetY,
    }));
    const rootZoneNode: MockDomNode = {
        getBoundingClientRect: rootZoneRectSpy,
        addEventListener: () => {},
        removeEventListener: () => {},
        setAttribute: () => {},
    };

    const rowRectSpies = new Map<string, ReturnType<typeof vi.fn>>();
    const rowNodes = new Map<string, MockDomNode>();
    for (let index = 0; index < orderedKeys.length; index += 1) {
        const key = orderedKeys[index]!;
        const spy = vi.fn(() => {
            const top = index * ROW_HEIGHT - scrollOffsetY;
            return {
                x: 0,
                y: top,
                left: 0,
                top,
                width: 400,
                height: ROW_HEIGHT,
                right: 400,
                bottom: top + ROW_HEIGHT,
            };
        });
        rowRectSpies.set(key, spy);
        rowNodes.set(key, {
            getBoundingClientRect: spy,
            addEventListener: () => {},
            removeEventListener: () => {},
            setAttribute: () => {},
        });
    }

    const screen = await renderScreen(
        <ModalProvider>
            <CoreCollectionScope>
                <EntityDragDropLayerProvider layer={0} runtime={runtime}>
                    <ArtifactFolderTree
                        testID={TEST_ID}
                        accessibilityLabel="Folders"
                        artifacts={artifacts}
                        filter={{ query: '', kind: 'all', sort: 'title_asc' }}
                        onOpenArtifact={() => {}}
                    />
                </EntityDragDropLayerProvider>
            </CoreCollectionScope>
        </ModalProvider>,
        {
            createNodeMock: (el) => {
                const props = el.props as { testID?: unknown; children?: unknown } | null;
                if (props?.testID === `${TEST_ID}:sheet`) return hostNode;
                if (props?.testID === `${TEST_ID}:rootZone`) return rootZoneNode;
                const rowKey = extractRowKeyFromChildren(props?.children);
                if (rowKey && rowNodes.has(rowKey)) return rowNodes.get(rowKey)!;
                return null;
            },
        },
    );

    await vi.waitFor(() => {
        expect(screen.findByTestId(`${TEST_ID}:row:folder:folder-000`)).toBeTruthy();
        expect(screen.findByTestId(`${TEST_ID}:row:artifact:art-014`)).toBeTruthy();
    });

    const sourceKey = 'artifact:art-000';
    const sourceRectSpy = rowRectSpies.get(sourceKey)!;
    const sumRowRectCalls = () => {
        let total = 0;
        for (const spy of rowRectSpies.values()) total += spy.mock.calls.length;
        return total;
    };
    const clearAllSpies = () => {
        hostRectSpy.mockClear();
        rootZoneRectSpy.mockClear();
        for (const spy of rowRectSpies.values()) spy.mockClear();
    };

    return {
        screen,
        runtime,
        boundary,
        hostRectSpy,
        sourceRectSpy,
        rowRectSpies,
        sumRowRectCalls,
        clearAllSpies,
        setScrollOffsetY: (next: number) => {
            scrollOffsetY = next;
        },
    };
}

describe('W100C-6 ArtifactFolderTree DnD bounds caching & parity', () => {
    it('eliminates per-frame getBoundingClientRect reflows across 60 steady pointer moves while preserving exact drop target admission parity', async () => {
        const harness = await mountTreeWith30Rows();
        const { screen, runtime, hostRectSpy, sourceRectSpy, sumRowRectCalls, clearAllSpies } = harness;

        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => {
            carry = runtime.begin('artifact:art-000', 'pointer')!;
        });
        expect(carry).toBeTruthy();

        // The first pointer position reveals the root zone and changes the tree's bounds.
        await act(async () => {
            carry.move({ x: 120, y: 100 });
        });
        expect(screen.findByTestId(`${TEST_ID}:rootZone`)).toBeTruthy();
        clearAllSpies();

        // Warm the settled geometry after the root zone has mounted.
        await act(async () => {
            carry.move({ x: 120, y: 100 });
        });
        expect(readAdmittedFolderId(runtime)).toBe('folder-001');
        const warmHostCalls = hostRectSpy.mock.calls.length;
        const warmSourceCalls = sourceRectSpy.mock.calls.length;
        const warmTotalCalls = warmHostCalls + sumRowRectCalls();

        // Now execute 60 steady pointer move frames sweeping across all remaining folders (folder-001..folder-014).
        clearAllSpies();
        const sampledTargets: Record<string, string | null | undefined> = {};
        await act(async () => {
            for (let frame = 0; frame < 60; frame += 1) {
                const folderIndex = 1 + (frame % (FOLDER_COUNT - 1));
                const rowIndex = folderIndex * 2;
                const y = rowIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
                carry.move({ x: 120 + (frame % 7), y });
                if (frame === 0) sampledTargets.folder001 = readAdmittedFolderId(runtime);
                if (frame === 6) sampledTargets.folder007 = readAdmittedFolderId(runtime);
                if (frame === 13) sampledTargets.folder014 = readAdmittedFolderId(runtime);
            }
        });

        const steadyHostCalls = hostRectSpy.mock.calls.length;
        const steadySourceCalls = sourceRectSpy.mock.calls.length;
        const steadyHostAndSourceCalls = steadyHostCalls + steadySourceCalls;
        const steadyAllNodesCalls = steadyHostCalls + sumRowRectCalls();

        console.log('[W100C-6 METRICS]', JSON.stringify({
            rows: ROW_COUNT,
            warmHostCalls,
            warmSourceCalls,
            warmTotalCalls,
            steadyFrames: 60,
            steadyHostCalls,
            steadySourceCalls,
            steadyHostAndSourceCalls,
            steadyAllNodesCalls,
            sampledTargets,
        }));

        // Exact drop-target hit-testing parity across swept rows.
        expect(sampledTargets).toEqual({
            folder001: 'folder-001',
            folder007: 'folder-007',
            folder014: 'folder-014',
        });

        // Cost contract: on pristine HEAD, 60 steady carry.move() frames fire 120+ getBoundingClientRect() calls
        // (60 on hostNode drop target + 60 on RowHost drag source). With canonical useDragSessionWindowBounds
        // + useDragSessionBoundsEpoch, steady pointer moves incur <= 2 (0) forced reflow reads.
        expect(warmHostCalls).toBeLessThanOrEqual(1);
        expect(steadyHostCalls).toBe(0);
        expect(steadySourceCalls).toBe(0);
        expect(steadyHostAndSourceCalls).toBeLessThanOrEqual(2);
        expect(steadyAllNodesCalls).toBeLessThanOrEqual(2);

        await act(async () => {
            carry.cancel('gesture-cancelled');
        });
    });

    it('invalidates cached bounds on mid-drag scroll and resize events and updates hit-tested drop target accurately', async () => {
        const harness = await mountTreeWith30Rows();
        const { runtime, hostRectSpy, sourceRectSpy, sumRowRectCalls, clearAllSpies, setScrollOffsetY } = harness;

        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => {
            carry = runtime.begin('artifact:art-000', 'pointer')!;
            carry.move({ x: 120, y: 100 });
        });
        expect(readAdmittedFolderId(runtime)).toBe('folder-001');

        // 1. Mid-drag scroll shifts folder-003 (row 6: y=240..280) up by 160px into y=80..120.
        clearAllSpies();
        setScrollOffsetY(160);
        await act(async () => {
            window.dispatchEvent(new Event('scroll'));
            carry.move({ x: 120, y: 100 });
        });

        const afterScrollHostCalls = hostRectSpy.mock.calls.length;
        const afterScrollSourceCalls = sourceRectSpy.mock.calls.length;
        const afterScrollRowCalls = sumRowRectCalls();
        const afterScrollTarget = readAdmittedFolderId(runtime);

        expect(afterScrollHostCalls).toBeGreaterThanOrEqual(1);
        expect(afterScrollSourceCalls).toBeGreaterThanOrEqual(1);
        expect(afterScrollRowCalls).toBeGreaterThanOrEqual(ROW_COUNT);
        expect(afterScrollTarget).toBe('folder-003');

        // 2. Mid-drag resize shifts folder-005 (row 10: y=400..440) up by 320px into y=80..120.
        clearAllSpies();
        setScrollOffsetY(320);
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            carry.move({ x: 120, y: 100 });
        });

        const afterResizeHostCalls = hostRectSpy.mock.calls.length;
        const afterResizeSourceCalls = sourceRectSpy.mock.calls.length;
        const afterResizeRowCalls = sumRowRectCalls();
        const afterResizeTarget = readAdmittedFolderId(runtime);

        expect(afterResizeHostCalls).toBeGreaterThanOrEqual(1);
        expect(afterResizeSourceCalls).toBeGreaterThanOrEqual(1);
        expect(afterResizeRowCalls).toBeGreaterThanOrEqual(ROW_COUNT);
        expect(afterResizeTarget).toBe('folder-005');

        // 3. Subsequent 10 steady pointer moves in the new epoch remain cached (0 additional reads).
        clearAllSpies();
        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                carry.move({ x: 120 + i, y: 100 });
            }
        });
        expect(hostRectSpy.mock.calls.length).toBe(0);
        expect(sourceRectSpy.mock.calls.length).toBe(0);
        expect(sumRowRectCalls()).toBe(0);
        expect(readAdmittedFolderId(runtime)).toBe('folder-005');

        console.log('[W100C-6 EPOCH PARITY]', JSON.stringify({
            afterScrollHostCalls,
            afterScrollSourceCalls,
            afterScrollRowCalls,
            afterScrollTarget,
            afterResizeHostCalls,
            afterResizeSourceCalls,
            afterResizeRowCalls,
            afterResizeTarget,
        }));

        await act(async () => {
            carry.cancel('gesture-cancelled');
        });
    });

    it('re-measures fresh bounds on carry.release() before committing a folder move', async () => {
        const harness = await mountTreeWith30Rows();
        const { runtime, boundary, hostRectSpy, sumRowRectCalls, clearAllSpies, setScrollOffsetY } = harness;

        let carry!: NonNullable<ReturnType<typeof runtime.begin>>;
        await act(async () => {
            carry = runtime.begin('folder:folder-000', 'pointer')!;
            carry.move({ x: 120, y: 100 });
        });
        expect(readAdmittedFolderId(runtime)).toBe('folder-001');

        // Shift layout right before release without dispatching scroll/resize:
        // folder-007 (row 14: y=560..600) moves up by 480px into y=80..120.
        clearAllSpies();
        setScrollOffsetY(480);

        let outcome: Awaited<ReturnType<typeof carry.release>> = null;
        await act(async () => {
            outcome = await carry.release();
        });

        expect(hostRectSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(sumRowRectCalls()).toBeGreaterThanOrEqual(ROW_COUNT);
        expect(outcome).toEqual({ status: 'applied' });

        const saved = boundary.read('folders');
        expect(saved.key).toBe('folders');
        if (saved.key === 'folders') {
            expect(saved.value.folders.find((folder) => folder.id === 'folder-000')?.parentId).toBe('folder-007');
        }
    });
});
