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
    type Layer = { element: Element; bounds: DOMRect; order: number; level: number | undefined };
    type Paint = Layer & { solid?: string };
    type Text = Layer & { text: NonNullable<RenderGeometryObservationV1['nodes'][number]['text']>; backdrop?: Paint };
    const ancestors = new Map<Element, { backgrounds: string[]; uncertain: boolean; shaped: boolean }>();
    const paints: Paint[] = [];
    const texts: Text[] = [];
    // Method shorthand keeps these local helpers self-contained when the compiled
    // function is sent to Chromium as source.
    const { nonDefault } = {
        nonDefault(value: string, initial: string) { return value !== '' && value !== initial; },
    };
    let order = 0;
    for (const element of [root, ...Array.from(root.querySelectorAll('[data-sc-layer]'))]) {
        const style = view.getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        if (style.display === 'none' || bounds.width <= 0 || bounds.height <= 0) continue;
        const isImage = element instanceof view.HTMLImageElement;
        const svg = element.namespaceURI === 'http://www.w3.org/2000/svg';
        const svgText = svg && /^(text|tspan|textPath)$/u.test(element.localName);
        const svgShape = svg && /^(rect|path|circle|ellipse|line|polyline|polygon|use)$/u.test(element.localName);
        const svgFill = svgText || svgShape ? style.fill : '';
        const fill = svgFill.toLowerCase() === 'currentcolor' ? style.color : svgFill || 'rgb(0, 0, 0)';
        const stroke = (svgText || svgShape) && nonDefault(style.stroke, 'none') && style.strokeOpacity !== '0';
        const complexPaint = nonDefault(style.backgroundImage, 'none');
        const parent = element.parentElement && ancestors.get(element.parentElement);
        const backgrounds = [...(parent ? parent.backgrounds : []), style.backgroundColor];
        const effects = nonDefault(style.opacity, '1') || nonDefault(style.mixBlendMode, 'normal')
            || nonDefault(style.filter, 'none') || nonDefault(style.backdropFilter ?? '', 'none')
            || nonDefault(style.maskImage ?? '', 'none') || nonDefault(style.clipPath, 'none');
        const uncertain = Boolean(parent && parent.uncertain) || complexPaint || effects;
        const shaped = Boolean(parent && parent.shaped) || nonDefault(style.transform, 'none')
            || nonDefault(style.rotate ?? '', 'none') || nonDefault(style.scale ?? '', 'none')
            || nonDefault(style.translate ?? '', 'none');
        ancestors.set(element, { backgrounds, uncertain, shaped });
        const nodeId = element.getAttribute('data-sc-layer');
        if (!nodeId || style.visibility === 'hidden') continue;
        const positioned = style.position === 'absolute' || style.position === 'relative';
        const level = Number(style.zIndex === 'auto' ? 0 : style.zIndex);
        const layer: Layer = { element, bounds, order: order++, level: svgText || svgShape ? 0
            : positioned && level >= 0 ? level : undefined };
        const color = svgShape ? fill : style.backgroundColor;
        const filled = color !== '' && color !== 'none' && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)'
            && (!svgShape || style.fillOpacity !== '0');
        if (filled || (svgShape && stroke) || isImage || effects || complexPaint) {
            // A plain border-box fill can be treated as a rectangle. All other
            // intersecting paint has to remain unmeasured.
            const square = [style.borderTopLeftRadius, style.borderTopRightRadius,
                style.borderBottomLeftRadius, style.borderBottomRightRadius].every(radius => !radius || radius === '0px');
            const bordered = [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle]
                .some(value => nonDefault(value, 'none') && value !== 'hidden');
            const solidSvgRect = svgShape && element.localName === 'rect' && !stroke && !nonDefault(style.fillOpacity, '1')
                && ['rx', 'ry'].every(name => {
                    const radius = style.getPropertyValue(name) || element.getAttribute(name) || 'auto';
                    return radius === 'auto' || Number.parseFloat(radius) === 0;
                });
            const solid = !isImage && !uncertain && !shaped
                && (svgShape ? solidSvgRect : square && !bordered && !nonDefault(style.backgroundClip, 'border-box'))
                && /^rgb\(\d+,\s*\d+,\s*\d+\)$/u.test(color);
            paints.push({ ...layer, ...(solid && { solid: color }) });
        }
        const hasText = (!svg || svgText) && Array.from(element.childNodes).some(child => child.nodeType === 3 && child.textContent?.trim());
        const fontSize = Number.parseFloat(style.fontSize);
        const uncertainInk = svgText && (stroke || nonDefault(style.fillOpacity, '1'));
        const text = hasText ? { color: svgText ? fill : style.color, fontSize: Number.isFinite(fontSize) ? fontSize : 0,
            fontWeight: style.fontWeight, backgrounds: uncertain || uncertainInk ? [] : backgrounds } : undefined;
        if (text?.backgrounds.length) texts.push({ ...layer, level: shaped ? undefined : layer.level, text });
        const missingAlt = isImage && !element.alt.trim();
        nodes.push({
            nodeId, bounds: { x: bounds.x - origin.x, y: bounds.y - origin.y, width: bounds.width, height: bounds.height },
            ...(text && { text }),
            ...(isImage && element.naturalWidth > 0 && element.naturalHeight > 0 && {
                image: { width: element.naturalWidth, height: element.naturalHeight, hasAlt: !missingAlt },
            }),
            ...(missingAlt && { missingAlt: true }),
        });
    }
    if (paints.length && texts.length) {
        // Sweep one axis and only compare paint and text whose spans meet. Use
        // the less occupied axis so a long row and a long column both stay cheap.
        type Event = { position: number; end: boolean } & ({ paint: Paint } | { text: Text });
        const entries = [...paints.map(paint => ({ paint, bounds: paint.bounds })),
            ...texts.map(text => ({ text, bounds: text.bounds }))];
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        let width = 0, height = 0;
        for (const { bounds } of entries) {
            left = Math.min(left, bounds.left);
            top = Math.min(top, bounds.top);
            right = Math.max(right, bounds.right);
            bottom = Math.max(bottom, bounds.bottom);
            width += bounds.width;
            height += bounds.height;
        }
        const horizontal = width / (right - left) < height / (bottom - top);
        const events: Event[] = entries.flatMap(({ bounds, ...entry }) => [
            { ...entry, position: horizontal ? bounds.left : bounds.top, end: false },
            { ...entry, position: horizontal ? bounds.right : bounds.bottom, end: true },
        ]);
        events.sort((a, b) => a.position - b.position || Number(b.end) - Number(a.end));
        const activePaints = new Set<Paint>();
        const activeTexts = new Set<Text>();
        const { overlap } = {
            overlap(paint: Paint, caption: Text) {
                const box = paint.bounds;
                const ink = caption.bounds;
                if (horizontal ? box.top >= ink.bottom || box.bottom <= ink.top
                    : box.left >= ink.right || box.right <= ink.left) return;
                if (paint.element.contains(caption.element)) return;
                if (caption.backdrop || !paint.solid || paint.element.parentElement !== caption.element.parentElement
                    || paint.level === undefined || caption.level === undefined
                    || paint.level > caption.level || (paint.level === caption.level && paint.order > caption.order)
                    || box.left > ink.left || box.right < ink.right || box.top > ink.top || box.bottom < ink.bottom) {
                    caption.text.backgrounds = [];
                    activeTexts.delete(caption);
                    return;
                }
                caption.backdrop = paint;
            },
        };
        for (const event of events) {
            if ('paint' in event) {
                if (event.end) activePaints.delete(event.paint);
                else {
                    activePaints.add(event.paint);
                    for (const caption of activeTexts) overlap(event.paint, caption);
                }
            } else if (event.end) {
                activeTexts.delete(event.text);
            } else {
                for (const paint of activePaints) {
                    overlap(paint, event.text);
                    if (!event.text.text.backgrounds.length) break;
                }
                if (event.text.text.backgrounds.length) activeTexts.add(event.text);
            }
        }
        for (const { text, backdrop } of texts) {
            if (backdrop?.solid && text.backgrounds.length) {
                // Insert behind the caption's own paint and above its shared ancestors.
                text.backgrounds.splice(-1, 0, backdrop.solid);
            }
        }
    }
    return { kind: 'lint/geometry', nodes };
}
