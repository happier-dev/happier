import { StyleSheet, type ViewStyle } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import Yoga, { type Node } from 'yoga-layout';

/**
 * Lays rendered host views out with Yoga, the engine phones and tablets use, where `measureWebLayout` asks a browser.
 *
 * Two boundaries are stood in for. The platform's text measurement: every character is equally wide and words fill their
 * lines. And React Native's Yoga, which keeps the first `flexBasis` it computed for a mounted view in a row: a commit
 * copies the node and only marks it dirty (`YogaLayoutableShadowNode::updateYogaProps`), and `computeFlexBasisForChild`
 * resolves a `flexBasis` again only for a node that has none. Pass the same `bases` for every layout of one mounted tree to
 * see that; a `width` is resolved on every layout.
 */
export type NativeLayoutBox = Readonly<{ top: number; left: number; width: number; height: number }>;
export type NativeRowBases = WeakMap<ReactTestInstance, number>;

type Length = number | `${number}%`;

function textOf(node: ReactTestInstance | string): string {
    return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

function applyStyle(node: Node, style: ViewStyle) {
    const length = (value: unknown, set: (value: Length) => void) => {
        if (typeof value === 'number' || (typeof value === 'string' && value.endsWith('%'))) set(value as Length);
    };
    length(style.width, value => node.setWidth(value));
    length(style.height, value => node.setHeight(value));
    length(style.minWidth, value => node.setMinWidth(value));
    length(style.minHeight, value => node.setMinHeight(value));
    length(style.maxWidth, value => node.setMaxWidth(value));
    length(style.maxHeight, value => node.setMaxHeight(value));
    if (typeof style.flex === 'number') node.setFlex(style.flex);
    if (typeof style.flexGrow === 'number') node.setFlexGrow(style.flexGrow);
    if (typeof style.flexShrink === 'number') node.setFlexShrink(style.flexShrink);
    if (style.flexBasis === 'auto') node.setFlexBasisAuto();
    else length(style.flexBasis, value => node.setFlexBasis(value));
    if (style.flexDirection === 'row') node.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
    if (style.flexWrap === 'wrap') node.setFlexWrap(Yoga.WRAP_WRAP);
    if (style.position === 'absolute') node.setPositionType(Yoga.POSITION_TYPE_ABSOLUTE);
    if (style.justifyContent === 'center') node.setJustifyContent(Yoga.JUSTIFY_CENTER);
    if (style.justifyContent === 'flex-end') node.setJustifyContent(Yoga.JUSTIFY_FLEX_END);
    const align = {
        center: Yoga.ALIGN_CENTER, stretch: Yoga.ALIGN_STRETCH,
        'flex-start': Yoga.ALIGN_FLEX_START, 'flex-end': Yoga.ALIGN_FLEX_END,
    };
    if (style.alignItems && style.alignItems in align) node.setAlignItems(align[style.alignItems as keyof typeof align]);
    if (style.alignSelf && style.alignSelf in align) node.setAlignSelf(align[style.alignSelf as keyof typeof align]);
    if (typeof style.gap === 'number') node.setGap(Yoga.GUTTER_ALL, style.gap);
    if (typeof style.rowGap === 'number') node.setGap(Yoga.GUTTER_ROW, style.rowGap);
    if (typeof style.columnGap === 'number') node.setGap(Yoga.GUTTER_COLUMN, style.columnGap);
    for (const [edge, padding, margin] of [
        [Yoga.EDGE_ALL, style.padding, style.margin],
        [Yoga.EDGE_HORIZONTAL, style.paddingHorizontal, style.marginHorizontal],
        [Yoga.EDGE_VERTICAL, style.paddingVertical, style.marginVertical],
        [Yoga.EDGE_TOP, style.paddingTop, style.marginTop],
        [Yoga.EDGE_BOTTOM, style.paddingBottom, style.marginBottom],
        [Yoga.EDGE_LEFT, style.paddingLeft, style.marginLeft],
        [Yoga.EDGE_RIGHT, style.paddingRight, style.marginRight],
    ] as const) {
        if (typeof padding === 'number') node.setPadding(edge, padding);
        if (typeof margin === 'number') node.setMargin(edge, margin);
    }
}

export function layOutNative(root: ReactTestInstance, options: Readonly<{
    page: Readonly<{ width: number; height?: number }>;
    lineHeight: number;
    characterWidth: number;
    bases?: NativeRowBases;
}>): ReadonlyMap<ReactTestInstance, NativeLayoutBox> {
    const { page: size, lineHeight, characterWidth, bases } = options;
    const config = Yoga.Config.create();
    // React Native lays out with these compatibility rules.
    config.setErrata(Yoga.ERRATA_ALL);
    const nodes = new Map<ReactTestInstance, Node>();
    const rowItems: Array<Readonly<{ instance: ReactTestInstance; node: Node; basis: Length }>> = [];
    const hosts = (instance: ReactTestInstance, inRow: boolean): Node[] =>
        instance.children.flatMap(child => typeof child === 'string' ? [] : build(child, inRow));
    const build = (instance: ReactTestInstance, inRow: boolean): Node[] => {
        if (typeof instance.type !== 'string') return hosts(instance, inRow);
        const node = Yoga.Node.createWithConfig(config);
        const { style: declared } = instance.props;
        const style: ViewStyle = StyleSheet.flatten(typeof declared === 'function' ? declared({ pressed: false }) : declared) ?? {};
        applyStyle(node, style);
        nodes.set(instance, node);
        if (inRow) {
            const { flexBasis } = style;
            const fixed = typeof flexBasis === 'number' || (typeof flexBasis === 'string' && flexBasis.endsWith('%'));
            const kept = bases?.get(instance);
            if (fixed && kept !== undefined) node.setFlexBasis(kept);
            else if (fixed) rowItems.push({ instance, node, basis: flexBasis as Length });
            // A text without a basis is measured anew on every layout, and that is what it keeps.
            else if (String(instance.type) === 'Text') bases?.set(instance, textOf(instance).length * characterWidth);
        }
        if (String(instance.type) === 'Text') {
            // Words wrap, and take no more height than they are offered.
            const natural = textOf(instance).length * characterWidth;
            node.setMeasureFunc((width, widthMode, height, heightMode) => {
                const used = widthMode === Yoga.MEASURE_MODE_UNDEFINED ? natural : Math.min(natural, width);
                const lines: unknown = instance.props.numberOfLines;
                const needed = Math.ceil(natural / Math.max(used, 1));
                const tall = (typeof lines === 'number' ? Math.min(needed, lines) : needed) * lineHeight;
                return { width: used, height: heightMode === Yoga.MEASURE_MODE_UNDEFINED ? tall : Math.min(tall, height) };
            });
            return [node];
        }
        hosts(instance, style.flexDirection === 'row').forEach((child, index) => node.insertChild(child, index));
        return [node];
    };

    const page = Yoga.Node.createWithConfig(config);
    page.setWidth(size.width);
    if (size.height !== undefined) page.setHeight(size.height);
    build(root, false).forEach((child, index) => page.insertChild(child, index));
    page.calculateLayout(size.width, size.height, Yoga.DIRECTION_LTR);
    for (const { instance, node, basis } of rowItems) {
        const row = node.getParent();
        const inner = row ? row.getComputedWidth() - row.getComputedPadding(Yoga.EDGE_LEFT) - row.getComputedPadding(Yoga.EDGE_RIGHT) : 0;
        bases?.set(instance, typeof basis === 'number' ? basis : inner * Number.parseFloat(basis) / 100);
    }
    const boxes = new Map([...nodes].map(([instance, node]): [ReactTestInstance, NativeLayoutBox] => {
        let top = 0;
        let left = 0;
        for (let at: Node | null = node; at; at = at.getParent()) {
            top += at.getComputedTop();
            left += at.getComputedLeft();
        }
        return [instance, { top, left, width: node.getComputedWidth(), height: node.getComputedHeight() }];
    }));
    page.freeRecursive();
    config.free();
    return boxes;
}

/** The one box laid out as `testID`. */
export function nativeBox(boxes: ReadonlyMap<ReactTestInstance, NativeLayoutBox>, testID: string): NativeLayoutBox {
    const found = [...boxes].filter(([instance]) => instance.props.testID === testID).at(-1);
    if (!found) throw new Error(`Nothing laid out as ${testID}: ${[...boxes.keys()].flatMap(({ props }) => props.testID ?? []).join(', ')}`);
    return found[1];
}
