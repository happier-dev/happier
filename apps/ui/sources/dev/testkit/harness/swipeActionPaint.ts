import type * as React from 'react';
import { StyleSheet } from 'react-native';
import renderer from 'react-test-renderer';

/**
 * Whether a swipe action the row hands to the SDK's Swipeable would be painted: mounted, with no transparent host
 * around it. The SDK draws the actions at all times, so the row alone decides what shows at rest.
 */
export async function isSwipeActionPainted(actions: React.ReactElement): Promise<boolean> {
    let tree!: renderer.ReactTestRenderer;
    await renderer.act(async () => { tree = renderer.create(actions); });
    let node: renderer.ReactTestInstance | null = tree.root.findByType('Pressable' as unknown as React.ElementType);
    let painted = true;
    while (node) {
        const style = typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style;
        if (StyleSheet.flatten(style)?.opacity === 0) painted = false;
        node = node.parent;
    }
    await renderer.act(async () => { tree.unmount(); });
    return painted;
}
