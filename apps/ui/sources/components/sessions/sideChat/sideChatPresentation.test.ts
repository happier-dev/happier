import { describe, expect, it } from 'vitest';

import { createSideChatPresentation, isSideChatOverlayPresented } from './sideChatPresentation';

const home = 'home';
const a = { serverId: home, sessionId: 'session-a' };
const b = { serverId: home, sessionId: 'session-b' };
const c = { serverId: home, sessionId: 'session-c' };

describe('Side Chat presentation', () => {
    it('admits only a resolved and claimed exact Session, then focuses it locally', async () => {
        const presentation = createSideChatPresentation(home, true);
        let missing: string | null = 'not_found';
        let claimAllowed = false;
        const open = () => presentation.openExisting(a, undefined, {
            isCurrent: () => true,
            resolve: async () => missing,
            claim: async () => claimAllowed ? { status: 'applied' } : { status: 'unavailable', reason: 'route_claim_unavailable' },
        });
        expect(await open()).toEqual({ status: 'unavailable', reason: 'not_found' });
        missing = null;
        expect(await open()).toEqual({ status: 'unavailable', reason: 'route_claim_unavailable' });
        expect(presentation.read()).toEqual([]);
        expect(presentation.readDevice().recents).toEqual([]);

        claimAllowed = true;
        expect(await open()).toEqual({ status: 'applied' });
        presentation.collapse(a.sessionId);
        missing = 'not_found';
        claimAllowed = false;
        expect(await open()).toEqual({ status: 'applied' });
        expect(presentation.read()).toMatchObject([{ address: a, collapsed: false }]);
    });

    it('keeps a resolved Session available for explicit reclaim when a different renderer holds its route', async () => {
        const presentation = createSideChatPresentation(home, true);
        const record = { kind: 'workflow-definition', id: 'workflow-1' };
        let allowed = false;
        const open = () => presentation.openExisting(a, record, {
            isCurrent: () => true,
            resolve: async () => null,
            claim: async () => allowed ? { status: 'applied' } : { status: 'unavailable', reason: 'route_claim_refused' },
            readSavedRecord: () => undefined,
        });
        expect(await open()).toEqual({ status: 'unavailable', reason: 'route_claim_refused' });
        expect.soft(presentation.read()[0]).toMatchObject({ address: a });
        expect.soft(presentation.read()[0]?.recordRef).toBeUndefined();
        expect.soft(await open()).toEqual({ status: 'unavailable', reason: 'route_claim_refused' });
        allowed = true;
        expect(await open()).toEqual({ status: 'applied' });
        expect(presentation.read()[0]?.recordRef).toEqual(record);
    });

    it('keeps the record the Session is about while another device holds its route', async () => {
        const saved = { kind: 'workflow-definition', id: 'saved' };
        const other = { kind: 'workflow-definition', id: 'other' };
        const openOther = (presentation: ReturnType<typeof createSideChatPresentation>) => presentation.openExisting(a, other, {
            isCurrent: () => true,
            resolve: async () => null,
            claim: async () => ({ status: 'unavailable', reason: 'route_claim_refused' }),
            readSavedRecord: () => saved,
        });
        const fresh = createSideChatPresentation(home, true);
        await openOther(fresh);
        expect(fresh.read()).toMatchObject([{ address: a, recordRef: saved }]);
        const open = createSideChatPresentation(home, true);
        open.open(a, other);
        expect(await openOther(open)).toEqual({ status: 'unavailable', reason: 'route_claim_refused' });
        expect(open.read()).toMatchObject([{ address: a, recordRef: saved }]);
    });

    it('refuses another Home and keeps only one window per Session, in focus order', () => {
        const presentation = createSideChatPresentation(home, true);
        expect(presentation.open({ ...a, serverId: 'other-home' })).toBe(false);
        expect(presentation.read()).toEqual([]);
        expect(presentation.open(a)).toBe(true);
        presentation.place(a.sessionId, 'floating');
        presentation.open(b);
        presentation.place(b.sessionId, 'floating');
        expect(presentation.read().map(chat => chat.address)).toEqual([a, b]);

        presentation.open(a);
        expect(presentation.read().map(chat => chat.address)).toEqual([b, a]);
        expect(presentation.read().every(chat => chat.placement === 'floating' && !chat.collapsed)).toBe(true);
        presentation.collapse(a.sessionId);
        expect(presentation.read().at(-1)?.collapsed).toBe(true);
        presentation.open(a);
        expect(presentation.read().at(-1)?.collapsed).toBe(false);
    });

    it('keeps only one docked chat expanded and mounts one sheet on a narrow viewport', () => {
        const presentation = createSideChatPresentation(home, true);
        presentation.open(a);
        presentation.place(a.sessionId, 'docked');
        presentation.open(b);
        expect(presentation.read().map(chat => chat.collapsed)).toEqual([true, false]);
        presentation.setDesktop(false);
        const visible = presentation.read();
        expect(visible).toHaveLength(1);
        expect(visible[0]?.address).toEqual(b);
        presentation.open(c);
        expect(presentation.read()).toHaveLength(1);
        expect(presentation.read()[0]?.address).toEqual(c);
        presentation.close(c.sessionId);
        expect(presentation.read()).toEqual([]);
    });

    it('restores device geometry and recents without reopening Session bodies', () => {
        const rect = { x: 100, y: 120, width: 410, height: 480 };
        const first = createSideChatPresentation(home, true);
        first.open(a);
        first.place(a.sessionId, 'floating');
        first.commitGeometry(a.sessionId, rect);
        first.close(a.sessionId);

        const next = createSideChatPresentation(home, true, first.readDevice());
        expect(next.read()).toEqual([]);
        expect(next.readDevice().recents).toEqual([a]);
        next.open(a);
        expect(next.read()[0]).toMatchObject({ address: a, placement: 'floating', rect });
    });

    it('suppresses zero-delta commitGeometry writes and listener notifications', () => {
        const rect = { x: 100, y: 120, width: 410, height: 480 };
        let saves = 0;
        let notifications = 0;
        const presentation = createSideChatPresentation(home, true, undefined, () => { saves += 1; });
        presentation.open(a);
        presentation.place(a.sessionId, 'floating');
        const unsubscribe = presentation.subscribe(() => { notifications += 1; });
        saves = 0;
        notifications = 0;

        presentation.commitGeometry(a.sessionId, rect);
        expect(saves).toBe(1);
        expect(notifications).toBe(1);

        // Identical geometry commit must emit 0 device saves and 0 subscriber wakes.
        presentation.commitGeometry(a.sessionId, { ...rect });
        expect(saves).toBe(1);
        expect(notifications).toBe(1);

        // Unknown sessionId must emit 0 device saves and 0 subscriber wakes.
        presentation.commitGeometry('missing-session', { x: 10, y: 20, width: 320, height: 300 });
        expect(saves).toBe(1);
        expect(notifications).toBe(1);

        // No-op collapse (unknown or already collapsed) and no-op close (unknown) must emit 0 subscriber wakes.
        presentation.collapse('missing-session');
        expect(notifications).toBe(1);
        presentation.collapse(a.sessionId);
        expect(notifications).toBe(2);
        presentation.collapse(a.sessionId);
        expect(notifications).toBe(2);
        presentation.close('missing-session');
        expect(notifications).toBe(2);
        unsubscribe();
    });

    it('takes a new focus-return opener only while no expanded Side Chat or draft is presented', () => {
        // A second window, a switch or a draft handed to its Session is opened from inside the overlay; focus must
        // still go back to what opened the first one.
        const presentation = createSideChatPresentation(home, true);
        expect(isSideChatOverlayPresented(presentation.read(), false)).toBe(false);
        expect(isSideChatOverlayPresented(presentation.read(), true)).toBe(true);
        presentation.open(a);
        expect(isSideChatOverlayPresented(presentation.read(), false)).toBe(true);
        presentation.open(b);
        presentation.collapse(a.sessionId);
        expect(isSideChatOverlayPresented(presentation.read(), false)).toBe(true);
        presentation.collapse(b.sessionId);
        expect(isSideChatOverlayPresented(presentation.read(), false)).toBe(false);
    });

    it('keeps monotonic zOrder and sibling identity stable when raising or closing windows', () => {
        const presentation = createSideChatPresentation(home, true);
        presentation.open(c);
        presentation.place(c.sessionId, 'floating');
        presentation.open(a);
        presentation.place(a.sessionId, 'floating');
        presentation.open(b);
        presentation.place(b.sessionId, 'floating');

        const before = presentation.read();
        const beforeC = before[0]!;
        const beforeA = before[1]!;
        const beforeB = before[2]!;
        expect(beforeC.zOrder).toBeLessThan(beforeA.zOrder);
        expect(beforeA.zOrder).toBeLessThan(beforeB.zOrder);

        // Focusing bottom window C raises only C's zOrder; A and B keep exact identity & zOrder.
        presentation.focus(c.sessionId);
        const afterFocus = presentation.read();
        expect(afterFocus[0]).toBe(beforeA);
        expect(afterFocus[1]).toBe(beforeB);
        expect(afterFocus[2]!.address).toEqual(c);
        expect(afterFocus[2]!.zOrder).toBeGreaterThan(beforeB.zOrder);

        // Closing bottom window A keeps B and C untouched.
        const focusedC = afterFocus[2]!;
        presentation.close(a.sessionId);
        const afterClose = presentation.read();
        expect(afterClose).toEqual([beforeB, focusedC]);
        expect(afterClose[0]).toBe(beforeB);
        expect(afterClose[1]).toBe(focusedC);
    });
});
