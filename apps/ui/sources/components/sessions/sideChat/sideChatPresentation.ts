import type { FrameRect } from '@happier-dev/plugin-ui/presentation';
import type { SideChatPlacement } from '@happier-dev/protocol/actions/appShellActionFamily';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { EMPTY_SIDE_CHAT_DEVICE, withoutSideChatSession, type SideChatDeviceState } from '@/sync/domains/session/sideChatDeviceState';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import type { SideChatRouteClaimResult } from '@/components/appShell/currentUiContext/sideChatCurrentUiRoute';

export type SideChatOpenResult = SideChatRouteClaimResult;

/** A Session somebody shared opens, but its private record route stays its owner's: the named record isn't attached. */
export const SIDE_CHAT_OPENED_WITHOUT_RECORD = 'opened_without_record_in_shared_session';

/**
 * Whether an open left its window on screen: applied, opened without the record it named, or refused only because
 * another renderer holds the route, where the window stands with its own explicit reclaim and the route stays
 * unclaimed. Every open caller reads this instead of treating those answers as a failed open.
 */
export function isSideChatOpenPresented(result: SideChatOpenResult | Readonly<{ status: 'unavailable'; reason?: string }>): boolean {
    return result.status === 'applied' || result.reason === 'route_claim_refused' || result.reason === SIDE_CHAT_OPENED_WITHOUT_RECORD;
}

/** The mounted window's pin after opening, including a transcript without any pin. */
export function readSideChatRecordMatch(
    chats: readonly SideChat[], sessionId: string, record: CurrentUiContextRecordRef,
): 'unpinned' | 'matching' | 'different' {
    const pin = chats.find(chat => chat.address.sessionId === sessionId)?.recordRef;
    if (!pin) return 'unpinned';
    return pin.kind === record.kind && pin.id === record.id ? 'matching' : 'different';
}

export function isSideChatBodyVisible(chat: SideChat, pageTookSeat: boolean): boolean {
    return !chat.collapsed && !pageTookSeat;
}

/**
 * Whether an expanded Side Chat window or the new-chat draft is on screen. Focus returns to what opened the overlay,
 * so the shell takes a new opener only while this is false: a later open (a second window, a switch, a draft handed
 * to its Session) starts inside the overlay and must not replace it.
 */
export function isSideChatOverlayPresented(chats: readonly SideChat[], draftPresented: boolean): boolean {
    return draftPresented || chats.some(chat => !chat.collapsed);
}

export type { SideChatPlacement } from '@happier-dev/protocol/actions/appShellActionFamily';
export type SideChatFrame = Readonly<{
    placement: SideChatPlacement;
    rect?: FrameRect;
    stagger: number;
    /** Monotonic stacking rank: raising or closing one window never shifts a sibling's zIndex. */
    zOrder: number;
}>;

/** Entity DnD stacking layer for a floating Side Chat frame (always strictly above page layer 0). */
export function sideChatFloatingDragLayer(zOrder: number): number {
    return (Number.isFinite(zOrder) ? Math.max(0, zOrder) : 0) + 1;
}
export type SideChat = SideChatFrame & Readonly<{
    address: SessionAddress;
    recordRef?: CurrentUiContextRecordRef;
    routeClaim?: SideChatRouteClaimResult;
    writeDenied?: boolean;
    collapsed: boolean;
}>;

const EMPTY_CHATS: readonly SideChat[] = [];

export function createSideChatPresentation(
    serverId: string,
    desktopInitially: boolean,
    previousDevice: SideChatDeviceState = EMPTY_SIDE_CHAT_DEVICE,
    save: (state: SideChatDeviceState) => void = () => {},
) {
    let desktop = desktopInitially;
    let chats = EMPTY_CHATS;
    let device = previousDevice;
    let nextStagger = 0;
    let nextZOrder = 1;
    const listeners = new Set<() => void>();
    const layoutListeners = new Set<() => void>();
    const recordListeners = new Set<() => void>();
    const switcherListeners = new Set<() => void>();
    const windowListeners = new Map<string, Set<() => void>>();

    function notifySet(set: Set<() => void>) {
        if (set.size === 0) return;
        for (const listener of set) listener();
    }

    function notifyWindow(sessionId: string) {
        const set = windowListeners.get(sessionId);
        if (!set || set.size === 0) return;
        for (const listener of set) listener();
    }

    function notify() {
        notifySet(listeners);
    }

    function findEntry(list: readonly SideChat[], sessionId: string): SideChat | undefined {
        for (let i = 0; i < list.length; i += 1) {
            if (list[i]!.address.sessionId === sessionId) return list[i];
        }
        return undefined;
    }

    function samePinnedRecordOrder(prev: readonly SideChat[], next: readonly SideChat[]): boolean {
        let pi = 0;
        let ni = 0;
        while (true) {
            while (pi < prev.length && !prev[pi]!.recordRef) pi += 1;
            while (ni < next.length && !next[ni]!.recordRef) ni += 1;
            const pDone = pi >= prev.length;
            const nDone = ni >= next.length;
            if (pDone || nDone) return pDone && nDone;
            const p = prev[pi]!;
            const n = next[ni]!;
            if (p.address !== n.address
                || p.recordRef!.kind !== n.recordRef!.kind
                || p.recordRef!.id !== n.recordRef!.id || Boolean(p.writeDenied) !== Boolean(n.writeDenied)) {
                return false;
            }
            pi += 1;
            ni += 1;
        }
    }

    function notifyChangedWindows(prev: readonly SideChat[], next: readonly SideChat[]) {
        if (windowListeners.size === 0) return;
        const prevFrontId = prev.length > 0 ? prev[prev.length - 1]!.address.sessionId : null;
        const nextFrontId = next.length > 0 ? next[next.length - 1]!.address.sessionId : null;
        const prevById = new Map(prev.map(entry => [entry.address.sessionId, entry]));
        const nextById = new Map(next.map(entry => [entry.address.sessionId, entry]));
        for (const id of windowListeners.keys()) {
            const before = prevById.get(id);
            const after = nextById.get(id);
            const focusChanged = (prevFrontId === id) !== (nextFrontId === id);
            if (before !== after || focusChanged) notifyWindow(id);
        }
    }

    function update(
        next: readonly SideChat[],
        scope: 'layout' | 'focus' | 'collapse' | 'floating-state' | 'geometry' = 'layout',
        directWindowId?: string,
        secondWindowId?: string,
    ) {
        if (chats === next) return;
        const previous = chats;
        chats = next;
        if (scope === 'layout' || scope === 'collapse') notifySet(layoutListeners);
        if (scope === 'layout' || scope === 'focus') {
            notifySet(switcherListeners);
        }
        if ((scope === 'layout' || scope === 'focus' || scope === 'floating-state')
            && recordListeners.size > 0 && !samePinnedRecordOrder(previous, next)) {
            notifySet(recordListeners);
        }
        if (directWindowId !== undefined) {
            notifyWindow(directWindowId);
            if (secondWindowId !== undefined && secondWindowId !== directWindowId) notifyWindow(secondWindowId);
        } else {
            notifyChangedWindows(previous, next);
        }
        notify();
    }

    function remember(next: SideChatDeviceState) {
        device = next;
        save(device);
    }

    function createFrame(): SideChatFrame {
        return { placement: device.placement ?? 'floating', stagger: nextStagger++, zOrder: nextZOrder++ };
    }

    function raiseFrame<Frame extends SideChatFrame>(frame: Frame, above = chats.at(-1)?.zOrder ?? 0): Frame {
        return frame.zOrder >= above ? frame : { ...frame, zOrder: nextZOrder++ };
    }

    function choosePlacement(placement: SideChatPlacement) {
        if (device.placement === placement) return;
        remember({ ...device, placement });
    }

    function show(chat: SideChat) {
        const others = desktop ? chats.filter(entry => entry.address.sessionId !== chat.address.sessionId) : EMPTY_CHATS;
        const next = others.map(entry => !chat.collapsed && chat.placement === 'docked' && entry.placement === 'docked' && !entry.collapsed
            ? { ...entry, collapsed: true } : entry);
        const above = next.findIndex(entry => entry.zOrder > chat.zOrder);
        next.splice(above < 0 ? next.length : above, 0, chat);
        update(next);
    }

    const presentation = {
        read: () => chats,
        readDevice: () => device,
        createFrame,
        choosePlacement,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        /** Wakes only when open/close/placement/collapse/desktop layout changes (never on focus/geometry/dockWidth). */
        subscribeLayout: (listener: () => void) => {
            layoutListeners.add(listener);
            return () => { layoutListeners.delete(listener); };
        },
        /** Wakes only when this specific window's slice, focus bit, collapsed stack index, or dockWidth changes. */
        subscribeWindow: (sessionId: string, listener: () => void) => {
            let set = windowListeners.get(sessionId);
            if (!set) {
                set = new Set();
                windowListeners.set(sessionId, set);
            }
            set.add(listener);
            return () => {
                const current = windowListeners.get(sessionId);
                if (!current) return;
                current.delete(listener);
                if (current.size === 0) windowListeners.delete(sessionId);
            };
        },
        /** Wakes only when chat membership, record pinning, or recency order changes (never on geometry/dockWidth/collapse). */
        subscribeRecords: (listener: () => void) => {
            recordListeners.add(listener);
            return () => { recordListeners.delete(listener); };
        },
        /** Wakes only when switcher-visible membership, focus order, or recents change (never on geometry/dockWidth/collapse). */
        subscribeSwitcher: (listener: () => void) => {
            switcherListeners.add(listener);
            return () => { switcherListeners.delete(listener); };
        },
        setDesktop(next: boolean) {
            if (desktop === next) return;
            desktop = next;
            if (!desktop && chats.length > 1) update(chats.slice(-1));
        },
        open(target: SessionAddress, recordRef?: CurrentUiContextRecordRef | null, draftFrame?: SideChatFrame,
            routeClaim?: SideChatRouteClaimResult,
        ): boolean {
            if (target.serverId !== serverId || !target.sessionId.trim()) return false;
            const existing = chats.find(chat => chat.address.sessionId === target.sessionId);
            const address = existing?.address ?? target;
            const pin = recordRef === undefined ? existing?.recordRef : recordRef ?? undefined;
            const repinned = existing?.recordRef?.kind !== pin?.kind || existing?.recordRef?.id !== pin?.id;
            const recentsChanged = device.recents[0]?.sessionId !== address.sessionId;
            if (recentsChanged || draftFrame?.rect) {
                remember({ ...device,
                    recents: recentsChanged ? [address, ...device.recents.filter(recent => recent.sessionId !== address.sessionId)] : device.recents,
                    rects: draftFrame?.rect ? { ...device.rects, [address.sessionId]: draftFrame.rect } : device.rects,
                });
            }
            if (draftFrame) {
                show({ ...draftFrame, address, collapsed: false, recordRef: pin });
                return true;
            }
            const claim = routeClaim ?? existing?.routeClaim;
            const claimChanged = claim?.status !== existing?.routeClaim?.status;
            const willShow = !existing || existing !== chats.at(-1) || existing.collapsed || repinned || claimChanged;
            if (willShow) {
                const alreadyFront = existing !== undefined && existing === chats.at(-1);
                if (desktop && existing && existing.placement === 'floating') {
                    const updated: SideChat = {
                        ...existing,
                        collapsed: false,
                        ...(alreadyFront ? {} : { zOrder: nextZOrder++ }),
                        recordRef: pin,
                        routeClaim: claim,
                    };
                    if (alreadyFront) {
                        const nextChats = chats.slice();
                        nextChats[nextChats.length - 1] = updated;
                        update(nextChats, 'floating-state', address.sessionId);
                        if (recentsChanged) notifySet(switcherListeners);
                    } else {
                        const prevFrontId = chats[chats.length - 1]?.address.sessionId;
                        const nextChats = chats.filter(entry => entry !== existing);
                        nextChats.push(updated);
                        update(nextChats, 'focus', address.sessionId, prevFrontId);
                    }
                } else {
                    show(existing
                        ? { ...existing, collapsed: false, ...(alreadyFront ? {} : { zOrder: nextZOrder++ }), recordRef: pin, routeClaim: claim }
                        : { ...createFrame(), address, collapsed: false, routeClaim: claim,
                            rect: Object.hasOwn(device.rects, address.sessionId) ? device.rects[address.sessionId] : undefined,
                            ...(pin ? { recordRef: pin } : {}) });
                }
            } else if (recentsChanged) {
                notifySet(switcherListeners);
            }
            return true;
        },
        async openExisting(target: SessionAddress, recordRef: CurrentUiContextRecordRef | undefined, request: Readonly<{
            isCurrent: () => boolean;
            resolve: (target: SessionAddress) => Promise<string | null>;
            /** A null claim opens the transcript without claiming its private route. */
            claim: (target: SessionAddress, recordRef: CurrentUiContextRecordRef | undefined) => Promise<SideChatRouteClaimResult | null>;
            /** The record the resolved Session was saved with, for a window that opens without one named. */
            readSavedRecord?: (target: SessionAddress) => CurrentUiContextRecordRef | undefined;
            readCurrentRouteClaim?: (target: SessionAddress) => SideChatRouteClaimResult | undefined;
        }>): Promise<SideChatOpenResult> {
            if (!request.isCurrent() || target.serverId !== serverId || !target.sessionId.trim()) {
                return { status: 'unavailable', reason: 'side_chat_target_unavailable' };
            }
            const existing = chats.find(chat => chat.address.sessionId === target.sessionId);
            if (!existing) {
                const refusal = await request.resolve(target);
                if (refusal !== null) return { status: 'unavailable', reason: refusal };
            }
            if (!request.isCurrent()) return { status: 'unavailable', reason: 'side_chat_scope_retired' };
            const claim = !existing || recordRef
                ? await request.claim(target, recordRef)
                : request.readCurrentRouteClaim?.(target) ?? existing.routeClaim ?? { status: 'applied' as const };
            const result = claim ?? { status: 'applied' as const };
            if (!request.isCurrent()) return { status: 'unavailable', reason: 'side_chat_scope_retired' };
            // A resolved transcript with an occupied route still offers explicit reclaim in its window.
            if (isSideChatOpenPresented(result)) {
                const acceptedPin = claim?.status === 'applied' ? recordRef : undefined;
                const savedPin = request.readSavedRecord ? request.readSavedRecord(target) ?? null : undefined;
                presentation.open(target, acceptedPin ?? savedPin, undefined, result);
            }
            if (!claim && recordRef) return { status: 'unavailable', reason: SIDE_CHAT_OPENED_WITHOUT_RECORD };
            return result;
        },
        updateSessionBinding(sessionId: string, binding: Readonly<{
            savedPin?: CurrentUiContextRecordRef | null;
            writeDenied?: boolean;
            routeClaim?: SideChatRouteClaimResult;
        }>) {
            const chat = findEntry(chats, sessionId);
            if (!chat) return;
            const recordRef = binding.savedPin === undefined ? chat.recordRef : binding.savedPin ?? undefined;
            const writeDenied = binding.writeDenied ?? Boolean(chat.writeDenied);
            const routeClaim = binding.routeClaim ?? chat.routeClaim;
            if (chat.recordRef?.kind === recordRef?.kind && chat.recordRef?.id === recordRef?.id
                && Boolean(chat.writeDenied) === writeDenied && chat.routeClaim?.status === routeClaim?.status) return;
            update(chats.map(entry => entry === chat ? { ...entry, recordRef, writeDenied, routeClaim } : entry), 'floating-state', sessionId);
        },
        raiseFrame,
        focus(sessionId: string, draftOrder = 0) {
            const existing = chats.find(entry => entry.address.sessionId === sessionId);
            if (!existing) return;
            const previousFront = chats.at(-1);
            const docked = existing.placement === 'docked';
            if (existing === previousFront) {
                const raised = docked ? existing : raiseFrame(existing, draftOrder);
                if (raised !== existing) update([...chats.slice(0, -1), raised], 'floating-state', sessionId);
                return;
            }
            update(
                [...chats.filter(entry => entry !== existing), raiseFrame(existing)],
                'focus',
                docked ? undefined : sessionId,
                docked ? undefined : previousFront?.address.sessionId,
            );
        },
        collapse(sessionId: string) {
            const existing = chats.find(entry => entry.address.sessionId === sessionId && !entry.collapsed);
            if (!existing) return;
            const floating = existing.placement === 'floating';
            update(
                chats.map(entry => entry.address.sessionId === sessionId ? { ...entry, collapsed: true } : entry),
                floating ? 'floating-state' : 'collapse',
                floating ? sessionId : undefined,
            );
        },
        retireSession(sessionId: string) {
            const previous = device;
            device = withoutSideChatSession(device, sessionId);
            if (chats.some(entry => entry.address.sessionId === sessionId)) {
                update(chats.filter(entry => entry.address.sessionId !== sessionId));
            } else if (device !== previous) {
                notifySet(switcherListeners);
            }
        },
        close(sessionId: string) {
            if (!chats.some(entry => entry.address.sessionId === sessionId)) return;
            update(chats.filter(entry => entry.address.sessionId !== sessionId));
        },
        place(sessionId: string, placement: SideChatPlacement, options?: { remember: boolean }) {
            const existing = chats.find(chat => chat.address.sessionId === sessionId);
            if (!desktop || !existing) return false;
            if (existing.placement === placement) return true;
            const rememberChoice = options?.remember !== false;
            if (rememberChoice) choosePlacement(placement);
            const alreadyFront = existing === chats.at(-1);
            show({ ...existing, placement, collapsed: rememberChoice ? false : existing.collapsed, ...(alreadyFront ? {} : { zOrder: nextZOrder++ }) });
            return true;
        },
        commitGeometry(sessionId: string, rect: FrameRect) {
            const existing = chats.find(entry => entry.address.sessionId === sessionId);
            if (!existing) return;
            const stored = device.rects[sessionId];
            const sameRect = (candidate: FrameRect | undefined) => candidate !== undefined
                && candidate.x === rect.x && candidate.y === rect.y
                && candidate.width === rect.width && candidate.height === rect.height;
            if (sameRect(existing.rect) && sameRect(stored)) return;
            remember({ ...device, rects: { ...device.rects, [sessionId]: rect } });
            update(
                chats.map(entry => entry.address.sessionId === sessionId ? { ...entry, rect } : entry),
                'geometry',
                sessionId,
            );
        },
        commitDockWidth(dockWidth: number) {
            if (dockWidth === device.dockWidth) return;
            remember({ ...device, dockWidth });
            for (let i = 0; i < chats.length; i += 1) {
                const entry = chats[i]!;
                if (entry.placement === 'docked' && !entry.collapsed) {
                    notifyWindow(entry.address.sessionId);
                }
            }
            notify();
        },
    };
    return presentation;
}

export type SideChatPresentation = ReturnType<typeof createSideChatPresentation>;
