import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import type { TreeDropResult } from '@/components/ui/treeDragDrop';
import type { SessionListTreeDropResult } from '../drop-resolution/sessionListTreeTypes';

import { useSessionListA11yAnnouncements } from './useSessionListA11yAnnouncements';

const announceForAccessibilitySpy = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'ios' },
        AccessibilityInfo: {
            announceForAccessibility: announceForAccessibilitySpy,
        },
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key, params) => {
            const serialized = params ? `:${JSON.stringify(params)}` : '';
            return `${key}${serialized}`;
        },
    });
});

describe('useSessionListA11yAnnouncements', () => {
    it('announces pickup and successful move outcomes through the native announcer', async () => {
        announceForAccessibilitySpy.mockClear();
        const hook = await renderHook(() => useSessionListA11yAnnouncements());

        hook.getCurrent().announcePickedUp({ label: 'Planning' });
        hook.getCurrent().announceDropResult({
            label: 'Planning',
            destinationLabel: 'Workspace root',
            result: {
                instruction: {
                    kind: 'move-to-root',
                    containerId: 'workspace-a',
                    rootId: 'workspace-a',
                    depth: 0,
                },
                visual: { kind: 'outline', targetId: 'workspace-a' },
            },
        });

        expect(announceForAccessibilitySpy).toHaveBeenNthCalledWith(
            1,
            expect.stringContaining('sessionsList.dragA11yPickedUp'),
        );
        expect(announceForAccessibilitySpy).toHaveBeenNthCalledWith(
            2,
            expect.stringContaining('sessionsList.dragA11yDroppedRoot'),
        );
    });

    it('says where a keyboard move landed once it is applied, and nothing when it was not', async () => {
        const hook = await renderHook(() => useSessionListA11yAnnouncements());
        const effect = { actionId: 'session.folder.set', input: {}, preview: { verb: 'Move to Relay', target: 'Relay' } };
        announceForAccessibilitySpy.mockClear();
        await hook.getCurrent().announceStagedDropAfterCommit(Promise.resolve(false), { label: 'Planning', effect });
        expect(announceForAccessibilitySpy).not.toHaveBeenCalled();
        await hook.getCurrent().announceStagedDropAfterCommit(Promise.resolve(true), { label: 'Planning', effect });
        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
            'sessionsList.dragA11yDroppedNest:{"item":"Planning","destination":"Relay"}');
        await hook.getCurrent().announceStagedDropAfterCommit(Promise.resolve(true), { label: 'Planning',
            effect: { ...effect, preview: { verb: 'Back to project', target: 'Back to project' } } });
        expect(announceForAccessibilitySpy).toHaveBeenLastCalledWith('Planning. Back to project');
    });

    it('announces blocked reasons using the session-list blocked translation branch', async () => {
        announceForAccessibilitySpy.mockClear();
        const hook = await renderHook(() => useSessionListA11yAnnouncements());
        const blockedResult: TreeDropResult = {
            instruction: { kind: 'blocked', reason: 'descendant-cycle' },
            visual: { kind: 'none' },
        };

        hook.getCurrent().announceDropResult({
            label: 'Planning',
            destinationLabel: 'Planning child',
            result: blockedResult,
        });

        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
            expect.stringContaining('sessionsList.dragA11yBlocked'),
        );
        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
            expect.stringContaining('sessionsList.dragA11yBlockedDescendantCycle'),
        );
    });

    it('announces a successful move only after its organization commit succeeds', async () => {
        announceForAccessibilitySpy.mockClear();
        let resolveCommit!: (succeeded: boolean) => void;
        const committed = new Promise<boolean>((resolve) => {
            resolveCommit = resolve;
        });
        const hook = await renderHook(() => useSessionListA11yAnnouncements());
        const announcement = {
            label: 'Planning',
            destinationLabel: 'Workspace root',
            result: {
                instruction: {
                    kind: 'move-to-root' as const,
                    containerId: 'workspace-a',
                    rootId: 'workspace-a',
                    depth: 0,
                },
                visual: { kind: 'outline' as const, targetId: 'workspace-a' },
            },
        };

        const announcementComplete = hook.getCurrent().announceDropResultAfterCommit(committed, announcement);
        expect(announceForAccessibilitySpy).not.toHaveBeenCalled();
        resolveCommit(true);
        await announcementComplete;

        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
            expect.stringContaining('sessionsList.dragA11yDroppedRoot'),
        );
    });

    it('does not announce success when the organization commit fails', async () => {
        announceForAccessibilitySpy.mockClear();
        const hook = await renderHook(() => useSessionListA11yAnnouncements());

        await hook.getCurrent().announceDropResultAfterCommit(Promise.resolve(false), {
            label: 'Planning',
            destinationLabel: 'Workspace root',
            result: {
                instruction: {
                    kind: 'move-to-root',
                    containerId: 'workspace-a',
                    rootId: 'workspace-a',
                    depth: 0,
                },
                visual: { kind: 'outline', targetId: 'workspace-a' },
            },
        });

        expect(announceForAccessibilitySpy).not.toHaveBeenCalled();
    });

    it('announces session-list eligibility block reasons instead of the generic tree reason', async () => {
        announceForAccessibilitySpy.mockClear();
        const hook = await renderHook(() => useSessionListA11yAnnouncements());
        const blockedResult: SessionListTreeDropResult = {
            instruction: {
                kind: 'blocked',
                reason: 'workspace-scope-mismatch',
            },
            sessionListBlockReason: 'feature-disabled',
            visual: { kind: 'none' },
        };

        hook.getCurrent().announceDropResult({
            label: 'External session',
            result: blockedResult,
        });

        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
            expect.stringContaining('sessionsList.dragA11yBlockedFeatureDisabled'),
        );
    });

    it('announces selection count changes through the native announcer', async () => {
        announceForAccessibilitySpy.mockClear();
        const hook = await renderHook(() => useSessionListA11yAnnouncements());

        hook.getCurrent().announceSelectionCount({ count: 3 });

        expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
            'sessionsList.selectionA11ySelectedCount:{"count":3}',
        );
    });
});
