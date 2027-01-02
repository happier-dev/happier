import type * as React from 'react';
import { useSyncExternalStore } from 'react';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';

export type PresentationNoticeSeverity = 'info' | 'warning' | 'error';

/**
 * A caller-owned inverse offered beside the notice.
 *
 * The host renders the control and nothing else: it performs no Board, domain or
 * wire mutation, and it never accepts an executable wire/plugin callback. The
 * publisher binds `run` to its exact target and owns the result. Presentation
 * inverses restore only unchanged fields; remote inverses use the existing
 * audited action owner and surface failures through this notice owner. The next
 * notice with a control takes its place; there is no undo stack or separate lifetime.
 */
export type PresentationNoticeControl = Readonly<{
    /** Already-localized action label, e.g. "Undo". */
    label: string;
    run: () => void;
}>;
export type PresentationNoticeUndo = PresentationNoticeControl;

export type PresentationNotice = Readonly<{
    key: string;
    message: string;
    severity: PresentationNoticeSeverity;
    /** Optional canonical failure/refusal code preserved from the owning mutation or action. */
    code?: string;
    /**
     * The identity mark of what the notice is about (a Session's avatar, a document's glyph), drawn
     * before the message. Presentation only: the host gives it no behaviour.
     */
    leading?: React.ReactNode;
    /** The part of `message` that names its subject; the host sets it in the stronger weight. */
    emphasis?: string;
    undo?: PresentationNoticeUndo;
    /** An explicit next step bound by the local publisher to its exact target. */
    action?: PresentationNoticeControl;
    /** Result custody for an inverse whose original surface may already be closed. */
    approval?: ActionApprovalContinuation;
    /** Stays until dismissed, retired by its publisher, or replaced by a newer notice that holds a place too. */
    sticky?: boolean;
}>;

/** Whether the notice host schedules its ordinary presentation lifetime. */
export function shouldSchedulePresentationNoticeRetirement(notice: PresentationNotice | null): boolean {
    return notice !== null && notice.sticky !== true;
}

// One notice at a time holds a place: it carries a control or is sticky. Plain transient messages stand beside it and
// beside each other, so a passing message never takes an Undo away.
export function holdsPlace(notice: PresentationNotice): boolean {
    return Boolean(notice.sticky || notice.undo || notice.action || notice.approval);
}
const EMPTY_NOTICES: readonly PresentationNotice[] = [];
let current: readonly PresentationNotice[] = EMPTY_NOTICES;
const listeners = new Set<() => void>();

function emit(): void {
    for (const listener of listeners) listener();
}

export function publishPresentationNotice(notice: PresentationNotice): void {
    current = [
        ...current.filter((previous) => previous.key !== notice.key && !(holdsPlace(notice) && holdsPlace(previous))),
        notice,
    ];
    emit();
}

/**
 * Retire a notice. Passing the key makes retirement exact: a timer that fires
 * after a newer notice arrived does not clear the newer one.
 */
export function retirePresentationNotice(key?: string): void {
    if (current.length === 0) return;
    const remaining = key === undefined ? EMPTY_NOTICES : current.filter((notice) => notice.key !== key);
    if (remaining.length === current.length) return;
    current = remaining.length > 0 ? remaining : EMPTY_NOTICES;
    emit();
}

export function readPresentationNotice(): PresentationNotice | null {
    return current.at(-1) ?? null;
}

export function readPresentationNotices(): readonly PresentationNotice[] {
    return current;
}

// How far the docked notices reach up from the window's bottom edge (0 while none shows). The host publishes it and the
// page scroller reserves it, so a page's last content can scroll clear of the dock.
let dockExtentPx = 0;
let dockFooterExtentPx = 0;
const dockListeners = new Set<() => void>();

export function publishPresentationNoticeDockExtent(extentPx: number, footerExtentPx = 0): void {
    const next = Math.max(0, extentPx);
    const footer = next > 0 ? footerExtentPx : 0;
    if (next === dockExtentPx && footer === dockFooterExtentPx) return;
    dockExtentPx = next;
    dockFooterExtentPx = footer;
    for (const listener of dockListeners) listener();
}

function subscribeDockExtent(listener: () => void): () => void {
    dockListeners.add(listener);
    return () => {
        dockListeners.delete(listener);
    };
}

export function usePresentationNoticeDockExtent(shellBottomInset: number): number {
    // The list already ends above the shell strip, and above its own footer when one is present.
    const readPageRoom = () => Math.max(0, Math.ceil(dockExtentPx - Math.max(shellBottomInset, dockFooterExtentPx)));
    return useSyncExternalStore(subscribeDockExtent, readPageRoom, readPageRoom);
}

export function subscribePresentationNotices(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
