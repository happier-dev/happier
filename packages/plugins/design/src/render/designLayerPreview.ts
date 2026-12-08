/**
 * A drawn layer node's styles painted in place for a live preview (a canvas gesture or an Inspector drag), with no
 * React render and no write, and put back exactly afterwards. `original` records each property's authored value and
 * priority the first time it is painted, so repeated paints and the restore never lose the authored style.
 */
export type DesignLayerPreviewOriginals = Map<string, { value: string; priority: string }>;

export function paintDesignLayerPreview(
    node: Pick<HTMLElement, 'style'>, styles: Readonly<Record<string, string>>, original: DesignLayerPreviewOriginals,
) {
    restoreDesignLayerPreview(node, original);
    // A browser can share storage between aliases such as mask-image and -webkit-mask-image.
    // Read every original before applying any preview declaration.
    for (const property of Object.keys(styles)) {
        original.set(property, { value: node.style.getPropertyValue(property), priority: node.style.getPropertyPriority(property) });
    }
    for (const [property, value] of Object.entries(styles)) {
        node.style.setProperty(property, value, 'important');
    }
}

export function restoreDesignLayerPreview(node: Pick<HTMLElement, 'style'>, original: DesignLayerPreviewOriginals) {
    for (const [property, { value, priority }] of original) node.style.setProperty(property, value, priority);
    original.clear();
}
