import { describe, expect, it, vi } from 'vitest';
import { createHook } from 'node:async_hooks';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import * as admission from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';

import { createAccountNoticeArtifactFixture, createUsageNoticeArtifactFixture, usageNoticeFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createStore } from 'zustand/vanilla';
import { createArtifactsDomain, type ArtifactsDomain } from '@/sync/store/domains/artifacts';
import { countInboxArtifactRows, patchInboxArtifactOrder, projectInboxArtifactItems, readInboxArtifactEntry } from './inboxArtifacts';

/** Count distinct retained rows per event-loop task; Promise/nextTick jobs do not yield the thread. */
async function measureRetainedTaskWork<T>(work: (visit: (index: number) => void) => T | Promise<T>) {
    const types = new Map<number, string>();
    let visited = new Set<number>();
    let maximum = 0;
    const hook = createHook({
        init(id, type) { types.set(id, type); },
        before(id) {
            const type = types.get(id);
            if (type && type !== 'PROMISE' && type !== 'TickObject' && type !== 'Microtask') visited = new Set();
        },
        destroy(id) { types.delete(id); },
    });
    hook.enable();
    try {
        const result = await work(index => {
            visited.add(index);
            maximum = Math.max(maximum, visited.size);
        });
        return { result, maximum };
    } finally { hook.disable(); }
}

function approvalArtifact(id: string, updatedAt: number): Extract<DecryptedArtifact, { isDecrypted: true }> {
    const request = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'scale-session' }, requestedSurface: 'agent',
        actionId: 'session.list', actionArgs: {}, summary: 'List sessions' });
    return { id, isDecrypted: true, header: buildApprovalRequestArtifactHeaderV1(request),
        body: JSON.stringify(request), title: 'List sessions', headerVersion: 1, bodyVersion: 1,
        seq: updatedAt, createdAt: updatedAt, updatedAt };
}

const signInNotice = (signInId: string, readAt?: number) => ({ type: 'update' as const, page: undefined, signInId,
    source: { kind: 'host' as const, topic: 'account_sign_in' as const }, ...(readAt ? { readAt } : {}) });

describe('admitted Inbox Artifact projection', () => {
    it('isolates an unknown Account notice source even when it has a readable header title', () => {
        const known = createAccountNoticeArtifactFixture({ id: 'existing-notice' });
        const unknown = createAccountNoticeArtifactFixture({ id: 'newer-home' });
        const source = { kind: 'host', topic: 'not_yet_known_to_this_app' };
        const rawHeader = { ...unknown.header, source, title: 'A title from a newer Home' };
        const body = JSON.stringify({ v: 1, type: 'update', resolved: false, source });
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        store.getState().applyArtifacts([known, { ...unknown, rawHeader, body, title: rawHeader.title }]);

        const inbox = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a');
        expect(inbox.openAccountNotices.map(entry => entry.artifact.id)).toEqual([known.id]);
        expect(inbox.count).toBe(1);
    });

    it('keeps recipient reminders on the allowance notices shown in Updates', () => {
        const remindAt = 10_000;
        const artifact = createAccountNoticeArtifactFixture({ header: {
            source: { kind: 'host', topic: 'connected_service_usage' },
            page: undefined, notice: usageNoticeFixture, remindAt,
        } });
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        store.getState().applyArtifacts([artifact]);

        expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a').openUsageNotices)
            .toMatchObject([{ artifact: { id: artifact.id }, header: { notice: usageNoticeFixture, remindAt } }]);
    });

    it('counts a way to help as something that needs the person', () => {
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        store.getState().applyArtifacts([createAccountNoticeArtifactFixture({ header: { type: 'update', page: undefined,
            source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: 'catalogue', subject: 'photos', operation: { kind: 'new_session', target: { serverId: 'home-a' } } },
            suggestion: { itemTitle: 'Upload the photos', sessionTitle: 'Spring catalogue', reason: { kind: 'item_blocked', sinceMs: 40, statusReason: null },
                fingerprint: 'stuck', observation: { runId: 'run-1', stepId: 'read-work-state' }, observedAtMs: 45 } } })]);
        expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a')).toMatchObject({ count: 1, needsYouCount: 1 });
    });

    it('separates Needs-you notices from unread Updates and follows reminder and notice changes', () => {
        const now = 10_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
            const update = createAccountNoticeArtifactFixture({ id: 'update', header: { type: 'update' } });
            store.getState().applyArtifacts([update]);
            expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a'))
                .toMatchObject({ count: 1, needsYouCount: 0 });
            const bodyVersion = 2;
            const decision = createAccountNoticeArtifactFixture({ id: 'decision', bodyVersion, header: { type: 'decision', readAt: now - 1 } });
            store.getState().applyArtifacts([
                decision,
                createAccountNoticeArtifactFixture({ id: 'scheduled', header: { type: 'blocked', remindAt: now + 100 } }),
                createAccountNoticeArtifactFixture({ id: 'foreign', ownerAccountId: 'account-b', header: { type: 'approval' } }),
            ]);
            const before = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a');
            expect(before).toMatchObject({ count: 2, needsYouCount: 1 });
            clock.mockReturnValue(now + 100);
            expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', before))
                .toMatchObject({ count: 3, needsYouCount: 2 });
            store.getState().applyArtifacts([createAccountNoticeArtifactFixture({ id: decision.id,
                headerVersion: decision.headerVersion + 1, bodyVersion: bodyVersion + 1,
                header: { type: 'update' } })]);
            expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a'))
                .toMatchObject({ count: 3, needsYouCount: 1 });
        } finally { clock.mockRestore(); }
    });

    it('leaves the notice about this device\'s own sign-in out of the count until another device signs in', () => {
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        const own = createAccountNoticeArtifactFixture({ id: 'own', header: signInNotice('sign-in-own') });
        store.getState().applyArtifacts([own]);
        const read = () => projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', null, 'sign-in-own').count;
        expect(read()).toBe(0);
        expect(countInboxArtifactRows([own], 'account-a', 'sign-in-own')).toBe(0);
        store.getState().applyArtifacts([
            createAccountNoticeArtifactFixture({ id: 'other', header: signInNotice('sign-in-other') }),
        ]);
        expect(read()).toBe(1);
        expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', null, 'sign-in-other').count).toBe(1);
        store.getState().applyArtifacts([createAccountNoticeArtifactFixture({ id: own.id, headerVersion: own.headerVersion + 1,
            bodyVersion: 2, header: signInNotice('sign-in-own', 1) })]);
        expect(read()).toBe(1);
    });

    it('excludes scheduled recipient reminders from the badge until their next boundary without rewriting notices', () => {
        const now = 10_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
            store.getState().applyArtifacts([
                createAccountNoticeArtifactFixture({ id: 'scheduled', header: { type: 'decision', remindAt: now + 100 } }),
                createAccountNoticeArtifactFixture({ id: 'later', header: { type: 'decision', remindAt: now + 200 } }),
                createAccountNoticeArtifactFixture({ id: 'read-update', header: { type: 'update', readAt: now - 1, remindAt: now + 50 } }),
                createAccountNoticeArtifactFixture({ id: 'other-account', ownerAccountId: 'account-b', header: { type: 'decision', remindAt: now + 50 } }),
            ]);
            const order = store.getState().artifactInboxOrder;
            const before = projectInboxArtifactItems(order, 'account-a');
            expect(before.count).toBe(0);
            expect(before.nextBoundaryMs).toBe(now + 50);
            expect(before.openAccountNotices).toHaveLength(3);
            clock.mockReturnValue(now + 50);
            const readDue = projectInboxArtifactItems(order, 'account-a', before);
            expect(readDue.count).toBe(0);
            expect(readDue.nextBoundaryMs).toBe(now + 100);
            clock.mockReturnValue(now + 100);
            const due = projectInboxArtifactItems(order, 'account-a', before);
            expect(due.count).toBe(1);
            expect(due.nextBoundaryMs).toBe(now + 200);
            expect(due.accountNotices).toBe(before.accountNotices);
            expect(store.getState().artifactInboxOrder).toBe(order);
            clock.mockReturnValue(now + 200);
            const allDue = projectInboxArtifactItems(order, 'account-a', due);
            expect(allDue.count).toBe(2);
            expect(allDue.nextBoundaryMs).toBeNull();
        } finally { clock.mockRestore(); }
    });

    it('certifies a retained superseded approval while presenting the current item', () => {
        const legacy = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-legacy' }, requestedSurface: 'agent',
            actionId: 'discussion.post', actionArgs: { discussionId: 'discussion-legacy', content: 'retained' }, summary: 'Post' });
        const stale: DecryptedArtifact = { id: 'retired-approval', isDecrypted: true,
            header: { ...buildApprovalRequestArtifactHeaderV1(legacy), approvalListFacts: { discussionId: 'discussion-legacy' } },
            body: JSON.stringify(legacy), title: 'Post', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const current = approvalArtifact('current-approval', 2);
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        store.getState().applyArtifacts([stale, current]);
        const items = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a');
        expect(items.complete).toBe(true);
        expect(items.openApprovals.map(artifact => artifact.id)).toEqual(['current-approval']);
        expect(store.getState().artifacts[stale.id]).toEqual(stale);
    });

    it('reuses unchanged admissions across unrelated Artifact publications and strictly admits changed bodies', () => {
        const request = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-a' }, requestedSurface: 'agent',
            actionId: 'session.list', actionArgs: {}, summary: 'List sessions' });
        const open: DecryptedArtifact = { id: 'approval', isDecrypted: true,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            title: 'List sessions', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        store.getState().addArtifact(open);
        const select = () => projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a').count;
        const admit = vi.spyOn(admission, 'readApprovalArtifactAdmissionV1');
        try {
            expect(select()).toBe(1);
            const entries = store.getState().artifactInboxEntries;
            admit.mockClear();
            for (let tick = 0; tick < 20; tick++) {
                const note: DecryptedArtifact = { ...open, id: `note-${tick}`, header: { kind: 'prompt_doc.v2', title: 'Note' }, body: 'Note' };
                store.getState().addArtifact(note);
                expect(select()).toBe(1);
                expect(store.getState().artifactInboxEntries).toBe(entries);
            }
            expect(admit).not.toHaveBeenCalled();
            store.getState().updateArtifact({ ...open, body: '{}', bodyVersion: 2 });
            expect(select()).toBe(0);
            expect(admit).toHaveBeenCalledTimes(1);
            store.getState().updateArtifact({ ...open, bodyVersion: 3 });
            expect(select()).toBe(1);
            expect(admit).toHaveBeenCalledTimes(2);
            store.getState().deleteArtifact(open.id);
            expect(select()).toBe(0);
        } finally { admit.mockRestore(); }
    });

    it('selects retained notice admissions by their authenticated Account owner', () => {
        const notice = createAccountNoticeArtifactFixture();
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        store.getState().addArtifact(notice);
        const order = store.getState().artifactInboxOrder;
        expect(projectInboxArtifactItems(order, 'account-a').count).toBe(1);
        expect(projectInboxArtifactItems(order, 'account-b').count).toBe(0);
        expect(projectInboxArtifactItems(order, 'account-a').count).toBe(1);
    });

    it('keeps equal-time admission order through revisions, removal and later pages without mutating published snapshots', () => {
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        const a = approvalArtifact('a', 10);
        const b = approvalArtifact('b', 10);
        const c = approvalArtifact('c', 10);
        store.getState().applyArtifacts([a, b]);
        const originalOrder = store.getState().artifactInboxOrder;
        const original = projectInboxArtifactItems(originalOrder, 'account-a');
        store.getState().applyArtifacts([c, approvalArtifact('newest', 20)]);
        expect(store.getState().artifactInboxOrder.map(entry => entry.artifact.id)).toEqual(['newest', 'a', 'b', 'c']);
        store.getState().updateArtifact({ ...b, title: 'Revised', headerVersion: 2 });
        expect(store.getState().artifactInboxOrder.map(entry => entry.artifact.id)).toEqual(['newest', 'a', 'b', 'c']);
        store.getState().deleteArtifact('a');
        expect(store.getState().artifactInboxOrder.map(entry => entry.artifact.id)).toEqual(['newest', 'b', 'c']);
        store.getState().updateArtifact({ ...c, headerVersion: 2, updatedAt: 20 });
        const current = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', original);
        expect(current.openApprovals.map(artifact => artifact.id)).toEqual(['newest', 'c', 'b']);
        expect(current.openApprovals.find(artifact => artifact.id === 'b')?.title).toBe('Revised');
        expect(current.openApprovals.slice(1, 3).map(artifact => artifact.id)).toEqual(['c', 'b']);
        expect([...current.artifacts].map(artifact => artifact.id)).toEqual(['newest', 'c', 'b']);
        expect(originalOrder.map(entry => entry.artifact.id)).toEqual(['a', 'b']);
        expect(original.artifacts).toEqual([a, b]);
        expect(original.openApprovals).toEqual([a, b]);
        expect(original.count).toBe(2);
    });

    it('keeps Account notice counts, completeness and unchanged list identities separate from approval changes', () => {
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        const noticeA = createAccountNoticeArtifactFixture({ id: 'notice-a' });
        const noticeB = createAccountNoticeArtifactFixture({ id: 'notice-b', ownerAccountId: 'account-b' });
        const pendingB = createUsageNoticeArtifactFixture({ id: 'pending-b', ownerAccountId: 'account-b' });
        store.getState().applyArtifacts([noticeA, noticeB, { ...pendingB, body: undefined }]);
        const before = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a');
        expect(before.count).toBe(1);
        expect(before.complete).toBe(true);
        expect(before.accountNotices.map(notice => notice.artifact.id)).toEqual(['notice-a']);
        const other = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-b');
        expect(other.count).toBe(2);
        expect(other.complete).toBe(true);
        expect(other.unreadNoticeBodies).toBe(1);
        expect(other.accountNotices.map(notice => notice.artifact.id)).toEqual(['notice-b']);
        store.getState().addArtifact(approvalArtifact('approval', 3_000));
        const after = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', before);
        expect(after.count).toBe(2);
        expect(after.accountNotices).toBe(before.accountNotices);
        expect(after.openAccountNotices).toBe(before.openAccountNotices);
        expect(after.openUsageNotices).toBe(before.openUsageNotices);
        expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', after)).toBe(after);
        store.getState().updateArtifact({ ...pendingB, bodyVersion: pendingB.bodyVersion! + 1 });
        const settled = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-b', other);
        expect(settled.count).toBe(3);
        expect(settled.complete).toBe(true);
        expect(settled.accountNotices.map(notice => notice.artifact.id)).toEqual(['notice-b', 'pending-b']);
        expect(projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-a', after).accountNotices).toBe(after.accountNotices);
        store.getState().updateArtifact({ ...pendingB, body: '{}', bodyVersion: pendingB.bodyVersion! + 2 });
        const rejected = projectInboxArtifactItems(store.getState().artifactInboxOrder, 'account-b', settled);
        expect(rejected.count).toBe(2);
        expect(rejected.accountNotices.map(notice => notice.artifact.id)).toEqual(['notice-b']);
    });

    it('answers the first 10,500-row reader count without walking retained artifacts and reads only its requested visible window', () => {
        const retainedCount = 10_500;
        const pageSize = 500;
        const windowSize = 20;
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        for (let start = 0; start < retainedCount; start += pageSize) {
            store.getState().applyArtifacts(Array.from({ length: pageSize }, (_, offset) =>
                approvalArtifact(`first-${start + offset}`, start + offset)));
        }
        const order = store.getState().artifactInboxOrder;
        const visited = new Set<number>();
        let measuring = false;
        order.forEach((entry, index) => {
            const artifact = entry.artifact;
            Object.defineProperty(entry, 'artifact', { configurable: true,
                get() { if (measuring) visited.add(index); return artifact; } });
        });
        measuring = true;
        const items = projectInboxArtifactItems(order, 'account-a');
        expect(items.count).toBe(retainedCount);
        expect(items.complete).toBe(true);
        expect(items.openApprovals).toHaveLength(retainedCount);
        expect(visited.size).toBe(0);
        const visible = items.artifacts.slice(100, 100 + windowSize);
        expect(visible.map(artifact => artifact.id)).toEqual(Array.from({ length: windowSize }, (_, offset) =>
            `first-${retainedCount - 101 - offset}`));
        expect(visited.size).toBeLessThanOrEqual(windowSize);
        measuring = false;
    });

    it.each(['order merge', 'row projection'] as const)(
        'keeps a 500-row page %s from visiting all 10,500 retained rows in one task', async phase => {
            // Observed lp4.json census and inventory page size, not a new runtime ceiling.
            const retainedCount = 10_500;
            const pageSize = 500;
            const request = ApprovalRequestV1Schema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 'scale-session' }, requestedSurface: 'agent',
                actionId: 'session.list', actionArgs: {}, summary: 'List sessions' });
            const header = buildApprovalRequestArtifactHeaderV1(request);
            const body = JSON.stringify(request);
            const row = (index: number): DecryptedArtifact => ({ id: `scale-${index}`, isDecrypted: true,
                header, body, title: 'List sessions', headerVersion: 1, bodyVersion: 1, seq: index,
                createdAt: index, updatedAt: index });
            const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
            for (let start = 0; start < retainedCount; start += pageSize) {
                store.getState().applyArtifacts(Array.from({ length: pageSize }, (_, offset) => row(start + offset)));
            }
            const retained = store.getState().artifactInboxOrder;
            const previous = projectInboxArtifactItems(retained, 'account-a');
            const added = Array.from({ length: pageSize }, (_, offset) => readInboxArtifactEntry(row(retainedCount + offset))!);
            const changes = added.map(next => ({ next }));
            const projectedOrder = phase === 'row projection' ? patchInboxArtifactOrder(retained, changes) : null;
            let recordVisit: ((index: number) => void) | undefined;
            retained.forEach((entry, index) => {
                const artifact = entry.artifact;
                Object.defineProperty(entry, 'artifact', { configurable: true,
                    get() { recordVisit?.(index); return artifact; } });
            });
            const measured = await measureRetainedTaskWork(async visit => {
                recordVisit = visit;
                try {
                    if (phase === 'order merge') {
                        const observed = new Proxy(retained, {
                            get(target, key, receiver) {
                                if (typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key)) visit(Number(key));
                                return Reflect.get(target, key, receiver);
                            },
                        });
                        const order = await patchInboxArtifactOrder(observed, changes);
                        return { order, items: null };
                    }
                    const order = projectedOrder!;
                    return { order, items: await projectInboxArtifactItems(order, 'account-a', previous) };
                } finally { recordVisit = undefined; }
            });
            // All new rows are newer than retained rows: unchanged rows need no per-row admission.
            // A task may touch one actual inventory page; yielding between pages remains permitted.
            console.info('Inbox retained task cost', { phase, retainedCount, pageSize, maximum: measured.maximum });
            expect(measured.maximum).toBeLessThanOrEqual(pageSize);
            expect(measured.result.order).toHaveLength(retainedCount + pageSize);
            expect(measured.result.order[0]).toBe(added[pageSize - 1]);
            expect(measured.result.order[pageSize]).toBe(retained[0]);
            if (measured.result.items) {
                expect(measured.result.items.count).toBe(retainedCount + pageSize);
                expect(measured.result.items.complete).toBe(true);
                expect(measured.result.items.openApprovals).toHaveLength(retainedCount + pageSize);
                expect(measured.result.items.accountNotices).toBe(previous.accountNotices);
            }
        },
    );
});
