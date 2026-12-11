import type { RenderGeometryObservationV1, RenderStyleObservationResultV1, RenderStyleObservationV1 } from './mountedRenderV1.js';

/** Fixed DOM observation shared by an isolated hosted document and the finite Browser owner. */
export function collectFixedRenderStyles(
  document: Document,
  root: ParentNode,
  viewport: Element | null,
  { nodeIds, properties }: RenderStyleObservationV1,
  privatePath: string,
): RenderStyleObservationResultV1 {
  // This function also runs as a standalone CDP evaluation. Keep its browser
  // primitives and fixed selectors inside the function and pass data separately.
  const view = document.defaultView!;
  const requested = new Set(nodeIds);
  const names = [...new Set(properties)];
  const supported = new Set(names.filter(name => view.CSS.supports(name, 'initial')));
  const nodes: RenderStyleObservationResultV1['nodes'] = [];
  const origin = viewport?.getBoundingClientRect();
  for (const element of root.querySelectorAll('[data-sc-layer]')) {
    const nodeId = element.getAttribute('data-sc-layer');
    if (nodeId === null || !requested.delete(nodeId)) continue;
    const { x, y, width, height } = element.getBoundingClientRect();
    const computed = view.getComputedStyle(element);
    nodes.push({
      nodeId,
      bounds: { x: x - (origin?.x ?? 0), y: y - (origin?.y ?? 0), width, height },
      properties: Object.fromEntries([...supported].map(name => {
        const value = computed.getPropertyValue(name);
        return [name, privatePath && value.includes(privatePath) ? '' : value];
      })),
    });
    if (requested.size === 0) break;
  }
  return {
    nodes,
    missingNodeIds: [...requested],
    unsupportedProperties: names.filter(name => !supported.has(name)),
    unavailableFonts: [...new Set([...document.fonts].filter(font => font.status === 'error').map(font => font.family))],
  };
}
/** This fixed browser function also runs in managed Chromium through CDP. */
export function collectDesignGeometry(root: Element): RenderGeometryObservationV1 {
    const view = root.ownerDocument.defaultView!;
    const origin = root.getBoundingClientRect();
    const nodes: RenderGeometryObservationV1['nodes'] = [];
    const paints = new Map<Element, { backgrounds: string[]; uncertain: boolean }>();
    const complexPaintBounds: DOMRect[] = [];
    for (const element of [root, ...Array.from(root.querySelectorAll('[data-sc-layer]'))]) {
        const style = view.getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (style.display === 'none' || bounds.width <= 0 || bounds.height <= 0) continue;
        const isImage = element instanceof view.HTMLImageElement;
        const complexPaint = style.backgroundImage !== 'none' && style.backgroundImage !== '';
        if ((isImage || complexPaint) && style.visibility !== 'hidden') complexPaintBounds.push(bounds);
        const parent = element.parentElement && paints.get(element.parentElement);
        const backgrounds = [...(parent ? parent.backgrounds : []), style.backgroundColor];
        const uncertain = Boolean((parent && parent.uncertain) || complexPaint || (style.opacity !== '' && style.opacity !== '1')
            || (style.mixBlendMode !== '' && style.mixBlendMode !== 'normal'));
        paints.set(element, { backgrounds, uncertain });
        const nodeId = element.getAttribute('data-sc-layer');
        if (!nodeId || style.visibility === 'hidden') continue;
        const hasText = Array.from(element.childNodes).some(child => child.nodeType === 3 && child.textContent?.trim());
        const fontSize = Number.parseFloat(style.fontSize);
        const missingAlt = isImage && !element.alt.trim();
        nodes.push({
            nodeId, bounds: { x: bounds.x - origin.x, y: bounds.y - origin.y, width: bounds.width, height: bounds.height },
            ...(hasText && { text: { color: style.color, fontSize: Number.isFinite(fontSize) ? fontSize : 0,
                fontWeight: style.fontWeight, backgrounds: uncertain ? [] : backgrounds } }),
            ...(isImage && element.naturalWidth > 0 && element.naturalHeight > 0 && {
                image: { width: element.naturalWidth, height: element.naturalHeight, hasAlt: !missingAlt },
            }),
            ...(missingAlt && { missingAlt: true }),
        });
    }
    // Overlapping paint may sit behind the text without being its ancestor.
    for (const { text, bounds } of nodes) {
        if (!text?.backgrounds.length) continue;
        const x = bounds.x + origin.x;
        const y = bounds.y + origin.y;
        if (complexPaintBounds.some(paint => paint.left < x + bounds.width && paint.right > x
            && paint.top < y + bounds.height && paint.bottom > y)) text.backgrounds = [];
    }
    return { kind: 'lint/geometry', nodes };
}
