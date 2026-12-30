import type { DesignLayerV1 } from './designMarkup.js';
import type { DesignFrameV1 } from './designWorkV1.js';

type ElementLayer = Extract<DesignLayerV1, { kind: 'element' }>;

const TAG_NAMES: Readonly<Record<string, string>> = {
  h1: 'Heading',
  h2: 'Heading',
  h3: 'Heading',
  h4: 'Heading',
  h5: 'Heading',
  h6: 'Heading',
  p: 'Paragraph',
  span: 'Text',
  img: 'Image',
  svg: 'Vector',
  button: 'Button',
  nav: 'Nav',
  header: 'Header',
  footer: 'Footer',
  section: 'Section',
  article: 'Card',
  ul: 'List',
  ol: 'List',
  li: 'Item',
  main: 'Main',
  aside: 'Aside',
  label: 'Label',
  div: 'Box',
};

export function designElementText(frame: DesignFrameV1, layer: ElementLayer): string | null {
  if (layer.children.length === 0) return null;
  let text = '';
  for (const id of layer.children) {
    const child = frame.layerTree.nodes[id];
    if (child?.kind !== 'text') return null;
    text += child.text;
  }
  return text.trim() || null;
}

const shortText = (text: string) => text.length > 32 ? `${text.slice(0, 31)}…` : text;

export function designElementName(layer: ElementLayer, text: string | null): string {
  const named =
    layer.attributes['data-name'] ??
    layer.attributes['aria-label'] ??
    layer.attributes.title;
  if (named) return named;
  if (text) return shortText(text);
  return TAG_NAMES[layer.tag] ?? layer.tag;
}

/** A layer's name: its `data-name` (agents and imports set it), its label, its text, or its element's role. */
export function designLayerName(frame: DesignFrameV1, layerId: string): string {
  const layer = frame.layerTree.nodes[layerId];
  if (!layer) return '';
  if (layer.kind === 'text') return shortText(layer.text.trim()) || 'Text';
  return designElementName(layer, designElementText(frame, layer));
}

export function designMixComponentKey(layer: DesignLayerV1 | undefined): string | undefined {
  return layer?.kind === 'element' ? layer.attributes['data-component'] ?? layer.attributes['data-name'] : undefined;
}

export function designPartName(frame: DesignFrameV1, layerId: string): string {
  const layer = frame.layerTree.nodes[layerId];
  return (layer?.kind === 'element' ? layer.attributes['data-component'] : undefined)
    ?? (designLayerName(frame, layerId) || 'Layer');
}
