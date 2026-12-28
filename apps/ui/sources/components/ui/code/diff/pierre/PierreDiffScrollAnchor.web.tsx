import React from 'react';

import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { mapCodeReadingAnchor } from '@/components/ui/code/model/mapCodeReadingAnchor';
import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';

type Props = Readonly<{
    patch: string;
    filePath?: string | null;
    scrollTargetKey?: string;
    containerRef: React.RefObject<HTMLDivElement | null>;
    getPaintedHost?: () => HTMLElement | undefined;
    onRememberVisibleRow?: (row: HTMLElement) => void;
    children: React.ReactNode;
}>;
type Snapshot = Readonly<{
    scroll: HTMLElement;
    root: HTMLElement;
    target: CodeLine;
    top: number;
    initialScrollTop: number;
    estimatedDelta: number;
    deletionColumn: boolean;
    observer: MutationObserver;
}>;

function contentLines(patch: string): CodeLine[] {
    return buildCodeLinesFromUnifiedDiff({ unifiedDiff: patch, hideFilePrelude: true })
        .filter((line) => !line.renderIsHeaderLine);
}

function findFirstVisibleDiffLine(
    lines: readonly HTMLElement[],
    viewportTop: number,
    viewportBottom: number,
): Readonly<{ line: HTMLElement; rect: DOMRect }> | null {
    const count = lines.length;
    if (count === 0) return null;
    const isVisible = (rect: DOMRect) => rect.height > 0 && rect.bottom > viewportTop && rect.top < viewportBottom;
    const linearFallback = (): Readonly<{ line: HTMLElement; rect: DOMRect }> | null => {
        for (let i = 0; i < count; i += 1) {
            const line = lines[i]!;
            const rect = line.getBoundingClientRect();
            if (isVisible(rect)) return { line, rect };
        }
        return null;
    };
    if (count <= 16) return linearFallback();
    const firstRect = lines[0]!.getBoundingClientRect();
    if (isVisible(firstRect)) return { line: lines[0]!, rect: firstRect };
    const lastRect = lines[count - 1]!.getBoundingClientRect();
    // Split side-by-side diffs can render two stacked columns in DOM order; if non-monotonic, fall back safely.
    if (lastRect.top < firstRect.top) return linearFallback();
    if (lastRect.bottom <= viewportTop) return null;
    let lo = 1;
    let hi = count - 1;
    let foundIndex = -1;
    let foundRect: DOMRect | null = null;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const rect = lines[mid]!.getBoundingClientRect();
        if (rect.bottom > viewportTop) {
            foundIndex = mid;
            foundRect = rect;
            hi = mid - 1;
        } else {
            lo = mid + 1;
        }
    }
    if (foundIndex < 0 || !foundRect) return null;
    // Verify monotonicity at the boundary; a split second column could wrap back above viewportTop.
    if (foundIndex > 0 && lines[foundIndex - 1]!.getBoundingClientRect().bottom > viewportTop) {
        return linearFallback();
    }
    for (let i = foundIndex; i < count; i += 1) {
        const line = lines[i]!;
        const rect = i === foundIndex ? foundRect : line.getBoundingClientRect();
        if (rect.top >= viewportBottom) break;
        if (isVisible(rect)) return { line, rect };
    }
    return null;
}

function findScrollContainer(host: HTMLElement): HTMLElement | null {
    for (let node: HTMLElement | null = host; node; node = node.parentElement) {
        if (node.scrollHeight <= node.clientHeight || node.clientHeight === 0) continue;
        const overflow = getComputedStyle(node).overflowY;
        if (overflow === 'auto' || overflow === 'scroll') return node;
    }
    return null;
}

function readVisibleDiffLine(host: HTMLElement) {
    const queryRoot = host.shadowRoot ?? host;
    const scroll = findScrollContainer(host);
    if (!scroll) return null;
    const viewport = scroll.getBoundingClientRect();
    // Several review files can share this scroll root. Only its first visible
    // code host may correct the position; sibling renderers must not compete.
    const firstVisibleHost = Array.from(scroll.querySelectorAll<HTMLElement>('diffs-container')).find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom
            && (candidate.shadowRoot ?? candidate).querySelector('[data-line]') !== null;
    });
    if (firstVisibleHost && firstVisibleHost !== host) return null;

    const allLines = Array.from(queryRoot.querySelectorAll<HTMLElement>('[data-line]'));
    const visibleHit = findFirstVisibleDiffLine(allLines, viewport.top, viewport.bottom);
    return visibleHit ? { queryRoot, scroll, viewport, visibleHit } : null;
}

/** Adapt the renderer's asynchronous DOM updates to a semantic reading anchor. */
export class PierreDiffScrollAnchor extends React.Component<Props, Record<string, never>, Snapshot | null> {
    private stopRestoring: (() => void) | null = null;
    private restorePending: (() => void) | null = null;

    override getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
        if (previous.filePath !== this.props.filePath || previous.scrollTargetKey !== this.props.scrollTargetKey) {
            this.stopRestoring?.();
            return null;
        }
        if (previous.patch === this.props.patch) return null;
        this.stopRestoring?.();
        const root = this.props.containerRef.current;
        if (!root) return null;
        const host = root.querySelector<HTMLElement>('diffs-container') ?? root;
        const reading = readVisibleDiffLine(host);
        if (!reading) return null;
        const { queryRoot, scroll, viewport, visibleHit } = reading;
        const visible = visibleHit.line;
        const deletionColumn = visible.closest('[data-deletions]') !== null;
        const lineNumber = Number(visible.dataset.line);
        const removal = visible.dataset.lineType === 'change-deletion';
        const previousLines = contentLines(previous.patch);
        const previousIndex = previousLines.findIndex((line) => (
            (removal ? line.kind === 'remove' : line.kind !== 'remove')
            && (removal || deletionColumn ? line.oldLine : line.newLine) === lineNumber
        ));
        if (previousIndex < 0) return null;
        const nextLines = contentLines(this.props.patch);
        const nextIndex = mapCodeReadingAnchor(previousLines.map((line) => line.renderCodeText), nextLines.map((line) => line.renderCodeText), previousIndex);
        const target = nextLines[nextIndex];
        if (!target) return null;
        const rect = visibleHit.rect;
        // Observe before child layout effects: a matching repeated line in the old DOM
        // must not be mistaken for the new patch's completed render.
        const observer = new MutationObserver(() => { this.restorePending?.(); });
        const observerOptions = { childList: true, subtree: true, attributes: true, characterData: true } as const;
        observer.observe(root, observerOptions);
        if (queryRoot !== root) observer.observe(queryRoot, observerOptions);
        return { scroll, root, target, top: rect.top - viewport.top, initialScrollTop: scroll.scrollTop, estimatedDelta: (nextIndex - previousIndex) * rect.height, deletionColumn, observer };
    }

    override componentDidUpdate(_previous: Props, _state: Record<string, never>, snapshot: Snapshot | null) {
        if (!snapshot) return;
        const { scroll, root, target, top, deletionColumn } = snapshot;
        const observer = snapshot.observer;
        const observerOptions = { childList: true, subtree: true, attributes: true, characterData: true } as const;
        const restore = () => {
            const currentHost = root.querySelector<HTMLElement>('diffs-container') ?? root;
            const queryRoot = currentHost.shadowRoot ?? root;
            if (queryRoot !== root) observer.observe(queryRoot, observerOptions);
            const removal = target.kind === 'remove';
            const lineNumber = removal || deletionColumn ? target.oldLine : target.newLine;
            const candidates = queryRoot.querySelectorAll<HTMLElement>(`[data-line="${lineNumber}"]`);
            const line = Array.from(candidates).find((node) => (
                (node.dataset.lineType === 'change-deletion') === removal
                && (node.closest('[data-deletions]') !== null) === deletionColumn
                && (node.textContent ?? '').replace(/\n$/, '') === target.renderCodeText
            ));
            if (!line) return false;
            scroll.scrollTop += line.getBoundingClientRect().top - scroll.getBoundingClientRect().top - top;
            return true;
        };
        const requestFrame: (callback: FrameRequestCallback) => number = typeof window.requestAnimationFrame === 'function'
            ? window.requestAnimationFrame.bind(window)
            : (callback) => window.setTimeout(() => callback(Date.now()), 0);
        const cancelFrame: (handle: number) => void = typeof window.cancelAnimationFrame === 'function'
            ? window.cancelAnimationFrame.bind(window)
            : window.clearTimeout.bind(window);
        const approximateScrollTop = snapshot.initialScrollTop + snapshot.estimatedDelta;
        let frameHandle: number | null = null;
        let verificationFrames = 0;
        let consecutiveRestores = 0;
        const stop = () => {
            observer.disconnect();
            if (frameHandle !== null) cancelFrame(frameHandle);
            scroll.removeEventListener('wheel', stop);
            scroll.removeEventListener('keydown', stop);
            scroll.removeEventListener('pointerdown', stop);
            scroll.removeEventListener('touchstart', stop);
            this.stopRestoring = null;
            this.restorePending = null;
        };
        const scheduleVerification = () => {
            if (frameHandle !== null || verificationFrames >= 30) return;
            frameHandle = requestFrame(() => {
                frameHandle = null;
                verificationFrames += 1;
                this.restorePending?.();
            });
        };
        const restoreUntilStable = () => {
            if (restore()) {
                consecutiveRestores += 1;
                if (consecutiveRestores >= 3) {
                    stop();
                    return;
                }
            } else {
                consecutiveRestores = 0;
                scroll.scrollTop = approximateScrollTop;
            }
            scheduleVerification();
        };
        this.stopRestoring = stop;
        this.restorePending = restoreUntilStable;
        scroll.addEventListener('wheel', stop, { passive: true });
        scroll.addEventListener('keydown', stop);
        scroll.addEventListener('pointerdown', stop, { passive: true });
        scroll.addEventListener('touchstart', stop, { passive: true });
        observer.takeRecords();
        restoreUntilStable();
    }

    override componentWillUnmount() {
        this.stopRestoring?.();
        if (!this.props.onRememberVisibleRow) return;
        // The adapter still owns the painted host when the wrapper's React ref has detached.
        const host = this.props.getPaintedHost?.();
        const reading = host && readVisibleDiffLine(host);
        if (reading) this.props.onRememberVisibleRow(reading.visibleHit.line);
    }
    override render() { return this.props.children; }
}
