// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { storage } from '@/sync/domains/state/storage';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { machineScmCommitCreate } from '@/sync/ops/scm/machineScm';

import { WorkspaceSourceControlView } from './WorkspaceSourceControlView';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/hooks/workspaces/scm/useWorkspaceScmSnapshotController', () => ({
    useWorkspaceScmSnapshotController: () => ({ snapshot, loading: false, error: null, refresh }),
}));
vi.mock('@/sync/ops/scm/machineScm', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/scm/machineScm')>(),
    machineScmCommitCreate: (...args: Parameters<typeof commit>) => commit(...args),
}));

const scope = { serverId: 'selection-home', machineId: 'selection-machine', rootPath: '/repo' };
const paths = ['.local-password', 'archive.bin', 'README.md'];
const refresh = vi.fn(async () => {});
const commit = vi.fn<typeof machineScmCommitCreate>(async () => ({ success: true, commitSha: 'abc' }));
const snapshot: ScmWorkingSnapshot = {
    projectKey: 'selection',
    fetchedAt: 1,
    repo: { rootPath: scope.rootPath, isRepo: true, backendId: 'git', mode: '.git' },
    capabilities: { writeCommit: true } as ScmWorkingSnapshot['capabilities'],
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
    hasConflicts: false,
    entries: paths.map(path => ({
        path, previousPath: null, kind: 'untracked', includeStatus: '', pendingStatus: '?',
        hasIncludedDelta: false, hasPendingDelta: true,
        stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: path === 'archive.bin' },
    })),
    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: paths.length, includedAdded: 0, includedRemoved: 0, pendingAdded: paths.length, pendingRemoved: 0 },
};

afterEach(() => {
    storage.getState().clearWorkspaceScmCommitSelectionPaths(scope);
    storage.getState().clearWorkspaceScmCommitSelectionPatches(scope);
    commit.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it.each(['whole files', 'lines first', 'whole file first', 'all matching rows'] as const)('commits the mounted selection with %s', async order => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // jsdom supplies no layout. Give the real virtualizer a measurable viewport and cells.
    const size = (element: HTMLElement) => element.style.overflow.includes('auto') ? 400 : 36;
    const rect = (element: HTMLElement) => new DOMRect(0, 0, 600, size(element));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rect(this); });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return size(this); });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(element: Element) { observers.set(element, this.callback); }
        unobserve(element: Element) { observers.delete(element); }
        disconnect() {
            for (const [element, callback] of observers) if (callback === this.callback) observers.delete(element);
        }
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const button = (label: string) => Array.from(container.querySelectorAll<HTMLElement>('[role="button"], button'))
        .find(element => (element.getAttribute('aria-label') ?? element.textContent) === label);
    const click = async (target: HTMLElement | null | undefined) => {
        expect(target).toBeTruthy();
        await act(async () => { target!.click(); });
    };
    const checkbox = (path: string) => byId(`scm-commit-selection-toggle-${path}`);

    try {
        await act(async () => root.render(<WorkspaceSourceControlView {...scope} onOpenFile={() => {}} />));
        await act(async () => {
            for (const [element, callback] of observers) {
                callback([{ target: element, contentRect: rect(element as HTMLElement) } as ResizeObserverEntry], {} as ResizeObserver);
            }
        });
        expect(byId('scm-change-row-container:.local-password')).toBeTruthy();
        await click(byId('scm-commit-enter-selection'));
        const lineSelection = {
            path: 'README.md',
            patch: 'diff --git a/README.md b/README.md\n--- /dev/null\n+++ b/README.md\n@@ -0,0 +1 @@\n+Selected line\n',
        };
        const selectLines = () => act(async () => {
            storage.getState().upsertWorkspaceScmCommitSelectionPatch(scope, lineSelection);
        });
        const hiddenLineSelection = {
            path: '.local-password',
            patch: 'diff --git a/.local-password b/.local-password\n--- /dev/null\n+++ b/.local-password\n@@ -0,0 +1 @@\n+Selected line\n',
        };
        if (order === 'all matching rows') {
            await selectLines();
            await act(async () => {
                storage.getState().upsertWorkspaceScmCommitSelectionPatch(scope, hiddenLineSelection);
            });
            const search = container.querySelector<HTMLInputElement>('input');
            expect(search).not.toBeNull();
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'e');
                search!.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(checkbox('.local-password')).toBeNull();
            await click(button('All'));
            expect.soft(storage.getState().getWorkspaceScmCommitSelectionPaths(scope)).toEqual(['archive.bin', 'README.md']);
            expect.soft(storage.getState().getWorkspaceScmCommitSelectionPatches(scope)).toEqual([hiddenLineSelection]);
        } else if (order === 'whole files') {
            await click(button('All'));
            expect(checkbox('.local-password')?.getAttribute('aria-checked')).toBe('true');
            await click(checkbox('.local-password'));
        } else {
            if (order === 'lines first') await selectLines();
            await click(checkbox('archive.bin'));
            if (order === 'whole file first') await selectLines();
        }
        if (order !== 'all matching rows') {
            expect(checkbox('.local-password')?.getAttribute('aria-checked')).toBe('false');
            expect(byId('scm-commit-selection-summary')?.textContent).toContain('2 files selected');
        }
        const visiblePaths = paths.filter(path => checkbox(path)?.getAttribute('aria-checked') === 'true');
        const message = byId('scm-commit-message') as HTMLTextAreaElement;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(message, 'Keep the journal files');
            message.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await click(button('Commit'));
        const isBulkSelection = order === 'whole files' || order === 'all matching rows';
        const expectedPatches = order === 'all matching rows' ? [hiddenLineSelection] : [lineSelection];
        expect(commit).toHaveBeenCalledWith(scope.machineId, {
            cwd: scope.rootPath, message: 'Keep the journal files',
            scope: { kind: 'paths', include: isBulkSelection ? ['archive.bin', 'README.md'] : ['archive.bin'] },
            ...(order === 'whole files' ? {} : { patches: expectedPatches }),
        }, expect.anything());
        expect(visiblePaths).toEqual(['archive.bin', 'README.md']);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
