import type { RenderStyleObservationResultV1, RenderStyleObservationV1 } from './mountedRenderV1.js';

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
