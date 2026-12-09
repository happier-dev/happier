/**
 * A drawn layer node's styles painted in place for a live preview (a canvas gesture or an Inspector drag), with no
 * React render and no write, and put back exactly afterwards. `original` records each property's authored value and
 * priority the first time it is painted, so repeated paints and the restore never lose the authored style.
 */
export type DesignLayerPreviewOriginals = Map<string, { value: string; priority: string }>;

function hasSamePreviewKeys(
    original: DesignLayerPreviewOriginals,
    styles: Readonly<Record<string, string>>,
): boolean {
    let count = 0;
    for (const property in styles) {
        if (!Object.hasOwn(styles, property)) continue;
        if (!original.has(property)) return false;
        count++;
    }
    return count === original.size;
}

export function paintDesignLayerPreview(
    node: Pick<HTMLElement, 'style'>, styles: Readonly<Record<string, string>>, original: DesignLayerPreviewOriginals,
) {
    const style = node.style;
    if (original.size > 0 && hasSamePreviewKeys(original, styles)) {
        for (const property in styles) {
            if (Object.hasOwn(styles, property)) {
                style.setProperty(property, styles[property]!, 'important');
            }
        }
        return;
    }
    if (original.size > 0) restoreDesignLayerPreview(node, original);
    // A browser can share storage between aliases such as mask-image and -webkit-mask-image.
    // Read every original before applying any preview declaration.
    for (const property in styles) {
        if (Object.hasOwn(styles, property)) {
            original.set(property, { value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) });
        }
    }
    for (const property in styles) {
        if (Object.hasOwn(styles, property)) {
            style.setProperty(property, styles[property]!, 'important');
        }
    }
}

export function restoreDesignLayerPreview(node: Pick<HTMLElement, 'style'>, original: DesignLayerPreviewOriginals) {
    if (original.size === 0) return;
    const style = node.style;
    for (const [property, { value, priority }] of original) style.setProperty(property, value, priority);
    original.clear();
}
