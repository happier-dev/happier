import * as React from 'react';
import type { View } from 'react-native';

/** The current Find mark, as mounted on a phone. */
export type NativeFindMark = View;
type FindMarkHost = (mark: NativeFindMark) => () => void;

/** A surface that brings the current mark into view on a phone. The web finds it in the page itself. */
export const NativeFindMarkContext = React.createContext<FindMarkHost | null>(null);

/** The part of React Native's node tree this file reads. */
type TextTreeNode = Readonly<{
    parentElement?: TextTreeNode | null;
    previousSibling?: TextTreeNode | null;
    textContent?: string | null;
}>;
type Box = Readonly<{ x: number; y: number; width: number; height: number }>;

function measureWithin(node: TextTreeNode, host: View): Box | null {
    let box: Box | null = null;
    // Fabric answers during the call.
    (node as unknown as View).measureLayout?.(host, (x, y, width, height) => {
        if ([x, y, width, height].every(Number.isFinite)) box = { x, y, width, height };
    }, () => {});
    return box;
}

/**
 * Where the mark sits inside `host`. React Native can't measure a text inside another text, only the block of text
 * around it. That block is measured, and the place within it follows from the text before the mark: a code line and a
 * short paragraph are exact, a long wrapped paragraph is within a few lines.
 */
export function readNativeFindMarkPlace(mark: NativeFindMark, host: View): Readonly<{ x: number; y: number }> | null {
    let before = '';
    let node: TextTreeNode | null | undefined = mark as unknown as TextTreeNode;
    while (node && node !== (host as unknown as TextTreeNode)) {
        const box = measureWithin(node, host);
        if (box) {
            const share = before.length / Math.max(1, node.textContent?.length ?? 1);
            return { x: box.x + box.width * share, y: box.y + box.height * share };
        }
        for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
            before = (sibling.textContent ?? '') + before;
        }
        node = node.parentElement;
    }
    return null;
}
