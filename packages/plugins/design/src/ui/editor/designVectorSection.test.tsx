// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';

import { inlineDesignCascade } from '../../artifacts/designCode.js';
import { importDesignHtml } from '../../artifacts/designMarkup.js';
import { DesignFrameV1Schema, editLayers } from '../../artifacts/designWorkV1.js';
import { designDashOf, type DesignStylePatch } from './designEffects.js';
import { DesignVectorSections } from './designVectorSection.js';

it.each(['attributes', 'class', 'inline'])('persists zero offset and Solid over %s dashes through Undo and Redo', (source) => {
  const pattern = 'stroke-dasharray: 8 4; stroke-dashoffset: 3';
  const authored = source === 'attributes' ? 'stroke-dasharray="8 4" stroke-dashoffset="3"'
    : source === 'inline' ? `style="${pattern}"` : 'class="dashed"';
  const tree = importDesignHtml(`<svg><path d="M0 0L10 10" stroke="black" ${authored}/></svg>`);
  const layerId = Object.keys(tree.nodes).find((id) => {
    const node = tree.nodes[id];
    return node?.kind === 'element' && node.tag === 'path';
  })!;
  const frame = DesignFrameV1Schema.parse({
    frameId: 'card', frameRevision: 1, styles: {}, layerTree: tree,
    stylesheet: source === 'class' ? `.dashed { ${pattern} }` : '',
  });
  const layer = (next: typeof frame) => {
    const node = next.layerTree.nodes[layerId]!;
    if (node.kind !== 'element') throw new Error('vector missing');
    return { attributes: node.attributes, styles: inlineDesignCascade(next).get(layerId)! };
  };
  const dashOf = (next: typeof frame) => {
    const { attributes, styles } = layer(next);
    return designDashOf(styles, attributes);
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const patches: DesignStylePatch[] = [];
  const render = (next: typeof frame) => act(() => root.render(
    <DesignVectorSections {...layer(next)} tokens={{}} onPatch={(patch) => patches.push(patch)} />,
  ));
  const apply = (next: typeof frame, revision: number) =>
    editLayers(next, [{ op: 'set_styles', nodeId: layerId, styles: patches.at(-1)! }], revision);
  try {
    expect(dashOf(frame)).toEqual({ dash: 8, gap: 4, offset: 3 });
    render(frame);
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Offset"]')!;
    act(() => input.focus());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const zero = apply(frame, 2);
    expect.soft(dashOf(zero.frame)).toEqual({ dash: 8, gap: 4, offset: 0 });
    render(zero.frame);
    const solidButton = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Solid')!;
    act(() => solidButton.click());
    const solid = apply(zero.frame, 3);
    const reopened = DesignFrameV1Schema.parse(JSON.parse(JSON.stringify(solid.frame)));
    expect(dashOf(reopened)).toBeUndefined();
    const undo = editLayers(reopened, solid.inverse, 4);
    expect(dashOf(undo.frame)).toEqual({ dash: 8, gap: 4, offset: 0 });
    expect(dashOf(editLayers(undo.frame, undo.inverse, 5).frame)).toBeUndefined();
  } finally {
    act(() => root.unmount());
    container.remove();
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
