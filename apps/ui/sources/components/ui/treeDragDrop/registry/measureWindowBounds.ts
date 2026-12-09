import type { WindowBounds } from '../treeDragDropTypes';
import type { TreeDropMeasurableRef } from './treeDropRegistryTypes';
import { isFiniteRect, windowBoundsToContentBounds } from '../geometry/treeDropCoordinateSpace';
import type { TreeContentBounds, TreeViewportMetrics } from '../geometry/treeContentGeometryTypes';

/** Narrow RN, DOM and ScrollView hosts at the single platform measurement boundary. */
export function toTreeDropMeasurableRef(node: unknown): TreeDropMeasurableRef | null {
    if (!node || typeof node !== 'object') return null;
    const direct = node as TreeDropMeasurableRef & { getNativeScrollRef?: () => unknown; getBoundingClientRect?: () => WindowBounds };
    // Fast path for direct DOM nodes and already-narrowed refs: avoids allocating a Set on every pointer frame.
    if (typeof direct.getBoundingClientRect === 'function') return { getBoundingClientRectFn: () => direct.getBoundingClientRect!() };
    if (typeof direct.getBoundingClientRectFn === 'function') return direct;
    let nativeRef: TreeDropMeasurableRef | null = typeof direct.measureInWindow === 'function'
        ? { measureInWindow: callback => direct.measureInWindow!(callback) }
        : null;
    let cursor: unknown = typeof direct.getNativeScrollRef === 'function' ? direct.getNativeScrollRef() : null;
    if (!cursor || cursor === node) return nativeRef;
    const visited = new Set<object>([node]);
    while (cursor && typeof cursor === 'object' && !visited.has(cursor)) {
        visited.add(cursor);
        const host = cursor as TreeDropMeasurableRef & { getNativeScrollRef?: () => unknown; getBoundingClientRect?: () => WindowBounds };
        // RN Web decorates the DOM scroll node with getNativeScrollRef returning itself.
        // Measure that node before unwrapping; a cycle must not discard usable geometry.
        if (typeof host.getBoundingClientRect === 'function') return { getBoundingClientRectFn: () => host.getBoundingClientRect!() };
        if (typeof host.getBoundingClientRectFn === 'function') return host;
        if (typeof host.measureInWindow === 'function') nativeRef = { measureInWindow: callback => host.measureInWindow!(callback) };
        cursor = typeof host.getNativeScrollRef === 'function' ? host.getNativeScrollRef() : null;
    }
    return nativeRef;
}

/**
 * Platform measurement boundary for tree drag/drop geometry.
 *
 * Plan section 3.1: this is the ONLY place that touches a platform measurement
 * API. It has two paths:
 * - synchronous web path: when the ref exposes `getBoundingClientRectFn`, read
 *   it directly. This shares the DOM clock with `scrollTop`, eliminating the
 *   stale-bounds drift the old async `measureInWindow` + scroll-rebase model
 *   produced (plan section 1.4).
 * - asynchronous native path: fall back to `measureInWindow` for native refs.
 *
 * Window bounds are a boundary type only — callers immediately convert them to
 * content coordinates via `treeDropCoordinateSpace` and never store them.
 */
function measureBounds<T>(node: unknown, project: (bounds: WindowBounds) => T | null): Promise<T | null> {
    const ref = toTreeDropMeasurableRef(node);
    if (!ref) return Promise.resolve(null);

    if (typeof ref.getBoundingClientRectFn === 'function') {
        const rect = ref.getBoundingClientRectFn();
        const bounds: WindowBounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        return Promise.resolve(isFiniteRect(bounds) ? project(bounds) : null);
    }

    if (typeof ref.measureInWindow !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
        ref.measureInWindow?.((x, y, width, height) => {
            const bounds: WindowBounds = { x, y, width, height };
            resolve(isFiniteRect(bounds) ? project(bounds) : null);
        });
    });
}

export function measureWindowBounds(node: unknown, onMeasured?: (bounds: WindowBounds) => void): Promise<WindowBounds | null> {
    return measureBounds(node, bounds => {
        onMeasured?.(bounds);
        return bounds;
    });
}

/** Pair the measured rectangle and scroll metrics before publishing across a Promise boundary. */
export function measureTreeContentBounds(node: unknown, readViewport: () => TreeViewportMetrics): Promise<TreeContentBounds | null> {
    return measureBounds(node, bounds => windowBoundsToContentBounds(bounds, readViewport()));
}

/** Runtime hit-testing shares the DOM clock with scrolling; native callers use the async boundary. */
export function readWindowBounds(node: unknown): WindowBounds | null {
    if (!node || typeof node !== 'object') return null;
    const direct = node as TreeDropMeasurableRef & { getBoundingClientRect?: () => WindowBounds };
    let rect: Readonly<{ x: number; y: number; width: number; height: number }> | null = null;
    if (typeof direct.getBoundingClientRect === 'function') {
        rect = direct.getBoundingClientRect();
    } else if (typeof direct.getBoundingClientRectFn === 'function') {
        rect = direct.getBoundingClientRectFn();
    } else {
        const ref = toTreeDropMeasurableRef(node);
        if (!ref?.getBoundingClientRectFn) return null;
        rect = ref.getBoundingClientRectFn();
    }
    const bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    return isFiniteRect(bounds) ? bounds : null;
}
