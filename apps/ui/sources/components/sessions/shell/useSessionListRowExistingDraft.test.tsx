import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit';
import {
    captureSessionDraftCurrentness,
    configureSessionDraftRepository,
    getExistingSessionDraftProjection,
    holdSubmittedComposerDraft,
    resetSessionDraftRepositoryForTests,
    writeExistingSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { useSessionListRowDraftPreview, useSessionListRowExistingDraft } from './useSessionListRowExistingDraft';

const activeScope = { serverId: 'server-row-drafts', accountId: 'account-row-drafts' };
type RowProps = Readonly<{ serverId?: string }>;

/** The list surface's data demand, switched the way a covering page and Back switch it. */
function createSurfaceGate(initial: boolean) {
    let active = initial;
    const listeners = new Set<() => void>();
    return {
        signal: { get: () => active, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
        set: (next: boolean) => { active = next; for (const listener of [...listeners]) listener(); },
    };
}

function type(text: string): void {
    writeExistingSessionDraft({ scope: activeScope, sessionId: 'session-row', patch: { text }, materializationIntent: 'userEdit' });
}

describe('useSessionListRowExistingDraft', () => {
    afterEach(() => {
        resetSessionDraftRepositoryForTests();
    });

    it('follows the row draft live, drops it when unlisted, and freezes while the surface is inactive', async () => {
        const surface = createSurfaceGate(true);
        let renders = 0;
        const hook = await renderHook<{ draft: ReturnType<typeof useSessionListRowExistingDraft>['draft']; preview: string }, RowProps>((props) => {
            const row = useSessionListRowExistingDraft({
                activeScope,
                serverId: props.serverId ?? activeScope.serverId,
                sessionId: 'session-row',
                gate: surface.signal,
            });
            renders += 1;
            return { draft: row.draft, preview: useSessionListRowDraftPreview(row.preview) };
        }, { initialProps: {} });

        expect(hook.getCurrent().draft).toBeNull();
        await act(async () => { type('hello'); });
        expect(hook.getCurrent().preview).toBe('hello');
        const draft = hook.getCurrent().draft;
        expect(draft).toEqual({ hasPreview: true });
        await act(async () => { type('hello there'); });
        expect(hook.getCurrent().preview).toBe('hello there');
        // A key changes the preview text, not the row's structure: the row's draft facts keep their identity.
        expect(hook.getCurrent().draft).toBe(draft);

        // A cover and a Back with nothing changed meanwhile render nothing.
        const rendersBefore = renders;
        await act(async () => { surface.set(false); });
        await act(async () => { surface.set(true); });
        expect(renders - rendersBefore).toBe(0);

        await act(async () => { surface.set(false); });
        await act(async () => { type('typed behind a pushed screen'); });
        expect(hook.getCurrent().preview).toBe('hello there');
        await act(async () => { surface.set(true); });
        expect(hook.getCurrent().preview).toBe('typed behind a pushed screen');

        await act(async () => { type(''); });
        expect(hook.getCurrent().draft).toBeNull();

        await act(async () => { type('another Home'); });
        await hook.rerender({ serverId: 'server-elsewhere' });
        expect(hook.getCurrent().draft).toBeNull();
        await hook.unmount();
    });

    it('keeps the row draft when only its sync status changes', async () => {
        configureSessionDraftRepository({ syncEnabled: false });
        type('hello');
        let renders = 0;
        const live = createSurfaceGate(true).signal;
        const hook = await renderHook(() => {
            renders += 1;
            return useSessionListRowExistingDraft({
                activeScope, serverId: activeScope.serverId, sessionId: 'session-row', gate: live,
            }).draft;
        }, { initialProps: {} });
        const draft = hook.getCurrent();
        const rendersBefore = renders;
        // The next edit is the first one waiting for a remote flush: the draft turns pending.
        // The Home boundary is never reached: a local edit only marks the draft as waiting for it.
        const unreached = () => Promise.reject(new Error('no remote flush in this test'));
        configureSessionDraftRepository({ scope: activeScope, syncEnabled: true, transport: { read: unreached, list: unreached, mutate: unreached } });
        await act(async () => { type('hello!'); });
        expect(getExistingSessionDraftProjection(activeScope, 'session-row')?.status).toBe('pending');
        expect(hook.getCurrent()).toBe(draft);
        expect(renders - rendersBefore).toBe(0);
        await hook.unmount();
    });

    it('reads the current draft once for a row whose first render is inactive', async () => {
        type('drafted before the row mounted');
        const inactive = createSurfaceGate(false).signal;
        const hook = await renderHook(() => {
            const row = useSessionListRowExistingDraft({
                activeScope,
                serverId: activeScope.serverId,
                sessionId: 'session-row',
                gate: inactive,
            });
            return { draft: row.draft, preview: useSessionListRowDraftPreview(row.preview) };
        }, { initialProps: {} });

        expect(hook.getCurrent().draft?.hasPreview).toBe(true);
        expect(hook.getCurrent().preview).toBe('drafted before the row mounted');
        await hook.unmount();
    });

    it('clears the row draft cleanly when composer Send holds the submitted draft', async () => {
        const surface = createSurfaceGate(true);
        const hook = await renderHook(() => {
            const row = useSessionListRowExistingDraft({
                activeScope,
                serverId: activeScope.serverId,
                sessionId: 'session-row',
                gate: surface.signal,
            });
            return { draft: row.draft, preview: useSessionListRowDraftPreview(row.preview) };
        }, { initialProps: {} });

        await act(async () => { type('hello send'); });
        expect(hook.getCurrent().draft).toEqual({ hasPreview: true });
        expect(hook.getCurrent().preview).toBe('hello send');

        const currentness = captureSessionDraftCurrentness({
            scope: activeScope,
            address: { kind: 'session', sessionId: 'session-row' },
        });
        expect(currentness).not.toBeNull();
        await act(async () => {
            expect(holdSubmittedComposerDraft({
                scope: activeScope,
                address: { kind: 'session', sessionId: 'session-row' },
                currentness: currentness!,
                localId: 'local-send-1',
            })).toBe(true);
        });
        expect(hook.getCurrent().draft).toBeNull();
        expect(hook.getCurrent().preview).toBe('');
        await hook.unmount();
    });
});
